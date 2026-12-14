// Single source of truth for the walios Python backend.
//
// Consumed by BOTH modules/sandpie-worker.js (run_python + the walios shell tool, via
// importScripts) and /walios/terminal.html (via a <script> tag), so the interactive
// terminal can never drift onto a different CPython than the one the agent runs. It had:
// python -> the old stdlib-only python.wasm, worker ?v=dlopen6, no certifi, no matplotlib.
//
// Plain classic script on purpose â€” sandpie-worker.js is a classic Worker and cannot
// `import`, so this assigns onto the global instead of exporting.

(function (g) {
  // Bumped with every wali-worker.js deploy.
  // dlopen9: the host no longer silently answers 0 for unimplemented `wali.*` imports.
  // __wasm_thread_spawn now returns EAGAIN so threading.Thread().start() raises
  // RuntimeError instead of trapping the whole interpreter (exit 139).
  // dlopen10: one armed itimer had TWO delivery sources (a polled deadline and a real
  // setTimeout) and neither cancelled the other, so a ONE-SHOT setitimer/alarm fired
  // SIGALRM twice -- measured 2 handler entries where 1 was expected. In Python the
  // second delivery re-entered the handler inside the except clause of the first and
  // went uncaught, which is exactly the _set_timeout pattern.
  // dlopen11: fork returns ENOSYS on a binary without Asyncify (CPython). It used to
  // hand back a pid and never run the child, so subprocess/os.popen waited out the
  // whole timeout; now they raise OSError immediately.
  // dlopen14: file modes persist. OPFS has no modes, so chmod lived in RAM and every
  // OPFS-backed file came back 0644 on the next boot (ssh refused its own key again).
  // opfs-worker.js now keeps a mode sidecar in IndexedDB (SETMODE op, returned with
  // READDIR); the kernel guesses 0600 under .ssh/ and 0755 for *.sh when there is no
  // record. Also: 'add-pkg' creates the /bin/<name> stub (a package added mid-session
  // was "not found" by name), and a seeded "#!" blob lands 0755.
  // dlopen15: the WASI shim re-syncs its memory views before every call. A guest that
  // grew linear memory (malloc -> memory.grow) detached the cached DataView, and the
  // next call touching it threw -> exit 139. QuickJS died on every real run (`-q`,
  // `-e`) because JS_NewRuntime grows once and then calls clock_time_get; `--version`
  // never grows. poll_oneoff also writes *nevents now instead of leaving it garbage.
  // dlopen16: every WASI process gets fd 3 = "/" preopened. Only the root module and
  // wasi-threads binaries had one, so a WASI child exec'd from the shell (qjs) could
  // not open any path: `qjs -e` worked, `qjs /tmp/t.js` and std.open() said ENOENT.
  // dlopen17: ONE engine. Every process runs on its own worker; the kernel is a
  // never-blocked async syscall server. The two older execution engines are gone, and
  // with them the stdin/mount SAB bridges that only
  // existed to feed a parked kernel, the sync lazy-fetch, and the separate wasi-threads
  // proxy (merged into the process worker: imported shared memory + thread mode). One
  // exec path (resolveExec + startProcess). WASI guests must link shared memory
  // (wasm32-wasi-threads); qjs/qjsc were rebuilt that way.
  // dlopen18: real pthreads. wali-musl's __wasm_thread_spawn starts a second instance of
  // the module on the same shared memory (threadSpawn), running its exported
  // __wasm_thread_start_libc; SYS_futex WAIT/WAKE block and wake for real in sysAsync;
  // gettid is per thread. python_cxx.wasm ?v=8 IMPORTS its memory (a thread cannot
  // share a memory the module defines) -- scripts/wasm-import-memory.mjs did that to the
  // deployed binary. threading.Thread, Lock, Event, Condition, Timer work in the REPL,
  // run_python and the walios() tool; a thread calling into a dlopen'd extension (numpy)
  // is still not supported (the side module is linked into the main instance's table).
  // dlopen19: the run message takes `links` (symlinks seeded before the guest runs);
  // runMessage adds /files -> /root so Pyodide-style paths work on this backend.
  // dlopen20: /dev/hostcall -- the guest->host RPC as a device, independent of stdio.
  // The frame-on-stdout / reply-on-stdin channel broke under any redirection: `python3
  // -c "import matplotlib" | head` sent the bundle request into the pipe and waited on a
  // stdin that was the shell's (a heredoc), and hung until the timeout. Requests written
  // to /dev/hostcall are answered on the same fd; `mount` is served by the kernel itself,
  // other ops reach the host as {t:'hostcall'} messages. sitecustomize, soffice and apk
  // use the device when present and fall back to stdio on an older kernel.
  // dlopen21: WASI fd_read/fd_write are the SAME code as the Linux read/write, per iov,
  // with errnos translated -- the second copy lacked the pty kind, so a WASI program's
  // output vanished in the terminal (pty stdio) while the walios() tool (plain stdio)
  // showed it. WASI fd_read also blocks now (waitReadable) instead of reading EOF.
  // dlopen22: an OPFS bridge that cannot start (no navigator.storage.getDirectory --
  // Playwright's WebKit on Windows) answers EIO instead of never answering, and the
  // kernel bounds its wait on the bridge to 20s and then declares the store dead. The
  // guest used to park forever on the first `ls /root`. Found by the browser test.
  // dlopen23: the OPFS bridge answers EBUSY (not EACCES) when another sync access handle
  // holds a file, and the kernel names that case. A run killed on timeout left its bridge
  // worker alive with its handles; the next run's fresh bridge could not open those files
  // and the kernel said "in the cloud but could not be downloaded" -- a git repo that had
  // just been cloned "became not a git repository". Hosts must terminate the bridge when
  // they kill a kernel (sandpie-worker does now).
  // dlopen24: clang as a GUEST. The kernel's page-side compiler bridge (cc/ar/wfetch/
  // wextract forwarded to the terminal page) is gone; yowasp's LLVM runs as an ordinary
  // WASI process (clang.wasm, shared memory). Needed for that: real per-file inodes in
  // stat (LLVM's FileManager keyed its cache on (dev, ino) and every file was ino 1, so a
  // header was "the same file" as the source that included it), path_symlink and
  // fd_filestat_set_size/set_times in the WASI shim, and import signatures for wasm
  // binaries exec'd from the VFS (a freshly compiled ./hello could not start).
  // sig26: kernel diagnostics under a pty are CRLF-framed (a bare newline left the cursor
  // mid-line and ls staircased after a walios: warning); an OPFS directory the cloud index
  // knows but has no children of lists empty instead of ENOENT.
  // sig27: the OPFS bridge stamps "picked up" into the control block, so the kernel's 20s
  // dead-bridge guard no longer fires on a legitimately slow operation -- opening a
  // cloud-only file downloads it from the cloud first, and one large file on a slow link
  // used to disable /root for the rest of the session. A slow op waits up to 10 min and
  // fails only itself.
  // sig28: /root is shareable. OPFS sync-access handles (exclusive per file, origin-wide)
  // are released 250ms after the last fd to the file closes instead of at the end of the
  // run/session; directory listings expire after 1.5s and reconcile (another kernel's new,
  // resized or deleted files show up); the bridge renames with FileSystemFileHandle.move()
  // (atomic, as git assumes) and stats a listing's entries in parallel. Several kernels --
  // terminal, tool, REPL, one per conversation -- work on the same repo at once.
  // sig29: the vfork child window belongs to the FORKING THREAD. git's sideband thread
  // exiting while the main thread spawned index-pack closed the window, and the execve
  // replaced the parent: "fatal: early EOF" on every deepening fetch of a shallow clone.
  // The WISP bridge answers EBADF/EOF for a stream the relay dropped instead of throwing
  // (which parked the kernel for good); git-upload-pack/receive-pack stubs for file://.
  const   // sig30: the child window's cwd/umask/signal table are the forking thread's view too (a
  // sibling thread saw the child's SIG_DFL table during the window); exit_group from any
  // thread ends the process; a thread may fork+exec.
// sig31: the 0-length pipe-write fix (POSIX says write(fd, buf, 0) transfers nothing;
  // the kernel pushed an empty chunk, the reader took it for EOF and exited, and the
  // writer's next real write got EPIPE), plus the walios-node hook that starts a JS
  // process worker for node-stub.wasm.
// mkdir32: mkdir in the workspace reported EPERM while SUCCEEDING -- opfsLoaded is a Map
// and the handler called .add(), which threw after the OPFS mkdir had already worked;
// the dispatcher turns any handler exception into -1. Broke `tar x` into /root,
// `mkdir ~/.ssh`, git clone into a new dir, and multi-call builds. mkdir(2) on an
// existing path is now EEXIST too, instead of silently succeeding (mkdir -p semantics).
// killall33: the tool's deadline stops the PROCESSES and keeps the kernel, so a run that
// runs out of budget no longer takes /tmp and every compiled module down with it.
// devexec36: posix_spawn landed in the kernel (ef751c3) without a bump, so any browser
// holding ?v=devexec35 kept running the kernel from BEFORE it -- node's child_process
// broken, and no way to tell from the page that it was serving a stale worker.
// devexec37: the SAME miss, with teeth. protectedDelete() -- the gate that stops a guest
// deleting /root/sandpie (the app's own conversations, memory, secrets, skills) -- shipped
// in d0fb1d5 WITHOUT a bump, so every browser kept the pre-guard kernel at ?v=devexec36.
// A day later a model ran `rm -rf sandpie && git clone ...` 8 times and the ungated cached
// worker let it through, costing one user ~100 conversations (and, via sync, on every
// device they owned). This bump carries that gate AND its WASI-ABI half (path_unlink_file /
// path_remove_directory / path_rename went straight to rmEntry with no check).
// A security gate is not deployed until this line moves.
// devexec40: opfs-worker.js mounts the home's ~/.ssh into folder-scoped kernels.
// devexec41: opfs-worker.js no longer plants hello-from-opfs.txt at the workspace root.
// inproc2: subprocess works in CPython (fork lets through a binary exporting
// __wali_fork_begin), and a vfork child's execve keeps the cwd it chdir'd to.
// inproc3: load-time --export-table/--import-memory for binaries linked without them
// (walifyModule), zombies until wait4, per-window pgid/sid + getsid, posix_spawn setsid.
// cdn1: fetchArt -- package CDN urls fall back to this server's copy (run msg artFallback).
// ffi1: libffi -- env.__wali_ffi_* calls/closures (walios/build/libffi) in both engines.
// abi32: ILP32 binaries (wali.abi custom section; walios/build/sysroot32) get 32-bit-long
// struct layouts; sysinfo reports mem_unit for both ABIs.
// spin1: host calls poll before sleeping on both sides (guest before Atomics.wait, kernel
// before waitAsync right after a reply), and OPFS listings are re-read on a lookup miss or
// once per run instead of every 1.5s mid-walk.
// tls32: side modules' thread-locals get a block (__wasm_init_tls) in both engines.
// spare2: warm spare workers for every process, imported-memory modules and fork children
// included (they were dead code once busybox/python linked with --import-memory).
// dirs3: OPFS listings drop what is gone (vanished dirs with children, kind changes, ENOENT,
// getdents re-reads that prune); the bridge caches READDIR's ancestor handles.
// proc4: /proc (ps/pgrep/pkill/top read it), prctl PR_SET_NAME, unlinkat (shutil.rmtree), quiet
// ENOSYS for sendfile/copy_file_range, real uptime.
// bridge1: opfs-worker answers every request within a budget (IndexedDB/download bounds, a
// watchdog that poisons a stalled bridge and reports 'stuck'), releases locks for idle peers.
// bridge2: the cloud index comes from the host (pushed, versioned), not IndexedDB per run.
// vm1: vm-snapshot (a conversation's RAM state saved on the idle drop, restored by its next kernel).
// bridge4: ONE opfs-worker per tab, a channel per kernel; reads take no lock (File snapshots),
// writes share one handle per file ('readwrite-unsafe' on Chromium), a write that meets an
// outside lock goes to a private copy saved on close. (bridge3: released files reopen, real errno.)
// android1: versioned assets in Cache Storage; port-mode failed writes surface (next write/close + a FAILED line).
// lean1: opfs-worker shareStore (/root/sandpie = the app's store in scoped kernels under >>> lean).
// pysnap1: python3 starts from a snapshot of an already-imported interpreter (pySnapPick); side
// modules' TLS blocks and the wali.abi check reach the server copy (they were only in sandpie's).
// pysnap2: python snapshots in the in-process (JSPI, Android) engine too; picker waits out bridge fetches.
// pysnap3: a restored python3 keeps sitecustomize's /usr/lib/sandpie last on sys.path, as a cold one does.
// readv1: readv on a regular file is one fileRead then a scatter (restart-safe in the in-process
// engine: mutool read /root PDFs as shifted bytes and a false EOF on Android).
// lean2: shellfs download budget (EDQUOT from the OPFS and Dropbox-folder bridges, one note per command).
// lean3: lean2 merged into main (readv1 + the shellfs download budget).
// lean9: errno ENXIO defined (open("/dev/tty") without a controlling terminal trapped bash).
// vfs2: O_CREAT|O_EXCL decided by the OPFS bridge (git locks across tabs), FSYNC op, unlink(dir)
// EISDIR. (vfs1 is burned: it was requested before sandpie-server served these workers, so
// browsers may hold lean9 bytes under it -- versioned workers cache immutable for a year.
// /walios/ is served from sandpie-server's copy: push the workers THERE first, then bump.)
// vfs3: POSIX on the OPFS mount -- fsync, persistent symlinks, rename(dir), record locks/flock,
// 64-bit offsets, cross-tab coherence (bridge ops 14-18). The server copy went out first.
// vfs4: one inode/mtime per file across kernels, directory owners+modes, umask inheritance,
// getcwd ERANGE, O_NOFOLLOW (git's own test suite). Server copy went out first.
// vfs5: the environment as a NUL-separated file (__get_init_envfile0: values with newlines
// reach children), per-thread signal masks, argv/env as bytes (non-UTF-8 survives exec).
// Binaries linked with the new env reader (busybox net15, perl v=3, python_cxx v=12, git w1)
// need it; the server pins the old binaries' bytes for old kernels (walios/.v/). Server first.
// vfs6 (git's whole test suite, eze-paz/walios git-suite): fork() from a thread (git's filters
// and async helpers hung), named pipes, mtimes and '\' names and link() on the mount, exec
// EACCES and "#!" $0 as given, cd into symlinked dirs, signals raised in a handler, IPv6 '::'
// listeners (nc -l), loopback ports freed on exit. wali-proc-worker.js?v=tfork4.
// vfs7: O_CREAT|O_EXCL on a symlink is EEXIST, st_nlink counts links, directory times can be
// set (and step per change), opening a directory for writing is EISDIR.
// vfs8: wali.__stackhop (git w4's deep recursion continues on a fresh stack, t6700),
// FUTEX_REQUEUE moves waiters (musl condvars: git grep --threads deadlocked), CLOCK_REALTIME
// and gettimeofday below 1ms (mkdtemp retries). wali-proc-worker.js?v=tfork6.
WORKER_V = 'img38-polltid';   // img38-polltid: kernel/ poll, select and epoll_wait use the caller's fd table after a wait (the desktop's panel died when it launched an app).   // img37-nosnap: browser/ runs the main kernel (copy of kernel/ at walios 26e6ce3); the desktop demo's xfce-* fork is gone. vfs50-untar: boot and package tars keep paths over 100 bytes (GNU long names, pax headers, hard links), VM snapshots keep long names (bd488d7; farm e2e A/B e2e-untar-76: 0 regressions). vfs49-sigwake: a signal woken on a non-main thread waits for the main thread (browser/ copy, as kernel/). vfs48-xfce: farm/xfce kernel merge (thread signal wake, epoll ET, TIOCPKT, close_range, inotify). vfs47-exitself: a process ended from outside (killall at a tool deadline, OOM kill, a thread's exit_group) no longer hands its dead worker to the next process (the next 1-4 commands after a deadline hung; walios 3109d6f, hotfix without a farm A/B at the owner's request).   // vfs46-reincfix: the served kernel gains working worker reincarnation (the vfs45 bytes never reached the box; the reincarnation hang -- a spare's ready promise overwritten, a recycled worker without a control block -- fixed in walios 5cb5b38, merged 5dc07ac; farm e2e A/B 8: 0 status differences over 1364 packages x 2 engines; wali-proc-worker.js?v=tfork7).   // vfs45-reinc: worker reincarnation (clean-exit proc workers are parked and reused: no WebAssembly.instantiate per spawn; memory-bounded 512MB pool) + yieldNow (serve-loop reschedule without the setTimeout timer floor); keeps vfs44's sigforce   // vfs43-sig: a death by signal is a signaled wait status (node's child.signalCode), posix_spawn's mapped fds drop FD_CLOEXEC like dup2 (walios a880710; farm e2e A/B 0 differences). vfs42-rmfix: vfs42-rmfix: rm of a cloud-only file whose folder has no local copy; shared apps list real sizes (host shared-list); cloud listings dropped on each config post again (kept ones hid the guest's own writes in a Dropbox folder) (walios e6e297c). vfs41-walk: opfs-worker read-ahead fixes -- walks start below the workspace root, trees stay alive while files are read, listings survive config re-posts (walios 5f123dd). vfs40-sc: mmap honours MAP_FIXED / MAP_FIXED_NOREPLACE / free-range hints, mremap grows in place + MREMAP_FIXED, memfd_create, preadv/pwritev/fallocate on files, trivial sched_*/getcpu/sync/time syscalls (walios 1090f15; served file verified on the box). vfs39-noroot: vfs39-noroot: the bridge never lists the whole workspace recursively (walios adde1b9). vfs38-cf: Dropbox-folder projects use the workspace's opfs-worker over a cache (channel cf: listing, read-ahead, rev check on open, writes reported for upload; walks per channel; walios 389b4d0). vfs37-sweep: opfs-worker sweeps over dehydrated cloud trees -- one capped recursive listing per walk, background read-ahead 12 at a time, listing revs in 'hydrated' (walios bf6538d; real Dropbox 1,097 files: cold grep -r 848.5 s -> 144.1 s). vfs36-mremap: mremap as Linux -- EFAULT for an unmapped old range, ENOMEM growing without MREMAP_MAYMOVE, moved/shrunk mappings free their old pages (walios a83c171; farm e2e A/B 1148 = 1148 programs, both engines). vfs35-reliab: /root passes all of pjdfstest on both engines (permissions and owners kept by the bridge, inode numbers, hard links share one inode, unlinked-open files keep their bytes, special files), write-behind for /root writes (errors at the next write/fsync/close), faster process start (spare pool 4), no spurious EEXIST on in-process re-runs (walios f9606a6, on top of vfs34-nodethr).   // vfs34-nodethr: threads of a node process (worker_threads: a node worker on the same memory, nodeThreadRoute), port 0 = ephemeral port, shutdown(2) gives local peers EOF, UDP on the loopback inside the kernel (walios 23b0d4c). vfs33-pcmnt: hidden directories of the OPFS mount (m.opfsHidden: the desktop's whole-PC /root/.mnt, linked at /mnt) + no Dropbox note for EROFS (walios 2137826). vfs32-mf: opfs-worker multi-folder scope ("*" + folders, one per line: /root = whole workspace, writes only in the listed folders; walios 70e4a5d). vfs31: opfs-worker lists cloud folders live (host cloud-ls, no cloud index; older hosts keep their index).   // vfs30: link() without an OPFS mount (was EXDEV), eventfd/eventfd2, NETLINK_ROUTE (getifaddrs: lo); vfs29: clamp declared --max-memory on iOS; vfs28: iOS stateless mode - no VM/python snapshots saved, restored or built on iPhone (every command boots cold; an OOM can never poison the next boot).    // vfs27: iOS LOWMEM profile - 128MB per-process wasm cap, spare pool off (jetsam OOM loop)   // vfs26: OOM retry terminates each failed boot worker (they pinned memories) + OOM-kill fallback kills the youngest live process when nothing frees memory on its own (iPhone: first OOM then every start OOMs forever). // vfs25: kernel redeployed server-side (production walios kernel lived in the sandpie-server repo and was stale tfork5; clients that fetched ?v=vfs24 during the deploy window cached the OLD bytes immutable for a year -- 2026-11-29 OOM-repro validation crash; versioned .js now serves max-age=60 must-revalidate so this class is dead). // vfs24: a wasm-OOM start-failure exits 137 with the cause on stderr (not 127 'command not found'). vfs23: kernel OOM-retry at proc start (drop a pinned spare, wait, re-boot). vfs22: rootfs.tar.gz ?v=2 so fetchArt Cache-Stores it (the unversioned rootfs re-downloaded on every cold boot: iPhone 84s first call, 2026-11-29); boot tars fetched concurrently in wali-worker. // vfs21 (X11 display, walios-x11): 'listening'/'tcp-open' (the page connects to a guest loopback server: the X display pane; wali-proc-worker.js?v=tfork6: threads re-link the process's side modules; membarrier), 'fbuf-open' (the page reads Xvfb's -fbdir framebuffer out of the process's SharedArrayBuffer: zero-copy display), Xvfb+jwm autostart on the first client (m.autostart; unixConnect kicks it); vfs20: wali-worker saved-kernel-snapshot boot guard (blob: tars caught, vm-snap-bad to host; iPhone exit-127 loop); vfs19: walios-go-lp64 merged (LP64 ABI for Go linux/wasm binaries: wali.abi lp64 -> 8-byte pointers/iovecs/msghdr, rclone; FUSE readv/writev iov paths ABI-aware); keeps vfs18's FUSE mounts   // vfs17: a real wasm file at an explicit path runs that file (apk openssh's ssh), lseek on /dev/null = 0; vfs16: AF_UNIX stream sockets + SO_PEERCRED (ssh-agent), poll() idle-listener fix; vfs15: write() on a connected UDP socket is a datagram (Go DNS); vfs14: /dev/ttyS<N> serial ports + real UDP (desktop relay); vfs13: dlsym(RTLD_DEFAULT) global search (ILP32 runtimes); vfs12: opfs-worker lists/fetches/deletes sandpie/shared-installed from the team hub (the box had it first)

  // Where the OS images and package bundles (every .wasm and .tar.gz named below) come
  // from. '' = next to wali-worker.js, i.e. this server's /walios/ -- sandpie's own copies,
  // the default. A base ending in '/' fetches them from the public walios package release
  // instead (walios/cdn/README.md): `${PKG_BASE}busybox.wasm`. The release tag in that
  // base is the version, so the ?v= cache-busters are dropped there. Switching is this one
  // string, or self.WALIOS_PKG_BASE set before this file loads (how the e2e points at a
  // local proxy). Workers, bin/ scripts, cacert.pem and the package index stay on /walios/.
  // Sandpie's own hosts also send wali-worker.js the CDN url -> /walios/ copy map
  // (ART_LOCAL, as artFallback) so a CDN outage falls back to this server; a host that
  // must not touch this server (the public walios site) passes fallback:false.
  const PKG_BASE = typeof g.WALIOS_PKG_BASE === 'string' ? g.WALIOS_PKG_BASE : '';
  // The build farm's package index (eze-paz/walios .github/workflows/farm.yml): one
  // release per run, served by the same CDN as https://<cdn>/<tag>/index.json. Its runnable
  // packages join the package index as 'available' (one `apk add` away, never on PATH at
  // boot). '' = off; self.WALIOS_FARM_INDEX overrides it like WALIOS_PKG_BASE.
  // ON since 2026-11-03. farm-2026-11-04-42 (2026-11-04): the full catalog on
  // toolchain-2026-11-04-s, whose _start calls exit() -- before it a program returning from
  // main lost stdout buffered to a pipe (`tree d | wc -l` -> 1) -- plus the noarch packages
  // (scripts, data) as mods; 1115 built. farm-2026-11-05-44 (2026-11-05): the full catalog on
  // farm TC v33 (overlay headers after a package's own, strip a no-op, ...); 1134 built, 930
  // pass the e2e in both engines (913 before). A tag is a frozen snapshot, so moving to a newer
  // run is a deliberate edit here (+ walios-backend ?v).
  // farm-2026-11-05-44-pdf (2026-11-05): that index plus the PDF tools (poppler-utils, mupdf-tools,
  // qpdf: kind 'pkg', release pdftools-2026-11-05-2); its files point into those releases.
  // farm-2026-11-06-47-pdf (2026-11-06): R44, the full catalog on farm TC v35 (cmake/meson test
  // programs run through the build host) + the same PDF tools; 1159 built, 948 pass in both engines.
  // farm-2026-11-06-47-pdf-ocr (2026-11-09): that index + OCR (release ocrtools-2026-11-09-4,
  // recipe walios/build/ocrtools): tesseract 5.5.0 (leptonica 1.85.0, libtiff, LSTM only) and
  // tesseract-data (tessdata_fast spa cat eng osd), which `apk add tesseract` pulls in.
  // tests/walios/e2e-ocrtools.mjs passes in both engines.
  // farm-2026-11-06-47-pdf-ocr2 (2026-11-09): tesseract-data = the best_int models (release
  // ocrtools-2026-11-09-5), the same files the in-page ocr engine (tesseract.js) loads.
  // farm-2026-11-10-54-pdf-ocr2 (2026-11-10): R50 (Alpine's autotools + muon on the build host,
  // pkg-config target -L, libffi, native-configure retry...) + the same PDF and OCR tools;
  // 1178 built, 1103/1660 pass in both engines (new: bash, coreutils, gnupg, s6 family...).
  // farm-2026-11-19-69-70-pdf-ocr2 (2026-11-19): R63 full run + R64 canary over it (ICU via an
  // ELF-data asm fallback, posix_spawn, native exec from build helpers, ncurses from the sources
  // release) + the same PDF and OCR tools; 1235 built, 1157/1660 pass in both engines
  // (new: icu, harfbuzz, pango, glib, cairo, fontconfig, gnutls, util-linux, tcl, ocaml5...).
  // farm-2026-11-20-76-pdf-ocr2 (2026-11-20): R70 full run on farm TC v53 (.symver aliases in the
  // asm retry, host perl modules for DBD/spamassassin, vendor_perl layout, OpenSSL at the end of
  // program links) + the same PDF and OCR tools; 1320 built, 1245/1660 pass in both engines
  // (new: fuse3, memcached, spamassassin, numactl, lksctp-tools, libkcapi, ~45 perl modules...).
  // farm-2026-11-23-86m-pdf-ocr2 (2026-11-26): R80 full run + R81 canary over it (GNU mirrors when
  // ftp.gnu.org times out, dep tclConfig.sh/apr build tree at their Alpine paths, doas, Lua
  // subpackages) + the same PDF and OCR tools; 1341 built, 1282/1660 pass in both engines on the
  // ILP32 runtimes (new: doas, apr-util, tk, lua-busted...). Its Python/Perl/Lua C modules are
  // ILP32 (the runtimes are ILP32 since 2026-11-26).
  // farm-2026-11-27-91m2-pdf-ocr2 (2026-11-27): R84 full run over the above -- every side module
  // exports __wasm_call_ctors, so C++ static initializers run (matplotlib ft2font); packages R84
  // did not build (transient dl-failed) and ruby-rr keep the 86m entry. 1365 indexed, 1281/1660
  // pass in both engines on the 91m index (ruby-rr, the one loss, is back from 86m).
  // farm-2026-11-27-92m-pdf-ocr2 (2026-11-27): R85 canary over the above -- Lua/Perl side modules
  // get OpenSSL and pthread_create/dladdr stubs their runtimes lack, apache2's pointer-size check;
  // 1373 indexed, 1290/1660 pass in both engines, none lost (new: apache2, lua-sqlite, lua-dbi,
  // lua-ossl, lua-ldap, perl-dbd-sqlite, apache-mod-auth-radius...).
  // farm-2026-11-27-92m-x11 (2026-11-27, walios-x11 branch): the above + the X11 releases -100/-101/-102
  // (Xvfb, jwm, twm, xeyes, xclock, xterm, xsetroot, xprop, xwininfo, xdpyinfo, xwd, xauth) with
  // runtime deps (xorg-server -> xkbcomp, keymaps, fonts; each X program -> xorg-server).
  // farm-2026-11-28-92m-x11b: + Tcl/Tk 8.6.18 unthreaded, tcltk-scripts, py3-tkinter (-109), sdl2-demo (-108).
  // farm-2026-11-28-92m-x11c: + gtk3-hello (-122: GTK 3.24.52, X11 backend; needs threads, so the worker engine only).
  // farm-2026-11-27-92m-pdf-ocr2-ssh3 (2026-11-27): the above + openssh 10.6p2 as kind 'pkg'
  // (release openssh-2026-11-27-3: every program built with the real fork, walios branch
  // farm/openssh): ssh-keygen, ssh-agent/ssh-add (AF_UNIX, kernel vfs16), sshd, scp, sftp.
  // /usr/local/bin/sshd wraps /usr/sbin/sshd (absolute path, sshd user, host keys).
  // farm-2026-11-27-92m-pdf-ocr2-ssh4 (2026-11-27): openssh as the FARM builds it now (kind pkg
  // from farm/ci/pkg/openssh, release farm-2026-11-27-104), /usr/local/bin/ssh -> /usr/bin/ssh:
  // with kernel vfs17 a bare `ssh` is 10.6p2 after `apk add openssh` (the built-in 9.9p1 before).
  // Packages resolve relative to this URL (same tag). If the CDN is unreachable, `apk add`
  // of a farm package fails with the fetch error; everything built in keeps working.
  // farm-2026-11-29-92m-merge (2026-11-29): x11c (1394 pkgs, the 21 X11 ones) + rclone 1.76.0
  // (full stock go build) + openssh 10.2p1 + pjdfstest + the 11 go-walios-12 programs: 1408.
  // farm-2026-11-30-92m-merge-x11e (2026-11-30): x11d with sdl2-demo (keys no longer trap) and xterm (real fork:
  // it runs its shell on the worker engine) from farm-2026-11-30-132: 1410.
  // farm-2026-11-29-92m-merge-x11d (2026-11-29): the above + xshot (the agent's eyes: the X
  // display to a PNG) and xdo (its hands: XTEST move/click/key/type), farm releases -123/-124: 1410.
  // farm-2026-11-30-92m-merge-r110 (2026-11-30): x11e + farm R110 (farm-2026-11-30-130): nsd,
  // lua-curl, lua-sql, perl-gd(+gdgraph, gdtextutil), perl-xml-parser(+xml-rss, xml-xpath),
  // libwebsockets, apache2: 1416 indexed, e2e 1296 both engines.
  // farm-2026-11-30-92m-merge-r111: r110 + farm R111 (farm-2026-11-30-133): krb5, lighttpd, newt,
  // brotli, libtirpc: 1419 indexed, e2e 1302 both engines.
  // farm-2026-11-30-92m-merge-r112: r111 + farm R112 (farm-2026-11-30-134): krb5 complete ->
  // libtirpc, rpcbind, unfs3, conntrack-tools: 1422 indexed, e2e 1305 both engines.
const FARM_INDEX = typeof g.WALIOS_FARM_INDEX === 'string' ? g.WALIOS_FARM_INDEX
    : 'https://walios-pkgs.gasn2-04a.workers.dev/farm-2026-11-30-92m-merge-r112/index.json';
  const ART_LOCAL = {};
  // The X display, started on its first client (wali-worker.js autostarts): a program on
  // DISPLAY=:0 -- through /tmp/.X11-unix/X0 or 127.0.0.1:6000 -- or the Display pane
  // (modules/walios-display.js) starts Xvfb + a window manager, once xorg-server is installed.
  // Clients started meanwhile wait in connect() until it listens. Log: /tmp/walios-x11.log.
  const X11_SESSION = [
    'exec >/tmp/walios-x11.log 2>&1 </dev/null',
    // fontconfig (Xft, cairo, pango clients) has no config of its own in walios
    'if [ ! -e /etc/fonts/fonts.conf ]; then mkdir -p /etc/fonts; printf "%s\n" "<?xml version=\\"1.0\\"?>" "<fontconfig><dir>/usr/share/fonts</dir><cachedir>/tmp/fontconfig</cachedir></fontconfig>" > /etc/fonts/fonts.conf; fi',
    'Xvfb :0 -screen 0 ${WALIOS_X11_SCREEN:-1280x800x24} -listen tcp -ac -fbdir /tmp &',   // -fbdir: mmap the framebuffer (/tmp/Xvfb_screen0), which the kernel hands the page zero-copy ('fbuf-open')
    'X=$!',
    'export DISPLAY=:0',
    'command -v xsetroot >/dev/null && xsetroot -solid "#24323a"',
    '( sleep 1; for wm in jwm twm; do if command -v $wm >/dev/null; then $wm; break; fi; done ) &',   // 1s settle: jwm could start before Xvfb accepted connections and exit silently
    'wait $X',
  ].join('\n');
  const X11_AUTOSTART = [{ ports: [6000], paths: ['/tmp/.X11-unix/X0', '@/tmp/.X11-unix/X0'], need: 'Xvfb', argv: ['sh', '-c', X11_SESSION] }];
  const BB_VER = 'net15';   // net15: the NUL-separated env reader (needs WORKER_V vfs5+)
  // busybox.wasm AND busybox.links (the applet set): bump together
  // Applets of BB_VER that ash runs without an execve (busybox 1.36.1 APPLET_NOEXEC /
  // APPLET_NOFORK, intersected with busybox.links). The kernel swaps an `apk add`ed package
  // in for any other applet of the same name, but these never reach it: by bare name they
  // stay busybox's, so apk tells the caller to run the package by path. Regenerate on a bump.
  const BB_INPROC = new Set(('clear reset basename chmod chown cksum cp cut date dd df dirname echo env expr ' +
    'false fold head id ln logname ls md5sum sha1sum sha256sum mkdir mkfifo mktemp mv nproc paste printenv ' +
    'printf pwd readlink realpath rm rmdir seq shuf sort stat tac test touch true truncate tty whoami yes ' +
    'which awk find xargs hostname free kill killall ps uptime getopt hexdump xxd').split(' '));
  // w2: exports __stack_pointer/__tls_base (a fork from a thread needs them), iconv; w1 stays
  // live for tabs on the vfs5 kernel. git-extras: scalar, git-shell, git-http-backend, git-daemon,
  // mounted the first time git runs (kept out of the boot-time git-core).
  const GIT_WASM = 'git-2.45.3-w4.wasm', GIT_EXTRAS = 'git-extras.tar.gz?v=3';   // w4: built with libcurl; git-extras v3 adds git-remote-http(s)/ftp(s) + git-http-fetch from the same tree
  const OSSH = 'openssh.', OSSH_V = '?v=10.6p2';   // the built-in ssh client (manifest below)
  const art = (u) => {
    if (!PKG_BASE || !u || u[0] === '/' || /^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
    const cdn = PKG_BASE + u.replace(/\?.*$/, '');
    ART_LOCAL[cdn] = u;
    return cdn;
  };

  // The main CPython. Reactor exec model: its exports are not wrapped in thunks that
  // re-run __wasm_call_ctors, which is what made every cross-module call re-initialise
  // mimalloc and flood stderr (25GB across a 12-package run, ~14x slower imports).
  // v=9: rebuilt against the current wali-musl (walios/build/cpython/build.sh), so
  // _posixsubprocess forks with the vfork protocol: subprocess/Popen/os.popen work.
  // v=10: posix_spawn on the kernel's spawn syscall (wali_spawn.c): os.system,
  // os.posix_spawn(p) and C popen()/system() work instead of failing on __clone.
  // v=11: posix_spawn(setsid=True) reaches the kernel (fdmapLen flag bit).
  // v=12: v=11's recipe (runtimes/cpython-v11, removed 2026-12-14: see git history) with the NUL-separated env
  // reader: environment values containing newlines reach Python. Needs WORKER_V vfs5+.
  // 2026-11-26 ILP32 flip: python_cxx v13, perl v4 (+perllib v3), lua v3, pylib v4 and the
  // bundles (numpy v5, mpl v5, docs v7, extras v7) are the farm's 32-bit-long ABI, so farm
  // mod/lib packages dlopen into them. Old bytes stay served from the box's walios/.v/ pins.
  const MAIN = art('python_cxx.wasm?v=13');
  // Perl 5.44.0 (walios/build/perl/build.sh): core XS modules linked in statically; its
  // library (perllib.tar.gz, privlib /usr/lib/perl5/5.44.0) mounts on first run.
  // v=2: DynaLoader -- XS modules from the farm (auto/*/*.so) load as wasm side modules.
  // v=3: the NUL-separated env reader (needs WORKER_V vfs5+); perllib.tar.gz unchanged.
  const PERL = art('perl.wasm?v=4');
  // Lua 5.4.8 (walios/build/lua/build.sh). v=2: C modules (/usr/lib/lua/5.4/*.so, wasm side
  // modules) load through require; Alpine's module paths (/usr/share/lua, /usr/lib/lua).
  const LUA = art('lua.wasm?v=3');
  const CLANG = art('clang.wasm?v=1');       // yowasp LLVM 22 core, shared+imported memory (see manifest())   // v=8: imports its memory (pthreads); same interpreter otherwise

  // Every package bundle, with the mount point it unpacks to.
  const BUNDLES = {
    // v=2: ships Lib/_sysconfigdata__linux_x86_64-linux-gnu.py (sysconfig worked only
    // once the numpy bundle happened to be mounted, and then described the build host).
    stdlib:  ['pylib.tar.gz?v=4', '/py'],   // v3: checked-hash .pyc for every module (the shipped timestamp .pyc never matched: tar mtimes are not kept)
    ext:     ['walios-ext.tar.gz', '/ext'],
    // certifi (TLS), packaging (micropip's resolver) and _shims/ctypes, which MUST be on
    // the path before stdlib ctypes or pandas fails to import. Also requests + urllib3 +
    // idna + charset_normalizer, and the two C extensions they need: zlib (which lived in
    // the 16MB numpy bundle) and _ssl (in the 11MB docs bundle). `import requests` used to
    // fail outright or drag a whole heavy bundle in for one HTTP call. Eager, ~2.4MB gz,
    // paid once per interpreter boot.
    extras:  ['walios-extras.tar.gz?v=7', '/site-packages'],   // v6: checked-hash .pyc for every module; v5: ctypes stub raises OSError (pip/ensurepip work); source walios/build/python-shims
    numpy:   ['walios-numpy.tar.gz?v=5', '/site-packages'],   // v4: checked-hash .pyc
    docs:    ['walios-docs.tar.gz?v=7', '/site-packages'],   // v6: checked-hash .pyc (it shipped 97 for 1304 modules); the current _shims/ctypes (v5's stale copy overwrote extras' when docs mounted)
    mpl:     ['walios-mpl.tar.gz?v=5', '/site-packages'],   // v4: checked-hash .pyc
  };
  for (const k in BUNDLES) BUNDLES[k][0] = art(BUNDLES[k][0]);

  // Which bundle provides which top-level module, for mount-on-import-miss.
  const LAZY_PKGS = (() => {
    const m = {};
    for (const n of ['numpy', 'pandas', 'dateutil', 'pytz', 'tzdata', 'six', 'msgpack', 'simplejson']) m[n] = BUNDLES.numpy;
    for (const n of ['PIL', 'lxml', 'docx', 'openpyxl', 'pptx', 'reportlab', 'pypdf', 'PyPDF2', 'bs4', 'soupsieve',
                     'fontTools', 'xlsxwriter', 'olefile', 'OleFileIO_PL', 'striprtf', 'chardet', 'charset_normalizer',
                     'et_xmlfile', 'fpdf', 'pdfminer', 'typing_extensions']) m[n] = BUNDLES.docs;
    for (const n of ['matplotlib', 'mpl_toolkits', 'contourpy', 'kiwisolver']) m[n] = BUNDLES.mpl;
    return m;
  })();

  const PY_ENV = {
    PYTHONHOME: '/py',
    PYTHONPATH: '/site-packages/_shims:/py/Lib:/ext:/site-packages',
    PYTHONDONTWRITEBYTECODE: '1',
    MPLBACKEND: 'Agg',
    MPLCONFIGDIR: '/site-packages/_mplcache',      // prebuilt font cache: the in-guest scan costs >600s
    SSL_CERT_FILE: '/site-packages/certifi/cacert.pem',  // default context otherwise loads ZERO CA certs
    // Where `apk add` mounts the farm's pure-Perl / pure-Lua modules (Alpine's own paths:
    // vendor_perl, and share/lua/<ver> for every Lua). perl's own @INC is /usr/lib/perl5.
    // (/usr/share/perl5 too: the farm's build host puts INSTALLDIRS=vendor modules there.)
    PERL5LIB: '/usr/share/perl5/vendor_perl:/usr/share/perl5:/usr/lib/perl5/vendor_perl',
    LUA_PATH: '/usr/share/lua/5.4/?.lua;/usr/share/lua/5.4/?/init.lua;/usr/share/lua/common/?.lua;/usr/share/lua/common/?/init.lua;;',
  };

  g.WALIOS_BACKEND = {
    WORKER_V,
    MAIN,
    BUNDLES,
    LAZY_PKGS,
    PY_ENV,

    // Every program EVERY host has. python/python3 must resolve to the SAME binary
    // run_python uses (`pydl` is a historical alias). The rest used to be added per host:
    // the terminal had qjs/js/qjsc and rustc, the tool did not, so "qjs works in the
    // terminal but exits 127 in walios()" was a real report. One list now; a host adds
    // only what genuinely exists nowhere else (the terminal's page-side cc bridge).
    manifest(busybox) {
      const m = { busybox, sh: busybox, ash: busybox, hush: busybox,
               python: MAIN, python3: MAIN, pydl: MAIN,
               lua: LUA, perl: PERL, 'perl5.44.0': PERL,
               // QuickJS-ng 0.16.2, wasm32-wasi-threads. ?v=threads: the unversioned URL is
               // cached for a day, so a browser that had the OLD (private-memory) build kept
               // serving it after the rebuild -- the kernel refused it and qjs exited 127 in
               // one session while working in a fresh one.
               qjs: 'qjs.wasm?v=threads', js: 'qjs.wasm?v=threads', qjsc: 'qjsc.wasm?v=threads',
               // node: NOT a wasm guest. node-stub.wasm is a 652-byte WALI module that
               // declares the syscall imports and a shared env.memory, purely so the
               // kernel's _workerPlan() can derive names/sigs/memory the way it does for
               // any guest; wali-worker.js then starts walios-node-poc/node-proc-worker.js
               // instead of wali-proc-worker.js, and node's own lib/*.js runs on the page's
               // V8 over our syscalls. Absolute path because it does not live under
               // /walios/. See walios-node-poc/README.md.
               node: (g.WALIOS_NODE_BASE || '/walios-node-poc/') + 'node-stub.wasm',
               // The OpenSSH 10.6p2 CLIENT, built in like a distro's openssh-client (it was ssh 9.9p1
               // alone, ssh.wasm?v=ssl2 on OpenSSL 1.1.1). The farm's build (release
               // farm-2026-11-27-104, real fork: ssh-agent daemonizes), each fetched on first use.
               // sshd is `apk add openssh` (the server half: sshd, its helpers, a wrapper that
               // makes the sshd user and host keys). scp/sftp run /usr/bin/ssh, which is this ssh.
               ssh: OSSH + 'ssh.wasm' + OSSH_V, slogin: OSSH + 'ssh.wasm' + OSSH_V,
               scp: OSSH + 'scp.wasm' + OSSH_V, sftp: OSSH + 'sftp.wasm' + OSSH_V,
               'ssh-keygen': OSSH + 'ssh-keygen.wasm' + OSSH_V, 'ssh-agent': OSSH + 'ssh-agent.wasm' + OSSH_V,
               'ssh-add': OSSH + 'ssh-add.wasm' + OSSH_V, 'ssh-keyscan': OSSH + 'ssh-keyscan.wasm' + OSSH_V,
               make: 'make.wasm', gmake: 'make.wasm',
               // Farm builds (Alpine aports -> WALI ILP32, eze-paz/walios release
               // farm-2026-11-03-29), fetched on first use. ?v= = upstream version. nano reads
               // terminfo from the data bundle below (Alpine's ncurses-terminfo-base at the same
               // version: the farm ships binaries only). xz is from branch farm-2026-11-03-34 on
               // toolchain-2026-11-03-r: that sysroot's syscall() answers ENOSYS without printing
               // (xz probes landlock, NR 444; the old one wrote "Invalid syscall var call" into
               // `xz -dc` output) and its _start calls exit(), so stdout is flushed.
               sqlite3: 'sqlite3.wasm?v=3.54.1', zip: 'zip.wasm?v=3.0', nano: 'nano.wasm?v=9.3',
               xz: 'xz.wasm?v=5.8.4', file: 'file.wasm?v=5.48',   // file: branch farm-2026-11-03-35, same toolchain
               // rsync: branch farm-2026-11-04-40 with a REAL fork() (sysroot -D__WALI_ASYNCIFY_FORK +
               // wasm-opt --asyncify): its local receiver is a fork child that never execs.
               rsync: 'rsync.wasm?v=3.5.1',
               // 126MB, fetched on first use. Named rustc-wasm: `rustc` is the walios/bin wrapper,
               // which answers --version without loading this (exec resolves by basename here).
               'rustc-wasm': 'rustc-threads.wasm',
               // LLVM 22 (yowasp's build, converted to shared memory: scripts/wasm-import-memory.mjs
               // --shared) as an ordinary guest -- one 75MB module that dispatches on argv[0].
               // `cc`/`gcc` are the driver wrapper from walios/bin (the driver cannot spawn its
               // cc1/wasm-ld steps, the wrapper runs them as processes). It used to run on the
               // PAGE, terminal-only: `cc` in the tool hung to the timeout.
               // NB `ar`, `ranlib`, `ld`, `nm`, `strip` and `objdump` are deliberately NOT here:
               // they are seeded as absolutising wrapper scripts by toolBlobs() (see walios/bin/ar)
               // because clang.wasm resolves relative paths against "/". A manifest entry would
               // materialise /bin/ar and shadow the wrapper, since PATH is /bin:/usr/bin.
               // nm/strip/objdump WERE here, under their plain names, and that is exactly how
               // they stayed broken: `nm foo.o` looked for /foo.o. libtool builds its symbol
               // pipe from a relative-path nm probe, so the pipe came out empty and every
               // libtool link died with `eval: syntax error: unexpected "|"`. See walios/bin/nm.
               // The raw driver is `clang-22`, NOT `clang`: exec resolves a program by its
               // basename here first, so with `clang` in the manifest the cc wrapper seeded
               // as /usr/bin/clang (toolBlobs) was never reached, and a plain `clang k.c`
               // died with "no such file or directory". See walios/bin/cc.
               'clang-22': CLANG, 'wasm-ld': CLANG, 'llvm-ar': CLANG, 'llvm-ranlib': CLANG,
               'llvm-nm': CLANG, 'llvm-strip': CLANG, 'llvm-objdump': CLANG };
      for (const k in m) m[k] = art(m[k]);
      return m;
    },

    // ONE mount strategy for every host. It used to fork: 'terminal' unpacked all six
    // bundles on the first `python` because an interactive shell had nothing to service
    // a lazy mount, while 'repl'/'tool' unpacked three. That fork is what let the walios()
    // tool ship with the lazy list and NO mount channel, so numpy/pandas/PIL/docx simply
    // did not exist there. Every host now carries hostChannel() below, so every host can
    // mount on demand and the mode argument is kept only so old callers keep working.
    eagerTars(_mode) {
      const t = { 'python.wasm': [BUNDLES.stdlib], [MAIN]: [BUNDLES.stdlib, BUNDLES.ext, BUNDLES.extras],
               'rustc-threads.wasm': [['wali-rust-sysroot.tar.gz', '/sysroot']],
               [PERL]: [['perllib.tar.gz?v=3', '/usr/lib/perl5']],
               'nano.wasm?v=9.3': [['terminfo.tar.gz?v=6.6', '/']],         // /etc/terminfo (xterm, linux, vt100, dumb, ...)
               'file.wasm?v=5.48': [['file-magic.tar.gz?v=5.48', '/']],     // /usr/share/misc/magic.mgc (Alpine libmagic 5.48)
               // clang's resource dir (builtin headers, compiler-rt) at /usr, the WALI musl
               // headers + libc at /sysroot. rustc's sysroot unions into /sysroot (lib/rustlib/).
               // onig-wali unpacks /opt/wali/{lib/libonig.a,include/oniguruma.h}, which `cc`
               // already has on its default -I/-L (see walios/bin/cc), so `-lonig` just works.
               // The OS ships it because WALI's ABI defeats oniguruma's own type selection:
               // st.h/regint.h pick a pointer-sized integer from {long, long long} only, and
               // here BOTH are 8 while a pointer is 4, so neither branch fires and st_data_t
               // and hash_data_type are never declared. Every dependent (jq's vendored copy
               // included) died on "unknown type name 'hash_data_type'". scripts/
               // build-oniguruma-wali.sh supplies uintptr_t by FLAG, with no source patch.
               [CLANG]: [['llvm-resources.tar.gz', '/usr'], ['wali-sysroot.tar.gz', '/sysroot'],
                         ['onig-wali.tar.gz', '/']] };
      // BUNDLES entries are art()'d already; art() leaves an absolute url alone.
      const o = {};
      for (const k in t) o[art(k)] = t[k].map(([u, p]) => [art(u), p]);
      return o;
    },

    env(mode) {
      const e = Object.assign({}, PY_ENV);
      // NO_COLOR for the agent-facing hosts only. stdout looks like a tty here, so
      // colourising tools reach for ANSI: `jq '.a'` came back as
      // ESC[1;39m[ESC[0;39m2ESC[0m... which is noise in a tool result a model has to
      // read, and worse, noise it might quote back. The interactive TERMINAL is the one
      // host where colour is wanted, so it is excluded. NO_COLOR is the cross-tool
      // convention (jq, ls, grep, ripgrep and others honour it).
      if (mode !== 'terminal') e.NO_COLOR = '1';
      // This backend is the BROWSER host: every process gets its own worker and the
      // kernel answers blocking syscalls asynchronously (dlopen17), so epoll â€” and
      // therefore asyncio â€” works.
      // Hosts that cannot do this (the node one) simply never set the flag, and
      // walios-repl.py's _loop_usable() then drives coroutines directly.
      e.SANDPIE_ASYNCIO = '1';
      e.SANDPIE_LAZY_PKGS = JSON.stringify(LAZY_PKGS);
      // Autoconf reads $CONFIG_SITE before anything else and, failing that, only
      // $prefix/share/config.site -- where prefix is the PACKAGE's --prefix (default
      // /usr/local), not ours. So the file has to be named explicitly or configure would
      // never look at /etc. See toolBlobs() for what it contains and why.
      e.CONFIG_SITE = '/etc/config.site';
      return e;
    },

    // ---- TLS trust + git config, for EVERY walios host ------------------------
    // PY_ENV's SSL_CERT_FILE points at /site-packages/certifi/cacert.pem, which only
    // exists once python's companion tar has been mounted. Anything that needs TLS
    // before that -- `git clone`, wget, curl -- then has no trust store at all. The
    // terminal seeded a real bundle and pointed the env at it; the walios() TOOL did
    // not, so a clone that worked in the terminal died in the tool with
    //   SSL certificate problem: unable to get local issuer certificate
    // Both now take the same two helpers, so they cannot drift again.
    CA_PATH: '/etc/ssl/certs/ca-certificates.crt',

    tlsEnv() {
      return {
        SSL_CERT_FILE: this.CA_PATH,
        CURL_CA_BUNDLE: this.CA_PATH,
        GIT_CONFIG_GLOBAL: '/etc/gitconfig',
        // Never prompt. A private repo cloned without credentials made git ask
        // "Username for 'https://github.com':", read EOF on the tool's closed stdin,
        // and die with exit 128 and the error swallowed -- so the clone "silently
        // did nothing". With prompting off git fails immediately and SAYS it needs
        // credentials, which is the actionable message; put a token in the URL for a
        // private repo (https://x-access-token:TOKEN@github.com/owner/repo).
        GIT_TERMINAL_PROMPT: '0',
        // No pager and no interactive editor: an agent's `git log` must not try to run less,
        // and `rebase --continue` must not wait for an editor that cannot open.
        GIT_PAGER: 'cat', PAGER: 'cat', GIT_EDITOR: 'true', EDITOR: 'true',
      };
    },

    // ---- ONE boot for every host -----------------------------------------------
    // The run message a host posts to wali-worker.js, assembled in one place: the
    // busybox root, the package index folded into the manifest and lazyTars, the TLS
    // trust store + gitconfig, the apk client + its TSV, python's import-miss shim, and
    // the env every guest needs. Hosts add only what is theirs (the terminal's build
    // script, the tool's soffice bridge, the REPL's entry script). Every "worked in the
    // terminal, missing in the tool" bug in this file's history was a host forgetting one
    // of these; now there is nothing to forget.
    //
    //   kind        'terminal' | 'tool' | 'repl'  (selects env(kind) / eagerTars(kind))
    //   base        where /walios/ is reachable from the caller (default '/walios/')
    //   busybox     root module url (default this.BUSYBOX)
    //   pkgs        pkgIndex() result or a promise of one (optional)
    //   manifest    host additions; win over the package index
    //   lazyTars    host additions, keyed by module url
    //   blobs       host additions, path -> ArrayBuffer/Uint8Array; win over the defaults
    //   env         host additions; win over the defaults
    //   rpc         seed sitecustomize + SANDPIE_HOST_RPC=1 so python can ask for bundles
    //               over the frame channel (default true; the REPL brings its own)
    //   fallback    false = no CDN -> /walios/ fallback map (hosts that are not sandpie)
    //   argv, cwd, pty, cols, rows   as in the run message
    // v=net5: linked against a libc whose long double code matches the compiler's 128-bit
    // layout (the old libc.a had frexpl/strtod built for the 80-bit layout: printf %f and
    // seq recursed to a stack overflow, awk floats and sort -n returned garbage). Also:
    // long options, ls colours (on a tty only), base64, md5sum/sha1sum/sha256sum, stat -c.
    // Built by sandpie-server/scripts/build-busybox-wali.sh. v=net4 was the fuller-coreutils build.
    // v=net6: same build plus --export=__stack_pointer/__tls_base, which the kernel needs to
    // hand an Asyncify fork child its parent's stack pointer (busybox `timeout` killed nothing
    // before: the grandchild's frames landed on top of the ones it inherited).
    // v=net7: tar (create/extract, -z/-j/-J via seamless gzip/bzip2/xz), gzip/gunzip/zcat,
    // bzip2/bunzip2, unzip, diff/cmp built in. The catalog's GNU tar was `rmt` and its
    // grep/diffutils/findutils were gnulib test helpers (the farm picked the wrong
    // executable); those catalog entries are gone and busybox provides the commands.
    BUSYBOX: art('busybox.wasm?v=' + BB_VER),   // net8: CONFIG_FEATURE_WGET_OPENSSL -- `wget https://` works (helper: /bin/openssl)
    //                                net9:  FEATURE_TAR_OLDGNU/OLDSUN -- tar reads v7-format archives (jq's)
    //                                net10: ls -t / grep -A-B-C and the rest of the standard flag surface
    //                                net11: --import-memory -- the KERNEL owns the linear memory, so a
    //                                       terminated process no longer leaks it (see e2e-process-ceiling)
    //                                net12: CONFIG_DESKTOP -- the non-essential applet flags (od -A, ...)
    //                                net13: rebuilt from the committed recipe (defconfig minus unlisted
    //                                       applets -- the old base .config was never committed), with
    //                                       Asyncify narrowed to the fork paths: sort -n 200k 6.7s -> 3.5s
    //                                       in the browser rig; hush ${x:1:2} and readlink -f now work
    //                                net14: + dd tee patch xxd nproc shuf egrep fgrep bc dc whoami more
    //                                       ps pgrep pkill pidof top killall (the last six read /proc,
    //                                       which the kernel serves from WORKER_V proc4)
    async runMessage(o) {
      const base = o.base || '/walios/';
      const bb = o.busybox || this.BUSYBOX;
      const pkgs = o.pkgs ? await o.pkgs : null;
      const rpc = o.rpc !== false;
      this._gitUser = o.gitUser || null;          // read by tlsBlobs() below
      const blobs = Object.assign({}, await this.tlsBlobs(base), await this.toolBlobs(base), pkgs ? this.pkgBlobs(pkgs) : {});
      if (rpc) {
        // On the default path for every python in the guest, so an import miss can ask
        // the host for the bundle. Without it numpy/pandas/PIL/docx simply did not exist
        // in the walios() tool while the terminal had them.
        try { const r = await fetch(base + 'walios-sitecustomize.py?v=6'); if (r.ok) blobs['/site-packages/_shims/sitecustomize.py'] = await r.arrayBuffer(); } catch (_) {}
      }
      Object.assign(blobs, o.blobs || {});
      const env = Object.assign(
        { HOME: '/root', TERM: o.pty ? 'xterm' : 'dumb', PATH: '/usr/local/bin:/bin:/usr/bin:/py/bin', PS1: o.pty ? 'walios:$PWD$ ' : '', HOSTNAME: 'walios', LC_ALL: 'C.UTF-8',
          DISPLAY: ':0',   // the X display (X11_AUTOSTART): GUI programs just work once xorg-server is installed
          // git's scripted commands (git submodule, git-sh-setup, mergetool...) live here (git-core.tar.gz
          // below); the binary's own exec-path is the build prefix, which does not exist in walios.
          GIT_EXEC_PATH: '/usr/libexec/git-core' },
        rpc ? { SANDPIE_HOST_RPC: '1' } : {},
        this.env(o.kind),
        // AFTER env(): its SSL_CERT_FILE points at certifi, which only exists once python's
        // companion tar is mounted, and git/wget need trust before that.
        this.tlsEnv(),
        o.env || {});
      return {
        t: 'run', wasm: bb,
        strace: !!g.WALIOS_STRACE,   // debugging: self.WALIOS_STRACE = true logs every syscall to stderr
        manifest: Object.assign({}, pkgs ? pkgs.manifest : {}, this.manifest(bb), o.manifest || {}),
        // o.tars: extra boot tars after the rootfs (a conversation's saved VM state, see
        // sandpie-worker.js _waliosVm*). The kernel installs a run message's tars on EVERY run,
        // so a host passes them on a kernel's first run only.
        // git-core.tar.gz: git 2.45.3's scripted commands for GIT_EXEC_PATH (built by eze-paz/walios
        // farm/ci/gittests). Without it `git submodule` was 'not a git command'.
        // rootfs.tar.gz must be versioned: fetchArt only Cache-Stores ?v= urls, so the
        // unversioned rootfs re-downloaded on EVERY cold boot (iPhone 84s first call,
        // 2026-11-29). Bump ?v= whenever the served rootfs.tar.gz is rebuilt.
        tars: [[art('rootfs.tar.gz?v=2'), '/'], [art('git-core.tar.gz?v=4'), '/']].concat(o.tars || []), opfs: '/root', blobs,
        // /files is what the Pyodide backend calls the same OPFS root; a model that
        // learned "/files/..." paths there must not get ENOENT here.
        links: Object.assign({ '/files': '/root' }, o.links || {}),
        lazyTars: Object.assign({}, pkgs ? pkgs.lazyTars : {}, this.eagerTars(o.kind), o.lazyTars || {}),
        // After manifest()/eagerTars() above have art()'d every name into ART_LOCAL.
        artFallback: PKG_BASE && o.fallback !== false ? Object.assign({}, ART_LOCAL) : undefined,
        env, cwd: o.cwd || '/root', argv: o.argv, pty: !!o.pty, cols: o.cols || 120, rows: o.rows || 40,
        // Python snapshots (wali-worker.js pySnapPick): only for a host that shares them across
        // its kernels (sandpie-worker.js _pySnapMsg).
        pySnap: o.pySnap ? { layers: this.PY_SNAP_LAYERS } : undefined,
        autostart: o.autostart === false ? undefined : X11_AUTOSTART,
      };
    },

    // The layers a python3 can start from, smallest first, each holding the one before. What
    // they hold is what prod's python3 runs import (14 days to 2026-11-08: 10,486 of 14,072
    // runs stdlib only; requests 1,263, openpyxl 880, pypdf 541, docx 462, PIL 119, reportlab
    // 72, pandas 68, numpy 35). Names are what the builder imports, submodules included, so a
    // restored `from reportlab.platypus import ...` finds them loaded too. Cold, on prod's
    // binary: `import requests` 2.6s, openpyxl 4.1s, pandas 5.9-7.3s, all of them 10-12s.
    // `base` (any: true) serves every other python3 run: interpreter start + the stdlib modules
    // scripts reach for.
    PY_SNAP_LAYERS: (() => {
      const base = ['json', 're', 'math', 'datetime', 'time', 'random', 'collections', 'itertools', 'functools',
        'pathlib', 'csv', 'io', 'subprocess', 'shutil', 'glob', 'tempfile', 'typing', 'dataclasses', 'statistics',
        'decimal', 'string', 'textwrap', 'hashlib', 'base64', 'zipfile', 'struct', 'copy', 'pprint', 'argparse',
        'logging', 'traceback', 'urllib.request', 'urllib.parse', 'html', 'xml.etree.ElementTree', 'gzip', 'uuid',
        'calendar', 'unicodedata', 'heapq', 'bisect', 'operator', 'enum', 'contextlib', 'inspect', 'email.message',
        'threading', 'concurrent.futures', 'asyncio'];
      const office = base.concat(['requests', 'openpyxl', 'pypdf', 'docx', 'lxml.etree', 'PIL.Image',
        'reportlab.pdfgen.canvas', 'reportlab.platypus', 'reportlab.lib.pagesizes']);
      const data = office.concat(['numpy', 'pandas']);
      return [{ name: 'base', any: true, pkgs: base }, { name: 'office', pkgs: office }, { name: 'data', pkgs: data }];
    })(),

    // The shell tools every host seeds into /usr/bin: the `cc` driver wrapper (also `gcc`),
    // wfetch/wextract (the fetch + unpack steps build-pkg uses; they were page requests
    // only the terminal answered) and build-pkg itself (an Alpine aport -> a wasm binary,
    // in-guest). Source of truth: sandpie-server/walios/bin/*, served under /walios/bin/.
    async toolBlobs(base) {
      const b = {};
      // npm-lite: installs a package from the real npm registry into /node_modules.
      // It is a #!/bin/node script, so it needs nothing but node -- and it used to be
      // seeded ONLY by walios-node-poc/index.html, which meant npm packages worked on
      // the poc page and were simply absent in the tool and the terminal.
      await Promise.all(['cc', 'wfetch', 'wextract', 'build-pkg', 'ar', 'ranlib', 'ld',
                         'nm', 'strip', 'objdump', 'pkg-config', 'npm-lite', 'pip', 'rustc'].map(async (n) => {
        // ?v= is cached immutable for a year (sandpie-server app.js): bump it with ANY bin/
        // change. v=5: cc links with --export-table (signal handlers were unreachable).
        // v=6: cc calls the raw driver as clang-22, and is `clang` too. v=7: pip (ensurepip on first use). v=9: npm-lite reads bodies as streams (node's own https over real TLS). v=10: npm-lite uses zlib.gunzipSync (node zlib over zlib.wasm).
        try { const r = await fetch((base || '/walios/') + 'bin/' + n + '?v=10'); if (r.ok) b['/usr/bin/' + n] = await r.arrayBuffer(); } catch (_) {}
      }));
      if (b['/usr/bin/cc']) { b['/usr/bin/gcc'] = b['/usr/bin/cc'].slice(0); b['/usr/bin/clang'] = b['/usr/bin/cc'].slice(0); }
      if (b['/usr/bin/pip']) b['/usr/bin/pip3'] = b['/usr/bin/pip'].slice(0);
      // config.site -- so a PLAIN `./configure` works, on every autotools package.
      //
      // config.guess does not recognise us. `uname -m` is wasm32 and `uname -s` is Linux,
      // and the config.guess shipped in current tarballs (jq 1.7.1 carries 2022-01-09) has
      // no wasm case at all -- zero matches for "wasm" in the whole script. So:
      //     ./configure
      //     configure: error: cannot guess build type; you must specify one
      // Every build here passed --build=... by hand, which is why this went unnoticed: it
      // is the FIRST thing a plain `./configure` does, so it blocked every autotools
      // package before a single check ran.
      //
      // config.site is autoconf's own hook for this, so no package is patched. Only `build`
      // is set: leaving `host` unset means host=build, i.e. NOT a cross build, so configure
      // keeps RUNNING its test programs (which works here) rather than guessing answers --
      // passing --host would silently switch it to cross mode and change every result.
      // The build_alias guard keeps an explicit --build=... winning: AC_CACHE_CHECK skips
      // its body when ac_cv_build is already set, so an unguarded preset would silently
      // override the caller.
      // config.sub already accepts the triple (`config.sub wasm32-unknown-linux-musl` echoes
      // it back); autoconf simply cannot DETECT it.
      //
      // Verified A/B on jq 1.7.1: without it `./configure` exits 1 on "cannot guess build
      // type"; with it, 193 checks, a Makefile, and -- because the build type is finally
      // known -- it also auto-detects the oniguruma we ship, with no --with-oniguruma flag:
      //     checking for oniguruma.h... yes
      //     checking for onig_version in -lonig... yes
      //
      // THE GUARD MUST BE AN `if`, NOT A `&&` LIST. autoconf SOURCES this file and treats a
      // non-zero return as fatal: `. "$ac_site_file" || as_fn_error ... "failed to load site
      // script"`. A trailing `test -z "$build_alias" && ac_cv_build=...` returns 1 whenever
      // build_alias IS set -- which is exactly what build-pkg does, it passes
      // --build=wasm32-unknown-linux-musl -- so the file that exists to make ./configure work
      // aborted every configure that named its build type:
      //     configure: error: failed to load site script /etc/config.site
      // Measured in-guest: `build_alias=x; . /etc/config.site` -> rc 1, unset -> rc 0. An `if`
      // returns 0 when its condition is false, so the guard survives and the file loads.
      b['/etc/config.site'] = new TextEncoder().encode(
        '# walios. config.guess has no wasm32 case, so tell autoconf what we are.\n' +
        '# Guarded so an explicit --build=... still wins (AC_CACHE_CHECK skips a set var).\n' +
        '# Only build is set: host then defaults to build, so this is NOT a cross build and\n' +
        '# configure keeps running its test programs.\n' +
        '# The guard is an `if`: autoconf aborts if sourcing this file returns non-zero, and\n' +
        '# a `&&` list returns 1 once build_alias is set.\n' +
        'if test -z "$build_alias"; then ac_cv_build=${ac_cv_build=wasm32-unknown-linux-musl}; fi\n'
      ).buffer;
      // sys/cdefs.h -- the reason is inside the file. musl omits it, and a glibc-written
      // package then fails at its FIRST header and mis-blames everything after it.
      // It goes in /sysroot/include, NOT /usr/include: cc runs -nostdlibinc with
      // -isystem /sysroot/include, so /usr/include is not on the include path and a
      // header placed there is present and invisible (measured -- the file existed and
      // the build failed with the identical error). bin/cc force-includes it, because
      // on glibc nothing includes sys/cdefs.h directly either: features.h pulls it in
      // from essentially every libc header, which is why packages just use the macros.
      b['/sysroot/include/sys/cdefs.h'] = new TextEncoder().encode([
        '/* sys/cdefs.h -- the glibc-isms musl leaves out, supplied by the OS.',
        ' *',
        ' * WHY: musl defines no __BEGIN_DECLS/__END_DECLS and ships no sys/cdefs.h at all, so a',
        ' * package written against glibc dies at its first header with',
        ' *     utf8.h:30:1: error: unknown type name |__BEGIN_DECLS|',
        ' * which names neither glibc nor the missing file. Worse, the parser desyncs after it and',
        ' * the REST of the log fills with "expected function body after function declarator" on',
        ' * perfectly good K&R definitions -- so the TAIL of the errors blames the wrong thing.',
        ' * That is what figlet looked like, and it cost two wrong diagnoses before someone read',
        ' * the FIRST error instead of the last.',
        ' *',
        ' * Measured, before this file existed:',
        ' *     make CC="cc -D__BEGIN_DECLS= -D__END_DECLS="',
        ' *       -> rc 0, 0 errors, a 175,488-byte figlet that runs.',
        ' *',
        ' * These wrap declarations for C++ linkage, so the definitions are the standard ones.',
        ' * NOT a package patch: the OS is supplying a header a Linux userland is expected to have.',
        ' */',
        '#ifndef _SYS_CDEFS_H',
        '#define _SYS_CDEFS_H',
        '',
        '#ifndef __BEGIN_DECLS',
        '# ifdef __cplusplus',
        '#  define __BEGIN_DECLS extern "C" {',
        '#  define __END_DECLS   }',
        '# else',
        '#  define __BEGIN_DECLS',
        '#  define __END_DECLS',
        '# endif',
        '#endif',
        '',
        '/* The two that travel with them in glibc headers: __P brackets a pre-ANSI prototype and',
        '   __THROW is a no-op outside glibc. The same packages use both. */',
        '#ifndef __P',
        '# define __P(args) args',
        '#endif',
        '#ifndef __THROW',
        '# define __THROW',
        '#endif',
        '',
        '#endif /* _SYS_CDEFS_H */',
        ''
      ].join(String.fromCharCode(10))).buffer;
      // Applet links. Real busybox is installed with `busybox --install -s`, one symlink per
      // applet in /bin and /usr/bin. We never did that, so /bin/sed and friends did not EXIST
      // as files. Running them was fine (resolveExecKey falls back to busybox by name), but
      // `test -f` / `test -x` said no -- and that is precisely how autoconf hunts for tools,
      // so configure died with "no acceptable sed could be found in $PATH" on a system whose
      // sed works perfectly. The content is irrelevant (it is not wasm, so exec still falls
      // through to busybox); only EXISTENCE is. busybox.links comes from the busybox build.
      try {
        // Versioned WITH busybox.wasm (same ?v=): unversioned, a new applet set reached a
        // browser up to a day after the binary that runs it.
        const r = await fetch((base || '/walios/') + 'busybox.links?v=' + BB_VER);
        if (r.ok) { const marker = new TextEncoder().encode('#!busybox applet\n').buffer;
          for (const line of (await r.text()).split('\n')) { const q = line.trim();
            if (q.startsWith('/') && !b[q]) b[q] = marker.slice(0); } }
      } catch (_) { /* no links file: applets still RUN, they just cannot be stat'd */ }
      return b;
    },

    // Blobs to seed into the guest before it runs. `base` lets a caller on another
    // path reach /walios/ (the worker is not served from there).
    async tlsBlobs(base) {
      const b = {};
      const enc = (s2) => new TextEncoder().encode(s2).buffer;
      try {
        const r = await fetch((base || '/walios/') + 'cacert.pem');
        if (r.ok) b[this.CA_PATH] = await r.arrayBuffer();
      } catch (_) {}
      // safe.directory: the guest runs as root over an OPFS-backed tree, which git
      // otherwise refuses as "dubious ownership". Connection: close because the WISP
      // relay does not multiplex a kept-alive connection.
      // Read from the transcripts of an agent using git here: every `git log`/`diff` printed
      // "error: cannot run less" (there is no less), `git rebase`/`commit` without -c user.*
      // died with "unable to auto-detect email address (got 'root@wali.(none)')", and every
      // clone warned "templates not found in /home/aezequiel/share/git-core/templates" (the
      // build prefix). Each one cost the model a retry with a workaround flag. Defaults here;
      // a host may pass its own identity via runMessage({ gitUser: { name, email } }).
      const gu = (this._gitUser && this._gitUser.name) ? this._gitUser : { name: 'walios', email: 'walios@sandpie.invalid' };
      b['/etc/gitconfig'] = enc('[safe]\n\tdirectory = *\n[http]\n\tsslCAInfo = ' + this.CA_PATH
                                + '\n\textraHeader = Connection: close\n'
                                + '[core]\n\tpager = cat\n\teditor = true\n'
                                + '[user]\n\tname = ' + gu.name + '\n\temail = ' + gu.email + '\n'
                                + '[init]\n\tdefaultBranch = main\n\ttemplateDir = /usr/share/git-core/templates\n'
                                + '[advice]\n\tdetachedHead = false\n');
      b['/usr/share/git-core/templates/.keep'] = enc('');
      // git's file:// transport, and a fetch/push to a local path, run `sh -c "git-upload-pack
      // '<dir>'"`: the DASHED helpers must be in PATH. The build's libexec (git's exec-path)
      // is not shipped, so a local clone died with "git-upload-pack: not found". Stubs.
      b['/bin/git-upload-pack'] = enc('#!/bin/sh\nexec git upload-pack "$@"\n');
      b['/bin/git-receive-pack'] = enc('#!/bin/sh\nexec git receive-pack "$@"\n');
      b['/bin/git-upload-archive'] = enc('#!/bin/sh\nexec git upload-archive "$@"\n');
      return b;
    },

    // ---- Package index, for EVERY walios host --------------------------------
    // A runnable package can come from three places, all served under /walios/:
    //   pkgcache/index.json   binaries users compiled in-tab and uploaded (e.g. git)
    //   aports-catalog.json   the Alpine catalog; tier 'wasm' entries carry a wasm url,
    //                         the rest can only be BUILT (terminal.html's build button)
    // terminal.html folded all three into its boot manifest; the walios() tool folded
    // only pkgcache, so a package the UI could "add" did not exist for the model, and
    // neither host let the GUEST ask for one. One loader now, and `apk add` below asks
    // through the frame channel. Nothing is fetched until a binary is first exec'd.
    // `builtin` names (the host's own manifest) always win a name clash.
    async pkgIndex(base, builtin) {
      base = base || '/walios/';
      builtin = builtin || {};
      const get = async (u) => { try { const r = await fetch(base + u); return r.ok ? await r.json() : null; } catch (_) { return null; } };
      // Two sources: pkgcache/index.json (binaries users built) and aports-catalog.json (the
      // Alpine catalog). A third, a prebuilt repo `index.json`, was designed and never
      // deployed -- every boot 404'd on it -- so it is gone.
      const getAbs = async (u) => { try { const r = await fetch(u); return r.ok ? await r.json() : null; } catch (_) { return null; } };
      const [cache, cat, farm] = await Promise.all([get('pkgcache/index.json'), get('aports-catalog.json'), FARM_INDEX ? getAbs(FARM_INDEX) : null]);
      const pk = {};                                         // name -> { url, tars, ver, kind, size, desc, src }
      const add = (name, e) => { if (!name || builtin[name] || pk[name]) return; pk[name] = e; };
      // pkgcache first: an in-tab build of X is the newest X (the ?t= is what
      // terminal.html does too -- pkgcache is served no-store but a wasm compile cache
      // keys on the URL).
      if (cache && Array.isArray(cache.packages)) for (const n of cache.packages) add(n, { url: 'pkgcache/' + n + '.wasm', kind: 'bin', src: 'pkgcache' });
      // git: the walios build of git 2.45.3 (eze-paz/walios farm/ci/gittests): real fork() (Asyncify),
      // prefix /usr (exec-path /usr/libexec/git-core), the NUL-separated environment reader (imports
      // __get_init_envfile0, which only this kernel generation serves). Under its OWN file name: a tab
      // still running the previous kernel keeps loading pkgcache/git.wasm, the build it can run.
      if (pk.git && pk.git.src === 'pkgcache') { pk.git.url = GIT_WASM; pk.git.tars = [[art(GIT_EXTRAS), '/']]; }
      // Boot manifest = pkgcache, exactly what terminal.html puts on PATH at boot.
      // Catalog tier-'wasm' entries are NOT on PATH until asked for -- the UI's "add"
      // button and `apk add` both register them on demand -- so the two hosts agree on
      // what a fresh shell has, and `apk add` means the same thing in both.
      const manifest = {}, lazyTars = {};                    // lazyTars is keyed by module URL (see wali-worker ensureModule)
      for (const [n, e] of Object.entries(pk)) { manifest[n] = e.url; if (Array.isArray(e.tars) && e.tars.length) lazyTars[e.url] = e.tars; }
      const buildOnly = {};                                  // name -> desc; in the catalog, not built to wasm
      if (Array.isArray(cat)) for (const p of cat) {
        if (p.tier === 'wasm' && p.wasm) add(p.name, { url: p.wasm, desc: p.desc, kind: 'bin', src: 'catalog' });
        else if (p.name && !pk[p.name] && !builtin[p.name]) buildOnly[p.name] = p.desc || '';
      }
      // Farm builds after the catalog's hand-built wasm entries (those were tested in the
      // real kernel; a farm build only passed a `--version` smoke on the node host).
      // kind 'mod' = a pure-Perl/Lua module: a tarball `apk add` mounts at / (with its module
      // deps), no binary.
      // The perl/lua/python runtimes are ILP32 (32-bit long) like the farm, so a module's
      // native code (XS, a Lua .so, a C extension) loads in them. kind 'lib' = a library's
      // archives + headers, mounted at / like a mod, for cc.
      // kind 'pkg' = a tarball of PROGRAMS (+ their data), mounted at / like a mod: poppler-utils
      // is ten wasm programs and the base-14 fonts, mupdf-tools mutool+muraster. The kernel execs
      // a wasm file found on PATH in the filesystem, and picks each program's ABI itself, so
      // these are as safe as an 'exe' (no native module meets a runtime of the other ABI).
      const FARM_KINDS = ['exe', 'pkg', 'mod', 'lib'];
      if (farm && farm.packages) for (const [n, e] of Object.entries(farm.packages)) {
        if (!e.file || !FARM_KINDS.includes(e.kind)) continue;
        const u = new URL(e.file, FARM_INDEX).href;
        if (e.kind === 'pkg') {
          add(n, { tar: u, deps: Array.isArray(e.deps) ? e.deps : [], ver: e.ver, size: e.size, kind: 'mod', src: 'farm',
                   desc: Array.isArray(e.bins) ? 'programs: ' + e.bins.join(' ') : undefined });
          if (pk[n] && pk[n].src === 'farm') delete buildOnly[n];
          continue;
        }
        // A farm 'exe' is ONE program of the package, and in 122 of 271 it is not named like
        // the package (7zip -> 7zz, findutils -> find, ncurses -> clear). The index has no
        // program field; its smoke line starts "<program>: ". `apk add 7zip` installs 7zz.
        const prog = (/^([A-Za-z0-9][A-Za-z0-9._+-]*):\s/.exec(String(e.smoke || '')) || [])[1];
        add(n, e.kind === 'mod' || e.kind === 'lib' ? { tar: u, deps: Array.isArray(e.deps) ? e.deps : [], ver: e.ver, size: e.size, kind: 'mod', src: 'farm' }
                                : { url: u, ver: e.ver, size: e.size, kind: 'bin', src: 'farm', cmd: prog && prog !== n ? prog : undefined, deps: Array.isArray(e.deps) && e.deps.length ? e.deps : undefined });
        if (pk[n] && pk[n].src === 'farm') delete buildOnly[n];
      }
      // /etc/apk/packages.tsv -- name, version, kind, size, description, status. What
      // `apk search/list/info` read in the guest; only `apk add` needs the host.
      const clean = (s) => String(s == null ? '' : s).replace(/[\t\r\n]+/g, ' ').trim();
      const rows = [];
      for (const n of Object.keys(builtin).sort()) rows.push([n, '', 'builtin', '', '', 'installed'].join('\t'));
      // 'installed' = on PATH at boot (builtin, pkgcache); 'available' = catalog,
      // one `apk add` away.
      for (const n of Object.keys(pk).sort()) { const e = pk[n]; rows.push([n, clean(e.ver), clean(e.kind), clean(e.size), clean(e.desc), manifest[n] ? 'installed' : 'available'].join('\t')); }
      for (const n of Object.keys(buildOnly).sort()) rows.push([n, '', '', '', clean(buildOnly[n]), 'build-only'].join('\t'));
      return {
        pk, buildOnly, manifest, lazyTars,
        tsv: rows.join('\n') + '\n',
        resolve(name) { return pk[name] || null; },
      };
    },

    // Blobs every host seeds so the guest has a package client: the index above as a
    // TSV, and `apk` itself. Kept here so the tool and the terminal ship the same file.
    pkgBlobs(idx) {
      const enc = (s2) => new TextEncoder().encode(s2).buffer;
      const b = { '/usr/bin/apk': enc(this.apkScript()) };
      if (idx && idx.tsv) b['/etc/apk/packages.tsv'] = enc(idx.tsv);
      return b;
    },

    // The in-guest package client. Plain busybox sh: this busybox has no base64, so the
    // frame it sends is plain JSON and it asks (plain:1) for a plain-JSON reply -- see
    // hostChannel, which accepts both encodings. The reply is read from stdin: under the
    // headless tool stdin already hit EOF at boot and the host's line lands LATER, so an
    // empty read is retried (same rule sitecustomize.py follows), not treated as the end.
    apkScript() {
      return [
        '#!/bin/sh',
        '# apk -- walios package client. Packages are wasm binaries served by the host page.',
        '#   apk add <pkg>...    register with the running kernel (fetched on first exec)',
        '#   apk search [pat]    search name/description   apk list    apk info <pkg>',
        'TSV=/etc/apk/packages.tsv',
        'usage() { echo "usage: apk add <pkg>... | search [pattern] | list [installed|available|build-only] | info <pkg>" >&2; exit 2; }',
        '[ $# -ge 1 ] || usage',
        'cmd=$1; shift',
        'need_tsv() { [ -f "$TSV" ] || { echo "apk: no package index ($TSV missing)" >&2; exit 1; }; }',
        'show() { awk -F"\\t" \'{ st=$6; if (st=="installed") st="on PATH"; if (st=="available") st="apk add first"; if (st=="build-only") st="not built to wasm - try: build-pkg NAME";',
        '  printf "%-26s %-9s %s%s\\n", $1, $2, $5, "  [" st "]" }\' ; }',
        'case "$cmd" in',
        '  search) need_tsv; q=$(printf %s "$1" | tr A-Z a-z)',
        '    awk -F"\\t" -v q="$q" \'index(tolower($1), q) || index(tolower($5), q)\' "$TSV" | show ;;',
        '  list) need_tsv; f=${1:-}',
        '    awk -F"\\t" -v f="$f" \'f=="" || $6==f\' "$TSV" | show ;;',
        '  info) need_tsv; [ $# -ge 1 ] || usage',
        '    awk -F"\\t" -v n="$1" \'$1==n\' "$TSV" | show',
        '    awk -F"\\t" -v n="$1" \'$1==n{f=1} END{exit !f}\' "$TSV" || { echo "apk: unknown package $1" >&2; exit 1; } ;;',
        '  add) [ $# -ge 1 ] || usage',
        '    rc=0; k=0',
        '    for p in "$@"; do',
        '      case "$p" in *[!A-Za-z0-9._+-]*|"") echo "apk: bad package name: $p" >&2; rc=1; continue;; esac',
        '      # Always ask the host, even if /bin/<name> exists: the stub can outlive the',
        '      # manifest entry when a host reuses its worker for a new run. Registering',
        '      # twice is harmless.',
        '      if [ -f "$TSV" ] && awk -F"\\t" -v n="$p" \'$1==n && $3=="builtin"{f=1} END{exit !f}\' "$TSV"; then echo "$p: built-in"; continue; fi',
        '      k=$((k+1)); id="$$$k"',
        '      # /dev/hostcall (kernel RPC device) when present: the request then survives',
        '      # `apk add x | ...` or $(apk add x). Else the frame goes out on stdout as before.',
        '      if [ -e /dev/hostcall ] && exec 3<>/dev/hostcall; then via=dev; else via=stdio; fi',
        '      if [ $via = dev ]; then printf \'{"t":"call","id":%s,"op":"pkg","plain":1,"args":{"name":"%s"}}\\n\' "$id" "$p" >&3;',
        '      else printf \'\\002{"t":"call","id":%s,"op":"pkg","plain":1,"args":{"name":"%s"}}\\003\\n\' "$id" "$p"; fi',
        '      reply=""; n=0',
        '      while [ $n -lt 600 ]; do',
        '        if [ $via = dev ]; then IFS= read -r line <&3; ok=$?; else IFS= read -r line; ok=$?; fi',
        '        if [ $ok -eq 0 ]; then',
        '          case "$line" in *\'"t":"reply"\'*\'"id":\'"$id"[,\\}]*) reply=$line; break;; esac',
        '        else usleep 100000 2>/dev/null || sleep 1; fi',
        '        n=$((n+1))',
        '      done',
        '      [ $via = dev ] && exec 3>&-',
        '      case "$reply" in',
        '        "") echo "apk: no reply from the host for $p (is this shell running under a walios host?)" >&2; rc=1;;',
        '        *\'"ok_call":true\'*\'"mounted"\'*) echo "$p: installed";;',
        '        *\'"ok_call":true\'*) c=$(printf %s "$reply" | sed -n \'s/.*"cmd":"\\([^"]*\\)".*/\\1/p\'); c=${c:-$p}',
        '          case "$reply" in *\'"inproc":true\'*) echo "$p: added (fetched on first run) -- the bare name $c still runs the busybox $c; run this package as /bin/$c";;',
        '            *) if [ "$c" != "$p" ]; then echo "$p: added -- the command is $c (fetched on first run)"; else echo "$p: added (fetched on first run)"; fi;; esac;;',
        '        *) err=$(printf %s "$reply" | sed -n \'s/.*"error":"\\([^"]*\\)".*/\\1/p\'); echo "apk: $p: ${err:-failed}" >&2; rc=1;;',
        '      esac',
        '    done',
        '    exit $rc ;;',
        '  *) usage ;;',
        'esac',
        '',
      ].join('\n');
    },

    // A page connection into a guest loopback server (wali-worker.js 'tcp-open'), relayed
    // through the host instead of handing the client's port straight to the kernel: when the
    // host drops that kernel (idle reap, a sick bridge, a crash) the client used to hear
    // nothing -- its port's other end just vanished -- and waited out its own timeout (an
    // rclone rc call: 60 s). conns: the kernel's Set of open relays; endTcp(conns, why) tells
    // each client {t:'eof', why} (or {t:'refused', why} before it opened) at once.
    // Messages: {t:'data', b:ArrayBuffer} both ways (transferred), {t:'close'} client -> kernel,
    // {t:'open'|'eof'|'refused'|'starting'} kernel -> client.
    tcpRelay(worker, mp, dport, conns) {
      const ch = new MessageChannel(), kp = ch.port1;
      const c = { opened: false, done: false };
      c.end = (msg) => {
        if (c.done) return; c.done = true; if (conns) conns.delete(c);
        if (msg) { try { mp.postMessage(msg); } catch (_) {} }
        try { mp.close(); } catch (_) {} try { kp.close(); } catch (_) {}
      };
      const fwd = (to, d) => { try { to.postMessage(d, d && d.b instanceof ArrayBuffer ? [d.b] : []); } catch (_) {} };
      kp.onmessage = (ev) => { const d = ev.data || {}; if (d.t === 'open') c.opened = true; fwd(mp, d); if (d.t === 'eof' || d.t === 'refused') c.end(null); };
      mp.onmessage = (ev) => { const d = ev.data || {}; fwd(kp, d); if (d.t === 'close') c.end(null); };
      if (conns) conns.add(c);
      worker.postMessage({ t: 'tcp-open', dport, mp: ch.port2 }, [ch.port2]);
      return c;
    },
    endTcp(conns, why) {
      for (const c of [...(conns || [])]) c.end(c.opened ? { t: 'eof', why } : { t: 'refused', why });
    },

    // The guest->host frame channel, shared by the walios() tool and terminal.html so
    // there is one implementation to debug rather than two that drift.
    //
    // Frames ride fd 1 as \x02<base64 json>\x03. Under a pty that is also the user's
    // screen, which is workable in both directions but for one wrinkle measured here:
    // the pty ECHOES the reply we write to stdin straight back into the output, so the
    // base64 line lands on screen. We know the exact bytes we sent, so we drop the first
    // occurrence of each. Without that a terminal user sees a line of base64 every time
    // a package is mounted.
    //
    //   worker    the Worker running wali-worker.js
    //   onScreen  called with everything that is NOT a frame (write it to the terminal)
    //   onCall    optional, for ops other than 'mount'; returns a promise of the reply
    //   onMountMs optional, told how long a mount took so a caller can extend a deadline
    //   pkgs      optional pkgIndex() (or a promise of one); enables the 'pkg' op that
    //             `apk add` sends -- resolved here and registered with the kernel
    //
    // A frame is normally base64; a call carrying plain:1 is plain JSON and gets a plain
    // JSON reply (the shell client has no base64). Both are one line, so the echo strip
    // works the same way. Mounts are done by the kernel itself ('mount-tar'): it is never
    // blocked, so there is no host-side bridge any more.
    hostChannel({ worker, onScreen, onCall, onMountMs, pkgs }) {
      const STX = String.fromCharCode(2), ETX = String.fromCharCode(3);
      const enc = (str) => {
        const b = new TextEncoder().encode(str);
        let out = '';
        for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
        return btoa(out);
      };
      const dec = (x) => new TextDecoder().decode(Uint8Array.from(atob(x), (c) => c.charCodeAt(0)));
      let pend = '';
      const echoes = [];                 // reply payloads we expect the pty to echo back
      const mounts = [];                 // in-flight mounts, awaiting 'tar-mounted'
      const modsMounted = new Set();     // module tarballs already mounted in this kernel
      const reply = (f, o) => {
        // A request that came through /dev/hostcall (the kernel forwarded it as a
        // {t:'hostcall'} message) is answered the same way; the kernel puts the reply on
        // that fd. Nothing touches stdin and nothing is echoed to a pty.
        if (f.__kid !== undefined) { try { worker.postMessage({ t: 'hostcall-reply', id: f.__kid, reply: o }); } catch (_) {} return; }
        const body = JSON.stringify(Object.assign({ t: 'reply', id: f.id }, o));
        const payload = f.plain ? body : enc(body);
        echoes.push(payload);
        try { worker.postMessage({ t: 'stdin', data: payload + '\n' }); } catch (_) {}
      };
      // Strip our own echoed replies before anything reaches the screen.
      const emit = (text) => {
        if (!text) return;
        for (let i = 0; i < echoes.length; i++) {
          const at = text.indexOf(echoes[i]);
          if (at < 0) continue;
          let end = at + echoes[i].length;
          if (text[end] === '\r') end++;
          if (text[end] === '\n') end++;
          text = text.slice(0, at) + text.slice(end);
          echoes.splice(i, 1);
          i--;
        }
        if (text) onScreen(text);
      };
      const serve = (f) => {
        if (f.op === 'mount') {
          const a = f.args || {};
          if (!a.url) return reply(f, { ok_call: false, error: 'mount without url' });
          mounts.push({ url: a.url, f, t0: Date.now() });
          try { worker.postMessage({ t: 'mount-tar', url: a.url, prefix: a.prefix }); }
          catch (e) { reply(f, { ok_call: false, error: String((e && e.message) || e) }); }
          return;
        }
        if (f.op === 'pkg') {
          // `apk add <name>`: look the name up in the package index and register it with
          // the running kernel. The wasm is fetched on first exec, so this is instant.
          // Error strings deliberately carry no double quotes: the shell client pulls
          // them out of the JSON with a sed that stops at the first one.
          const a = f.args || {}, name = String(a.name || '').trim();
          if (!pkgs) return reply(f, { ok_call: false, error: 'this walios host has no package index' });
          if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(name)) return reply(f, { ok_call: false, error: 'bad package name' });
          Promise.resolve(pkgs).then((idx) => {
            const e = idx && idx.resolve(name);
            if (!e) {
              const bo = idx && idx.buildOnly && idx.buildOnly[name];
              return reply(f, { ok_call: false, error: bo !== undefined
                ? name + ' is in the Alpine catalog but not built to wasm yet. Try: build-pkg ' + name + ' (compiles it from Alpine source with the in-browser clang; slow, best effort)'
                : 'unknown package ' + name + ' (try: apk search ' + name + ')' });
            }
            // Everything `apk add <name>` brings, in one walk: the package, then its deps.
            //  - a program's deps all the way (xeyes -> xorg-server -> xkbcomp, keymaps, fonts):
            //    farm programs are static, so only ones that run other programs or read data
            //    have any;
            //  - a data/module package's deps into data only (its index deps are build deps,
            //    mostly libraries), except the programs it names itself (py3-tkinter ->
            //    xorg-server), followed like a program's.
            // Programs are registered (fetched on first run), data mounted; the reply waits for
            // the last mount, so `perl -MFoo` or `python3 -c 'import tkinter'` works next line.
            const urls = [], seen = new Set([name]);
            const reg = (n, de) => worker.postMessage({ t: 'add-pkg', name: n, url: de.url, tars: Array.isArray(de.tars) && de.tars.length ? de.tars : undefined });
            let done;
            if (e.kind === 'mod') { if (!modsMounted.has(e.tar)) urls.push(e.tar); done = null; }
            else {
              const cmd = e.cmd || name;   // the program's own name (farm packages: see pkgIndex)
              try { reg(cmd, e); } catch (err) { return reply(f, { ok_call: false, error: String((err && err.message) || err) }); }
              done = { ok_call: true, url: e.url, src: e.src || '', cmd, inproc: BB_INPROC.has(cmd) || undefined };
            }
            const todo = (e.deps || []).map((d) => [d, true]);   // [name, programs too]
            while (todo.length) {
              const [d, prog] = todo.shift(); if (seen.has(d)) continue;
              const de = idx.resolve(d); if (!de) continue;
              if (de.kind === 'mod') { seen.add(d); if (!modsMounted.has(de.tar)) urls.push(de.tar); for (const dd of de.deps || []) todo.push([dd, false]); }
              else if (prog && de.url) { seen.add(d); try { reg(de.cmd || d, de); } catch (_) {} for (const dd of de.deps || []) todo.push([dd, true]); }
            }
            if (!urls.length) return reply(f, done || { ok_call: true, src: 'farm', mounted: 0 });
            const g = { left: urls.length, f, err: null, n: urls.length, done: done || undefined };
            for (const u of urls) {
              modsMounted.add(u);
              mounts.push({ url: u, g, t0: Date.now() });
              try { worker.postMessage({ t: 'mount-tar', url: u, prefix: '/' }); }
              catch (err) { g.err = String((err && err.message) || err); }
            }
          }, (err) => reply(f, { ok_call: false, error: 'package index unavailable: ' + String((err && err.message) || err) }));
          return;
        }
        if (onCall) { Promise.resolve(onCall(f)).then((o) => reply(f, o)); return; }
        reply(f, { ok_call: false, error: 'unknown host op ' + f.op });
      };
      return {
        // Feed it fd-1 output. Returns nothing; screen text goes to onScreen.
        feed(strIn) {
          pend += strIn;
          for (;;) {
            const a = pend.indexOf(STX);
            if (a < 0) { emit(pend); pend = ''; return; }
            if (a > 0) emit(pend.slice(0, a));
            const b = pend.indexOf(ETX, a + 1);
            if (b < 0) { pend = pend.slice(a); return; }
            const raw = pend.slice(a + 1, b);
            pend = pend.slice(b + 1);
            if (pend.startsWith('\r')) pend = pend.slice(1);
            if (pend.startsWith('\n')) pend = pend.slice(1);
            let f = null;
            // base64 first (Python clients); a plain-JSON frame from the shell client
            // fails atob on its first '{' and is parsed as-is.
            try { f = JSON.parse(dec(raw)); }
            catch (_) { try { f = JSON.parse(raw); } catch (_2) { emit(STX + raw + ETX); continue; } }
            if (f && f.t === 'call') serve(f);
          }
        },
        // Call from the worker's onmessage for {t:'hostcall'}: a request the guest wrote to
        // /dev/hostcall. Served exactly like a stdout frame; the reply routes back by id.
        hostcall(m) {
          const f = (m && m.frame) || {};
          if (f.t !== 'call') return;
          f.__kid = m.id;
          serve(f);
        },
        // Call from the worker's onmessage for {t:'tar-mounted'}. True if it was ours.
        mounted(m) {
          const i = mounts.findIndex((x) => x.url === m.url);
          if (i < 0) return false;
          const wt = mounts.splice(i, 1)[0];
          if (onMountMs) onMountMs(Date.now() - wt.t0);
          if (wt.g) {                                  // one of an `apk add` module group
            if (!m.ok) { wt.g.err = m.err || 'mount failed'; modsMounted.delete(wt.url); }
            if (--wt.g.left === 0) reply(wt.g.f, wt.g.err ? { ok_call: false, error: wt.g.err } : (wt.g.done || { ok_call: true, src: 'farm', mounted: wt.g.n }));
            return true;
          }
          reply(wt.f, m.ok ? { ok_call: true } : { ok_call: false, error: m.err || 'mount failed' });
          return true;
        },
        flush() { if (pend) { emit(pend); pend = ''; } },
      };
    },
  };
})(typeof self !== 'undefined' ? self : globalThis);
