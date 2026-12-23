# localize.py <object.wasm> <main name, 16 characters>: every symbol the object defines becomes local to it (two programs
# in one link have their own `priv`, `main_loop`...), but its main, renamed. Both edits keep the length, so nothing moves.
import sys
path, new = sys.argv[1], sys.argv[2].encode()
OLD = b'__main_argc_argv'
assert len(new) == len(OLD), 'the name needs %d characters' % len(OLD)
b = bytearray(open(path, 'rb').read())
def leb(p):
    v = s = 0
    while True:
        c = b[p]; p += 1; v |= (c & 127) << s; s += 7
        if c < 128: return v, p
i, local, mains, seen = 8, 0, 0, False
while i < len(b):
    sec = b[i]; n, p = leb(i + 1); end = p + n; i = end
    if sec: continue
    l, p = leb(p)
    if bytes(b[p:p + l]) != b'linking': continue
    seen = True; p += l; ver, p = leb(p); assert ver == 2, ver
    while p < end:
        sub = b[p]; n, p = leb(p + 1); nxt = p + n
        if sub == 8:   # the symbol table
            count, p = leb(p)
            for _ in range(count):
                kind = b[p]; fl = p + 1; flags, p = leb(fl); undef = flags & 0x10; name = None
                if kind == 1:   # data
                    l, p = leb(p); name = (p, l); p += l
                    if not undef:
                        for _ in range(3): _v, p = leb(p)
                elif kind == 3: _v, p = leb(p)   # section
                else:   # function, global, tag, table
                    _v, p = leb(p)
                    if not undef or flags & 0x40: l, p = leb(p); name = (p, l); p += l
                if undef or kind == 3: continue
                if name and bytes(b[name[0]:name[0] + name[1]]) == OLD: b[name[0]:name[0] + 16] = new; mains += 1; continue
                b[fl] = (b[fl] & ~3 & 0xff) | 2; local += 1   # the binding is in the low bits of the first byte
            assert p == nxt, (p, nxt)
        p = nxt
assert seen and mains == 1, ('main', mains)
open(path, 'wb').write(b)
print(path, local, 'symbols made local')
