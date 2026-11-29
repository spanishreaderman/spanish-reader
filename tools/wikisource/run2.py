import sys,json,re;sys.path.insert(0,'/tmp/claude-0/shelf2')
import nights, modern as M
O='/home/user/spanish-reader/shelf/'
A='Las mil noches y una noche (trad. Vicente Blasco Ibáñez de la versión de J. C. Mardrus)'
def save(id,title,ps,src,note):
    ps=[M.modern(re.sub(r'[ \t]+',' ',p).strip()) for p in ps]
    ps=[p for p in ps if p]
    json.dump({'id':id,'title':title,'author':A,'src':src,'note':note,'paras':ps},open(O+id+'.json','w'),ensure_ascii=False,separators=(',',':'))
    w=sum(len(re.findall(r'[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+',p)) for p in ps); print(id,len(ps),w); return w
ps=nights.story(699,744,r'ALADINO',r'PARABOLA|PARÁBOLA')
i=next(i for i,p in enumerate(ps) if 'cuanto sé acerca de Aladino' in p); ps=ps[:i+1]
W={}
W['aladino']=save('aladino','Aladino y la lámpara mágica',ps,'https://es.wikisource.org/wiki/Las_mil_y_una_noches:699','From The Thousand and One Nights, as Scheherazade tells it night by night. Long: about the length of a short novel.')
ps=nights.story(820,830,r'ALI BABA',r'LOS ENCUENTROS')
i=next(i for i,p in enumerate(ps) if 'cuanto sé de la historia de Alí Babá' in p); ps=ps[:i+1]
W['ali-baba']=save('ali-baba','Alí Babá y los cuarenta ladrones',ps,'https://es.wikisource.org/wiki/Las_mil_y_una_noches:820','From The Thousand and One Nights, as Scheherazade tells it night by night.')
json.dump(W,open('/tmp/claude-0/shelf2/words2.json','w'))
