# nearest symbol for a FILE offset in an ELF32 (.symtab if present, else .dynsym)
#   python -I sym.py <elf> <hexoff> [<hexoff> ...]
import sys, struct
b = open(sys.argv[1], 'rb').read()
shoff, = struct.unpack_from('<I', b, 32); shentsize, shnum, shstrndx = struct.unpack_from('<HHH', b, 46)
phoff, = struct.unpack_from('<I', b, 28); phnum, = struct.unpack_from('<H', b, 44)
loads = []
for i in range(phnum):
    t, off, va, pa, fsz, msz = struct.unpack_from('<IIIIII', b, phoff + i * 32)
    if t == 1: loads.append((off, va, fsz))
def o2v(o):
    for off, va, fsz in loads:
        if off <= o < off + fsz: return o - off + va
secs = [struct.unpack_from('<IIIIIIIIII', b, shoff + i * shentsize) for i in range(shnum)]
syms = []
for typ in (2, 11):
    for s in secs:
        if s[1] != typ: continue
        strs = secs[s[6]]
        for k in range(s[5] // 16):
            nm, val, size, info, oth, shn = struct.unpack_from('<IIIBBH', b, s[4] + k * 16)
            if val and (info & 0xf) in (1, 2):
                e = b.index(b'\0', strs[4] + nm); syms.append((val, size, b[strs[4] + nm:e].decode(errors='replace')))
    if syms: break
syms.sort()
for h in sys.argv[2:]:
    v = o2v(int(h, 16)) if not h.startswith("v") else int(h[1:], 16)
    if v is None: v = int(h, 16)
    best = None
    for val, size, name in syms:
        if val <= v: best = (val, size, name)
        else: break
    print(h, hex(v) if v else '?', (best[2] + '+0x%x' % (v - best[0])) if best else '?')
