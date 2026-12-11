# repack.py <dir with the 4 bundles> <out dir> <ctypes shim __init__.py>
# New walios-extras / walios-docs: the current ctypes stub, and (extras only) the dist-info of
# every package the lazily mounted bundles hold (numpy, pandas, matplotlib, Pillow, ...), so pip
# and importlib.metadata see them as installed before their bundle is mounted.
import io, os, sys, tarfile

src, out, shim = sys.argv[1:4]
shim_bytes = open(shim, "rb").read().replace(b"\r\n", b"\n")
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
            seen.add(m.name.rstrip("/"))
            if m.name.rstrip("/").endswith("_shims/ctypes/__init__.py"):
                data = shim_bytes
                m.size = len(data)
            if "_shims/ctypes/__pycache__/__init__" in m.name:
                continue
            w.addfile(m, io.BytesIO(data) if data is not None else None)
        added = 0
        if b == "walios-extras.tar.gz":
            for n in sorted(meta):
                if n not in seen:
                    m, data = meta[n]
                    w.addfile(m, io.BytesIO(data) if data is not None else None)
                    added += 1
        print(b, "entries kept", len(seen), "metadata entries added", added)
