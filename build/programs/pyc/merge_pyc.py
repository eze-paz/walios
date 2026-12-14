# Merge walios-compiled unchecked-hash .pyc files into the bundle tarballs.
# usage: py -3.13 merge_pyc.py <pyc-build.tar> <srcdir> <outdir> bundle[:tag] ...
#   tag 'py' = bundle mounted at /py (members Lib/...), 'sp' = mounted at /site-packages (members ./...)
import sys, tarfile, io, os, gzip, time, _imp
MAGIC = b'+\x0e\r\n'                          # CPython 3.14 (walios python_cxx 3.14.7)
RAW = int.from_bytes(MAGIC, 'little')        # the key 3.14 uses for source_hash
build, srcdir, outdir = sys.argv[1:4]
specs = [s.split(':') for s in sys.argv[4:]]
pyc = {}
with tarfile.open(build) as t:
    for m in t.getmembers():
        if m.isfile():
            pyc[m.name] = t.extractfile(m).read()
TAG = 'cpython-314'
def norm(n): return n[2:] if n.startswith('./') else n
def pyc_of(n):
    d, f = os.path.split(n)
    return (d + '/' if d else '') + '__pycache__/' + f[:-3] + '.' + TAG + '.pyc'
OVERRIDE = {'_shims/ctypes/__init__.py': open(os.environ['CTYPES_SHIM'], 'rb').read()}
for name, tag in specs:
    src = os.path.join(srcdir, name)
    with tarfile.open(src, 'r:gz') as t:
        members = [(m, t.extractfile(m).read() if m.isfile() else None) for m in t.getmembers()]
    # Files several bundles ship that must be the same everywhere: the docs bundle carried an
    # OLD _shims/ctypes shim that overwrote extras' current one whenever docs mounted after it.
    # Replace with the canonical source; no pyc for these (compiled on first use, mtime-checked).
    members = [(m, OVERRIDE[norm(m.name)] if norm(m.name) in OVERRIDE else d) for m, d in members]
    for m, d in members:
        if norm(m.name) in OVERRIDE: m.size = len(d)
    names = {norm(m.name) for m, _ in members}
    dict_src = {norm(m.name): d for m, d in members if m.isfile()}
    want = {}                                   # pyc member path (normalized) -> bytes
    for m, _ in members:
        n = norm(m.name)
        if not (m.isfile() and n.endswith('.py')) or n in OVERRIDE: continue
        d, f = os.path.split(n)
        p = (d + '/' if d else '') + '__pycache__/' + f[:-3] + '.' + TAG + '.pyc'
        key = tag + '/' + p
        if key in pyc:
            data = pyc[key]
            # Verify: 3.14 magic, hash-based + checked flags (3), and the embedded source hash
            # equals the hash of THIS bundle's .py (an unchecked pyc is never compared with
            # its source at import time, so a mismatch would run stale code silently).
            src_bytes = dict_src[n]
            flags = int.from_bytes(data[4:8], 'little')
            if data[:4] != MAGIC or flags != 3 or data[8:16] != _imp.source_hash(RAW, src_bytes):
                raise SystemExit(f'MISMATCH {name} {n} magic={data[:4]!r} flags={flags}')
            want[p] = data
    prefix = './' if any(m.name.startswith('./') for m, _ in members) else ''
    out = io.BytesIO()
    replaced = added = 0
    now = int(time.time())
    with tarfile.open(fileobj=out, mode='w', format=tarfile.GNU_FORMAT) as o:
        dirs = set()
        for m, data in members:
            n = norm(m.name)
            if n in want:                       # stale timestamp pyc -> replaced below
                replaced += 1; continue
            if any(n == pyc_of(o) for o in OVERRIDE):   # an old pyc of an overridden file: drop it
                continue
            if m.isdir(): dirs.add(n.rstrip('/'))
            o.addfile(m, io.BytesIO(data) if data is not None else None)
        for p, data in sorted(want.items()):
            d = os.path.dirname(p)
            if d and d not in dirs:
                di = tarfile.TarInfo(prefix + d); di.type = tarfile.DIRTYPE; di.mode = 0o755; di.mtime = now
                o.addfile(di); dirs.add(d)
            ti = tarfile.TarInfo(prefix + p); ti.size = len(data); ti.mode = 0o644; ti.mtime = now
            o.addfile(ti, io.BytesIO(data))
            if p not in names: added += 1
    gz = gzip.compress(out.getvalue(), compresslevel=9, mtime=0)
    open(os.path.join(outdir, name), 'wb').write(gz)
    print(f'{name}: {len(want)} pyc ({replaced} replaced, {added} new) {os.path.getsize(src)//1024}KB -> {len(gz)//1024}KB')
