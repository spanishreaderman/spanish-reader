import re, json, sys, os
R='/tmp/claude-0/shelf/raw/'; O='/tmp/claude-0/shelf/out/'
def L(f): return open(R+f+'.txt',encoding='utf-8').read().split('\n')
def find(lines, pat, after=0):
    rx=re.compile(pat)
    for i in range(after,len(lines)):
        if rx.search(lines[i].strip()): return i
    raise Exception('not found '+pat)
OLD={'á':'a','Á':'A','é':'e','É':'E','ó':'o','Ó':'O','ú':'u','Ú':'U'}
WORDFIX={'fué':'fue','Fué':'Fue','fuí':'fui','dió':'dio','Dió':'Dio','vió':'vio','Vió':'Vio','pié':'pie','sonreir':'sonreír','reir':'reír','oir':'oír','fuése':'fuese','ví':'vi','dí':'di','Dí':'Di'}
def clean(s, modern=True):
    s=re.sub(r'\[(?:imagen|Illustration[^\]]*|Ilustración[^\]]*)\]','',s,flags=re.I)
    s=re.sub(r'\[[A-Z0-9]{1,3}\]','',s)
    s=re.sub(r'=([^=\n]+)=',r'\1',s); s=re.sub(r'#([^#\n]+)#',r'\1',s)
    s=re.sub(r'(?<![\w])_([^_]+)_(?![\w])',r'\1',s); s=s.replace('_','')
    s=s.replace('{','').replace('}','')
    s=re.sub(r'---?',lambda m:'—',s)
    if modern:
        s=re.sub(r'(?<![\wÀ-ÿ])([áÁéÉóÓúÚ])(?![\wÀ-ÿ])',lambda m:OLD[m.group(1)],s)
        s=re.sub(r'(?<![\wÀ-ÿ])('+'|'.join(WORDFIX)+r')(?![\wÀ-ÿ])',lambda m:WORDFIX[m.group(1)],s)
    s=re.sub(r'[ \t]+',' ',s).strip()
    return s
HEAD=[re.compile(p) for p in [r'^-?[IVXLC]+\.?-?$', r'^--[IVXLC]+--$', r'^CAP[IÍ]TULO\b.*', r'^TRATADO\b.*', r'^Tratado\b.*', r'^\d+\. [A-ZÁÉÍÓÚÑ¿¡]', r'^[IVXLC]+\. [A-ZÁÉÍÓÚÑ]']]
def paras(lines, heads=(), modern=True, verse=False):
    out=[]; buf=[]
    def flush():
        if not buf: return
        raw=[re.sub(r'\s{3,}\d+\s*$','',x).rstrip() for x in buf]; buf.clear()
        txt=[x.strip() for x in raw if x.strip()]
        if not txt: return
        one=' '.join(txt)
        if one.startswith('*') and set(one) <= set('* '): return
        isverse = verse or (len(txt)>=3 and max(len(x) for x in txt)<48) or all(x.startswith('    ') for x in raw if x.strip()) and len(txt)>=2 and max(len(x.strip()) for x in raw)<60
        if len(txt)==1 and (one in heads or any(h.match(one) for h in HEAD)):
            out.append('§ '+clean(one,modern)); return
        p='\n'.join(clean(x,modern) for x in txt) if isverse else clean(one,modern)
        if p: out.append(p)
    for x in lines:
        if re.match(r'^[IVXLC]+$',x.strip()): flush(); out.append('§ '+x.strip()); continue
        if x.strip()=='' : flush()
        else: buf.append(x)
    flush()
    # merge "§ I" + short title para into one heading
    res=[]
    for p in out:
        if res and res[-1].startswith('§ ') and re.match(r'^§ -?[IVXLC]+\.?-?$|^§ --[IVXLC]+--$|^§ CAP[IÍ]TULO',res[-1]) and len(p)<60 and not p.startswith('§') and not re.search(r'[.!?…]$',p) and '\n' not in p:
            res[-1]=res[-1].replace('-','').strip()+'. '+p; continue
        res.append(p)
    return [re.sub(r'^§ (?:--|-|—)?([IVXLC]+)(?:--|-|—)?$',r'§ \1',p) for p in res]
def titlecase(t):
    small={'de','del','la','las','el','los','y','en','a','un','una','con','por','e','o'}
    w=t.lower().split(' ')
    return ' '.join(x if (i and x in small) else x[:1].upper()+x[1:] for i,x in enumerate(w))
SHELF=[]
def add(id,title,author,src,ps,note=''):
    ps=[p for p in ps if p.strip()]
    json.dump({'id':id,'title':title,'author':author,'src':src,'note':note,'paras':ps},open(O+id+'.json','w'),ensure_ascii=False,separators=(',',':'))
    SHELF.append(id)
G=lambda n:'https://www.gutenberg.org/ebooks/%d'%n

