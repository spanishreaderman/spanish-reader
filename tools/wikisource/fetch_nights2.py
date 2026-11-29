import sys,re,os;sys.path.insert(0,".")
from ws import *
for start in [715]:
    n=start
    while n<start+45:
        f='nights/%d.html'%n
        if not os.path.exists(f): open(f,'w').write(html('Las mil y una noches:%d'%n))
        s=open(f).read(); hs=[re.sub(r'<[^>]+>','',h) for h in re.findall(r'<h[234][^>]*>(.*?)</h[234]>',s)]
        print('##',n,hs,flush=True)
        if any('HISTORIA' in h.upper() and 'ALADINO' not in h.upper() for h in hs): break
        n+=1
print('ALLDONE')
