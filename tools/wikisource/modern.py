import json,re
F=json.load(open('/home/user/spanish-reader/data/forms.json'))
W=set()
for lemma,enc in F.items():
    W.add(lemma)
    for e in enc.split('|'):
        m=re.match(r'^(\d+)(.*)$',e); W.add(lemma[:int(m.group(1))]+m.group(2) if m else lemma+e)
D=json.load(open('/home/user/spanish-reader/data/dict.json'))
W|=set(D.keys()) if isinstance(D,dict) else set()
RANK={w:i for i,w in reversed(list(enumerate(json.load(open('/home/user/spanish-reader/data/freq.json')))))}
ACC={'a':'á','e':'é','i':'í','o':'ó','u':'ú'}; UN={v:k for k,v in ACC.items()}
def strip(w): return ''.join(UN.get(c,c) for c in w)
def variants(w):
    b=strip(w); out={b}
    for i,c in enumerate(b):
        if c in ACC: out.add(b[:i]+ACC[c]+b[i+1:])
    out.discard(w); return out
FIX={'fué':'fue','dió':'dio','vió':'vio','fuí':'fui','pié':'pie','vá':'va','dí':'di','ví':'vi','é':'e','ó':'o','á':'a','ú':'u','fuése':'fuese','sonreir':'sonreír','reir':'reír','oir':'oír','ti':'ti','tí':'ti','mí':'mí','sóla':'sola','sólo':'solo','mia':'mía','mias':'mías','mio':'mío','mios':'míos','tia':'tía','tio':'tío','rio':'río','dias':'días','zapiron':'Zapirón','vente':'vente','vénte':'vente','escelentes':'excelentes','coláse':'colase','deperdian':'dependían','esceptuando':'exceptuando','estraño':'extraño','estraña':'extraña','espresion':'expresión'}
CH={}
def fixword(w):
    lw=w.lower()
    if lw in FIX: r=FIX[lw]
    elif lw in W:
        r=obs(lw)
        if not r: return w
    elif w[0].isupper(): return w
    else:
        c=[v for v in variants(lw) if v in W]
        if not c: return w
        def score(v):
            sv=D.get(v); real=bool(sv) and not obs(v)
            last=len(v)-1-max(v.rfind(x) for x in 'áéíóú')
            return (0 if real else 1, 0 if v in RANK else 1, 1 if last<=1 and not re.search(r'(ía|ían|ías|ío|íos|ón|ión)$',v) else 0)
        r=min(c,key=score)
    CH[lw]=r
    if r[0].isupper(): return r
    return r[0].upper()+r[1:] if w[0].isupper() else r
OBS=re.compile(r'^(?:obsolete|superseded|archaic|dated)? ?(?:spelling|misspelling|form)? ?(?:spelling )?of "([^"]+)"$')
def obs(w):
    sv=D.get(w)
    if not sv: return None
    tg=set()
    for pos in sv:
        for g in pos[1:]:
            m=re.match(r'^(?:misspelling|obsolete spelling|superseded spelling|archaic spelling|pre-reform spelling[^"]*) of "([^"]+)"',g)
            if not m: return None
            tg.add(m.group(1))
    return tg.pop() if len(tg)==1 else None
def modern(s): return re.sub(r'[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+',lambda m:fixword(m.group(0)),s)
