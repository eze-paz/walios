'use strict';
// What libuv's uv_spawn does around the exec that the kernel's posix_spawn does not do itself,
// shared by spawn_sync (child-process.js) and process_wrap (process-wrap.js):
//   - a bare file name is looked up along the CHILD's $PATH (envPairs; "/usr/bin:/bin" if it
//     has none), and not finding it is a spawn ERROR (ENOENT, no pid) -- not a child that runs
//     and exits 127;
//   - options.cwd is the child's working directory, and a missing one is that same spawn error;
//   - options.detached starts the child in a new session (setsid).
// The kernel copies the caller's cwd at posix_spawn, so the cwd is entered around the call and
// left again: this process is single-threaded JS, nothing else runs in between.

const SIGNAMES = [, 'SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGILL', 'SIGTRAP', 'SIGABRT', 'SIGBUS', 'SIGFPE', 'SIGKILL',
  'SIGUSR1', 'SIGSEGV', 'SIGUSR2', 'SIGPIPE', 'SIGALRM', 'SIGTERM', 'SIGSTKFLT', 'SIGCHLD', 'SIGCONT', 'SIGSTOP',
  'SIGTSTP', 'SIGTTIN', 'SIGTTOU', 'SIGURG', 'SIGXCPU', 'SIGXFSZ', 'SIGVTALRM', 'SIGPROF', 'SIGWINCH', 'SIGIO',
  'SIGPWR', 'SIGSYS'];
// node reports a terminating signal by name (signo_string), '' for none
const signame = (n) => (n ? (SIGNAMES[n] || ('SIG' + n)) : '');

const X_OK = 1, ENOENT = 2, EACCES = 13;
const SETSID = 0x10000;            // posix_spawn fdmapLen flag bit 16 (see the kernel)

// run(file) -> pid | -errno, called with the child's cwd entered and the resolved file.
function spawnWith(sys, mem, alloc, cstrOf, options, run) {
  const num = (x) => Number(x);
  let back = null;
  if (options.cwd !== undefined && options.cwd !== null && options.cwd !== '') {
    const buf = alloc(4096);
    const n = num(sys.getcwd(buf, 4096));
    if (n > 0) { const u8 = mem.u8(); let e = buf; while (e < buf + 4096 && u8[e] !== 0) e++; back = new TextDecoder().decode(u8.slice(buf, e)); }
    const r = num(sys.chdir(cstrOf(String(options.cwd))));
    if (r < 0) return r;
  }
  try {
    let file = String(options.file);
    if (!file.includes('/')) {
      let path = null;
      for (const kv of options.envPairs || []) if (String(kv).startsWith('PATH=')) path = String(kv).slice(5);
      if (path === null) path = '/usr/bin:/bin';
      let found = null, sawAcces = false;
      for (const d of path.split(':')) {
        const cand = (d || '.') + '/' + file;
        const r = num(sys.access(cstrOf(cand), X_OK));
        if (r === 0) { found = cand; break; }
        if (r === -EACCES) sawAcces = true;
      }
      if (!found) return -(sawAcces ? EACCES : ENOENT);
      file = found;
    }
    return run(file, options.detached ? SETSID : 0);
  } finally {
    if (back) sys.chdir(cstrOf(back));
  }
}

// libuv makes a child's stdio (fds 0-2) BLOCKING in the child (uv__process_child_init), so a
// program reading an fd it inherited from a node stream -- stdio: [child1.stdout, ...] -- does
// not get EAGAIN ("wc: standard input: Resource temporarily unavailable"). The kernel copies
// each fd's flags at posix_spawn, so clear O_NONBLOCK on the parent's fd across the call.
function blockingForChild(sys, fdmap) {
  const F_GETFL = 3, F_SETFL = 4, O_NONBLOCK = 0o4000, back = [];
  for (const [cfd, pfd] of fdmap) {
    if (cfd > 2 || pfd < 0) continue;
    const fl = Number(sys.fcntl(pfd, F_GETFL, 0));
    if (fl >= 0 && (fl & O_NONBLOCK)) { sys.fcntl(pfd, F_SETFL, fl & ~O_NONBLOCK); back.push([pfd, fl]); }
  }
  return () => { for (const [fd, fl] of back) sys.fcntl(fd, F_SETFL, fl); };
}

module.exports = { spawnWith, signame, blockingForChild };
