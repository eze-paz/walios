# Pack an extracted (usrmerged) Debian i386 root into a walios boot tar (ustar, gzip).
#   python -I mktar.py <root> <out.tar.gz> [--bin-to /opt/x86/bin] [--keep-glob pattern ...]
# usr/bin and usr/sbin programs go to --bin-to (so they never shadow walios' own /usr/bin);
# libraries keep their real paths; /lib/ld-linux.so.2 is added as a symlink.
import sys, os, tarfile, io, json, gzip, time
root, out = sys.argv[1], sys.argv[2]
args = sys.argv[3:]
bin_to = 'opt/x86/bin'
if '--bin-to' in args: bin_to = args[args.index('--bin-to') + 1].strip('/')
only = None
if '--only' in args:
    only = [l.strip() for l in open(args[args.index('--only') + 1]) if l.strip()]
def allowed(rel):
    if only is None: return True
    return any(rel == o or (o.endswith('/') and rel.startswith(o)) for o in only)
skip_prefixes = ('usr/share/doc', 'usr/share/man', 'usr/share/info', 'usr/share/locale', 'usr/share/lintian', 'usr/lib/locale', 'etc/apt', 'etc/init.d', 'etc/X11', 'etc/default')
links = json.load(open(os.path.join(root, '.symlinks.json')))
def mapped(rel):
    for b in ('usr/bin/', 'usr/sbin/'):
        if rel.startswith(b): return bin_to + '/' + rel[len(b):]
    return rel
buf = io.BytesIO()
n = 0; total = 0
with tarfile.open(fileobj=buf, mode='w', format=tarfile.USTAR_FORMAT) as t:
    for d, dn, fn in os.walk(root):
        for f in sorted(fn):
            full = os.path.join(d, f); rel = os.path.relpath(full, root).replace(os.sep, '/')
            if rel == '.symlinks.json' or rel.startswith(skip_prefixes) or not allowed(rel): continue
            ti = t.gettarinfo(full, arcname=mapped(rel))
            with open(full, 'rb') as fh: magic = fh.read(4)
            ti.mode = 0o755 if (magic == b'ELF' or os.stat(full).st_mode & 0o111 or '/bin/' in mapped(rel) or rel.endswith('.so') or '.so.' in rel) else 0o644
            ti.uid = ti.gid = 0; ti.uname = ti.gname = 'root'; ti.mtime = int(time.time())
            with open(full, 'rb') as fh: t.addfile(ti, fh)
            n += 1; total += ti.size
    for rel, tgt, issym in links + [['lib/ld-linux.so.2', '/usr/lib/i386-linux-gnu/ld-linux.so.2', True]]:
        if rel.startswith(skip_prefixes): continue
        if only is not None:
            # keep a link when it points at something we ship (or is a library name link)
            tgt_rel = (tgt.lstrip('/') if tgt.startswith('/') else os.path.normpath(os.path.join(os.path.dirname(rel), tgt)).replace(os.sep, '/'))
            if not (allowed(tgt_rel) or allowed(rel)): continue
        ti = tarfile.TarInfo(mapped(rel)); ti.type = tarfile.SYMTYPE; ti.linkname = tgt if not tgt.startswith('/usr/bin/') else tgt; ti.mode = 0o777
        t.addfile(ti)
raw = buf.getvalue()
with open(out, 'wb') as f: f.write(gzip.compress(raw, 6))
print(json.dumps({'files': n, 'bytes': total, 'tar_gz': os.path.getsize(out)}))
