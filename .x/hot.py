# the hot parts of top.txt: every line within 6 of one with samples; first function whole
import sys
fn=[]; cur=None
for l in open(sys.argv[1]):
    if l.startswith('####'): cur=[l.rstrip()]; fn.append(cur)
    elif cur is not None and l.strip(): cur.append(l.rstrip())
out=0
for k,f in enumerate(fn):
    print('ANN',f[0]); keep=[False]*len(f)
    for i,l in enumerate(f[1:],1):
        if l[:4].strip() and (k<4 or int(l[:4])>1):
            for j in range(max(1,i-6),min(len(f),i+7)): keep[j]=True
    if k==0: keep=[True]*min(len(f),2500)+[False]*max(0,len(f)-2500)
    last=True
    for i,l in enumerate(f):
        if keep[i] and i: print('ANN',l); out+=1
        elif last and i: print('ANN ...')
        last=keep[i]
    if out>9000: break
