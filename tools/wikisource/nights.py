import re,html,sys
sys.path.insert(0,'/tmp/claude-0/shelf2')
import ext
D='/tmp/claude-0/wstools/nights/'
def blocks(n):
    s=open(D+'%d.html'%n).read()
    s=re.sub(r'<(script|style)[^>]*>.*?</\1>','',s,flags=re.S)
    s=re.sub(r'<span class="mw-editsection">.*?</span></span>','',s,flags=re.S)
    s=re.sub(r'<sup[^>]*>.*?</sup>','',s,flags=re.S)
    out=[]
    for m in re.finditer(r'<(h[234])[^>]*>(.*?)</\1>|<p[^>]*>(.*?)</p>|<div class="poem">(.*?)</div>',s,re.S):
        if m.group(1):
            t=html.unescape(re.sub(r'<[^>]+>','',m.group(2))).replace('[ editar ]','').replace('[editar]','')
            out.append(('h',re.sub(r'\s+',' ',t).strip()))
        else:
            x=m.group(3) or m.group(4); x=re.sub(r'<br ?/?>','\n',x); x=html.unescape(re.sub(r'<[^>]+>','',x))
            x='\n'.join(re.sub(r'[ \t\xa0]+',' ',l).strip() for l in x.split('\n')).strip(); x=re.sub(r'\n{2,}','\n',x)
            if x: out.append(('p',x))
    return out
def night_head(h):
    m=re.search(r'(\d+)',h); return '§ Noche %s'%m.group(1)
def story(first,last,start_pat,end_pat):
    ps=[]; on=False
    for n in range(first,last+1):
        for k,t in blocks(n):
            if k=='h' and re.search(start_pat,t,re.I) and not on: on=True; continue
            if k=='h' and end_pat and re.search(end_pat,t,re.I) and on: return ps
            if not on: continue
            if k=='h':
                if 'NOCHE' in t.upper(): ps.append(night_head(t))
                elif not re.search(start_pat,t,re.I): ps.append('§ '+t[:1]+t[1:].lower())
            else:
                if t in ('Ella dijo:',) : continue
                if t.startswith('En este momento de su narración, Schehrazada'): continue
                if t.startswith('Al príncipe Rolando Bonaparte'): continue
                ps.append(t)
    return ps