# ---- Harrison, An Elementary Spanish Reader (1912): one item per tale
H=L('22065'); b=find(H,r'^ELEMENTARY SPANISH READER$',150)
tales=['EL CUENTO DEL POLLO','UN HOMBRE INSACIABLE','LOS TRES OSOS','LOS TRES BARCOS','EL TESTAMENTO','DON JUAN BOLONDRÓN','BUENA GANGA','EL MÉDICO TUNANTE','EL PRÍNCIPE JALMA','EL PALACIO DE MADRID','LAS METAMORFOSIS DEL PICAPEDRERO','EL CABALLO DE ALIATAR','EL PRÍNCIPE OSO','ADIVINANZAS']
pos=[find(H,'^'+t+'$',b) for t in tales]
def harrison(t,id):
    i=tales.index(t); a=pos[i]+1; e=pos[i+1]
    add(id,titlecase(t),'E. S. Harrison (ed.), An Elementary Spanish Reader, 1912',G(22065),paras(H[a:e]))
harrison('EL CUENTO DEL POLLO','pollo'); harrison('LOS TRES OSOS','tres-osos'); harrison('LOS TRES BARCOS','tres-barcos')
harrison('EL PRÍNCIPE OSO','principe-oso'); harrison('EL PRÍNCIPE JALMA','principe-jalma'); harrison('LAS METAMORFOSIS DEL PICAPEDRERO','picapedrero'); harrison('DON JUAN BOLONDRÓN','bolondron')

# ---- Roessler & Remy, A First Spanish Reader (1904)
F=L('15353'); s=find(F,r'^1\. LA ESCUELA$',150); m=find(F,r'^27\. LOS POBRES SASTRES$',s); e=find(F,r'^57\. REFRANES',m)
add('primeras-lecturas','Primeras lecturas','E. W. Roessler y A. Remy (eds.), A First Spanish Reader, 1904',G(15353),paras(F[s:m]),'Short school lessons about everyday things. Some facts (coins, prices) are from 1904.')
add('cuentos-cortos','Cuentos cortos y anécdotas','E. W. Roessler y A. Remy (eds.), A First Spanish Reader, 1904',G(15353),paras(F[m:e]))

# ---- Hills & Reinhardt, Spanish Tales for Beginners (1910)
T=L('36805'); b=find(T,r'^SPANISH TALES$',200)
st=['LOS CONSEJOS DE UN PADRE','CASILDA','LA FLORECITA AZUL','LA NIÑA DEL VIGÍA','TONY','PESCADOR DE CAÑA','LA CONFESIÓN DE UN CRIMEN','ECONOMÍA PRÁCTICA','DE VIAJE','TEMPRANO Y CON SOL','EL PREMIO GORDO','EL LIBRO TALONARIO','EL PÁJARO EN LA NIEVE','LA BALLENA DEL MANZANARES','LA CASA DONDE MURIÓ','LAS NOCHES LARGAS DE CÓRDOBA','CUADROS DE COSTUMBRES','LA AJORCA DE ORO','POESÍAS']
tp=[find(T,'^'+x+'$',b) for x in st]
def tale(x,id,author):
    i=st.index(x); ps=paras(T[tp[i]+1:tp[i+1]])
    ps=[p for p in ps if not re.match(r'^(POR )?[A-ZÁÉÍÓÚÑ .]+$',p) or len(p)>40]
    add(id,titlecase(x),author,G(36805),ps)
tale('LA FLORECITA AZUL','florecita-azul','María del Pilar Sinués')
tale('CASILDA','casilda','Antonio de Trueba')
tale('TONY','tony','Enrique Pérez Escrich')
tale('EL PREMIO GORDO','premio-gordo','Emilia Pardo Bazán')
tale('EL LIBRO TALONARIO','libro-talonario','Pedro Antonio de Alarcón')
tale('EL PÁJARO EN LA NIEVE','pajaro-nieve','Armando Palacio Valdés')
tale('LA AJORCA DE ORO','ajorca-oro','Gustavo Adolfo Bécquer')

# ---- Martí, La Edad de Oro (1889)
M=L('19898')
def marti(t,nxt,id,title,note=''):
    a=find(M,'^'+re.escape(t)+'$',150); e=find(M,'^'+re.escape(nxt)+'$',a+1)
    ps=paras(M[a+1:e]); ps=[p for p in ps if not re.match(r'^\(?(Del francés|Cuento de magia|Versión libre|A mademoiselle)',p)]; add(id,title,'José Martí, La Edad de Oro, 1889',G(19898),ps,note)
