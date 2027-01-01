# samples of each event in generated code, by what the instruction is for. argv: rounds
import re,sys,collections,subprocess
S=collections.defaultdict(lambda:collections.defaultdict(collections.Counter))
for l in sys.stdin:
    m=re.match(r'\s*MainThread\s+[\d.]+:\s+(\d+)\s+(\S+)\s+[0-9a-f]+\s+JS:wasm-function\[(\d+)\]-\S+?\+0x([0-9a-f]+)\s+\((\S+)\)',l)
    if m and m[3]!='0': S[m[5]][m[2].rstrip(':')][int(m[4],16)]+=int(m[1])
n=int(sys.argv[1]); T=collections.defaultdict(collections.Counter); ex=collections.defaultdict(collections.Counter); tot=0
for d,E in S.items():
    o=subprocess.run(['objdump','-d','--no-show-raw-insn','-M','intel',d],capture_output=True,text=True).stdout
    I=[];base=None
    for l in o.split('\n'):
        m=re.match(r'\s*([0-9a-f]+):\s+(.*)',l)
        if m: a=int(m[1],16); base=a if base is None else base; I.append((a-base,m[2].split('#')[0].strip()))
    tot+=len(I); K=['']*len(I); N=len(I)
    def mark(i,k):
        if 0<=i<N and not K[i]: K[i]=k
    for i,(a,x) in enumerate(I):
        if a<0x60: mark(i,'entry')
        if re.search(r'shr\s+\w+,0xd$',x):
            for j in range(i-28,i+42):
                if 0<=j<N and not re.search(r'0x1ffe0',I[j][1]): mark(j,'leave')
        if 'push' in x or re.match(r'ret|leave',x): mark(i,'entry')
    for i,(a,x) in enumerate(I):
        if re.search(r'and\s+\w+,0x1ffe0$',x):
            K[i]='tlb addr'; r=re.search(r'and\s+(\w+),',x)[1]
            for j in range(i-1,max(0,i-4),-1):
                if re.search(r'shr\s+%s,0x7$'%r,I[j][1]): K[j]='tlb addr'; 
            j=i-2
            if j>=0 and re.match(r'mov\s+\w+,\w+$',I[j][1]): K[j]='tlb addr'
        m=re.match(r'(mov|sub|cmp|add)\s+(.*?),?(?:[QD]WORD PTR )\[(.*?)\]',x)
        if re.search(r'PTR \[r\w+\+r\w+\*1\+0x[0-9a-f]{6,}\]',x) and re.match(r'(mov|sub|add|cmp)\s+r?e?\w+,',x):
            K[i]='tlb delta load' if 'DWORD PTR' in x and 'QWORD' not in x else 'tlb tag load'
            if 'QWORD' in x and i+1<N and re.match(r'sub',I[i+1][1]): K[i+1]='tlb test'
            if 'DWORD PTR' in x and 'QWORD' not in x and i+1<N and re.match(r'add\s+\w+,\w+$',I[i+1][1]): K[i+1]='tlb add'
        if re.match(r'cmp\s+\w+,0xfffffffffffff[0-9a-f]{3}$',x):
            K[i]='tlb test'
            if i+1<N: K[i+1]='tlb test'
        if re.match(r'lea\s+\w+,\[r\w+\+r\w+\*1\]$',x): mark(i,'tlb add')
    for i,(a,x) in enumerate(I):
        if K[i]: continue
        op=x.split()[0] if x else ''
        m=re.search(r'\[([^\]]*)\]',x); M=m[1] if m else ''; st=bool(re.match(r'\w+\s+(?:\w+ PTR )\[',x)) and op.startswith(('mov','vmov'))
        g=re.match(r'r\w+\+r\w+\*1\+0x([0-9a-f]+)$',M)
        if 'rbp' in M and 'PTR' in x: k='spill '+('store' if st else 'load')
        elif op=='nop': k='nop'
        elif g and 'PTR' in x and int(g[1],16)<0xa0: k='guest reg '+('store' if st else 'load')
        elif g and 'PTR' in x: k='machine/xmm '+('store' if st else 'load')
        elif re.match(r'r\w+(\+r\w+\*1)?$',M) and 'PTR' in x: k='guest mem '+('store' if st else 'load')
        elif 'PTR' in x and not M.startswith('rip') and not op.startswith('j'): k='const addr mem'
        elif op=='jmp': k='jmp table' if '[' in x else 'jmp'
        elif op[0:1]=='j': k='jcc'
        elif op=='mov': k='reg move'
        elif op in('cmp','test'): k='cmp/test'
        elif op=='lea': k='lea'
        else: k='alu'
        K[i]=k
    at={a:i for i,(a,_) in enumerate(I)}
    for e,c in E.items():
        for a,p in c.items():
            i=at.get(a); k=K[i] if i is not None else '?'; T[e][k]+=p
            if e.startswith('mem_load') and i is not None: ex[k][re.sub(r'\br\w+\b|\be\w\w\b','R',I[i][1])[:70]]+=p
ks=sorted({k for c in T.values() for k in c},key=lambda k:-T[sorted(T)[0]][k]); es=sorted(T)
print('out cls functions',len(S),'instructions in them',tot); print('out cls %-18s'%'M per round',' '.join('%22s'%e.split('/')[0][:22] for e in es))
for k in ks: print('out cls %-18s'%k,' '.join('%22.2f'%(T[e][k]/n/1e6) for e in es))
print('out cls %-18s'%'all',' '.join('%22.2f'%(sum(T[e].values())/n/1e6) for e in es))
for k,c in ex.items():
    if sum(c.values())/n>3e5: print('out miss',k,[(x,round(v/n/1e6,2)) for x,v in c.most_common(4)])
