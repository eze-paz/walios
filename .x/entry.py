import re,collections,subprocess
D=collections.defaultdict(collections.Counter); al=collections.Counter(); L=[]
for l in open('s.txt'):
    m=re.match(r'\s*(\S+)\s+([\d.]+):\s*([0-9a-f]+)\s+(.*)\s+\(([^()]*(?:\([^)]*\))?[^()]*)\)\s*$',l)
    if m and m[1] in('MainThread','node'): L.append((float(m[2]),m[4].strip(),m[5]))
last=max(t for t,_,_ in L)
for t,s,d in L:
    if t<last-5: continue   # the steady part
    k='j' if s.startswith('JS:wasm-function[0]-') else 'region' if s.startswith('JS:wasm-function') else s.split('+')[0][:30]
    al[k]+=1
    if k in('j','region') and '+0x' in s: D[(k,d)][int(s.rsplit('+0x',1)[1],16)]+=1
print('out last 5 s, main thread, samples',sum(al.values()),al.most_common(6))
T=collections.Counter(); ex={}
for (k,d),v in D.items():
    o=subprocess.run(['objdump','-d','--no-show-raw-insn','-M','intel',d],capture_output=True,text=True).stdout
    ins=[]; base=None
    for l in o.split('\n'):
        m=re.match(r'\s*([0-9a-f]+):\s+(.*)',l)
        if m: a=int(m[1],16); base=a if base is None else base; ins.append((a-base,m[2].strip()))
    end=next((a for a,x in ins if x.startswith('jmp') and re.search(r'\[|jmp +r',x)),0)  # br_table
    for a,c in v.items():
        T[k if k=='j' else 'region entry' if a<=end else 'region rest']+=c
        if a==0: T[k+' first instruction']+=c
    if k not in ex or sum(v.values())>sum(ex[k][1].values()): ex[k]=(ins,v)
print('out split',dict(T))
for k in ex:
    for a,x in ex[k][0][:44]: print('out',k,'%5d %4x %s'%(ex[k][1].get(a,0),a,x))
