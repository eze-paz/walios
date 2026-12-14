"""Lazy package mounting for EVERY python in walios, not just the warm REPL.

The heavy packages (numpy, pandas, Pillow, python-docx, matplotlib, reportlab, …)
live in tarballs the host mounts on demand. Until now only ONE of the three walios
hosts could actually get at them:

  run_python (warm REPL)  walios-repl.py installs its own meta_path finder that calls
                          out to the host on an import miss                    -> works
  terminal.html           no host RPC channel, so it unpacks EVERY bundle up front
                          before the prompt appears                            -> works, slowly
  walios() shell tool     lazy bundle list (nothing heavy unpacked) AND no way to ask
                          for a mount                                          -> BROKE

Measured before this file existed, same script in both: `import numpy` PASSED in the
terminal and raised ModuleNotFoundError in the walios() tool; same for pandas, PIL and
docx. Four of seven capability checks diverged.

This puts the finder on the default path (site imports `sitecustomize` at startup), so
a plain `python3 -c "import numpy"` gets the same packages the REPL does, wherever it
runs. The framing is the same one soffice.py already uses: a base64 JSON frame on fd 1,
the reply as a base64 JSON line on fd 0.

It is INERT unless the host says it is listening (SANDPIE_HOST_RPC=1). The terminal
does not set it — there the bundles are already mounted, nothing would answer a frame,
and emitting one into a pty would just corrupt the user's screen.
"""

import os
import sys


def _bytecode_cache():
    """Cache compiled bytecode the way a VM does -- but never inside the workspace.

    The environment sets PYTHONDONTWRITEBYTECODE=1, so every import used to recompile its
    module from source on EVERY python3 start (openpyxl, docx, pypdf took seconds each).
    /root is the user's workspace and syncs to their cloud, which is presumably why writing
    was off: a __pycache__ next to their scripts would be uploaded. So: writing is back on,
    and a module whose source lives under /root has its .pyc redirected to
    /tmp/.pycache/root/... (the kernel's RAM, kept for the conversation's kernel). Everything
    else (the bundles in /py and /site-packages, also RAM) caches next to its source as usual.
    The bundles ship checked-hash .pyc, so their first import in a kernel compiles nothing.
    """
    try:
        import _frozen_importlib_external as _be
    except ImportError:
        return
    orig = _be.cache_from_source
    if getattr(orig, "_walios", False):
        return

    def cache_from_source(path, debug_override=None, *, optimization=None):
        p = os.fspath(path)
        if p == "/root" or p.startswith("/root/"):
            prev = sys.pycache_prefix
            sys.pycache_prefix = "/tmp/.pycache"
            try:
                return orig(path, debug_override, optimization=optimization)
            finally:
                sys.pycache_prefix = prev
        return orig(path, debug_override, optimization=optimization)

    cache_from_source._walios = True
    _be.cache_from_source = cache_from_source   # SourceLoader looks it up here at every import
    sys.dont_write_bytecode = False


try:
    _bytecode_cache()
except Exception:
    pass

# The app's own Python modules (`import soffice`: Office -> PDF through the page's
# LibreOffice) live in /usr/lib/sandpie, seeded by the host. Only the old warm interpreter
# (run_python, removed 2026-11-08) put that folder on the path; every python3 needs it now.
if os.path.isdir("/usr/lib/sandpie") and "/usr/lib/sandpie" not in sys.path:
    sys.path.append("/usr/lib/sandpie")


