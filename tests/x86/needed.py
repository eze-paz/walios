# DT_NEEDED closure of ELF32 binaries inside an extracted root. Prints the root-relative files
# (libraries resolved through the root's symlink manifest), one per line.
#   python -I needed.py <root> <elf-rel> [<elf-rel> ...]
import sys, os, struct, json, posixpath
root = sys.argv[1]
links = {('/' + l): t for l, t, s in json.load(open(os.path.join(root, '.symlinks.json')))}
for top in ('bin', 'sbin', 'lib', 'lib32'): links['/' + top] = 'usr/' + top
def resolve(p):
    for _ in range(40):
        parts = [x for x in p.split('/') if x]; cur = ''; changed = False
        for i, x in enumerate(parts):
            cur += '/' + x
            if cur in links:
                t = links[cur]; base = t if t.startswith('/') else posixpath.join(posixpath.dirname(cur), t)
                p = posixpath.normpath(base + '/' + '/'.join(parts[i + 1:])); changed = True; break
        if not changed: return p
    return p
def needed(path):
    b = open(path, 'rb').read()
    if b[:4] != b'\x7fELF' or b[4] != 1: return [], []
    phoff, = struct.unpack_from('<I', b, 28); phnum, = struct.unpack_from('<H', b, 44)
    loads, dyn = [], None
    for i in range(phnum):
        t, off, va, pa, fsz, msz = struct.unpack_from('<IIIIII', b, phoff + i * 32)
        if t == 1: loads.append((va, off, fsz))
        if t == 2: dyn = (off, fsz)
    if not dyn: return [], []
    def v2o(va):
        for lva, off, fsz in loads:
            if lva <= va < lva + fsz: return va - lva + off
    ents = []; strtab = None
    for k in range(dyn[1] // 8):
        tag, val = struct.unpack_from('<iI', b, dyn[0] + k * 8)
        if tag == 0: break
        ents.append((tag, val))
        if tag == 5: strtab = v2o(val)
    def s(o): e = b.index(b'\0', strtab + o); return b[strtab + o:e].decode()
    return [s(v) for t, v in ents if t == 1], [s(v) for t, v in ents if t in (15, 29)]
dirs = ['/usr/lib/i386-linux-gnu', '/usr/lib', '/usr/lib/chromium', '/usr/lib/i386-linux-gnu/pulseaudio']
out, todo = set(), list(sys.argv[2:])
while todo:
    rel = todo.pop()
    real = resolve('/' + rel.lstrip('/'))
    if real in out: continue
    out.add(real)
    for n in needed(os.path.join(root, real.lstrip('/')))[0]:
        for d in dirs:
            cand = resolve(d + '/' + n)
            if os.path.isfile(os.path.join(root, cand.lstrip('/'))): todo.append(cand); break
        else: print('MISSING', n, 'for', rel, file=sys.stderr)
for x in sorted(out): print(x.lstrip('/'))
