# Build an i386 Debian root from .debs, no apt. Usage:
#   python -I debroot.py <workdir> <outroot> pkg [pkg...]
# workdir gets Packages + debs/ (downloaded, untrusted); outroot = the extracted, usrmerged tree.
import sys, os, lzma, urllib.request, io, tarfile, re, json, hashlib

MIRROR = 'https://deb.debian.org/debian'
SUITE = 'trixie'
ARCH = 'i386'
work, out = sys.argv[1], sys.argv[2]
wanted = sys.argv[3:]
os.makedirs(work, exist_ok=True); os.makedirs(os.path.join(work, 'debs'), exist_ok=True)
SKIP = set(os.environ.get('SKIP', '').split(',')) - {''}

def fetch(url, dest):
    if os.path.exists(dest): return
    tmp = dest + '.part'
    with urllib.request.urlopen(url, timeout=120) as r, open(tmp, 'wb') as f:
        while True:
            b = r.read(1 << 20)
            if not b: break
            f.write(b)
    os.replace(tmp, dest)

pk = os.path.join(work, 'Packages-%s-%s' % (SUITE, ARCH))
if not os.path.exists(pk):
    fetch('%s/dists/%s/main/binary-%s/Packages.xz' % (MIRROR, SUITE, ARCH), pk + '.xz')
    open(pk, 'wb').write(lzma.decompress(open(pk + '.xz', 'rb').read()))
pkgs, provides = {}, {}
for st in open(pk, encoding='utf-8', errors='replace').read().split('\n\n'):
    d = {}; key = None
    for line in st.split('\n'):
        if line.startswith(' ') and key: d[key] += '\n' + line; continue
        if ':' in line: key, v = line.split(':', 1); d[key] = v.strip()
    if 'Package' not in d: continue
    pkgs[d['Package']] = d
    for pv in d.get('Provides', '').split(','):
        pv = pv.strip().split(' ')[0]
        if pv: provides.setdefault(pv, d['Package'])

def deps(d):
    out = []
    for f in ('Pre-Depends', 'Depends'):
        for alt in d.get(f, '').split(','):
            alt = alt.strip()
            if not alt: continue
            for a in alt.split('|'):
                n = a.strip().split(' ')[0].split(':')[0]
                if n in pkgs or n in provides: out.append(pkgs[n]['Package'] if n in pkgs else provides[n]); break
    return out

seen, order = set(), []
stack = list(wanted)
while stack:
    n = stack.pop()
    if n in seen or n in SKIP: continue
    if n not in pkgs: n = provides.get(n, n)
    if n not in pkgs: print('missing', n); continue
    seen.add(n); order.append(n)
    stack.extend(deps(pkgs[n]))
total = 0
for n in order:
    d = pkgs[n]; fn = os.path.join(work, 'debs', os.path.basename(d['Filename']))
    fetch(MIRROR + '/' + d['Filename'], fn)
    if hashlib.sha256(open(fn, 'rb').read()).hexdigest() != d['SHA256']: raise SystemExit('sha256 mismatch ' + fn)
    total += int(d['Size'])

def ar_members(b):
    assert b[:8] == b'!<arch>\n'; p = 8
    while p < len(b):
        name = b[p:p+16].decode().strip(); size = int(b[p+48:p+58]); p += 60
        yield name.rstrip('/'), b[p:p+size]; p += size + (size & 1)

def usrmerge(path):
    for top in ('bin', 'sbin', 'lib', 'lib32', 'libx32'):
        if path == top or path.startswith(top + '/'): return 'usr/' + path
    return path

os.makedirs(out, exist_ok=True)
links = []
for n in order:
    d = pkgs[n]; b = open(os.path.join(work, 'debs', os.path.basename(d['Filename'])), 'rb').read()
    for name, data in ar_members(b):
        if not name.startswith('data.tar'): continue
        if name.endswith('.xz'): raw = lzma.decompress(data)
        elif name.endswith('.zst'):
            import zstandard; raw = zstandard.ZstdDecompressor().decompressobj().decompress(data)
        elif name.endswith('.gz'):
            import gzip; raw = gzip.decompress(data)
        else: raw = data
        with tarfile.open(fileobj=io.BytesIO(raw)) as t:
            for m in t.getmembers():
                rel = usrmerge(m.name.lstrip('./'))
                if not rel or rel.startswith('usr/share/doc') or rel.startswith('usr/share/man') or rel.startswith('usr/share/locale'): continue
                dest = os.path.join(out, rel)
                if os.path.commonpath([os.path.abspath(dest), os.path.abspath(out)]) != os.path.abspath(out): continue
                if m.isdir(): os.makedirs(dest, exist_ok=True)
                elif m.issym() or m.islnk():
                    links.append((rel, m.linkname if m.issym() else '/' + usrmerge(m.linkname.lstrip('./')), m.issym()))
                elif m.isfile():
                    os.makedirs(os.path.dirname(dest), exist_ok=True)
                    with open(dest, 'wb') as f: f.write(t.extractfile(m).read())
                    os.chmod(dest, 0o755 if m.mode & 0o111 else 0o644)
# symlinks: record them in a manifest (Windows); walios installs them from the tar we build
json.dump(links, open(os.path.join(out, '.symlinks.json'), 'w'))
print(json.dumps({'packages': len(order), 'download_bytes': total, 'symlinks': len(links)}))
print(' '.join(sorted(order)))
