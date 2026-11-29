import json,sys,time,urllib.request,urllib.parse,urllib.error
UA='LectorShelfBot/0.1 (personal non-commercial reader; slow)'
def get(u):
    for i in range(40):
        try:
            r=urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':UA}),timeout=60).read()
            time.sleep(4); return r
        except urllib.error.HTTPError as e:
            if e.code!=429: raise
            ra=int(e.headers.get('retry-after') or 15); print('429 wait',ra,file=sys.stderr); time.sleep(ra+3)
    raise Exception('gave up '+u)
def api(**p):
    p['format']='json'; return json.loads(get('https://es.wikisource.org/w/api.php?'+urllib.parse.urlencode(p)))
def search(q,n=10): return [(x['title'],x['wordcount']) for x in api(action='query',list='search',srlimit=n,srsearch=q)['query']['search']]
def links(t):
    d=api(action='parse',page=t,prop='links'); return [l['*'] for l in d['parse']['links'] if l['ns']==0]
def wikitext(t): return get('https://es.wikisource.org/w/index.php?action=raw&title='+urllib.parse.quote(t.replace(' ','_'))).decode()
def html(t):
    d=api(action='parse',page=t,prop='text',redirects=1); return d['parse']['text']['*']
