# static.py <elf> <base> <out>: every block of the file's .text from its disassembly alone (no profile), 64 neighbours a region
import sys,re,struct,subprocess
elf,base,out,name=sys.argv[1],int(sys.argv[2],0),sys.argv[3],sys.argv[4].encode()  # base: vaddr 0 -> file offset
L=set(); prev=None; lo=hi=None; n=0
for l in subprocess.Popen(['objdump','-d','--no-show-raw-insn','-j','.text',elf],stdout=subprocess.PIPE,text=True).stdout:
    m=re.match(r'\s*([0-9a-f]+):\s+(\S+)\s*(\S*)',l)
    if not m: continue
    a=int(m[1],16); op=m[2]; n+=1; lo=lo if lo is not None else a; hi=a
    if op in('bnd','notrack','rep','repz') : op=m[3] or op
    if prev and not op.startswith('nop') and op not in('cs','data16','xchg','int3'): L.add(a); prev=False
    elif op=='endbr64': L.add(a)
    if op.startswith('j') or op.startswith('call'):
        t=re.search(r'\s([0-9a-f]+) <',l)
        if t: L.add(int(t[1],16))
        if op=='jmp' or op.startswith('call'): prev=True
    elif op.startswith('ret') or op=='hlt': prev=True
for l in subprocess.run(['readelf','-rW',elf],capture_output=True,text=True).stdout.split('\n'):
    m=re.search(r'R_X86_64_RELATIVE\s+([0-9a-f]+)',l)
    if m and lo<=int(m[1],16)<=hi: L.add(int(m[1],16))
L=sorted(x for x in L if lo<=x<=hi); f=open(out,'wb'); f.write(struct.pack('<2I',1,len(name))+name)
for i in range(0,len(L),64):
    g=L[i:i+64]; f.write(struct.pack('<3I',0,len(g),0)+b''.join(struct.pack('<Q',(x+base)|1<<63) for x in g))
print('out static',elf,'text bytes',hi-lo,'instructions',n,'blocks',len(L))