def _install():
    if os.environ.get("SANDPIE_HOST_RPC") != "1":
        return                                  # no host is listening for frames
    raw = os.environ.get("SANDPIE_LAZY_PKGS")
    if not raw or raw.strip() in ("{}", "null"):
        return

    # This file runs on EVERY python3 start, so it does nothing here but register the
    # finder. Importing json at this point (and through it re, enum, functools,
    # collections) cost ~680ms per start in walios: `site` took 701ms, 24.5ms without.
    # Everything below waits for the finder's first real miss.
    _lazy = [None]

    def _bundles():
        if _lazy[0] is None:
            import json
            try:
                _lazy[0] = json.loads(raw) or {}
            except Exception:
                _lazy[0] = {}
        return _lazy[0]

    seq = [0]

    # /dev/hostcall is the kernel's RPC channel that does not ride stdio. On the old
    # channel (frame on fd 1, reply on fd 0) `python3 -c "import matplotlib" | head`
    # sent the bundle request INTO THE PIPE and waited for a reply that went to the
    # shell -- a hang until the timeout. Fall back to stdio only on a kernel without it.
    # Opened on the first call, not at startup.
    _dev = [None, False]

    def _channel():
        if not _dev[1]:
            _dev[1] = True
            try:
                _dev[0] = os.open("/dev/hostcall", os.O_RDWR)
            except OSError:
                pass

    def _send(obj):
        import base64
        import json
        os.write(1 if _dev[0] is None else _dev[0], b"\x02" + base64.b64encode(json.dumps(obj).encode("utf-8")) + b"\x03\n")

    def _read_reply(cid, timeout=600.0):
        """Same reader as soffice.py: an empty read is EOF-already-seen, not the end of
        the conversation — the host's chunk lands later, so sleep and read again."""
        import base64
        import json
        import time
        buf = b""
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                chunk = os.read(0 if _dev[0] is None else _dev[0], 65536)
            except OSError:
                chunk = b""
            if chunk:
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        m = json.loads(base64.b64decode(line))
                    except Exception:
                        continue
                    if m.get("t") == "reply" and m.get("id") == cid:
                        return m
                continue
            time.sleep(0.05)
        return {"ok_call": False, "error": "no reply from the host within %ds" % int(timeout)}

    def _hostcall(op, **args):
        _channel()
        seq[0] += 1
        cid = seq[0]
        _send({"t": "call", "id": cid, "op": op, "args": args})
        return _read_reply(cid)

    class _MountOnMiss:
        """Last-resort meta_path finder: normal resolution runs first, and this only
        acts once everything else has failed to find `fullname`."""

        def __init__(self):
            self._tried = set()
            self._mounted = set()

        @staticmethod
        def _resolve(fullname):
            import importlib
            import importlib.util  # noqa: F401  (find_spec lives here)

            importlib.invalidate_caches()
            try:
                return importlib.util.find_spec(fullname)
            except Exception:
                return None

        def find_spec(self, fullname, path=None, target=None):
            # Only a missing TOP-LEVEL package: a submodule miss under one that is there
            # (numpy's optional numpy._distributor_init_local) belongs to that package, and
            # mounting the bundle then unpacked the old numpy over an `apk add`ed one mid-import.
            if "." in fullname:
                return None
            top = fullname
            # Cheap pre-check on the raw JSON before parsing it: ordinary misses
            # (site's own `import usercustomize`, optional imports in the stdlib) must
            # not pay for importing json.
            if top in self._tried or ('"' + top + '"') not in raw:
                return None
            bundle = _bundles().get(top)
            if not bundle:
                return None
            self._tried.add(top)     # set BEFORE retrying: find_spec re-enters meta_path
            url = bundle[0]
            # Keyed on the BUNDLE, not the module: openpyxl and et_xmlfile share one
            # tarball, and keying on the module re-downloaded it per package.
            if url in self._mounted:
                return self._resolve(fullname)
            r = _hostcall("mount", url=url, prefix=bundle[1])
            if not r.get("ok_call"):
                return None
            self._mounted.add(url)
            return self._resolve(fullname)

    sys.meta_path.append(_MountOnMiss())


try:
    _install()
except Exception:
    pass          # never let this break interpreter startup


def _cache_self():
    """Write THIS file's .pyc, once per kernel.

    site imports this module before _bytecode_cache() above turns writing on, so it was
    compiled from source at every python3 start: 7-12 ms of a 32 ms `python3 -c pass`
    (17-20 ms with the .pyc; native 13-16). Checked-hash, so the import system re-hashes
    the source each start and a newer copy the host seeds is never shadowed by a stale .pyc.
    """
    try:
        import _frozen_importlib_external as _be
    except ImportError:
        return
    src = __file__
    if not src or not src.endswith(".py") or src.startswith("/root/"):
        return
    import _imp   # (importlib.util.source_hash, without importing importlib.util; 3.14 renamed the key)
    key = getattr(_imp, "pyc_magic_number_token", None) or _be._RAW_MAGIC_NUMBER
    with open(src, "rb") as f:
        data = f.read()
    h = _imp.source_hash(key, data)
    pyc = _be.cache_from_source(src)
    try:
        with open(pyc, "rb") as f:
            head = f.read(16)
        if head[:4] == _be.MAGIC_NUMBER and head[8:16] == h:
            return            # current: written by an earlier python3 in this kernel
    except OSError:
        pass
    code = compile(data, src, "exec", dont_inherit=True)
    os.makedirs(os.path.dirname(pyc), exist_ok=True)
    _be._write_atomic(pyc, _be._code_to_hash_pyc(code, h, True), 0o644)


try:
    _cache_self()
except Exception:
    pass
