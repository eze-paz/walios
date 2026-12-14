# Node's own test suite, inside walios

The honest measure of "full Node": node v22.23.2's `test/parallel`, run inside walios the way
`tools/test.py` runs it -- from the source root, each file with its `// Flags:` line.

    python -I mk-nt.py node-v22.23.2.tar.gz nt.tar.gz <N> [offset]   # evenly spread sample of N tests
    node drive-nt.mjs <max seconds>                                   # headless Chromium; prints NT| lines

`mk-nt.py` reads the source tarball directly (nothing extracted to disk: Windows antivirus
removed an extracted test/ tree). `nt.tar.gz` goes next to `index.html`; the page is served from this repo
(`../serve.mjs`: /walios/ = kernel/, which must hold the kernel's binaries). Result lines:
`NT|<file>|<exit code>|<seconds>|<flags>|<first error line>`.

Results (spread sample of test/parallel, browser, production kernel):

- 2026-11-30 start: 0/20 -- every test died in test/common at load (hand-built process object).
- 2026-11-30 milestone 1: **33/80**. process is built by node's own code (process-setup.js:
  per_thread, the process-state switch, execution's uncaught-exception path, report,
  --expose-internals); node v22's full CLI option table (cli-options.js, node-options.json from
  the v22 source via mkopts.py); real getpid/getppid/umask/uid syscalls; fs mkdir -p, rmdir,
  lstat fixed; util.getCallSites/parseEnv; setImmediate/clearImmediate globals.

- 2026-11-30 stage B: **36/77** (77 of 80 inside the 285 s cap). node's own timers, nextTick,
  setImmediate and unhandled-rejection path over event-loop.js (the native half: uv timer,
  check phase, tick callback, liveness); real Timeout objects (unref/ref/refresh); 'beforeExit'
  and 'exit'; uncaughtException routing; exit_group's unwind ends the process wherever it
  surfaces; a fork child's last IPC message arrives before its 'exit'; kill/timeout end an idle
  process (50 ms kernel poke); loopback TCP servers (ConnectionsList, getsockname; with the
  walios kernel's port-0 and shutdown fixes); globals as node has them (CJS globalThis is the
  real global, worker members non-enumerable). Longest test 16 s (was 120 s).
  Needs walios kernel commit "ephemeral ports + shutdown(2)" deployed for the server tests.

Tools: `nt-host.mjs` runs single tests headless against the mock kernel (seconds per loop);
`binding-audit.mjs` lists every internalBinding member lib/ uses that bindings.js lacks.
Next (from the 33/80 run and the audit): event loop on node's own timers/task queue (stage B,
the 139/143 exits), MessagePort/messaging, serdes (v8.serialize), fs_dir (opendir),
signal_wrap, worker; tests needing V8 flags (--allow-natives-syntax) cannot pass on the page's V8.