marti('Meñique','Cada uno a su oficio','menique','Meñique','Martí\'s Spanish version of a French fairy tale by Laboulaye.')
marti('Bebé y el señor don Pomposo','La última página','bebe-pomposo','Bebé y el señor don Pomposo')
marti('Nené traviesa.','La perla de la mora','nene-traviesa','Nené traviesa')
marti('El camarón encantado','El Padre las Casas.','camaron-encantado','El camarón encantado','Martí\'s Spanish version of a French fairy tale by Laboulaye.')
marti('La muñeca negra','Cuentos de elefantes','muneca-negra','La muñeca negra')
marti('Los dos ruiseñores','La galería de las máquinas','dos-ruisenores','Los dos ruiseñores','Martí\'s free Spanish version of Andersen\'s "The Nightingale".')

# ---- Coloma, Ratón Pérez
P=L('36558'); a=find(P,r'^Entre la muerte del rey'); e=find(P,r'^Biblioteca de RAZÓN',a)
add('raton-perez','Ratón Pérez','Luis Coloma',G(36558),paras(P[a:e]),'The original tooth-mouse story, written for the young King Alfonso XIII.')

# ---- Pérez Escrich, Fortuna (learner edition, 1920)
Fo=L('16372'); a=find(Fo,r'^CAPÍTULO PRIMERO$'); e=find(Fo,r'^NOTES$',a)
add('fortuna','Fortuna: historia de un perro','Enrique Pérez Escrich',G(16372),paras(Fo[a:e],heads=()))

# ---- Quiroga
Q=L('13507')
def quiroga(t,nxt,id,title):
    a=find(Q,'^#'+t+'#$'); e=find(Q,'^#'+nxt+'#$',a+1)
    add(id,title,'Horacio Quiroga, Cuentos de amor de locura y de muerte, 1917',G(13507),paras(Q[a+1:e]))
quiroga('EL ALMOHADON DE PLUMA','EL PERRO RABIOSO','almohadon','El almohadón de pluma')
quiroga('A LA DERIVA','LA INSOLACION','a-la-deriva','A la deriva')
quiroga('LA GALLINA DEGOLLADA','LOS BUQUES SUICIDANTES','gallina-degollada','La gallina degollada')
quiroga('YAGUAÍ','LOS PESCADORES DE VIGAS','yaguai','Yaguaí')

# ---- Galdós, La novela en el tranvía
N=L('53355'); a=find(N,r'^B\. Pérez Galdós'); e=find(N,r'^End of Project',a)
add('novela-tranvia','La novela en el tranvía','Benito Pérez Galdós',G(53355),paras(N[a+1:e]))
# ---- Marianela
Ma=L('17340'); a=find(Ma,r'^-I-$'); e=find(Ma,r'^FIN DE',a)
add('marianela','Marianela','Benito Pérez Galdós',G(17340),paras(Ma[a:e]))
# ---- Pepita Jiménez
Pe=L('17223'); a=find(Pe,r'^El señor deán de la catedral'); e=find(Pe,r'^End of the Project',a)
add('pepita-jimenez','Pepita Jiménez','Juan Valera',G(17223),paras(Pe[a:e]))
# ---- Lazarillo
La=L('320'); a=find(La,r'^Prólogo$'); e=find(La,r'^End of the Project',a)
add('lazarillo','Lazarillo de Tormes','Anónimo (1554)',G(320),paras(La[a:e],heads=('Prólogo',)),'Sixteenth-century Spanish, with some old spellings.')
json.dump(SHELF,open(O+'_ids.json','w'))
print(len(SHELF))

# ---- Laval, Cuentos populares en Chile (1923): folk versions of classic tale types
C=L('63424')
def laval(num,id,title):
    a=find(C,r'^%d\. '%num,60); e=find(C,r'^%d\. '%(num+1),a+1)
    ps=paras(C[a+1:e]); ps=[re.sub(r'\[[A-Z]\]|\{\*\}','',p) for p in ps]
    add(id,title,'Ramón A. Laval, Cuentos populares en Chile, 1923',G(63424),ps,'Folk tale written down as it was told in Chile around 1910, so some words are Chilean and spoken.')
laval(14,'medio-pollo','El medio pollo')
laval(11,'minique','El Miñique')
laval(24,'gallarin','Gallarín y el gigante')
laval(23,'sapita','La sapita encantada')
laval(2,'pescadito','El pescadito encantado')
# ---- Las mil noches y una noche, t. 1 (Blasco Ibáñez's Spanish translation of Mardrus)
K=L('47287'); a=find(K,r'^HISTORIA DEL PESCADOR Y EL EFRIT$',1000); e=find(K,r'^HISTORIA DEL MANDADERO',a+1)
add('pescador-efrit','El pescador y el efrit','Las mil noches y una noche, t. 1 (trad. Vicente Blasco Ibáñez)',G(47287),paras(K[a+1:e]),'From The Thousand and One Nights. Includes the stories told inside it, as Scheherazade tells them night by night.')
json.dump(SHELF,open(O+'_ids.json','w'))
