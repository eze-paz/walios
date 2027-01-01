// The walios boot library: builds a kernel run message (programs, OS image, CPython and its
// bundles, env) and drives the guest->host channel. Source of truth: eze-paz/walios
// kernel/walios-backend.js. demos/terminal.html loads it with a <script> tag; a host that
// embeds walios ships a byte-identical copy, so every host runs the same CPython.
//
// Settings: settings.json at the walios root, every setting with its default and what it does.
// A host changes any of them with ONE object, set before this file loads:
//   self.WALIOS_CONFIG = { pythonPath: '/app/py', strace: true }
// Packages and binaries are named 'pkg:<name>' here and fetched by the kernel through
// package-index.json (the walios root), from the mirrors settings.json lists, in order.
// Settings that belong to the kernel, not to this file, go to the workers themselves:
//   wali-worker.js, opfs-worker.js  {t:'host-cfg', appDir, storeDirs, sharedDir, cacheDir, privateDirs} once spawned
//   wisp-worker.js                  {t:'svc', hosts} the names the host answers itself
//   a cloud provider's worker module sets self.WaliosCloud (opfs-worker.js)
//
// Plain classic script on purpose â€” a host's classic Worker (importScripts) cannot
// `import`, so this assigns onto the global instead of exporting.

(function (g) {
  // Cache-buster for the walios workers (wali-worker.js and the rest of /walios/). Browsers
  // cache a versioned worker for a year, so every worker deploy needs a NEW value here or
  // tabs keep running the old kernel: a security fix is not deployed until this moves.
  // Deploy the workers to the server first, then bump. Never reuse a value.
  // What each version changed: this file's git log.
  const WORKER_V = 'sab59';   // sab59: Blink 144 (translated x86-64 code loads and stores fewer registers, uses the CPU's fused multiply-add and does more AVX itself; a block copy that faults midway leaves the right registers) and in the kernel files from an archive keep their times (x86-64 Python compiled its modules again at every start). sab58: a node program no longer reaches the browser it runs in (cookies, databases, page files, workers). sab57: host setting storeDirs: more of the app's own folders, seen from every chat and protected as appDir is. sab56: many kernels in one tab (a host gives each chat its own) share the room for programs: they all see how much is taken, idle ones give back what they hold, and a program that finds no room waits for it instead of failing (five chats on a phone refused each other every fork, and shells ended with 2 at once); 'waiting' and 'bridge-wait' tell the host why a run stands still; blobModes. sab55: a boot unpacks its bundles one after the other (the desktop hung at "Unpacking" in Firefox). sab54: Blink 135: translated x86-64 code runs faster (it copies single bytes itself, finds memory pages with fewer instructions, computes flags in loops only where they are read, and tells the browser which branches are rare). sab53: a program that exits inside a signal handler always ends (a ping without answers hung about 1 time in 5). sab52: a call that waits may answer 32343 (a read of 32,343 bytes said "end of file"; a shell waiting for pid 32343 slept for good). sab51: SysV shared memory is current after calls that wait (a parent that only slept never saw what its forked child wrote); JSPI is gone (the unused stackhop import). sab50: /root in the disk image is saved as soon as a command is done, not only every 2 s. sab49: htop runs: capget and capset, threads and CPU times in /proc, /sys/devices/system/cpu, openat on a /proc directory; terminfo is part of the image. sab48: Blink 130 (cheaper writes beside code, signal masks and pause signals) and in the kernel: a call that waits is answered at once instead of up to 1 ms later (Wine), Chromium's start leaves 500 MB less garbage, an empty netlink or local UDP socket is not readable, a pipe's reader is woken when its writer waits. sab47: Blink 123: memory that x86-64 programs share is the same memory (it was copied at some calls), so Wine opens windows; needs the kernel's shm_* calls. sab46: Blink 119 (x86-64 programs may read and load segment registers and use iretq, their signal handlers get the trap number, error code and address of a fault, and a store into read-only memory faults) and in the kernel recvmsg at the end of a socketpair says that no control data came. sab45: an x86-64 program started with posix_spawn finds its root (in a sandpie script it was "command not found"). sab44: Safari: programs wait in slices, so one that is ended (a reload, a kill) gives its memory back and one that waits never holds up the page's garbage collection (the desktop stayed black after a reload, or froze). sab43: Blink 117 (an x86-64 program's memory past what fits in wasm32 goes to a file in the browser's storage) and in the kernel posix_fadvise(DONTNEED) on a whole scratch file moves it from memory to the disk. sab42: a start in a tab still full of the page before it asks the page to collect its garbage and waits, instead of failing (the desktop stayed black after quick reloads). sab41: Blink 108 (x86-64 programs may use SSE4, AVX, AVX2, FMA and BMI; flags survive a call; mremap, splice and System V shared memory) and in the kernel a signal ends the blocked call of the thread it is for, /tmp and /dev/shm are 1777, a forked child keeps its shared file maps. sab40: Blink 76 (a fast interpreter: Chromium opens a page in half the time) and a program reads the clock in its own worker, not through the kernel. sab39: Safari: a program's memory no longer takes 2 GB of the engine's 32 GB (the desktop starts), and timers run while programs are busy (sleeps and timeouts waited 15-35 s). sab38: making a name that is already there outside a run's writable folders is EEXIST, not EROFS (mkdir -p of the chat's folder by its full path stopped at its parent). sab37: NetSurf's JavaScript bridge (duk-v8.js) is gone with NetSurf. sab36: sab33b (a program's file may be gzipped, .wasm.gz; 'program-load' tells the host one is being fetched) with sab34 and sab35. sab35: a start image is taken without reading the program's empty stack. sab34: a read of part of a big package file reads that part, not the file. sab33: bundles are unpacked straight to disk; ended threaded programs and idle start images are let go. sab32: a MAP_SHARED file map is the file (writes show in it, its stores reach the file); recv's MSG_PEEK takes nothing, MSG_DONTWAIT never waits. sab31: under the tab's memory budget big scratch files (/tmp) go to disk. sab30: a finished node worker is never handed to the next node process (in WebKit every second `node` hung). sab29: one memory budget for the whole tab on iOS (all kernels, files, workers, code), caches dropped before anything is refused. sab28: NMAP_UNPRIVILEGED=1 in every process's environment (no raw sockets here; nmap took uid 0 for privileged and scanned nothing). sab27: connect() returns once the relay says the connection is up, or fails as Linux does (ECONNREFUSED/ETIMEDOUT/EHOSTUNREACH; EINPROGRESS + SO_ERROR when non-blocking): nmap -sT showed every port open. sab26: opfsAlso (bridge folders outside its scope), shared folders list what was just written and answer a delete with the host's answer. sab25: starting a program stored in the disk image reads its header, not the whole file 4 times. sab24: pselect/ppoll/epoll_pwait apply their signal mask (make -jN hung). sab23: the kernel revalidates package-index.json on every read (a browser copy cached a day kept git 'not in the package index' in every new kernel).   // sab22: a pkg: name missing from the kernel's copy of package-index.json re-reads the index uncached (a pooled kernel kept the old one: "failed to load pkg:farm-.../git.wasm: expected magic word ... found 66 61 72 6d"); a failed fetch says its HTTP status instead of being compiled as wasm.   // sab21: fcntl(F_SETFL, O_NONBLOCK) makes a socket non-blocking (c-ares' last DNS read waited 5 s: farm git clone 15 s); a program file with the bytes of a compiled program runs under that program's key (one compile, one set of pools).   // sab20: the node runtime's folder is kernel/node/ (was walios-node-poc/; wali-worker.js starts node/node-proc-worker.js). sab19: host-cfg privateDirs -- files there default to 0600 like ~/.ssh (a host keeps ssh keys in its own folder). sab18: futex wait/wake run in the process's own worker (Atomics.wait/notify on its memory; the kernel only kicks a waiter for a signal): a 3-thread git index-pack 23.7 -> 14.4 s, clone 24.3 -> 16.3 s (GitHub runner, 2026-12-14).   // sab17: packages and binaries are named pkg:<name> and the kernel fetches them through package-index.json, from the mirrors settings.json lists (Dropbox, then Cloudflare); settings.json + self.WALIOS_CONFIG replace the WALIOS_* globals.   // sab16: a signal waiter leaves the process's list when its wait ends (every futex wait of a threaded program stayed in it until a signal came: 264,086 entries after one 3-thread git index-pack).   // sab15: a child closing its inherited fd no longer drops the parent's flock (vfork window), so CPython's fcntl.flock excludes again (walios flock fix).   // sab14: every package comes from Dropbox, the one package server: OS images through OS_FILES/art(), no CDN fallback map in the run message, fetchArt has no fallback host.   // sab12: poll/select/epoll_wait evaluate the CALLER's fd table after a wait (a sibling thread's vfork window made a parked poll see the child's table: POLLNVAL on a closed CLOEXEC fd; the XFCE panel's GLib inotify aborted when it launched an app).   // sab11: sab11: host settings replace one host's names (host-cfg appDir/sharedDir/cacheDir, self.WaliosCloud, host-listed services, WALIOS_* env); sab10: memory grows take their base from grow()'s return value -- thread workers and the kernel grew the shared memory at once and took the same pages (scipy milp/linprog, signal czt heap corruption) (walios bec5e8e).   // sab9: mmap grows ahead + known-zero free blocks, cheaper pooled restore, node: lib/ shared per kernel, two warm spare node workers, faster fs calls, 64-bit offsets (walios a7858a1).   // sab8: spawn-fast -- syscalls answered by a shared kernel poller, path/stat caches, warm python start (mutable globals only), process workers reset ahead of use (walios spawn-fast).   // sab7: process workers reuse anonymous mmaps, socket receive buffer, kstats reqs (walios 238cd5e).   // sab6: SAB-only tidy -- no message-port guard, no redundant SAB check in the disk image (walios 17d6dd2).   // sab5: iOS footprint budget -- 1.5 GB (the WebContent jetsam limit), checked before every fork, spawn, thread and mmap (walios afcf393).   // sab4: real CPU count (nproc = cores), mmap zeroing via memory.fill (walios ae134bf).   // sab3: phone out-of-memory is address space -- grow failures are OOM (EAGAIN/ENOMEM, not fatal), memory-count ceiling (walios a25cb72).   // sab2: fork bomb recovery -- learned memory ceiling, EAGAIN near it, killall ends in-flight forks (walios 8d1f5e4).   // sab1: SAB is the kernel's only engine (no hybrid, no in-process JSPI engine), node is back, SAB bridges only (walios sab-only).   // img52-pool: workers and in-process instances pooled at exit, stored bundles reused across kernels, one compiled copy per program (walios e839147)

  // Where walios's own files are served from, when a host does not say (runMessage/pkgIndex `base`):
  // the kernel/ folder of the walios repo. settings.json and package-index.json sit one level up.
  const DEFAULT_BASE = '/walios/kernel/';
  const CONFIG = (g.WALIOS_CONFIG && typeof g.WALIOS_CONFIG === 'object') ? g.WALIOS_CONFIG : {};
  // The settings in effect: settings.json's values, then the host's WALIOS_CONFIG over them.
  // Loaded by settings() on the first kernel boot; null until then.
  let S = null;
  // One table per tab, in every run message: what each kernel of the tab holds, so they share one
  // memory budget and the places for program memories (wali-worker.js tabMem, TM_WORDS).
  let tabMem = null;
  try { if (typeof SharedArrayBuffer === 'function') tabMem = { id: Math.random().toString(36).slice(2), sab: new SharedArrayBuffer(4 * (2 + 256 * 2 + 16 + 256 * 3)) }; } catch (_) {}
  // The package index is fetched with this timeout, so an unreachable host costs seconds, not a boot.
  const INDEX_TIMEOUT_MS = 8000;
  // Farm wasm builds that fail the farm e2e (A/B e2e-x86-93) while Alpine's x86-64 build passes
  // the x86 pilot (x86pilot-8): `apk add` installs the x86-64 one (apk-x86). Kept on wasm:
  // openssh (sshd's walios wrapper) and poppler (the PDF tools). Drop a name once its wasm
  // build passes.
  const X86_FIRST = new Set(["abuild", "acf-core", "acf-weblog", "alpine-git-mirror-syncd", "alsa-utils", "apparmor", "arpon", "base64", "bats-core", "bmd-tools", "crconf", "cutter", "czmq", "darkhttpd", "datefudge", "dmvpn", "f2fs-tools", "gcompat", "gptfdisk", "help2man", "in-sync", "iproute2", "iproute2-qos", "joe", "libdrm", "libeatmydata", "libepoxy", "libwebsockets", "lua-luassert", "lua-yaml", "mrtg", "muon", "nload", "perl-class-mix", "pjproject", "py3-cairo", "py3-dbus", "py3-html5lib", "py3-py-cpuinfo", "rarian", "ruby-racc", "socat", "subunit", "tk", "xmltoman", "zip", "zmap"]);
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
  const BB_VER = 'net17';   // net17: same 326 applets as net16; FEATURE_SH_NOFORK, ash starts plain commands and pipeline elements with posix_spawn, simple $(...) runs in the shell (walios spawn-fast, bb-spawn 8ec1596; libc env reader __get_init_env0 = needs kernel sab8).   // net16: Alpine's 310 applets + time, base32, crc32, ed, hexedit, ts, w, users, taskset, chrt, setarch, netcat, tftp, ftpget/put, uncompress, ascii (walios runtimes-ilp32-2026-12-06-25)
  // busybox.wasm AND busybox.links (the applet set): bump together
  // Applets of BB_VER that ash runs without an execve (busybox 1.36.1 APPLET_NOEXEC /
  // APPLET_NOFORK, intersected with busybox.links). The kernel swaps an `apk add`ed package
  // in for any other applet of the same name, but these never reach it: by bare name they
  // stay busybox's, so apk tells the caller to run the package by path. Regenerate on a bump.
  const BB_INPROC = new Set((
    'add-shell addgroup adduser adjtimex arch awk basename blkdiscard blkid blockdev brctl cal chattr ' +
    'chgrp chmod chown chroot chrt chvt cksum clear cp crc32 cryptpw cttyhack cut date dd deallocvt ' +
    'delgroup deluser df dirname dnsdomainname dos2unix dumpkmap echo env expr false fatattr find fold ' +
    'free fstrim fsync getopt groups hd head hexdump hostid hostname id ifenslave insmod ionice ip ' +
    'ipaddr ipcalc ipcrm ipcs iplink ipneigh iproute iprule iptunnel kbd_mode kill killall killall5 ' +
    'link linux32 linux64 ln loadfont loadkmap logname losetup ls lsattr lsmod lsusb md5sum mesg mkdir ' +
    'mkfifo mknod mkpasswd mktemp modinfo modprobe mountpoint mv nameif nbd-client nice nohup nproc ' +
    'partprobe paste pivot_root printenv printf ps pstree pwd pwdx raidautorun rdev readlink realpath ' +
    'remove-shell renice reset resize rm rmdir rmmod seq setarch setconsole setfont setkeycodes ' +
    'setlogcons setserial sha1sum sha256sum sha3sum sha512sum shuf sort stat stty sync sysctl tac ' +
    'taskset test touch true truncate tty ttysize tunctl umount uname unix2dos unlink uptime users ' +
    'usleep vconfig w which who whoami xargs xxd yes').split(' '));
  // git: the build farm's git 2.56.1 (Alpine's recipe; farm-2026-12-14-233), the whole package --
  // git-remote-https, the scripted commands in /usr/libexec/git-core, scalar, git-shell, daemon --
  // mounted the first time git runs. A/B against the hand build it replaces (git-2.45.3-w4.wasm +
  // git-extras.tar.gz, still in the index for tabs on an older kernel): 8/8 git tests, clone median
  // warm 2,109-2,248 ms vs 2,494-3,262 ms, browser after two clones 506-513 MB vs 489-518 MB.
  const GIT_WASM = 'farm-2026-12-14-233/git.wasm', GIT_EXTRAS = 'farm-2026-12-14-233/git.pkg.tar.gz';
  const OSSH = 'openssh/', OSSH_V = '?v=10.6p2';   // the built-in ssh client (manifest below)
  // A package or binary by its name in package-index.json ('python_cxx.wasm?v=14' -> 'pkg:python_cxx.wasm'):
  // the kernel finds it on a mirror. A ?v= here is only a note of which build the code expects;
  // the index's sha256 decides which bytes are fetched. A url, an absolute path or a file of this
  // repo ('./x', next to wali-worker.js) is unchanged.
  const art = (u) => (!u || u[0] === '/' || u.startsWith('./') || /^[a-z][a-z0-9+.-]*:/i.test(u)) ? u : 'pkg:' + u.replace(/\?.*$/, '');

  // The main CPython. Reactor exec model: its exports are not wrapped in thunks that
  // re-run __wasm_call_ctors, which is what made every cross-module call re-initialise
  // mimalloc and flood stderr (25GB across a 12-package run, ~14x slower imports).
  // Built in eze-paz/walios (build/os/cpython*) on wali-musl: subprocess, os.popen, os.system
  // and posix_spawn work. It, perl, lua and the bundles below are the farm's ILP32 (32-bit long)
  // ABI, so farm mod/lib packages dlopen into them. Old bytes stay served from the box's
  // walios/.v/ pins.
  const MAIN = art('python_cxx.wasm?v=15');
  // Perl 5.44.0 (eze-paz/walios build/os/perl/build.sh): core XS modules linked in statically; its
  // library (perllib.tar.gz, privlib /usr/lib/perl5/5.44.0) mounts on first run.
  // XS modules from the farm (auto/*/*.so) load as wasm side modules (DynaLoader).
  const PERL = art('perl.wasm?v=4');
  // Lua 5.4.8 (eze-paz/walios build/os/lua/build.sh). C modules (/usr/lib/lua/5.4/*.so, wasm side
  // modules) load through require; Alpine's module paths (/usr/share/lua, /usr/lib/lua).
  const LUA = art('lua.wasm?v=3');
  const CLANG = art('clang.wasm?v=1');       // yowasp LLVM 22 core, shared+imported memory (see manifest())

  // Every package bundle, with the mount point it unpacks to.
  const BUNDLES = {
    // Ships Lib/_sysconfigdata__linux_x86_64-linux-gnu.py, so sysconfig works without the numpy bundle.
    stdlib:  ['pylib.tar.gz?v=5', '/py'],   // checked-hash .pyc: tar keeps no mtimes, so timestamp .pyc never match
    ext:     ['walios-ext.tar.gz', '/ext'],
    // certifi (TLS) and packaging (micropip's resolver). (v10: no more _shims/ctypes stub --
    // walios python's own ctypes works, on libffi's WALI port.) Also requests + urllib3 +
    // idna + charset_normalizer, and the two C extensions they need, zlib and _ssl, so one
    // HTTP call mounts no heavy bundle. Eager, ~2.4MB gz, paid once per interpreter boot.
    extras:  ['walios-extras.tar.gz?v=10', '/site-packages'],   // repacked by eze-paz/walios build/os/python-shims/repack-bundles.py
    numpy:   ['walios-numpy.tar.gz?v=5', '/site-packages'],
    docs:    ['walios-docs.tar.gz?v=10', '/site-packages'],   // v10: no _shims/ctypes (v9 carried the stub, which hid the real ctypes)
    mpl:     ['walios-mpl.tar.gz?v=5', '/site-packages'],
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

    // Every program EVERY host has, so nothing works in the terminal and exits 127 in
    // walios(). python/python3 must resolve to the SAME binary run_python uses (`pydl` is
    // an alias). A host adds only what exists nowhere else.
    manifest(busybox) {
      const m = { busybox, sh: busybox, ash: busybox, hush: busybox,
               python: MAIN, python3: MAIN, pydl: MAIN,
               lua: LUA, perl: PERL, 'perl5.44.0': PERL,
               // QuickJS-ng 0.16.2, wasm32-wasi-threads. Versioned: an unversioned URL is cached
               // for a day, so a rebuild would reach browsers late.
               qjs: 'qjs.wasm?v=threads', js: 'qjs.wasm?v=threads', qjsc: 'qjsc.wasm?v=threads',
               // node: NOT a wasm guest. node-stub.wasm is a 652-byte WALI module that
               // declares the syscall imports and a shared env.memory, purely so the
               // kernel's _workerPlan() can derive names/sigs/memory the way it does for
               // any guest; wali-worker.js then starts node/node-proc-worker.js (next to it)
               // instead of wali-proc-worker.js, and node's own lib/*.js runs on the page's
               // V8 over our syscalls. node lives in the walios repo
               // (kernel/node/, served under /walios/); see its README.md.
               node: './node/node-stub.wasm?v=i64',   // a file of this repo, next to wali-worker.js (the kernel resolves it)   // ?v: i64 offset params (2026-12-14)
               // The OpenSSH 10.6p2 CLIENT, built in like a distro's openssh-client. The farm's build (release
               // farm-2026-12-15-238, real fork: ssh-agent daemonizes), each fetched on first use.
               // sshd is `apk add openssh` (the server half: sshd, its helpers, a wrapper that
               // makes the sshd user and host keys). scp/sftp run /usr/bin/ssh, which is this ssh.
               ssh: OSSH + 'ssh.wasm' + OSSH_V, slogin: OSSH + 'ssh.wasm' + OSSH_V,
               scp: OSSH + 'scp.wasm' + OSSH_V, sftp: OSSH + 'sftp.wasm' + OSSH_V,
               'ssh-keygen': OSSH + 'ssh-keygen.wasm' + OSSH_V, 'ssh-agent': OSSH + 'ssh-agent.wasm' + OSSH_V,
               'ssh-add': OSSH + 'ssh-add.wasm' + OSSH_V, 'ssh-keyscan': OSSH + 'ssh-keyscan.wasm' + OSSH_V,
               make: 'make.wasm', gmake: 'make.wasm',
               // Blink 1.1 (fork eze-paz/blink@walios 848398f, walios release blink-wali-144) with the x86-64 -> wasm
               // translator (-DBLINK_WASMJIT -DBLINK_JITCHAIN; kernel walijitImports; ?v=68 = interpreter only):
               // the x86-64 emulator. The kernel hands any x86-64 Linux ELF to it, the way
               // binfmt_misc hands one to qemu-user (wali-worker.js x86ExecRewrite); its root
               // /opt/x86_64 is overlaid on "/". Fetched on the first x86 program.
               blink: art('blink.wasm?v=144'),
               // Farm builds (Alpine aports -> WALI ILP32, eze-paz/walios release
               // farm-2026-11-03-29), fetched on first use. ?v= = upstream version. nano reads
               // terminfo from the image (runMessage: tars). xz is from branch farm-2026-11-03-34 on
               // toolchain-2026-11-03-r, whose syscall() answers ENOSYS silently (xz probes
               // landlock) and whose _start calls exit(), so stdout is flushed.
               sqlite3: 'sqlite3.wasm?v=3.54.1', zip: 'zip.wasm?v=3.0', nano: 'nano.wasm?v=9.3',
               xz: 'xz.wasm?v=5.8.4', file: 'file.wasm?v=5.48',   // file: branch farm-2026-11-03-35, same toolchain
               // rsync: branch farm-2026-11-04-40 with a REAL fork() (sysroot -D__WALI_ASYNCIFY_FORK +
               // wasm-opt --asyncify): its local receiver is a fork child that never execs.
               rsync: 'rsync.wasm?v=3.5.1',
               // 126MB, fetched on first use. Named rustc-wasm: `rustc` is the walios kernel/bin wrapper,
               // which answers --version without loading this (exec resolves by basename here).
               'rustc-wasm': 'rustc-threads.wasm',
               // LLVM 22 (yowasp's build, converted to shared memory: scripts/wasm-import-memory.mjs
               // --shared) as an ordinary guest -- one 75MB module that dispatches on argv[0].
               // `cc`/`gcc` are the driver wrapper from walios kernel/bin (the driver cannot spawn its
               // cc1/wasm-ld steps, the wrapper runs them as processes).
               // NB `ar`, `ranlib`, `ld`, `nm`, `strip` and `objdump` are deliberately NOT here:
               // they are seeded as absolutising wrapper scripts by toolBlobs() (see walios kernel/bin/ar)
               // because clang.wasm resolves relative paths against "/". A manifest entry would
               // materialise /bin/ar and shadow the wrapper, since PATH is /bin:/usr/bin.
               // (As plain-named entries, `nm foo.o` looked for /foo.o and every libtool link
               // failed. See walios kernel/bin/nm.)
               // The raw driver is `clang-22`, NOT `clang`: exec resolves a program by its
               // basename here first, so with `clang` in the manifest the cc wrapper seeded
               // as /usr/bin/clang (toolBlobs) was never reached, and a plain `clang k.c`
               // died with "no such file or directory". See walios kernel/bin/cc.
               'clang-22': CLANG, 'wasm-ld': CLANG, 'llvm-ar': CLANG, 'llvm-ranlib': CLANG,
               'llvm-nm': CLANG, 'llvm-strip': CLANG, 'llvm-objdump': CLANG };
      for (const k in m) m[k] = art(m[k]);
      return m;
    },

    // ONE mount strategy for every host: each carries hostChannel() below, so each mounts
    // bundles on demand. The mode argument is ignored (kept so old callers keep working).
    eagerTars(_mode) {
      const t = { 'python.wasm': [BUNDLES.stdlib], [MAIN]: [BUNDLES.stdlib, BUNDLES.ext, BUNDLES.extras],
               // (Rust's std is built for WALI's 64-bit long, so bin/rustc links it with that libc)
               'rustc-threads.wasm': [['wali-rust-sysroot.tar.gz', '/sysroot'], ['wali64-sysroot.tar.gz', '/sysroot64']],
               [PERL]: [['perllib.tar.gz?v=3', '/usr/lib/perl5']],
               'file.wasm?v=5.48': [['file-magic.tar.gz?v=5.48', '/']],     // /usr/share/misc/magic.mgc (Alpine libmagic 5.48)
               // clang's resource dir (builtin headers, compiler-rt) at /usr, the WALI musl
               // headers + libc at /sysroot. rustc's sysroot unions into /sysroot (lib/rustlib/).
               // The sysroot is ILP32 (32-bit long), the farm's ABI, so a library from `apk add`
               // (/usr/include, /usr/lib) links with cc. build/compiler/sysroot32 builds it.
               [CLANG]: [['llvm-resources.tar.gz', '/usr'], ['wali32-sysroot.tar.gz', '/sysroot']] };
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
      e.WALIOS_ASYNCIO = '1';
      e.WALIOS_LAZY_PKGS = JSON.stringify(LAZY_PKGS);
      if (S && S.pythonPath) e.WALIOS_PY_PATH = S.pythonPath;
      // Autoconf reads $CONFIG_SITE before anything else and, failing that, only
      // $prefix/share/config.site -- where prefix is the PACKAGE's --prefix (default
      // /usr/local), not ours. So the file has to be named explicitly or configure would
      // never look at /etc. See toolBlobs() for what it contains and why.
      e.CONFIG_SITE = '/etc/config.site';
      // A walios process cannot open raw sockets (no CAP_NET_RAW: TCP and UDP go through the
      // relay), but it runs as uid 0, so nmap took itself for privileged: a SYN scan by default,
      // which needs a raw socket and a route table, and every scan ended "setup_target: failed to
      // determine route". NMAP_UNPRIVILEGED is nmap's own setting for exactly this: connect scans
      // (-sT) and TCP-connect host discovery, which the relay carries.
      e.NMAP_UNPRIVILEGED = '1';
      return e;
    },

    // ---- TLS trust + git config, for EVERY walios host ------------------------
    // PY_ENV's SSL_CERT_FILE points at /site-packages/certifi/cacert.pem, which only
    // exists once python's companion tar has been mounted. Anything that needs TLS
    // before that -- `git clone`, wget, curl -- would have no trust store at all. The
    // terminal and the walios() tool both take these two helpers, so neither can lack one.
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
    // script, the tool's soffice bridge, the REPL's entry script).
    //
    //   kind        'terminal' | 'tool' | 'repl'  (selects env(kind) / eagerTars(kind))
    //   base        the url of walios's kernel/ folder (default '/walios/kernel/')
    //   busybox     root module url (default this.BUSYBOX)
    //   pkgs        pkgIndex() result or a promise of one (optional)
    //   manifest    host additions; win over the package index
    //   lazyTars    host additions, keyed by module url
    //   blobs       host additions, path -> ArrayBuffer/Uint8Array; win over the defaults
    //   blobModes   path -> permission bits of a blob (default: 0755 for a "#!" script, 0644 for the rest)
    //   env         host additions; win over the defaults
    //   rpc         seed sitecustomize + WALIOS_HOST_RPC=1 so python can ask for bundles
    //               over the frame channel (default true; the REPL brings its own)
    //   argv, cwd, pty, cols, rows   as in the run message
    // The busybox root module; BB_VER above names the build. What each build added: this file's git log.
    BUSYBOX: art('busybox.wasm?v=' + BB_VER),
    // A file by its name in package-index.json ('port-kit.tar.gz' -> 'pkg:port-kit.tar.gz'), for
    // a host to hand to the kernel (mount, tars); a url or an absolute path comes back unchanged.
    art,
    // Has this browser's workspace moved into the disk image?
    // Then /root outside the app folder lives there, for every host: the app's kernels and the
    // terminal. Only the app moves a workspace in; a host that finds no image keeps plain OPFS.
    rootImage() {
      if (this._rootImageP) return this._rootImageP;
      return (this._rootImageP = (async () => {
        try {
          const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('.walios-image');
          const has = async (n) => { try { await d.getFileHandle(n); return true; } catch (_) { return false; } };
          return (await has('migrated.json')) && !(await has('legacy.json'));
        } catch (_) { return false; }
      })());
    },
    // The small files every run seeds (bin/ scripts, busybox.links, sitecustomize.py,
    // cacert.pem), fetched once per page instead of on every run: the tool calls
    // runMessage() for each command on a kernel that is already up, so each command used to
    // fetch all of them again, and on a WebView that does not keep its HTTP cache that is a
    // download each time. Each caller gets its own copy, so a host that transfers the
    // run message's buffers cannot empty the stored one. A failed fetch is not kept (the
    // next run tries again). A new ?v= is a new url, so a bump still reaches the page.
    _bootFiles: new Map(),
    async bootFile(url) {
      let p = this._bootFiles.get(url);
      if (!p) {
        p = fetch(url).then((r) => (r.ok ? r.arrayBuffer() : null), () => null);
        this._bootFiles.set(url, p);
      }
      const buf = await p;
      if (!buf) { if (this._bootFiles.get(url) === p) this._bootFiles.delete(url); return null; }
      return buf.slice(0);
    },
    // The settings in effect (settings.json + self.WALIOS_CONFIG), loaded once. base = the
    // kernel/ folder's url; settings.json is the file next to that folder.
    async settings(base) {
      if (S) return S;
      if (!this._settingsP) this._settingsP = (async () => {
        const at = new URL('../settings.json', new URL(base || DEFAULT_BASE, (g.document && g.document.baseURI) || (g.location && g.location.href))).href;
        const r = await fetch(at);
        if (!r.ok) throw new Error(`walios settings ${at}: HTTP ${r.status}`);
        const s = {};
        for (const [k, v] of Object.entries((await r.json()).settings || {})) s[k] = v.value;
        Object.assign(s, CONFIG);
        s.packageIndex = new URL(s.packageIndex, at).href;
        S = s;
        return s;
      })();
      this._settingsP.catch(() => { this._settingsP = null; });
      return this._settingsP;
    },
    // package-index.json (its url: the packageIndex setting), loaded once; null if unreachable.
    async packageIndex(base) {
      const s = await this.settings(base);
      if (!this._pkgIndexP) this._pkgIndexP = (async () => {
        const ac = new AbortController(), t = setTimeout(() => ac.abort(), INDEX_TIMEOUT_MS);
        try { const r = await fetch(s.packageIndex, { signal: ac.signal }); return r.ok ? await r.json() : null; }
        catch (_) { return null; } finally { clearTimeout(t); }
      })();
      const idx = await this._pkgIndexP;
      if (!idx) this._pkgIndexP = null;
      return idx;
    },
    // A file's links, in mirror order (settings.json), by its name in package-index.json; [] if
    // the index does not list it. For a page that downloads a file itself (a progress bar): the
    // kernel keeps the same links in its Cache Storage, so what the page fetched is not fetched twice.
    async links(name, base) {
      const s = await this.settings(base), idx = await this.packageIndex(base);
      const f = idx && idx.files && idx.files[String(name).replace(/^pkg:/, '').replace(/\?.*$/, '')];
      return f ? s.mirrors.map((m) => f[m]).filter(Boolean) : [];
    },
    async runMessage(o) {
      const base = o.base || DEFAULT_BASE;
      const set = await this.settings(base);
      // the terminal: /root is the disk image and the imageFilesAt setting the host's store (its bridge is
      // scoped to the app folder), as in a host's whole-workspace kernels
      const img = o.kind === 'terminal' && await this.rootImage();
      const bb = o.busybox || this.BUSYBOX;
      const pkgs = o.pkgs ? await o.pkgs : null;
      const rpc = o.rpc !== false;
      this._gitUser = o.gitUser || null;          // read by tlsBlobs() below
      const blobs = Object.assign({}, await this.tlsBlobs(base), await this.toolBlobs(base), pkgs ? this.pkgBlobs(pkgs) : {});
      if (rpc) {
        // On the default path for every python in the guest, so an import miss can ask
        // the host for the bundle.
        const sc = await this.bootFile((set.sitecustomize || base + 'walios-sitecustomize.py') + '?v=7'); if (sc) blobs['/site-packages/_shims/sitecustomize.py'] = sc;
      }
      Object.assign(blobs, o.blobs || {});
      const env = Object.assign(
        { HOME: '/root', TERM: o.pty ? 'xterm' : 'dumb', PATH: '/usr/local/bin:/bin:/usr/bin:/py/bin', PS1: o.pty ? 'walios:$PWD$ ' : '', HOSTNAME: 'walios', LC_ALL: 'C.UTF-8',
          DISPLAY: ':0',   // the X display (X11_AUTOSTART): GUI programs just work once xorg-server is installed
          // git's scripted commands (git submodule, git-sh-setup, mergetool...) live here (the git
          // package, mounted on git's first run; also git's compiled-in exec-path).
          GIT_EXEC_PATH: '/usr/libexec/git-core' },
        rpc ? { WALIOS_HOST_RPC: '1' } : {},
        this.env(o.kind),
        // AFTER env(): its SSL_CERT_FILE points at certifi, which only exists once python's
        // companion tar is mounted, and git/wget need trust before that.
        this.tlsEnv(),
        o.env || {});
      return {
        t: 'run', wasm: bb,
        ...(tabMem ? { tabMem } : {}),
        strace: !!set.strace,
        packages: { index: set.packageIndex, mirrors: set.mirrors },   // where the kernel finds 'pkg:' files
        manifest: Object.assign({}, pkgs ? pkgs.manifest : {}, this.manifest(bb), o.manifest || {}),
        // terminfo: /etc/terminfo (xterm, linux, vt100, dumb...), 18 KB. Every full-screen program
        // (htop, nano, tmux) reads it, so it is part of the image, as in Alpine.
        // o.tars: extra boot tars after the rootfs (a conversation's saved VM state,
        // kept by the host). The kernel installs a run message's tars on EVERY run,
        // so a host passes them on a kernel's first run only.
        // rootfs.tar.gz must be versioned: fetchArt only Cache-Stores ?v= urls, so an
        // unversioned rootfs re-downloads on every cold boot (84 s first call on an iPhone).
        // Bump ?v= whenever the served rootfs.tar.gz is rebuilt.
        tars: [[art('rootfs.tar.gz?v=2'), '/'], [art('terminfo.tar.gz?v=6.6'), '/']].concat(o.tars || []), opfs: img ? set.imageFilesAt : '/root', blobs, blobModes: o.blobModes,
        ...(img ? { disk: '/root', diskStore: '.walios-image' } : {}),
        // /files is what the Pyodide backend calls the same OPFS root; a model that
        // learned "/files/..." paths there must not get ENOENT here.
        links: Object.assign({ '/files': '/root' }, o.links || {}),
        lazyTars: Object.assign({}, pkgs ? pkgs.lazyTars : {}, this.eagerTars(o.kind), o.lazyTars || {}),
        env, cwd: o.cwd || '/root', argv: o.argv, pty: !!o.pty, cols: o.cols || 120, rows: o.rows || 40,
        autostart: o.autostart === false ? undefined : X11_AUTOSTART,
      };
    },

    // The shell tools every host seeds into /usr/bin: the `cc` driver wrapper (also `gcc`),
    // wfetch/wextract (the fetch + unpack steps build-pkg uses) and build-pkg itself (an Alpine aport -> a wasm binary,
    // in-guest). Source of truth: eze-paz/walios kernel/bin/*, served under /walios/bin/.
    async toolBlobs(base) {
      const b = {};
      // npm (also npx): the real npm, fetched and checked against a pinned sha512 on first use.
      // npm-lite: a minimal installer from the real npm registry into /node_modules.
      // Both need nothing but node.
      await Promise.all(['cc', 'wfetch', 'wextract', 'build-pkg', 'ar', 'ranlib', 'ld',
                         'nm', 'strip', 'objdump', 'pkg-config', 'npm', 'npm-lite', 'pip', 'rustc', 'apk-x86', 'port'].map(async (n) => {
        // ?v= is cached immutable for a year (by a host that pins versions): bump it with ANY bin/
        // change.
        const buf = await this.bootFile((base || DEFAULT_BASE) + 'bin/' + n + '?v=19'); if (buf) b['/usr/bin/' + n] = buf;
      }));
      if (b['/usr/bin/cc']) { b['/usr/bin/gcc'] = b['/usr/bin/cc'].slice(0); b['/usr/bin/clang'] = b['/usr/bin/cc'].slice(0); }
      if (b['/usr/bin/pip']) b['/usr/bin/pip3'] = b['/usr/bin/pip'].slice(0);
      if (b['/usr/bin/npm']) b['/usr/bin/npx'] = b['/usr/bin/npm'].slice(0);
      // config.site -- so a PLAIN `./configure` works on every autotools package.
      // config.guess has no wasm case (`uname -m` is wasm32), so configure would stop at
      // "cannot guess build type" before a single check. config.site is autoconf's own hook,
      // so no package is patched. Only `build` is set: host then defaults to build, i.e. NOT a
      // cross build, so configure keeps RUNNING its test programs instead of guessing answers.
      // The build_alias guard keeps an explicit --build=... winning (AC_CACHE_CHECK skips its
      // body when ac_cv_build is set). The guard MUST be an `if`, not a `&&` list: autoconf
      // sources this file and aborts on a non-zero return, and `test -z "$build_alias" && ...`
      // returns 1 whenever build-pkg passes --build.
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
      // Applet links, as `busybox --install -s` makes them: without a file at /bin/sed,
      // `test -f` / `test -x` say no, and that is how autoconf hunts for tools ("no
      // acceptable sed could be found in $PATH"). The content is irrelevant (it is not wasm,
      // so exec falls through to busybox); only EXISTENCE is. busybox.links comes from the build.
      // Versioned WITH busybox.wasm (same ?v=), so the applet set arrives with its binary.
      // No links file: applets still RUN, they just cannot be stat'd.
      const links = await this.bootFile((base || DEFAULT_BASE) + 'busybox.links?v=' + BB_VER);
      if (links) { const marker = new TextEncoder().encode('#!busybox applet\n').buffer;
        for (const line of new TextDecoder().decode(links).split('\n')) { const q = line.trim();
          if (q.startsWith('/') && !b[q]) b[q] = marker.slice(0); } }
      return b;
    },

    // Blobs to seed into the guest before it runs. `base` lets a caller on another
    // path reach /walios/ (the worker is not served from there).
    async tlsBlobs(base) {
      const b = {};
      const enc = (s2) => new TextEncoder().encode(s2).buffer;
      const ca = await this.bootFile((base || DEFAULT_BASE) + 'cacert.pem');
      if (ca) b[this.CA_PATH] = ca;
      // safe.directory: the guest runs as root over an OPFS-backed tree, which git
      // otherwise refuses as "dubious ownership". Connection: close because the WISP
      // relay does not multiplex a kept-alive connection.
      // Defaults so `git log` never tries less (there is none), commit/rebase never fail on a
      // missing identity, and clones find their templates (the build prefix does not exist);
      // a host may pass its own identity via runMessage({ gitUser: { name, email } }).
      const gu = (this._gitUser && this._gitUser.name) ? this._gitUser : { name: 'walios', email: 'walios@walios.invalid' };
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
    // A runnable package can come from three places:
    //   package-index.json onPath   tools on PATH at boot (files pkgcache/<name>.wasm, e.g. git)
    //   package-index.json catalog  every package walios aims to build; a `prebuilt` entry names a
    //                               hand-built wasm file, the rest are farm builds or can only be
    //                               BUILT (terminal.html's build button)
    //   package-index.json packages the build farm's packages
    // One loader for every host; `apk add` below asks through the frame channel. Nothing
    // is fetched until a binary is first exec'd.
    // `builtin` names (the host's own manifest) always win a name clash.
    // The catalog as rows { name, tier, wasm, desc }: tier 'wasm' = a hand-built program (the
    // index's `prebuilt`: wasm names its file), anything else has no hand-built file. null without
    // an index. terminal.html's package panel lists these rows.
    catalogRows(idx) {
      if (!idx || !Array.isArray(idx.catalog)) return null;
      const pre = idx.prebuilt || {};
      return idx.catalog.map((name) => pre[name] ? { name, tier: 'wasm', wasm: pre[name].file, desc: pre[name].desc || '' }
                                                 : { name, tier: 'vm-only', wasm: null, desc: '' });
    },
    async pkgIndex(base, builtin) {
      base = base || DEFAULT_BASE;
      builtin = builtin || {};
      const idx = await this.packageIndex(base).catch(() => null);
      const cat = this.catalogRows(idx);
      const files = (idx && idx.files) || {};
      const cache = idx && { packages: idx.onPath || [] }, farm = idx && { packages: idx.packages || {} };
      const pk = {};                                         // name -> { url, tars, ver, kind, size, desc, src }
      const add = (name, e) => { if (!name || builtin[name] || pk[name]) return; pk[name] = e; };
      // pkgcache first: an in-tab build of X is the newest X (the ?t= is what
      // terminal.html does too -- pkgcache is served no-store but a wasm compile cache
      // keys on the URL).
      if (cache && Array.isArray(cache.packages)) for (const n of cache.packages) add(n, { url: art('pkgcache/' + n + '.wasm'), kind: 'bin', src: 'pkgcache' });
      // git: the farm's git package (GIT_WASM above): real fork() (Asyncify), prefix /usr (exec-path
      // /usr/libexec/git-core). Under its OWN file name: a tab still running an older kernel keeps
      // loading the build it can run.
      if (pk.git && pk.git.src === 'pkgcache') { pk.git.url = art(GIT_WASM); pk.git.tars = [[art(GIT_EXTRAS), '/']]; pk.git.ver = '2.56.1'; }
      // Boot manifest = pkgcache, exactly what terminal.html puts on PATH at boot.
      // Catalog tier-'wasm' entries are NOT on PATH until asked for -- the UI's "add"
      // button and `apk add` both register them on demand -- so the two hosts agree on
      // what a fresh shell has, and `apk add` means the same thing in both.
      const manifest = {}, lazyTars = {};                    // lazyTars is keyed by module URL (see wali-worker ensureModule)
      for (const [n, e] of Object.entries(pk)) { manifest[n] = e.url; if (Array.isArray(e.tars) && e.tars.length) lazyTars[e.url] = e.tars; }
      const buildOnly = {};                                  // name -> desc; in the catalog, not built to wasm
      if (Array.isArray(cat)) for (const p of cat) {
        if (p.tier === 'wasm' && p.wasm) add(p.name, { url: art(p.wasm), desc: p.desc, kind: 'bin', src: 'catalog' });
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
      if (farm && farm.packages) for (let [n, e] of Object.entries(farm.packages)) {
        if (!e.file || !FARM_KINDS.includes(e.kind) || !files[e.file]) continue;
        const u = 'pkg:' + e.file;
        e = Object.assign({ size: files[e.file].size }, e);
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
      // Farm programs on PATH at boot, no `apk add` (fetched on their first run, like any
      // manifest entry): rg -- the folder search the agent is told to use (rg -uuu = what grep -r
      // finds; 2,500 ms vs busybox grep's 25,550 ms on a 58 MB Dropbox folder already read ahead).
      // iconv: GNU libiconv's (Alpine names it gnu-iconv); busybox has no applet. It was a hand-built
      // iconv.c in the boot-time git-core.tar.gz (git's tests pipe through it, t7102).
      // jq: the farm's (with oniguruma regex); it was pkgcache/jq.wasm, a hand build of jq 1.7.1.
      const BOOT_FARM = { ripgrep: 'rg', 'gnu-libiconv': 'iconv', jq: 'jq' };
      for (const [n, cmd] of Object.entries(BOOT_FARM)) { const e = pk[n]; if (e && e.src === 'farm' && e.kind === 'bin' && e.url && !manifest[cmd]) manifest[cmd] = e.url; }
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
        '#   apk x86 <pkg>...    the Alpine x86-64 build instead (runs through the x86-64 emulator);',
        '#                       apk add falls back to it for a package with no wasm build',
        'TSV=/etc/apk/packages.tsv',
        'usage() { echo "usage: apk add <pkg>... | x86 <pkg>... | search [pattern] | list [installed|available|build-only] | info <pkg>" >&2; exit 2; }',
        '[ $# -ge 1 ] || usage',
        'cmd=$1; shift',
        'need_tsv() { [ -f "$TSV" ] || { echo "apk: no package index ($TSV missing)" >&2; exit 1; }; }',
        'show() { awk -F"\\t" \'{ st=$6; if (st=="installed") st="on PATH"; if (st=="available") st="apk add first"; if (st=="build-only") st="no wasm build - apk add installs the x86-64 one";',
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
        '        *) err=$(printf %s "$reply" | sed -n \'s/.*"error":"\\([^"]*\\)".*/\\1/p\')',
        '          # no wasm build (or not in the farm catalog at all): Alpine\'s own x86-64 build',
        '          case "$err" in *"not built to wasm"*|*"no working wasm build"*|"unknown package"*)',
        '            if command -v apk-x86 >/dev/null 2>&1; then echo "$p: no wasm build -- installing Alpine\'s x86-64 build" >&2; apk-x86 "$p" || rc=1',
        '            else echo "apk: $p: ${err:-failed}" >&2; rc=1; fi;;',
        '            *) echo "apk: $p: ${err:-failed}" >&2; rc=1;; esac;;',
        '      esac',
        '    done',
        '    exit $rc ;;',
        '  x86) [ $# -ge 1 ] || usage; exec apk-x86 "$@" ;;',
        '  *) usage ;;',
        'esac',
        '',
      ].join('\n');
    },

    // A page connection into a guest loopback server (wali-worker.js 'tcp-open'), relayed
    // through the host instead of handing the client's port straight to the kernel, so when
    // the host drops that kernel (idle reap, a sick bridge, a crash) the client hears at once
    // instead of waiting out its own timeout. conns: the kernel's Set of open relays; endTcp(conns, why) tells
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
    // blocked.
    hostChannel({ worker, onScreen, onCall, onMountMs, pkgs }) {
      // The kernel found no memory for a program: what an earlier page of this tab held is freed only when THIS thread
      // collects its garbage. Big buffers made and dropped (never written: they cost no RAM) make the browser do it.
      if (worker.addEventListener) worker.addEventListener('message', (ev) => {
        if (!ev.data || ev.data.t !== 'gc') return;
        try { for (let i = 0; i < 8; i++) new ArrayBuffer(32 << 20); } catch (_) {}
        // Safari: those buffers come out of the pool that is full. A shared memory that cannot fit makes it collect at once.
        if (/AppleWebKit\//.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent)) try { new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true }); } catch (_) {}
      });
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
          // A farm wasm build that fails the farm e2e while Alpine's x86-64 build passes the x86
          // pilot (walios x86pilot-8, e2e-x86-93): the guest's apk installs the x86 one.
          if (X86_FIRST.has(name)) return reply(f, { ok_call: false, error: name + ' has no working wasm build' });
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
