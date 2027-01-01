# samples (epoch ms, pc) + dl_iterate_phdr -> ms per library and function, by phase
import sys,re,bisect,subprocess,collections,glob,os
from functools import lru_cache
def sh(*a): return subprocess.run(a,capture_output=True,text=True,errors='replace').stdout
@lru_cache(None)
def elf(f):
    if not os.path.exists(f): return None
    seg=[(int(a[2],16),int(a[5],16)) for a in (l.split() for l in sh('readelf','-lW',f).split('\n')) if a[:1]==['LOAD']]
    lo=min((s[0] for s in seg),default=0); hi=max((s[0]+s[1] for s in seg),default=0)
    S={}
    srcs=[(f,'-S'),(f,'-DS')]
    m=re.search(r'Build ID: (\w\w)(\w+)',sh('readelf','-n',f)); d=m and '/usr/lib/debug/.build-id/%s/%s.debug'%(m[1],m[2])
    if d and os.path.exists(d): srcs.append((d,'-S'))
    n={}
    for g,o in srcs:
        c=0
        for l in sh('nm',o,g).split('\n'):
            a=l.split()
            if len(a)==4 and a[2] in 'tTwWiuV': S.setdefault(int(a[0],16),(int(a[1],16),a[3].split('@')[0])); c+=1
        n[o+(' dbg' if g!=f else '')]=c
    K=sorted(S); print('out syms',os.path.basename(f),n)
    return lo,hi,K,S
def load(p,k):
    L=open('out/r/%s.maps'%p).read().split('\n'); t=[float(x)*1000 for x in L[0].split()]; M=[]
    for l in L[1:]:
        a,f=l.split(' ',1); e=elf(f)
        if e: M.append((int(a)+e[0],int(a)+e[1],int(a),f))
    M.sort(); B=[m[0] for m in M]; R=collections.Counter(); prev=None; memo={}
    for l in open('out/r/%s.txt'%p):
        a=l.split()
        if len(a)!=2: continue
        x=float(a[0]); v=int(a[1],16); dt=.25 if k=='n' else 0 if prev is None else min(x-prev,50); prev=x
        if not t[0]<=x<=t[2]: continue
        ph='I' if x<t[1] else 'W'; mode='j'
        if k=='e':
            if v>>61: mode='d' if v>>62&1 else 't' if v>>61&1 else 'i'
            v&=(1<<61)-1
        elif v>>63: R[ph,'j','[kernel]','']+=dt; continue
        q=memo.get(v)
        if q is None:
            i=bisect.bisect_right(B,v)-1; q=('[other]','')
            if i>=0 and v<M[i][1]:
                lo,hi,K,S=elf(M[i][3]); o=v-M[i][2]; j=bisect.bisect_right(K,o)-1; s='?'
                if j>=0: 
                    z,nm=S[K[j]]
                    if o<K[j]+max(z,16): s=nm
                    elif not z: s=nm+'~'
                q=(re.sub(r'\.cpython.*|[-.]\w{8}\.so.*|\.so.*','',os.path.basename(M[i][3])),s)
            memo[v]=q
        R[(ph,mode)+q]+=dt
    return R
for p in sys.argv[1:]:
  for k in 'en':
    T=collections.Counter(); g=glob.glob('out/r/%s.%s*.maps'%(p,k))
    for f in g:
        for a,b in load(os.path.basename(f)[:-5],k).items(): T[a]+=b/len(g)
    for ph in 'IW':
        Q={a:b for a,b in T.items() if a[0]==ph}; tot=sum(Q.values()); mo=collections.Counter(); lib=collections.Counter(); fn=collections.Counter(); fi=collections.Counter()
        for (_,m,l,s),b in Q.items():
            mo[m]+=b
            if m in 'dt': lib['<%s>'%m]+=b; continue
            lib[l]+=b; fn[l,s]+=b; fi[l,s]+=b*(m=='i')
        h='out %s %s %s'%(p,{'e':'emu','n':'nat'}[k],{'I':'import','W':'work'}[ph])
        print(h,'TOTAL %.0f ms; j translated, i interpreted, d decoding, t translating:'%tot,dict((a,round(b)) for a,b in mo.items()))
        print(h,'LIBS',', '.join('%s %.0f'%x for x in lib.most_common(14)))
        for (l,s),b in fn.most_common(40): 
            if b>tot*.003: print(h,'FN %7.0f (interp %6.0f) %s:%s'%(b,fi[l,s],l,s[:70]))
        # every libc/libm function, whatever its share
        for L in ('libc','libm','libz','libcrypto'):
            x=[(s,b) for (l,s),b in fn.most_common() if l==L]
            if x: print(h,'ALL',L,'%.0f:'%sum(b for _,b in x),' '.join('%s %.0f'%y for y in x[:25]))
