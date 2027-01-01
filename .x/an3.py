import re,collections
G=collections.Counter(); T=collections.Counter(); N=collections.Counter(); fn=collections.Counter(); W=collections.Counter()
O=collections.defaultdict(collections.Counter); t0=None; phase=collections.defaultdict(collections.Counter)
def native(s,d):
    l=s.lower()
    if 'kernel' in d or d.startswith('['): return 'kernel'
    if 'liftoff' in l: return 'liftoff compile'
    if 'turboshaft' in l or 'compiler::' in l or 'instructionselector' in l or 'registeralloc' in l or 'assembler' in l: return 'turbofan compile'
    if 'decoder' in l or 'wasmfull' in l or 'module' in l: return 'wasm decode/validate'
    if 'heap' in l or 'mark' in l or 'scaveng' in l or 'sweep' in l: return 'gc'
    if 'libc' in d: return 'libc '+s.split('+')[0][:24]
    if 'wasm::' in l: return 'wasm other'
    return 'other'
for l in open('s.txt'):
    m=re.match(r'\s*(.+?)\s+([\d.]+):\s*([0-9a-f]+)\s+(.*)\s+\(([^()]*(?:\([^)]*\))?[^()]*)\)\s*$',l)
    if not m: continue
    c,t,s,d=m[1],float(m[2]),m[4].strip(),m[5]; t0=t0 or t; T[c]+=1
    main=c in('MainThread','node'); b=s.split('+0x')[0]
    if s.startswith('JS:'):
        tier='liftoff' if 'liftoff' in b else 'turbofan' if 'turbofan' in b else 'js'
        if 'wasm-function' in b: k='generated '+tier
        elif tier!='js':
            f=b[3:].rsplit('-',2)[0]; k='blink '+(f if f in('FastRun','BlockDispatch','BuildBlock','DecodeRun','LoadInstruction2') else 'other')+' '+tier; fn[f]+=1
        else: k='js'; fn['js '+b[:80]]+=1
    else: k='node '+native(s,d); (N if main else W)[b[:110]]+=1
    (G if main else phase['helpers'])[k]+=1
    if main and k.startswith('generated') and '+0x' in s: O[k][min(int(s.rsplit('+0x',1)[1],16)//64,40)]+=1
    if main: phase[int((t-t0)//3)]['gen-l' if k=='generated liftoff' else 'gen-t' if k=='generated turbofan' else k.split()[1] if k.startswith('blink') else k[:12]]+=1
print('out threads ms',T.most_common(12))
for k,v in G.most_common(40): print('out main',v,k)
for k,v in phase.pop('helpers').most_common(20): print('out helper',v,k)
for k in sorted(phase): print('out t',k*3,phase[k].most_common(9))
for k,v in fn.most_common(60): print('fn',v,k)
for k,v in N.most_common(90): print('mainnative',v,k)
for k,v in W.most_common(40): print('helpernative',v,k)
for k in O: print('out offset/64',k,sorted(O[k].items()))
