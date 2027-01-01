
import re,collections,subprocess,sys
C=collections.defaultdict(collections.Counter); t0=None; S=collections.defaultdict(collections.Counter); name={}
for l in open('s.txt'):
    m=re.match(r'\s*(\S+)\s+([\d.]+):\s*([0-9a-f]+)\s+(.*)\s+\(([^()]*(?:\([^)]*\))?[^()]*)\)\s*$',l)
    if not m: continue
    c,t,s,d=m[1],float(m[2]),m[4].strip(),m[5]; t0=t0 or t
    if c!='MainThread': k='workers'
    elif s.startswith('JS:wasm-function[0]-'): k='j'
    elif s.startswith('JS:wasm-function'): k='gen-'+s.split('+')[0].rsplit('-',1)[-1]
    elif s.startswith('JS:'): k='blink-'+s.split('+')[0].rsplit('-',1)[-1]
    else: k='node'
    C[int((t-t0)//2)][k]+=1
    if k=='gen-turbofan' and t-t0>6 and '+0x' in s: S[d][int(s.rsplit('+0x',1)[1],16)]+=1; name[d]=s.rsplit('+',1)[0]
K=['gen-liftoff','gen-turbofan','j','blink-liftoff','blink-turbofan','node','workers']
print('ms per 2 s:',K)
for i in sorted(C): print(i*2,[C[i][k] for k in K])
tot=sum(sum(v.values()) for v in S.values()); top=sorted(S.items(),key=lambda x:-sum(x[1].values()))
print('generated samples after 6 s',tot,'functions',len(S),'top10',sum(sum(v.values()) for _,v in top[:10]),'top50',sum(sum(v.values()) for _,v in top[:50]),'top200',sum(sum(v.values()) for _,v in top[:200]))
mn=collections.Counter(); sz=0; cat=collections.Counter(); out=open('top.txt','w')
for n,(d,v) in enumerate(top[:400]):
    o=subprocess.run(['objdump','-d','--no-show-raw-insn','-M','intel',d],capture_output=True,text=True).stdout
    ins=[]; base=None
    for l in o.split('\n'):
        m=re.match(r'\s*([0-9a-f]+):\s+(.*)',l)
        if m:
            a=int(m[1],16); base=a if base is None else base; ins.append((a-base,m[2].strip()))
    sz+=len(ins); A={a:i for i,(a,_) in enumerate(ins)}
    w=sum(v.values())
    if n<14:
        out.write('\n#### %s %s samples %d, %d instructions\n'%(d.split('/')[-1],name[d],w,len(ins)))
        for a,x in ins: out.write('%4s %5x  %s\n'%(v.get(a,''),a,x))
    for a,c in v.items():
        i=A.get(a)
        if i is None: cat['?']+=c; continue
        x=ins[i][1]; op=x.split()[0]; mn[op]+=c; r=x[len(op):]
        if 'rbp' in r and '[' in r: k='spill slot '+('store' if r.strip().split(',')[0].count('[') else 'load')
        elif op.startswith('j'): k='jump '+('indirect' if '[' in r or re.match(r'\s*r\w+$',r) else 'cond' if op!='jmp' else 'plain')
        elif op in('cmp','test'): k=op+(' mem' if '[' in r else '')
        elif '[' in r: k='mem '+('store' if r.strip().split(',')[0].count('[') else 'load')
        elif op=='mov' : k='reg move'
        else: k='alu'
        cat[k]+=c
print('code instructions in the top 400:',sz); print(cat.most_common(30)); print(mn.most_common(40))
