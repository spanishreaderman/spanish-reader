import json
M=json.load(open('metrics.json'))
B={
'pollo':('A1','A little chick thinks the sky has fallen and sets off to tell the king. Lots of repetition.','Chicken Little'),
'tres-osos':('A1','Goldilocks and the three bears, told in simple Spanish.',''),
'primeras-lecturas':('A1','26 short lessons about school, family, the months and the body, written for beginners.',''),
'tres-barcos':('A2','Three brothers, three ships and a princess. A folk tale.',''),
'principe-oso':('A2','A merchant\'s youngest daughter and an enchanted bear prince.',''),
'principe-jalma':('A2','A woodcutter\'s daughter, an enchanted prince and a wicked witch.',''),
'bolondron':('A2','A poor cobbler kills seven flies at one blow and is taken for a hero.',''),
'picapedrero':('A2','A stonecutter keeps wishing to be something greater.',''),
'cuentos-cortos':('A2','About thirty short, funny stories and anecdotes written for learners.',''),
'nene-traviesa':('B1','A little girl who would rather play than do her lessons gets into trouble.',''),
'muneca-negra':('B1','Piedad loves her old black doll more than any new toy.',''),
'dos-ruisenores':('B1','The emperor of China, a real nightingale and a mechanical one.',''),
'menique':('B1','The youngest and smallest of three brothers outwits a giant.',''),
'bebe-pomposo':('B1','Five-year-old Bebé, his poor cousin Raúl and a pompous visitor.',''),
'florecita-azul':('B1','An angel tells a child\'s soul the story of a small blue flower.',''),
'camaron-encantado':('B1','A poor woodcutter catches a magic shrimp, and his wife always wants more.',''),
'fortuna':('B1','A short novel about a stray dog sentenced to death and the boy who saves him.',''),
'pajaro-nieve':('B1','A blind musician\'s life and his love for his brother.',''),
'tony':('B2','A man remembers the loyal dog he once had.',''),
'libro-talonario':('B2','An old gardener tracks down the thief who stole his prize pumpkins.',''),
'premio-gordo':('B2','A ruined marquis, a shepherd and a winning lottery ticket.',''),
'casilda':('B2','The legend of the Moorish princess of Toledo who helped Christian captives.',''),
'ajorca-oro':('B2','A legend of Toledo: a man steals a gold bracelet from a statue of the Virgin.',''),
'raton-perez':('B2','The original story of the tooth mouse, written for the boy king Alfonso XIII.',''),
'novela-tranvia':('B2','On a Madrid tram, a man reads a scrap of newspaper and imagines a crime.',''),
'a-la-deriva':('B2','A man bitten by a snake drifts down the river looking for help. Very short.',''),
'almohadon':('B2','A young bride grows weaker every day. A classic horror story.',''),
'gallina-degollada':('B2','A dark story about a family and their four sons. Disturbing ending.',''),
'yaguai':('B2','A fox terrier struggles to survive a drought in the Misiones jungle.',''),
'marianela':('C1','A full novel: a blind young man, his guide Marianela, and an operation that may let him see.',''),
'pepita-jimenez':('C1','A full novel in letters: a young man training for the priesthood falls for a young widow.',''),
'lazarillo':('C2','The first picaresque novel (1554): a boy survives by serving a series of masters. Old Spanish.',''),
}
out=[]
for id,(lv,blurb,_) in B.items():
    d=json.load(open('out/'+id+'.json'))
    out.append({'id':id,'level':lv,'title':d['title'],'author':d['author'],'words':M[id]['words'],'blurb':blurb,'note':d['note'],'src':d['src']})
order=['A1','A2','B1','B2','C1','C2']
out.sort(key=lambda x:(order.index(x['level']),x['words']))
json.dump(out,open('/home/user/spanish-reader/shelf/index.json','w'),ensure_ascii=False,indent=0)
print(len(out), sum(1 for _ in out))
import collections;print(collections.Counter(x['level'] for x in out))
