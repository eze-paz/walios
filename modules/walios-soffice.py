"""soffice for walios -- LibreOffice's command line, headless, from the shell.

walios has no LibreOffice binary: LibreOffice needs threads this kernel does not give its
programs. sandpie runs LibreOffice compiled to WebAssembly in the page (convert/lo/, the
engine behind the `libreoffice` tool and the document editor). This command hands the job
to it through the host and writes the results where real soffice would.

  soffice [--headless] --convert-to EXT[:FILTER[:OPTIONS]] [--outdir DIR] [--infilter=...] [other soffice flags] FILE...

Everything the `libreoffice` tool does: any target LibreOffice exports (pdf, docx, xlsx, csv,
html, png, txt, odt, pptx...), filter options (pdf:writer_pdf_Export:{...},
csv:"Text - txt - csv (StarCalc)":44,34,76), --infilter for inputs (CSV separators, an
encoding), several files at once, any input LibreOffice opens (office files, html, rtf, txt,
csv, svg...). Without --outdir the output goes to the CURRENT directory, like real soffice.

Python: `import soffice; soffice.convert("a.docx", "pdf")` (this file is on python3's path).

Talks to the host over /dev/hostcall (op "soffice": the `libreoffice` tool's own handler,
so a conversation's Dropbox or PC folder works the same as the workspace).
"""

import base64
import json
import os
import shutil
import sys
import time

WORKSPACE = "/root"
TMPDIR = "/root/.soffice-tmp"
# Flags that only matter to a desktop soffice (a window, a profile, a lock): accepted, ignored.
IGNORED = {"--headless", "--invisible", "--norestore", "--nologo", "--nodefault", "--nolockcheck",
           "--nofirststartwizard", "--minimized", "--safe-mode", "-env:UserInstallation"}

try:
    _DEV = os.open("/dev/hostcall", os.O_RDWR)
except OSError:
    _DEV = None


def _send(obj):
    os.write(1 if _DEV is None else _DEV, b"\x02" + base64.b64encode(json.dumps(obj).encode("utf-8")) + b"\x03\n")


def _read_reply(cid, timeout=900.0):
    """Wait for the host's reply line. An empty read is EOF-already-seen, not the end of the
    conversation: sleep and read again (the host's chunk lands later)."""
    buf = b""
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            chunk = os.read(0 if _DEV is None else _DEV, 65536)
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


def _under_workspace(p):
    p = os.path.abspath(p)
    return p == WORKSPACE or p.startswith(WORKSPACE + "/")


def run(files, convert_to, outdir=None, options=()):
    """Convert `files` with LibreOffice. Returns (exit code, the report text).
    outdir defaults to the current directory (real soffice's rule)."""
    if not files:
        return 2, "soffice: no input files"
    if not convert_to:
        return 2, "soffice: this walios build has no GUI. Use: soffice --headless --convert-to EXT [--outdir DIR] FILE..."
    stage = os.path.join(TMPDIR, "job-%d-%d" % (os.getpid(), int(time.time() * 1000) % 100000))
    sent, staged_in = [], False
    for f in files:
        p = os.path.abspath(f)
        if not os.path.isfile(p):
            return 1, "Error: source file could not be loaded: %s (no such file)" % p
        if _under_workspace(p):
            sent.append(p)
        else:
            # The host reads inputs from the conversation's storage, which is /root; RAM paths
            # (/tmp, the rootfs) are copied there first.
            os.makedirs(os.path.join(stage, "in"), exist_ok=True)
            q = os.path.join(stage, "in", os.path.basename(p))
            shutil.copyfile(p, q)
            sent.append(q)
            staged_in = True
    real_out = os.path.abspath(outdir or os.getcwd())
    host_out = real_out if _under_workspace(real_out) else os.path.join(stage, "out")
    os.makedirs(host_out, exist_ok=True)
    cid = 2000 + os.getpid()
    try:
        _send({"t": "call", "id": cid, "op": "soffice",
               "args": {"files": sent, "convert_to": convert_to, "outdir": host_out, "options": list(options)}})
        r = _read_reply(cid)
        if not r.get("ok_call"):
            return 1, "Error: " + (r.get("error") or "the conversion failed")
        text = r.get("text") or ""
        if host_out != real_out:   # an --outdir outside /root: move what came back
            os.makedirs(real_out, exist_ok=True)
            for n in os.listdir(host_out):
                shutil.move(os.path.join(host_out, n), os.path.join(real_out, n))
            text += "\n(moved to %s)" % real_out
        bad = text.startswith("Error") or "No output for:" in text or "Could not save:" in text
        return (1 if bad else 0), text
    finally:
        if staged_in or host_out != real_out:
            shutil.rmtree(stage, ignore_errors=True)


def convert(src, to="pdf", outdir=None, options=()):
    """Python API: convert one file; returns the output's path (outdir defaults to the source's
    folder when it is in /root, else the current directory)."""
    src = os.path.abspath(str(src))
    if outdir is None:
        outdir = os.path.dirname(src) if _under_workspace(src) else os.getcwd()
    code, text = run([src], str(to), str(outdir), options)
    if code != 0:
        raise RuntimeError("soffice.convert failed: " + text)
    ext = str(to).split(":", 1)[0].lower()
    return os.path.join(os.path.abspath(str(outdir)), os.path.splitext(os.path.basename(src))[0] + "." + ext)


to_pdf = convert


def main(argv):
    files, outdir, target, options = [], None, None, []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in IGNORED or a.split("=", 1)[0] in IGNORED:
            pass
        elif a == "--convert-to":
            i += 1
            target = argv[i] if i < len(argv) else None
        elif a.startswith("--convert-to="):
            target = a.split("=", 1)[1]
        elif a == "--outdir":
            i += 1
            outdir = argv[i] if i < len(argv) else None
        elif a.startswith("--outdir="):
            outdir = a.split("=", 1)[1]
        elif a == "--infilter":
            i += 1
            if i < len(argv):
                options.append("--infilter=" + argv[i])
        elif a in ("-h", "--help"):
            sys.stdout.write(__doc__.split("\n\n")[0] + "\n\nUsage: soffice --headless --convert-to EXT[:FILTER[:OPTIONS]] [--outdir DIR] [--infilter=...] FILE...\n")
            return 0
        elif a in ("--version", "-v"):
            sys.stdout.write("LibreOffice (WebAssembly, in the sandpie page; walios soffice bridge)\n")
            return 0
        elif a.startswith("-"):
            options.append(a)   # any other soffice flag: LibreOffice decides
        else:
            files.append(a)
        i += 1
    code, text = run(files, target, outdir, options)
    (sys.stdout if code == 0 else sys.stderr).write(text.rstrip("\n") + "\n")
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
