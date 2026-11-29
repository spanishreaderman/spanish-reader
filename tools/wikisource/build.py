import sys,json,re
sys.path.insert(0,'/tmp/claude-0/shelf2')
import ext, modern as M
H='/tmp/claude-0/wstools/ht/'; O='/home/user/spanish-reader/shelf/'
def clean(p):
    p=re.sub(r'\[\s*\d+\s*\]','',p)
    p=re.sub(r'\s+([,.;:])',r'\1',p) if False else p
    p=p.replace('—«','—').replace('»','').replace('«','') if False else p
    if '\n' in p and max(len(l) for l in p.split('\n'))>70: p=p.replace('\n',' ')
    p=re.sub(r'[ \t]+',' ',p).strip()
    return M.modern(p)
def build(id,file,title,author,src,note='',fix=None,drop=None):
    ps=ext.paras(open(H+file).read())
    if drop: ps=[p for p in ps if not drop(p)]
    if fix: ps=fix(ps)
    ps=[clean(p) for p in ps]; ps=[p for p in ps if p]
    json.dump({'id':id,'title':title,'author':author,'src':src,'note':note,'paras':ps},open(O+id+'.json','w'),ensure_ascii=False,separators=(',',':'))
    w=sum(len(re.findall(r'[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+',p)) for p in ps)
    print(id,len(ps),'paras',w,'words'); return ps,w
