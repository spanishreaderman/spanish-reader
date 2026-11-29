import sys;sys.path.insert(0,'/tmp/claude-0/shelf2')
from build import *
import re
B='Charles Perrault, Cuentos de hadas, 1883 (trad. Teodoro Baró)'
WS=lambda t:'https://es.wikisource.org/wiki/'+t.replace(' ','_')
N='Spanish translation from 1883. Old accents were updated to modern spelling (vivia → vivía, á → a).'
def dash(ps): return [re.sub(r'^— ',"—",p) for p in ps]
R={}
R['caperucita']=build('caperucita','Caperucita Roja (Perrault, Baró tr.).html','Caperucita roja',B,WS('Caperucita Roja (Perrault, Baró tr.)'),N,dash)
R['gato-botas']=build('gato-botas','El gato con botas (Baró tr.).html','El gato con botas',B,WS('El gato con botas (Baró tr.)'),N+' In this version the cat is called Maese Zapirón and his master the Marqués de la Chirimía.',dash)
R['cenicienta']=build('cenicienta','La Cenicienta (Perrault, Baró tr.).html','La Cenicienta',B,WS('La Cenicienta (Perrault, Baró tr.)'),N,dash)
R['bella-durmiente']=build('bella-durmiente','La hermosa durmiente.html','La hermosa durmiente (La bella durmiente)',B,WS('La hermosa durmiente'),N+' Perrault\'s full version, which goes on past the wedding to the ogre queen.',dash)
def pfix(ps):
    ps=dash(ps); ps[0]='¡Qué'+ps[0][2:] if ps[0].startswith('ue hermoso') else ps[0]; return ps
R['patito-feo']=build('patito-feo','El patito feo.html','El patito feo','Hans Christian Andersen, Cuentos de Andersen, 1908 (trad. José Roca y Roca)',WS('El patito feo'),'Spanish translation from 1908. Old accents were updated to modern spelling (á → a).',pfix)
import json; json.dump({k:v[1] for k,v in R.items()},open('/tmp/claude-0/shelf2/words1.json','w'))
