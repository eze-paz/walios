import re,collections,subprocess
S=collections.defaultdict(collections.Counter); nm={}
for l in open('s.txt'):
    m=re.match(r'\s*(\S+)\s+([\d.]+):\s*([0-9a-f]+)\s+(.*)\s+\(([^()]*(?:\([^)]*\))?[^()]*)\)\s*$',l)
    if not m or m[1]!='MainThread': continue
    s=m[4].strip()
    for f in('FastRun','BlockDispatch'):
        if s.startswith('JS:'+f+'-') and 'turbofan' in s and '+0x' in s:
            S[(f,m[5])][int(s.rsplit('+0x',1)[1],16)]+=1
out=open('two.txt','w')
for (f,d),v in sorted(S.items(),key=lambda x:-sum(x[1].values()))[:4]:
    o=subprocess.run(['objdump','-d','--no-show-raw-insn','-M','intel',d],capture_output=True,text=True).stdout
    ins=[];base=None
    for l in o.split('\n'):
        m=re.match(r'\s*([0-9a-f]+):\s+(.*)',l)
        if m: a=int(m[1],16); base=a if base is None else base; ins.append((a-base,m[2].strip()))
    w=sum(v.values()); out.write('\n#### %s samples %d, %d instructions\n'%(f,w,len(ins)))
    for a,x in ins: out.write('%4s %5x  %s\n'%(v.get(a,''),a,x))
    print('two',f,w,'instructions',len(ins)); 
    for a,c in v.most_common(25): print('two  ',c,hex(a),next((x for b,x in ins if b==a),'?')[:90])
