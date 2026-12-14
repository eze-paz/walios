# One shard of node's WHOLE test/parallel, straight from the source tarball (nothing extracted):
# test/common + fixtures <=512KB + every test whose index in the sorted list is i mod n, plus list.txt.
# Usage: python -I mk-shard.py <node-vX.tar.gz> <out.tar.gz> <i> <n>
#        python -I mk-shard.py <node-vX.tar.gz> --count        (prints how many tests there are)
import sys, tarfile, io
src = sys.argv[1]
with tarfile.open(src, 'r:gz') as t:
    members = t.getmembers()
    root = members[0].name.split('/')[0] + '/'
    par = sorted(m.name[len(root):] for m in members if m.isfile() and m.name.startswith(root + 'test/parallel/test-')
                 and m.name.endswith(('.js', '.mjs')) and m.name.count('/') == 3)
    if sys.argv[2] == '--count':
        print(len(par)); sys.exit(0)
    out, i, n = sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    pick = [p for k, p in enumerate(par) if k % n == i]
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
print(len(par), 'tests; shard', i, 'of', n, 'has', len(pick))
