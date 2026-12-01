# walios x86 user mode — tests and tools

Rig (headless Chromium tab, never a visible window): `node tests/x86/rig.mjs [--tar URL=PREFIX] [--env K=V] [--blob guest=local] -- 'sh command' ...`
- `SRV=<dir>` serves the x86 root tars at /srv/; `WISP=1` starts sandpie-server's wisp-standalone and proxies /wisp; `PY=1` adds walios CPython.
- Guest env: `X86_STATS=1` (timings, syscall counts), `X86_TRACE=1` (every syscall), `X86_VERIFY=1` (memory audit on a crash), `X86_BREAK=lib+hexoff` (int3 logger), `X86_MEM_MB`.

Images (built locally with python -I, never committed): `debroot.py` (Debian trixie i386 closure, no apt) ->
`needed.py` (DT_NEEDED closure) -> `mktar.py --only list` (walios boot tar). Debug: `sym.py`, `dis.py` (capstone).

Milestones as run (2026-12-01):
- M1 `/opt/x86/bin/hello-musl` (static, pthreads), M2 Debian `ls`, `sha256sum`
- M3 `chromium-headless-shell --headless --no-sandbox --single-process --no-zygote --js-flags=--jitless --dump-dom URL`
- M4 `cdp-shot.py` over `--remote-debugging-pipe` (fds 3/4 through FIFOs: walios python cannot fork here)
