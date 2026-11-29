import csv,collections,json,gzip,re,os,sys
D=sys.argv[1]; OUT=sys.argv[2]
# ---- dictionary
entries=collections.OrderedDict()
cur=None;pos=None
def add_gloss(g):
    g=re.sub(r'\s*\[\+[^\]]*\]','',g).strip()
    if len(g)>140: g=g[:137]+'…'
    if not g: return
    lst=entries[cur]
    if not lst or lst[-1][0]!=pos: lst.append([pos])
    if len(lst[-1])<=4 and g not in lst[-1][1:]: lst[-1].append(g)
for line in open(f'{D}/es-en.data',encoding='utf-8'):
    line=line.rstrip('\n')
    if line=='_____': cur=None; continue
    if cur is None:
        cur=line; entries.setdefault(cur,[]); pos=None; continue
    if line.startswith('pos: '): pos=line[5:]; continue
    if line.startswith('  gloss: '): add_gloss(line[9:])
POSMAP={'v':'verb','n':'noun','adj':'adj','adv':'adv','prep':'prep','conj':'conj','pron':'pron','art':'art','interj':'interj','prop':'name','num':'num','determiner':'det','phrase':'phrase','prep_phrase':'phrase','proverb':'saying','contraction':'contr','suffix':'suffix','prefix':'prefix','abbrev':'abbr','particle':'particle','v_phrase':'phrase'}
d={}
for w,lst in entries.items():
    lst=[x for x in lst if len(x)>1]
    if not lst: continue
    if w.count(' ')>5: continue
    # drop entries that are only “form of” noise when a lemma exists? keep.
    d[w]=[[POSMAP.get(x[0],x[0])]+x[1:] for x in lst[:3]]
s=json.dumps(d,ensure_ascii=False,separators=(',',':')).encode()
open(f'{OUT}/dict.json','wb').write(s)
print('dict',len(d),len(s)/1e6,len(gzip.compress(s))/1e6)
# ---- forms
rows=[];forms=set()
for row in csv.reader(open(f'{D}/es_allforms.csv',encoding='utf-8')):
    form,p,lemmas=row[0],row[1],row[2:]
    if ' ' in form: continue
    forms.add(form); rows.append((form,p,lemmas))
fl=collections.defaultdict(set)
for form,p,lemmas in rows:
    fl[form].update(lemmas); fl[form].add(form)
def strip_acc(s): return s.translate(str.maketrans('áéíóú','aeiou'))
CL=r'(me|te|se|nos|os|lo|la|le|los|las|les)$'
by=collections.defaultdict(set)
for form,p,lemmas in rows:
    others=[l for l in lemmas if l!=form]
    if not others: continue
    if p=='v':
        base=form; ok=False
        for k in range(3):
            mm=re.match(r'^(.*)'+CL,base)
            if not mm: break
            base=mm.group(1)
            if any(set(others)<=fl.get(b,set()) for b in (base,strip_acc(base))): ok=True; break
        if ok: continue
    for l in others: by[l].add(form)
def enc(l,fs):
    out=[]
    for f in sorted(fs):
        p=os.path.commonprefix([l,f]); out.append((str(len(p)) if len(p)!=len(l) else '')+f[len(p):])
    return out
fm={l:'|'.join(enc(l,fs)) for l,fs in by.items()}
s=json.dumps(fm,ensure_ascii=False,separators=(',',':')).encode()
open(f'{OUT}/forms.json','wb').write(s)
print('forms',len(fm),len(s)/1e6,len(gzip.compress(s))/1e6)
# ---- frequency rank of lemmas (top 25k)
rank=[r['spanish'] for r in csv.DictReader(open(f'{D}/frequency.csv',encoding='utf-8'))]
s=json.dumps(rank,ensure_ascii=False,separators=(',',':')).encode()
open(f'{OUT}/freq.json','wb').write(s); print('freq',len(rank),len(s)/1e6)
