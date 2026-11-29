import re,html,sys
def header(s):
    m=re.search(r'<div[^>]*class="[^"]*ws-header[^"]*"[^>]*>(.*?)</table>',s,re.S) 
    t=re.sub(r'<[^>]+>',' ',s[:6000]); return re.sub(r'\s+',' ',html.unescape(t))[:700]
def paras(s):
    s=re.sub(r'<(script|style)[^>]*>.*?</\1>','',s,flags=re.S)
    s=re.sub(r'<span[^>]*class="[^"]*(pagenum|ws-pagenum)[^"]*"[^>]*>.*?</span>','',s,flags=re.S)
    s=re.sub(r'<sup[^>]*>.*?</sup>','',s,flags=re.S)
    ps=re.findall(r'<p[^>]*>(.*?)</p>|<div class="poem">(.*?)</div>',s,re.S)
    out=[]
    for a,b in ps:
        x=a or b; x=re.sub(r'<br ?/?>','\n',x); x=re.sub(r'<[^>]+>','',x); x=html.unescape(x)
        x='\n'.join(re.sub(r'[ \t\xa0]+',' ',l).strip() for l in x.split('\n')).strip()
        x=re.sub(r'\n{2,}','\n',x)
        if x: out.append(x)
    return out
if __name__=='__main__':
    s=open(sys.argv[1]).read(); print(header(s)); print('---'); p=paras(s); print(len(p)); print('\n||'.join(p[:4])); print('...'); print('\n||'.join(p[-3:]))
