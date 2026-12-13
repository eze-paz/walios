# Build nt.tar.gz straight from the node source tarball (nothing extracted to disk):
# test/common + fixtures <=512KB + an evenly spread sample of test/parallel, plus list.txt.
# Usage: python -I mk-nt.py <node-vX.tar.gz> <out.tar.gz> <n> [offset]
import sys, tarfile, io
src, out, n = sys.argv[1], sys.argv[2], int(sys.argv[3])
off = int(sys.argv[4]) if len(sys.argv) > 4 else 0
with tarfile.open(src, 'r:gz') as t:
    members = t.getmembers()
    root = members[0].name.split('/')[0] + '/'
    par = sorted(m.name[len(root):] for m in members if m.isfile() and m.name.startswith(root + 'test/parallel/test-')
                 and m.name.endswith(('.js', '.mjs')) and m.name.count('/') == 3)
    step = max(1, len(par) // n)
    pick = sorted({par[(i * step + off) % len(par)] for i in range(n)})
    want = set(pick)
    with tarfile.open(out, 'w:gz') as o:
        for m in members:
            rel = m.name[len(root):]
            if not (m.isfile() or m.isdir()): continue
            keep = (rel.startswith('test/common/') or rel in want
                    or (rel.startswith('test/fixtures/') and m.size <= 512 * 1024))
            if not keep: continue
            m2 = tarfile.TarInfo(rel); m2.size = m.size if m.isfile() else 0
            m2.type = m.type; m2.mode = m.mode; m2.mtime = m.mtime
            o.addfile(m2, t.extractfile(m) if m.isfile() else None)
        lst = ('\n'.join(pick) + '\n').encode()
        ti = tarfile.TarInfo('list.txt'); ti.size = len(lst); o.addfile(ti, io.BytesIO(lst))
print(len(par), 'tests; picked', len(pick))
