# repack.py <dir with the 4 bundles> <out dir>
# New walios-extras / walios-docs: without the old ctypes stub (_shims/ctypes, from before walios
# python had libffi: the stdlib ctypes is real now, so the stub only hid it), and (extras only)
# the dist-info of every package the lazily mounted bundles hold (numpy, pandas, matplotlib,
# Pillow, ...), so pip and importlib.metadata see them as installed before their bundle is
# mounted.
import io, os, sys, tarfile

src, out = sys.argv[1:3]
os.makedirs(out, exist_ok=True)


def members(name):
    with tarfile.open(os.path.join(src, name), "r:gz") as t:
        for m in t:
            yield m, (t.extractfile(m).read() if m.isfile() else None)


def is_meta(n):
    top = n.split("/")[1] if n.startswith("./") and "/" in n[2:] or n.count("/") >= 1 else ""
    return top.endswith(".dist-info") or top.endswith(".egg-info")


meta = {}
for b in ("walios-numpy.tar.gz", "walios-mpl.tar.gz", "walios-docs.tar.gz"):
    for m, data in members(b):
        if is_meta(m.name) and not m.name.split('/')[1].startswith(('pip-', 'setuptools-')):   # pip sets itself up on first use: its own entry would say it is there
            meta.setdefault(m.name.rstrip("/"), (m, data))

for b in ("walios-extras.tar.gz", "walios-docs.tar.gz"):
    seen = set()
    with tarfile.open(os.path.join(out, b), "w:gz", format=tarfile.GNU_FORMAT) as w:
        for m, data in members(b):
            if "_shims/ctypes" in m.name:
                continue
            seen.add(m.name.rstrip("/"))
            w.addfile(m, io.BytesIO(data) if data is not None else None)
        added = 0
        if b == "walios-extras.tar.gz":
            for n in sorted(meta):
                if n not in seen:
                    m, data = meta[n]
                    w.addfile(m, io.BytesIO(data) if data is not None else None)
                    added += 1
        print(b, "entries kept", len(seen), "metadata entries added", added)
