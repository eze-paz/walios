// WALI browser syscall host v2 â€” process model edition.
// vfork/execve/wait4/pipes on top of the in-memory VFS + OPFS mount.
// Child branch runs in-place under an fd overlay (vfork semantics, guest
// longjmps back via wasm-EH SJLJ); wait4 runs parked children synchronously.
'use strict';

const PAGE = 65536;
const CHILD_DONE = 0x7e57n;
try { self.addEventListener('unhandledrejection', (e) => { try { self.postMessage({ t: 'out', fd: 2, s: '[host] UNHANDLED: ' + ((e.reason && e.reason.stack) || e.reason) + '\n' }); } catch {} }); } catch {}
// (NXIO: open("/dev/tty") with no controlling terminal -- it was missing, so err(undefined)
// trapped every program that probes /dev/tty first: bash.)
const E = { PERM:1, NOENT:2, SRCH:3, INTR:4, IO:5, NXIO:6, BADF:9, CHILD:10, AGAIN:11, NOMEM:12, ACCES:13, EXIST:17, XDEV:18, NOTDIR:20, ISDIR:21, INVAL:22, NOEXEC:8, NOTTY:25, SPIPE:29, PIPE:32, NOSPC:28, NOSYS:38, NOTEMPTY:39,
            ADDRINUSE:98, ADDRNOTAVAIL:99, CONNREFUSED:111, TIMEDOUT:110, ISCONN:106, ALREADY:114, INPROGRESS:115 };

// LOOPBACK TCP, entirely inside this kernel.
//
// listen() used to hand the port to the WISP relay (OP.LISTEN). But WISP is an OUTBOUND
// transport -- a browser cannot accept inbound TCP -- so the relay refused, and since it
// refused with -98 the guest saw "Address in use" on EVERY port. Measured on unused ports
// in a fresh kernel, three independent stacks agreeing:
//     nc -l -p 9001        -> nc: listen: Address in use
//     python bind(9002)    -> [Errno 98] Address in use
//     tlswrap -L 9443 ...  -> listen: Address in use
// which made the tlswrap -L LOCALPORT HOST 443 workflow the tool documents impossible,
// and a local server unbuildable.
//
// A 127.0.0.1 listener never needed the relay: both ends are in here. Connections are
// ordinary socketpairs, so read/write/poll/close all work through the existing spair paths
// with no new plumbing -- and accept blocks the way the relay one does, by returning
// EAGAIN for sysAsync to retry.
//
// 0.0.0.0 is treated as local too. A guest binding "any" in a browser has no "any" to bind:
// there is no route by which an outside connection could arrive, so local is the only
// meaning it can have -- and it is what makes a plain `nc -l -p N` work.
const localListeners = new Map();          // port -> { port, backlog: [] }
const localListeners6 = new Map();         // the same for IPV6_V6ONLY sockets: they share a port with an IPv4 one (redis, nginx)
// Port 0 means "any free port", as on Linux: bind()/listen() on a local address with port 0
// get one from the ephemeral range (net.ipv4.ip_local_port_range, 32768-60999), and
// getsockname() reports it. `server.listen(0)` -- what nearly every test suite and dev server
// does to avoid collisions -- used to fail with EINVAL here.
// UDP on the loopback, inside the kernel: a datagram socket bound to a local address (or
// autobound by its first send, as on Linux) owns a queue keyed by its port, and a datagram
// to 127.x/0.0.0.0 lands straight in the destination's queue -- source address and datagram
// boundaries kept. It used to go to the relay, which has no route back to a local socket,
// so a UDP server and client on the same machine (dgram, DNS stubs, syslog, statsd...) never
// heard each other. A socket that has also talked to the outside keeps the relay path.
const localUdp = new Map();                // port -> { pkts: [{ data, from }], readWaiters: [] }
const isLoopDest = (ip) => !!ip && (ip.startsWith('127.') || ip === '0.0.0.0' || ip === '::1' || ip === '::');
function udpBindLocal(h, port) {
  if (!port) { do { port = allocEphemeralPort(); } while (port && localUdp.has(port)); if (!port) return false; }
  else if (localUdp.has(port) && localUdp.get(port) !== h.sock.lq) return false;
  const q = h.sock.lq || { pkts: [], readWaiters: [] };
  if (h.sock.lqPort && h.sock.lqPort !== port && localUdp.get(h.sock.lqPort) === q) localUdp.delete(h.sock.lqPort);
  localUdp.set(port, q); h.sock.lq = q; h.sock.lqPort = port; h.sock.boundPort = port;
  if (!h.sock.bindAddr) h.sock.bindAddr = { ip: '0.0.0.0', port };
  h.sock.bindAddr.port = port;
  return true;
}
function udpSendLocal(h, dest, payload) {
  if (payload.length > 65507) return err(E.MSGSIZE || 90);
  if (!h.sock.lq && !udpBindLocal(h, 0)) return err(E.ADDRINUSE);
  const q = localUdp.get(dest.port);
  // nobody bound there: the datagram is dropped, as on Linux (sendto still succeeds)
  if (q) { q.pkts.push({ data: payload.slice(), from: { ip: '127.0.0.1', port: h.sock.lqPort } }); wakePipe(q); }
  return BigInt(payload.length);
}
// a socket that never talked to the relay waits on its local queue (and polls on it)
const udpLocalOnly = (h) => !!(h && h.sock && h.sock.udp && h.sock.lq && !h.sock.wispUsed);
let ephemeralNext = 32768;
function allocEphemeralPort() {
  for (let i = 0; i < 28232; i++) {
    const p = ephemeralNext;
    ephemeralNext = ephemeralNext >= 60999 ? 32768 : ephemeralNext + 1;
    if (!localListeners.has(p) && !localListeners6.has(p)) return p;
  }
  return 0;
}
// AF_UNIX stream sockets, the same way: a listener is keyed by its path (or "@name" for the
// abstract namespace) instead of a port, and a connection is a socketpair. It was ENOSYS, so
// ssh-agent died at its first step ("unix_listener_tmp: socket: Function not implemented")
// and ssh-add, gpg-agent, python's multiprocessing managers... had nothing to talk to.
// The path is not a file in the VFS: ls/stat do not show it, and unlink just ends its name.
const unixListeners = new Map();           // path -> { path, backlog: [], cred }
// sockaddr_un: sa_family (u16) then sun_path. A leading NUL = abstract name (its length is
// addrlen-2, NULs included); otherwise a NUL-terminated path, resolved like any other.
function readSun(S, p, len) { S.refresh();
  const n = Math.max(0, Math.min((len >>> 0) - 2, 108)), b = S.u8.slice(p + 2, p + 2 + n);   // a copy: TextDecoder refuses views of shared memory
  if (!n) return null;
  if (b[0] === 0) return '@' + td.decode(b.subarray(1));
  const z = b.indexOf(0), s = td.decode(z < 0 ? b : b.subarray(0, z));
  return s ? S.atPath(-100, s) : null; }
function writeSun(S, p, lenp, key) { S.refresh();
  const nm = key && key[0] !== '@' ? te.encode(key) : null;
  S.u8.fill(0, p, p + 2); S.dv.setUint16(p, 1, true);
  if (nm) { S.u8.set(nm.subarray(0, 107), p + 2); S.u8[p + 2 + Math.min(nm.length, 107)] = 0; }
  if (lenp) S.i32(lenp, nm ? 2 + Math.min(nm.length, 107) + 1 : 2); }
const isLocalBindIp = (ip) => !ip || ip === '0.0.0.0' || ip === '::' || ip === '127.0.0.1'
  || (typeof ip === 'string' && (ip.startsWith('127.') || ip === '::1'));
const err = (e) => BigInt(-e);
const td = new TextDecoder(), te = new TextEncoder();
// argv and environment strings are BYTES on Linux, not UTF-8: `git commit -m "$(printf
// 'a\370b')"` must store byte 0xF8 (git's t4201 does exactly that). The kernel keeps them as
// JS strings, so bytes that are not valid UTF-8 travel as lone surrogates U+DC80..U+DCFF
// (Python's "surrogateescape"), which valid UTF-8 can never produce: bdec/benc round-trip
// any byte string. td/te would turn each such byte into U+FFFD for good.
const tdStrict = new TextDecoder('utf-8', { fatal: true });
function bdec(u8) {
  try { return tdStrict.decode(u8); } catch (_) {}
  let s = '', i = 0;
  while (i < u8.length) {
    const b = u8[i];
    let n = b < 0x80 ? 1 : b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 0;
    if (n > 1) {   // a well-formed sequence (no overlongs, no surrogates, <= U+10FFFF), else escape the lead byte
      const c1 = u8[i + 1];
      const lo = b === 0xe0 ? 0xa0 : b === 0xf0 ? 0x90 : 0x80, hi = b === 0xed ? 0x9f : b === 0xf4 ? 0x8f : 0xbf;
      if (!(c1 >= lo && c1 <= hi)) n = 0;
      for (let k = 2; n && k < n; k++) if (!(u8[i + k] >= 0x80 && u8[i + k] <= 0xbf)) n = 0;
    }
    if (n === 0) { s += String.fromCharCode(0xdc00 + b); i++; continue; }
    s += td.decode(u8.subarray(i, i + n)); i += n;
  }
  return s;
}
const ESC_RE = /[\udc80-\udcff]/u;   // u flag: a lone low surrogate, never half of a valid pair
function benc(s) {
  if (!ESC_RE.test(s)) return te.encode(s);
  const out = [];
  for (const ch of s) {   // by code point
    const c = ch.charCodeAt(0);
    if (ch.length === 1 && c >= 0xdc80 && c <= 0xdcff) out.push(c - 0xdc00);
    else for (const x of te.encode(ch)) out.push(x);
  }
  return Uint8Array.from(out);
}

// ================= VFS (global, shared by all processes) =================
// nsGen keys the path caches (Process.follow's followC, pathCheck's pcC). Resolution depends on the
// directories and the SYMLINKS only, so dirs moves it at every change and files only when a symlink
// comes, goes or is replaced (a symlink is born by addFile with mode 0o120777, its target set right
// after). A plain file coming or going does not: every spawn made and removed /.wali_env_<pid>, which
// emptied the caches between every two commands. (pathCheck caches no answer a plain file can change:
// see pcMiss.)
let nsGen = 0;
const isSymEnt = (v) => v !== undefined && (v.sym !== undefined || (v.mode & 0o170000) === 0o120000);
class FilesMap extends Map {
  constructor(it) { super(); if (it) for (const [k, v] of it) super.set(k, v); }
  set(k, v) { if (this !== files || isSymEnt(v) || isSymEnt(super.get(k))) nsGen++; return super.set(k, v); }
  delete(k) { const v = super.get(k); if (v !== undefined && (this !== files || isSymEnt(v))) nsGen++; return super.delete(k); }   // (rmEntry deletes a file's name from dirs too)
  clear() { nsGen++; return super.clear(); }
}
const files = new FilesMap(), dirs = new FilesMap([['/', new Set()]]);   // (dirs too: pathCheck's cache)
// Process.follow's results while nsGen stands still: open() resolved the same path 3 times, each a
// split + a string per component + a Map lookup per component (~1.5 us of a 6.9 us open, 2026-12-14).
const followC = new Map(); let followGen = -1;
function norm(p, cwd) {
  if (!p.startsWith('/')) p = (cwd.endsWith('/') ? cwd.slice(0, -1) : cwd) + '/' + p;
  // already normal (no //, no . or .. part, no trailing /): most paths are, and the split + join
  // was ~0.5 us of every path syscall. (A dot-NAME is normal: the old test, any "/.", sent every
  // git path -- .git/objects/... -- the long way.)
  if (isNormAbs(p)) return p;
  const out = [];
  for (const part of p.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop(); else out.push(part);
  }
  return '/' + out.join('/');
}
function isNormAbs(p) {   // p starts with '/' (charCodeAt past the end is NaN, never equal)
  const n = p.length; if (n > 1 && p.charCodeAt(n - 1) === 47) return false;
  for (let i = p.indexOf('/'); i !== -1; i = p.indexOf('/', i + 1)) {
    const c = p.charCodeAt(i + 1);
    if (c === 47) return false;                                    // //
    if (c === 46) { const d = p.charCodeAt(i + 2);
      if (d === 47 || i + 2 === n) return false;                   // /./ or a final /.
      if (d === 46) { const e = p.charCodeAt(i + 3); if (e === 47 || i + 3 === n) return false; } }   // /../ or a final /..
  }
  return true;
}
function mkdirp(p) {
  if (dirs.has(p)) return;
  const parent = p.slice(0, p.lastIndexOf('/')) || '/';
  mkdirp(parent);
  dirs.set(p, new Set());
  dirs.get(parent).add(p.slice(p.lastIndexOf('/') + 1));
  dirTouch(p); dirTouch(parent);
}
// Stable, unique inodes. Every regular file used to report ino 1: LLVM's FileManager keys
// its cache by (dev, ino), so <stddef.h> was "the same file" as the source that included
// it -- "#include nested too deeply" -- and Python's os.path.samefile() / git's index have
// the same need. Files carry theirs on the entry; directories are keyed by path.
let inoSeq = 1000; const dirInos = new Map();
// Files and directories on the OPFS mount get an inode HASHED from their path: the same in
// every kernel, tab and boot. A per-kernel counter gave the same file 1024 in one tab and 1010
// in another, and git's index (which stores st_ino) then saw every file as changed in each
// fresh kernel and re-read them all. 52 bits from two FNV-1a passes, offset past the counter.
// A rename keeps the number, as on Linux: the entry carries the old one (f.pino for a file,
// opfsDirIno for a directory) and the bridge records it for the new name (IN_KEY in
// opfs-worker.js), so other kernels and the next boot see the same number.
function pathIno(s) {
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 0x01000193) ^ (h2 >>> 13); }
  return 2 ** 40 + (h1 >>> 0) * 2 ** 12 + ((h2 >>> 0) & 0xfff);
}
const opfsDirIno = new Map();   // /root directory path -> the number a rename carried over
function inoOf(x) {
  if (typeof x === 'string') {
    if (inOpfs(x)) { const v = opfsDirIno.get(x); return v !== undefined ? v : pathIno('d:' + opfsRel(x)); }
    let n = dirInos.get(x); if (!n) dirInos.set(x, n = ++inoSeq); return n;
  }
  if (x.linkIno) return x.linkIno;   // a link() copy on the mount reports its source's inode (OP.LINK)
  if (x.pino) return x.pino;         // renamed on the mount: the number it had before
  if (x.br !== undefined) return pathIno('f:' + x.br);
  if (!x.ino) x.ino = ++inoSeq; return x.ino;
}
// Directory mtimes: stable per kernel (first seen / last changed here), never "now" on every
// stat -- statPath used to fall back to Date.now() for directories and symlinks.
const dirMtimes = new Map();
// Strictly increasing per directory (10 us steps past the last stamp): Date.now() is whole
// milliseconds, so two entries added within one ms left the mtime unchanged -- and git's
// untracked cache, which trusts a directory whose mtime did not move, listed stale results
// (t7063, intermittently). Linux stamps in nanoseconds; collisions there do not happen.
const dirTouch = (p) => { const last = dirMtimes.get(p) || 0, now = Date.now(), t = now > last ? now : last + 0.01; dirMtimes.set(p, t); dirCtimes.set(p, t); dirExact.delete(p); };
// ...and the rest of a directory's times (stat's st_ctime / st_atime): ctime moves with every
// change to the directory or its attributes; atime only when utimensat sets it. dirExact:
// times set by utimensat, to the nanosecond ([[asec, ans], [msec, mns]]).
const dirCtimes = new Map(), dirAtimes = new Map(), dirExact = new Map();
const dirTouchC = (p) => dirCtimes.set(p, Math.max(Date.now(), dirMtimes.get(p) || 0));
// Directory owners. stat reported every directory as uid/gid 1000 (putStat's fallback) while
// files and processes are uid 0: git's safe.directory check (owner of the repo dir == euid)
// then refused every repository whose config did not list it -- "detected dubious ownership",
// and git ignored the repo. Directories default to root like files; mkdir/chown record.
const dirOwners = new Map();          // path -> { uid, gid }
// Directory permission bits: stat said 0755 for every directory and chmod on one was a no-op,
// so umask, `git init --shared` (setgid + group bits) and restricted dirs were invisible. On
// the OPFS mount they persist through the bridge's mode sidecar like a file's.
const dirModes = new Map();           // path -> permission bits (0o7777)
function dirSetMode(p, bits) {
  dirModes.set(p, bits & 0o7777);
  if (inOpfs(p) && !isOpfsTop(p)) { const br = initOpfs(); if (br) { try { const pb = te.encode(opfsRel(p)); br.call(OFS.SETMODE, pb.length, bits & 0o7777, 0, pb); } catch (_) {} } }
}
const envFileCache = { key: null, out: null, arr: null };   // envBytes
// The environment as NUL-terminated entries, encoded once per distinct environment.
function envBytes(env) {
  if (envFileCache.arr === env) return envFileCache.out;   // the same array as last time (rEnvArray)
  const key = env.join('\0');
  if (envFileCache.key === key) return envFileCache.out;
  const parts = env.map((e) => benc(e));
  const out = new Uint8Array(parts.reduce((n, b) => n + b.length + 1, 0));
  let o = 0; for (const b of parts) { out.set(b, o); o += b.length + 1; }   // each entry NUL-terminated
  envFileCache.key = key; envFileCache.out = out; envFileCache.arr = env;
  return out;
}
function addFile(p, data, mode = 0o100644, mtime) {   // mtime: an archive's (installTar), else now
  const parent = p.slice(0, p.lastIndexOf('/')) || '/';
  mkdirp(parent);
  dirs.get(parent).add(p.slice(p.lastIndexOf('/') + 1));
  const t = Date.now(); files.set(p, { data, size: data.length, mode, mtimeMs: mtime || t, ctimeMs: t, atimeMs: t });
  dirTouch(parent);
}
function rmEntry(p) {
  const parent = p.slice(0, p.lastIndexOf('/')) || '/';
  files.delete(p); dirs.delete(p); dirMtimes.delete(p); dirOwners.delete(p); dirModes.delete(p); dirCtimes.delete(p); dirAtimes.delete(p); dirExact.delete(p);
  const d = dirs.get(parent); if (d) { d.delete(p.slice(p.lastIndexOf('/') + 1)); dirTouch(parent); }
}
// Versioned assets (a url with ?v=, which the server marks immutable) are kept in Cache
// Storage, not only the browser's HTTP cache. The Android app's WebView did not keep them:
// one user's phone downloaded pylib.tar.gz (8.9MB) 47 times in a day (2026-11-07), every
// Python start, over mobile data. Cache Storage is the page's own store (the LibreOffice
// engine already lives there), so a bundle is downloaded once per version. Older versions of
// the same file are dropped when a new one is stored. Unversioned urls, blob: urls and
// errors go to the network as before.
const ASSET_CACHE = 'walios-assets-v1';
// Packages and binaries are named 'pkg:<name>' (kernel/walios-backend.js) and found here, in the
// package index (package-index.json at the walios root): each file comes from the first mirror
// that answers, in the order settings.json gives. The run message says where the index is and
// the mirror order: m.packages = { index: <url>, mirrors: ['dropbox', 'cloudflare'] }.
let PKG_CFG = null, pkgFilesP = null, pkgFilesAt = 0;
// fresh: skip the HTTP cache (a name the cached index does not have).
function pkgFiles(fresh) {
  if (!pkgFilesP || fresh) {
    pkgFilesAt = Date.now();
    // never the browser's copy as it is: a host may have sent the index with a long max-age (one
    // did, a day), and every kernel then booted with an index older than the boot library naming its
    // files (git: 'pkg:farm-...: not in the package index'). no-cache revalidates: a 304 when unchanged.
    pkgFilesP = fetch(PKG_CFG.index, { cache: fresh ? 'no-store' : 'no-cache' }).then(async (r) => {
      if (!r.ok) throw new Error(`package index ${PKG_CFG.index}: HTTP ${r.status}`);
      return (await r.json()).files || {};
    });
    pkgFilesP.catch(() => { pkgFilesP = null; });   // a failed load is retried by the next fetch
  }
  return pkgFilesP;
}
async function fetchPkg(name) {
  if (!PKG_CFG) return new Response(`${name}: no package index in the run message`, { status: 503 });
  let files;
  try { files = await pkgFiles(); } catch (e) { return new Response(String(e.message || e), { status: 503 }); }
  let f = files[name.replace(/\?.*$/, '')];
  // Not there: this worker's copy of the index may predate the file (a pooled kernel worker
  // keeps it for its whole life, and the HTTP cache can hand back an old one) while the boot
  // library that named it read a newer index. Read the index again, uncached, at most every 10 s.
  if (!f && Date.now() - pkgFilesAt > 10000) {
    try { files = await pkgFiles(true); f = files[name.replace(/\?.*$/, '')]; } catch (_) {}
  }
  if (!f) return new Response(`${name}: not in the package index`, { status: 404 });
  let last = null;
  for (const m of PKG_CFG.mirrors) {
    if (!f[m]) continue;
    try { const r = await fetchArt(f[m]); if (r.ok) return r; last = r; } catch (e) { last = e; }
    post(`[host] ${name}: the ${m} mirror failed (${last && (last.status || last.message || last)}), trying the next one\n`, 2);
  }
  if (last instanceof Response) return last;
  throw last || new Error(`${name}: on no mirror in ${PKG_CFG.mirrors.join(', ')}`);
}
async function fetchArt(url) {
  if (typeof url === 'string' && url.startsWith('pkg:')) return fetchPkg(url.slice(4));
  let c = null, abs = null;
  try {
    if (typeof caches !== 'undefined' && /[?&]v=/.test(url) && !/^blob:/.test(url)) {
      abs = new URL(url, self.location.href).href;
      c = await caches.open(ASSET_CACHE);
      const hit = await c.match(abs);
      if (hit) return hit;
    }
  } catch (_) { c = null; }
  const resp = await fetch(url);
  if (c && resp && resp.status === 200) {
    try {
      const copy = resp.clone();
      c.put(abs, copy).then(async () => {
        const base = abs.replace(/\?.*$/, '');
        for (const req of await c.keys()) if (req.url !== abs && req.url.replace(/\?.*$/, '') === base) c.delete(req);
      }).catch(() => {});
    } catch (_) {}
  }
  return resp;
}
// In two steps, so that a boot can fetch its bundles at the same time and install them in order:
// tarFetch(url, prefix) -> a function that installs it.
async function loadTar(url, prefix, onPath) { (await tarFetch(url, prefix))(onPath); }
// A boot unpacks its bundles one after the other (they still download together): Firefox hangs for good
// with about 27 of them open at once, the desktop's number, and all at once is no faster.
let bootUnpack = Promise.resolve();
async function tarFetch(url, prefix, boot) {
  // A bundle this device already unpacked (a package: same sha256 in the index; anything else: same
  // ETag / Last-Modified / length): its plain tar and the list of what it holds are on disk, so
  // nothing is downloaded or unpacked.
  let tag = diskUsable() ? await tarTagPkg(url) : null, ix = null;
  if (tag) { try { ix = await tarIndexGet(url, prefix, tag); } catch (_) {} if (ix) return (onPath) => tarReplay(ix, onPath); }
  let resp = await fetchArt(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
  if (!tag && (tag = tarTag(resp))) {
    try { ix = await tarIndexGet(url, prefix, tag); } catch (_) {}
    if (ix) { try { resp.body.cancel(); } catch (_) {} return (onPath) => tarReplay(ix, onPath); }
  }
  // First time here: unpacked straight into the file on disk, never whole in RAM (2026-12-23: the
  // desktop's bundles were 557 MB of RAM). A disk that is full or refuses: fetched again, into RAM.
  if (tag && diskUsable()) {
    const unpack = () => tarToDisk(resp, url, prefix, tag);
    try { ix = await (boot ? (bootUnpack = bootUnpack.then(unpack, unpack)) : unpack()); } catch (e) { ix = null; post(`[host] ${url}: not kept on disk (${(e && e.message) || e}), unpacked in memory\n`, 2); }
    if (ix) return (onPath) => tarReplay(ix, onPath);
    resp = await fetchArt(url); if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
  }
  const ds = new DecompressionStream('gzip');
  const tar = new Uint8Array(await new Response(resp.body.pipeThrough(ds)).arrayBuffer());
  // The first unpack on a device must not wait for the disk (hashing and writing 55 MB made the
  // first python3 9.1 s instead of 2.4 s): the files start as views into the tar, in RAM, and
  // diskLater moves them to disk behind the program that asked for them.
  if (!diskUsable() || tar.length < BZ_MIN_TAR) return (onPath) => installTar(tar, prefix, onPath);
  return (onPath) => {
    const rec = [];
    installTar(tar, prefix, onPath, null, rec, true);
    // not while programs are starting: the hash and the write share this thread with their syscalls
    const go = () => { if (Date.now() - lastStartAt < DISK_QUIET_MS) { setTimeout(go, 2000); return; } diskLater(tar, url, prefix, tag, rec).catch(() => {}); };
    setTimeout(go, 2000);
  };
}
async function tarTagPkg(url) {
  if (typeof url !== 'string' || !url.startsWith('pkg:') || !PKG_CFG) return null;
  try { const f = (await pkgFiles())[url.slice(4).replace(/\?.*$/, '')]; return f && f.sha256 ? 'sha256:' + f.sha256 : null; } catch (_) { return null; }
}
// gunzip -> a file on disk, then its table of contents read back from there. -> { F, ops } as tarIndexGet's
async function tarToDisk(resp, url, prefix, tag) {
  const dir = await tarIndexDir(); if (!dir) return null;
  const d = new Uint8Array(await crypto.subtle.digest('SHA-1', te.encode(tag + '\n' + url + '\n' + prefix)));
  const name = 't-' + [...d].map((x) => x.toString(16).padStart(2, '0')).join('') + '.bin';
  const put = async () => {
    const had = await tarIndexGet(url, prefix, tag); if (had) { try { resp.body.cancel(); } catch (_) {} return had; }   // another kernel was first
    const h = await (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle();
    const ops = []; let len = 0;
    try {
      h.truncate(0);
      const rd = resp.body.pipeThrough(new DecompressionStream('gzip')).getReader();
      for (;;) { const { done, value } = await rd.read(); if (done) break; for (let o = 0; o < value.length;) { const n = h.write(o ? value.subarray(o) : value, { at: len }); if (!(n > 0)) throw new Error('disk full'); o += n; len += n; } }
      h.flush();
      // what installTar reads of it: headers, a window at a time; the data is skipped
      const win = new Uint8Array(256 << 10); let wo = 0, wl = 0;
      const sub = (a, b) => { b = Math.min(b, len); if (b - a > win.length) { const x = new Uint8Array(b - a); h.read(x, { at: a }); return x; }
        if (a < wo || b > wo + wl) { wo = a; wl = h.read(win, { at: a }); } return win.slice(a - wo, b - wo); };
      installTar({ length: len, subarray: sub }, prefix, null, null, ops, false, true);
    } catch (e) { try { h.truncate(0); } catch (_) {} h.close(); try { await dir.removeEntry(name); } catch (_) {} throw e; }
    h.close();
    if (ops.bad) return null;
    const F = await (await dir.getFileHandle(name)).getFile(); if (F.size !== len) return null;
    await diskHandle(dir, name, F); diskHold(name); bzTars++;
    await tarIndexPut(url, prefix, tag, F, ops);
    if (!diskSwept) { diskSwept = true; diskSweep(dir).catch(() => {}); }
    return { F, ops };
  };
  return navigator.locks && navigator.locks.request ? navigator.locks.request('walios-pkgtar-' + name, put) : put();
}
const diskUsable = () => !LOWMEM && typeof FileReaderSync === 'function' && !!(self.navigator && navigator.storage && navigator.storage.getDirectory && self.crypto && crypto.subtle);
async function diskLater(tar, url, prefix, tag, rec) {
  let back = null; try { back = await diskBacking(tar); } catch (_) {}
  for (const op of rec) {
    if (op[0] !== 'f' || op[3] < BZ_MIN_FILE) continue;
    const nf = files.get(op[1]); if (!nf) continue;
    const d = czPlain(nf);
    if (!d || d.buffer !== tar.buffer) continue;                       // replaced since
    if (back && nf.pkg && !nf.bz && d.byteOffset === op[2] && d.length === op[3] && nf.size === op[3] && nf.mtimeMs === nf.bzT) { nf.bz = { F: back, o: op[2] }; bzReg(back, op[2], op[3], nf); bzOut(nf); }
    else nf.data = d.slice();                                          // written to, or no disk: its own copy, so the tar is not kept for it
  }
  if (back && tag && !rec.bad) tarIndexPut(url, prefix, tag, back, rec).catch(() => {});
  gcNudge();
}
// READ-AHEAD. One FileReaderSync call costs 2-4 ms whatever it reads, so a walk over a package
// tree (find | xargs cat: 1,182 files) took 5.8 s from disk against 0.9 s from RAM. A bundle's
// files lie in the tar in directory order: when a read starts where the last one from the same
// tar ended (or just past it), the read takes a window (256 KB doubling to 4 MB) and every file
// that lies whole inside it comes into RAM with it. A read elsewhere takes only its own file,
// so a program that opens a few scattered files does not pull the tar in.
const bzIdx = new WeakMap(), bzSeq = new WeakMap();   // File -> [{ o, s, f }] by offset; File -> { end, win }
function bzReg(F, o, size, nf) { let a = bzIdx.get(F); if (!a) { a = []; bzIdx.set(F, a); } if (a.length && a[a.length - 1].o > o) a.sorted = false; a.push({ o, s: size, f: nf }); }
const BZ_WIN0 = 256 << 10, BZ_WIN_MAX = 4 << 20, BZ_NEAR = 256 << 10;
let tarReplays = 0;
function tarTag(resp) {
  try { const h = resp.headers, e = h.get('etag') || '', m = h.get('last-modified') || '';
    return (e || m) ? e + '|' + m + '|' + (h.get('content-length') || '') : null; } catch (_) { return null; }
}
async function tarIndexName(url, prefix) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-1', te.encode(url + '\n' + prefix)));
  return 'ix-' + [...d].map((x) => x.toString(16).padStart(2, '0')).join('') + '.json';
}
async function tarIndexDir() {
  if (LOWMEM || typeof FileReaderSync !== 'function' || !self.navigator || !navigator.storage || !navigator.storage.getDirectory || !self.crypto || !crypto.subtle) return null;
  return (await navigator.storage.getDirectory()).getDirectoryHandle('walios-pkgtar', { create: true });
}
async function tarIndexGet(url, prefix, tag) {
  const dir = await tarIndexDir(); if (!dir) return null;
  let ix; try { ix = JSON.parse(await (await (await dir.getFileHandle(await tarIndexName(url, prefix))).getFile()).text()); } catch (_) { return null; }
  if (!ix || ix.v !== 1 || ix.tag !== tag || !Array.isArray(ix.ops)) return null;
  let F; try { F = await (await dir.getFileHandle(ix.tar)).getFile(); } catch (_) { return null; }
  if (F.size !== ix.len) return null;
  await diskHandle(dir, ix.tar, F);
  diskHold(ix.tar); bzTars++;
  return { F, ops: ix.ops };
}
async function tarIndexPut(url, prefix, tag, F, ops) {
  const dir = await tarIndexDir(); if (!dir) return;
  const w = await (await dir.getFileHandle(await tarIndexName(url, prefix), { create: true })).createWritable();
  await w.write(JSON.stringify({ v: 1, tag, tar: F.name, len: F.size, ops })); await w.close();
}
// ops, in the tar's order: ['f', path, offset, size, mode, mtime] | ['d', path, mtime] | ['s', path, target, mtime]
// (lists kept before 2027-01-01 have no times: "now")
function tarReplay(ix, onPath) {
  tarReplays++; const newDirs = new Map();
  for (const op of ix.ops) {
    if (op[0] === 'f') { addFile(op[1], EMPTY_U8, op[4], op[5]); const nf = files.get(op[1]); nf.size = op[3]; nf.pkg = 1; nf.bz = { F: ix.F, o: op[2] }; bzReg(ix.F, op[2], op[3], nf); bzOut(nf); if (onPath) onPath(op[1]); }
    else if (op[0] === 'd') tarDir(op[1], op[2], newDirs);
    else if (op[0] === 's') { if (!files.has(op[1]) && !dirs.has(op[1])) { addFile(op[1], new Uint8Array(0), 0o120777, op[3]); files.get(op[1]).sym = op[2]; } }
  }
  for (const [d, t] of newDirs) dirMtimes.set(d, t);
}
// PACKAGE FILES STAY ON DISK (2026-12-12). A bundle's files were each copied into RAM when the
// bundle was installed: Python's 1,711 files are 54.8 MB, held whether or not a run opens them.
// The plain tar is now written once to the browser's private disk storage (OPFS), named by its
// SHA-1, and a file from it holds only (File, offset): its data is read from disk when first
// asked for (FileReaderSync on a getFile() snapshot: synchronous, takes no lock, the route the
// root image's blob reads use). bzSweep lets the data go again once no program has started for
// BZ_IDLE_MS, unless the file was written to. No OPFS or no FileReaderSync: in RAM as before.
// The store is content-addressed, so kernels share a bundle and never rewrite one in place (a
// rewrite would break another kernel's snapshot); the write itself is under a Web Lock.
const DISK_QUIET_MS = 6000, DISK_CHUNK = 4 << 20, BZ_MIN_TAR = 1 << 20, BZ_MIN_FILE = 4096, BZ_IDLE_MS = 10000, BZ_PART = 1 << 20;
let bzIns = 0, bzOuts = 0, bzTars = 0, bzReads = 0, bzReadMs = 0, bzReadBytes = 0;
async function diskBacking(u8) {
  if (LOWMEM || typeof FileReaderSync !== 'function' || !u8 || u8.length < BZ_MIN_TAR) return null;
  if (!self.navigator || !navigator.storage || !navigator.storage.getDirectory || !self.crypto || !crypto.subtle) return null;
  // hashed and written DISK_CHUNK at a time: digest() and write() each copy what they are given,
  // and with a 40 MB tar handed over whole those copies were most of a 290 MB peak
  const parts = [];
  for (let a = 0; a < u8.length; a += DISK_CHUNK) parts.push(new Uint8Array(await crypto.subtle.digest('SHA-1', u8.subarray(a, Math.min(a + DISK_CHUNK, u8.length)))));
  const all = new Uint8Array(parts.length * 20); parts.forEach((p, i) => all.set(p, i * 20));
  const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('walios-pkgtar', { create: true });
  const name = hex + '-' + u8.length + '.bin';
  const get = async () => { try { const F = await (await dir.getFileHandle(name)).getFile(); return F.size === u8.length ? F : null; } catch (_) { return null; } };
  let F = await get();
  if (!F) {
    const put = async () => { F = await get(); if (F) return;
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      for (let a = 0; a < u8.length; a += DISK_CHUNK) await w.write(u8.subarray(a, Math.min(a + DISK_CHUNK, u8.length)));
      await w.close(); F = await get(); };
    if (navigator.locks && navigator.locks.request) await navigator.locks.request('walios-pkgtar-' + name, put); else await put();
  }
  if (F) { await diskHandle(dir, name, F); bzTars++; diskHold(name); if (!diskSwept) { diskSwept = true; diskSweep(dir).catch(() => {}); } }
  return F;
}
// Old bundles: a kernel holds a shared Web Lock on each stored file it uses, for as long as it
// lives. A stored file older than DISK_KEEP_MS whose lock can be taken exclusively is used by
// no kernel and is removed (once per kernel, in the background).
const DISK_KEEP_MS = 7 * 86400 * 1000;
let diskSwept = false; const diskHeld = new Set();
function diskHold(name) {
  if (diskHeld.has(name) || !navigator.locks || !navigator.locks.request) return;
  diskHeld.add(name);
  try { navigator.locks.request('walios-pkgtar-use-' + name, { mode: 'shared' }, () => new Promise(() => {})).catch(() => {}); } catch (_) {}
}
async function diskSweep(dir) {
  if (!navigator.locks || !navigator.locks.request || !dir.entries) return;
  const now = Date.now(), old = [];
  for await (const [name, h] of dir.entries()) {
    if (h.kind !== 'file' || diskHeld.has(name)) continue;
    try { if (now - (await h.getFile()).lastModified > DISK_KEEP_MS) old.push(name); } catch (_) {}
  }
  for (const name of old) {
    await navigator.locks.request('walios-pkgtar-use-' + name, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
      if (lock && !diskHeld.has(name)) { try { await dir.removeEntry(name); } catch (_) {} }
    });
  }
}
// A read through the File snapshot (FileReaderSync) goes by way of the browser process: 7-17 ms
// each, measured in the kernel (275 reads, 4.7 s). A read-only sync access handle reads the file
// from this thread; any number of kernels may hold one on the same file (Chrome 121+). Where it
// cannot be had, the snapshot read stays.
const diskH = new Map();   // stored name -> handle
async function diskHandle(dir, name, F) {
  let h = diskH.get(name);
  if (!h) { try { h = await (await dir.getFileHandle(name)).createSyncAccessHandle({ mode: 'read-only' }); if (h.getSize() !== F.size) { h.close(); h = null; } } catch (_) { h = null; }
    if (h) diskH.set(name, h); }
  if (h) F.__h = h;
}
const BZ_DATA = { configurable: true, enumerable: true,
  get() { return bzIn(this); },
  set(v) { delete this.bz; Object.defineProperty(this, 'data', { configurable: true, enumerable: true, writable: true, value: v }); } };
function bzIn(f) {
  const b = f.bz; let d;
  try {
    const st = bzSeq.get(b.F) || { end: -1, win: 0 }; bzSeq.set(b.F, st);
    const seq = st.end >= 0 && b.o >= st.end && b.o - st.end <= BZ_NEAR;
    st.win = seq ? Math.min(Math.max(st.win * 2, BZ_WIN0), BZ_WIN_MAX) : 0;
    const end = Math.min(b.F.size, Math.max(b.o + f.bzS, b.o + st.win));
    const tr0 = performance.now();
    let w;
    if (b.F.__h) { w = new Uint8Array(end - b.o); const got = b.F.__h.read(w, { at: b.o }); if (got !== w.length) throw new Error('short read'); }
    else w = new Uint8Array(new FileReaderSync().readAsArrayBuffer(b.F.slice(b.o, end)));
    bzReads++; bzReadMs += performance.now() - tr0; bzReadBytes += w.length;
    if (w.length < f.bzS) throw new Error('short read');
    st.end = b.o + w.length;
    d = w.length === f.bzS ? w : w.slice(0, f.bzS);
    const a = w.length > f.bzS ? bzIdx.get(b.F) : null;
    if (a) {
      if (a.sorted === false) { a.sort((x, y) => x.o - y.o); a.sorted = true; }
      let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].o <= b.o) lo = m + 1; else hi = m; }
      for (let i = lo; i < a.length && a[i].o + a[i].s <= st.end; i++) {
        const e = a[i], g = e.f;
        if (!g.bz || g.bz.F !== b.F || g.bz.o !== e.o || g.bzS !== e.s) continue;
        const ds = Object.getOwnPropertyDescriptor(g, 'data'); if (!ds || 'value' in ds) continue;
        Object.defineProperty(g, 'data', { configurable: true, enumerable: true, writable: true, value: w.slice(e.o - b.o, e.o - b.o + e.s) });
        bzIns++;
      }
    }
  }
  catch (e) { post('[host] package file could not be read back from disk storage: ' + ((e && e.message) || e) + '\n', 2); d = new Uint8Array(f.bzS); }
  Object.defineProperty(f, 'data', { configurable: true, enumerable: true, writable: true, value: d });
  bzIns++;
  return d;
}
// A part of a big package file, straight from the disk. Any read used to bring the whole file into
// RAM: 283 MB for the few pages a browser's program file is asked for. null = read f.data (a small
// file, one already in RAM or written to, or no handle).
function bzPart(f, pos, n) {
  const b = f.bz;
  if (!b || !b.F.__h || f.size <= BZ_PART || f.bzM !== f.mtimeMs || f.bzS !== f.size) return null;
  const d = Object.getOwnPropertyDescriptor(f, 'data'); if (!d || 'value' in d) return null;
  const len = Math.min(n, f.size - pos); if (len <= 0) return EMPTY_U8;
  const w = new Uint8Array(len), t = performance.now();
  try { if (b.F.__h.read(w, { at: b.o + pos }) !== len) return null; } catch (_) { return null; }
  bzReads++; bzReadBytes += len; bzReadMs += performance.now() - t;
  return w;
}
function bzOut(f) { f.bzM = f.mtimeMs; f.bzS = f.size; Object.defineProperty(f, 'data', BZ_DATA); bzOuts++; }
function bzSweep() {
  if (Date.now() - lastStartAt < BZ_IDLE_MS) return;
  for (const f of files.values()) {
    if (!f || !f.bz || f.bzM !== f.mtimeMs || f.bzS !== f.size) continue;
    const d = Object.getOwnPropertyDescriptor(f, 'data');
    if (d && 'value' in d) bzOut(f);
  }
}
// Split out of loadTar so a bundle that arrived by another route can be installed too. (The
// guest is parked in Atomics.wait ON THIS THREAD, so this thread can no longer run its own
// message handler and the fetch half can never happen here -- the host does fetch+gunzip on
// its thread and hands the plain tar bytes over a SAB; the guest parses them with this,
// rather than a second copy of the parser.
// Files keep the time they have in the tar, as tar's do (2027-01-01). With "now" instead, x86-64 Python
// took every .pyc for out of date and compiled each module again at every start: `import pandas` 38 s.
// dry: only record what it holds in rec (tarReplay's operations), install nothing.
// A folder the tar makes gets its time once everything is in it. One that was there keeps "now": going
// back to a time some program has already seen would hide the new files from it (Python's import lists).
function tarDir(p, mt, newDirs) { if (mt && !dirs.has(p)) newDirs.set(p, mt); mkdirp(p); }
function installTar(buf, prefix, onPath, back, rec, view, dry) {
  // ustar, plus the long-path forms GNU tar and pax writers use for paths over 100 bytes:
  // GNU 'L'/'K' (the next entry's name / link target in this entry's data) and pax 'x'
  // (path=, linkpath=, size= records for the next entry). Before this, a long path was cut
  // to its first 100 bytes -- or the 'L' entry itself was dropped and the file landed under
  // the truncated name (a boost header in CoolProp's tarball, 12-05). 'g' (pax global) is
  // ignored; '1' (hard link) gets a copy of the target's data; '7' is a regular file.
  const str = (a, b) => td.decode(hdr.subarray(a, b)).replace(/\0.*$/s, '');
  let off = 0, hdr, longName = null, longLink = null, paxSize = -1, paxTime = 0; const newDirs = new Map();
  while (off + 512 <= buf.length) {
    hdr = buf.subarray(off, off + 512);
    if (hdr.every(b => b === 0)) break;
    let name = str(0, 100);
    const magic = td.decode(hdr.subarray(257, 263));
    const pfx = magic === 'ustar\0' ? str(345, 500) : '';   // GNU format keeps atime/ctime there, not a prefix
    if (pfx) name = pfx + '/' + name;
    let size = parseInt(td.decode(hdr.subarray(124, 136)).replace(/\0.*$/s, '').trim(), 8) || 0;
    const tmode = parseInt(td.decode(hdr.subarray(100, 108)).trim(), 8) || 0o644; // preserve perms (sshd checks host-key 0600)
    const type = String.fromCharCode(hdr[156] || 48);
    let link = str(157, 257), mt = (parseInt(td.decode(hdr.subarray(136, 148)).replace(/\0.*$/s, '').trim(), 8) || 0) * 1000;   // 0: none given
    off += 512;
    if (type === 'L' || type === 'K') {
      const v = td.decode(buf.subarray(off, off + size)).replace(/\0.*$/s, '');
      if (type === 'L') longName = v; else longLink = v;
      off += Math.ceil(size / 512) * 512; continue;
    }
    if (type === 'x' || type === 'g') {
      if (type === 'x') {
        const rec = buf.subarray(off, off + size); let i = 0;
        while (i < rec.length) {                      // "<len> key=value\n", len counts the whole record
          const sp = rec.indexOf(32, i); if (sp < 0) break;
          const len = parseInt(td.decode(rec.subarray(i, sp)), 10); if (!(len > 0)) break;
          const kv = td.decode(rec.subarray(sp + 1, i + len - 1)), eq = kv.indexOf('=');
          const k = kv.slice(0, eq), v = kv.slice(eq + 1);
          if (k === 'path') longName = v; else if (k === 'linkpath') longLink = v; else if (k === 'size') paxSize = parseInt(v, 10); else if (k === 'mtime') paxTime = parseFloat(v) * 1000 || 0;
          i += len;
        }
      }
      off += Math.ceil(size / 512) * 512; continue;
    }
    if (longName !== null) { name = longName; longName = null; }
    if (longLink !== null) { link = longLink; longLink = null; }
    if (paxSize >= 0) { size = paxSize; paxSize = -1; }
    if (paxTime) { mt = paxTime; paxTime = 0; }
    if (dry) {
      const fp = norm(prefix + '/' + name, '/');
      if (type === '0' || type === '\0' || type === '7') { const op = ['f', fp, off, size, 0o100000 | (tmode & 0o7777), mt]; rec.push(op); (rec.byPath ||= new Map()).set(fp, op); }
      else if (type === '5') rec.push(['d', fp, mt]);
      else if (type === '2') rec.push(['s', fp, link, mt]);
      else if (type === '1') { const t = rec.byPath && rec.byPath.get(norm(prefix + '/' + link, '/')); if (t) { const op = ['f', fp, t[2], t[3], t[4], t[5]]; rec.push(op); rec.byPath.set(fp, op); } else rec.bad = true; }   // a hard link: the same bytes again
      off += Math.ceil(size / 512) * 512; continue;
    }
    if (type === '0' || type === '\0' || type === '7') { const fp = norm(prefix + '/' + name, '/'); if (view && size >= BZ_MIN_FILE) { addFile(fp, buf.subarray(off, off + size), 0o100000 | (tmode & 0o7777), mt); const nf = files.get(fp); nf.pkg = 1; nf.bzT = nf.mtimeMs; }
      else { addFile(fp, buf.slice(off, off + size), 0o100000 | (tmode & 0o7777), mt); files.get(fp).pkg = 1; }
      if (rec) rec.push(['f', fp, off, size, 0o100000 | (tmode & 0o7777), mt]);
      if (onPath) onPath(fp); }
    else if (type === '5') { const dp = norm(prefix + '/' + name, '/'); tarDir(dp, mt, newDirs); if (rec) rec.push(['d', dp, mt]); }
    else if (type === '2') {
      const lp = norm(prefix + '/' + name, '/');
      if (!files.has(lp) && !dirs.has(lp)) { addFile(lp, new Uint8Array(0), 0o120777, mt); files.get(lp).sym = link; }
      if (rec) rec.push(['s', lp, link, mt]);
    } else if (type === '1') {
      if (rec) rec.bad = true;   // a hard link: not worth replaying, this bundle is unpacked each time
      const fp = norm(prefix + '/' + name, '/'), src = files.get(norm(prefix + '/' + link, '/'));
      if (src && src.data) { addFile(fp, src.data.slice(), src.mode, src.mtimeMs); if (onPath) onPath(fp); }
    }
    off += Math.ceil(size / 512) * 512;
  }
  for (const [d, t] of newDirs) dirMtimes.set(d, t);
}
// ---- per-conversation VM state (kept by the host) ----
// A conversation's kernel is dropped after its idle timeout, and everything it held in RAM
// went with it: /tmp, a `make install` into /usr/local, /opt, packages added with `apk add`.
// The host asks for this snapshot after runs, stores it locally (IndexedDB, never synced) and
// hands it back as an extra boot tar of the conversation's NEXT kernel, so the VM carries on.
// Only RAM files: OPFS-backed ones (f.br) are the workspace and already persist. Regular
// files, symlinks and directories; anything else (fifos, sockets, devices) is skipped.
function vmSnapshot(roots, max) {
  const parts = []; let bytes = 0, nfiles = 0, skipped = 0, tooBig = false;
  const oct = (n, w) => n.toString(8).padStart(w - 1, '0') + '\0';
  const header = (name, size, mode, type, link, mtime) => {
    let nm = name, pfx = '', pre = [];
    if (te.encode(nm).length > 100) {             // ustar: split into prefix (155) + name (100) at a '/'
      let cut = -1;
      for (let i = nm.indexOf('/'); i > 0; i = nm.indexOf('/', i + 1)) { if (i <= 155 && te.encode(nm.slice(i + 1)).length <= 100) { cut = i; break; } }
      if (cut >= 0) { pfx = nm.slice(0, cut); nm = nm.slice(cut + 1); }
      else { pre.push(gnuLong('L', name)); nm = te.encode(name).subarray(0, 100); }   // no split fits: a GNU long-name entry first (installTar reads it)
    }
    if (link && te.encode(link).length > 100) pre.push(gnuLong('K', link));
    const h = new Uint8Array(512);
    const put = (str, off, len) => { const b = typeof str === 'string' ? te.encode(str) : str; h.set(b.subarray(0, len), off); };
    put(nm, 0, 100); put(oct(mode & 0o7777, 8), 100, 8); put(oct(0, 8), 108, 8); put(oct(0, 8), 116, 8);
    put(oct(size, 12), 124, 12); put(oct(Math.floor((mtime || Date.now()) / 1000), 12), 136, 12);
    h.fill(32, 148, 156); h[156] = type.charCodeAt(0); if (link) put(link, 157, 100);
    put('ustar\0', 257, 6); put('00', 263, 2); if (pfx) put(pfx, 345, 155);
    let sum = 0; for (let i = 0; i < 512; i++) sum += h[i];
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    if (!pre.length) return h;
    const all = new Uint8Array(pre.reduce((n, b) => n + b.length, 512)); let o = 0;
    for (const b of pre) { all.set(b, o); o += b.length; }
    all.set(h, o); return all;
  };
  // GNU 'L' (long name) / 'K' (long link target): a ././@LongLink entry whose data is the string
  const gnuLong = (type, s) => {
    const d = te.encode(s + '\0'), blocks = Math.ceil(d.length / 512);
    const out = header('././@LongLink', d.length, 0o644, type, '', 0);
    const all = new Uint8Array(512 + blocks * 512); all.set(out); all.set(d, 512); return all;
  };
  const add = (h, data) => {
    if (!h) { skipped++; return; }
    parts.push(h); bytes += h.length;
    if (data && data.length) { parts.push(data); const pad = (512 - (data.length % 512)) % 512; if (pad) parts.push(new Uint8Array(pad)); bytes += data.length + pad; }
  };
  const walk = (dir) => {
    if (tooBig) return;
    const kids = dirs.get(dir); if (!kids) return;
    if (dir !== '/') add(header(dir.slice(1) + '/', 0, 0o755, '5', '', dirMtimes.get(dir)));
    for (const n of [...kids].sort()) {
      if (tooBig) return;
      const p = dir === '/' ? '/' + n : dir + '/' + n;
      if (dirs.has(p)) { walk(p); continue; }
      addFile(p);
    }
  };
  const addFile = (p) => {
    const f0 = files.get(p);
    if (!f0 || f0.br !== undefined || f0.brId) return;      // OPFS-backed: the workspace, already persistent
    const type = f0.mode & 0o170000;
    if (type === 0o120000) { add(header(p.slice(1), 0, 0o777, '2', String(f0.sym || ''), f0.mtimeMs)); nfiles++; }
    else if (type === 0o100000 && f0.data) {
      const data = f0.data.subarray(0, f0.size);
      if (bytes + data.length > max) { tooBig = true; return; }
      add(header(p.slice(1), data.length, f0.mode, '0', '', f0.mtimeMs), data); nfiles++;
    } else skipped++;
  };
  // A root may be a single file (a Python extension installed beside its dist-info, e.g.
  // site-packages/ahocorasick.*.so): its parent folders first, then the file. It used to be
  // skipped, and the kept port came back without its module.
  for (const r of roots) {
    if (tooBig) break;
    const rp = norm(r, '/');
    if (dirs.has(rp)) { walk(rp); continue; }
    if (!files.has(rp)) continue;
    const segs = rp.split('/').filter(Boolean); let d = '';
    for (let i = 0; i < segs.length - 1; i++) { d += '/' + segs[i]; add(header(d.slice(1) + '/', 0, 0o755, '5', '', dirMtimes.get(d))); }
    addFile(rp);
  }
  if (tooBig) return { tooBig: true, bytes };
  parts.push(new Uint8Array(1024)); bytes += 1024;
  const buf = new Uint8Array(bytes); let o = 0; for (const x of parts) { buf.set(x, o); o += x.length; }
  return { buf, files: nfiles, skipped, bytes };
}
// ---- lazy OPFS mount (the riscv-vm ?p9lazy model): a sibling opfs-worker
// (spawned by the page, SAB set via the 'opfs-sab' message) owns every OPFS
// handle. We fault a directory's LISTING in on first touch of any path under
// it, and open a per-file handle only when the file is actually read/written â€”
// so mount cost is O(1) and untouched files hold no exclusive locks. ----
// opfsAlso: more folders of the same bridge, outside its scope (run message opfsAlso: [[path, bridge rel]],
// e.g. [['/root/shared', 'shared']] beside a disk image at /root).
let opfsAlso = [];
let opfsSab = null, opfsMount = null, opfsBr = null, opfsDead = false;   // opfsDead: the bridge never answered; every op is EIO
const opfsListWarned = new Set();   // directories whose failed listing was already reported (a failure is retried, the warning is not)
// dir -> when its OPFS listing was last merged into the VFS. A listing used to be taken
// ONCE per kernel lifetime, and a kernel lives across runs (the tool reuses it) or for a
// whole terminal session -- so a file another kernel created (the terminal vs the tool vs
// another conversation) or the Dropbox sync pulled was invisible here until this kernel
// died, and a size it changed was read back stale. Listings now expire; opfsLoadDir
// reconciles the cached entries against the fresh listing (see there).
const opfsLoaded = new Map();
const OPFS_LIST_TTL = 1500;
const OPFS_ENUM_FRESH = 300;   // ms: getdents takes a listing this recent as it is (see there)

// The host app's OWN folder on the OPFS bridge (host-cfg appDir, e.g. the app's
// config/conversations/memory/secrets): the application's data, not the shell's. Deleting
// it costs the user that data -- and a cloud sync carries the deletion on. A model asked to
// "clone the repo" of an app of the same name ran `rm -rf` on that folder and wiped it; a
// warning in the tool description did not stop it, so this is a real gate.
//
// Deletion only. Reading and writing there stay allowed, and an INTERNAL rename inside
// the folder is a legitimate edit -- what is refused is removing the data: unlink, rmdir,
// and a rename that moves a protected path OUT of it (which a sync would then see as a
// deletion). Escape hatch for a deliberate wipe: touch <mount>/.allow-<appDir>-delete first
// (a sentinel FILE, not an env var -- busybox runs `rm` as an in-process applet, so a
// `VAR=1 rm` prefix reaches no new process env and an env-based override does not work).
// No appDir (the default): nothing is protected.
let APP_DIR = '', STORE_DIRS = [];
const inAppDir = (rel) => (!!APP_DIR && (rel === APP_DIR || rel.startsWith(APP_DIR + '/'))) || STORE_DIRS.some((d) => rel === d || rel.startsWith(d + '/'));
// {t:'host-cfg', appDir, storeDirs, privateDirs}: a host's settings, sent before its first run or fsop.
// storeDirs: more of the app's own folders on the bridge (['app-archive']), protected as appDir is.
// privateDirs: guest folders ('/root/app/keys') whose OPFS-backed files are private like
// ~/.ssh's: mode 0600 unless the guest set one (opfsGuessMode), so ssh takes a key kept there.
function hostCfg(m) {
  if (typeof m.appDir === 'string') APP_DIR = m.appDir.replace(/^\/+|\/+$/g, '');
  if (Array.isArray(m.storeDirs)) STORE_DIRS = m.storeDirs.map((d) => String(d).replace(/^\/+|\/+$/g, '')).filter(Boolean);
  if (Array.isArray(m.privateDirs)) PRIVATE_DIRS = m.privateDirs.map((d) => norm(String(d), '/')).filter((d) => d !== '/');
}
// The OPFS folder the bridge shows at the mount ('opfs-sab' scope; '' = the OPFS root). A host
// that mounts its app folder itself (scope = appDir, e.g. a disk-image layout with the bridge at
// /root/<appDir>) has the whole mount protected: the mount-relative path alone has no appDir in it.
let opfsScope = '';
function isAppPath(p) {
  if (!inOpfs(p)) return false;
  const rel = opfsRel(p);
  if (opfsAlsoOf(p)) return inAppDir(rel);
  return inAppDir(rel) || (!!opfsScope && inAppDir(rel ? opfsScope + '/' + rel : opfsScope));
}
// The override file: in the mount, or beside it when the mount is the app folder itself (a
// host mounts <appDir> at /root/<appDir>: /root/.allow-<appDir>-delete is where it says it is).
function allowFiles() {
  const name = '/.allow-' + APP_DIR + '-delete', parent = opfsMount.slice(0, opfsMount.lastIndexOf('/'));
  return opfsScope && inAppDir(opfsScope) && parent ? [parent + name, opfsMount + name] : [opfsMount + name];
}
let protectedWarned = false;
function protectedDelete(S, p) {
  if (!isAppPath(p)) return false;
  if (allowFiles().some((f) => files.has(f))) return false;   // sentinel override
  if (!protectedWarned) {
    protectedWarned = true;
    post('walios: refusing to delete ' + p + " - that is the app's own data, not scratch space."
         + ' If you really mean it: touch ' + allowFiles()[0] + ' first.\n', 2);
  }
  return true;
}
const OFS = { READDIR: 1, OPEN: 2, READ: 3, WRITE: 4, TRUNC: 5, CLOSE: 6, UNLINK: 7, MKDIR: 8, RMDIR: 9, RENAME: 10, RELEASE: 11, SETMODE: 12, FSYNC: 13, SYMLINK: 14, RENAMEDIR: 15, STAT: 16, LOCK: 17, UNLOCK: 18, SETMTIME: 19, LINK: 20, SETOWNER: 21, APPEND: 22 };
// 64-bit offsets/sizes over the bridges' Int32 slots (see opfs-worker finishNow): hi32 of an
// argument rides alongside it, a size answer's high word comes back as auxh.
const hi32 = (v) => (typeof v === 'number' && v >= 2147483648) ? Math.floor(v / 4294967296) : 0;
const auxBig = (r) => r.auxh ? (r.aux >>> 0) + r.auxh * 4294967296 : r.aux;
// ---- /root in a disk image -----------------------------------------------------------------
// The run message's `disk` (e.g. '/root') is a mount whose files live in this kernel's RAM
// filesystem and are kept in one OPFS image (folder m.diskStore, default '.walios-image', at
// the OPFS root), shared by every kernel of this origin: other conversations, other tabs.
// The OPFS bridge mount (m.opfs, e.g. /root/<app>: the app's own files) stays inside it and
// is never saved in the image.
// Image: two files a.img / b.img, each a 64-byte header (magic, version, generation, valid)
// plus records (DIR, FILE, META, SYM, DEL, MOVE), each with its length and a CRC32. The valid
// file with the higher generation is the image; the other is the next compaction target.
// Sharing: the image is only opened inside a Web Lock, for one sync at a time. A sync
//  1. encodes what this kernel changed since its last sync (a scan of the mount against the
//     saved state: new, changed, renamed, removed entries),
//  2. replays what other kernels appended since this kernel last looked (or the whole image,
//     when another kernel compacted it),
//  3. replays its own records again if others' were applied (so a path both changed ends as
//     this kernel's, the order of the log), then appends them, flushes, and closes the image.
// A file another kernel changed is updated in place, so an open descriptor sees the new bytes.
// When: before every run (catch up), at the end of every run, every DSK_TICK_MS during a run, when a
// program waits for the terminal again after an Enter (dskPrompt: the command is done),
// on fsync / fdatasync / sync / syncfs of a mount file, and around a host file operation.
// A crash loses at most the unsynced tail; a torn record is dropped at load.
const DSK_HDR = 64, DSK_MAGIC = 0x4b534457 /* 'WDSK' */, DSK_TICK_MS = 2000;
const DSK_T = { DIR: 1, FILE: 2, META: 3, SYM: 4, DEL: 5, MOVE: 6, APPEND: 7 };
// APPEND: bytes added at the end of a file. A file this kernel only appended to since its last
// pass (f.dskAO, f.dskBase = its size then) is saved as its new tail, not whole: two kernels
// appending to one log at once both keep their lines (a whole-file FILE record would let the
// last pass win). Replayed from another kernel, the tail goes in before this kernel's own
// unsaved tail, which is where the image will have it once this kernel's APPEND follows.
let dsk = null;
// A chat's kernel (m.diskPrefix: its folder, workspace-relative) sees only that folder as
// /root, as the OPFS bridge's folder scope did: image paths are workspace paths under the
// mount (the whole workspace), kernel paths are the chat's view. The home's dotfolders
// (DSK_HOME) stay the workspace root's in every view. Entries outside the folder are kept
// aside (dsk.hidden: image path -> {k:'d', m} | {k:'f'|'s', f}) so a move into the folder
// still has its bytes and a compaction by this kernel keeps them.
// m.diskWritable (multi-folder chats): the whole workspace is visible, but only changes
// inside those folders are saved; others stay in this kernel's RAM (refused, reported).
const DSK_HOME = ['.ssh'];
const dskHomeRel = (r) => DSK_HOME.some((h) => r === h || r.startsWith(h + '/'));
// Image paths are absolute: every record names a path under the image root (dsk.iroot), which
// is the mount, except in a kernel that mounts the image elsewhere (m.diskAs: an rclone chat
// shows the workspace's ~/.ssh from /.sphome while its records stay /root/.ssh, as every other
// kernel names them).
function dskRelOf(p) { return p === dsk.mount ? '' : p.startsWith(dsk.under) ? p.slice(dsk.under.length) : null; }   // kernel path -> rel
function dskIRel(ip) { return ip === dsk.iroot ? '' : ip.startsWith(dsk.iunder) ? ip.slice(dsk.iunder.length) : null; }   // image path -> rel
const dskK = (r) => r ? dsk.under + r : dsk.mount, dskI = (r) => r ? dsk.iunder + r : dsk.iroot;
function dskIn(ip) {   // image path -> this kernel's path, or null (outside its folder)
  const r = dskIRel(ip); if (r === null) return null;
  if (!dsk.prefix || dskHomeRel(r)) return dskK(r);
  const P = dsk.prefix;
  if (r === P) return dsk.mount;
  if (!r.startsWith(P + '/')) return null;
  const k = r.slice(P.length + 1);
  return dskHomeRel(k) ? null : dsk.under + k;   // <folder>/.ssh is shadowed by the home's
}
function dskOut(kp) {   // this kernel's path -> image path
  const r = dskRelOf(kp); if (r === null) return kp;
  if (!dsk.prefix || dskHomeRel(r)) return dskI(r);
  return dsk.iunder + dsk.prefix + (r ? '/' + r : '');
}
function dskMayWrite(ip) {
  if (!dsk.writable) return true;
  const r = dskIRel(ip); if (r === null) return false;
  return dsk.writable.some((w) => r === w || r.startsWith(w + '/'));
}
const dskCrcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function dskCrcU(c, u8, a, b) { for (let i = a; i < b; i++) c = dskCrcT[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return c; }   // running (start 0xffffffff, finish ^ 0xffffffff)
function dskCrc(u8, a, b) { return (dskCrcU(0xffffffff, u8, a, b) ^ 0xffffffff) >>> 0; }
// ---- contents on demand (shared image handles) ----
// Where the browser lets several workers hold one file's sync access handle at once
// (createSyncAccessHandle({mode:'readwrite-unsafe'}): Chromium), every kernel keeps both image
// files open for its whole life, holds the Web Lock only for a pass, and keeps NO file contents
// in RAM: a file replayed from the image is its extents in the active image file (f.lz.x, [[offset,
// length], ...]); read() reads those ranges straight from the handle (measured: 6 us per 4 KB read,
// against 2-8 ms to open a plain OPFS file). f.lzOut marks a file whose bytes are not in RAM; its
// f.data is an accessor that reads them (a fresh copy each time, nothing kept). A write brings the
// file into RAM (dskLzIn); once a pass has saved it, f.lz points at the saved bytes again and the
// file is "resident": its RAM copy may be dropped (dskEvict) when resident files pass the budget
// (dsk.resMax). A resident file's copy is valid while f.lz.dv === f.dv (no write since).
// An append to such a file (a log) does not read it in: the new bytes wait in f.lzT ({ b, n }),
// right after the extents, until a pass saves them as one more extent.
// Elsewhere (Safari, Firefox: exclusive handles only) the image works as before: contents in RAM.
let dskLzN = 'a.img';   // the image file being replayed (the extents' file)
function dskLzH(f) { const s = dsk && dsk.sh; return s ? (f.lz.n === 'b.img' ? s.hb : s.ha) : null; }
function dskLzLen(lz) { let n = 0; for (const e of lz.x) n += e[1]; return n; }
// (one descriptor for every such file: per-file get/set closures were ~10% of a kernel's heap)
const DSK_LZ_DATA = { configurable: true, enumerable: true, get() { return dskLzGet(this); },
  set(v) { dskLzDrop(this); Object.defineProperty(this, 'data', { configurable: true, enumerable: true, writable: true, value: v }); } };
function dskLzOut(f, x, size) {   // f's bytes are the extents x (of dskLzN); none in RAM
  if (dsk.res) dsk.res.delete(f);
  pagesDrop(f.pages); delete f.pages; delete f.lzT; f.size = size; f.lz = { x, n: dskLzN, dv: f.dv | 0 }; f.lzOut = true;
  Object.defineProperty(f, 'data', DSK_LZ_DATA);
}
function dskLzDrop(f) { delete f.lz; delete f.lzOut; delete f.lzT; if (dsk && dsk.res) dsk.res.delete(f); }
function dskLzAppend(f, bytes) {   // true: taken as tail bytes
  const t = f.lzT;
  if (dskLzLen(f.lz) + (t ? t.n : 0) !== f.size) return false;   // (a file grown by truncate: its zeros are neither)
  if (!t) f.lzT = { b: new Uint8Array(Math.max(4096, bytes.length * 2)), n: 0 };
  const T = f.lzT;
  if (T.n + bytes.length > T.b.length) { const nb = new Uint8Array(Math.max(T.n + bytes.length, T.b.length * 2)); nb.set(T.b.subarray(0, T.n)); T.b = nb; }
  T.b.set(bytes, T.n); T.n += bytes.length; f.size += bytes.length;
  return true;
}
// Read-ahead: programs read in small pieces (grep: four reads per 4 KB file, tar: 512 bytes), and
// every piece would be its own read of the image. A file up to DSK_RA_SMALL is read whole on its
// first read; a bigger one read sequentially gets DSK_RA ahead. The last DSK_RA_N blocks are kept
// (dskRa: f -> { dv, lz, s, e, b }), valid while the file has neither been written (dv) nor
// pointed elsewhere (lz); a hit hands out a copy.
const DSK_RA_SMALL = 64 << 10, DSK_RA = 256 << 10, DSK_RA_N = 32, dskRa = new Map();
function dskLzRead(f, pos, n) {
  fileIoError = 0;
  const end = Math.min(pos + n, f.size); if (end <= pos) return new Uint8Array(0);
  if (f.lzT) return dskLzRaw(f, pos, end);   // being appended to: straight
  const c = dskRa.get(f), ok = c && c.dv === (f.dv | 0) && c.lz === f.lz;
  if (ok && c.b && pos >= c.s && end <= c.s + c.b.length) { dskRa.delete(f); dskRa.set(f, c); if (dsk.st) dsk.st.raHits++; return c.b.slice(pos - c.s, end - c.s); }
  let s0 = pos, e0 = end;
  if (f.size <= DSK_RA_SMALL) { s0 = 0; e0 = f.size; }
  else if (ok && pos === c.e) e0 = Math.min(f.size, Math.max(end, pos + DSK_RA));   // sequential
  const out = dskLzRaw(f, s0, e0);
  if (out.length !== e0 - s0) return out;   // failed
  dskRa.delete(f); dskRa.set(f, { dv: f.dv | 0, lz: f.lz, s: s0, e: end, b: e0 - s0 > end - pos ? out : null });
  if (dskRa.size > DSK_RA_N) dskRa.delete(dskRa.keys().next().value);
  return e0 - s0 > end - pos ? out.slice(pos - s0, end - s0) : out;
}
// The image window: files written together sit together in the image, so a tree walk (grep -r,
// cat, a build reading its sources) reads the image nearly in order. A read that starts close
// after the previous one fills a DSK_IW window from there in one read; the next files come out
// of it. Only bytes below dsk.end (complete records, which never change until a compaction
// empties the file) go in, and the window belongs to one file and generation.
const DSK_IW = 512 << 10, DSK_IW_GAP = 64 << 10;
let dskIw = null, dskIwLast = -1, dskIwBuf = null;   // { n, gen, s, b } ; the end of the last image read
function dskImgRead(h, n, dst, at) {
  const len = dst.length;
  const w = dskIw;
  if (w && w.n === n && w.gen === dsk.gen && at >= w.s && at + len <= w.s + w.b.length) { dst.set(w.b.subarray(at - w.s, at - w.s + len)); dskIwLast = at + len; dsk.st.iwHits++; return; }
  if (n === dsk.name && len < DSK_IW && dskIwLast >= 0 && at >= dskIwLast && at - dskIwLast <= DSK_IW_GAP && at + len <= dsk.end) {
    const wl = Math.min(DSK_IW, dsk.end - at), b = (dskIwBuf ||= new Uint8Array(DSK_IW)).subarray(0, wl);
    if (h.read(b, { at }) === wl) { dskIw = { n, gen: dsk.gen, s: at, b }; dst.set(b.subarray(0, len)); dskIwLast = at + len; dsk.st.iwFills++; return; }
    dskIw = null;
  }
  const got = h.read(dst, { at }); dskIwLast = at + len;
  if (got !== len) throw new Error(`EIO: short read from the disk image (${got} of ${len} bytes at ${at})`);
}
// Blob reads: browsers without shared handles (Firefox, Safari -- every iPhone browser) cannot
// keep a sync access handle open in every kernel, but any worker can read a File taken from the
// image file (getFile(): no lock), synchronously with FileReaderSync. The log is append-only, so
// every extent this kernel knows lies inside the File taken at the end of its last pass. Reads go
// by 256 KB blocks of the image file into a bounded cache (shared by all of this kernel's
// files: bulk work costs a few blob reads, not one per file); bytes past the verified end of the
// active file are never cached (another kernel may still cut them as a torn tail). A File that
// stopped being readable (Chromium and WebKit invalidate a File once its file is modified) or
// that ends before the range is served by a helper worker -- await getFile() + slice() -- while
// the kernel waits on Atomics, and a new File is taken after it. While this kernel holds the
// lock (and so the exclusive handles) it reads through them instead.
const DSK_BLK = 256 << 10;
const dskLazy = () => !!(dsk && (dsk.shared || dsk.blob));
function dskBlobRead(n, dst, at) {
  let o = 0;
  while (o < dst.length) {
    const p = at + o, bi = Math.floor(p / DSK_BLK), off = p - bi * DSK_BLK, need = Math.min(DSK_BLK, off + dst.length - o);
    const b = dskBlk(n, bi, need);
    if (b.length < need) throw new Error('image read past its end');
    dst.set(b.subarray(off, need), o); o += need - off;
  }
}
function dskBlk(n, bi, need) {
  if (dsk.bgen !== dsk.gen) { dsk.bblk.clear(); dsk.bblkB = 0; dsk.bgen = dsk.gen; }
  const key = n + ':' + bi, c = dsk.bblk.get(key);
  if (c && c.length >= need) { dsk.bblk.delete(key); dsk.bblk.set(key, c); dsk.st.blobHits++; return c; }
  const s = bi * DSK_BLK, lim = n === dsk.name ? dsk.end : Infinity, e = Math.min(s + DSK_BLK, lim);
  if (e < s + need) return new Uint8Array(0);
  const b = dskBlobFetch(n, s, e);
  if (c) { dsk.bblk.delete(key); dsk.bblkB -= c.length; }
  dsk.bblk.set(key, b); dsk.bblkB += b.length;
  const cap = Math.max(4 << 20, dsk.resMax >> 1);
  for (const [k, v] of dsk.bblk) { if (dsk.bblkB <= cap) break; dsk.bblk.delete(k); dsk.bblkB -= v.length; }
  return b;
}
function dskBlobFetch(n, s, e) {   // bytes [s, e) of image file n (fewer only at its end)
  const F = dsk.bfile[n];
  dsk.st.blobReads++;
  if (F && e <= F.size) { try { return new Uint8Array(new FileReaderSync().readAsArrayBuffer(F.slice(s, e))); } catch (_) {} }
  return dskBlobHelp(n, s, e);
}
// (the helper is started ahead, after a pass: Chromium starts a nested worker through its parent's
// thread, which would be blocked on Atomics)
let dskHelp = null;
function dskHelpStart() {
  if (dskHelp) return dskHelp.ready;
  const src = 'onmessage = async (ev) => { if (ev.data === "ping") { postMessage("pong"); return; } const { sab, store, n, s, e } = ev.data; const i32 = new Int32Array(sab, 0, 2);' +
      ' try { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(store); const f = await (await d.getFileHandle(n)).getFile();' +
      ' const b = new Uint8Array(await f.slice(s, e).arrayBuffer()); new Uint8Array(sab, 8, b.length).set(b); i32[1] = b.length; } catch (err) { i32[1] = -1; }' +
      ' Atomics.store(i32, 0, 1); Atomics.notify(i32, 0); };';
  const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  dskHelp = { w, sab: null, up: false, ready: new Promise((res) => { w.onmessage = () => { dskHelp.up = true; res(); }; w.postMessage('ping'); }) };
  return dskHelp.ready;
}
function dskBlobHelp(n, s, e) {
  if (!dskHelp || !dskHelp.up) { dskHelpStart(); throw new Error('image read: helper not up yet'); }
  const len = e - s;
  if (!dskHelp.sab || dskHelp.sab.byteLength < 8 + len) dskHelp.sab = new SharedArrayBuffer(8 + Math.max(len, DSK_BLK));
  const i32 = new Int32Array(dskHelp.sab, 0, 2); Atomics.store(i32, 0, 0);
  dskHelp.w.postMessage({ sab: dskHelp.sab, store: dsk.store, n, s, e });
  if (Atomics.wait(i32, 0, 0, 15000) === 'timed-out') throw new Error('image read timed out');
  const got = i32[1];
  if (got < 0) throw new Error('image read failed');
  dsk.st.blobHelp++; dskBlobTakeSoon();
  return new Uint8Array(dskHelp.sab, 8, got).slice();
}
async function dskBlobTake() {
  if (!dsk || !dsk.blob) return;
  const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(dsk.store, { create: true });
  const [fa, fb] = await Promise.all(['a.img', 'b.img'].map(async (n) => (await d.getFileHandle(n, { create: true })).getFile()));
  dsk.bfile = { 'a.img': fa, 'b.img': fb };
  await Promise.race([dskHelpStart(), new Promise((r) => setTimeout(r, 3000))]);
}
let dskTakeP = null;
function dskBlobTakeSoon() { if (!dskTakeP) dskTakeP = dskBlobTake().catch(() => {}).finally(() => { dskTakeP = null; }); }
function dskLzRaw(f, pos, end) {
  const t0 = performance.now();
  const out = new Uint8Array(end - pos), h = dskLzH(f);
  if (!h && !dsk.blob) { fileIoError = E.IO; return new Uint8Array(0); }
  try {
    let o = 0;   // file offset of the extent
    for (const [at, len] of f.lz.x) {
      if (o >= end) break;
      const a = Math.max(pos, o), b = Math.min(end, o + len);
      if (b > a) { if (h) dskImgRead(h, f.lz.n, out.subarray(a - pos, b - pos), at + (a - o)); else dskBlobRead(f.lz.n, out.subarray(a - pos, b - pos), at + (a - o)); }
      o += len;
    }
    const T = f.lzT;   // the unsaved tail, right after the extents
    if (T) { const a = Math.max(pos, o), b = Math.min(end, o + T.n); if (b > a) out.set(T.b.subarray(a - o, b - o), a - pos); }
  } catch (e) { fileIoError = E.IO; return new Uint8Array(0); }
  if (dsk.st) { dsk.st.lzReads++; dsk.st.lzBytes += out.length; dsk.st.lzMs += performance.now() - t0; }
  return out;   // (past the extents, up to f.size: zeros -- a file grown by truncate)
}
// A file's whole bytes from the image. A failed read throws (EIO), never zeros: a write that brought
// zeros into RAM, or a pass that saved them, would replace the file's real bytes on disk.
function dskLzGet(f) { const d = dskLzRead(f, 0, f.size); if (d.length !== f.size || fileIoError) { fileIoError = E.IO; throw new Error('EIO: the disk image could not be read'); } return d; }
function dskLzIn(f) {   // into RAM (to be written); f.lz stays, to know later whether it is still valid
  const d = dskLzGet(f);
  Object.defineProperty(f, 'data', { configurable: true, enumerable: true, writable: true, value: d });
  delete f.lzOut; delete f.lzT; if (dsk && dsk.res) dsk.res.set(f, d.length);
}
function dskLzTrunc(f, n) {   // a truncation of a file not in RAM: its extents end at n
  if (n >= f.size) return;
  if (f.lzT) { const xl = f.size - f.lzT.n; if (n >= xl) { f.lzT.n = n - xl; return; } delete f.lzT; }
  const x = []; let o = 0;
  for (const [at, len] of f.lz.x) { if (o >= n) break; x.push([at, Math.min(len, n - o)]); o += len; }
  f.lz.x = x;
}
function dskEvict() {   // resident files' RAM copies, oldest saved first, down to the budget
  const R = dsk.res; if (!R) return;
  let tot = 0; for (const [f] of R) { if (f.lzOut || !f.lz) R.delete(f); else tot += f.size; }
  dsk.st.resident = tot;
  if (tot <= dsk.resMax) return;
  for (const [f] of R) {
    if (tot <= dsk.resMax) break;
    if (!f.lz || f.lz.dv !== (f.dv | 0)) continue;   // written since it was saved
    const sz = f.size, x = f.lz.x, n = f.lz.n, keep = dskLzN;
    dskLzN = n; dskLzOut(f, x, sz); dskLzN = keep; f.lz.dv = f.dv | 0;
    tot -= sz; dsk.st.evicted++;
  }
  dsk.st.resident = tot;
}
// Two kernels rewrote one file between their passes (each from the version it had): this
// kernel's goes on top, as the log orders them, and the other's -- which used to be lost
// silently -- is kept beside it as <name>.conflict-<stamp>, a record added to this pass, and
// reported. (Appends merge instead: APPEND records; the same bytes are no conflict.)
function dskConflicts(P, seen, n) {
  const mine = P.out(), stamp = Date.now().toString(36);
  for (const L of P.lz.slice()) {
    if (L[3] !== 0 || !seen.has(L[5])) continue;
    const t = seen.get(L[5]);
    const theirs = t.data || dskLzRaw({ size: t.k, lz: { x: t.x, n } }, 0, t.k);
    if (theirs.length !== t.k) continue;
    if (theirs.length === L[2]) { let eq = true; for (let i = 0; i < L[2]; i++) if (theirs[i] !== mine[L[1] + i]) { eq = false; break; } if (eq) continue; }
    const cp = L[5] + '.conflict-' + stamp;
    P.begin(DSK_T.FILE, cp, true); dskMeta(P, t.m); P.bytes(theirs); P.end();
    dsk.st.conflicts++;
    post(`[host] ${L[5]} was also changed by another session: this session's version kept, the other's saved as ${cp}\n`, 2);
  }
}
// After a pass wrote this kernel's records at `at` of image file n: the saved files' bytes are
// those records' (the pass is synchronous: no write came in between).
function dskRepoint(L, at, n) {
  for (const [f, pos, len, kind, base] of L) {
    if (!kind) {
      delete f.lzT;
      f.lz = { x: len ? [[at + pos, len]] : [], n, dv: f.dv | 0 };
      if (!f.lzOut) dsk.res.set(f, f.size);
    } else if (f.lz && f.lz.n === n && dskLzLen(f.lz) === base && f.size === base + len) {
      f.lz.x.push([at + pos, len]); f.lz.dv = f.dv | 0; delete f.lzT;
      if (!f.lzOut) dsk.res.set(f, f.size);
    }
  }
}
// Shared-mode compaction: every live entry into the empty file `oth` (named on), streamed -- a
// file's bytes go from the old image file (or its RAM copy) to the new one in 1 MB pieces, never
// the whole image in RAM -- and every file's extents then point into `oth`. Returns its end.
function dskCompactShared(oth, on) {
  dskIw = null;
  oth.truncate(0); dskHeader(oth, 0, false);
  let at = DSK_HDR, W = dskWriter();
  const L = [], buf = new Uint8Array(1 << 20);
  const put = (b) => { const w = oth.write(b, { at }); if (w !== b.length) throw new Error(`short write while compacting the image (${w} of ${b.length} bytes): storage full?`); at += b.length; };
  const flushW = () => { if (W.size()) put(W.out()); W = dskWriter(); };
  const file = (path, raw, f) => {
    const ip = raw ? path : dskOut(path), H = dskWriter();
    H.u32(0); H.u32(0); H.u8(DSK_T.FILE); H.str(ip); dskMeta(H, dskFileMeta(f)); H.u32(f.size);
    const hb = H.out(); let c = dskCrcU(0xffffffff, hb, 8, hb.length);
    flushW(); const recAt = at; put(hb); const dataAt = at;
    if (f.lzOut) {
      const h = dskLzH(f); let o = 0;
      for (const [xa, xl] of f.lz.x) for (let d = 0; d < xl && o < f.size;) {
        const k = Math.min(buf.length, xl - d, f.size - o), b = buf.subarray(0, k);
        if (h.read(b, { at: xa + d }) !== k) throw new Error('short read while compacting the image');
        c = dskCrcU(c, b, 0, k); put(b); d += k; o += k;
      }
      if (o < f.size) { const z = dskLzRead(f, o, f.size - o); c = dskCrcU(c, z, 0, z.length); put(z); }   // its unsaved tail, or zeros (grown by truncate)
    } else { const d = dskFileBytes(f); c = dskCrcU(c, d, 0, d.length); put(d); }
    const hd = new Uint8Array(8), v = new DataView(hd.buffer);
    v.setUint32(0, at - recAt - 8, true); v.setUint32(4, (c ^ 0xffffffff) >>> 0, true); oth.write(hd, { at: recAt });
    L.push([f, dataAt]);
  };
  for (const [p, e] of dsk.saved) {
    if (e.k === 'd') { W.begin(DSK_T.DIR, p); dskMeta(W, dskDirMeta(p)); W.end(); }
    else if (e.k === 's') { W.begin(DSK_T.SYM, p); dskMeta(W, dskFileMeta(e.f)); W.str(String(e.f.sym)); W.end(); }
    else file(p, false, e.f);
    if (W.size() > (1 << 20)) flushW();
  }
  for (const [ip, h] of dsk.hidden) {
    if (h.k === 'd') { W.begin(DSK_T.DIR, ip, true); dskMeta(W, h.m); W.end(); }
    else if (h.k === 's') { W.begin(DSK_T.SYM, ip, true); dskMeta(W, dskFileMeta(h.f)); W.str(String(h.f.sym)); W.end(); }
    else file(ip, true, h.f);
    if (W.size() > (1 << 20)) flushW();
  }
  flushW(); oth.flush();
  for (const [f, dataAt] of L) {   // now in `oth`
    const lzOut = f.lzOut; delete f.lzT;
    f.lz = { x: f.size ? [[dataAt, f.size]] : [], n: on, dv: f.dv | 0 };
    if (!lzOut) dsk.res.set(f, f.size);
  }
  return at;
}
// Before this kernel rebuilds its tree from a compacted image: files open in a process stay
// readable (their extents point into the old image file, which the next compaction empties).
function dskPinOpen() {
  if (!dskLazy()) return;
  for (const p of procs.values()) for (const h of p.fds.values()) { const f = h && h.file; if (!f) continue; if (f.lzOut) dskLzIn(f); if (f.lz) dskLzDrop(f); }
}
// Files under the mount that a process holds open (path -> object). A reload rebuilds the tree
// with new objects; these are put back at their paths instead (dskReplay), so a write through the
// descriptor after the reload lands in the file the tree and the image know, not in an orphan.
function dskHeldOpen() {
  const objs = new Set();
  for (const pr of procs.values()) for (const h of pr.fds.values()) { const f = h && h.file; if (f) objs.add(f); }
  if (!objs.size) return null;
  const m = new Map();
  for (const [p, f] of files) if (f && objs.has(f) && dskUnder(p) && f.sym === undefined && !f.fnode && !f.dev && !f.sock && f.br === undefined) m.set(p, f);
  // renamed since the last pass: the image still lists it at its old path (then this kernel's MOVE
  // moves it), unless something else is at that path now
  for (const [p, e] of dsk.saved) if (e.k === 'f' && objs.has(e.f) && !m.has(p) && !files.has(p) && e.f.br === undefined && !e.f.dev && !e.f.sock && !e.f.fnode) m.set(p, e.f);
  return m.size ? m : null;
}
// Files whose bytes still come from the image but that the image no longer lists here: moved or
// hard-linked out of the mount (a rename within the RAM filesystem keeps the object and its
// extents), or unlinked while open. No compaction repoints them and a reload drops them from the
// tree, so the image file they point into is emptied by a later compaction (this kernel's or
// another's once this kernel moved on). Before that can happen -- a reload, this kernel's own
// compaction -- their bytes come into RAM; a read that fails throws and the pass does not proceed.
function dskPinStray() {
  dskPinOpen();
  for (const [p, f] of files) {
    if (!f || dskUnder(p)) continue;
    if (f.lzOut) dskLzIn(f);
    if (f.lz) dskLzDrop(f);
  }
}
const dskObjIds = new WeakMap(); let dskObjSeq = 0;
const dskOid = (f) => { let n = dskObjIds.get(f); if (!n) dskObjIds.set(f, n = ++dskObjSeq); return n; };
const dskSkip = (p) => inOpfs(p);   // the bridge mount inside the image mount is not ours
// The export's read: a file whose bytes the image cannot give whole fails the export (the image
// is kept) -- never the zeros a lazy read hands out when the image is unreadable.
function dskExportBytes(f, r) {
  const d0 = Object.getOwnPropertyDescriptor(f, 'data');
  if (d0 && d0.get === DSK_LZ_DATA.get) {
    const d = dskLzRead(f, 0, f.size);
    if (fileIoError || d.length !== f.size) { fileIoError = 0; throw new Error(`EIO: ${r} could not be read from the disk image`); }
    return d;
  }
  return dskFileBytes(f);
}
function dskFileBytes(f) {
  if (f.pages) return sparseRead(f, 0, f.size);
  const d = f.data || new Uint8Array(0);
  if (d.length >= f.size) return d.subarray(0, f.size);
  const o = new Uint8Array(f.size); o.set(d); return o;
}
function dskWriter() {
  let buf = new Uint8Array(1 << 16), dv = new DataView(buf.buffer), n = 0, start = 0;
  const need = (k) => { if (n + k <= buf.length) return; let L = buf.length * 2; while (L < n + k) L *= 2; const nb = new Uint8Array(L); nb.set(buf.subarray(0, n)); buf = nb; dv = new DataView(buf.buffer); };
  const W = {
    u8(v) { need(1); buf[n++] = v; }, u16(v) { need(2); dv.setUint16(n, v, true); n += 2; }, u32(v) { need(4); dv.setUint32(n, v >>> 0, true); n += 4; },
    f64(v) { need(8); dv.setFloat64(n, +v || 0, true); n += 8; },
    bytes(b) { W.u32(b.length); need(b.length); buf.set(b, n); n += b.length; },
    str(s) { const b = te.encode(s); W.u16(b.length); need(b.length); buf.set(b, n); n += b.length; },
    // path: this kernel's path (raw: already an image path). ch / rm: image paths this writer
    // changed / removed (the change report after a pass).
    begin(type, path, raw) { const ip = raw ? path : dskOut(path); need(8); start = n; n += 8; W.u8(type); W.str(ip); if (type === DSK_T.DEL) W.rm.add(ip); else { W.ch.add(ip); W.kd.set(ip, type); } },
    ch: new Set(), rm: new Set(), refused: [], kd: new Map(),   // kd: image path -> its last record's type
    end() { const len = n - start - 8; dv.setUint32(start, len, true); dv.setUint32(start + 4, dskCrc(buf, start + 8, n), true); W.count++; },
    out() { return buf.subarray(0, n); }, size() { return n; }, count: 0,
    lz: [],   // [f, offset of its bytes in out(), length, kind 0 FILE | 1 APPEND, base size]: where a pass's saved bytes land (shared mode)
  };
  return W;
}
const dskMeta = (W, o) => { W.u32(o.mode); W.u32(o.uid); W.u32(o.gid); W.f64(o.mtime); W.f64(o.ctime); W.f64(o.atime); W.u32(o.flags); };
// Hard links in the image. Each name keeps its own FILE record (what an older kernel reads: two
// files with the same bytes), and every name but the group's first also gets a META record with a
// trailer -- DSK_LINK then the first name's image path -- that this kernel replays as "one inode":
// the name is pointed at the first name's object (dskReplay META). An older kernel applies the META
// (the same values) and ignores the trailer. (A new record type would stop an older kernel's
// replay there: it would take the rest of the image for a torn tail.)
const DSK_LINK = 0x4b4e494c;   // 'LINK'
function dskLinkGroups(cur) {   // object -> its names in cur, for objects with more than one
  const by = new Map();
  for (const [p, e] of cur) if (e.k === 'f') { const a = by.get(e.f); if (a) a.push(p); else by.set(e.f, [p]); }
  for (const [o, a] of by) if (a.length < 2) by.delete(o); else a.sort();
  return by;
}
function dskEmitLink(W, p, first, f) { W.begin(DSK_T.META, p); dskMeta(W, dskFileMeta(f)); W.u32(DSK_LINK); W.str(dskOut(first)); W.end(); }
function dskFileMeta(f) { return { mode: f.mode >>> 0, uid: f.uid | 0, gid: f.gid | 0, mtime: f.mtimeMs, ctime: f.ctimeMs, atime: f.atimeMs, flags: f.flags | 0 }; }
function dskDirMeta(p) { const o = dirOwners.get(p); return { mode: dirAttr(p).mode & 0o7777, uid: o ? o.uid | 0 : 0, gid: o ? o.gid | 0 : 0, mtime: dirMtimes.get(p) || 0, ctime: dirCtimes.get(p) || 0, atime: dirAtimes.get(p) || 0, flags: 0 }; }
// The RAM tree under the mount: path -> { k: 'd'|'f'|'s', f, oid, dv, size, mt, ct, mode, uid, gid, fl, sym }
// (plain fields, compared by dskSame: a signature string per entry was ~a third of a kernel's heap)
function dskSame(a, b) {
  if (a.k !== b.k || a.mode !== b.mode || a.uid !== b.uid || a.gid !== b.gid || a.mt !== b.mt) return false;
  if (a.k === 'd') return a.ct === b.ct;
  if (a.k === 's') return a.oid === b.oid && a.sym === b.sym;
  return a.oid === b.oid && a.dv === b.dv && a.size === b.size && a.ct === b.ct && a.fl === b.fl;
}
function dskScan() {
  const cur = new Map(), root = dsk.mount, stack = [root];
  while (stack.length) {
    const p = stack.pop(), kids = dirs.get(p); if (!kids) continue;
    { const m = dskDirMeta(p); cur.set(p, { k: 'd', mode: m.mode, uid: m.uid, gid: m.gid, mt: m.mtime, ct: m.ctime }); }
    for (const name of kids) {
      const c = p === '/' ? '/' + name : p + '/' + name;
      if (dskSkip(c)) continue;
      if (dirs.has(c)) { stack.push(c); continue; }
      const f = files.get(c); if (!f || f.fnode || f.dev || f.sock || f.br !== undefined) continue;
      f.dsk = 1;
      const oid = dskOid(f), dv = f.dv | 0;
      if (f.sym !== undefined) cur.set(c, { k: 's', f, oid, sym: f.sym, mode: f.mode, uid: f.uid | 0, gid: f.gid | 0, mt: f.mtimeMs });
      else cur.set(c, { k: 'f', f, oid, dv, size: f.size, mt: f.mtimeMs, ct: f.ctimeMs, mode: f.mode, uid: f.uid | 0, gid: f.gid | 0, fl: f.flags | 0 });
    }
  }
  return cur;
}
function dskEmitFull(W, cur) {
  for (const [p, e] of cur) {
    if (e.k === 'd') { W.begin(DSK_T.DIR, p); dskMeta(W, dskDirMeta(p)); W.end(); }
    else if (e.k === 's') { W.begin(DSK_T.SYM, p); dskMeta(W, dskFileMeta(e.f)); W.str(String(e.f.sym)); W.end(); }
    else { W.begin(DSK_T.FILE, p); dskMeta(W, dskFileMeta(e.f)); W.bytes(dskFileBytes(e.f)); W.end(); }
  }
  for (const [o, names] of dskLinkGroups(cur)) for (const p of names.slice(1)) dskEmitLink(W, p, names[0], o);
}
// The records that bring the saved state up to `cur`. MOVEs and puts first, then DELs (a DEL
// never names a MOVE's source; only the top of each removed subtree).
function dskDiff(cur, saved) {
  const W = dskWriter(), gone = new Set();
  const may = (p) => dskMayWrite(dskOut(p));   // multi-folder chats: a change outside its folders is refused
  for (const p of saved.keys()) if (!cur.has(p)) { if (may(p)) gone.add(p); else W.refused.push(p); }
  const byOid = new Map(); for (const p of gone) { const e = saved.get(p); if (e.k === 'f') byOid.set(e.oid, p); }
  const moved = new Set();
  for (const [p, e] of cur) {
    const s = saved.get(p); if (s && dskSame(s, e)) continue;
    if (!may(p)) { W.refused.push(p); continue; }
    if (e.k === 'd') { W.begin(DSK_T.DIR, p); dskMeta(W, dskDirMeta(p)); W.end(); continue; }
    if (e.k === 's') { W.begin(DSK_T.SYM, p); dskMeta(W, dskFileMeta(e.f)); W.str(String(e.f.sym)); W.end(); continue; }
    const from = !s ? byOid.get(e.oid) : null, fs0 = from ? saved.get(from) : null;
    if (fs0 && fs0.dv === e.dv && fs0.size === e.size && !moved.has(from)) {   // a rename: no data rewritten
      moved.add(from); W.begin(DSK_T.MOVE, p); W.str(dskOut(from)); W.rm.add(dskOut(from)); W.end();
      W.begin(DSK_T.META, p); dskMeta(W, dskFileMeta(e.f)); W.end(); continue;
    }
    if (s && s.k === 'f' && s.oid === e.oid && s.dv === e.dv && s.size === e.size && s.mt === e.mt) {
      W.begin(DSK_T.META, p); dskMeta(W, dskFileMeta(e.f)); W.end(); continue; }   // chmod/chown only
    // (not for a hard-linked file: each name has its records, and the next kernel replays them all on
    // ONE object -- an append would land once per name; a FILE record replayed twice is the same file)
    if (s && s.k === 'f' && s.oid === e.oid && e.f.dskAO === true && e.f.dskBase === s.size && e.size > s.size && !(e.f.nlinkRef && e.f.nlinkRef.n > 1)) {   // only appended to
      const add = e.f.lzOut ? dskLzRead(e.f, s.size, e.size - s.size) : dskFileBytes(e.f).slice(s.size, e.size);
      W.begin(DSK_T.APPEND, p); dskMeta(W, dskFileMeta(e.f)); W.bytes(add); W.lz.push([e.f, W.size() - add.length, add.length, 1, s.size]); W.end(); continue; }
    const fb = dskFileBytes(e.f);
    W.begin(DSK_T.FILE, p); dskMeta(W, dskFileMeta(e.f)); W.bytes(fb); W.lz.push([e.f, W.size() - fb.length, fb.length, 0, 0, dskOut(p)]); W.end();
  }
  // a name newly joined to another's object (link(2), or its first save): the link trailer, once
  for (const [o, names] of dskLinkGroups(cur)) {
    const first = names.find((p) => { const s = saved.get(p); return s && s.k === 'f' && s.oid === cur.get(p).oid; }) || names[0];
    for (const p of names) {
      if (p === first) continue;
      const s = saved.get(p); if (s && s.k === 'f' && s.oid === cur.get(p).oid) continue;
      if (may(p)) dskEmitLink(W, p, first, o);
    }
  }
  for (const p of gone) {
    if (moved.has(p)) continue;
    const par = p.slice(0, p.lastIndexOf('/')) || '/';
    if (gone.has(par) && !moved.has(par)) continue;
    W.begin(DSK_T.DEL, p); W.end();
  }
  return W;
}
function dskJoin(A, B) {
  if (!B || !B.size()) return A; if (!A || !A.size()) return B;
  const a = A.out(), b = B.out(), u = new Uint8Array(a.length + b.length); u.set(a); u.set(b, a.length);
  return { out: () => u, size: () => u.length, count: A.count + B.count, ch: new Set([...A.ch, ...B.ch]), rm: new Set([...A.rm, ...B.rm]), refused: [...A.refused, ...B.refused], kd: new Map([...(A.kd || []), ...(B.kd || [])]),
    lz: [...A.lz, ...B.lz.map((e) => { const c = e.slice(); c[1] += a.length; return c; })] };
}
function dskHeader(h, gen, valid, vend) { const b = new Uint8Array(DSK_HDR), v = new DataView(b.buffer); v.setUint32(0, DSK_MAGIC, true); v.setUint32(4, 1, true); v.setUint32(8, gen, true); v.setUint32(12, valid ? 1 : 0, true); v.setFloat64(16, vend || 0, true); h.write(b, { at: 0 }); }
// The verified end (header bytes 16-23): every record before it was flushed, then checked, before
// this was written; a replay skips their CRCs (and, for a file record bigger than the window,
// its bytes: only the header is read). Records after it are checked as always -- a torn tail can
// only be there. Moved forward by a pass every DSK_VEND_STEP bytes; an older kernel that rewrites
// the header writes 0 (everything checked).
const DSK_VEND_STEP = 4 << 20;
function dskVend(h) { const b = new Uint8Array(8); return h.read(b, { at: 16 }) === 8 ? new DataView(b.buffer).getFloat64(0, true) || 0 : 0; }
// A tail cut below the verified end (bytes lost under it): the records appended at the cut must
// not be trusted unchecked, so the verified end comes back to the cut.
function dskVendCut(h, at) { if (dskVend(h) > at) dskVendSet(h, at); }
function dskVendSet(h, end) { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, end, true); h.write(b, { at: 16 }); h.flush(); }
function dskGen(h) { const b = new Uint8Array(DSK_HDR); const n = h.getSize() >= DSK_HDR ? h.read(b, { at: 0 }) : 0; const v = new DataView(b.buffer);
  return n === DSK_HDR && v.getUint32(0, true) === DSK_MAGIC && v.getUint32(12, true) === 1 ? v.getUint32(8, true) : 0; }
function dskRmTree(p) {
  const kids = dirs.get(p);
  if (kids) for (const n of [...kids]) { const c = p === '/' ? '/' + n : p + '/' + n; if (!dskSkip(c)) dskRmTree(c); }
  if (p !== dsk.mount && !(dirs.get(p) && dirs.get(p).size)) rmEntry(p);
}
function dskClearView() {   // everything this kernel shows under the mount, but the home's dotfolders and the bridge
  for (const n of [...(dirs.get(dsk.mount) || [])]) { const c = dsk.under + n; if (!dskSkip(c) && !(dsk.prefix && dskHomeRel(n))) { if (dirs.has(c)) dskRmTree(c); if (dirs.has(c)) rmEntry(c); else if (files.has(c)) rmEntry(c); } }
}
function dskPlace(p) {   // parent directories exist, nothing of another kind is in the way
  const par = p.slice(0, p.lastIndexOf('/')) || '/';
  if (files.has(par)) rmEntry(par);
  mkdirp(par); dirs.get(par).add(p.slice(p.lastIndexOf('/') + 1));
}
// Replay records [from, to) of u8 into the RAM tree. Directory metadata is applied at the end
// (adding entries touches their parents' times). Returns the end of the valid records.
function dskInsert(f, at, add) {   // add goes in at offset at (the bytes from at move up)
  const old = dskFileBytes(f), nd = new Uint8Array(old.length + add.length);
  nd.set(old.subarray(0, at), 0); nd.set(add, at); nd.set(old.subarray(at), at + add.length);
  pagesDrop(f.pages); delete f.pages; f.data = nd; f.size = nd.length; f.dv = (f.dv | 0) + 1;
}
// mine: this kernel's own records, put back on top after other kernels' were replayed
// base (shared mode): u8[0] is at this offset of the image file dskLzN, and file contents become
// extents there instead of copies. dm: directory metadata to apply later (the caller replays in
// windows). need (with base): the next record runs past `to` -- this many bytes from `at` hold it.
function dskReplay(u8, from, to, mine, base, dm, trust, seen) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), dirMeta = dm || new Map();
  let at = from, n = 0, need = 0;
  const lazy = base !== undefined;
  const under = (p) => p === dsk.iroot || p.startsWith(dsk.iunder);
  while (at < to) {
    if (at + 8 > to) { need = 8; break; }
    const len = dv.getUint32(at, true), crc = dv.getUint32(at + 4, true);
    const trusted = lazy && trust > 0 && base + at + 8 + len <= trust;   // before the verified end
    if (len !== 0 && at + 8 + len > to) {   // runs past the window: a bigger one, unless it is a trusted file record whose header is here
      if (!(trusted && at + 11 <= to && u8[at + 8] === DSK_T.FILE && at + 11 + dv.getUint16(at + 9, true) + 44 <= to)) { need = 8 + len; break; }
    } else if (len === 0 || (!trusted && dskCrc(u8, at + 8, at + 8 + len) !== crc)) break;
    let q = at + 8;
    const type = u8[q++], pl = dv.getUint16(q, true); q += 2;
    const ip = td.decode(u8.subarray(q, q + pl)); q += pl;
    const rdMeta = () => { const m = { mode: dv.getUint32(q, true), uid: dv.getUint32(q + 4, true), gid: dv.getUint32(q + 8, true), mtime: dv.getFloat64(q + 12, true), ctime: dv.getFloat64(q + 20, true), atime: dv.getFloat64(q + 28, true), flags: dv.getUint32(q + 36, true) }; q += 40; return m; };
    const setF = (f, m) => { f.mode = m.mode; f.uid = m.uid; f.gid = m.gid; f.mtimeMs = m.mtime; f.ctimeMs = m.ctime; f.atimeMs = m.atime; if (m.flags) f.flags = m.flags; else delete f.flags; };
    at += 8 + len; n++;
    if (dsk.failAt && --dsk.failAt === 0) throw new Error('test: the reload failed midway');
    if (!under(ip)) continue;   // never outside the mount
    const p = dskIn(ip), H = dsk.hidden;   // p null: outside this kernel's folder (kept aside in H)
    if (p !== null && dskSkip(p)) continue;   // never into the bridge mount
    if (type === DSK_T.DIR) {
      const m = rdMeta();
      if (p === null) { H.set(ip, { k: 'd', m }); continue; }
      if (files.has(p)) rmEntry(p); mkdirp(p); dirMeta.set(p, m);
    } else if (type === DSK_T.FILE || type === DSK_T.SYM) {
      const m = rdMeta(); let data = null, sym, x = null, k = 0;
      const isF = type === DSK_T.FILE;
      if (isF) { k = dv.getUint32(q, true); q += 4; if (lazy) x = k ? [[base + q, k]] : []; else data = u8.slice(q, q + k); q += k; }
      else { const tl = dv.getUint16(q, true); q += 2; sym = td.decode(u8.subarray(q, q + tl)); q += tl; }
      if (seen && isF && !mine) seen.set(ip, { x, data, k, m });   // another kernel's whole-file write (dskConflicts): extents, or the bytes (no shared handles)
      const mk = () => { if (x) { const f = {}; dskLzOut(f, x, k); return f; } return isF ? { data, size: data.length } : { data: new Uint8Array(0), size: 0, sym }; };
      if (p === null) { const f = mk(); setF(f, m); H.set(ip, { k: isF ? 'f' : 's', f }); continue; }
      let old = files.get(p);
      if (!old && isF && dsk.reseat && dsk.reseat.has(p)) {   // a reload: the object a descriptor holds, back at its path
        old = dsk.reseat.get(p); dsk.reseat.delete(p);
        if (dirs.has(p)) dskRmTree(p);
        dskPlace(p); files.set(p, old);
      }
      if (old && isF && old.sym === undefined && !old.fnode && !old.dev && !old.sock && old.br === undefined) {
        // in place: a descriptor open on this file sees the new bytes
        old.dv = (old.dv | 0) + 1;
        if (x) dskLzOut(old, x, k); else { if (old.lz) dskLzDrop(old); pagesDrop(old.pages); delete old.pages; old.data = data; old.size = data.length; }
        setF(old, m); old.dskBase = old.size; old.dskAO = true;
      } else {
        if (dirs.has(p)) dskRmTree(p);
        const f = mk();
        dskPlace(p); setF(f, m); files.set(p, f); f.dskBase = f.size; f.dskAO = true;
      }
    } else if (type === DSK_T.APPEND) {
      const m = rdMeta(), k = dv.getUint32(q, true); q += 4; const aq = q; q += k;
      // a file whose saved bytes are extents (in RAM or not) and that has no unsaved tail: one more extent
      const ext = (f) => lazy && f.lz && f.lz.n === dskLzN && (f.lzOut || f.lz.dv === (f.dv | 0)) && dskLzLen(f.lz) === f.size;
      if (p === null) { const h = H.get(ip); if (h && h.k === 'f') { if (ext(h.f)) { h.f.lz.x.push([base + aq, k]); h.f.size += k; h.f.dv = (h.f.dv | 0) + 1; h.f.lz.dv = h.f.dv; if (!h.f.lzOut) dskLzOut(h.f, h.f.lz.x, h.f.size); } else dskInsert(h.f, h.f.size, u8.slice(aq, aq + k)); setF(h.f, m); } continue; }
      const f = files.get(p);
      const pend0 = f && f.dskAO === true && f.dskBase !== undefined && f.size > f.dskBase;
      if (f && !mine && !pend0 && f.sym === undefined && !f.fnode && !f.dev && !f.sock && f.br === undefined && ext(f)) {
        const x = f.lz.x; x.push([base + aq, k]); f.dv = (f.dv | 0) + 1; dskLzOut(f, x, f.size + k); setF(f, m); if (f.dskAO === true) f.dskBase = f.size;
        continue;
      }
      const add = u8.slice(aq, aq + k);
      if (f && f.sym === undefined && !f.fnode && !f.dev && !f.sock && f.br === undefined) {
        const pend = f.dskAO === true && f.dskBase !== undefined && f.size > f.dskBase ? f.size - f.dskBase : 0;
        if (mine) { if (pend < k) dskInsert(f, f.size, add); }   // still in RAM, unless another kernel's FILE replaced the file
        else if (pend) { dskInsert(f, f.dskBase, add); f.dskBase += k; }   // before this kernel's unsaved tail
        else { dskInsert(f, f.size, add); setF(f, m); if (f.dskAO === true) f.dskBase = f.size; }
      }
    } else if (type === DSK_T.META) {
      const m = rdMeta();
      // a link trailer (dskEmitLink): this name is the same inode as the one it names
      let ls = null; if (q + 6 <= at && dv.getUint32(q, true) === DSK_LINK) { const sl = dv.getUint16(q + 4, true); if (q + 6 + sl <= at) ls = td.decode(u8.subarray(q + 6, q + 6 + sl)); }
      if (p === null) { const h = H.get(ip); if (h) { if (h.f) setF(h.f, m); else h.m = m; } continue; }
      const f = files.get(p); if (f) setF(f, m);
      if (ls !== null && f && under(ls)) {
        const ps = dskIn(ls), g = ps !== null && !dskSkip(ps) ? files.get(ps) : null;
        if (g && g !== f && g.sym === undefined && f.sym === undefined && g.br === undefined && f.br === undefined && !g.fnode && !g.dev && !g.sock) {
          const ref = g.nlinkRef || (g.nlinkRef = { n: 1 }); ref.n++;
          if (f.nlinkRef && f.nlinkRef.n > 1) f.nlinkRef.n--;   // it was counted as a link of its own object
          files.set(p, g);
        }
      }
    } else if (type === DSK_T.MOVE) {
      const sl = dv.getUint16(q, true); q += 2; const src = td.decode(u8.subarray(q, q + sl)); q += sl;
      if (!under(src)) continue;
      const ps = dskIn(src); let f = null;
      if (ps === null) { const h = H.get(src); if (h && h.f) { f = h.f; H.delete(src); } }   // into this kernel's folder from outside it
      else if (!dskSkip(ps)) { f = files.get(ps); if (f) rmEntry(ps); }
      if (!f) continue;
      if (p === null) H.set(ip, { k: f.sym !== undefined ? 's' : 'f', f });   // out of the folder
      else { if (dirs.has(p)) dskRmTree(p); dskPlace(p); files.set(p, f); }
    } else if (type === DSK_T.DEL) {
      if (p === null) {
        for (const k of [...H.keys()]) if (k === ip || k.startsWith(ip + '/')) H.delete(k);
        const r = dskIRel(ip);   // the folder this kernel shows was inside what went: its view empties
        if (dsk.prefix && r !== null && (r === '' || dsk.prefix === r || dsk.prefix.startsWith(r + '/'))) { dskClearView(); dirMeta.clear(); }
        continue;
      }
      if (dirs.has(p)) dskRmTree(p); else if (files.has(p)) { const f = files.get(p); if (f.nlinkRef && f.nlinkRef.n > 1) f.nlinkRef.n--; rmEntry(p); }
      for (const k of [...dirMeta.keys()]) if (k === p || k.startsWith(p + '/')) dirMeta.delete(k);
    } else { at -= 8 + len; n--; break; }
  }
  if (!dm) dskDirMetaApply(dirMeta);
  return { at, n, need };
}
function dskDirMetaApply(dirMeta) {
  for (const [p, m] of dirMeta) if (dirs.has(p)) { dirModes.set(p, m.mode & 0o7777); dirOwners.set(p, { uid: m.uid, gid: m.gid }); dirMtimes.set(p, m.mtime); dirCtimes.set(p, m.ctime); if (m.atime) dirAtimes.set(p, m.atime); }
}
// Shared mode: replay [from, to) of image file h (named dskLzN) in windows -- RAM holds one
// window (or one record bigger than that), never the image. Returns { at: end of the valid
// records (absolute), n }.
let dskWinBuf = null;
const DSK_WIN = 1 << 20, DSK_RES_MAX = 64 << 20;   // replay window; RAM budget for saved files' copies (m.diskCache)
function dskReplayH(h, from, to, trust, seen) {
  // never trusted past the file's real end: a verified end left behind by a tail lost under it
  // would accept a record whose bytes are gone (its extents past the end)
  if (trust > to) trust = to;
  const dm = new Map();
  let at = from, n = 0, want = DSK_WIN;
  while (at < to) {
    // one buffer for every window (nothing replayed keeps a view of it: names are decoded, bytes
    // copied or left in the image) -- a fresh 1 MB per window left the image's size in garbage
    const len = Math.min(to - at, Math.max(DSK_WIN, want));
    const u8 = len <= DSK_WIN ? (dskWinBuf ||= new Uint8Array(DSK_WIN)).subarray(0, len) : new Uint8Array(len);
    h.read(u8, { at });
    const r = dskReplay(u8, 0, len, false, at, dm, trust, seen);
    n += r.n; at += r.at;
    if (r.need) { if (at + r.need > to) break; want = r.need; continue; }   // cut by the window: a bigger one (past the file's end: a torn tail)
    if (r.at < len) break;   // a bad record: the end of the valid ones (past len: a trusted record's bytes skipped)
    want = DSK_WIN;
  }
  dskDirMetaApply(dm);
  return { at, n };
}
const dskBlobPossible = () => !!(dsk.blobOk && typeof FileReaderSync === 'function');   // SAB: checked at boot (the only engine)
async function dskImageBytes(dir) {   // the larger of the two image files (the active one holds the workspace)
  let n = 0;
  for (const name of ['a.img', 'b.img']) { try { n = Math.max(n, (await (await dir.getFileHandle(name)).getFile()).size); } catch (_) {} }
  return n;
}
async function dskOpen() {
  if (dsk.sh) return dsk.sh;
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(dsk.store, { create: true });
  if (dsk.shared !== false && dsk.share && !self.__dskNoShare) {   // shared handles (see "contents on demand"); tried inside the lock, where no exclusive holder is left
    const fa = await dir.getFileHandle('a.img', { create: true }), fb = await dir.getFileHandle('b.img', { create: true });
    let ha = null, hb = null;
    try {
      ha = await fa.createSyncAccessHandle({ mode: 'readwrite-unsafe' });
      const probe = await fa.createSyncAccessHandle({ mode: 'readwrite-unsafe' }); probe.close();   // a browser that ignores the mode refuses this one
      hb = await fb.createSyncAccessHandle({ mode: 'readwrite-unsafe' });
      dsk.shared = true; dsk.res = dsk.res || new Map();
      return (dsk.sh = { ha, hb });
    } catch (e) {
      try { ha && ha.close(); } catch (_) {}
      try { hb && hb.close(); } catch (_) {}
      if (dsk.shared) throw e;   // was shared: a real failure (the pass reports it)
      // Refused where shared handles work (another kernel still holds an exclusive handle,
      // e.g. right after a reload): without blob reads the fallback below keeps EVERY file's
      // contents in this kernel's RAM (measured ~1.1 MB per MB of image, per kernel), which
      // ends a phone's WebView. Only an image small enough for that (DSK_EAGER_MAX, the
      // migration's own limit) takes it; a bigger one is tried again by the next pass
      // (dskMount retries; then /root is not mounted and the app says to reload).
      if (!dskBlobPossible() && await dskImageBytes(dir) > DSK_EAGER_MAX) {
        throw new Error('EAGAIN: shared image handles refused (' + ((e && e.name) || e) + '); the image is too large to hold in memory');
      }
      dsk.shared = false;
    }
  }
  if (!dsk.shared && dsk.blob === null) {   // no shared handles: contents by blob reads (see "blob reads"), else all in RAM
    dsk.shared = false;
    dsk.blob = dskBlobPossible();
    if (dsk.blob) dsk.res = dsk.res || new Map();
  }
  const ha = await (await dir.getFileHandle('a.img', { create: true })).createSyncAccessHandle();
  let hb;
  try { hb = await (await dir.getFileHandle('b.img', { create: true })).createSyncAccessHandle(); } catch (e) { ha.close(); throw e; }
  return (dsk.sh = { ha, hb });   // exclusive: read through them while held (dskRelease drops them)
}
// The image stays open between passes while no other kernel wants it: this kernel keeps the
// Web Lock (and the two sync access handles) until another kernel asks on the BroadcastChannel
// 'walios-image:<store>'; it lets go as soon as it is idle (at once, or after the pass in
// flight). A terminated kernel's lock and handles are released by the browser.
function dskChan() {
  if (dsk.bc || typeof BroadcastChannel !== 'function') return dsk.bc;
  dsk.bc = new BroadcastChannel('walios-image:' + dsk.store);
  dsk.bc.onmessage = (ev) => { if (ev.data !== 'want' || !dsk.hold) return; dsk.wanted = true; if (!dsk.inflight) dskRelease(); };
  return dsk.bc;
}
// Each kernel holds a SHARED Web Lock on the image file its on-demand extents point into
// (walios-image-file:<store>:<a.img|b.img>), from the pass that moved it there until its next
// move (or its end). A kernel that writes nothing runs no pass, so it can stay on a file across
// another kernel's compactions: the first compaction leaves that file alone, the second would
// empty and rewrite it under its extents (reads of other files' bytes). So a compaction into a
// file is done only when no other kernel holds or waits for that file's lock (dskCompactCheck,
// inside the image lock); otherwise the image just grows until they move on or end.
function dskFileHold() {
  const n = dsk && dsk.name; if (!n || dsk.fh === n || dsk.dead) return;
  const prev = dsk.fhRel; dsk.fh = n; dsk.fhRel = null;
  try { navigator.locks.request(`walios-image-file:${dsk.store}:${n}`, { mode: 'shared' }, () => new Promise((res) => { if (dsk.fh === n && !dsk.fhRel) dsk.fhRel = res; else res(); })).catch(() => {}); } catch (_) {}
  if (prev) prev();
}
async function dskCompactCheck() {
  dsk.fOther = null;
  try {
    const q = await navigator.locks.query(), all = [...(q.held || []), ...(q.pending || [])];
    const cnt = (n) => all.filter((l) => l.name === `walios-image-file:${dsk.store}:${n}`).length - (dsk.fh === n ? 1 : 0);
    dsk.fOther = { 'a.img': cnt('a.img'), 'b.img': cnt('b.img') };
  } catch (_) { dsk.fOther = null; }
}
function dskRelease(bad) {
  const h = dsk.hold; if (!h) return;
  dsk.hold = null; dsk.wanted = false;
  if (!dsk.shared || bad || dsk.dead) {   // shared handles stay open for reads, unless they failed
    try { h.ha.close(); } catch (_) {}
    try { h.hb.close(); } catch (_) {}
    dsk.sh = null;
  }
  h.rel(); dsk.st.handoffs++;
}
function dskAcquire() {
  if (dsk.hold) return Promise.resolve();
  // A waiter keeps asking until it has the lock: a 'want' reaches only the kernel holding the lock
  // at that moment, and the lock may go to another waiter first, which never heard it.
  // (shared handles: the lock is held for a pass only, so no one needs asking)
  const name = 'walios-image:' + dsk.store, bc = dsk.shared ? null : dskChan();
  const want = () => { if (bc) { try { bc.postMessage('want'); } catch (_) {} } };
  let iv = 0; if (bc) { want(); iv = setInterval(want, 50); }
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    navigator.locks.request(name, { mode: 'exclusive' }, async () => {
      clearInterval(iv);
      let hs;
      try { hs = await dskOpen(); } catch (e) { reject(e); return; }
      await new Promise((rel) => {
        dsk.hold = { ha: hs.ha, hb: hs.hb, rel }; dsk.st.openMs += performance.now() - t0; dsk.st.opens++;
        if (dsk.shared) dsk.wanted = true;   // given back as soon as the pass is done
        resolve();
        // others already queued for the lock: give it back after this pass
        if (navigator.locks.query) navigator.locks.query().then((q) => { if (dsk.hold && dsk.hold.rel === rel && (q.pending || []).some((p) => p.name === name)) { dsk.wanted = true; if (!dsk.inflight) dskRelease(); } }, () => {});
      });
    }).catch((e) => { clearInterval(iv); reject(e); });
  });
}
// Mutations of the RAM filesystem (file writes and truncations, entries added or removed,
// directory modes and owners): a pass that sees none since the last one skips its scan. The
// pass at the end of a run always scans (that also catches a chmod or utimes on a file).
let dskDirty = 0;
const dskUnder = (k) => dsk && typeof k === 'string' && (k === dsk.mount || k.startsWith(dsk.under));
const DSK_META_SC = new Set(['chmod', 'fchmod', 'fchmodat', 'fchmodat2', 'chown', 'fchown', 'lchown', 'fchownat', 'utimes', 'utimensat', 'futimesat', 'futimens',
  'setxattr', 'lsetxattr', 'fsetxattr', 'removexattr', 'lremovexattr', 'fremovexattr']);
function dskSysHook(name, a) { if (DSK_META_SC.has(name) || (name === 'ioctl' && ((a[1] >>> 0) & 0xffff) === 0x6602)) dskDirty++; }   // FS_IOC_SETFLAGS
// One pass over the image: catch up with other kernels, then append this kernel's changes.
// scan: 'always' | 'dirty' (only if something changed). Serialized per kernel (dsk.q).
function dskSync(why, scan = 'dirty') {
  if (!dsk || dsk.dead) return Promise.resolve(0);
  if (why === 'tick' && (dsk.inflight || dskDirty === dsk.lastDirty)) return Promise.resolve(0);
  dsk.inflight++;
  const run = async () => { await dskAcquire(); if (dskLazy()) await dskCompactCheck(); let r; try { r = dskPass(why, scan); } finally { dsk.fOther = null; } if (dsk.blob) await dskBlobTake().catch(() => {}); return r; };
  const p = dsk.q.then(run, run).catch((e) => { dsk.st.errors++; dsk.st.lastErr = String(e && e.message || e); post('[host] disk image ' + why + ' failed: ' + dsk.st.lastErr + '\n', 2); return 5; })
    .finally(() => { dsk.inflight--; if (dsk.wanted && !dsk.inflight) dskRelease(); });
  dsk.q = p.catch(() => {});
  return p;
}
// A command is done when its shell waits for the terminal again: saved then, so a tab closed or reloaded
// right after it loses nothing. Once per Enter (or Ctrl-C, Ctrl-D, Ctrl-Z) for each program that waits:
// typing while a background job writes a big file does not save that file again on every key.
let ttyEnters = 0;
function dskPrompt(P) { if (dsk && P.savedEnter !== ttyEnters && dskDirty !== dsk.lastDirty) { P.savedEnter = ttyEnters; dskSync('prompt'); } }
function dskPass(why, scan) {
  const st = dsk.st, t0 = performance.now(), hs = dsk.hold;
  try {
    const ga = dskGen(hs.ha), gb = dskGen(hs.hb);
    let act = hs.ha, oth = hs.hb, actName = 'a.img', gen = ga;
    if (gb > ga) { act = hs.hb; oth = hs.ha; actName = 'b.img'; gen = gb; }
    // 1. this kernel's changes since its last pass
    // A reload that failed midway (dsk.reload) left a half-built tree: a diff against the saved
    // state would delete from the image everything not rebuilt yet. Then the changes are the failed
    // pass's (dsk.reload.P) and those made since, against the half tree as it was left (.half);
    // the reload is done again with the files held open then (.held).
    const retry = !!dsk.reload;
    const dirty = dskDirty !== dsk.lastDirty, doScan = dsk.loaded && (retry || scan === 'always' || dirty || dsk.verify);
    const cur0 = doScan ? dskScan() : null;
    const P = retry ? dskJoin(dsk.reload.P, cur0 && dsk.reload.half ? dskDiff(cur0, dsk.reload.half) : null) : cur0 ? dskDiff(cur0, dsk.saved) : null;
    const t1 = performance.now();
    if (P && !retry && !dirty && scan !== 'always' && P.size()) { st.missed++; st.lastMissed = why + ': ' + P.count + ' rec'; post('[host] disk image MISSED ' + st.lastMissed + '\n', 2); }   // verify mode: a change the mutation count did not see
    // 2. other kernels' changes
    let theirs = 0, readB = 0;
    if (!gen && dsk.loaded && dsk.gen) {
      // Both image files are empty although this kernel had loaded the image: another tab moved
      // the workspace back to plain OPFS (dskExport) or the site's storage was cleared. Starting a
      // new image here would orphan this session's writes in an image nobody reads: stop instead.
      dsk.dead = true;
      post('[host] the disk image was moved back to plain OPFS by another tab: reload this page. Changes this session made since its last save are not on disk.\n', 2);
      throw new Error('EXPORTED: the disk image is gone');
    }
    if (!gen) {   // a new image
      act = hs.ha; oth = hs.hb; actName = 'a.img';
      act.truncate(0); dskHeader(act, 1, true); act.flush(); gen = 1;
      dsk.end = DSK_HDR;
    } else if (!dsk.loaded || gen !== dsk.gen || retry) {   // first load, another kernel compacted, or a failed reload: the whole image
      dskIw = null;
      dsk.failAt = self.__dskFailReload | 0; self.__dskFailReload = 0;
      if (dsk.loaded) {
        dskPinStray();
        let held = dskHeldOpen();
        if (retry && dsk.reload.held) { held = held || new Map(); for (const [p, f] of dsk.reload.held) if (!held.has(p)) held.set(p, f); }
        dsk.reseat = held; dsk.reload = { P, held, half: null };   // cleared once this pass has written
        for (const n of [...(dirs.get(dsk.mount) || [])]) { const c = dsk.under + n; if (!dskSkip(c)) dskRmTree(c); } dsk.hidden.clear();
      }
      const size = act.getSize(); readB = size; dskLzN = actName;
      let at, n;
      try {
        if (dskLazy()) ({ at, n } = dskReplayH(act, DSK_HDR, size, dskVend(act)));
        else { const u8 = new Uint8Array(size); act.read(u8, { at: 0 }); ({ at, n } = dskReplay(u8, DSK_HDR, size)); }
      } finally { dsk.failAt = 0; }
      theirs = n || 1;   // a reload always rescans
      if (at < size) { st.torn += size - at; act.truncate(at); act.flush(); dskVendCut(act, at); post(`[host] disk image: dropped a torn tail (${size - at} bytes)\n`, 2); }
      dsk.end = at;
    } else {
      const size = act.getSize();
      if (size > dsk.end && dskLazy()) {
        dskLzN = actName; readB = size - dsk.end;
        const seen = P && P.size() ? new Map() : null;
        const { at, n } = dskReplayH(act, dsk.end, size, dskVend(act), seen); theirs = n;
        if (at < size) { st.torn += size - at; act.truncate(at); act.flush(); dskVendCut(act, at); }
        dsk.end = at;
        if (seen && seen.size) dskConflicts(P, seen, actName);
      } else if (size > dsk.end) {
        const u8 = new Uint8Array(size - dsk.end); act.read(u8, { at: dsk.end }); readB = u8.length;
        const seen = P && P.size() ? new Map() : null;
        const { at, n } = dskReplay(u8, 0, u8.length, false, undefined, undefined, 0, seen); theirs = n;
        if (at < u8.length) { st.torn += u8.length - at; act.truncate(dsk.end + at); act.flush(); dskVendCut(act, dsk.end + at); }
        dsk.end += at;
        if (seen && seen.size) dskConflicts(P, seen, actName);
      }
    }
    dsk.gen = gen; dsk.name = actName;
    const t2 = performance.now();
    // 3. this kernel's changes on top, then into the image
    let wrote = 0;
    if (P && P.size()) {
      const recs = P.out();
      if (theirs) dskReplay(recs, 0, recs.length, true);
      const w = act.write(recs, { at: dsk.end });
      if (w !== recs.length) { act.truncate(dsk.end); act.flush(); throw new Error(`short write to the image (${w} of ${recs.length} bytes): storage full?`); }
      act.flush();
      if (dskLazy()) dskRepoint(P.lz, dsk.end, actName);
      dsk.end += recs.length; wrote = recs.length; st.records += P.count;
    }
    // (a held file the image and this kernel's records no longer have: gone, as one unlinked while open)
    const reHeld = retry && dsk.reload && dsk.reload.held ? new Set(dsk.reload.held.values()) : null;
    dsk.reseat = null; dsk.reload = null;
    // The saved state is now the RAM tree: this pass's scan if nothing of theirs came in, else a
    // fresh one. (No local mutation can be pending unscanned here: a pass scans whenever the
    // mutation count moved, and the mount pass runs before anything exists.)
    const saved0 = dsk.saved;
    if (theirs || !dsk.loaded) dsk.saved = dskScan(); else if (cur0) dsk.saved = cur0;
    if (reHeld) for (const [p, e] of [...dsk.saved]) if (e.k === 'f' && reHeld.has(e.f)) dsk.saved.delete(p);   // after a failed reload: written whole by the next pass (a write between the two passes)
    if (P && P.refused.length) {   // refused changes stay out of the saved state (it is the image's state)
      for (const p of P.refused) { if (saved0.has(p)) dsk.saved.set(p, saved0.get(p)); else dsk.saved.delete(p); }
      const fresh = P.refused.filter((p) => !dsk.refusedSeen.has(p)); for (const p of fresh) dsk.refusedSeen.add(p);
      if (fresh.length) post(`[host] not saved: ${fresh.length} change${fresh.length > 1 ? 's' : ''} outside the folders this chat may write in (${fresh.slice(0, 3).map(dskOut).join(', ')}${fresh.length > 3 ? ', ...' : ''}); they stay in this session only\n`, 2);
    }
    if (theirs || cur0 || !dsk.loaded) for (const e of dsk.saved.values()) if (e.k === 'f') { e.f.dskBase = e.size; e.f.dskAO = true; }   // appends from here on are tails
    dsk.lastDirty = dskDirty;   // after the replays, which count as mutations too
    dsk.loaded = true;
    if (P && (P.ch.size || P.rm.size)) dskReport(P);
    const t3 = performance.now();
    // compaction into the other file (not by a multi-folder chat: its RAM holds refused changes)
    if (!dsk.writable && dsk.end > 16 * 1024 * 1024 && dsk.end > 3 * dskLiveBytes() && dskLazy() && dsk.fOther && dsk.fOther[actName === 'a.img' ? 'b.img' : 'a.img'] === 0) {
      const c0 = performance.now(), on = actName === 'a.img' ? 'b.img' : 'a.img';
      dskPinStray();   // (open files and files outside the tree: not repointed by the compaction)
      const end = dskCompactShared(oth, on);
      dskHeader(oth, dsk.gen + 1, true, end); oth.flush();
      dsk.gen++; dsk.name = on; dsk.end = end;
      st.compactions++; st.compactMs += performance.now() - c0;
    } else if (!dskLazy() && !dsk.writable && dsk.end > 16 * 1024 * 1024 && dsk.end > 3 * dskLiveBytes()) {
      const c0 = performance.now(), W = dskWriter(); dskEmitFull(W, dsk.saved); dskEmitHidden(W);
      oth.truncate(0); dskHeader(oth, 0, false); oth.write(W.out(), { at: DSK_HDR }); oth.flush();
      dskHeader(oth, dsk.gen + 1, true); oth.flush();
      dsk.gen++; dsk.name = actName === 'a.img' ? 'b.img' : 'a.img'; dsk.end = DSK_HDR + W.size();
      st.compactions++; st.compactMs += performance.now() - c0;
    }
    if (dskLazy()) { dskEvict(); if (dsk.end - dskVend(dsk.name === 'b.img' ? hs.hb : hs.ha) >= DSK_VEND_STEP) dskVendSet(dsk.name === 'b.img' ? hs.hb : hs.ha, dsk.end); }
    if (dskLazy()) dskFileHold();   // this kernel's extents point into dsk.name now
    st.passes++; if (doScan) st.scans++; st.scanMs += t1 - t0; st.readMs += t2 - t1; st.writeMs += t3 - t2;
    st.last = `${why}: ${dsk.saved.size} entries; scan ${doScan ? 'yes' : 'no'}; theirs ${theirs} rec / ${readB} B; mine ${P ? P.count : 0} rec / ${wrote} B; scan ${(t1 - t0).toFixed(1)} read ${(t2 - t1).toFixed(1)} write ${(t3 - t2).toFixed(1)} ms`;
    return 0;
  } catch (e) {
    st.errors++; st.lastErr = String(e && e.message || e);
    post('[host] disk image ' + why + ' failed: ' + st.lastErr + '\n', 2);
    dsk.reseat = null; dsk.failAt = 0;
    if (dsk.reload && !dsk.reload.half) { try { dsk.reload.half = dskScan(); } catch (_) {} }   // the tree as the failed reload left it
    dskRelease(true);   // reopen on the next pass
    return 5;
  }
}
function dskLiveBytes() { let n = 0; for (const e of dsk.saved.values()) n += (e.k === 'f' ? e.size : 0) + 64; for (const h of dsk.hidden.values()) n += (h.k === 'f' ? h.f.size : 0) + 64; return n; }
function dskEmitHidden(W) {   // what a chat's kernel keeps aside, as it is in the image
  for (const [ip, h] of dsk.hidden) {
    if (h.k === 'd') { W.begin(DSK_T.DIR, ip, true); dskMeta(W, h.m); W.end(); }
    else if (h.k === 's') { W.begin(DSK_T.SYM, ip, true); dskMeta(W, dskFileMeta(h.f)); W.str(String(h.f.sym)); W.end(); }
    else { W.begin(DSK_T.FILE, ip, true); dskMeta(W, dskFileMeta(h.f)); W.bytes(dskFileBytes(h.f)); W.end(); }
  }
}
// Tell the host what this kernel changed (workspace-relative paths): the app's file list,
// touched-file cards and cloud sync follow the image through it, as they did the bridge's reports.
// Files only, as the bridge reported them: a folder (its own record, or a metadata change on it:
// any file made or deleted in it changes its mtime) is no file write. Every path is reported, in
// messages of at most DSK_REPORT_MAX each (a clone of 10,000 files is 5 messages): a path left out
// would have no sync ledger entry, and a later sync could take the file for an orphan.
const DSK_REPORT_MAX = 2000;
function dskReport(P) {
  const rel = (ip) => dskIRel(ip);
  const isDir = (ip) => { const t = P.kd && P.kd.get(ip); if (t === DSK_T.DIR) return true; if (t !== DSK_T.META && t !== DSK_T.MOVE) return false; const kp = dskIn(ip); return kp !== null && dirs.has(kp); };
  // a moved folder: the files now under it (each one's path changed)
  const moved = [];
  for (const ip of P.ch) if (P.kd && P.kd.get(ip) === DSK_T.MOVE) { const kp = dskIn(ip); if (kp !== null && dirs.has(kp)) for (const f of files.keys()) if (f.startsWith(kp + '/')) moved.push(dskOut(f)); }
  const ch = [...new Set([...P.ch, ...moved])].filter((ip) => !isDir(ip)).map(rel).filter((r) => r !== null && r !== ''), rm = [...P.rm].map(rel).filter((r) => r !== null && r !== '');
  for (let i = 0; i < Math.max(ch.length, rm.length); i += DSK_REPORT_MAX)
    try { self.postMessage({ t: 'disk-changed', ch: ch.slice(i, i + DSK_REPORT_MAX), rm: rm.slice(i, i + DSK_REPORT_MAX) }); } catch (_) {}
}
// o.prefix: the chat's folder (its /root); o.writable: the only folders whose changes are saved;
// o.migrate: bring the workspace's plain OPFS files into a new image ({ skip: top-level names }).
const dskNormRel = (r) => String(r || '').replace(/\\/g, '/').split('/').filter((s) => s && s !== '.').join('/');
async function dskMount(mount, store, o = {}) {
  if (dsk) return;
  const t0 = performance.now();
  mkdirp(mount);
  const prefix = dskNormRel(o.prefix), writable = Array.isArray(o.writable) && o.writable.length ? o.writable.map(dskNormRel) : null;
  const iroot = o.as ? norm(o.as, '/') : mount;
  dsk = { shared: null, share: o.share !== false, blob: null, blobOk: o.blob !== false, bfile: {}, bblk: new Map(), bblkB: 0, bgen: -1, sh: null, res: null, resMax: o.cache > 0 ? o.cache : DSK_RES_MAX, prefix, writable, hidden: new Map(), refusedSeen: new Set(), migrate: o.migrate || null, mount, store, gen: 0, name: '', end: DSK_HDR, saved: new Map(), loaded: false, dead: false, q: Promise.resolve(), inflight: 0, hold: null, wanted: false, bc: null, lastDirty: -1, under: mount === '/' ? '/' : mount + '/', iroot, iunder: iroot === '/' ? '/' : iroot + '/', verify: !!self.__dskVerify,
    st: { passes: 0, scans: 0, lzReads: 0, lzBytes: 0, lzMs: 0, raHits: 0, conflicts: 0, blobReads: 0, blobHelp: 0, blobHits: 0, iwHits: 0, iwFills: 0, resident: 0, evicted: 0, missed: 0, lastMissed: '', opens: 0, handoffs: 0, openMs: 0, scanMs: 0, readMs: 0, writeMs: 0, records: 0, compactions: 0, compactMs: 0, errors: 0, torn: 0, last: '', lastErr: '', loadMs: 0 } };
  if (!(self.navigator && navigator.storage && navigator.storage.getDirectory && navigator.locks)) {
    dsk.dead = true; post(`[host] no OPFS / Web Locks here: ${mount} is RAM-only\n`, 2); return;
  }
  // An image moved back out to plain OPFS (legacy.json: rollback, quota, size) is never mounted:
  // a tab that still thinks it is on the image (its kernel was reaped while idle, so it held no
  // open lock during the export) must not start a new, orphan image. The host's 'state' reads the
  // marker itself; every other op answers 'no disk image'.
  const legacyNow = async () => { try { const sd = await (await navigator.storage.getDirectory()).getDirectoryHandle(store, { create: true }); return (await dskMarker(sd, 'legacy.json')) !== null; } catch (_) { return false; } };
  if (await legacyNow()) { dsk.dead = true; dsk.legacy = true; post(`[host] the workspace is not in the disk image here (legacy.json): ${mount} is not mounted from it\n`, 2); return; }
  await dskOpenHold();   // waits while an export holds the image (then the marker says so)
  if (await legacyNow()) { dsk.dead = true; dsk.legacy = true; if (dsk.openRel) { dsk.openRel(); dsk.openRel = null; } post(`[host] the workspace was just moved back out of the disk image: ${mount} is not mounted from it\n`, 2); return; }
  mountAdd({ path: mount, type: 'disk', source: store, fstype: 'ext4', opts: 'rw' });
  // a few tries: right after a reload the old page's kernels may still hold the image's handles
  for (let i = 0; i < 5; i++) {
    await dskSync('mount');
    if (dsk.loaded || dsk.dead) break;
    if (await legacyNow()) { dsk.dead = true; dsk.legacy = true; if (dsk.openRel) { dsk.openRel(); dsk.openRel = null; } post(`[host] the workspace was just moved back out of the disk image: ${mount} is not mounted from it\n`, 2); return; }
    await new Promise((r) => setTimeout(r, 250 << i));
  }
  dsk.st.loadMs = performance.now() - t0;
  if (!dsk.loaded) { dsk.dead = true; if (dsk.openRel) { dsk.openRel(); dsk.openRel = null; } post(`[host] disk image unavailable: ${mount} is RAM-only\n`, 2); return; }
  if (dsk.migrate) await dskMigrate(dsk.migrate);
}
async function dskLegacyNow(store) { try { const sd = await (await navigator.storage.getDirectory()).getDirectoryHandle(store, { create: true }); return (await dskMarker(sd, 'legacy.json')) !== null; } catch (_) { return false; } }
// Every kernel that has the image mounted (any tab, the terminal page) holds this lock SHARED for
// its lifetime; dskExport takes it EXCLUSIVE, if available: the workspace moves back out of the
// image only when no other session could still write to it (or would keep reading an image that
// was emptied under it). A busy export keeps the image and the host tries again at its next start.
const dskOpenName = () => 'walios-image-open:' + dsk.store;
function dskOpenHold() {   // -> resolves once the shared hold is granted
  if (dsk.openRel || dsk.dead) return Promise.resolve();
  if (dsk.openP) return dsk.openP;
  return (dsk.openP = new Promise((granted) => {
    try { navigator.locks.request(dskOpenName(), { mode: 'shared' }, () => { granted(); return new Promise((res) => { dsk.openRel = res; }); }).catch(() => granted()); }
    catch (_) { granted(); }
  }).finally(() => { dsk.openP = null; }));
}
// ---- migration: the workspace's plain OPFS files into a new image ----
// Before the image, /root was plain OPFS (the bridge), with modes, mtimes, owners and symlink
// marks in IndexedDB (walios-fsmeta). The first kernel that mounts an image with no
// 'migrated.json' beside it appends every workspace file as image records, inside the image
// lock, then writes the marker. Originals stay where they are (nothing is deleted).
//  - 'migrating' is written first: an image with records but neither marker predates the
//    migration (a test profile) and is left alone; a 'migrating' without 'migrated.json' is a
//    migration that stopped half way, and runs again (records only overwrite).
//  - A workspace over DSK_MIG_MAX bytes is not migrated: 'legacy.json' tells the host to keep
//    the bridge for /root in this browser.
const DSK_EAGER_MAX = 32 << 20;   // the largest workspace moved into the image without shared handles (contents in RAM)
const DSK_MIG_MAX = 1024 * 1024 * 1024, DSK_BS = '';
const DSK_MT = '\u0000mt:', DSK_IN = '\u0000in:', DSK_OW = '\u0000ow:';
function dskLegacyMeta() {   // { modes, mt, ow } from the bridge's IndexedDB, or empty maps
  const out = { modes: new Map(), mt: new Map(), ow: new Map() };
  if (typeof indexedDB === 'undefined') return Promise.resolve(out);
  return new Promise((resolve) => {
    let req, done = false; const fin = () => { if (!done) { done = true; resolve(out); } };
    setTimeout(fin, 8000);
    try { req = indexedDB.open('walios-fsmeta', 1); } catch (_) { return fin(); }
    req.onupgradeneeded = () => { try { req.result.createObjectStore('modes'); } catch (_) {} };   // as the bridge makes it
    req.onerror = fin;
    req.onsuccess = () => {
      const db = req.result; let tx;
      try { tx = db.transaction('modes', 'readonly'); } catch (_) { db.close(); return fin(); }
      const st = tx.objectStore('modes'), rk = st.getAllKeys(), rv = st.getAll();
      tx.oncomplete = () => {
        const ks = rk.result || [], vs = rv.result || [];
        for (let i = 0; i < ks.length; i++) {
          const k = ks[i]; if (typeof k !== 'string') continue;
          if (k.startsWith(DSK_MT)) { if (Array.isArray(vs[i])) out.mt.set(k.slice(DSK_MT.length), vs[i]); }
          else if (k.startsWith(DSK_OW)) { if (Array.isArray(vs[i])) out.ow.set(k.slice(DSK_OW.length), vs[i]); }
          else if (!k.startsWith(DSK_IN)) out.modes.set(k, vs[i] | 0);
        }
        db.close(); fin();
      };
      tx.onerror = tx.onabort = () => { db.close(); fin(); };
    };
  });
}
async function dskMarker(dir, name, body) {
  if (body === undefined) { try { const f = await (await dir.getFileHandle(name)).getFile(); return await f.text(); } catch (_) { return null; } }
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable(); await w.write(body); await w.close();
}
async function dskMigrate(o) {
  const skip = new Set([APP_DIR, dsk.store, ...(o.skip || [])].filter(Boolean));
  dsk.inflight++;   // the lock stays here for the whole walk
  const job = async () => {
    await dskAcquire();
    const from = Date.now();   // plain files changed after this were not (or not surely) moved in
    const root = await navigator.storage.getDirectory(), sd = await root.getDirectoryHandle(dsk.store, { create: true });
    if (await dskMarker(sd, 'migrated.json') !== null || await dskMarker(sd, 'legacy.json') !== null) return;
    dskPass('migrate-check', 'dirty');   // the image as it is now
    const rerun = await dskMarker(sd, 'migrating') !== null;
    if (!rerun && dsk.end > DSK_HDR) { await dskMarker(sd, 'migrated.json', JSON.stringify({ at: Date.now(), from, skipped: 'the image already had entries' })); return; }
    // what is there: [opfs rel, handle, kind]
    const list = [], stack = [['', root]];
    let total = 0;
    while (stack.length) {
      const [rel, dh] = stack.pop();
      for await (const [name, h] of dh.entries()) {
        if (!rel && skip.has(name)) continue;
        if (name.startsWith('.walios-mv-')) continue;   // a bridge rename's leftover
        const r = rel ? rel + '/' + name : name;
        if (h.kind === 'directory') { list.push([r, h, 'd']); stack.push([r, h]); }
        else { let size = 0; try { size = (await h.getFile()).size; } catch (_) {} total += size; list.push([r, h, 'f']); }
      }
    }
    if (total > (o.max || DSK_MIG_MAX)) {
      await dskMarker(sd, 'legacy.json', JSON.stringify({ at: Date.now(), bytes: total, entries: list.length }));
      post(`[host] the workspace (${(total / 1048576).toFixed(0)} MB) is too large for the disk image; /root stays on the OPFS bridge in this browser\n`, 2);
      dsk.dead = true; return;
    }
    // Without shared handles and without blob reads every kernel keeps all the image's contents
    // in its RAM: only a small workspace moves there; a bigger one stays on the bridge, whose
    // memory does not grow with the workspace (iOS ends a tab long before).
    if (!dskLazy() && total > (o.eagerMax || DSK_EAGER_MAX)) {
      await dskMarker(sd, 'legacy.json', JSON.stringify({ at: Date.now(), reason: 'no-shared-handles', bytes: total, entries: list.length, max: o.eagerMax || DSK_EAGER_MAX }));
      post(`[host] the workspace (${(total / 1048576).toFixed(0)} MB) would be held in RAM by every session in this browser (no shared file handles); /root stays on the OPFS bridge
`, 2);
      dsk.dead = true; return;
    }
    // room? The originals stay in plain OPFS (the way back, dskExport) and the image grows to a
    // few times the workspace between compactions: a workspace that does not fit 4x more stays on the bridge.
    try {
      const e = await navigator.storage.estimate();
      if (e && e.quota && e.usage + total * 4 + 64 * 1048576 > (o.quota || e.quota)) {   // x4: the originals stay, the log grows to ~3x live before a compaction, which writes the live set again
        await dskMarker(sd, 'legacy.json', JSON.stringify({ at: Date.now(), reason: 'quota', bytes: total, entries: list.length, usage: e.usage, quota: o.quota || e.quota }));
        post(`[host] the workspace (${(total / 1048576).toFixed(0)} MB) does not fit a second time in this browser's storage (${(e.usage / 1048576).toFixed(0)} of ${((o.quota || e.quota) / 1048576).toFixed(0)} MB used); /root stays on the OPFS bridge\n`, 2);
        dsk.dead = true; return;
      }
    } catch (_) {}
    await dskMarker(sd, 'migrating', String(Date.now()));
    const meta = await dskLegacyMeta();
    const hs = dsk.hold, act = dskGen(hs.hb) > dskGen(hs.ha) ? hs.hb : hs.ha;
    if (!dskGen(act)) { act.truncate(0); dskHeader(act, 1, true); act.flush(); }
    let at = act.getSize(), W = dskWriter(), files = 0, bytes = 0;
    const failed = [], now = Date.now();
    const flush = () => { if (!W.count) return; const recs = W.out(); const n = act.write(recs, { at }); act.flush();
      if (n !== recs.length) throw new Error(`ENOSPC: the migration wrote ${n} of ${recs.length} bytes; it runs again at the next start`);
      at += recs.length; W = dskWriter(); };
    const moved = new Map();   // kernel path -> size, checked in the image before migrated.json
    const ip = (r) => dsk.iunder + r.split(DSK_BS).join('\\');
    const own = (r) => { const v = meta.ow.get(r); return v ? [v[0] >>> 0, v[1] >>> 0] : [0, 0]; };
    list.sort((a, b) => (a[0] < b[0] ? -1 : 1));   // parents first
    // progress for the host (e.g. a start-up progress bar): files and bytes moved so far,
    // at most ~5 times a second, and once at the start and the end of the copy
    const nf = list.reduce((n, x) => n + (x[2] === 'f' ? 1 : 0), 0);
    let progAt = 0;
    const prog = (last, phase) => { const t = Date.now(); if (!last && t - progAt < 200) return; progAt = t;
      try { self.postMessage({ t: 'disk-migrate-progress', phase: phase || 'copy', files, totalFiles: nf, bytes, totalBytes: total }); } catch (_) {} };
    prog(true);
    for (const [r, h, kind] of list) {
      const [uid, gid] = own(r), mode = meta.modes.get(r);
      if (kind === 'd') { W.begin(DSK_T.DIR, ip(r), true); dskMeta(W, { mode: mode !== undefined ? mode & 0o7777 : 0o755, uid, gid, mtime: now, ctime: now, atime: now, flags: 0 }); W.end(); continue; }
      let file = null;
      for (let i = 0; i < 3 && !file; i++) { try { file = await h.getFile(); } catch (_) { await new Promise((res) => setTimeout(res, 200)); } }
      let data = null; if (file) { try { data = new Uint8Array(await file.arrayBuffer()); } catch (_) {} }
      if (!data) { failed.push(r); continue; }
      const mt = meta.mt.get(r), mtime = mt && mt[1] === file.lastModified ? mt[0] : file.lastModified;
      if (mode !== undefined && (mode & 0o170000) === 0o120000) {   // a symlink: the file holds its target
        W.begin(DSK_T.SYM, ip(r), true); dskMeta(W, { mode: mode & 0o177777, uid, gid, mtime, ctime: mtime, atime: mtime, flags: 0 }); W.str(td.decode(data)); W.end();
      } else {
        W.begin(DSK_T.FILE, ip(r), true); dskMeta(W, { mode: 0o100000 | (mode !== undefined ? mode & 0o7777 : 0o644), uid, gid, mtime, ctime: mtime, atime: mtime, flags: 0 }); W.bytes(data); W.end();
      }
      files++; bytes += data.length; moved.set(ip(r), data.length);
      prog(false);
      if (W.size() > 32 * 1024 * 1024) flush();
    }
    flush();
    prog(true, 'check');   // copied; the image is read back and checked
    dskPass('migrate', 'dirty');   // takes the new records in as another kernel's
    let missing = 0, first = '';
    for (const [kp, size] of moved) { const e = dsk.saved.get(dsk.under + kp.slice(dsk.iunder.length)); if (!e || (e.k === 'f' && e.size !== size)) { if (!missing++) first = kp; } }   // (dsk.saved: the image's index; 'files' is this job's counter here)
    if (missing) throw new Error(`EIO: ${missing} migrated files are not in the image as written (${first}); the migration runs again at the next start`);
    await dskMarker(sd, 'migrated.json', JSON.stringify({ at: Date.now(), from, files, bytes, failed }));
    try { await sd.removeEntry('migrating'); } catch (_) {}
    post(`[host] workspace moved into the disk image: ${files} files, ${(bytes / 1048576).toFixed(1)} MB${failed.length ? `; ${failed.length} could not be read and stay only as plain OPFS files (${failed.slice(0, 3).join(', ')})` : ''}\n`, 2);
    try { self.postMessage({ t: 'disk-migrated', files, bytes, failed }); } catch (_) {}
  };
  const p = dsk.q.then(job, job); dsk.q = p.catch(() => {});
  try { await p; }
  catch (e) { dsk.st.errors++; dsk.st.lastErr = String(e && e.message || e); post('[host] disk image migration failed: ' + dsk.st.lastErr + '\n', 2); }
  finally { dsk.inflight--; if (dsk.wanted && !dsk.inflight) dskRelease(); }
}
// ---- the way back: the image's workspace into plain OPFS again ----
// The rollback of the disk image (the host's fsop 'export'): plain OPFS becomes what the image
// holds -- every file, directory and symlink written as the OPFS bridge keeps them (a symlink
// is a small file holding its target; modes, mtimes and owners in walios-fsmeta), and what the
// image no longer has (deleted since the migration) removed. Then the image is emptied and
// 'legacy.json' says why, so the host keeps the bridge for /root and a later image-enabled
// start migrates afresh. Runs inside the image lock; the host does it before any chat kernel.
const DSK_EXPORT_WAIT = 15000;
async function dskExport(o) {
  if (dsk.openP) await dsk.openP;   // (its own grant must land first, or the exclusive request queues behind it)
  if (dsk.openRel) { dsk.openRel(); dsk.openRel = null; }   // this kernel's own shared hold
  let res = null;
  try {
    // wait a while: a page that just reloaded still holds the lock until its old kernels are gone
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), o.lockWaitMs || DSK_EXPORT_WAIT);
    try { await navigator.locks.request(dskOpenName(), { mode: 'exclusive', signal: ac.signal }, async () => { clearTimeout(t); res = await dskExportRun(o); }); }
    catch (e) { if (e && e.name === 'AbortError') res = { ok: false, error: 'EBUSY: another tab or terminal still has the disk image open; the image is kept (the next start tries again)' }; else throw e; }
  } catch (e) { res = { ok: false, error: 'export failed: ' + String(e && e.message || e) }; }
  if (!dsk.dead) dskOpenHold();
  return res || { ok: false, error: 'export did not run' };
}
async function dskExportRun(o) {
  const skip = new Set([APP_DIR, dsk.store, ...(o.skip || [])].filter(Boolean));
  dsk.inflight++;
  let out = null;
  const job = async () => {
    await dskAcquire();
    const root = await navigator.storage.getDirectory(), sd = await root.getDirectoryHandle(dsk.store, { create: true });
    // Another tab may have moved the workspace out while this one waited for the lock: then the
    // image is empty and this kernel's view is stale -- nothing to do (never write it out again).
    if ((await dskMarker(sd, 'legacy.json')) !== null || (await dskMarker(sd, 'migrated.json')) === null) {
      dsk.dead = true; dsk.legacy = true;
      out = { ok: true, already: true, files: 0, bytes: 0, same: 0, removed: 0, kept: [] };
      post('[host] the workspace was already moved back to plain OPFS (another tab)\n', 2); return;
    }
    const pr = dskPass('export', 'dirty');   // every kernel's last writes are in this kernel's view
    if (pr || dsk.dead) { out = { ok: false, error: `EIO: the disk image could not be read for the export (${dsk.st.lastErr || 'pass ' + pr}); the image is kept` }; return; }
    // Plain files changed after the migration began were written by a tab still running the
    // release before the image: they are kept. One the image also has (different bytes) goes to
    // <name>.conflict-<stamp> before the image's version takes its name; one the image does not
    // have stays where it is. (Without a migration time nothing counts as newer.)
    let since = Infinity;
    try { const mg = JSON.parse(await dskMarker(sd, 'migrated.json') || 'null'); if (mg && (mg.from || mg.at)) since = mg.from || mg.at; } catch (_) {}
    // a plain file the catch-up already took in (dskCatchup, catchup.json 'to') is in the image: not again
    try { const cu = JSON.parse(await dskMarker(sd, 'catchup.json') || 'null'); if (cu && cu.to > since && since !== Infinity) since = cu.to; } catch (_) {}
    const stamp = Date.now().toString(36);
    const newer = async (h) => { try { return (await h.getFile()).lastModified > since; } catch (_) { return false; } };
    const newerInside = async (dh) => { for await (const [, h] of dh.entries()) { if (h.kind === 'directory' ? await newerInside(h) : await newer(h)) return true; } return false; };
    const conflictCopy = async (dh, name, h) => {   // the plain file's bytes beside it, before it is replaced or removed
      const f = await h.getFile(); const w = await (await dh.getFileHandle(name + '.conflict-' + stamp, { create: true })).createWritable(); await w.write(f); await w.close();
      kept.push(name + '.conflict-' + stamp);
    };
    const kept = [];
    // what the image holds, workspace-relative: [rel, 'd' | 'f' | 's', meta, file]
    const want = [], wantSet = new Set(), stack = [dsk.mount];
    while (stack.length) {
      const p = stack.pop(), kids = dirs.get(p); if (!kids) continue;
      for (const name of kids) {
        const c = p === '/' ? '/' + name : p + '/' + name, r = dskRelOf(c);
        if (r === null || dskSkip(c) || skip.has(r.split('/')[0])) continue;
        const or = r.split('\\').join(DSK_BS);   // OPFS refuses '\' (opfs-worker S)
        if (dirs.has(c)) { want.push([or, 'd', dskDirMeta(c)]); wantSet.add(or); stack.push(c); continue; }
        const f = files.get(c); if (!f || f.fnode || f.dev || f.sock || f.br !== undefined) continue;
        want.push([or, f.sym !== undefined ? 's' : 'f', dskFileMeta(f), f]); wantSet.add(or);
      }
    }
    want.sort((a, b) => (a[0] < b[0] ? -1 : 1));   // parents first
    const wantKind = new Map(want.map((w) => [w[0], w[1] === 'd' ? 'directory' : 'file']));
    // plain OPFS as it is: what goes (not in the image, or a file where the image has a folder
    // and back), and the files that are there
    const gone = [], have = new Map(), walk = [['', root]];
    while (walk.length) {
      const [rel, dh] = walk.pop();
      for await (const [name, h] of dh.entries()) {
        if (!rel && skip.has(name)) continue;
        const r = rel ? rel + '/' + name : name;
        if (wantKind.get(r) !== h.kind) {
          if (!wantKind.has(r)) {   // not in the image: kept if an old-release tab wrote it (or in it)
            if (h.kind === 'directory' ? await newerInside(h) : await newer(h)) { kept.push(r); if (h.kind === 'directory') walk.push([r, h]); continue; }
            gone.push([dh, name, null, r]);
          } else gone.push([dh, name, h, r]);   // a file where the image has a folder, or back
        }
        else if (h.kind === 'directory') walk.push([r, h]);
        else have.set(r, [h, dh, name]);
      }
    }
    // the files to write: a file whose bytes plain OPFS already has (the original, unchanged since
    // the migration) is not written again -- a rollback soon after the migration writes little
    const todo = []; let need = 0, same = 0;
    for (const w of want) {
      if (w[1] === 'd') continue;
      const data = w[1] === 's' ? te.encode(String(w[3].sym)) : dskExportBytes(w[3], w[0]);
      const hv = have.get(w[0]), h = hv ? hv[0] : null;
      if (h) {
        let eq = false;
        try { const f = await h.getFile(); if (f.size === data.length) { const b = new Uint8Array(await f.arrayBuffer()); eq = true; for (let i = 0; i < b.length; i++) if (b[i] !== data[i]) { eq = false; break; } } } catch (_) {}
        if (eq) { w.push(h, null); same++; continue; }
        if (await newer(h)) {   // an old-release tab changed it after the migration
          if ((w[2].ctime || 0) <= since) { w.push(h, null); kept.push(w[0]); continue; }   // the image did not: the tab's version stays
          await conflictCopy(hv[1], hv[2], h);   // both did: the image's version takes the name, the tab's goes beside it
        }
      }
      w.push(h || null, data); need += data.length; todo.push(w);
    }
    // room for it? (OPFS writes a file to a temporary copy first)
    try {
      const e = await navigator.storage.estimate();
      if (e && e.quota && e.usage + need * 1.1 + 64 * 1048576 > e.quota) {
        out = { ok: false, error: `ENOSPC: writing ${(need / 1048576).toFixed(0)} MB back needs more storage than this browser allows (${(e.usage / 1048576).toFixed(0)} of ${(e.quota / 1048576).toFixed(0)} MB used); the image is kept`, need };
        return;
      }
    } catch (_) {}
    let removed = 0; const removedRel = new Set();
    for (const [dh, n, h, r] of gone) {
      try {
        if (h) {   // a kind change: an old-release tab's newer plain file is copied aside first
          if (h.kind === 'file' && await newer(h)) await conflictCopy(dh, n, h);
          else if (h.kind === 'directory' && await newerInside(h)) { kept.push(r); continue; }   // the image's file then cannot take this name: it fails below and the image is kept
        }
        await dh.removeEntry(n, { recursive: true }); removed++; if (r) removedRel.add(r);
      } catch (_) {}
    }
    // write the image's entries; their metadata as the bridge records it
    const dirH = new Map([['', root]]);
    const dirOf = async (r) => {
      if (dirH.has(r)) return dirH.get(r);
      const i = r.lastIndexOf('/'), par = await dirOf(i < 0 ? '' : r.slice(0, i));
      const h = await par.getDirectoryHandle(i < 0 ? r : r.slice(i + 1), { create: true }); dirH.set(r, h); return h;
    };
    const rec = [];   // [key, value | undefined (delete)]
    let nf = 0, bytes = 0; const failed = [];
    for (const [r, k, m, , h0, data] of want) {
      try {
        if (k === 'd') {
          await dirOf(r);
          rec.push([r, (m.mode & 0o7777) !== 0o755 ? m.mode & 0o7777 : undefined]);
        } else {
          let fh = h0;
          if (data) {
            const i = r.lastIndexOf('/'), dh = await dirOf(i < 0 ? '' : r.slice(0, i));
            fh = await dh.getFileHandle(i < 0 ? r : r.slice(i + 1), { create: true });
            const w = await fh.createWritable(); await w.write(data); await w.close();
            nf++; bytes += data.length;
          }
          const lm = (await fh.getFile()).lastModified;
          rec.push([r, k === 's' ? ((m.mode & 0o7777) | 0o120000) : ((m.mode & 0o7777) !== 0o644 ? m.mode & 0o7777 : undefined)]);
          rec.push([DSK_MT + r, [m.mtime, lm]]);
        }
        rec.push([DSK_OW + r, (m.uid || m.gid) ? [m.uid >>> 0, m.gid >>> 0] : undefined]);
      } catch (e) { failed.push(r); }
    }
    // walios-fsmeta: drop the old records of the exported part, then write the new ones
    const keptSet = new Set(kept), isKept = (r) => { for (let i = r.length; i > 0; i = r.lastIndexOf('/', i - 1)) { const q = r.slice(0, i); if (removedRel.has(q)) return false; if (keptSet.has(q)) return true; } return false; };
    const metaErr = await new Promise((resolve) => {
      let req; const fin = (e) => resolve(e || null);
      try { req = indexedDB.open('walios-fsmeta', 1); } catch (e) { return fin('open: ' + (e && e.message || e)); }
      req.onupgradeneeded = () => { try { req.result.createObjectStore('modes'); } catch (_) {} };
      req.onerror = () => fin('open: ' + (req.error && req.error.message || 'error'));
      req.onblocked = () => fin('open: blocked');
      req.onsuccess = () => {
        const db = req.result; let tx;
        try { tx = db.transaction('modes', 'readwrite'); } catch (e) { db.close(); return fin('transaction: ' + (e && e.message || e)); }
        const st = tx.objectStore('modes'), kq = st.getAllKeys();
        kq.onsuccess = () => {
          for (const key of kq.result || []) {
            if (typeof key !== 'string') continue;
            const r = key.startsWith(DSK_MT) ? key.slice(DSK_MT.length) : key.startsWith(DSK_OW) ? key.slice(DSK_OW.length) : key.startsWith(DSK_IN) ? key.slice(DSK_IN.length) : key;
            if (!skip.has(r.split('/')[0]) && !isKept(r)) st.delete(key);
          }
          for (const [key, v] of rec) if (v !== undefined) st.put(v, key);
        };
        tx.oncomplete = () => { db.close(); fin(null); };
        tx.onerror = tx.onabort = () => { const e = tx.error; db.close(); fin('write: ' + (e && e.message || 'aborted')); };
      };
    });
    if (metaErr) { out = { ok: false, error: `EIO: the files' modes and owners (walios-fsmeta) could not be written (${metaErr}); the image is kept`, files: nf, bytes }; return; }
    if (failed.length) { out = { ok: false, error: `EIO: ${failed.length} entries could not be written back (${failed.slice(0, 3).join(', ')}); the image is kept`, files: nf, bytes, failed }; return; }
    // the image emptied (a later migration starts afresh), and why /root is plain OPFS again
    await dskMarker(sd, 'legacy.json', JSON.stringify({ at: Date.now(), reason: 'rollback', files: nf, bytes, same, removed, kept: kept.length }));
    for (const n of ['migrated.json', 'migrating']) { try { await sd.removeEntry(n); } catch (_) {} }
    const hs = dsk.hold; try { hs.ha.truncate(0); hs.ha.flush(); hs.hb.truncate(0); hs.hb.flush(); } catch (e) { post('[host] emptying the disk image failed (it stays unused: legacy.json): ' + (e && e.message || e) + '\n', 2); }
    dsk.dead = true;   // this kernel never writes the image again
    out = { ok: true, files: nf, bytes, same, removed, kept };
    if (kept.length) post(`[host] kept ${kept.length} plain files written by a tab on the release before the image (${kept.slice(0, 3).join(', ')})\n`, 2);
    post(`[host] workspace moved back to plain OPFS: ${nf} files written (${(bytes / 1048576).toFixed(1)} MB), ${same} unchanged, ${removed} stale entries removed\n`, 2);
  };
  const p = dsk.q.then(job, job); dsk.q = p.catch(() => {});
  try { await p; }
  catch (e) { dsk.st.errors++; dsk.st.lastErr = String(e && e.message || e); out = { ok: false, error: 'export failed: ' + dsk.st.lastErr }; }
  finally { dsk.inflight--; if (dsk.hold && (dsk.wanted || dsk.dead) && !dsk.inflight) dskRelease(); }
  return out || { ok: false, error: 'export did not run' };
}
// A tab still running the release before the image keeps writing plain OPFS after this browser
// moved into the image (nothing makes an open page reload). The host runs this at each start in
// image mode: plain workspace files changed since the migration began (or since the last catch-up)
// come into the image -- a file the image does not have is added; one the image has not changed
// since the migration takes the tab's version; one both changed keeps the image's version and gets
// the tab's beside it as <name>.conflict-<stamp>. (A file the tab deleted stays in the image.)
async function dskCatchup(o) {
  const skip = new Set([APP_DIR, dsk.store, ...(o.skip || [])].filter(Boolean));
  const root = await navigator.storage.getDirectory(), sd = await root.getDirectoryHandle(dsk.store, { create: true });
  let mig = null, cu = null;
  try { mig = JSON.parse(await dskMarker(sd, 'migrated.json') || 'null'); } catch (_) {}
  try { cu = JSON.parse(await dskMarker(sd, 'catchup.json') || 'null'); } catch (_) {}
  const from = mig && (mig.from || mig.at);
  if (!from || (await dskMarker(sd, 'legacy.json')) !== null) return { ok: true, imported: 0 };
  const since = Math.max(from, (cu && cu.to) || 0), t0 = Date.now(), stamp = t0.toString(36);
  const found = [], walk = [['', root]]; let unread = 0;
  while (walk.length) {
    const [rel, dh] = walk.pop();
    for await (const [name, h] of dh.entries()) {
      if (!rel && skip.has(name)) continue;
      if (name.startsWith('.walios-mv-')) continue;
      const r = rel ? rel + '/' + name : name;
      if (h.kind === 'directory') { walk.push([r, h]); continue; }
      let f = null; try { f = await h.getFile(); } catch (_) { unread++; }
      if (f && f.lastModified > since) found.push([r, f]);
    }
  }
  const done = [];
  for (const [r, file] of found) {
    const kp = dsk.under + r.split(DSK_BS).join('\\');
    if (dskSkip(kp)) continue;
    let data; try { data = new Uint8Array(await file.arrayBuffer()); } catch (_) { unread++; continue; }
    const g = files.get(kp);
    let to = kp;
    if (g && g.sym === undefined && g.br === undefined && !g.fnode && !g.dev && !g.sock) {
      const cur = g.lzOut ? dskLzRead(g, 0, g.size) : dskFileBytes(g);
      if (cur.length === data.length) { let eq = true; for (let i = 0; i < data.length; i++) if (cur[i] !== data[i]) { eq = false; break; } if (eq) continue; }
      if ((g.ctimeMs || 0) <= from) { truncFile(g, 0); fileWrite(g, 0, data); g.mtimeMs = file.lastModified; g.dv = (g.dv | 0) + 1; dskDirty++; done.push(r); continue; }
      to = kp + '.conflict-' + stamp;
    } else if (g || dirs.has(kp)) to = kp + '.conflict-' + stamp;
    if (to !== kp) {   // the same conflict copy from an earlier start (its mark did not move): not again
      const pi = kp.lastIndexOf('/'), par = pi > 0 ? kp.slice(0, pi) : '/', base = kp.slice(pi + 1) + '.conflict-';
      let dup = false;
      for (const nm of dirs.get(par) || []) {
        if (!nm.startsWith(base)) continue;
        const c = files.get(par === '/' ? '/' + nm : par + '/' + nm);
        if (!c || c.size !== data.length || c.sym !== undefined) continue;
        const cb = c.lzOut ? dskLzRead(c, 0, c.size) : dskFileBytes(c);
        if (cb.length === data.length) { let eq = true; for (let j = 0; j < data.length; j++) if (cb[j] !== data[j]) { eq = false; break; } if (eq) { dup = true; break; } }
      }
      if (dup) continue;
    }
    const i = to.lastIndexOf('/'); if (i > 0) mkdirp(to.slice(0, i));
    if (files.has(to)) rmEntry(to);
    dskPlace(to); addFile(to, data, 0o100644);
    const n = files.get(to); if (n) { n.mtimeMs = file.lastModified; n.dv = (n.dv | 0) + 1; dskDirty++; }
    done.push(to === kp ? r : r + ' (conflict copy)');
  }
  const sr = done.length ? await dskSync('catchup') : 0;
  if (!sr && !unread && !dsk.dead) await dskMarker(sd, 'catchup.json', JSON.stringify({ to: t0, imported: done.length }));   // (else the next start looks again from the old mark)
  if (done.length) post(`[host] took in ${done.length} plain files written by a tab on the release before the image (${done.slice(0, 3).join(', ')})\n`, 2);
  return { ok: true, imported: done.length, files: done.slice(0, 50) };
}
function dskStatText() {
  if (!dsk) return 'none\n';
  const s = dsk.st;
  return `mount ${dsk.mount}\nstore ${dsk.store}\nfile ${dsk.name} gen ${dsk.gen}\nbytes ${dsk.end}\nentries ${dsk.saved.size}\nload_ms ${s.loadMs.toFixed(1)}\npasses ${s.passes}\nscans ${s.scans}\nmissed ${s.missed} ${s.lastMissed}\nopens ${s.opens}\nhandoffs ${s.handoffs}\nopen_ms ${s.openMs.toFixed(1)}\nscan_ms ${s.scanMs.toFixed(1)}\nread_ms ${s.readMs.toFixed(1)}\nwrite_ms ${s.writeMs.toFixed(1)}\nrecords ${s.records}\ncompactions ${s.compactions}\ncompact_ms ${s.compactMs.toFixed(1)}\ntorn ${s.torn}\nerrors ${s.errors}\nshared ${dsk.shared ? 1 : 0}\nblob ${dsk.blob ? 1 : 0}\nblob_reads ${s.blobReads}\nblob_help ${s.blobHelp}\nblob_hits ${s.blobHits}\nlazy_reads ${s.lzReads}\nlazy_bytes ${s.lzBytes}\nlazy_ms ${s.lzMs.toFixed(1)}\nreadahead_hits ${s.raHits}\nconflicts ${s.conflicts}\nwindow_hits ${s.iwHits}\nwindow_fills ${s.iwFills}\nresident ${s.resident}\nevicted ${s.evicted}\nresident_max ${dsk.resMax}\nlast ${s.last}\nlast_error ${s.lastErr}\n`;
}
// Host file operations on the image ({t:'fsop'}): the app's read_file / write_file for paths
// outside the bridge mount. Paths are absolute kernel paths.
async function dskFsop(m) {
  const reply = (o) => { try { self.postMessage(Object.assign({ t: 'fsop-r', id: m.id }, o)); } catch (_) {} };
  try {
    if (m.opfs) { opfsMount = norm(m.opfs, '/'); mkdirp(opfsMount); mountSetOpfs(opfsMount); }
    opfsAlsoSet(m.opfsAlso);
    if (m.disk && !dsk) await dskMount(norm(m.disk, '/'), m.diskStore || '.walios-image', { prefix: m.diskPrefix, writable: m.diskWritable, migrate: m.diskMigrate, as: m.diskAs, cache: m.diskCache, share: m.diskShare, blob: m.diskBlob });
    if (m.op === 'export') {   // the rollback: the image's workspace back into plain OPFS (dskExport)
      if (dsk && dsk.dead && !dsk.legacy && await dskLegacyNow(dsk.store)) dsk.legacy = true;
      if (dsk && dsk.legacy) return reply({ ok: true, already: true, files: 0, bytes: 0, same: 0, removed: 0, kept: [] });   // moved out already (another tab)
      if (!dsk || dsk.dead) return reply({ ok: false, error: 'no disk image here' });
      return reply(await dskExport({ skip: m.skip }));
    }
    if (m.op === 'state') {   // the host's start-up check: is /root the image here (after any migration)?
      if (!dsk) return reply({ ok: true, image: false });
      let legacy = null, mig = null;
      try { const sd = await (await navigator.storage.getDirectory()).getDirectoryHandle(dsk.store, { create: true }); legacy = await dskMarker(sd, 'legacy.json'); mig = await dskMarker(sd, 'migrated.json'); } catch (_) {}
      return reply({ ok: true, image: !dsk.dead && !legacy && mig !== null, broken: !!(dsk.dead && !legacy && mig !== null && !dsk.legacy), legacy: legacy ? JSON.parse(legacy) : null, migrated: mig ? JSON.parse(mig) : null });
    }
    if (!dsk || dsk.dead) return reply({ ok: false, error: 'EIO: no disk image' });
    await dskSync('fsop-read');
    if (m.op === 'catchup') return reply(await dskCatchup(m));   // plain files an older-release tab wrote since the migration
    const onImg = (q) => (q === dsk.mount || q.startsWith(dsk.under)) && !dskSkip(q);
    const p = norm(String(m.path || ''), '/');
    if (!onImg(p)) return reply({ ok: false, error: 'EXDEV: not on the disk image' });
    if (m.op === 'walk') {   // everything under p: [{ path (relative to p), type, size, mtime }]
      if (!dirs.has(p)) return reply({ ok: false, error: files.has(p) ? 'ENOTDIR' : 'ENOENT' });
      const out = [], stack = [p], MAX = 500000;
      while (stack.length && out.length < MAX) {
        const d = stack.pop();
        for (const n of dirs.get(d) || []) {
          const c = d === '/' ? '/' + n : d + '/' + n; if (dskSkip(c)) continue;
          const f = files.get(c), r = c.slice(p.length + 1);
          if (dirs.has(c)) { out.push({ path: r, type: 'dir', size: 0, mtime: dirMtimes.get(c) || 0 }); stack.push(c); }
          else if (f) out.push({ path: r, type: f.sym !== undefined ? 'link' : 'file', size: f.size, mtime: f.mtimeMs });
        }
      }
      return reply({ ok: true, entries: out, more: stack.length > 0 });
    }
    if (m.op === 'mv') {   // rename a file or a folder within the image
      const to = norm(String(m.to || ''), '/');
      if (!onImg(to) || to === dsk.mount || p === dsk.mount) return reply({ ok: false, error: 'EXDEV: not on the disk image' });
      if (!files.has(p) && !dirs.has(p)) return reply({ ok: false, error: 'ENOENT' });
      if (to === p) return reply({ ok: true });
      if (to.startsWith(p + '/')) return reply({ ok: false, error: 'EINVAL: into itself' });
      if (files.has(to) || dirs.has(to)) { if (!m.overwrite) return reply({ ok: false, error: 'EEXIST' }); if (dirs.has(to)) dskRmTree(to); if (dirs.has(to)) rmEntry(to); else if (files.has(to)) rmEntry(to); }
      const now = Date.now();   // ctime, as rename(2): the catch-up and the export see a renamed file as changed here
      if (files.has(p)) { const f = files.get(p); rmEntry(p); dskPlace(to); files.set(to, f); f.ctimeMs = now; f.dv = (f.dv | 0) + 1; dskDirty++; }
      else {
        const moves = [], ds = [], stack = [p];
        while (stack.length) { const d = stack.pop(); ds.push(d); for (const n of dirs.get(d) || []) { const c = d + '/' + n; if (dirs.has(c)) stack.push(c); else if (files.has(c)) moves.push(c); } }
        for (const d of ds) { const nd = to + d.slice(p.length); mkdirp(nd); if (dirModes.has(d)) dirModes.set(nd, dirModes.get(d)); if (dirOwners.has(d)) dirOwners.set(nd, dirOwners.get(d)); if (dirMtimes.has(d)) dirMtimes.set(nd, dirMtimes.get(d)); }
        for (const c of moves) { const f = files.get(c), nc = to + c.slice(p.length); rmEntry(c); dskPlace(nc); files.set(nc, f); f.ctimeMs = now; f.dv = (f.dv | 0) + 1; dskDirty++; }
        dskRmTree(p); if (dirs.has(p)) rmEntry(p);
      }
      if (await dskSync('fsop-mv') || dsk.dead) return reply({ ok: false, error: dsk.dead ? 'EIO: the disk image is gone' : 'EIO: the disk image could not be saved (' + (dsk.st.lastErr || 'pass failed') + ')' });
      return reply({ ok: true });
    }
    if (m.op === 'stat') {
      if (dirs.has(p)) return reply({ ok: true, type: 'dir', size: 0, mtime: dirMtimes.get(p) || 0 });
      const f = files.get(p); if (!f) return reply({ ok: false, error: 'ENOENT' });
      return reply({ ok: true, type: f.sym !== undefined ? 'link' : 'file', size: f.size, mtime: f.mtimeMs });
    }
    if (m.op === 'list') {
      const kids = dirs.get(p); if (!kids) return reply({ ok: false, error: dirs.has(p) ? 'EIO' : 'ENOENT' });
      return reply({ ok: true, entries: [...kids].map((n) => { const c = p + '/' + n, f = files.get(c); return { name: n, type: dirs.has(c) ? 'dir' : f && f.sym !== undefined ? 'link' : 'file', size: f ? f.size : 0, mtime: f ? f.mtimeMs : (dirMtimes.get(c) || 0) }; }) });
    }
    if (m.op === 'read') {
      let f = files.get(p), hops = 0;
      while (f && f.sym !== undefined && hops++ < 8) { const t = norm(f.sym, p.slice(0, p.lastIndexOf('/')) || '/'); f = files.get(t); }
      if (!f) return reply({ ok: false, error: dirs.has(p) ? 'EISDIR' : 'ENOENT' });
      const sz = f.size, a = Math.max(0, Math.min(sz, +m.offset || 0)), e = m.length === undefined ? sz : Math.min(sz, a + Math.max(0, +m.length || 0));
      const b = f.lzOut ? dskLzRead(f, a, e - a) : dskFileBytes(f).slice(a, e);
      if (b.length !== e - a || (f.lzOut && fileIoError)) { fileIoError = 0; return reply({ ok: false, error: 'EIO: the disk image could not be read' }); }   // never an empty file as if it were the content
      return reply({ ok: true, data: b.buffer, size: f.size, mtime: f.mtimeMs });
    }
    if (m.op === 'write' || m.op === 'append') {
      if (dirs.has(p)) return reply({ ok: false, error: 'EISDIR' });
      if (p === dsk.mount) return reply({ ok: false, error: 'EISDIR' });
      const u = new Uint8Array(m.data || new ArrayBuffer(0));
      const f = files.get(p);
      if (f && f.sym === undefined && f.br === undefined && !f.fnode && !f.dev && !f.sock) {
        if (m.op === 'write') { truncFile(f, 0); }
        fileWrite(f, m.op === 'append' ? f.size : 0, u);
      } else { if (f) rmEntry(p); dskPlace(p); addFile(p, u.slice(), m.mode || 0o100644); }
      const g = files.get(p); if (m.mtime) { g.mtimeMs = +m.mtime; g.dv = (g.dv | 0) + 1; dskDirty++; }
      if (await dskSync('fsop-write') || dsk.dead) return reply({ ok: false, error: dsk.dead ? 'EIO: the disk image is gone' : 'EIO: the disk image could not be saved (' + (dsk.st.lastErr || 'pass failed') + ')' });
      return reply({ ok: true, size: g.size, mtime: g.mtimeMs });
    }
    if (m.op === 'mkdir') { if (files.has(p)) return reply({ ok: false, error: 'EEXIST' }); mkdirp(p); if (await dskSync('fsop-mkdir') || dsk.dead) return reply({ ok: false, error: dsk.dead ? 'EIO: the disk image is gone' : 'EIO: the disk image could not be saved (' + (dsk.st.lastErr || 'pass failed') + ')' }); return reply({ ok: true }); }
    if (m.op === 'rm') {
      if (p === dsk.mount) return reply({ ok: false, error: 'EPERM: the workspace itself' });
      if (!files.has(p) && !dirs.has(p)) return reply({ ok: false, error: 'ENOENT' });
      if (dirs.has(p)) { if (!m.recursive && (dirs.get(p) || new Set()).size) return reply({ ok: false, error: 'ENOTEMPTY' }); dskRmTree(p); if (dirs.has(p)) rmEntry(p); } else rmEntry(p);
      if (await dskSync('fsop-rm') || dsk.dead) return reply({ ok: false, error: dsk.dead ? 'EIO: the disk image is gone' : 'EIO: the disk image could not be saved (' + (dsk.st.lastErr || 'pass failed') + ')' }); return reply({ ok: true });
    }
    return reply({ ok: false, error: 'EINVAL: op' });
  } catch (e) { reply({ ok: false, error: String(e && e.message || e) }); }
}
// ---- end disk image ------------------------------------------------------------------------
// every structural change of the RAM filesystem counts as a mutation (dskDirty)
for (const M of [files, dirs, dirModes, dirOwners, dirMtimes, dirCtimes]) { const s0 = M.set.bind(M), d0 = M.delete.bind(M); M.set = (k, v) => { if (dskUnder(k)) { dskDirty++; if (M === files && v && typeof v === 'object') v.dsk = 1; } return s0(k, v); }; M.delete = (k) => { if (dskUnder(k)) dskDirty++; return d0(k); }; }
const EMPTY_U8 = new Uint8Array(0);
const ERRNO_NAME = { [-1]: 'EPERM', [-2]: 'ENOENT', [-5]: 'EIO', [-9]: 'EBADF', [-13]: 'EACCES', [-16]: 'EBUSY', [-17]: 'EEXIST', [-22]: 'EINVAL', [-28]: 'ENOSPC', [-39]: 'ENOTEMPTY' };
const ffWarned = new Set();
function ffFailed(op, a0, r) {
  let where = '';
  if (op === OFS.WRITE || op === OFS.TRUNC || op === OFS.CLOSE) { for (const [p, fo] of files) if (fo && fo.brId === a0) { where = p; break; } }
  const what = op === OFS.WRITE ? 'a write to' : op === OFS.TRUNC ? 'truncating' : op === OFS.CLOSE ? 'closing' : 'a change in';
  const key = op + '|' + (where || a0) + '|' + r;
  if (ffWarned.has(key)) return; ffWarned.add(key);
  post('[host] ' + what + ' ' + (where || 'the workspace') + ' FAILED (' + (ERRNO_NAME[r] || ('errno ' + (-r))) + '): the data was NOT saved\n', 2);
}
// ---- modes for OPFS-backed files ------------------------------------------
// OPFS has no modes. The bridge (opfs-worker.js) keeps a sidecar of the ones the
// guest set explicitly and hands them back with each listing; anything without a
// record gets a guess here. chmod used to change RAM only, so `chmod 600 ~/.ssh/id_ed25519`
// was undone by the next boot and ssh refused the key again.
const OPFS_DEFAULT_MODE = 0o100644;
let PRIVATE_DIRS = [];   // host-cfg privateDirs
function opfsGuessMode(rel, guest) {
  if (/(^|\/)\.ssh\//.test(rel)) return 0o100600;     // ssh refuses a world-readable key; sshd wants 0600 host keys
  if (guest && PRIVATE_DIRS.some((d) => guest.startsWith(d + '/'))) return 0o100600;   // host-cfg privateDirs
  if (/\.sh$/.test(rel)) return 0o100755;             // a script by name should be runnable by name
  return OPFS_DEFAULT_MODE;
}
// Persist f.mode for an OPFS-backed file. Called only where the guest ASKED for a
// mode (chmod/fchmod, O_CREAT with a non-default mode, rename keeping attrs), so the
// store holds exceptions, not every file. Best-effort: RAM already has the mode.
function opfsSaveMode(f) {
  if (!f || f.br === undefined || f.br === '') return;
  const br = initOpfs(); if (!br) return;
  try { const pb = te.encode(f.br); br.call(OFS.SETMODE, pb.length, f.sym !== undefined ? 0o120777 : (f.mode & 0o7777), 0, pb); } catch (_) {}
}
// Persist the owner of a /root entry (path p): the bridge keeps non-root owners (OW_KEY in
// opfs-worker.js) and lists them back as `o`. Best-effort, like opfsSaveMode.
function opfsSaveOwner(p, uid, gid) {
  if (!inOpfs(p) || isOpfsTop(p)) return;
  const br = initOpfs(); if (!br) return;
  try { const pb = te.encode(opfsRel(p)); br.call(OFS.SETOWNER, pb.length, uid >>> 0, gid >>> 0, pb); } catch (_) {}
}
// A symlink on the OPFS mount: OPFS has no symlinks, so the bridge stores a small file holding
// the target and marks it S_IFLNK in its mode sidecar (it lists back with `l` = target). It
// used to live in RAM only: gone on the next boot and invisible to other tabs, so a git
// checkout with symlinks lost them. -> errno (0 = ok). The RAM entry is made by the caller.
function opfsSymlink(lp, tgt) {
  opfsFault(lp.slice(0, lp.lastIndexOf('/')) || '/');
  const br = initOpfs(); if (!br) return E.IO;
  const pb = te.encode(opfsRel(lp) + '\0' + tgt);
  const r = br.call(OFS.SYMLINK, pb.length, 0, 0, pb);
  return r.res < 0 ? ioErrno(r.res) : 0;
}
// ---- write-behind for /root files ---------------------------------------------------------
// A write() on /root used to be one bridge request each: a blocking round trip to the bridge
// thread, ~2.4 ms for 4 KB. Now small writes that continue one another are held per
// file (f.wb) and go to the bridge as ONE request, like a page cache's writeback:
//  - any other bridge request first sends every held write (wbWrap), so the bridge sees all
//    requests in the order the guest made them: a read, stat, truncate, rename, fsync or close
//    -- of this file or any other -- always finds the data in place;
//  - a held write is sent when the next write does not continue it, at WB_MAX bytes, when the
//    fd is closed, on fsync, and WB_IDLE_MS after the first held write (other kernels and tabs
//    see it then, as with NFS);
//  - the first write of each open handle goes at once (its failure is that write's); then
//  - a send that fails is kept as f.wbErr and reported by the file's next write, fsync or
//    close (Linux reports writeback errors the same way); write() itself checks what it can at
//    once (the handle opens first, so EACCES/ENOENT/EBADF are immediate).
const WB_MAX = 1 << 20, WB_IDLE_MS = 20;
const wbFiles = new Set();
let wbFlushing = false, wbTimer = 0;
// Held writes are gathered in reused WB_MAX buffers, not a fresh copy per write() joined by a
// third copy at send: those dead copies waited for the GC, and writing a 141 MB file left
// hundreds of MB of them in the tab. The bridge copies the bytes into its SAB window before
// call() returns, so a buffer goes back to the pool at once.
const wbPool = [], WB_POOL_MAX = 4;
const wbBufGet = () => wbPool.pop() || new Uint8Array(WB_MAX);
const wbBufPut = (u8) => { if (wbPool.length < WB_POOL_MAX) wbPool.push(u8); };
function wbFlush(f) {                     // -> 0, or the failure (negative errno), kept in f.wbErr
  const b = f.wb; if (!b) return 0;
  f.wb = null; wbFiles.delete(f);
  const br = initOpfs(); if (!br) { wbBufPut(b.buf); f.wbErr = -E.IO; return f.wbErr; }
  const data = b.buf.subarray(0, b.len);
  const call = br.rawCall || br.call;
  wbFlushing = true;
  try {
    for (let done = 0; done < data.length;) {
      const chunk = Math.min(data.length - done, br.max);
      const r = b.app ? call(OFS.APPEND, b.id, 0, chunk, data.subarray(done, done + chunk)) : call(OFS.WRITE, b.id, b.pos + done, chunk, data.subarray(done, done + chunk));
      if (r.res < 0) { f.wbErr = r.res; ffFailed(b.app ? OFS.APPEND : OFS.WRITE, b.id, r.res); return r.res; }
      if (b.app) { const end = auxBig(r); if (end > f.size) f.size = end; }
      if (r.res === 0) { f.wbErr = -E.IO; return f.wbErr; }
      done += r.res;
    }
  } finally { wbFlushing = false; wbBufPut(b.buf); }
  return 0;
}
function wbFlushAll() { if (wbTimer) { clearTimeout(wbTimer); wbTimer = 0; } for (const f of [...wbFiles]) wbFlush(f); }
function wbWrap(br) {
  const raw = br.call; br.rawCall = raw;
  br.call = (op, a0, a1, a2, bytes) => { if (wbFiles.size && !wbFlushing) wbFlushAll(); return raw(op, a0, a1, a2, bytes); };
  return br;
}
const wbTake = (f) => { const e = f.wbErr || 0; f.wbErr = 0; return e; };   // a held write's failure, reported once
function initOpfs() {
  if (opfsBr) return opfsBr;
  if (!opfsSab) return null;
  const ctl = new Int32Array(opfsSab, 0, 8), bdata = new Uint8Array(opfsSab, 32);
  const call = (op, a0, a1, a2, bytes) => {
    if (bytes) bdata.set(bytes, 0);
    ctl[2] = op; ctl[3] = a0 | 0; ctl[4] = a1 | 0; ctl[5] = a2 | 0; ctl[7] = hi32(a1);
    if (opfsDead) return { res: -E.IO, aux: 0, data: bdata };
    const prev = Atomics.load(ctl, 1);
    Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);
    // Bounded, not forever -- but two different bounds. A bridge that never PICKS UP the
    // request (no OPFS in this browser, a worker that failed to start) used to park the
    // kernel and every guest for good: after 20s with no pickup the store is declared dead
    // and every op fails with EIO. A bridge that picked the request up and is merely slow
    // (opening a cloud-only file downloads it from Dropbox first; a large file on a slow
    // link takes longer than 20s) stamps SLOW_MARK into ctl[5]: then the kernel keeps
    // waiting, up to 10 minutes, and a timeout fails only THAT operation. The first
    // version treated both alike and one slow download disabled /root for the session.
    const SLOW_MARK = 0x7ea7, start = Date.now(); let warned = false, told = false;
    while (Atomics.load(ctl, 1) === prev) {
      // this thread answers nothing meanwhile (a 'stopall' waits): the host is told, so it does not take the kernel for dead
      if (!told && Date.now() - start >= 1000) { told = true; try { self.postMessage({ t: 'bridge-wait', on: true }); } catch {} }
      const waited = Date.now() - start, pickedUp = Atomics.load(ctl, 5) === SLOW_MARK;
      if (!pickedUp && waited >= 20000) {
        opfsDead = true; post('[host] the OPFS bridge did not answer in 20s; /' + (opfsMount || 'root').replace(/^\//, '') + ' is unavailable (EIO) from now on\n', 2);
        // Tell the host: opfsDead is permanent for this kernel, and a warm kernel (the Python
        // REPL, the walios() tool's) used to stay EIO on every /root access until it was reaped.
        // The host retires it like a bridge that reported 'stuck'.
        try { self.postMessage({ t: 'bridge-dead', bridge: 'opfs', ms: waited }); } catch {}
        return { res: -E.IO, aux: 0, data: bdata };
      }
      if (pickedUp && waited >= 600000) { post('[host] an OPFS operation did not finish in 10 minutes (a cloud-only file that would not download?); EIO for this file only\n', 2); return { res: -E.IO, aux: 0, data: bdata }; }
      if (pickedUp && !warned && waited >= 20000) { warned = true; post('[host] still waiting on the OPFS bridge (downloading a cloud-only file from Dropbox?)\n', 2); }
      Atomics.wait(ctl, 1, prev, 1000);
    }
    if (told) { try { self.postMessage({ t: 'bridge-wait', on: false }); } catch {} }
    return { res: ctl[6], aux: ctl[7], auxh: ctl[2], data: bdata };
  };
  opfsBr = wbWrap({ call, max: bdata.length });
  return opfsBr;
}
// NETLINK_ROUTE, answered here (socket(AF_NETLINK, ..., NETLINK_ROUTE)): the one interface a
// walios process has, loopback -- link "lo" (index 1, UP|LOOPBACK|RUNNING), 127.0.0.1/8 and
// ::1/128. Dump requests (RTM_GETLINK, RTM_GETADDR, what musl's getifaddrs/if_nameindex send)
// get the messages plus NLMSG_DONE in one datagram; anything else an NLMSG_ERROR (EOPNOTSUPP).
function nlRouteReply(req, pid) {
  const rv = new DataView(req.buffer, req.byteOffset, req.byteLength);
  const type = req.length >= 16 ? rv.getUint16(4, true) : 0, seq = req.length >= 16 ? rv.getUint32(8, true) : 0;
  const fam = req.length >= 17 ? req[16] : 0, msgs = [];
  const attr = (t, data) => { const b = new Uint8Array((4 + data.length + 3) & ~3); const v = new DataView(b.buffer); v.setUint16(0, 4 + data.length, true); v.setUint16(2, t, true); b.set(data, 4); return b; };
  const msg = (mtype, body, flags) => { const b = new Uint8Array(16 + body.length); const v = new DataView(b.buffer);
    v.setUint32(0, b.length, true); v.setUint16(4, mtype, true); v.setUint16(6, flags, true); v.setUint32(8, seq, true);
    // nlmsg_pid: the requesting socket's port id (Go's NetlinkRIB rejects a reply whose pid is not
    // its getsockname port: "netlinkrib: invalid argument")
    v.setUint32(12, pid >>> 0, true); b.set(body, 16); msgs.push(b); };
  const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
  const str = (s) => concatU8([te.encode(s), new Uint8Array(1)]);
  if (type === 18) {                    // RTM_GETLINK -> RTM_NEWLINK lo
    const ifi = new Uint8Array(16), v = new DataView(ifi.buffer); v.setUint16(2, 772, true); v.setInt32(4, 1, true); v.setUint32(8, 0x49, true);
    msg(16, concatU8([ifi, attr(3, str('lo')), attr(4, u32(65536)), attr(1, new Uint8Array(6)), attr(2, new Uint8Array(6))]), 2);
  } else if (type === 22) {             // RTM_GETADDR -> RTM_NEWADDR 127.0.0.1/8, ::1/128
    const ifa = (family, plen) => { const b = new Uint8Array(8); b[0] = family; b[1] = plen; b[2] = 0x80; b[3] = 254; new DataView(b.buffer).setUint32(4, 1, true); return b; };
    if (fam === 0 || fam === 2) { const ip = new Uint8Array([127, 0, 0, 1]); msg(20, concatU8([ifa(2, 8), attr(1, ip), attr(2, ip), attr(3, str('lo'))]), 2); }
    if (fam === 0 || fam === 10) { const ip = new Uint8Array(16); ip[15] = 1; msg(20, concatU8([ifa(10, 128), attr(1, ip)]), 2); }
  } else {                              // NLMSG_ERROR: -EOPNOTSUPP + the request's header
    const e = new Uint8Array(4 + 16); new DataView(e.buffer).setInt32(0, -95, true); e.set(req.subarray(0, 16), 4); msg(2, e, 0);
    return concatU8(msgs);
  }
  msg(3, u32(0), 2);                    // NLMSG_DONE
  return concatU8(msgs);
}
// (always a boolean: with no mount, `opfsMount && ...` was undefined, and link()'s same-filesystem
//  check `(f.br !== undefined) !== inOpfs(pb)` read false !== undefined as two filesystems --
//  every hard link failed EXDEV in a kernel without an OPFS mount; Xvfb's lock file among them)
const opfsAlsoOf = (p) => { for (const a of opfsAlso) if (p === a[0] || p.startsWith(a[0] + '/')) return a; return null; };
const inOpfs = (p) => (!!opfsMount && (p === opfsMount || p.startsWith(opfsMount + '/'))) || (opfsAlso.length > 0 && opfsAlsoOf(p) !== null);
const opfsTop = (p) => { const a = opfsAlsoOf(p); return a ? a[0] : opfsMount; };   // the bridge folder p (inOpfs) is in
const isOpfsTop = (p) => p === opfsMount || opfsAlso.some((a) => p === a[0]);
const opfsRel = (p) => { const a = opfsAlsoOf(p); return a ? a[1] + p.slice(a[0].length) : p === opfsMount ? '' : p.slice(opfsMount.length + 1); };
const opfsAbs = (rel) => { for (const a of opfsAlso) if (rel === a[1] || rel.startsWith(a[1] + '/')) return a[0] + rel.slice(a[1].length); return opfsMount + '/' + rel; };
function opfsPathOp(op, rel, rel2) {
  const br = initOpfs(); if (!br) return -E.NOSYS;
  const pb = te.encode(rel2 !== undefined ? rel + '\0' + rel2 : rel);
  return br.call(op, pb.length, 0, 0, pb).res;
}
// A listing taken before the current run started (opfsEpoch) is always refreshed, so a
// warm kernel still sees what other kernels, the host app and the sync changed between
// runs. Within a run, refresh=false keeps a listing that still answers the lookup.
let opfsEpoch = 0;
// Drop a directory that is gone from OPFS from the VFS, with everything under it. The prune
// below used to drop a vanished directory only when it was EMPTY here, so a directory the
// host, the sync or another kernel deleted stayed listed -- children, files and all -- for
// the life of this kernel (`find` kept printing dc/a/b/c/f after `rm -rf dc/a/b` elsewhere,
// and opening it failed). Kept, as for single files: a file a process still has open (its
// handle keeps the bytes, as on Linux) and RAM-only entries; a directory stays while
// anything under it is kept. Returns true when something was kept.
// May the VFS drop an OPFS file the store no longer lists? Yes, unless a process has it open AND
// the bridge never opened it: a file created here and not written yet is not in the store until
// its first write. One the bridge HAS opened was there, so another kernel (or tab, or the sync)
// deleted or renamed it: the PATH goes, as on Linux -- open fds keep their file object, and its
// bridge id follows a rename / answers an error after a delete. Keeping the path used to leave a
// moved file listed under its old name, and re-opening that name reused the id of the moved file.
const opfsGone = (f) => f.br !== undefined && !f.pendingFrom && (!!f.brId || !opfsFileInUse(f));
// ---- link() on the mount, made cheap -------------------------------------------------------
// OPFS has no hard links, so a link is a COPY (opfs-worker OP.LINK). But git links EVERY object
// it writes (tmp_obj -> objects/xx/..., then unlinks the tmp): a copy each time made `git add`
// and commits ~30% slower than the rename git fell back to while link() was EPERM. So link()
// only records the new name as a pending alias of the source (files entry with pendingFrom),
// and the copy is made later -- unless the SOURCE is unlinked first, git's case: then the
// store file is simply renamed to the new name. Anything else that touches either name (open,
// rename, chmod, utime, truncate), a 100 ms timer, or the end of the run makes the copy.
const pendingLinks = new Map();       // new path -> { src: source file object, timer }

// ---- inotify ----
// inotify_init1 gives an fd whose handle carries `tfd` (the count + waiters object eventfd and
// timerfd use), so poll/select/epoll/close need nothing new: count = queued events. `ino` holds
// the instance: its watches (wd -> { path, mask }) and the queue of encoded events. Watches are
// kept by PATH (the kernel has no inodes for RAM files); a rename moves every watch under the old
// name to the new one, as Linux's inode watches would follow it.
// Events come from Process.sys (inoSys): a syscall that changes the tree is looked at before it
// runs (paths, did the file exist, is it a directory) and its events are queued once it succeeds.
// Covered: CREATE DELETE MODIFY ATTRIB OPEN CLOSE_WRITE CLOSE_NOWRITE MOVED_FROM/TO (with cookie)
// DELETE_SELF MOVE_SELF IGNORED, ISDIR, ONESHOT, MASK_ADD/MASK_CREATE, ONLYDIR/DONT_FOLLOW, the
// overflow event. Not: IN_ACCESS (every read would pay for it), changes made outside the guest
// (a file the host app edited under /root). GLib's file monitors (GTK, XFCE) use it.
const IN = { ACCESS: 1, MODIFY: 2, ATTRIB: 4, CLOSE_WRITE: 8, CLOSE_NOWRITE: 0x10, OPEN: 0x20, MOVED_FROM: 0x40, MOVED_TO: 0x80,
  CREATE: 0x100, DELETE: 0x200, DELETE_SELF: 0x400, MOVE_SELF: 0x800, Q_OVERFLOW: 0x4000, IGNORED: 0x8000,
  ONLYDIR: 0x1000000, DONT_FOLLOW: 0x2000000, EXCL_UNLINK: 0x4000000, MASK_CREATE: 0x10000000, MASK_ADD: 0x20000000, ISDIR: 0x40000000, ONESHOT: 0x80000000 };
const IN_ALL = 0xfff, IN_QMAX = 16384;        // fs.inotify.max_queued_events
const inoWatches = new Map();                 // path -> Set of { ino, wd }
let inoLive = 0, inoCookie = 1;               // live watches; rename cookie counter
const inoEnc = new TextEncoder();
function inoQueue(ino, wd, mask, cookie, name) {
  const q = ino.q, last = q[q.length - 1];
  // Linux folds an event identical to the last unread one (a run of write()s = one MODIFY)
  if (last && last.wd === wd && last.mask === mask && last.cookie === cookie && last.name === name) return;
  if (q.length >= IN_QMAX) { if (!last || last.mask !== IN.Q_OVERFLOW) q.push({ wd: -1, mask: IN.Q_OVERFLOW, cookie: 0, name: '' }); }
  else q.push({ wd, mask, cookie, name });
  ino.tfd.count = q.length;
  const w = ino.tfd.waiters; ino.tfd.waiters = []; for (const f of w) f('ev');
}
function inoUnwatch(ino, wd, why) {           // drop a watch; IN_IGNORED tells the reader
  const w = ino.wds.get(wd); if (!w) return;
  ino.wds.delete(wd); inoLive--;
  const s = inoWatches.get(w.path); if (s) { for (const x of s) if (x.ino === ino && x.wd === wd) s.delete(x); if (!s.size) inoWatches.delete(w.path); }
  if (why !== 'close') inoQueue(ino, wd, IN.IGNORED, 0, '');
}
// one event: on the path's own watches (no name) and on its directory's (with the name)
function inoEmit(path, mask, opts) {
  const isDir = !!(opts && opts.dir), cookie = (opts && opts.cookie) || 0;
  const fire = (p, name, selfOnly) => {
    const s = inoWatches.get(p); if (!s) return;
    for (const { ino, wd } of [...s]) { const w = ino.wds.get(wd); if (!w || !(w.mask & mask)) continue;
      if (selfOnly === false && (mask & (IN.DELETE_SELF | IN.MOVE_SELF))) continue;
      inoQueue(ino, wd, mask | (isDir ? IN.ISDIR : 0), cookie, name);
      if (w.mask & IN.ONESHOT) inoUnwatch(ino, wd); }
  };
  if (!(mask & (IN.CREATE | IN.DELETE | IN.MOVED_FROM | IN.MOVED_TO))) fire(path, '', true);   // self events
  if (path !== '/' && !(mask & (IN.DELETE_SELF | IN.MOVE_SELF))) {
    const i = path.lastIndexOf('/'); fire(path.slice(0, i) || '/', path.slice(i + 1), false);
  }
}
function inoSelfGone(path) {                  // a deleted name: DELETE_SELF + IGNORED for watches on it
  const s = inoWatches.get(path); if (!s) return;
  for (const { ino, wd } of [...s]) { const w = ino.wds.get(wd); if (w && (w.mask & IN.DELETE_SELF)) inoQueue(ino, wd, IN.DELETE_SELF, 0, ''); inoUnwatch(ino, wd); }
}
function inoRekey(from, to) {                 // rename: watches follow the moved file/tree
  for (const [p, s] of [...inoWatches]) {
    if (p !== from && !p.startsWith(from + '/')) continue;
    const np = to + p.slice(from.length);
    inoWatches.delete(p);
    const t = inoWatches.get(np) || new Set(); for (const x of s) { t.add(x); const w = x.ino.wds.get(x.wd); if (w) w.path = np; } inoWatches.set(np, t);
  }
}
function inoCloseFd(h) {                      // the instance's last fd closed: its watches go
  const ino = h.ino; if (--ino.refs > 0) return;
  for (const wd of [...ino.wds.keys()]) inoUnwatch(ino, wd, 'close');
}
// CLOSE_WRITE/CLOSE_NOWRITE when the LAST fd of an open file goes (dup'd copies share h.off, as
// they share the file offset): a shell's `echo x > f` closes its first fd before writing through
// the dup on fd 1 -- reported then, the close came before the MODIFY. Also from dup2 over an fd
// and from a process exiting with files open (releaseFds), as on Linux.
function inoClosed(fdMap, h, fd) {
  if (!inoLive || !h || !(h.file || h.dir) || !h.path) return;
  if (h.off) for (const [g, x] of fdMap) if (g !== fd && x && x.off === h.off) return;
  inoEmit(h.path, h.file && h.acc ? IN.CLOSE_WRITE : IN.CLOSE_NOWRITE, { dir: !!h.dir });
}
function inoRead(S, h, buf, len) {            // whole events only; EINVAL if the first does not fit
  const ino = h.ino, out = []; let n = 0;
  while (ino.q.length) {
    const e = ino.q[0], nb = e.name ? inoEnc.encode(e.name) : null;
    const nlen = nb ? (nb.length + 1 + 15) & ~15 : 0, sz = 16 + nlen;
    if (n + sz > len) { if (!n) return err(E.INVAL); break; }
    const rec = new Uint8Array(sz), dv = new DataView(rec.buffer);
    dv.setInt32(0, e.wd, true); dv.setUint32(4, e.mask >>> 0, true); dv.setUint32(8, e.cookie >>> 0, true); dv.setUint32(12, nlen, true);
    if (nb) rec.set(nb, 16);
    out.push(rec); n += sz; ino.q.shift();
  }
  ino.tfd.count = ino.q.length;
  if (!n) return err(E.AGAIN);
  let o = 0; for (const r of out) { S.wbytes(buf + o, r); o += r.length; }
  return BigInt(n);
}
// Process.sys while any watch is live: work out what the call will change, run it, queue events.
const INO_SYS = new Set(['open', 'openat', 'creat', 'close', 'write', 'pwrite64', 'pwrite', 'writev', 'pwritev', 'pwritev2', 'ftruncate', 'truncate', 'truncate64',
  'fallocate', 'sendfile', 'copy_file_range', 'unlink', 'unlinkat', 'rmdir', 'mkdir', 'mkdirat', 'mknod', 'mknodat', 'rename', 'renameat', 'renameat2',
  'link', 'linkat', 'symlink', 'symlinkat', 'chmod', 'fchmod', 'fchmodat', 'fchmodat2', 'chown', 'lchown', 'fchown', 'fchownat', 'utimensat', 'utimes', 'futimesat', 'dup2', 'dup3']);
function inoSys(S, name, a) {
  if (S._inoDepth || !INO_SYS.has(name)) return S.sys0(name, a);
  const P = (dirfd, ptr) => { try { return S.atPath(dirfd, S.cstr(ptr)); } catch { return null; } };
  const isDir = (p) => p != null && dirs.has(p), exists = (p) => p != null && (dirs.has(p) || files.has(p));
  const fdPath = (fd) => { const h = S.fds.get(fd); return h && (h.file || h.dir) && h.path ? h.path : null; };
  const ev = [];   // [path, mask, opts] queued after success
  switch (name) {
    case 'open': case 'openat': case 'creat': {
      const p = name === 'openat' ? P(a[0], a[1]) : P(-100, a[0]), fl = name === 'creat' ? 0o1101 : (name === 'open' ? a[1] : a[2]) | 0;
      const was = exists(p);
      ev.push(['@open', p, was, fl]); break; }
    case 'close': { const h = S.fds.get(a[0]); if (h && (h.file || h.dir) && h.path) ev.push(['@close', h, a[0] | 0]); break; }
    case 'dup2': case 'dup3': { const h = S.fds.get(a[1] | 0); if (h && (a[0] | 0) !== (a[1] | 0) && (h.file || h.dir) && h.path) ev.push(['@close', h, a[1] | 0]); break; }
    case 'write': case 'pwrite64': case 'pwrite': case 'writev': case 'pwritev': case 'pwritev2': case 'ftruncate': case 'fallocate': case 'sendfile': {
      const p = fdPath(a[0]); if (p) ev.push([p, IN.MODIFY]); break; }
    case 'copy_file_range': { const p = fdPath(a[2]); if (p) ev.push([p, IN.MODIFY]); break; }
    case 'truncate': case 'truncate64': { const p = P(-100, a[0]); if (p) ev.push([S.follow(p), IN.MODIFY]); break; }
    case 'fchmod': case 'fchown': { const h = S.fds.get(a[0]); if (h && h.path) ev.push([h.path, IN.ATTRIB, { dir: !!h.dir }]); break; }
    case 'chmod': case 'chown': { const p = P(-100, a[0]); if (p) { const r = S.follow(p); ev.push([r, IN.ATTRIB, { dir: isDir(r) }]); } break; }
    case 'lchown': { const p = P(-100, a[0]); if (p) ev.push([p, IN.ATTRIB, { dir: isDir(p) }]); break; }
    case 'fchmodat': case 'fchmodat2': case 'fchownat': { const p = P(a[0], a[1]); const nf = name === 'fchownat' ? (a[4] | 0) & 0x100 : name === 'fchmodat2' ? (a[3] | 0) & 0x100 : 0;
      if (p) { const r = nf ? p : S.follow(p); ev.push([r, IN.ATTRIB, { dir: isDir(r) }]); } break; }
    case 'utimensat': case 'futimesat': case 'utimes': {
      let p = name === 'utimes' ? P(-100, a[0]) : (a[1] ? P(a[0], a[1]) : fdPath(a[0]));
      if (p) { if (!(name === 'utimensat' && ((a[3] | 0) & 0x100)) && a[1]) p = S.follow(p); ev.push([p, IN.ATTRIB, { dir: isDir(p) }]); } break; }
    case 'mkdir': case 'mkdirat': { const p = name === 'mkdir' ? P(-100, a[0]) : P(a[0], a[1]); if (p) ev.push([p, IN.CREATE, { dir: true }]); break; }
    case 'mknod': case 'mknodat': case 'symlink': case 'symlinkat': case 'link': case 'linkat': {
      const p = name === 'mknod' ? P(-100, a[0]) : name === 'mknodat' ? P(a[0], a[1]) : name === 'symlink' ? P(-100, a[1]) : name === 'symlinkat' ? P(a[1], a[2])
        : name === 'link' ? P(-100, a[1]) : P(a[2], a[3]);
      if (p) ev.push([p, IN.CREATE]); break; }
    case 'unlink': case 'rmdir': case 'unlinkat': {
      const p = name === 'unlinkat' ? P(a[0], a[1]) : P(-100, a[0]);
      if (p) { const d = isDir(p); ev.push([p, IN.DELETE, { dir: d }], ['@gone', p]); } break; }
    case 'rename': case 'renameat': case 'renameat2': {
      const p = name === 'rename' ? P(-100, a[0]) : P(a[0], a[1]), q = name === 'rename' ? P(-100, a[1]) : P(a[2], a[3]);
      if (p && q && p !== q) { const d = isDir(p), c = inoCookie++, over = exists(q) && !((name === 'renameat2') && ((a[4] | 0) & 2));
        ev.push(['@rename', p, q, d, c, over]); } break; }
  }
  S._inoDepth = 1;
  let r; try { r = S.sys0(name, a); } finally { S._inoDepth = 0; }
  if (typeof r !== 'bigint' || r < 0n) return r;   // failed (or a FUSE promise: not ours to watch)
  for (const e of ev) {
    if (e[0] === '@open') { const [, p, was, fl] = e; if (p == null) continue;
      const rp = dirs.has(p) ? p : S.follow(p);
      if (!was && (fl & 0o100)) inoEmit(rp, IN.CREATE);
      else if (!dirs.has(rp) && (fl & 0o1000) && (fl & 3)) inoEmit(rp, IN.MODIFY);
      inoEmit(rp, IN.OPEN, { dir: dirs.has(rp) }); continue; }
    if (e[0] === '@gone') { inoSelfGone(e[1]); continue; }
    if (e[0] === '@close') { inoClosed(S.fds, e[1], e[2]); continue; }
    if (e[0] === '@rename') { const [, p, q, d, c, over] = e;
      if (over) inoSelfGone(q);
      inoEmit(p, IN.MOVED_FROM, { dir: d, cookie: c }); inoEmit(q, IN.MOVED_TO, { dir: d, cookie: c });
      const s = inoWatches.get(p); if (s) for (const { ino, wd } of [...s]) { const w = ino.wds.get(wd); if (w && (w.mask & IN.MOVE_SELF)) inoQueue(ino, wd, IN.MOVE_SELF, 0, ''); }
      inoRekey(p, q); continue; }
    inoEmit(e[0], e[1], e[2]);
  }
  return r;
}
function linkMaterialize(pb) {        // make the pending alias pb a real store file (copy of its source)
  const pl = pendingLinks.get(pb); if (!pl) return;
  const fa = files.get(pb);
  if (!fa || fa.pendingFrom !== pl.src) { clearTimeout(pl.timer); pendingLinks.delete(pb); return; }
  const br = initOpfs();
  let ok = false;
  if (br) {
    const pbb = te.encode(pl.src.br + '\0' + opfsRel(pb));
    const r = br.call(OFS.LINK, pbb.length, 0, 0, pbb);
    ok = r.res >= 0 || r.res === -E.EXIST;
    if (!ok) post(`[host] link: could not copy ${pb} (errno ${-r.res}); the new name is dropped\n`, 2);
    // The copy carries the mtime OPFS has for the source -- its flush time, which can be a
    // second past the write time this kernel reports for it. A hard link is one inode, so pin
    // the copy to the source's time as this kernel knows it (t7701: objects loosened from a
    // pack got the pack's time, and its link reported a second later).
    if (r.res >= 0 && fa.mtimeMs !== undefined) {
      const ms = Math.max(0, Math.round(fa.mtimeMs)), nb = te.encode(opfsRel(pb));
      try { const r2 = br.call(OFS.SETMTIME, nb.length, Math.floor(ms / 1000) | 0, ms % 1000, nb); if (r2.res >= 0) fa.opfsM = ms; } catch (_) {}
    }
  }
  if (ok && (fa.uid || fa.gid)) opfsSaveOwner(pb, fa.uid | 0, fa.gid | 0);   // OP.LINK copies the mode, not the owner
  clearTimeout(pl.timer); pendingLinks.delete(pb); delete fa.pendingFrom;
  if (!ok) { rmEntry(pb); if (fa.nlinkRef) linkDrop(fa); }
}
// The names of a /root hard link are separate store files (copies, above) and separate file
// objects here, but ONE inode to the guest: nlinkRef.peers holds every name's object, and
// mode, owner and ctime changes go to all of them (pjdfstest link/00: chmod/chown through one
// name, lstat through another). A RAM link is the same object under both names: no peers.
const linkPeers = (f) => (f.nlinkRef && f.nlinkRef.peers) ? [...f.nlinkRef.peers] : [f];
function linkCtime(f) { const t = Date.now(); for (const g of linkPeers(f)) g.ctimeMs = t; f.ctimeMs = t; }
function linkDrop(f) {                 // f's name is gone: one link fewer for the others, ctime moves
  const ref = f.nlinkRef;
  if (ref && ref.n > 1) { ref.n--; if (ref.peers) ref.peers.delete(f); } else f.unlinked = true;
  linkCtime(f);
}
function linkSwap(of, nf) {            // a renamed /root file: the new object is the same inode
  const ref = of.nlinkRef; if (!ref) return;
  nf.nlinkRef = ref; if (of.linkIno) nf.linkIno = of.linkIno;
  if (ref.peers) { ref.peers.delete(of); ref.peers.add(nf); }
}
// A link made by an earlier kernel: the bridge lists each name with its other names (h, paths
// below the mount) and how many there are in all (hn, names outside this kernel's folder too).
// The names become one inode here as if this kernel had linked them -- one nlinkRef with every
// name's object in peers -- so st_nlink counts them and a write through one name reaches the
// others' store files (linkMirror). Every peer is faulted in first: a name not listed yet would
// miss those writes. An object whose join throws stays in linkUnjoined, and the next path
// lookup (opfsFault) tries again.
const linkUnjoined = new Set(); let linkJoining = false;
function linkJoinAll() {
  linkJoining = true;
  try { for (const f of [...linkUnjoined]) linkJoin(f); } finally { linkJoining = false; }
}
function linkJoin(f) {
  const peers = f.hlPeers;
  if (!peers || f.br === undefined || f.unlinked) { linkUnjoined.delete(f); delete f.hlPeers; return; }
  const at = opfsAbs;
  for (const q of peers) if (!files.has(at(q))) opfsFault(at(q), false);
  linkUnjoined.delete(f); delete f.hlPeers;
  let ref = null;
  for (const q of peers) { const g = files.get(at(q)); if (g && g !== f && g.nlinkRef && g.nlinkRef.peers) { ref = g.nlinkRef; break; } }
  if (!ref) ref = f.nlinkRef && f.nlinkRef.peers ? f.nlinkRef : { n: 1, peers: new Set([f]) };
  const join = (g) => {
    if (g.nlinkRef === ref) { ref.peers.add(g); return; }
    const old = g.nlinkRef && g.nlinkRef.peers ? [...g.nlinkRef.peers] : [g];
    for (const h of old) { h.nlinkRef = ref; ref.peers.add(h); }
  };
  join(f);
  for (const q of peers) { const g = files.get(at(q)); if (g && g !== f && g.br !== undefined && g.sym === undefined && !g.unlinked) join(g); }
  ref.n = Math.max(ref.n | 0, f.hlN | 0, ref.peers.size);
  if (f.pino === undefined) for (const g of ref.peers) if (g !== f && g.pino !== undefined) { f.pino = g.pino; break; }
}
const fileAbs = (g) => g.br !== undefined ? opfsAbs(g.br) : null;
// ...and the CONTENT: the store keeps one file per name, so a write or truncate through one name
// is made on the other names' store files too (in this kernel; another kernel, or this one after
// a restart, sees separate files with the same bytes up to then). A name still pending (a link
// not copied yet, pendingFrom) needs nothing: its copy is made from the source, writes included.
function linkDataPeers(f) {
  const ref = f.nlinkRef; if (!ref || !ref.peers || ref.peers.size < 2) return null;
  const out = []; for (const g of ref.peers) if (g !== f && g.br !== undefined && !g.pendingFrom && !g.unlinked) out.push(g);
  return out.length ? out : null;
}
function linkMirror(f, fn) {        // fn(peer, its bridge handle id) for each other stored name
  const peers = linkDataPeers(f); if (!peers) return;
  for (const g of peers) { const gid = opfsHandle(g, true); if (gid) { fn(g, gid); opfsMaybeRelease(g); } }   // (no fd holds g: give its lock back)
}
function linkFlushFrom(f) { if (f && pendingLinks.size) for (const [pb, pl] of [...pendingLinks]) if (pl.src === f) linkMaterialize(pb); }
function linkFlushPath(p) {           // before anything changes p: settle the links it is part of
  if (!pendingLinks.size) return;
  const f = files.get(p); if (!f) return;
  if (f.pendingFrom) linkMaterialize(p);
  linkFlushFrom(f);
}
function linkTimer(pb) {
  return setTimeout(function tick() {
    try { linkMaterialize(pb); } catch (_) {}
  }, 100);
}
function opfsDropTree(c) {
  let kept = false;
  const kids = dirs.get(c);
  if (kids) for (const n of [...kids]) {
    const cc = c + '/' + n, f = files.get(cc);
    if (f) { if (opfsGone(f)) { files.delete(cc); kids.delete(n); } else kept = true; }
    else if (dirs.has(cc)) { if (opfsDropTree(cc)) kept = true; else kids.delete(n); }
    else kids.delete(n);
  }
  if (!kept) { dirs.delete(c); opfsLoaded.delete(c); }
  return kept;
}
// force: re-read even a fresh listing, AS a refresh (getdents at the start of every
// enumeration). It used to clear the listing's stamp instead, which made the re-read look
// like a first listing -- and a first listing prunes nothing, so a file deleted mid-run
// kept showing in `ls` and still passed `[ -e ]`.
// A listing that just FAILED is not asked again for OPFS_FAIL_MS (it is deliberately not cached
// as an answer): a bridge that answers every request EIO at once (stalled, poisoned) is not asked
// again and again by every lookup.
const opfsListFailed = new Map(), OPFS_FAIL_MS = 2000;
function opfsLoadDir(p, refresh = true, force = false) {   // merge one directory's OPFS listing
  const now = Date.now(), at = opfsLoaded.get(p);
  const ft = opfsListFailed.get(p); if (ft !== undefined && now - ft < OPFS_FAIL_MS) return;
  if (!force && at !== undefined && at >= opfsEpoch && (!refresh || now - at < OPFS_LIST_TTL)) return; opfsLoaded.set(p, now);
  const br = initOpfs(); if (!br) return;
  const pb = te.encode(opfsRel(p));
  const r = br.call(OFS.READDIR, pb.length, 0, 0, pb);
  // A failed listing used to return silently, and the directory then looked EMPTY --
  // indistinguishable from one that really has no files, which is exactly how a sync
  // problem gets misread as missing data. The realistic cause is the bridge's fixed
  // buffer: opfs-worker answers EINVAL when the JSON listing does not fit (~1MB, so
  // roughly 20k entries), and any OPFS error lands here too. Say so.
  // A scoped bridge whose folder does not exist yet (a fresh browser: nothing written there):
  // the mount is empty, not unreadable. Listed again at the next TTL, as any listing.
  if (r.res === -E.NOENT && ((p === opfsMount && opfsScope) || (isOpfsTop(p) && p !== opfsMount))) return;
  if (r.res === -E.NOENT && p !== opfsMount) {
    // The directory is gone (not local, not in the cloud index). It used to stay in the
    // VFS as it was last seen, with a "will look empty but may not be" warning -- and
    // everything under it kept listing. Drop it like the prune does.
    if (!opfsDropTree(p)) { const parent = p.slice(0, p.lastIndexOf('/')) || '/'; const pd = dirs.get(parent); if (pd) pd.delete(p.slice(p.lastIndexOf('/') + 1)); }
    else opfsLoaded.delete(p);
    return;
  }
  if (r.res < 0) {
    // Deliberately NOT prefixed '[host]': the terminal routes those to console.debug,
    // which Chrome hides unless Verbose is enabled, so the one message that explains an
    // empty-looking directory was invisible exactly when it mattered. Without the prefix
    // it lands on the terminal itself, next to the `ls` that produced nothing.
    if (!opfsListWarned.has(p)) { opfsListWarned.add(p);
      post('walios: OPFS listing of /' + opfsRel(p) + ' failed (errno ' + (-r.res)
           + ') - this directory will look empty but may not be\n', 2); }
    opfsLoaded.delete(p);            // do not cache a failure as if it were an answer
    opfsListFailed.set(p, Date.now());   // ... but do not ask again at once (see OPFS_FAIL_MS)
    if (opfsListFailed.size > 1000) opfsListFailed.clear();
    return;
  }
  // aux = how many of these entries exist ONLY in Dropbox and cannot be fetched
  // right now (no usable token in this tab). They ARE listed -- an empty-looking
  // directory is the worse lie -- but say once, per directory, why opening one
  // will fail, instead of leaving the guest to hit EIO file by file.
  if (r.aux > 0 && !opfsCloudWarned.has(p)) {
    opfsCloudWarned.add(p);
    post('walios: ' + r.aux + ' file(s) in /' + opfsRel(p) + ' live only in Dropbox and this tab has no'
         + ' valid token - they are listed but cannot be read until the app reconnects to Dropbox'
         + String.fromCharCode(10), 2);
  }
  mkdirp(p);
  const seen = new Set();
  for (const e of JSON.parse(td.decode(r.data.slice(0, r.res)))) { // slice: TextDecoder rejects SAB views
    if (p === opfsMount && e.n === ORPHAN_DIR) continue;   // unlinked files still open (orphanPark): no name
    const child = p + '/' + e.n; seen.add(e.n);
    // The entry changed KIND since we last looked (rm -rf x && echo > x elsewhere, or the
    // reverse): drop the stale one first, or the VFS held both and the directory won --
    // `cat x` said "Is a directory" about a file. Anything still open stays (see opfsDropTree).
    if (e.d) {
      if (e.p !== undefined) dirModes.set(child, e.p & 0o7777);
      if (e.i !== undefined) opfsDirIno.set(child, e.i); else opfsDirIno.delete(child);
      if (e.o) dirOwners.set(child, { uid: e.o[0], gid: e.o[1] }); else dirOwners.delete(child);
      const f = files.get(child);
      if (f && opfsGone(f)) files.delete(child);
      if (!files.has(child)) mkdirp(child);
    } else if (!files.has(child) && dirs.has(child) && opfsDropTree(child)) {
      continue;                        // a process still uses something under the old directory
    }
    if (e.d) continue;
    { const f = files.get(child);
      if (!f) {
        dirs.get(p).add(e.n);
        if (e.l !== undefined && e.p !== undefined && (e.p & 0o170000) === 0o120000) {   // a symlink (see opfsSymlink)
          files.set(child, { br: opfsRel(child), size: te.encode(e.l).length, mtimeMs: e.m, data: null, mode: 0o120777, sym: e.l,
                             ...(e.o ? { uid: e.o[0], gid: e.o[1] } : {}) });
          continue;
        }
        files.set(child, { br: opfsRel(child), size: e.s, mtimeMs: e.m, opfsM: e.m, data: null,
                           mode: e.p !== undefined ? (0o100000 | (e.p & 0o7777)) : opfsGuessMode(opfsRel(child), child),
                           ...(e.i !== undefined ? { pino: e.i } : {}), ...(e.o ? { uid: e.o[0], gid: e.o[1] } : {}) });
        if (Array.isArray(e.h) && e.hn > 1) { const nf = files.get(child); nf.hlPeers = e.h; nf.hlN = e.hn; linkUnjoined.add(nf); }   // a hard link (bridge LK_KEY): linkJoinAll
      } else if (f.br !== undefined && !f.brId && e.s !== undefined) {
        // A file's stat must not change without a write: git's rm/checkout compare stat data
        // without re-reading content. So this kernel's own write keeps the mtime it gave the file
        // (the next listing only RECORDS the lastModified that write produced); a lastModified
        // other than the recorded one means another kernel, the app or the sync rewrote it.
        // (It used to adopt lastModified on every re-listing: `git add f && git rm --cached f`
        // failed 'staged content different' when a listing fell in between.)
        if (f.ownWrite) { f.opfsM = e.m; f.ownWrite = false; if (e.s !== f.size) f.size = e.s; }
        else if (e.m !== f.opfsM || e.s !== f.size) { f.size = e.s; f.mtimeMs = e.m; f.opfsM = e.m; }   // rewritten elsewhere
      }
    }
  }
  // A refresh (not the first listing): entries that are gone from OPFS -- deleted by another
  // kernel or by the sync -- leave the VFS too, unless a process still has the file open
  // (its handle keeps the bytes valid, as on Linux) or it is a RAM-only entry seeded here.
  if (at !== undefined) for (const n of [...dirs.get(p)]) {
    if (seen.has(n)) continue;
    const c = p + '/' + n, f = files.get(c);
    if (f) { if (opfsGone(f)) { files.delete(c); dirs.get(p).delete(n); } }
    else if (dirs.has(c)) { if (!opfsDropTree(c)) dirs.get(p).delete(n); }
  }
  if (linkUnjoined.size && !linkJoining) linkJoinAll();   // hard links just listed: one inode before anyone stats them
}
// Fault in listings along p (and p itself if it is a dir). A listing older than
// OPFS_LIST_TTL used to be re-read on EVERY lookup through it, so a walk that outlived
// the TTL re-listed the same directories once per entry (four `find`s over 6000 files:
// 11.8s, 7.6s after this; profiled, the kernel sat 45% inside bridge calls). Now a directory is re-listed when the
// next step of the path is not in it (something created elsewhere shows up), when it was
// never listed or was listed before this run (opfsEpoch). getdents re-reads the
// directory it enumerates regardless, so ls/find still see every change.
// self=false: p's own contents are not wanted (stat, access): only what is ABOVE it is
// listed. A directory is known from its parent's listing; listing its entries just to say
// "it exists" made `ls` of a folder with 41 subfolders ask the bridge for 44 listings, and a
// walk list every folder it merely passed (2026-11-22: 7.4 s for that `ls` in a PC folder).
function opfsFault(p, self = true) {
  if (!inOpfs(p)) return;
  if (linkUnjoined.size && !linkJoining) linkJoinAll();
  const top = opfsTop(p), segs = p === top ? [] : p.slice(top.length + 1).split('/');
  let cur = top;
  for (let i = 0; ; i++) {
    const next = i < segs.length ? cur + '/' + segs[i] : null;
    if (next === null && !self) break;
    opfsLoadDir(cur, next !== null && !files.has(next) && !dirs.has(next));
    if (next === null || !(dirs.has(next) && !files.has(next))) break;
    cur = next;
  }
}
const opfsOpenFailed = new Set();
// Set by fileRead/fileWrite when the OPFS handle could not be opened (typically a
// file that is still only in Dropbox and could not be fetched). Read and cleared
// by the read/write syscalls, which turn it into EIO -- a short read of zero bytes
// is indistinguishable from an empty file, and that is exactly how "my data is
// gone" gets reported when the data is merely unreachable.
//
// It carries the bridge's real errno (0 = no error), not just "failed": everything used to
// reach the guest as EIO, so a file another worker had locked (EBUSY), one that vanished
// (ENOENT) and a full disk (ENOSPC) all read "OSError: [Errno 5] Input/output error" in
// Python, and the model retried the same call instead of acting on the cause.
let fileIoError = 0;
const ioFailed = () => { const v = fileIoError; fileIoError = 0; return v; };
// A bridge answer as the errno the guest sees. EBADF from the bridge means ITS id is gone
// (the file was unlinked/renamed under an open fd); the guest's fd is still valid, so EIO.
const ioErrno = (res) => (res < 0 && res !== -E.BADF) ? -res : E.IO;
const opfsCloudWarned = new Set();   // dirs we have already reported as holding unreachable cloud files
let opfsOpenErr = 0;                 // errno of the last failed opfsHandle (see fileIoError)
let opfsQuotaWarned = 0;             // when the download-budget note (EDQUOT) was last printed
function opfsHandle(f, create, excl) { // lazily open the per-file bridge handle
  if (f.brId) return f.brId;
  const br = initOpfs(); if (!br) { opfsOpenErr = E.IO; return 0; }
  const pb = te.encode(f.br);
  const r = br.call(OFS.OPEN, pb.length, (create ? 1 : 0) | (excl ? 2 : 0), 0, pb);
  if (r.res <= 0) {
    opfsOpenErr = ioErrno(r.res);
    // EEXIST on an exclusive create is an ANSWER, not a failure: someone holds the lock
    // (git's index.lock in another tab). The caller returns EEXIST and git says so itself.
    if (excl && r.res === -E.EXIST) return 0;
    // A failed open used to read back as ZERO BYTES -- `cat` printed nothing and
    // looked like an empty file. The realistic cause is a file that is still only
    // in the user's Dropbox (listed from the cloud index) whose download failed:
    // no token in this tab, an expired one, or no network. Say which file.
    // EDQUOT: the host's per-command download budget (>>> lean, shellfs) is spent -- grep -r or
    // find -exec over a Dropbox tree opens every file, and each cloud-only one is a download.
    // Said once per command (not once per file), naming the way that downloads nothing.
    if (r.res === -122) {
      if (Date.now() - opfsQuotaWarned > 10000) post('walios: stopped downloading Dropbox files for this command (it opened too many cloud-only files: grep -r / find over Dropbox downloads every file it reads). Use dbx search WORDS [FOLDER] to search names and contents without downloading, then open just the files you need.\n', 2);
      opfsQuotaWarned = Date.now();
      return 0;
    }
    if (!opfsOpenFailed.has(f.br)) {
      opfsOpenFailed.add(f.br);
      // EBUSY: the file is LOCAL and intact but a handle outside this tab's bridge holds it
      // (another tab, the app's own writer) and it is too big to work on a private copy of.
      // That used to print the cloud message below, and a whole git repo "became not a
      // repository" over it.
      if (r.res === -16) post('walios: /' + f.br + ' is locked (open in another tab or by the app) - EBUSY; retry once it is closed there\n', 2);
      // EROFS: a write outside the folders the chat may write in (multi-folder scope, the desktop's
      // read-only /mnt). The program already says "Read-only file system"; nothing about Dropbox.
      else if (r.res === -30) {}
      else post('walios: /' + f.br + ' is in Dropbox but could not be downloaded (errno '
           + (-r.res) + ') - it is NOT empty; the app has to reconnect to Dropbox\n', 2);
    }
    return 0;
  }
  f.brId = r.res;
  if (f.brRel) { clearTimeout(f.brRel); f.brRel = 0; }   // reopened inside the release grace: keep the handle
  // The bridge reports the file's CURRENT size with the handle. Another kernel (the
  // terminal, the REPL, another conversation's walios()) may have rewritten the file since
  // this one listed the directory, and a read is bounded by the cached size.
  { const sz = auxBig(r); if (sz >= 0 && sz !== f.size) f.size = sz; if (sz >= 0) f.sizeAt = Date.now(); }
  return f.brId;
}
// Drop the bridge handle -- the EXCLUSIVE OPFS lock -- once no fd in any process refers to
// the file. Handles used to live until RELEASE at the end of the run (for the terminal:
// until the tab closed), so a file the shell had merely `cat`ed once stayed locked against
// the walios() tool, the Python REPL and every other conversation's kernel: EBUSY on open,
// which git reports as "not a git repository" or "unable to read <object>". A short grace
// keeps git's open/close/open churn on one object from paying a createSyncAccessHandle per
// touch, and a file reopened inside it keeps its handle (see opfsHandle).

// ---- advisory locks: fcntl record locks (POSIX + OFD) and flock ----------------
// fcntl F_SETLK/F_SETLKW/F_GETLK used to fall through to "return 0": every lock was granted,
// so nothing that relied on them (sqlite, pip/filelock, make -j jobservers, lockf in
// scripts) was ever mutually exclusive -- worse than an error. Now:
//   POSIX record locks: byte ranges, owned by the PROCESS, released when it closes ANY fd of
//     the file or exits (Linux semantics, gotchas included).
//   OFD locks (F_OFD_*) and flock(): owned by the open file description (h.off, shared by
//     dup and fork), released by LOCK_UN / F_UNLCK or when the last fd of it closes.
//   flock and fcntl locks are independent, as on Linux.
// Exact within this kernel (all its processes). Across tabs, each kernel's aggregate lock on
// an OPFS file is a Web Lock in the bridge (OFS.LOCK): whole-file, so conservative.
// Blocking variants (F_SETLKW, flock without LOCK_NB) wait in sysAsync, interruptible.
const lockTab = new Map();          // file object -> [{ kind: 'posix'|'ofd'|'flock', owner, w, start, end }]
const lockWaiters = new Set();      // resolvers woken on any unlock in this kernel
function lockWake() { const w = [...lockWaiters]; lockWaiters.clear(); for (const f of w) f('wake'); }
const lkOverlap = (a, s, e) => a.start < e && s < a.end;
// The conflicting lock for a request, or null. Same owner never conflicts; flock and fcntl
// never conflict with each other.
function lockConflict(f, kind, owner, w, s, e) {
  const L = lockTab.get(f); if (!L) return null;
  const fam = kind === 'flock' ? 'flock' : 'rec';
  for (const l of L) {
    if ((l.kind === 'flock' ? 'flock' : 'rec') !== fam) continue;
    if (l.owner === owner && l.kind === kind) continue;
    if (!(w || l.w)) continue;
    if (fam === 'flock' || lkOverlap(l, s, e)) return l;
  }
  return null;
}
// The kernel's aggregate lock on f: 2 any write lock, 1 only read locks, 0 none.
const lockAgg = (f) => { const L = lockTab.get(f); if (!L || !L.length) return 0; return L.some((l) => l.w) ? 2 : 1; };
// Tell the bridge when the aggregate changes (OPFS files only). -> errno (0 = ok)
function lockSync(f, before, after) {
  if (before === after || f.br === undefined) return 0;
  const br = initOpfs(); if (!br) return 0;
  const pb = te.encode(f.br);
  if (!after) { br.call(OFS.UNLOCK, pb.length, 0, 0, pb); return 0; }
  const r = br.call(OFS.LOCK, pb.length, after, 0, pb);
  return r.res < 0 ? -r.res : 0;
}
// Apply a lock/unlock for an owner over [s, e). Returns errno (0 = ok, EAGAIN = busy).
function lockSet(f, kind, owner, type, s, e, pid) {
  const w = type === 1, un = type === 2;
  if (!un && lockConflict(f, kind, owner, w, s, e)) return E.AGAIN;
  const L = lockTab.get(f) || [];
  // Remove this owner's locks of this kind over [s, e), splitting partial overlaps.
  const next = [];
  for (const l of L) {
    if (l.owner !== owner || l.kind !== kind || (kind !== 'flock' && !lkOverlap(l, s, e))) { next.push(l); continue; }
    if (kind === 'flock') continue;
    if (l.start < s) next.push({ ...l, end: s });
    if (l.end > e) next.push({ ...l, start: e });
  }
  if (!un) next.push({ kind, owner, w, start: s, end: e, pid });
  const before = lockAgg(f);
  const after = next.length ? (next.some((l) => l.w) ? 2 : 1) : 0;
  const err2 = lockSync(f, before, after);
  if (err2) return err2 === E.AGAIN || err2 === 11 ? E.AGAIN : err2;
  if (next.length) lockTab.set(f, next); else lockTab.delete(f);
  if (un || L.length !== next.length - (un ? 0 : 1)) lockWake();
  return 0;
}
// Drop locks matching pred (close / exit). Never fails (the bridge unlock is fire-and-forget).
function lockDrop(pred) {
  let woke = false;
  for (const [f, L] of [...lockTab]) {
    const keep = L.filter((l) => !pred(f, l));
    if (keep.length === L.length) continue;
    const before = lockAgg(f);
    if (keep.length) lockTab.set(f, keep); else lockTab.delete(f);
    lockSync(f, before, lockAgg(f));
    woke = true;
  }
  if (woke) lockWake();
}
// Is this open file description still referenced by an fd of any process?
// Every table counts: the process's own (_fds) and each vfork window's copy. p.fds is only the
// table of the RUNNING context, so inside a vfork window it showed the child's copy alone, and
// the child closing its inherited fd (subprocess's close_fds, exec's O_CLOEXEC) dropped the
// PARENT's flock: CPython's fcntl.flock locked nothing once it spawned a process.
function ofdLive(ofd) {
  for (const p of procs.values()) {
    for (const h of p._fds.values()) if (h && h.off === ofd) return true;
    if (p.childStack) for (const c of p.childStack) if (c.fds) for (const h of c.fds.values()) if (h && h.off === ofd) return true;
  }
  return false;
}
// struct flock (musl, 64-bit off_t): short l_type @0, short l_whence @2, off_t l_start @8,
// off_t l_len @16, pid_t l_pid @24. -> { type, s, e } in absolute bytes, or null (EINVAL).
function readFlock(S, ptr, h) {
  S.refresh();
  const type = S.dv.getInt16(ptr, true), whence = S.dv.getInt16(ptr + 2, true);
  const start = Number(S.dv.getBigInt64(ptr + 8, true)), len = Number(S.dv.getBigInt64(ptr + 16, true));
  if (type < 0 || type > 2) return null;
  const base = whence === 0 ? 0 : whence === 1 ? ((h.off && h.off.v) || 0) : whence === 2 ? (h.file ? h.file.size : 0) : NaN;
  if (Number.isNaN(base)) return null;
  let s = base + start, e = len === 0 ? Infinity : s + len;
  if (len < 0) { e = s; s = s + len; }
  if (s < 0) return null;
  return { type, s, e };
}
function writeFlock(S, ptr, l) {
  S.refresh();
  if (!l) { S.dv.setInt16(ptr, 2, true); return; }                   // F_UNLCK: nothing in the way
  S.dv.setInt16(ptr, l.w ? 1 : 0, true); S.dv.setInt16(ptr + 2, 0, true);
  S.dv.setBigInt64(ptr + 8, BigInt(l.start), true);
  S.dv.setBigInt64(ptr + 16, l.end === Infinity ? 0n : BigInt(l.end - l.start), true);
  S.dv.setInt32(ptr + 24, l.kind === 'posix' ? l.pid : -1, true);
}
// One non-blocking attempt of a lock syscall. -> BigInt result (err on failure).
function lockTry(S, name, a) {
  const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
  if (!h.file) return err(E.INVAL);
  const f = h.file;
  if (name === 'flock') {
    const op = a[1] | 0, nb = op & 4, base = op & ~4;
    if (base !== 1 && base !== 2 && base !== 8) return err(E.INVAL);
    const ofd = (h.off ??= { v: 0 });
    const r = lockSet(f, 'flock', ofd, base === 8 ? 2 : base === 2 ? 1 : 0, 0, Infinity, S.selfPid);
    return r ? err(r) : 0n;
  }
  const cmd = a[1] | 0, ofdCmd = cmd >= 36 && cmd <= 38;
  const rq = readFlock(S, Number(a[2]), h); if (!rq) return err(E.INVAL);
  const kind = ofdCmd ? 'ofd' : 'posix', owner = ofdCmd ? (h.off ??= { v: 0 }) : S.selfPid;
  if (cmd === 5 || cmd === 36) {                                     // F_GETLK / F_OFD_GETLK
    writeFlock(S, Number(a[2]), rq.type === 2 ? null : lockConflict(f, kind, owner, rq.type === 1, rq.s, rq.e));
    return 0n;
  }
  const r = lockSet(f, kind, owner, rq.type, rq.s, rq.e, S.selfPid);
  return r ? err(r) : 0n;
}
// An OPFS-backed file this kernel wrote reports a kernel-clock mtime until it is settled from
// OPFS's own lastModified -- the value every other kernel lists. Done on the first stat once no
// fd holds the file: through the open bridge id (STAT, settle: the bridge closes its writer so
// lastModified is final), or, after the id was released, by re-listing the parent.
function opfsSettleMtime(f, path) {
  if (!f || !f.mtimeDirty || f.br === undefined || f.sym !== undefined || f.brId || opfsFileInUse(f)) return;
  // Still held by the bridge (inside the release grace): keep the kernel's time for now. Settling
  // through the open id (closing the writer to read a final lastModified) made every write+stat
  // pair reopen a sync handle: git status/commit ran 50-80% slower.
  if (f.brId) return;
  const parent = path.slice(0, path.lastIndexOf('/')) || '/';
  if (inOpfs(parent)) opfsLoadDir(parent, true, true);
}
function opfsFileInUse(f) { for (const p of procs.values()) for (const h of p.fds.values()) if (h && h.file === f) return true; return false; }
function opfsMaybeRelease(f) {
  if (!f || !f.brId || f.brRel) return;
  f.brRel = setTimeout(() => {
    f.brRel = 0;
    if (!f.brId || opfsFileInUse(f)) return;
    const br = initOpfs(); if (br) { try { br.call(OFS.CLOSE, f.brId, 0, 0, null); } catch {} }
    f.brId = 0;
    if (f.orphanRel) { const rel = f.orphanRel; f.orphanRel = null; try { opfsPathOp(OFS.UNLINK, rel); } catch (_) {} }   // an unlinked file's last close (orphanPark)
  }, 250);
}
// to {S, ptr}: the bytes go straight into the process's memory at ptr and the count comes back.
// A /root read used to gather into a fresh buffer first and copy that over: one dead buffer the
// size of every read, waiting for the GC (a git clone left ~150 MB of them in the kernel).
function fileRead(f, pos, n, to) {
  if (f.sm && !smBusy) smPull(f, pos, n);   // what shared maps of it hold (see smPull)
  if (to && f.br === undefined) { const b = fileRead(f, pos, n); to.S.wbytes(to.ptr, b); return b.length; }
  if (f.br !== undefined) {
    fileIoError = 0;   // only THIS call's failure: a caller that never checks (exec, mmap) must not leak one into the next read()
    const br = initOpfs(), id = opfsHandle(f); if (!id) { fileIoError = opfsOpenErr || E.IO; return to ? 0 : new Uint8Array(0); }
    // Ask for what the caller wants, not just up to the size THIS kernel last saw: other kernels
    // (and tabs) can write a file this one holds open, so that size goes stale -- a re-read
    // after the shell rewrote a file Python had open came back cut to the old length. The
    // bridge answers each READ with the file's real size (aux = size + 1; 0 = unknown), which
    // becomes f.size once the read is done.
    // `want` starts at what this kernel believes is left and follows the size the bridge
    // reports; at the believed EOF one small probe asks whether the file grew. Nothing is
    // allocated beyond what actually comes back (a 1MB-per-read buffer made 600 small reads
    // churn 1.2GB and slowed down run after run).
    let want = Math.min(n, Math.max(0, f.size - pos)), got = 0, size = -1, out = null;
    for (;;) {
      const ask = Math.min(want > got ? want - got : Math.min(n - got, 65536), br.max);
      if (ask <= 0) break;
      const r = br.call(OFS.READ, id, pos + got, ask, null);
      // A failed READ used to end the loop like EOF: the guest got a short or EMPTY read and
      // no error. Nothing read yet -> the error; something read -> that much (POSIX short read).
      if (r.res < 0) { if (!got) fileIoError = ioErrno(r.res); break; }
      { const ab = auxBig(r); if (ab > 0) { size = ab - 1; want = Math.min(n, Math.max(0, size - pos)); f.sizeAt = Date.now(); } }
      if (r.res === 0) break;
      // (a short read is not EOF: stopping there handed dlopen a truncated .so, which
      // lost its wali.abi marker at the end and was refused as the other ABI)
      if (to) to.S.wbytes(to.ptr + got, r.data.subarray(0, r.res));
      else {
        if (!out) out = new Uint8Array(Math.max(want, r.res));
        else if (got + r.res > out.length) { const nb = new Uint8Array(Math.max(got + r.res, want)); nb.set(out.subarray(0, got)); out = nb; }
        out.set(r.data.subarray(0, r.res), got);
      }
      got += r.res;
      if (got >= want && size >= 0) break;   // the bridge's size says there is no more
    }
    if (size >= 0) f.size = size;
    if (to) return got;
    return out ? out.subarray(0, got) : new Uint8Array(0);
  }
  if (f.lzOut) return dskLzRead(f, pos, n);   // the disk image's bytes, not in RAM
  if (f.pages) return sparseRead(f, pos, n);
  // (a file grown by truncate holds fewer bytes than its size: the rest reads as zeros)
  const end = Math.min(pos + n, f.size);
  if (f.bz) { const p = bzPart(f, pos, n); if (p) return p; }
  if (end <= f.data.length || end <= pos) return f.data.subarray(pos, end);
  const out = new Uint8Array(end - pos); if (pos < f.data.length) out.set(f.data.subarray(pos, f.data.length)); return out;
}
// Sparse RAM files. A RAM file is one contiguous buffer, so a write far past the end -- a
// 2 GiB offset (pjdfstest open/25), a database's preallocated tail -- asked the browser for
// that much memory and failed. Past SPARSE_AT the file switches to 1 MiB pages, holes are
// never stored (they read as zeros), as on tmpfs. Code that wants f.data whole still gets
// it (made on demand); assigning f.data turns the file back into one buffer.
const SPARSE_AT = 256 * 1024 * 1024, SPARSE_SOON = 8 << 20, PAGE_SZ = 1 << 20;
// SCRATCH FILES GO TO DISK (2026-12-22). Under the tab's memory budget a file outside /root (/tmp,
// /var/tmp ...) keeps at most DSK_RES_MAX of its pages in RAM, the same as the disk image's files;
// the rest, and near the limit all of them (relieve), go to a private file in the browser's storage.
// In f.pages a page is then a number, its place there. It stays out: reads and writes go to the disk
// directly. The file belongs to this kernel alone and ends with it: a kernel holds a Web Lock on its
// own, and removes those whose lock is free. No storage, or it is full: pages stay in RAM, as before.
const SWAP_MIN = 256 << 10;        // a smaller file stays in RAM: a page takes 1 MB of the disk
let swap = null, swapAsked = false, swapOut = 0;
async function swapOpen() {
  if (swapAsked) return; swapAsked = true;
  try {
    if (!navigator.locks || !navigator.storage || !navigator.storage.getDirectory) return;
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('walios-pkgtar', { create: true });
    const lockOf = (n) => 'walios-pkgtar-use-' + n;             // (diskSweep's: it leaves a held one alone)
    const name = 'swap-' + Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => x.toString(16).padStart(2, '0')).join('') + '.bin';
    await new Promise((res, rej) => { navigator.locks.request(lockOf(name), () => { res(); return new Promise(() => {}); }).catch(rej); });
    const h = await (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle();
    swap = { h, end: 0, free: [], full: false, gone: new FinalizationRegistry((held) => { for (const at of held) swapFree(at); }) };
    for await (const [n, e] of dir.entries()) if (e.kind === 'file' && n !== name && n.startsWith('swap-')) {
      await navigator.locks.request(lockOf(n), { ifAvailable: true }, async (l) => { if (l) { try { await dir.removeEntry(n); } catch (_) {} } }); }
  } catch (_) {}
}
function swapFree(at) { swap.free.push(at); swapOut--; swap.full = false;
  if (!swapOut) { swap.free = []; swap.end = 0; try { swap.h.truncate(0); } catch (_) {} } }
function swapPut(pg) {   // a page's bytes to the disk -> its place, or -1
  if (!swap || swap.full) return -1;
  const at = swap.free.length ? swap.free.pop() : swap.end;
  let ok = false; try { ok = swap.h.write(pg, { at }) === PAGE_SZ; } catch (_) {}
  if (!ok) { if (at !== swap.end) swap.free.push(at); swap.full = true; gcNudge(); return -1; }   // the browser's quota (a removed file gives its places back when it is collected)
  if (at === swap.end) swap.end += PAGE_SZ;
  swapOut++; return at;
}
// f.pages: a Map, i -> the page (or its place on disk). ram: the pages in RAM, oldest first. held: its places
function newPages() { const m = new Map(); m.ram = []; m.held = null; return m; }
function pageOut(m, i) {   // -> its buffer, free for another page, or null
  const pg = m.get(i), at = swapPut(pg); if (at < 0) return null;
  if (!m.held) { m.held = new Set(); swap.gone.register(m, m.held, m.held); }
  m.held.add(at); m.set(i, at); return pg;
}
function pageDrop(m, i) { const pg = m.get(i); m.delete(i); if (typeof pg === 'number') { m.held.delete(pg); swapFree(pg); } else { const k = m.ram.indexOf(i); if (k >= 0) m.ram.splice(k, 1); } }
function pagesDrop(m) { if (m && m.held) { swap.gone.unregister(m.held); for (const at of m.held) swapFree(at); m.held = null; } }
function pagesOut(m) { while (m.ram.length) { if (!pageOut(m, m.ram[0])) return false; m.ram.shift(); } return true; }
const NO_PAGE = new Uint8Array(PAGE_SZ);
function pageNew(m, i) {   // a page of zeros at i -> false: no room anywhere
  let pg = null;
  if (m.cold && swap) { m.set(i, NO_PAGE); if (pageOut(m, i)) return true; m.delete(i); return false; }
  if (FOOTPRINT_BUDGET && swap && m.ram.length * PAGE_SZ >= DSK_RES_MAX) { pg = pageOut(m, m.ram[0]); if (pg) { m.ram.shift(); pg.fill(0); } }
  if (!pg) {
    if (fileRoom(PAGE_SZ)) pg = new Uint8Array(PAGE_SZ);
    else { m.set(i, NO_PAGE); if (pageOut(m, i)) return true; m.delete(i); return false; }
  }
  m.set(i, pg); m.ram.push(i); return true;
}
function pageRead(pg, out, o) {   // out.length bytes at o of the page
  if (typeof pg !== 'number') { out.set(pg.subarray(o, o + out.length)); return; }
  let n = -1; try { n = swap.h.read(out, { at: pg + o }); } catch (_) {}
  if (n !== out.length) fileIoError = E.IO;
}
function pageWrite(pg, bytes, o) {   // (bytes may be a view of the program's shared memory: copied for the disk)
  if (typeof pg !== 'number') { pg.set(bytes, o); return true; }
  try { return swap.h.write(bytes.slice(), { at: pg + o }) === bytes.length; } catch (_) { return false; }
}
function fileOut(f) {   // a file's bytes from RAM to the disk, if it is one of those
  if (f.pages) { if (f.pages.ram.length) pagesOut(f.pages); return; }
  if (f.br !== undefined || f.dsk || f.pkg || f.bz || f.cz || f.lzOut || f.sym !== undefined || !(f.size >= SWAP_MIN)) return;
  const d = czPlain(f); if (!d || d.byteLength !== d.buffer.byteLength) return;   // (a view: its buffer would stay)
  sparseOn(f); pagesOut(f.pages);
}
// posix_fadvise(DONTNEED) on a whole scratch file: its bytes, and those written to it from here on, are
// for the disk, budget or not (Blink's swap file: an x86-64 program's memory past what wasm32 can hold)
let swapReady = null;
function fileCold(f) {
  if (!swapReady) swapReady = swapOpen().then(() => { swapReady = true; });
  fileOut(f); if (f.pages) f.pages.cold = true;
}
function sparseOn(f) {
  if (f.pages) return;
  if (f.lzOut) dskLzIn(f);
  if (f.lz) dskLzDrop(f);
  const pages = newPages(), d = f.data || new Uint8Array(0), n = Math.min(d.length, f.size);
  for (let o = 0; o < n; o += PAGE_SZ) { const c = d.subarray(o, Math.min(n, o + PAGE_SZ)); if (c.some((x) => x)) { const pg = new Uint8Array(PAGE_SZ); pg.set(c); pages.set(o / PAGE_SZ, pg); pages.ram.push(o / PAGE_SZ); } }
  f.pages = pages;
  Object.defineProperty(f, 'data', { configurable: true, enumerable: true,
    get() { return sparseRead(this, 0, this.size); },
    set(v) { pagesDrop(this.pages); delete this.pages; Object.defineProperty(this, 'data', { configurable: true, enumerable: true, writable: true, value: v }); } });
}
function sparseWrite(f, pos, bytes) {
  f.dv = (f.dv | 0) + 1; if (f.dsk) dskDirty++; if (!(pos >= f.dskBase)) f.dskAO = false;
  sparseOn(f);
  for (let done = 0; done < bytes.length;) {
    const i = Math.floor((pos + done) / PAGE_SZ), o = (pos + done) - i * PAGE_SZ, k = Math.min(PAGE_SZ - o, bytes.length - done);
    if (!(f.pages.has(i) || pageNew(f.pages, i)) || !pageWrite(f.pages.get(i), bytes.subarray(done, done + k), o)) {
      if (!done) { fileIoError = E.NOSPC; return 0; } bytes = bytes.subarray(0, done); break; }
    done += k;
  }
  f.size = Math.max(f.size, pos + bytes.length); f.mtimeMs = f.ctimeMs = Date.now();
  return bytes.length;
}
function sparseRead(f, pos, n) {
  const end = Math.min(pos + n, f.size); if (end <= pos) return new Uint8Array(0);
  const out = new Uint8Array(end - pos);
  for (let at = pos; at < end;) {
    const i = Math.floor(at / PAGE_SZ), o = at - i * PAGE_SZ, k = Math.min(PAGE_SZ - o, end - at);
    const pg = f.pages.get(i); if (pg !== undefined) pageRead(pg, out.subarray(at - pos, at - pos + k), o); at += k;
  }
  return out;
}
function sparseTrunc(f, n) {
  for (const i of [...f.pages.keys()]) { if (i * PAGE_SZ >= n) pageDrop(f.pages, i); else if ((i + 1) * PAGE_SZ > n) pageWrite(f.pages.get(i), NO_PAGE.subarray(n - i * PAGE_SZ), n - i * PAGE_SZ); }
}
// app: an O_APPEND write. On the OPFS bridge it goes at the file's real end (OFS.APPEND), which
// another kernel may have moved; pos (this kernel's f.size) is only a guess there.
// MAP_SHARED FILE MAPS ARE THE FILE (2026-12-23). A map was a copy taken at mmap(): a later write()
// never reached it (Chromium's SQLite maps a new database, writes its pages with pwrite and reads
// them back through the map: "SELECT max(id) FROM downloads" found no row), and what a program
// stored into it never reached the file. f.sm lists a file's live shared maps: every write and
// truncate goes into them at once, and what a writable one holds is put in the file before anyone
// reads the file or maps it again, at msync(MS_SYNC), fsync, munmap, exec and exit. As every other
// write is already in the map, a byte that differs from the file is the program's own store.
// (Two processes writing one map see each other's stores at those points, not at once.)
let smBusy = false;
const smMem = (m) => { if (m.S.memory !== m.mem) return null; m.S.refresh(); return m.S.u8; };
function smAdd(S, f, base, off, len, w) {
  const m = { S, mem: S.memory, f, base, off, len, w };
  (f.sm || (f.sm = new Set())).add(m); (S.smaps || (S.smaps = new Set())).add(m); return m;
}
function smDel(m) { m.S.smaps.delete(m); if (m.f.sm) { m.f.sm.delete(m); if (!m.f.sm.size) m.f.sm = null; } }
// bytes just written to f at pos -> its maps
function smPush(f, pos, bytes, from) {
  for (const m of f.sm) {
    if (m === from) continue;
    if (m.seg) { shmEach(m, pos, pos + bytes.length, (at, a, n) => shmView().set(bytes.subarray(a - pos, a - pos + n), at)); continue; }
    const a = Math.max(pos, m.off), b = Math.min(pos + bytes.length, m.off + m.len); if (a >= b) continue;
    const u = smMem(m); if (u) u.set(bytes.subarray(a - pos, b - pos), m.base + (a - m.off));
  }
}
// what the writable maps hold of [pos, pos + n) -> the file
function smPull(f, pos, n, only) {
  if (smBusy) return;
  smBusy = true; const ioe = fileIoError;
  try {
    for (const m of [...f.sm]) {
      if (!m.w || (only && m !== only)) continue;
      const end = Math.min(pos + n, m.off + m.len, f.size);
      const back = (u, at, a, k) => {
        const mine = u.slice(at, at + k), old = fileRead(f, a, k);
        let i = 0;
        while (i < k) {
          while (i < k && mine[i] === (old[i] | 0)) i++;
          if (i >= k) break;
          let j = i + 1, last = i;   // a run of changes, across gaps of up to 32 equal bytes
          for (; j < k && j - last <= 32; j++) if (mine[j] !== (old[j] | 0)) last = j;
          const part = mine.subarray(i, last + 1);
          if (fileWrite0(f, a + i, part) > 0) smPush(f, a + i, part, m);
          i = last + 1;
        }
      };
      if (m.seg) { shmEach(m, pos, end, (at, a, k) => back(shmView(), at, a, k)); continue; }
      for (let a = Math.max(pos, m.off); a < end;) {
        const k = Math.min(65536, end - a), u = smMem(m); if (!u) break;
        back(u, m.base + (a - m.off), a, k);
        a += k;
      }
    }
  } finally { smBusy = false; fileIoError = ioe; }
}
// [base, base + len) of S is unmapped or mapped over: its stores go to the file, the maps are trimmed
function smUnmap(S, base, len) {
  if (!S.smaps || !S.smaps.size) return;
  const end = base + len;
  for (const m of [...S.smaps]) {
    const a = Math.max(base, m.base), b = Math.min(end, m.base + m.len); if (a >= b) continue;
    if (m.w) smPull(m.f, m.off + (a - m.base), b - a, m);
    smDel(m);
    if (a > m.base) smAdd(S, m.f, m.base, m.off, a - m.base, m.w);
    if (b < m.base + m.len) smAdd(S, m.f, b, m.off + (b - m.base), m.base + m.len - b, m.w);
  }
}
// LIVE SHARED MEMORY (2026-12-28). The maps above are copies, merged at system calls: enough for a
// file, not for programs that wait for each other in shared memory (a lock, a ring buffer, Wine's
// server). An x86-64 program's shared pages can be the same memory in every process, because Blink
// looks every address up in its own page tables: such a page is in ONE memory of the kernel
// (shmMem), which every Blink worker gets when it starts and reaches through a small wasm module
// (wali-proc-worker.js walishm). A program compiled to wasm has only its own memory: its shared maps
// stay copies.
// A segment is a file's (f.sm holds it like one more map, so reads and writes of the file see it),
// or an anonymous map's. Its pages get their place at the first touch. S.live: segment -> pages mapped.
const SHM_PG = 4096, SHM_IDS = 1 << 14, SHM_IDX = 1 << 22;   // Blink's page entry has 14 bits for the segment, 22 for the page
let shmMem = null, shmOff = false, shmU = null, shmTop = 1;  // page 0 is not given out: its first word is the lock of unaligned locked instructions
const shmFreePg = [], liveSegs = new Map();
let liveNext = 1;
function shmMemory(names) {   // for a worker's init message: only if its module asks for it
  if (names.shm === undefined) names.shm = names.some((n) => n.startsWith('walishm.'));
  if (!names.shm || shmOff) return undefined;
  if (!shmMem) {
    const max = (LOWMEM ? 256 : 1024) << 4;
    try { shmMem = new WebAssembly.Memory({ initial: 1, maximum: max, shared: true }); reserve(shmMem, max * PAGE); }
    catch (_) { if (tabSlots().n) slotTrim(); else shmOff = true; return undefined; }
  }
  return shmMem;
}
const shmView = () => (shmU && shmU.length === shmMem.buffer.byteLength ? shmU : (shmU = new Uint8Array(shmMem.buffer)));
function shmPage() {   // a zeroed page's number, or 0
  let p = shmFreePg.pop();
  if (p) { shmView().fill(0, p * SHM_PG, (p + 1) * SHM_PG); return p; }
  if ((shmTop + 1) * SHM_PG > shmMem.buffer.byteLength) {
    if (!footprintRoom(16 * PAGE)) return 0;
    try { shmMem.grow(16); } catch (_) { try { shmMem.grow(1); } catch (_) { return 0; } }
  }
  return shmTop++;
}
function shmLive(S, h, off, len, prot) {   // the segment this shared map of h (null: anonymous) belongs to, 0: it stays a copy
  if (!shmMem || (off + len) / SHM_PG > SHM_IDX) return 0;
  const f = h ? h.file : null; let g = null;
  if (f) {
    if (f.dev || f.fnode || f.sock) return 0;
    if (f.sm) for (const m of f.sm) if (m.seg) { g = m; break; }
    if (!g && (prot & 16 || !(prot & 2) && !f.memfd && !/^\/dev\/shm\//.test(h.path || ''))) return 0;   // read only or (16) private, and nobody writes it through a map
  }
  if (!g) {
    if (liveSegs.size >= SHM_IDS - 2) return 0;
    while (liveSegs.has(liveNext)) liveNext = liveNext % (SHM_IDS - 1) + 1;
    g = { seg: liveNext, pages: new Map(), procs: 0, f, w: true, off: 0, len: Infinity };
    liveNext = liveNext % (SHM_IDS - 1) + 1;
    liveSegs.set(g.seg, g);
    if (f) (f.sm || (f.sm = new Set())).add(g);
  }
  const n = Math.ceil(len / SHM_PG);
  if (!S.live) S.live = new Map();
  if (!S.live.has(g)) { g.procs++; S.live.set(g, n); } else S.live.set(g, S.live.get(g) + n);
  return g.seg;
}
function shmTouch(S, id, i) {   // where page i of the segment is: its number in shmMem
  const g = liveSegs.get(id); if (!g || !S.live || !S.live.has(g)) return -E2.FAULT;
  let p = g.pages.get(i);
  if (p === undefined) {
    if (!(p = shmPage())) return -E.NOMEM;
    if (g.f && i * SHM_PG < g.f.size) { const b = fileRead(g.f, i * SHM_PG, SHM_PG); shmView().set(b, p * SHM_PG); }
    g.pages.set(i, p);
  }
  return p;
}
function shmDrop(S, g, n) {   // n pages of it unmapped
  const left = S.live.get(g) - n; if (left > 0) { S.live.set(g, left); return; }
  S.live.delete(g);
  if (--g.procs > 0) return;
  if (g.f) { try { smPull(g.f, 0, g.f.size, g); } catch (_) {} if (g.f.sm) { g.f.sm.delete(g); if (!g.f.sm.size) g.f.sm = null; } }
  for (const p of g.pages.values()) shmFreePg.push(p);
  liveSegs.delete(g.seg);
}
// fn(place in shmMem, position in the file, bytes) for what a segment holds of the file's [pos, end)
function shmEach(g, pos, end, fn) {
  const one = (i, p) => { const a = Math.max(pos, i * SHM_PG), b = Math.min(end, (i + 1) * SHM_PG); if (a < b) fn(p * SHM_PG + a - i * SHM_PG, a, b - a); };
  const i0 = Math.floor(pos / SHM_PG), i1 = Math.ceil(end / SHM_PG);
  if (i1 - i0 > g.pages.size) for (const [i, p] of [...g.pages]) one(i, p);
  else for (let i = i0; i < i1; i++) { const p = g.pages.get(i); if (p !== undefined) one(i, p); }
}
const smGone = (S) => { if (S.smaps) smExit(S); if (S.live) for (const g of [...S.live.keys()]) shmDrop(S, g, Infinity); };
function smTrunc(f, n) {   // shared maps read zeros past the new end
  for (const m of f.sm) {
    if (m.seg) { shmEach(m, n, f.size, (at, a, k) => shmView().fill(0, at, at + k)); continue; }
    const a = Math.max(Math.min(n, f.size), m.off), b = Math.min(f.size, m.off + m.len);
    if (a < b) { const u = smMem(m); if (u) u.fill(0, m.base + (a - m.off), m.base + (b - m.off)); }
  }
}
function smExit(S) { if (S.smaps) for (const m of [...S.smaps]) { try { if (m.w) smPull(m.f, m.off, m.len, m); } catch (_) {} smDel(m); } }
function fileWrite(f, pos, bytes, app) {
  const n = fileWrite0(f, pos, bytes, app);
  if (f.sm && n > 0) smPush(f, app ? f.size - n : pos, bytes.subarray(0, n), null);
  return n;
}
function fileWrite0(f, pos, bytes, app) {
  if (f.br !== undefined) {
    fileIoError = 0;
    { const late = wbTake(f); if (late < 0) { fileIoError = ioErrno(late); return 0; } }   // an earlier held write failed
    const br = initOpfs(), id = opfsHandle(f, true); if (!id) { fileIoError = opfsOpenErr || E.IO; return 0; }
    // Held only once this handle has taken a write: the FIRST write of an open goes at once, so a
    // file that cannot be written (locked elsewhere, the store failing) fails that write() itself
    // -- `echo x >> f` exits 1 -- and only a stream of writes is held (see write-behind above).
    const linked = !!linkDataPeers(f);
    // A hard link: every other name's handle is opened BEFORE this write goes out.
    if (linked) for (const g of linkDataPeers(f)) opfsHandle(g, true);
    if (bytes.length < WB_MAX && f.wbOk === id && !linked) {
      const b = f.wb;
      // `bytes` may be a view of the process's memory (write/pwrite pass one): copied into the
      // held buffer here, as the guest may reuse its buffer as soon as write() returns.
      if (b && b.id === id && !!b.app === !!app && (app || pos === b.pos + b.len) && b.len + bytes.length <= WB_MAX) { b.buf.set(bytes, b.len); b.len += bytes.length; }
      else {
        if (b) { const e = wbFlush(f); if (e < 0) { f.wbErr = 0; fileIoError = ioErrno(e); return 0; } }
        const buf = wbBufGet(); buf.set(bytes, 0);
        f.wb = { id, pos, len: bytes.length, buf, app: !!app }; wbFiles.add(f);
      }
      if (!wbTimer) wbTimer = setTimeout(() => { wbTimer = 0; wbFlushAll(); }, WB_IDLE_MS);
      f.size = Math.max(f.size, pos + bytes.length); f.mtimeMs = f.ctimeMs = Date.now(); f.ownWrite = true;
      return bytes.length;
    }
    let done = 0;
    while (done < bytes.length) {
      const chunk = Math.min(bytes.length - done, br.max);
      const r = app ? br.call(OFS.APPEND, id, 0, chunk, bytes.subarray(done, done + chunk)) : br.call(OFS.WRITE, id, pos + done, chunk, bytes.subarray(done, done + chunk));
      if (r.res < 0) { if (!done) fileIoError = ioErrno(r.res); break; }   // was: a silent 0-byte write
      if (r.res === 0) break;
      done += r.res;
      if (app) { const end = auxBig(r); if (end > pos + done) pos = end - done; }   // the real end
    }
    // (No 'settle to OPFS lastModified' afterwards: a stat that changes with no write in between
    // breaks git -- rm/checkout compare stat data WITHOUT re-reading content, so `git add f &&
    // git rm --cached f` failed 'staged content different' once the mtime moved. A file keeps
    // the mtime this kernel gave it; another tab may see OPFS's and re-read it: slower, correct.)
    f.size = Math.max(f.size, pos + done); f.mtimeMs = f.ctimeMs = Date.now(); f.ownWrite = true;
    if (done > 0 && !fileIoError) f.wbOk = id;
    if (linked && done > 0) linkMirror(f, (g, gid) => {   // the other names of a hard link (see linkMirror)
      for (let k = 0; k < done;) { const c = Math.min(done - k, br.max); const r = br.call(OFS.WRITE, gid, pos + k, c, bytes.subarray(k, k + c)); if (r.res <= 0) break; k += r.res; }
      g.size = f.size; g.mtimeMs = g.ctimeMs = f.mtimeMs; g.ownWrite = true;
    });
    return done;
  }
  f.dv = (f.dv | 0) + 1; if (f.dsk) dskDirty++; if (!(pos >= f.dskBase)) f.dskAO = false;   // the disk image's change test (dskScan); a write before the saved end is not an append
  if (f.lzOut) {   // a disk image file: an append waits as its tail; anything else brings it into RAM
    if (!f.pages && pos === f.size && pos + bytes.length <= SPARSE_AT && dskLzAppend(f, bytes)) { f.mtimeMs = f.ctimeMs = Date.now(); return bytes.length; }
    dskLzIn(f);
  }
  // Under the tab's budget a file outside the disk image goes to pages early: growing one array
  // copies it at every doubling, and the old copies stay until the collector runs (300 MB written
  // to /tmp in WebKit: page process 687 MB at its peak, 464 in pages; 2026-12-22).
  if (f.pages || pos + bytes.length > (FOOTPRINT_BUDGET && !f.dsk ? SPARSE_SOON : SPARSE_AT)) return sparseWrite(f, pos, bytes);
  if (pos + bytes.length > f.data.length) {
    // (from 64 bytes, not 4 KB: a typed array this small lives on the JS heap, a 4 KB one gets its own
    //  backing store -- ~3 us of every first write to a file, echo x > f: 4.5 -> 1.5 us, 2026-12-14)
    let cap = Math.max(pos + bytes.length, f.data.length * 2, 64);
    if (!fileRoom(cap - f.data.length)) { cap = pos + bytes.length; if (!fileRoom(cap - f.data.length)) { fileIoError = E.NOSPC; return 0; } }   // near the budget: no doubling
    const nd = new Uint8Array(cap);
    nd.set(f.data.subarray(0, f.size)); f.data = nd;
  }
  f.data.set(bytes, pos); f.size = Math.max(f.size, pos + bytes.length); f.mtimeMs = f.ctimeMs = Date.now();
  return bytes.length;
}

// ================= global kernel state =================
let nextPid = 100, syscallTotal = 0, procCount = 0;
let kReqs = 0, kSerial = 0;   // kSerial: moves at every syscall (Process.cstr's memo)   // requests served from process workers since the kernel started (kstats: round trips; syscallTotal resets per run)
// The next free pid. Each run starts counting at 100 again, but processes from earlier runs live
// on (anything started with &, the X server and window manager the display autostarts), and a
// pid handed out twice overwrote the older process in `procs`: it vanished from ps, kill and
// wait (the display test's "jwm running" check, 2026-11-30). Skip every pid still alive or
// still to be reaped by its parent.
function allocPid() {
  for (;;) {
    const p = nextPid++;
    if (procs.has(p)) continue;
    let held = false;
    for (const Q of procs.values()) if ((Q.childTasks && Q.childTasks.has(p)) || (Q.reaped && Q.reaped.has(p))) { held = true; break; }
    if (!held) return p;
  }
}
// ---- walios monitor (stats every second while a run is live; the page draws it) ----
// CPU: every process worker keeps its own guest-running time in its control block (see
// CPU_ACC in wali-proc-worker.js); cpuLive holds the blocks being served right now, and a
// finished one is folded into P.cpuMs. kBusyMs: time this kernel thread spent inside
// syscall handlers -- one thread serves every process, so when it saturates they all slow.
const cpuLive = new Set();
let kBusyMs = 0, kTimeTick = 0, vfsBytesCache = 0, vfsBytesAt = 0;
const KCPU_ACC = 32, KCPU_SINCE = 33;   // f64 slots of the control block (bytes 256/264)
const nowEpoch = () => performance.timeOrigin + performance.now();
function cpuOfRec(r) { const since = r.f64[KCPU_SINCE]; return r.f64[KCPU_ACC] + (since > 0 ? Math.max(0, nowEpoch() - since) : 0); }
function vfsBytes() {
  if (Date.now() - vfsBytesAt < 5000) return vfsBytesCache;
  let n = 0; for (const f of files.values()) { if (f.lzOut) continue; const d = czPlain(f); if (d && d.byteLength) n += d.byteLength; if (f.cz) n += f.cz.byteLength; }
  vfsBytesAt = Date.now(); return (vfsBytesCache = n);
}
function statsSnapshot(t0) {
  const per = new Map();   // P -> { cpu, running }
  for (const r of cpuLive) {
    const e = per.get(r.P) || { cpu: 0, running: 0 };
    e.cpu += cpuOfRec(r); if (r.f64[KCPU_SINCE] > 0) e.running++;
    per.set(r.P, e);
  }
  const seen = new Set(); let mem = 0, running = 0, threads = 0;
  const list = [];
  for (const P of procs.values()) {
    const e = per.get(P) || { cpu: 0, running: 0 };
    const pm = procMemBytes(P);
    try { if (P.memory && !seen.has(P.memory)) { seen.add(P.memory); mem += pm; } } catch (_) {}
    running += e.running; threads += 1 + ((P._threads && P._threads.length) || 0);
    list.push({ pid: P.pid, comm: procComm(P), mem: pm, cpu: Math.round((P.cpuMs || 0) + e.cpu), run: e.running,
                 ...(P._threads && P._threads.length ? { thr: P._threads.map((w) => w._ph || '?').join(',') } : {}) });
  }
  let cpuLiveMs = 0; for (const r of cpuLive) cpuLiveMs += cpuOfRec(r);
  return { t: 'stats', mem, procs: procs.size, syscalls: syscallTotal, reqs: kReqs, ms: performance.now() - t0,
           engine: 'workers', cores: (self.navigator && navigator.hardwareConcurrency) || 0,
           cpuMs: cpuDoneMs + cpuLiveMs, kBusyMs, running, threads, vfs: vfsBytes(), list };
}
let cpuDoneMs = 0;
// CPU time of a process, for getrusage/wait4/times/CLOCK_PROCESS_CPUTIME_ID (all of them
// reported zero, so `time` printed user 0.00 sys 0.00 and Python's resource/process_time lied).
// user: guest running time -- the process workers' CPU_ACC blocks (live ones in cpuLive, finished
// ones folded into P.cpuMs). sys: time this kernel spent in P's syscall handlers
// (waiting in a blocking call is neither). cpuPrevU/S: what the pid used before its execve.
function procCpu(P) {
  let u = (P.cpuPrevU || 0) + (P.cpuMs || 0);
  for (const r of cpuLive) if (r.P === P) u += cpuOfRec(r);
  return { u, s: (P.cpuPrevS || 0) + (P.sysMs || 0) };
}
// The same for one thread (/proc/<pid>/task/<tid>/stat). The kernel's time is counted per process:
// it goes to the main thread, tid = pid.
function taskCpu(P, tid) {
  let u = 0; for (const r of cpuLive) if (r.P === P && r.tid !== P.pid) { if (tid === P.pid || r.tid === tid) u += cpuOfRec(r); }
  if (tid !== P.pid) return { u, s: 0 };
  const c = procCpu(P); return { u: Math.max(0, c.u - u - (P.cpuThrMs || 0)), s: c.s };
}
// The whole machine's, in ms, for /proc/stat. Idle is what is left of the time since boot on every
// core, and never goes back (more workers than cores can be busy at once).
let cpuIdleMs = 0;
function machineCpu() {
  let u = cpuDoneMs, run = 0; for (const r of cpuLive) { u += cpuOfRec(r); if (r.f64[KCPU_SINCE] > 0) run++; }
  cpuIdleMs = Math.max(cpuIdleMs, (Date.now() - KSTART) * PROC_CPUS - u - kBusyMs);
  return { u, s: kBusyMs, idle: cpuIdleMs, run };
}
// pid -> { u, s } of an exited process plus its waited-for children (what wait4 reports and
// folds into the parent's RUSAGE_CHILDREN); set at retire, taken by wait4.
const exitRu = new Map();
let STRACE = false;
// strace lines are BATCHED (flushed every 50ms and before the exit message): posting one
// message per syscall slowed the kernel enough to hide timing-dependent bugs -- a clone
// that failed every time ran clean under --strace. A hang still shows within 50ms.
let straceBuf = [], straceTimer = null;
function straceFlush() { if (straceTimer) { clearTimeout(straceTimer); straceTimer = null; } if (straceBuf.length) { const b = straceBuf; straceBuf = []; post(b.join(''), 2); } }
function stracePost(s) { straceBuf.push(s); if (!straceTimer) straceTimer = setTimeout(straceFlush, 50); }                  // run message `strace: true` -> every served import is logged to stderr (test harness --strace)
// A WALI syscall argument is a 64-bit `long`. An int passed through varargs (fcntl's
// FD_CLOEXEC, ioctl requests) arrives with GARBAGE in the high 32 bits; Number() of such
// a value rounds (53-bit mantissa) and `& 1` on it read FD_CLOEXEC as 0 -- git's notify
// pipe stayed open in the exec'd pack-objects and every `git push` hung after the ref
// negotiation. Anything outside the safe-integer range cannot be a pointer, size or
// offset here (memory is < 4GB), so take it as the int it is: the low 32 bits, signed.
function i64arg(x) { const n = Number(x); return Number.isSafeInteger(n) ? n : Number(BigInt.asIntN(32, x)); }
const unknownSyscalls = new Set();
const __waliWarned = new Set();
function WARN(m) { if (__waliWarned.has(m)) return; __waliWarned.add(m); post('[host] ' + m + '\n', 2); }
const modCache = new Map();   // key -> WebAssembly.Module
const modBytes = new Map();   // key -> wasm bytes compiled (stats: /proc/walios-mem)
// WARM SPARES per module. Measured (2026-11-03): starting a process costs 8-13ms, and
// nearly all of it is the WORKER starting -- instantiating busybox inside it is 0.1-0.2ms.
// A spare is a worker already past `init`: created, module instantiated, sitting on its
// 'ready'. Taking one turns process start into a postMessage.
//
// A module that IMPORTS its memory (busybox, python and the other WALI binaries linked
// with --import-memory -- nearly every process) gets a fresh shared memory with its spare,
// made exactly as getSharedMemory() makes one, and the process adopts it (runInWorker).
// These spares used to be for modules that DEFINE their memory only, which since the
// --import-memory relinks was none of them: every process started cold.
// Fork children take spares too: the parent's memory is copied over the child's before it
// rewinds, and a spare's instance has never run, so it is the same as a cold one.
// Up to four per module: a fork+exec takes two in a row, and with two the exec's spare was
// still warming (2026-12-01, busybox sh -c : on the worker engine: the exec waited ~11 ms for
// it every time; with four it waits 0, and the command got 8-25% faster in paired runs).
// A module with a big initial memory (clang) gets none: an idle spare would pin it.
const LOWMEM = /iP(hone|od|ad)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1); // iOS: jetsam kills the tab on big wasm footprints
const STATELESS = LOWMEM;   // iPhone stateless mode (2026-11-29, user-approved): every command boots cold - no VM snapshot is saved or restored, so an OOM can never poison the next boot
const SPARE_POOL = (lim) => (LOWMEM ? 0 : (!lim || lim.initial <= 160 ? 4 : 1));   // 160 pages = 10MB; iOS: no spare pool
const SPARE_MAX_PAGES = 512;
const spares = new Map();          // modKey -> [{ w, ctl, bulk, memory, ready, settle }]
function takeSpare(modKey, readyOnly) {
  poolUsed = Date.now();
  const list = spares.get(modKey);
  if (!list || !list.length) return null;
  if (!readyOnly) return list.shift();
  const i = list.findIndex((sp) => sp.isReady);
  return i < 0 ? null : list.splice(i, 1)[0];
}
function prepareSpare(modKey, plan) {
  poolUsed = Date.now();
  if (!plan) return;
  // node: once a node process shared lib/ (nodeLibShared), one spare (SPARE_POOL: its 16 MB scratch
  // memory is over 160 pages), already past init and compiling the builtins a boot needs
  const isNode = NODE_STUB_RE.test(modKey);
  if (isNode && !nodeLibShared) return;
  if (slotTight()) return;
  // near the learned ceiling a new spare would take the reserve kept for the next run (see forkRoom)
  if (memCeil && Date.now() - memCeilAt <= MEM_CEIL_MS && ((memCeilN && liveMemCount() + 1 + FORK_RESERVE_N > memCeilN) || liveProcBytes() + FORK_RESERVE > memCeil)) return;
  const mod = modCache.get(modKey);
  if (!mod) return;
  const lim = plan.memory ? (modSharedMem.get(modKey) || { initial: 256, maximum: LOWMEM ? 2048 : 16384 }) : null;
  if (lim && lim.initial > SPARE_MAX_PAGES) return;
  if (RESERVE_POOL && lim && reserved > RESERVE_POOL / 4) return;   // Safari: a spare holds address space a program may need
  const list = spares.get(modKey) || [];
  spares.set(modKey, list);
  // node: two -- back-to-back node starts took the one spare before it had warmed (2026-12-14)
  const want = isNode ? (LOWMEM ? 0 : 2) : SPARE_POOL(lim);
  while (list.length < want) {
    try {
      const memory = lim ? (takeDeadMem(lim) || (deadWhy.newSpare++, newProcMemory(lim))) : null;
      let bulk;
      bulk = newBulk();
      const ctl = new SharedArrayBuffer(KCTL.BYTES);
      const w = new Worker(isNode ? NODE_WORKER_URL : 'wali-proc-worker.js?v=pw17');
      let settle;
      const ready = new Promise((res) => { settle = res; });
      const sp = { w, ctl, bulk, memory, ready, settle: (m) => settle(m) };
      // The worker is silent after 'ready' until it is told to run, so buffering one message is enough.
      w.onmessage = (ev) => { if (ev.data && ev.data.t === 'ready') { sp.isReady = !!ev.data.ok; settle(ev.data); } };
      w.onerror = () => { settle({ ok: false, error: 'spare worker failed' }); const i = list.indexOf(sp); if (i >= 0) list.splice(i, 1); };
      w.postMessage(isNode ? { t: 'init', kto: performance.timeOrigin, mod, ctl, names: plan.names, sigs: plan.sigv, bulk, memory, nodeLib: nodeLibShared, spare: true, nodeWarm: nodeWarmIds || undefined }
                           : { t: 'init', kto: performance.timeOrigin, mod, ctl, names: plan.names, sigs: plan.sigv, bulk, memory, shm: shmMemory(plan.names) });
      list.push(sp);
    } catch (_) { return; }
  }
}
// [oom-lab] Memory-pressure helpers: the wasm OOM at process start is transient.
let wasmMemPressure = false;              // set while a start is retrying after OOM
// An OOM start-failure must not masquerade as 127 ("command not found"): exit 137 is
// the OOM-kill convention (128+9), and the stderr line names the real cause.
const OOM_RE = /out of memory|cannot allocate wasm memory|could not allocate|unable to grow/i;
const oomNote = (s) => OOM_RE.test(s || '')
  ? ' -- OUT OF MEMORY (exit 137, wasm budget exhausted), NOT "command not found" (127)' : '';
// LEARNED MEMORY CEILING (fork bomb recovery, 2026-12-13). No fixed budget per device: the
// ceiling is what the live processes held the last time a start ran out of memory on THIS
// device. Near it, fork / posix_spawn / pthread_create fail at once with EAGAIN (Linux at its
// process limit) instead of retrying and OOM-killing to make room: that kept a fork bomb at the
// ceiling for good, so no new command could start, not even the one that kills it.
// FORK_RESERVE stays free for a new run from the host (its sh, a kill). The ceiling is forgotten
// MEM_CEIL_MS after the last OOM, so a device with room is never held back by an old one.
let memCeil = 0, memCeilAt = 0, memCeilRefused = 0;
// On phones the limit is usually ADDRESS SPACE, not RAM: V8 reserves a large fixed range for
// every shared wasm memory (guard regions; ~10 GB each, ~320 GB for a renderer on a Poco F5 with
// 4.7 GB of RAM still free), so it runs out after a few dozen memories whatever their size. The
// count of memories held at the failure is learned as a second ceiling (memCeilN).
let memCeilN = 0;
const FORK_RESERVE_N = 3;
function liveMemCount() {
  let n = 0; for (const P of procs.values()) if (P.memory) n++;
  for (const q of spares.values()) for (const sp of q) if (sp.memory) n++;
  for (const q of recycled.values()) n += q.length;
  return n + deadMems.length;
}
// killall generations: a process belongs to the generation it (or the process it forked or
// spawned from) started in. The host's killall ends every older generation, including children
// whose fork was already in flight when it ran (a fork bomb outlived a single pass), and an
// older generation's fork / spawn / thread gets EAGAIN. Daemons (autostart servers) are spared.
let killGen = 0, runSeq = 0;
const killedGen = (P) => P.gen < killGen && !isDaemon(P);
const MEM_CEIL_MS = 60000, FORK_RESERVE = 48 << 20;
function liveProcBytes() { let n = 0; for (const P of procs.values()) { try { n += P.memory ? P.memory.buffer.byteLength : 0; } catch (_) {} } return n; }
// The most that was alive at once in the last minute. At a failure the memories of programs that just
// ended still hold their place until the collector runs, so "what is alive now" is not what the
// device could hold: after a fork bomb it was one shell, and every fork was refused for the next
// minute with 74 MB held (2026-12-22).
let livePeak = 0, livePeakN = 0, livePeakAt = 0;
function noteLive() {
  slotPut();
  const b = liveProcBytes(), c = liveMemCount(), now = Date.now();
  if (now - livePeakAt > MEM_CEIL_MS) { livePeak = b; livePeakN = c; livePeakAt = now; }
  if (b > livePeak) { livePeak = b; livePeakAt = now; }
  if (c > livePeakN) { livePeakN = c; livePeakAt = now; }
}
function noteMemCeil(grow) {
  if (tabSlots().n) { if (!grow) noteSlotCeil(); slotTrim(); return; }   // not this kernel's limit, the tab's
  noteLive();
  const n = livePeak;
  const fresh = !memCeil || Date.now() - memCeilAt > MEM_CEIL_MS;
  if (fresh || n < memCeil) memCeil = n;
  const c = livePeakN; if (fresh || !memCeilN || c < memCeilN) memCeilN = c;
  memCeilAt = Date.now();
  if (fresh) setTimeout(() => { try { relieve(Infinity); } catch (_) {} }, 0);   // really out of memory, on any device: what can be made again goes
}
// Room for a new process or thread of `extra` bytes asked by P. The last FORK_RESERVE below the
// ceiling is for every run but the one holding the most memory (a run = a process the host
// started, or a daemon, with everything forked or spawned from it: Process.runId, never reused,
// unlike sids -- pids restart for each run): a fork bomb fills the tab up to the reserve, and
// the next run's own pipelines (and the kill) still fit.
// THE TAB'S MEMORY BUDGET (2026-12-13; the whole tab since 2026-12-22). Safari's page process is
// killed by jetsam, with no warning and no catchable error, when its footprint (memory written
// to, not reserved) passes the WebContent limit: WebKit's MemoryFootprintMonitor enforces ~1.5 GB
// soft / 2 GB hard on current iPhones. So on iOS everything walios holds is kept under 1.5 GB:
//   counted    process memories, pooled and kept memories, pristine images, files in RAM, SysV shm
//   estimated  this kernel itself (KERNEL_EST), a worker (WORKER_EST) and a program's compiled code (CODE_EST x its bytes): no
//              browser tells a page what these cost, so they are measured (tests/bench/mem-budget)
//   the other kernels of the tab (one per conversation), through a shared table (tabMem)
// Checked before every fork, spawn, thread, mmap and before a file in RAM grows. Over it, caches
// go first (relieve: here, then in the other kernels); only then EAGAIN / ENOMEM / ENOSPC.
// Not seen from here: the host's own page. Elsewhere 0 (none): the limits there are learned
// (memCeil). Tests: the run message's footprintBudgetMB.
let FOOTPRINT_BUDGET = LOWMEM ? 1536 * 1048576 : 0, footRefused = 0;
const KERNEL_EST = 32 << 20, WORKER_EST = 4 << 20, CODE_EST = 8;
let fileBytesC = 0, fileBytesAt = 0;
function fileBytes() {   // in-RAM file data, recounted at most once a second (a walk of every file); fileRoom adds what is written in between
  if (Date.now() - fileBytesAt > 1000) {
    let n = 0; const seen = new Set();   // package files are views into one tar: the tar counts once
    for (const f of files.values()) { if (!f) continue;
      if (f.pages) n += f.pages.ram.length * PAGE_SZ;
      else { const d = czPlain(f); if (d && d.buffer && !seen.has(d.buffer)) { seen.add(d.buffer); n += d.buffer.byteLength; } }
      if (f.cz) n += f.cz.byteLength || 0;
      if (f.lzT) n += f.lzT.b.length; }
    fileBytesC = n; fileBytesAt = Date.now();
  }
  return fileBytesC;
}
function heldParts() {
  const h = { kernel: KERNEL_EST, procs: 0, pools: 0, images: 0, files: fileBytes(), shm: 0, workers: 0, code: 0 };
  let w = 0;
  // A memory's stack (below the initial stack pointer in the stack-first builds, 8 MB) is almost
  // all never touched, so it costs nothing: 256 KB of it is counted.
  const mem = (m, k) => { try { const L = modLayout.get(k); return m ? m.buffer.byteLength - (L && L.spTop > 0 ? Math.max(0, L.spTop - (256 << 10)) : 0) : 0; } catch (_) { return 0; } };
  for (const P of procs.values()) { w += 1 + (P._threads ? P._threads.length : 0); h.procs += mem(P.memory, P.modKey); }
  for (const [k, q] of recycled) for (const e of q) { w++; h.pools += mem(e.memory, k); }
  for (const [k, q] of spares) for (const sp of q) { w++; h.pools += mem(sp.memory, k); }
  for (const d of deadMems) { try { h.pools += d.m.buffer.byteLength - d.lo; } catch (_) {} }
  for (const [k, v] of pristineSnap) { const L = modLayout.get(k); h.images += L ? L.snapRuns.reduce((m, r) => m + r[1] - r[0], 0) : v.byteLength || 0; }
  for (const g of shmById.values()) h.shm += g.size || 0;
  if (shmMem) h.shm += shmMem.buffer.byteLength;
  for (const k of modCache.keys()) h.code += modBytes.get(k) || 0;
  h.workers = w * WORKER_EST; h.code *= CODE_EST;
  return h;
}
function heldBytes() { const h = heldParts(); let n = 0; for (const k in h) n += h[k]; tabMemPut(n); return n; }
// The tab's other kernels. walios-backend.js puts one small shared table in every run message:
// [TRIM, ACK, then per kernel: taken, KB held]. A kernel's row is guarded by a Web Lock it holds
// for life, so the row of a terminated kernel is found (its lock is free) and cleared.
const TM_ROW = 2, TM_ROWS = 256;
// ROOM FOR EVERY CHAT (2027-01-01). A tab has room for a fixed number of shared memories (about 60 on a phone, 125 in a desktop
// Chrome), and every kernel of the tab takes from it. Each kernel used to learn that limit by itself, from its own few programs:
// with five chats on a phone the idle ones kept theirs in spares and the others refused every fork for a minute. So they count
// together, in the second part of the same table, on every device:
//   idle memories go first   a start without room asks every kernel for its spares (SL_TRIM), and while a kernel waits nobody pools
//   a start waits            a fork or start waits for another kernel's program to end (SLOT_WAIT_MS); only then is it EAGAIN / 137
//   a run waits its turn     a new run starts when RUN_NEED memories are left for it (runGate), in order, so that the running
//                            ones always have room to end: any number of kernels gets through, a few at a time
// The limit is learned (the most the tab held when a start found no room) and grows by a quarter each minute without a failure.
const SL_TRIM = TM_ROW + TM_ROWS * 2, SL_FREE = SL_TRIM + 1, SL_CEIL = SL_TRIM + 2, SL_CEILAT = SL_TRIM + 3, SL_TIGHTAT = SL_TRIM + 4,
  SL_WAITAT = SL_TRIM + 5, SL_PEAK = SL_TRIM + 6, SL_PEAKAT = SL_TRIM + 7, SL_HARDAT = SL_TRIM + 8, SL_ROW = SL_TRIM + 16, TM_WORDS = SL_ROW + TM_ROWS * 3;
const SLOT_WAIT_MS = 30000, RUN_WAIT_MS = 60000, RUN_NEED = 6, SLOT_MIN = 12;
const SLOT_FIRST = 48;   // until a limit is known: past this many, a run first tries whether there is room
const SLOT_USE = 0.8;   // of a known limit, what runs may count on: the rest is for what was let go and is not collected yet
const secNow = () => Math.floor(Date.now() / 1000);
let runOn = false, slotWaits = 0, slotTrims = 0;
function procMemCount() { let n = 0; for (const P of procs.values()) if (P.memory) n++; return n; }
// this kernel's row: memories held; of them, running programs; what it is counted for when a run asks for its turn
function slotPut() {
  if (!tabMem) return;
  const live = procMemCount(), r = SL_ROW + tabRow * 3;
  Atomics.store(tabMem, r, liveMemCount()); Atomics.store(tabMem, r + 1, live); Atomics.store(tabMem, r + 2, runOn ? Math.max(live, RUN_NEED) : live);
  const all = tabSlots(), n = all.n + Atomics.load(tabMem, r), t = secNow();
  if (n > Atomics.load(tabMem, SL_PEAK) || t - Atomics.load(tabMem, SL_PEAKAT) > 60) { Atomics.store(tabMem, SL_PEAK, n); Atomics.store(tabMem, SL_PEAKAT, t); }
}
function tabSlots() {   // the other kernels of the tab
  const o = { n: 0, live: 0, due: 0, active: 0 };
  if (tabMem) for (let r = 0; r < TM_ROWS; r++) { if (r === tabRow) continue;
    const a = SL_ROW + r * 3, n = Atomics.load(tabMem, a); o.due += Atomics.load(tabMem, a + 2); if (!n) continue;
    const l = Atomics.load(tabMem, a + 1); o.n += n; o.live += l; if (l) o.active++; }
  return o;
}
function slotCeil() {   // 0: not known
  const c = tabMem ? Atomics.load(tabMem, SL_CEIL) : 0; if (!c) return 0;
  const min = Math.floor((secNow() - Atomics.load(tabMem, SL_CEILAT)) / 60);
  return min > 15 ? 0 : Math.floor(c * 1.25 ** Math.max(0, min));
}
function noteSlotCeil() {
  slotPut();
  const n = Math.max(SLOT_MIN, Atomics.load(tabMem, SL_PEAK)), c = slotCeil();
  Atomics.store(tabMem, SL_CEIL, c ? Math.min(c, n) : n); Atomics.store(tabMem, SL_CEILAT, secNow());
}
const slotTight = () => !!tabMem && secNow() - Atomics.load(tabMem, SL_TIGHTAT) < 60;    // no new spares
const slotWanted = () => !!tabMem && secNow() - Atomics.load(tabMem, SL_WAITAT) < 2;      // a kernel is waiting: nothing idle is kept
// Something was let go. While a kernel waits for it the collector runs now, but after the code that is letting go has
// returned: a program's memory is still referenced while it retires, and a collection at that moment leaves it behind.
let slotFreeT = null;
function slotFreed() {
  slotPut();
  if (!slotWanted() || slotFreeT) return;
  slotFreeT = setTimeout(() => { slotFreeT = null; gcNudge(); slotPut(); Atomics.add(tabMem, SL_FREE, 1); Atomics.notify(tabMem, SL_FREE); }, 5);
}
let slotTrimAt = 0;
function slotTrim() {   // every kernel's idle memories, please (this one's too); at most once a second
  Atomics.store(tabMem, SL_TIGHTAT, secNow());
  if (Date.now() - slotTrimAt < 1000) return;
  slotTrimAt = Date.now();
  Atomics.add(tabMem, SL_TRIM, 1); Atomics.notify(tabMem, SL_TRIM);
  try { self.postMessage({ t: 'tight' }); } catch (_) {}   // the host may end kernels nobody uses
  tabMemSweep();
}
// idle memories this kernel may keep while another waits: a running run's own share (it was let in for RUN_NEED), else none
// (one has waited over 2 s, SL_HARDAT: none)
const slotHard = () => secNow() - Atomics.load(tabMem, SL_HARDAT) < 2;
const slotKeep = () => !slotWanted() || (runOn && !slotHard() && liveMemCount() < RUN_NEED);
function slotTrimmed() { slotTrims++; while (liveMemCount() > (runOn && !slotHard() ? RUN_NEED : 0) && dropSpareAny()) {} slotFreed(); }
async function slotWait(ms) {   // until another kernel let go of something, or ms
  Atomics.store(tabMem, SL_WAITAT, secNow()); slotTrim(); slotWaits++;
  const v = Atomics.load(tabMem, SL_FREE);
  await new Promise((res) => { const t = setTimeout(res, ms);
    if (Atomics.waitAsync) try { const q = Atomics.waitAsync(tabMem, SL_FREE, v, ms); if (q.async) q.value.then(() => { clearTimeout(t); res(); }); } catch (_) {} });
}
// May P start one more program? Near the tab's limit the last places are for the kernels that hold less than their share.
function slotRoom() {
  const c = slotCeil(); if (!c) return true;
  slotPut();
  const o = tabSlots(); if (!o.n) return true;   // alone in the tab: memCeil decides
  const mine = procMemCount(), n = o.n + mine;   // (its own pooled ones are used or dropped)
  return n + 1 + FORK_RESERVE_N <= c || (n + 1 <= c && mine + 1 <= Math.floor(c / (o.active + 1)));
}
async function forkGate(extra, P) {
  for (const t0 = Date.now(); ;) {
    if (killedGen(P) || !forkRoom(extra, P)) return false;
    if (slotRoom()) return true;
    if (Date.now() - t0 > SLOT_WAIT_MS) return false;
    await slotWait(100);
  }
}
// A new run's turn: false = the host ended it while it waited.
// Whether n more memories fit: makes them (a tab's limit cannot be asked for) and lets them go. If not, the limit is known now.
function slotTry(n) {
  const a = []; let ok = true;
  try { while (a.length < n) a.push(new WebAssembly.Memory({ initial: 1, maximum: 16384, shared: true })); } catch (_) { ok = false; }
  a.length = 0; setTimeout(gcNudge, 5);
  if (!ok) noteSlotCeil();
  return ok;
}
async function runGate(pty) {
  if (!tabMem) return true;
  const gen = killGen, t0 = Date.now();
  runOn = !pty;
  const room = () => { const c = slotCeil(); slotPut(); const d = tabSlots().due + RUN_NEED; return d <= (c ? Math.max(RUN_NEED, c * SLOT_USE) : SLOT_FIRST) || (!c && slotTry(RUN_NEED)); };
  if (!room()) {
    runOn = false; slotPut();   // counted once it runs
    let told = Date.now();
    const wait = async () => { while (!room() && killGen === gen && Date.now() - t0 < RUN_WAIT_MS) { await slotWait(250);
      if (Date.now() - told > 2000) { self.postMessage({ t: 'waiting', ms: Date.now() - told }); told = Date.now(); } } runOn = !pty; slotPut(); };
    try { await navigator.locks.request(tabTag + 'gate', wait); } catch (_) { await wait(); }
    self.postMessage({ t: 'waiting', ms: Date.now() - told });   // the run's own time has not begun: a host adds this to its deadline
  }
  return killGen === gen;
}
let tabMem = null, tabRow = -1, tabTag = '', tabTrimAt = 0;
function tabMemJoin(m) {
  if (tabMem || !m || !(m.sab instanceof SharedArrayBuffer)) return;
  const t = new Int32Array(m.sab); if (t.length < TM_WORDS) return;   // an older host's table
  for (let r = 0; r < TM_ROWS; r++) if (Atomics.compareExchange(t, TM_ROW + r * 2, 0, 1) === 0) { tabRow = r; break; }
  if (tabRow < 0) return;
  tabMem = t; tabTag = 'walios-tabmem-' + m.id + '-';
  // 2: the lock is held, so a free lock now means this kernel is gone
  try { navigator.locks.request(tabTag + tabRow, () => { Atomics.store(t, TM_ROW + tabRow * 2, 2); return new Promise(() => {}); }).catch(() => {}); } catch (_) {}
  const listen = (seen) => {   // another kernel is out of room: drop the caches here
    const now = Atomics.load(t, 0);
    if (now !== seen) { try { relieve(Infinity); heldBytes(); } catch (_) {} Atomics.add(t, 1, 1); Atomics.notify(t, 1); }
    const q = Atomics.waitAsync(t, 0, now);
    if (q.async) q.value.then(() => listen(now)); else setTimeout(() => listen(now), 0);
  };
  try { listen(Atomics.load(t, 0)); } catch (_) {}
  const trims = (seen) => {
    const now = Atomics.load(t, SL_TRIM); if (now !== seen) try { slotTrimmed(); } catch (_) {}
    if (!Atomics.waitAsync) { setTimeout(() => trims(now), 250); return; }
    const q = Atomics.waitAsync(t, SL_TRIM, now);
    if (q.async) q.value.then(() => trims(now)); else setTimeout(() => trims(now), 0);
  };
  trims(Atomics.load(t, SL_TRIM));
  const iv = setInterval(() => { if (FOOTPRINT_BUDGET) heldBytes(); slotPut(); tabMemSweep(); }, 5000); if (iv && iv.unref) iv.unref();
}
function tabMemPut(n) { if (tabMem) Atomics.store(tabMem, TM_ROW + tabRow * 2 + 1, Math.ceil(n / 1024)); }
function tabOthers() { let kb = 0; if (tabMem) for (let r = 0; r < TM_ROWS; r++) if (r !== tabRow) kb += Atomics.load(tabMem, TM_ROW + r * 2 + 1); return kb * 1024; }
async function tabMemSweep() {
  try {
    const held = new Set((await navigator.locks.query()).held.map((l) => l.name));
    for (let r = 0; r < TM_ROWS; r++) if (r !== tabRow && Atomics.load(tabMem, TM_ROW + r * 2) === 2 && !held.has(tabTag + r)) {
      Atomics.store(tabMem, TM_ROW + r * 2 + 1, 0); for (let i = 0; i < 3; i++) Atomics.store(tabMem, SL_ROW + r * 3 + i, 0); Atomics.compareExchange(tabMem, TM_ROW + r * 2, 2, 0); }
  } catch (_) {}
}
function tabTrimOthers() {   // ask the other kernels for their caches; at most once a second, 100 ms
  if (!tabOthers() || Date.now() - tabTrimAt < 1000) return;
  tabTrimAt = Date.now();
  const ack = Atomics.load(tabMem, 1); Atomics.add(tabMem, 0, 1); Atomics.notify(tabMem, 0);
  try { Atomics.wait(tabMem, 1, ack, 100); } catch (_) {}
  tabMemSweep();
}
// Free `need` bytes of what can be made again, cheapest to rebuild first. -> bytes freed
function relieve(need) {
  const sum = () => { const h = heldParts(); let n = 0; for (const k in h) n += h[k]; return n; };
  const was = sum(), enough = () => was - sum() >= need;
  while (!enough() && dropSpareAny()) {}                          // idle workers and memories
  if (!enough() && swap) { for (const f of files.values()) if (f) fileOut(f); fileBytesAt = 0; }   // scratch files, to the disk
  if (!enough()) evictIdleModules(RELIEVE_MOD_MS);                // programs that are not running: compiled code, images
  if (!enough()) {                                                // package files with a copy on disk or deflated
    for (const f of files.values()) { if (!f || czPlain(f) === undefined) continue;
      if (f.bz && f.bzM === f.mtimeMs && f.bzS === f.size) bzOut(f);
      else if (f.cz && !f.bz && f.czM === f.mtimeMs && f.czS === f.size) { Object.defineProperty(f, 'data', CZ_DATA); czOuts++; } }
    if (dsk && dsk.res && dskLazy() && !dsk.inflight && !dsk.reload) { const max = dsk.resMax; dsk.resMax = 0; try { dskEvict(); } finally { dsk.resMax = max; } }   // files saved in the disk image
    fileBytesAt = 0;
  }
  const got = was - sum(); if (got > 0) { relieved += got; gcNudge(); }
  return got;
}
const RELIEVE_MOD_MS = 3000;   // a program started this recently may still be on its way to a process
let relieved = 0;
// true when P's run is not the one holding the most process memory (it may use the reserve)
function notTopRun(P) {
  const by = new Map();
  for (const Q of procs.values()) { let b = 0; try { b = Q.memory ? Q.memory.buffer.byteLength : 0; } catch (_) {} by.set(Q.runId, (by.get(Q.runId) || 0) + b); }
  let top = 0; for (const v of by.values()) if (v > top) top = v;
  return (by.get(P.runId) || 0) < top;
}
// room for `extra` more bytes under the tab's budget; `P` (a process asking to fork or start a
// thread) keeps FORK_RESERVE free unless it is not the biggest run. Files stop FILE_RESERVE short:
// unlike a process, a file does not go away by itself, and the shell and rm that remove it must
// still start. mmap may use the whole budget.
const FILE_RESERVE = 2 * FORK_RESERVE;
function footprintRoom(extra, P, kind) {
  if (!FOOTPRINT_BUDGET) return true;
  const want = (extra || 0) + (kind === 'proc' ? FORK_RESERVE + WORKER_EST : kind === 'file' ? FILE_RESERVE : 0);
  const over = () => heldBytes() + tabOthers() + want - FOOTPRINT_BUDGET;
  let o = over();
  if (kind === 'ahead') return o <= 0;                            // only a convenience: nothing is dropped for it
  if (o > 0) {
    fileBytesAt = 0; o = over();                                  // on fresh numbers
    // refused a moment ago and nothing to drop then: do not walk everything again for each call of a fork bomb
    if (o > 0 && want < FOOTPRINT_BUDGET && Date.now() - relieveAt > 200) { relieve(o); o = over(); if (o > 0) { tabTrimOthers(); o = over(); } if (o > 0) relieveAt = Date.now(); }
  }
  if (o <= 0 || (kind === 'proc' && P && o <= FORK_RESERVE && notTopRun(P))) return true;
  if (!footRefused++) post(`[host] near this device's memory budget (${Math.round(FOOTPRINT_BUDGET / 1048576)} MB, the iOS page limit): ${kind === 'proc' ? 'new processes and threads get EAGAIN' : kind === 'file' ? 'files in memory get ENOSPC' : 'mmap gets ENOMEM'} until some memory is freed\n`, 2);
  return false;
}
let relieveAt = 0;
function fileRoom(n) {   // n more bytes for a file kept in RAM
  if (!FOOTPRINT_BUDGET || n <= 0) return true;
  if (n < 65536) { fileBytesC += n; if ((fileSmall += n) < 1 << 20) return true; n = fileSmall; fileSmall = 0; fileBytesC -= n; }   // small ones are checked by the megabyte
  if (!footprintRoom(n, null, 'file')) return false;
  fileBytesC += n; return true;
}
let fileSmall = 0;
function forkRoom(extra, P) {
  noteLive();
  if (!footprintRoom(extra, P, 'proc')) return false;
  if (RESERVE_POOL && reserved > RESERVE_POOL * 5 / 6) { gcNudge(); if (!P || !notTopRun(P)) return false; }   // Safari's address space: the last of it is for the other runs
  if (!memCeil) return true;
  if (Date.now() - memCeilAt > MEM_CEIL_MS) { memCeil = 0; memCeilN = 0; return true; }
  // near the count ceiling, idle pooled memories go first (they hold address space too)
  if (memCeilN && liveMemCount() + 1 + FORK_RESERVE_N > memCeilN) dropSpareAny();
  const live = liveProcBytes(), cnt = liveMemCount();
  if (live + (extra || 0) + FORK_RESERVE <= memCeil && (!memCeilN || cnt + 1 + FORK_RESERVE_N <= memCeilN)) return true;
  if (P && live + (extra || 0) <= memCeil && (!memCeilN || cnt + 1 <= memCeilN) && notTopRun(P)) return true;
  if (!memCeilRefused++) post(`[host] near this tab's memory ceiling (${procs.size} processes, ${Math.round(memCeil / 1048576)} MB, ${memCeilN} memories): new processes and threads get EAGAIN until some exit\n`, 2);
  return false;
}
// WORKER REINCARNATION: a process worker whose guest exited cleanly is not terminated --
// it is parked here and handed to the NEXT process of the same module: kernel restores its
// linear memory from the pristine snapshot (captured at first 'ready'), worker resets
// globals/dlopen/fork state ('reincarnate'). No WebAssembly.instantiate -- the largest
// single cost of a worker-engine spawn. Excluded: dlopen users (side-module table edits
// are not in memory), hosts of live threads, trapped runs, startup failures.
// MEMORY-BOUNDED (the CI pjdfstest OOM, 2026-12-03): a grown wasm memory never shrinks, so
// a pooled worker pins everything its last life grew to. A worker whose last life grew
// past pristine+128MB is terminated outright, and the pool pins at most 512MB total;
// dropSpareAny frees recycled workers too when a start hits the wasm budget.
const recycled = new Map();        // modKey -> [{ w, memory, memBytes, clean }]
const RECYCLE_MAX = 4, RECYCLE_BIG_MOD = 4 << 20;
const RECYCLE_MAX_BYTES = 512 << 20;
const RECYCLE_CHEAP_BYTES = 8 << 20;   // runInWorker: a recycled worker this close to pristine size beats a ready spare
let recycleBytes = 0;
const pristineSnap = new Map();    // modKey -> Uint8Array of memory at first 'ready'
const pristineGlobals = new Map(); // modKey -> { name: value }
function takeRecycled(modKey) {
  poolUsed = Date.now();
  const q = recycled.get(modKey);
  const e = q && q.shift();
  if (!e) return null;
  if (!q.length) recycled.delete(modKey);
  recycleBytes -= e.memBytes || 0;
  return e;   // its dead stack is cleared by the worker itself on 'reincarnate' (clearBelow)
}
function offerRecycled(modKey, w, memory, bulk) {
  poolUsed = Date.now();
  // A node worker is never pooled: it closes itself at exit and has no 'reincarnate', so the next
  // node process got no 'ready' from it and hung. WebKit delivers 'exit' before the serve loop sees
  // DONE, so there every node process came here, and every second `node` hung (2026-12-22).
  if (NODE_STUB_RE.test(modKey)) { try { w.terminate(); } catch (_) {} keepDeadMem(modKey, memory, true); return; }
  if (!slotKeep()) { try { w.terminate(); } catch (_) {} slotFreed(); return; }   // another kernel waits for its memory
  let bytes = 0; try { bytes = memory ? memory.buffer.byteLength : 0; } catch (_) {}
  const snap = pristineSnap.get(modKey);
  // Its start image was dropped while it ran (dropImagesIfIdle): there is nothing to reset it to, and the
  // next start would take this used memory for the program's start image (a shell's fork child then trapped).
  if (!snap) { try { w.terminate(); } catch (_) {} return; }
  if (bytes > snap.length + (128 << 20)) { try { w.terminate(); } catch (_) {} return; }
  if (!memory.__waliKey) { try { memory.__waliKey = modKey; } catch (_) {} }
  while (recycleBytes + bytes > RECYCLE_MAX_BYTES) {
    let q0 = null;
    for (const qq of recycled.values()) { if (qq.length && (!q0 || qq[0].memBytes > q0[0].memBytes)) q0 = qq; }
    if (!q0) break;
    const old = q0.shift();
    recycleBytes -= old.memBytes || 0;
    try { old.w.terminate(); } catch (_) {}
    keepDeadMem(old.memory && old.memory.__waliKey, old.memory);
    if (!q0.length) for (const [k, qq] of recycled) if (qq === q0) { recycled.delete(k); break; }
  }
  let q = recycled.get(modKey);
  if (!q) { q = []; recycled.set(modKey, q); }
  // a big program (python, git): one idle worker, not four -- each holds an instance and megabytes of used memory
  const rmax = (modBytes.get(modKey) || 0) > RECYCLE_BIG_MOD ? 1 : RECYCLE_MAX;
  while (q.length >= rmax) { deadWhy.rOver = (deadWhy.rOver || 0) + 1; const old = q.shift(); recycleBytes -= old.memBytes || 0; try { old.w.terminate(); } catch (_) {} keepDeadMem(modKey, old.memory); }
  const e = { w, memory, memBytes: bytes, bulk0: bulk };
  q.push(e);
  recycleBytes += bytes;
  preReincarnate(modKey, e);
  // The last life's stack below the initial stack pointer (which neither the fork copy nor the
  // reset rewrite; stack-first layouts, see deadBelow) is cleared by the WORKER when it is reused:
  // 'reincarnate' carries clearBelow. Done here it scanned ~8 MB on this thread per reuse (~2-3 ms,
  // most of it page faults on never-touched memory) while every other process's syscalls waited.
}
// Reset a pooled worker NOW, not when the next process takes it: 'reincarnate' (rebind a fresh
// control block, reset globals, clear the dead stack) is a round trip to the worker, ~0.2 ms that
// every fork and every exec waited for (2026-12-14, 200 x busybox true: F.boot 0.21 + X.boot
// 0.21 ms of a ~2.6 ms spawn). Done here it overlaps with whatever runs next.
function preReincarnate(modKey, e) {
  const mod = modCache.get(modKey), PM = mod && planMeta.get(mod);
  if (!PM || NODE_STUB_RE.test(modKey)) return;
  // the previous life's dlopen staging buffer: only a carrier, its contents never matter (a new
  // growable 1 MB SAB per process was the second biggest item of the kernel profile)
  let bulk = e.bulk0; e.bulk0 = null;
  if (!bulk) try { bulk = newBulk(); } catch (_) { return; }   // no room now: it starts cold
  const ctl = new SharedArrayBuffer(KCTL.BYTES), L = layoutOf(modKey);
  let settle; const ready = new Promise((res) => { settle = res; });
  Object.assign(e, { ctl, bulk, ready, settle: (m) => settle(m), names: PM.names });
  e.w.onmessage = (ev) => { if (ev.data && ev.data.t === 'ready') settle(ev.data); };
  // The reset to the pristine image (restorePages) on the worker's own thread, now, while it
  // idles in the pool -- not on the kernel thread on the next process's critical path (it was
  // ~0.16 ms of every exec, 2026-12-14). Needs the image in shared memory (takePristine).
  const snap = pristineSnap.get(modKey);
  const restore = (L && snap && snap.buffer instanceof SharedArrayBuffer)
    ? { snap: snap.buffer, len: snap.length, lo: L.spTop > 0 ? Math.floor(L.spTop / PAGE) * PAGE : 0, runs: L.snapRuns, hw: L.snapHW, hi: restoreHi(modKey) } : null;
  // The import names and signatures go once per worker and plan: structured-cloning them for
  // every process was most of this function's cost. The SIMD page test (fcp.wat) goes once.
  const same = e.w.__names === PM.names; e.w.__names = PM.names;
  if (restore && !e.w.__fcp && fcpFor(e.memory, e.memory)) { restore.fcp = fcpMod; e.w.__fcp = true; }
  e.w.postMessage({ t: 'reincarnate', ctl, names: same ? null : PM.names, sigs: same ? null : PM.sigv, bulk, globals: pristineGlobals.get(modKey) || {},
                    clearBelow: (L && L.spTop > 0) ? Math.floor(L.spTop / PAGE) * PAGE : 0, park: true, restore });
}
// The restore clears nothing at or above the module's initial memory size: memory there is reached
// only through mmap (brk never grows; stacks, TLS and malloc arenas are mmapped), and the next
// life's mmap zeroes every block it hands out that is not known zero (seedGrownTail adds the tail
// as not known zero; mmapClaim always zeroes). Clearing it here too zeroed it twice -- python
// leaves 20-60 MB above its initial size, ~9 ms of scan and fill per reuse (2026-12-14).
function restoreHi(modKey) {
  const lim = modSharedMem.get(modKey);
  return mmapPool && lim && lim.initial > 0 ? lim.initial * PAGE : 0;
}
// Start a parked worker (see preReincarnate; proc worker parkForGo): params in ARGS, then the state.
const KPARK_RUN = 9, KPARK_REWIND = 10, KPARK_BYE = 11;
// argv into the bulk buffer for the worker (proc worker takeArgv): u32 argc, then per argument
// u32 length + its bytes. Returns the bytes used, 0 if it does not fit (the kernel answers).
function putArgv(bulk, argv, env) {
  if (!bulk || !argv) return 0;
  const parts = argv.map((a) => benc(a)); let n = 4; for (const b of parts) n += 4 + b.length;
  const eb = env && env.length ? envBytes(env) : new Uint8Array(0); n += 4 + eb.length;   // then the environment (__get_init_env0)
  if (bulk.byteLength < n) { if (!bulk.growable || n > bulk.maxByteLength) return 0; try { bulk.grow(n); } catch (_) { return 0; } }
  const dv = new DataView(bulk), u8 = new Uint8Array(bulk); let o = 4; dv.setUint32(0, parts.length, true);
  for (const b of parts) { dv.setUint32(o, b.length, true); u8.set(b, o + 4); o += 4 + b.length; }
  dv.setUint32(o, eb.length, true); u8.set(eb, o + 4);
  return n;
}
// Futexes are waited on in the process workers (wali-proc-worker.js "FUTEX in the process's own
// worker"). A signal ends the main thread's wait: set its kick flag, then wake the address it
// waits on (in that order; it checks the flag between publishing the address and sleeping).
const FX_ADDR = 12, FX_KICK = 13, FX_SHM = 14;
function fxKick(P) {
  const m = P._main; if (!m || !m.i32) return;
  Atomics.store(m.i32, FX_KICK, 1);
  const ad = Atomics.load(m.i32, FX_ADDR) >>> 0;
  if (ad) { try { Atomics.notify(new Int32Array(P.memory.buffer), ad >> 2); } catch (_) {} }
}
function fxShm(P) { for (const c of P._fxCtls || []) Atomics.store(c, FX_SHM, 1); }   // SysV shm attached: futexes through the kernel
function parkGo(ctl, state, args) {
  const c32 = new Int32Array(ctl), c64 = new BigInt64Array(ctl), b = KCTL.ARGS >> 3;
  for (let k = 0; k < args.length; k++) c64[b + k] = BigInt(Math.trunc(args[k] || 0));
  Atomics.store(c32, 0, state); Atomics.notify(c32, 0);
}
function dropSpareAny() {                 // free ONE pinned spare (worker + its memory)
  deadMems.length = 0;
  for (const [k, q] of recycled) { const e = q.shift();
    if (!q.length) recycled.delete(k);
    if (e) { recycleBytes -= e.memBytes || 0; try { e.w.terminate(); } catch (_) {} return true; } }
  for (const [k, list] of spares) { const sp = list.shift();
    if (!list.length) spares.delete(k);
    if (sp) { try { sp.w.terminate(); } catch (_) {} return true; } }
  return false;
}
// IDLE TRIM (2026-12-05): the spare and recycled pools are each a process worker with its own
// wasm memory -- about half of an idle kernel (5,000-file bench: an idle kernel 86-102 MB with
// them, 39-45 MB without). They pay off while commands run back to back; a kernel that has started
// no process for POOL_IDLE_MS frees them (a shell idle at its prompt counts as idle: dropping a
// pooled worker is safe at any time, the out-of-memory path does it), so kernels in the
// background shrink. The next command starts one worker cold and the pools refill behind it.
const POOL_IDLE_MS = 15000;
let poolUsed = Date.now(), poolTrims = 0;
// /proc/walios-mem: where this kernel's memory sits (MB). For the memory A/Bs (tests/bench/mem-diet).
function memStatText() {
  const MB = (n) => (n / 1048576).toFixed(1);
  let fb = 0, fn = 0, zb = 0, zn = 0, zo = 0; for (const f of files.values()) { if (!f) continue; const d = czPlain(f); if (d) { fb += d.byteLength || 0; fn++; } if (f.cz) { zb += f.cz.byteLength; zn++; if (!d) zo++; } }
  let mb = 0; for (const k of modCache.keys()) mb += modBytes.get(k) || 0;
  let pb = 0; for (const v of pristineSnap.values()) pb += v.byteLength || v.length || 0;
  let sn = 0, sb = 0; for (const q of spares.values()) for (const sp of q) { sn++; try { sb += sp.memory ? sp.memory.buffer.byteLength : 0; } catch (_) {} }
  let rn = 0; for (const q of recycled.values()) rn += q.length;
  let pm = 0; for (const P of procs.values()) { try { pm += P.memory ? P.memory.buffer.byteLength : 0; } catch (_) {} }
  const hp = heldParts(); let hs = 0; for (const k in hp) hs += hp[k];
  return `files ${fn} ${MB(fb)}
cz ${zn} ${MB(zb)} out ${zo} ins ${czIns} ${czInMs.toFixed(0)}ms
mod_evicts ${modEvicts}
modules ${modCache.size} ${MB(mb)}
pristine ${pristineSnap.size} ${MB(pb)} held ${MB([...pristineSnap.keys()].reduce((n, k) => { const L = modLayout.get(k); return n + (L ? L.snapRuns.reduce((m, r) => m + r[1] - r[0], 0) : (pristineSnap.get(k) || []).length); }, 0))}
spares ${sn} ${MB(sb)}
recycled ${rn} ${MB(recycleBytes)}
procs ${procs.size} ${MB(pm)}
disk_tars ${bzTars} replays ${tarReplays} file_ins ${bzIns} outs ${bzOuts} reads ${bzReads} ${bzReadMs.toFixed(0)}ms ${MB(bzReadBytes)}
dead_mems ${deadMems.length} kept ${deadMemKept} reused ${deadMemReused} lost ${deadMemLost} why ${JSON.stringify(deadWhy)} nudges ${gcNudges}
held ${MB(hs)} ${Object.entries(hp).map(([k, v]) => k + ' ' + MB(v)).join(' ')}
budget ${MB(FOOTPRINT_BUDGET)} other_kernels ${MB(tabOthers())} relieved ${MB(relieved)} refused ${footRefused} ceiling ${(memCeil / 1048576).toFixed(1)} ${memCeilN} swap ${swapOut} of ${swap ? swap.end / PAGE_SZ : -1}
tab_slots mine ${liveMemCount()} others ${tabSlots().n} limit ${slotCeil()} waits ${slotWaits} trims ${slotTrims}
`;
}
function poolStatText() { let n = 0; for (const q of spares.values()) n += q.length; for (const q of recycled.values()) n += q.length; return `pool_workers ${n}\npool_trims ${poolTrims}\n`; }
function trimPoolsIfIdle() {
  if (Date.now() - poolUsed < POOL_IDLE_MS || (!spares.size && !recycled.size && !deadMems.length)) return;
  let n = 0; if (deadMems.length) n++; while (dropSpareAny()) n++;
  if (n) { poolTrims++; slotPut(); setTimeout(gcNudge, 5); }
}
{ const t = setInterval(trimPoolsIfIdle, 5000); if (t && t.unref) t.unref(); }
// MEMORY DIET (2026-12-06, tests/bench/mem-diet/ab.mjs). Nothing a kernel loaded was ever let go: every
// program it ever ran kept its compiled module (plus its pristine memory snapshot), and every package file stayed in RAM uncompressed.
// (1) a program not started for MOD_IDLE_MS, with no live process, drops all of those; its next
//     start fetches (browser HTTP cache) and compiles it again, as a first start does.
// (2) package files (installed from a bundle tar: f.pkg) are deflated in the background once no
//     program has started for PKG_IDLE_MS; f.data becomes an accessor that inflates them on the next
//     read (czInflate, synchronous: the syscall path cannot await) and keeps them in RAM again,
//     the deflated copy kept too, so the next idle period puts them out for free.
// (Warm spares stay: the idle trim above already frees them after POOL_IDLE_MS, and the spawn path
// leans on them -- turning them off saved nothing at idle in the A/B and cost ~5% while busy.)
const MOD_IDLE_MS = 60000, PKG_IDLE_MS = 60000;
const modUsed = new Map();          // modKey -> last start/compile
let lastStartAt = Date.now(), modEvicts = 0, czIns = 0, czInMs = 0, czOuts = 0;
function modTouch(k) { lastStartAt = Date.now(); if (k) modUsed.set(k, lastStartAt); }
function evictIdleModules(idleMs = MOD_IDLE_MS) {
  const now = Date.now(), live = new Set();
  for (const P of procs.values()) live.add(P.modKey);
  for (const k of [...modCache.keys()]) {
    if (live.has(k) || now - (modUsed.get(k) || 0) < idleMs) continue;
    if (lazyTarsBusy.has(k)) continue;
    modCache.delete(k); modBytes.delete(k);
    pristineSnap.delete(k); pristineGlobals.delete(k);
    const sl = spares.get(k); if (sl) { for (const sp of sl) { try { sp.w.terminate(); } catch (_) {} } spares.delete(k); }
    const rq = recycled.get(k); if (rq) { for (const e of rq) { recycleBytes -= e.memBytes || 0; try { e.w.terminate(); } catch (_) {} } recycled.delete(k); }
    modEvicts++;
  }
}
// A program's start image (pristineSnap) only makes its next start faster: once no program has started for
// POOL_IDLE_MS they all go, those of running programs too. The next start of one is a first start, which takes it again.
function dropImagesIfIdle() {
  if (!pristineSnap.size || Date.now() - lastStartAt < POOL_IDLE_MS) return;
  for (const q of [spares, recycled]) for (const v of q.values()) if (v.length) return;   // (a pooled worker is reset from it: the pool goes first)
  pristineSnap.clear(); pristineGlobals.clear(); modLayout.clear(); gcNudge();
}
const czInflate = (() => {
  const LB = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LE = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DB = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DE = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const ORD = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  // table: count[len] and symbols sorted by code; plus a 9-bit fast lookup (sym << 4 | len, 0 = slow path)
  function build(lens, n) {
    const count = new Uint16Array(16), sym = new Uint16Array(n), offs = new Uint16Array(16), fast = new Uint16Array(512);
    for (let i = 0; i < n; i++) count[lens[i]]++;
    count[0] = 0;
    for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1];
    for (let i = 0; i < n; i++) if (lens[i]) sym[offs[lens[i]]++] = i;
    // fast table: walk codes in canonical order; codes up to 9 bits, stored bit-reversed (LSB-first stream)
    let code = 0, k = 0;
    for (let len = 1; len <= 9; len++) {
      for (let c = 0; c < count[len]; c++, k++) {
        let r = 0; for (let b = 0; b < len; b++) r |= ((code >> b) & 1) << (len - 1 - b);
        for (let x = r; x < 512; x += 1 << len) fast[x] = (sym[k] << 4) | len;
        code++;
      }
      code <<= 1;
    }
    return { count, sym, fast };
  }
  const fl = new Uint8Array(288); fl.fill(8, 0, 144); fl.fill(9, 144, 256); fl.fill(7, 256, 280); fl.fill(8, 280, 288);
  const FIXL = build(fl, 288), FIXD = build(new Uint8Array(30).fill(5), 30);
  return function czInflate(src, outLen) {
    const out = new Uint8Array(outLen);
    let pos = 0, bb = 0, bc = 0, op = 0;
    const need = (n) => { while (bc < n) { bb |= (src[pos++] | 0) << bc; bc += 8; } };
    const bits = (n) => { need(n); const v = bb & ((1 << n) - 1); bb >>>= n; bc -= n; return v; };
    const decode = (h) => {
      need(9);
      const e = h.fast[bb & 511];
      if (e) { const l = e & 15; bb >>>= l; bc -= l; return e >> 4; }
      let code = 0, first = 0, index = 0;
      for (let len = 1; len < 16; len++) {
        code |= bits(1);
        const c = h.count[len];
        if (code - c < first) return h.sym[index + (code - first)];
        index += c; first += c; first <<= 1; code <<= 1;
      }
      throw new Error('inflate: bad code');
    };
    let last = 0;
    do {
      last = bits(1);
      const type = bits(2);
      if (type === 0) {
        bb = 0; bc = 0;   // to the byte boundary (bits() only ever holds the current byte's rest here)
        const len = src[pos] | (src[pos + 1] << 8); pos += 4;
        out.set(src.subarray(pos, pos + len), op); pos += len; op += len;
        continue;
      }
      let L, D;
      if (type === 1) { L = FIXL; D = FIXD; }
      else if (type === 2) {
        const nl = bits(5) + 257, nd = bits(5) + 1, nc = bits(4) + 4;
        const cl = new Uint8Array(19);
        for (let i = 0; i < nc; i++) cl[ORD[i]] = bits(3);
        const C = build(cl, 19);
        const lens = new Uint8Array(nl + nd);
        for (let i = 0; i < nl + nd;) {
          const s = decode(C);
          if (s < 16) lens[i++] = s;
          else { let v = 0, r; if (s === 16) { v = lens[i - 1]; r = 3 + bits(2); } else if (s === 17) r = 3 + bits(3); else r = 11 + bits(7); while (r--) lens[i++] = v; }
        }
        L = build(lens.subarray(0, nl), nl); D = build(lens.subarray(nl), nd);
      } else throw new Error('inflate: bad block type');
      for (;;) {
        const s = decode(L);
        if (s < 256) { out[op++] = s; continue; }
        if (s === 256) break;
        const len = LB[s - 257] + bits(LE[s - 257]);
        const ds = decode(D);
        const dist = DB[ds] + bits(DE[ds]);
        let from = op - dist;
        for (let i = 0; i < len; i++) out[op++] = out[from++];
      }
    } while (!last);
    if (op !== outLen) throw new Error('inflate: ' + op + ' bytes, expected ' + outLen);
    return out;
  };
})();
const czPlain = (f) => { const d = Object.getOwnPropertyDescriptor(f, 'data'); return d && 'value' in d ? d.value : undefined; };
const CZ_DATA = { configurable: true, enumerable: true,
  get() { return czIn(this); },
  set(v) { delete this.cz; Object.defineProperty(this, 'data', { configurable: true, enumerable: true, writable: true, value: v }); } };
function czIn(f) {
  const t0 = performance.now();
  const d = czInflate(f.cz, f.czS);
  Object.defineProperty(f, 'data', { configurable: true, enumerable: true, writable: true, value: d });
  czIns++; czInMs += performance.now() - t0;
  return d;
}
let czBusy = false;
async function czSweep() {
  if (czBusy || Date.now() - lastStartAt < PKG_IDLE_MS) return;
  czBusy = true;
  try {
    for (const f of [...files.values()]) {
      if (Date.now() - lastStartAt < PKG_IDLE_MS) break;          // a program started: stop
      if (!f || !f.pkg || f.bz || f.czSkip || f.lzOut || f.br !== undefined || f.sym !== undefined) continue;
      const plain = czPlain(f);
      if (!plain || f.size < 1024) continue;                      // out already, or too small to pay
      if (f.cz && f.czM === f.mtimeMs && f.czS === f.size) { Object.defineProperty(f, 'data', CZ_DATA); czOuts++; continue; }
      const src = plain.subarray(0, f.size);
      let c;
      try { c = new Uint8Array(await new Response(new Blob([src]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()); }
      catch (_) { return; }                                       // no CompressionStream: stay as is
      if (czPlain(f) !== plain || f.size !== src.length) continue;  // written while we deflated
      if (c.length > f.size * 0.85) { f.czSkip = 1; continue; }   // barely compresses (already compressed data)
      f.cz = c; f.czM = f.mtimeMs; f.czS = f.size;
      Object.defineProperty(f, 'data', CZ_DATA); czOuts++;
    }
  } finally { czBusy = false; }
}
{ const t = setInterval(() => { try { evictIdleModules(); } catch (_) {} try { dropImagesIfIdle(); } catch (_) {} try { bzSweep(); } catch (_) {} czSweep(); }, 5000); if (t && t.unref) t.unref(); }
function waitForMemRoom(ms) {             // resolve early when a process exits, else at ms
  const before = procs.size;
  return new Promise((res) => { if (procs.size < before) return res();
    const t0 = Date.now();
    const iv = setInterval(() => { if (procs.size < before || Date.now() - t0 >= ms) { clearInterval(iv); res(); } }, 50);
  });
}

// A TAB FULL OF THE PAGE BEFORE IT (2026-12-27). After a reload the old page's programs still hold their memories: the
// browser gives their workers 2 s to stop, and then the memories stay until the page's own thread collects its garbage,
// which nothing makes it do. A desktop with Chromium holds about 60 of the 125 a Chrome tab has room for, so after two quick
// reloads the next desktop could not start (black screen), and the ceiling learned from that (one program) refused every
// fork for a minute. So a start that finds no memory first asks the page to collect ({t:'gc'}, hostChannel) and tries again
// for a while. Only when that brings nothing is it this tab's real limit (noteMemCeil); from then on starts fail at once.
const MEM_WAIT_MS = 6000;
// Safari: a memory smaller than its share is made only after a wait for room brought nothing (poolGave). Taking it at once left
// the next desktop with 31 MB programs and then without a transfer buffer, while the page before still held the pool.
let poolGave = -1e15;
const poolWaits = () => RESERVE_POOL > 0 && Date.now() - poolGave > MEM_CEIL_MS;
async function waitRoom(make, P) {   // make() once there is room; its error when there is none to be had
  for (const t0 = Date.now(); ;) {
    try { return make(); }
    catch (e) {
      if (!OOM_RE.test(String((e && e.message) || e))) throw e;
      if (await memWait(t0, P)) continue;
      if (!poolWaits()) throw e;
      poolGave = Date.now();
    }
  }
}
async function memWait(since, P) {   // true: try again
  const o = tabSlots(), waited = Date.now() - since;
  if (P && killedGen(P)) return false;
  if (o.n ? waited > (o.live ? SLOT_WAIT_MS : MEM_WAIT_MS) : ((memCeil && Date.now() - memCeilAt <= MEM_CEIL_MS) || waited > MEM_WAIT_MS)) return false;
  if (o.n && waited > 2000) Atomics.store(tabMem, SL_HARDAT, secNow());
  if (o.n && waited > 1200) noteSlotCeil();   // the idle ones were given back by now: this is what the tab holds
  try { self.postMessage({ t: 'gc' }); } catch (_) {}
  gcNudge();
  if (o.n) await slotWait(300); else await new Promise((r) => setTimeout(r, 400));
  return true;
}

const modSharedMem = new Map(); // key -> {initial, maximum} for a shared env.memory import (wasi-threads)
// walios-node: a process whose USERSPACE is JavaScript on the page's own V8 rather
// than a wasm guest. Everything else is identical -- same control block, same
// syscalls, same pid, same fd table -- so only the worker script differs.
// node-stub.wasm is a real WALI module declaring the syscall imports and a shared
// env.memory, purely so _workerPlan() can derive names/sigs/memory the way it does
// for any guest; the node worker never instantiates it. See node/.
const NODE_STUB_RE = /node-stub\.wasm/;
const NODE_WORKER_URL = new URL('node/node-proc-worker.js?v=nl5', self.location.href).href;
// node's lib/ (4.3 MB of sources): the first node worker fetches, inflates and parses
// node-lib.json.gz and hands it back as one SharedArrayBuffer of UTF-8 sources + an index
// ({t:'node-lib'}); every later node worker gets that in 'init' and decodes only the modules it
// requires. Each node start fetched + parsed the whole bundle itself: 170-430 ms (2026-12-14).
let nodeLibShared = null;
// The builtin ids the last node boot compiled, in order ({t:'node-warm'}): a node spare compiles
// them while it waits, so the next boot finds them ready (~50 ms of a cold worker's start).
let nodeWarmIds = null;
const nodeLibTake = (m) => { if (!nodeLibShared && m.sab instanceof SharedArrayBuffer && Array.isArray(m.index)) nodeLibShared = { sab: m.sab, index: m.index }; };   // site build: next to this worker
const modSigs = new Map();      // key -> Map('module.name' -> {params, results, retI64}) for the process-worker proxy

// A wasm binary's ABI from its `wali.abi` custom section ("ilp32": walios ILP32, 32-bit long;
// none: WALI's 64-bit long), read by walking the section headers -- no compile needed.
function wasmIsIlp32(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes); let p = 8;
  const uleb = () => { let r = 0, s = 0, x; do { x = b[p++]; r += (x & 0x7f) * 2 ** s; s += 7; } while (x & 0x80); return r; };
  // (not TextDecoder: a big file's bytes can be a view of shared memory, which it refuses --
  // the throw used to make every large .so, numpy's _multiarray_umath, "the other ABI")
  const str = (s, e) => String.fromCharCode(...b.subarray(s, e));
  while (p < b.length) {
    const id = b[p++], len = uleb(), end = p + len;
    if (id === 0) { const n = uleb(); if (n === 8 && str(p, p + 8) === 'wali.abi') return str(p + 8, end).includes('ilp32'); }
    p = end;
  }
  return false;
}
// A side module must be built for its process's ABI: a struct or a `long` would mean two things.
function abiMismatch(proc, bytes, path) {
  const so = wasmIsIlp32(bytes);
  return so === !!proc.ilp32 ? '' : `${path} is built for ${so ? 'the walios ILP32 ABI (32-bit long)' : "WALI's 64-bit-long ABI"}, this program for ${proc.ilp32 ? 'ILP32' : 'the 64-bit-long one'}`;
}

// Parse a wasm side module's "dylink.0" custom section (MEM_INFO subsection id 1):
// how much linear memory + how many table slots it needs, so the dlopen loader can size them.
function parseDylink(mod) {
  const secs = WebAssembly.Module.customSections(mod, 'dylink.0');
  const info = { memsize: 0, memalign: 0, tablesize: 0, tablealign: 0 };
  if (!secs.length) return info;
  const b = new Uint8Array(secs[0]); let p = 0;
  const uleb = () => { let r = 0, s = 0, x; do { x = b[p++]; r |= (x & 0x7f) << s; s += 7; } while (x & 0x80); return r >>> 0; };
  while (p < b.length) { const id = b[p++], len = uleb(), end = p + len;
    if (id === 1) { info.memsize = uleb(); info.memalign = uleb(); info.tablesize = uleb(); info.tablealign = uleb(); }
    p = end; }
  return info;
}

// Parse a wasm module's import section for a SHARED memory import (wasm32-wasip1-threads
// binaries import env.memory as shared). Returns {initial, maximum} in pages, or null.
// Every imported function's signature, straight out of the binary.
//
// The process-worker proxy needs one fact per import: does it return an i64? A JS
// function imported into wasm must hand back a BigInt for an i64 result and a Number for
// an i32 one, and getting it wrong traps at the boundary. WALI is not uniform -- SYS_*
// return i64, but __cl_get_argc, __init and __cl_copy_argv return i32 and __proc_exit
// returns nothing -- and WebAssembly.Module.imports() does not report types in this
// browser, so read the type section ourselves. Verified against busybox (110 imports)
// and python_cxx (195): every imported function covered.
function parseImportSigs(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let p = 8;                                            // magic + version
  const uleb = () => { let r = 0, sh = 0, x; do { x = b[p++]; r |= (x & 0x7f) << sh; sh += 7; } while (x & 0x80); return r >>> 0; };
  const nm = () => { const n = uleb(); const t = td.decode(b.subarray(p, p + n)); p += n; return t; };
  const types = [], out = new Map();
  try {
    while (p < b.length) {
      const id = b[p++], size = uleb(), end = p + size;
      if (id === 1) {                                   // Type
        const n = uleb();
        for (let i = 0; i < n; i++) {
          if (b[p++] !== 0x60) { p = end; break; }
          const np = uleb(), params = []; for (let k = 0; k < np; k++) params.push(b[p++]);
          const nr = uleb(), results = []; for (let k = 0; k < nr; k++) results.push(b[p++]);
          types.push({ params, results });
        }
      } else if (id === 2) {                            // Import
        const n = uleb();
        for (let i = 0; i < n; i++) {
          const mod = nm(), name = nm(), kind = b[p++];
          if (kind === 0) { const t = types[uleb()] || { params: [], results: [] };
            out.set(mod + '.' + name, { params: t.params, results: t.results,
                                        retI64: t.results.length === 1 && t.results[0] === 0x7e }); }
          else if (kind === 1) { p++; const fl = b[p++]; uleb(); if (fl & 1) uleb(); }
          else if (kind === 2) { const fl = b[p++]; uleb(); if (fl & 1) uleb(); }
          else if (kind === 3) { p++; p++; }
          else if (kind === 4) { p++; uleb(); }         // tag (C++ exceptions: env.__cpp_exception)
        }
        return out;                                     // imports precede everything else
      }
      p = end;
    }
  } catch (e) { post('[host] parseImportSigs failed: ' + (e.message || e) + '\n', 2); }
  return out;
}

// A side module's calls to functions it imports AND defines itself, bound without a JS frame.
//
// C++ weak symbols (template instantiations, inline functions) are imported from env and
// exported by the same module, so that one definition wins program-wide. The main does not
// have them, and the module's own export does not exist until it is instantiated -- so they
// used to be bound to a JS function that looked the export up at call time. That put a JS
// frame under every such call (matplotlib has 195 of these imports, numpy/pandas 39, a C++
// extension built before the farm hid them had 3,447).
// Here: one small wasm module with a function per name, each a tail call through a private
// table; dlopen fills the table with the module's exports right after instantiating it.
// null = a signature this does not handle; the caller keeps the JS binding.
function dlSelfThunks(bytes, names) {
  try {
    const sigs = parseImportSigs(bytes), VAL = new Set([0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x70, 0x6f]);
    const leb = (n) => { const b = []; do { let x = n & 0x7f; n >>>= 7; if (n) x |= 0x80; b.push(x); } while (n); return b; };
    const sleb = (v) => { const b = []; for (;;) { const x = v & 0x7f; v >>= 7; if (v === 0 && !(x & 0x40)) { b.push(x); return b; } b.push(x | 0x80); } };   // v >= 0
    const sec = (id, body) => [id, ...leb(body.length), ...body];
    const types = [], tix = new Map(), fn = [], exps = [], code = [];
    names.forEach((name, i) => {
      const s = sigs.get('env.' + name);
      if (!s || ![...s.params, ...s.results].every(v => VAL.has(v))) throw new Error('signature of ' + name);
      const key = s.params.join() + '>' + s.results.join();
      let t = tix.get(key);
      if (t === undefined) { t = tix.size; tix.set(key, t); types.push(0x60, ...leb(s.params.length), ...s.params, ...leb(s.results.length), ...s.results); }
      fn.push(...leb(t));
      const nm = [...String(i)].map(c => c.charCodeAt(0));
      exps.push(...leb(nm.length), ...nm, 0, ...leb(i));
      const body = [0];
      for (let k = 0; k < s.params.length; k++) body.push(0x20, ...leb(k));
      body.push(0x41, ...sleb(i), 0x13, ...leb(t), 0, 0x0b);   // i32.const i; return_call_indirect (type t, table 0)
      code.push(...leb(body.length), ...body);
    });
    const n = names.length;
    const wasm = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
      ...sec(1, [...leb(tix.size), ...types]),
      ...sec(3, [...leb(n), ...fn]),
      ...sec(4, [1, 0x70, 0, ...leb(n)]),
      ...sec(7, [...leb(n + 1), 1, 0x74, 1, 0, ...exps]),
      ...sec(10, [...leb(n), ...code])]);
    const x = new WebAssembly.Instance(new WebAssembly.Module(wasm), {}).exports, fns = Object.create(null);
    names.forEach((name, i) => { fns[name] = x[i]; });
    return { fns, table: x.t };
  } catch (e) { post('[host] dlopen: own functions stay on the JS binding (' + (e.message || e) + ')\n', 2); return null; }
}

// Where the stack starts in a program that does not export __stack_pointer: wasm-ld makes it the first
// global, a mutable i32 set to a constant. takePristine checks that nothing sits below it. 0 = not found.
const modStackTop = new Map();   // modKey -> address
function parseStackTop(b) {
  try {
    let p = 8;
    const leb = () => { let v = 0, sh = 0, c; do { c = b[p++]; v += (c & 127) * 2 ** sh; sh += 7; } while (c & 128); return v; };
    while (p < b.length) {
      const id = b[p++], n = leb(), end = p + n;
      if (id === 10) return 0;
      if (id === 6) { if (!leb() || b[p++] !== 0x7f || b[p++] !== 1 || b[p++] !== 0x41) return 0; const v = leb(); return b[p] === 0x0b && v < 2 ** 26 ? v : 0; }
      p = end;
    }
  } catch (_) {}
  return 0;
}
function parseSharedMemImport(bytes) {
  try {
    let p = 8; // magic + version
    const u = () => { let x = 0, s = 0, b; do { b = bytes[p++]; x |= (b & 0x7f) << s; s += 7; } while (b & 0x80); return x >>> 0; };
    while (p < bytes.length) {
      const id = bytes[p++]; const size = u(); const end = p + size;
      if (id === 2) {
        const n = u();
        for (let i = 0; i < n; i++) {
          const ml = u(); p += ml; const nl = u(); p += nl; const kind = bytes[p++];
          if (kind === 0) { u(); }                                   // func: typeidx
          else if (kind === 1) { p++; const f = bytes[p++]; u(); if (f & 1) u(); } // table
          else if (kind === 2) { const f = bytes[p++]; const min = u(); let max = null; if (f & 1) max = u();
            if (f & 2) return { initial: min, maximum: max ?? min }; } // shared memory
          else if (kind === 3) { p++; }                              // global
        }
      }
      p = end;
    }
  } catch {}
  return null;
}

// ---- load-time fixes: link options the kernel needs, applied to the binary itself ----
// Two link options decide whether walios can give a guest Linux behaviour, and a binary
// built without them used to get a warning and a DIFFERENT behaviour instead:
//  - --export-table: a signal handler is a function-table index, and the kernel can only
//    call it through an exported __indirect_function_table. Without the export every
//    handler fell back to the default action (alarm+pause killed instead of woken).
//  - --import-memory: a thread is a second instance of the module on the SAME memory, so
//    a module that defines its own memory could never have threads (pthread_create EAGAIN).
// Both are pure container edits -- an extra export entry; a memory moved from the memory
// section to an env.memory import (one memory: index 0 either way, so no instruction or
// data segment changes) -- so do them here rather than ask every binary to be relinked.
// Only where they change behaviour: the table for a WALI guest that defines one and does
// not export it, the memory for a guest that defines one AND imports a thread spawn.
function walifyModule(bytes) {
  try {
    const rd = (b, q) => { let r = 0, s = 0, c; do { c = b[q++]; r |= (c & 0x7f) << s; s += 7; } while (c & 0x80); return [r >>> 0, q]; };
    const leb = (v) => { const o = []; do { let c = v & 0x7f; v >>>= 7; if (v) c |= 0x80; o.push(c); } while (v); return o; };
    const str = (s) => { const b = new TextEncoder().encode(s); return [...leb(b.length), ...b]; };
    const secs = []; let p = 8;
    while (p < bytes.length) { const id = bytes[p]; const [size, q] = rd(bytes, p + 1); secs.push({ id, body: bytes.subarray(q, q + size) }); p = q + size; }
    // imports: which modules, a thread spawn, an imported table/memory
    let wali = false, spawn = false, tableImported = false;
    const imp = secs.find((s) => s.id === 2);
    if (imp) {
      const b = imp.body; let [n, q] = rd(b, 0);
      for (let i = 0; i < n; i++) {
        let l; [l, q] = rd(b, q); const mod = new TextDecoder().decode(b.subarray(q, q + l)); q += l;
        [l, q] = rd(b, q); const nm = new TextDecoder().decode(b.subarray(q, q + l)); q += l;
        const kind = b[q++];
        if (mod === 'wali') wali = true;
        if (nm === '__wasm_thread_spawn' || nm === 'thread-spawn') spawn = true;
        if (kind === 0) [, q] = rd(b, q);
        else if (kind === 1) { tableImported = true; q++; const f = b[q++]; [, q] = rd(b, q); if (f & 1) [, q] = rd(b, q); }
        else if (kind === 2) { const f = b[q++]; [, q] = rd(b, q); if (f & 1) [, q] = rd(b, q); }
        else if (kind === 3) q += 2;
        else if (kind === 4) { q++; [, q] = rd(b, q); }
        else return bytes;                                       // unknown import kind: leave it alone
      }
    }
    const tab = secs.find((s) => s.id === 4), memSec = secs.find((s) => s.id === 5);
    let exp = secs.find((s) => s.id === 7);
    const exportNames = new Set();
    if (exp) { const b = exp.body; let [n, q] = rd(b, 0);
      for (let i = 0; i < n; i++) { let l; [l, q] = rd(b, q); exportNames.add(new TextDecoder().decode(b.subarray(q, q + l))); q += l; q++; [, q] = rd(b, q); } }
    const wantTable = wali && !tableImported && tab && rd(tab.body, 0)[0] >= 1 && !exportNames.has('__indirect_function_table');
    const wantMem = spawn && memSec && rd(memSec.body, 0)[0] === 1;
    if (!wantTable && !wantMem) return bytes;
    if (wantTable) {                                             // export table 0
      const entry = [...str('__indirect_function_table'), 0x01, 0x00];
      if (exp) { const [n, q] = rd(exp.body, 0); exp.body = new Uint8Array([...leb(n + 1), ...exp.body.subarray(q), ...entry]); }
      else { exp = { id: 7, body: new Uint8Array([...leb(1), ...entry]) };
        const at = secs.findIndex((s) => s.id >= 8 && s.id <= 12);   // start/elem/datacount/code/data follow export; tag (13) precedes it
        secs.splice(at < 0 ? secs.length : at, 0, exp); }
    }
    if (wantMem) {                                               // defined memory -> shared env.memory import
      const lim = memSec.body.subarray(rd(memSec.body, 0)[1]);
      let f = lim[0]; let [min, q] = rd(lim, 1); let max = (f & 1) ? rd(lim, q)[0] : null;
      if (!(f & 2)) { if (max === null || max > 32768) max = Math.max(min, 32768); f = 3; }   // a shared memory needs a maximum
      const entry = [...str('env'), ...str('memory'), 0x02, f, ...leb(min), ...(f & 1 ? leb(max) : [])];
      if (imp) { const [n, q2] = rd(imp.body, 0); imp.body = new Uint8Array([...leb(n + 1), ...imp.body.subarray(q2), ...entry]); }
      else { const at = secs.findIndex((s) => s.id > 2 && s.id !== 0); secs.splice(at < 0 ? secs.length : at, 0, { id: 2, body: new Uint8Array([...leb(1), ...entry]) }); }
      secs.splice(secs.indexOf(memSec), 1);
    }
    const parts = [bytes.subarray(0, 8)];
    for (const s of secs) parts.push(new Uint8Array([s.id, ...leb(s.body.length)]), s.body);
    const out = new Uint8Array(parts.reduce((a, x) => a + x.length, 0)); let o = 0;
    for (const x of parts) { out.set(x, o); o += x.length; }
    return WebAssembly.validate(out) ? out : bytes;             // never hand the guest a broken module
  } catch (_) { return bytes; }
}
// DEBUG SECTIONS ARE DROPPED BEFORE COMPILE (2026-12-12). The engine keeps a module's bytes for as
// long as the module lives, custom sections included: a farm Python built with debug info is
// 29.1 MB of which 20.7 MB is .debug_* that nothing here reads. Custom sections carry no
// meaning for execution; name (trap stack traces), dylink.0, wali.abi and the rest are kept.
function stripDebug(bytes) {
  try {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (b.length < 8 || b[0] !== 0 || b[1] !== 0x61 || b[2] !== 0x73 || b[3] !== 0x6d) return bytes;
    const keep = []; let p = 8, cut = 0, from = 0;
    while (p < b.length) {
      const s0 = p, id = b[p++]; let len = 0, sh = 0, x;
      do { x = b[p++]; len += (x & 0x7f) * 2 ** sh; sh += 7; } while (x & 0x80);
      const end = p + len; if (end > b.length) return bytes;
      if (id === 0) { let q = p, nl = 0; sh = 0; do { x = b[q++]; nl += (x & 0x7f) * 2 ** sh; sh += 7; } while (x & 0x80);
        if (nl >= 6 && nl < 64 && b[q] === 0x2e && b[q + 1] === 0x64 && b[q + 2] === 0x65 && b[q + 3] === 0x62 && b[q + 4] === 0x75 && b[q + 5] === 0x67) {   // ".debug"
          if (s0 > from) keep.push([from, s0]); from = end; cut += end - s0; } }
      p = end;
    }
    if (cut < 65536) return bytes;
    if (b.length > from) keep.push([from, b.length]);
    const out = new Uint8Array(b.length - cut); let o = 0;
    for (const [a, e] of keep) { out.set(b.subarray(a, e), o); o += e - a; }
    return out;
  } catch (_) { return bytes; }
}
// One program, one key: the same bytes reached two ways -- a manifest URL and a file of a package
// (git: `git` on PATH is the boot program, while git's own helpers run /usr/libexec/git-core/git,
// the package's copy) -- compiled twice and kept two sets of everything held per key (compiled
// code, warm spare workers, recycled workers with their memory, pristine snapshots): +140 MB
// for a git clone. compileGuest records each key's content print; vfsWasmKey runs a file whose
// bytes match a compiled key under that key.
const printKey = new Map();         // content print -> the key compiled from those bytes
const vfsAlias = new Map();         // vfs key -> the key it runs as
function contentPrint(b) {          // length + two independent 32-bit hashes over every byte
  const n4 = b.length >>> 2, w = new Int32Array(b.buffer, b.byteOffset, (b.byteOffset & 3) ? 0 : n4);
  let h1 = 0x811c9dc5 | 0, h2 = 0x9747b28c | 0, i = 0;
  if (w.length) for (; i < n4; i++) { const x = w[i]; h1 = Math.imul(h1 ^ x, 16777619); h2 = Math.imul(h2 ^ x, 0x5bd1e995); h2 ^= h2 >>> 13; }
  for (i = w.length ? n4 * 4 : 0; i < b.length; i++) { const x = b[i]; h1 = Math.imul(h1 ^ x, 16777619); h2 = Math.imul(h2 ^ x, 0x5bd1e995); h2 ^= h2 >>> 13; }
  return b.length + ':' + (h1 >>> 0).toString(36) + ':' + (h2 >>> 0).toString(36);
}
// Compile a guest module and record what the process workers need from its bytes.
function compileGuest(key, bytes) {
  printKey.set(contentPrint(bytes), key);
  const b = walifyModule(stripDebug(bytes));
  modCache.set(key, new WebAssembly.Module(b));
  modBytes.set(key, b.length || b.byteLength || 0);
  modTouch(key);
  modSigs.set(key, parseImportSigs(b));
  const sm = parseSharedMemImport(b); if (sm) modSharedMem.set(key, sm);
  modStackTop.set(key, parseStackTop(b));
}

// ---- process model ----
// Every process runs on its OWN worker (wali-proc-worker.js) and proxies each host
// import to this kernel over a SharedArrayBuffer; this thread is a never-blocked
// syscall server, so a parked guest blocks nothing else and pipelines run in parallel.
// Names in BLOCKING may park the caller: they run through the async implementations in
// sysAsync while the kernel keeps serving everyone else. (This used to be one of three
// engines; the other two -- and the SAB bridges that existed only to feed a parked
// kernel -- are gone.)
const KSPIN_MS = 0.02;   // _serve: poll this long for a process's next request before waitAsync (see there)
const KDIE_SPIN_MS = 0.3;   // _serve: after an exit (DIE), poll this long for the worker's DONE
// The serve loops' wait for a process's next request (kWait), past their own KSPIN_MS. Waking out
// of Atomics.waitAsync costs 15-30 us here, which every syscall paid once its process computed
// for more than KSPIN_MS between calls -- most real programs: python with ~40 us of work between
// calls paid 19 us per syscall, 3 us with none (2026-12-14). So ONE poller watches every waiting
// process's control block while anything happened in the last KPOLL_IDLE_MS, and lets the event
// loop run every KPOLL_SLICE_MS; past that the waits fall back to waitAsync, as before.
const KPOLL_IDLE_MS = 1, KPOLL_SLICE_MS = 2;
const WEBKIT = typeof navigator === 'object' && /AppleWebKit\//.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent);
// A turn of the event loop, then fn: a message to ourselves (microseconds; setTimeout(0) has a floor).
// WebKit runs a worker's timers only when no message is waiting, so a busy program's stream of these
// held every sleep and poll timeout back (15-35 s, 2026-12-25; tests/e2e/e2e-dns-stall.mjs). There, once a
// timer is due, the turn is a timer itself: the messages run out and the due ones go first.
const turnMC = new MessageChannel(), turnQ = [];
turnMC.port1.onmessage = () => turnQ.shift()();
if (turnMC.port1.unref) turnMC.port1.unref();
let timerDue = null, turnTimer = null;   // WebKit: is a timer overdue? fn as a timer
if (WEBKIT) {
  const set = self.setTimeout, clear = self.clearTimeout, setI = self.setInterval, clearI = self.clearInterval, due = new Map();   // id -> when
  let next = Infinity;
  const add = (id, ms) => { const t = performance.now() + (ms > 0 ? +ms : 0); due.set(id, t); if (t < next) next = t; };
  self.setTimeout = (f, ms, ...a) => { const id = set.call(self, () => { due.delete(id); f(...a); }, ms); add(id, ms); return id; };
  self.setInterval = (f, ms, ...a) => { const id = setI.call(self, () => { add(id, ms); f(...a); }, ms); add(id, ms); return id; };
  self.clearTimeout = (id) => { due.delete(id); clear.call(self, id); };
  self.clearInterval = (id) => { due.delete(id); clearI.call(self, id); };
  timerDue = () => { const t = performance.now(); if (t < next) return false; next = Infinity; for (const d of due.values()) if (d < next) next = d; return t >= next; };
  turnTimer = (f) => set.call(self, f, 0);
}
function eventTurn(fn) { if (timerDue && timerDue()) turnTimer(fn); else { turnQ.push(fn); turnMC.port2.postMessage(0); } }
const KW = [];   // waiting serve loops: { i32, state, res, done }
let kPollOn = false, kPollLast = 0, kPollSlice = 0;
function kWake(e) { if (e.done) return; e.done = true; const i = KW.indexOf(e); if (i >= 0) { KW[i] = KW[KW.length - 1]; KW.pop(); } e.res(); }
function kArm(e) {   // the fallback: waitAsync, exactly the old wait
  if (e.done || e.armed) return; e.armed = true;
  const q = Atomics.waitAsync(e.i32, 0, e.state);
  if (!q.async) kWake(e); else q.value.then(() => kWake(e));
}
// One pass over the waiting loops, then a microtask turn, always: whatever the pass woke (a serve loop, a
// pipe's reader) is a chain of promises, several turns long, and none of them runs while this function does.
// It used to poll on by itself for up to KPOLL_IDLE_MS after waking one: a blocking call picked up while
// nothing else went on waited that 1 ms out, twice per request to Wine's server (2026-12-29). Only after
// answering a call it polls on (up to KPOLL_RUN answered calls, KPOLL_GAP empty passes), and the clock is
// read every 32 turns: both per call were ~20% of the kernel thread under dd bs=1 (2026-12-14), and a
// pipe's reader woken for every line its writer flushes reads them one by one.
const KPOLL_RUN = 32, KPOLL_GAP = 64;
let kPollN = 0, kPollBusy = false;
// (a promise's turn: queueMicrotask makes a browser object each time, which only a full collection takes
//  back: 470 MB of them stood after Chromium's start, 2026-12-30)
const kTurn = Promise.resolve(), kPollSoon = () => { kTurn.then(kPoll); };
function kPollTurn() { kPollSlice = performance.now(); kPoll(); }
function kPoll() {
  let hit, woke = false, run = 0, gap = 0;
  do {
    hit = false;
    for (let i = KW.length - 1; i >= 0; i--) {
      const e = KW[i], v = Atomics.load(e.i32, 0);
      if (v === e.state) continue;
      if (v === KCTL.IDLE && e.state === KCTL.REPLY) { e.state = v; continue; }   // the guest took its reply: nothing to do yet
      // An ordinary syscall: answered here (the loop's tryFast), the loop stays parked.
      if (v === KCTL.REQ && e.fast && !e.armed) { const r = e.fast();
        if (r === 1) { e.state = KCTL.REPLY; hit = true; continue; }
        if (r) { e.served = r; } }
      kWake(e); woke = true;
    }
    if (hit) { run++; gap = 0; }
  } while (run && !woke && run < KPOLL_RUN && ++gap <= KPOLL_GAP);
  if (run || woke) kPollBusy = true;
  if (!KW.length) { kPollOn = false; heldWakeAll(Infinity); return; }
  if ((++kPollN & 31) === 0) {
    const t = performance.now();
    if (kHeld.size) heldWakeAll(t - KPOLL_IDLE_MS);
    if (kPollBusy) { kPollLast = t; kPollBusy = false; }
    else if (t - kPollLast > KPOLL_IDLE_MS) { for (const e of KW.slice()) kArm(e); kPollOn = false; heldWakeAll(Infinity); return; }
    if (t - kPollSlice > KPOLL_SLICE_MS) { eventTurn(kPollTurn); return; }   // a turn for the event loop (workers' messages, timers)
  }
  kPollSoon();
}
// The wait entry: e.p resolves when the control block leaves 'state'. null: it already has.
// kDrop(e) for a wait abandoned (the process is gone).
function kWait(i32, state, fast) {
  if (Atomics.load(i32, 0) !== state) return null;
  const e = { i32, state, res: null, done: false, armed: false, p: null, fast, served: 0 };
  e.p = new Promise((res) => { e.res = res; });
  KW.push(e); kPollLast = performance.now();
  if (!kPollOn) { kPollOn = true; kPollSoon(); }
  return e;
}
function kDrop(e) { if (e && !e.done) { e.done = true; const i = KW.indexOf(e); if (i >= 0) { KW[i] = KW[KW.length - 1]; KW.pop(); } } }
const BLOCKING = new Set(['read', 'readv', 'wait4', 'poll', 'ppoll', 'select', 'pselect6', 'epoll_wait', 'epoll_pwait', 'nanosleep', 'clock_nanosleep', 'execve', 'recvmsg', 'recvfrom', 'pause', 'sigsuspend', 'rt_sigsuspend', 'accept', 'accept4', 'futex', 'connect']);
// fcntl/flock park only when they wait for a lock (F_SETLKW / F_OFD_SETLKW, flock without
// LOCK_NB). Routing EVERY fcntl through sysAsync cost git ~10% (it calls F_GETFD/F_SETFD on
// nearly every open).
const argI32 = (x) => Number(typeof x === 'bigint' ? BigInt.asIntN(32, x) : x) | 0;
const lockWaits = (name, a) => name === 'fcntl' ? (argI32(a[1]) === 7 || argI32(a[1]) === 38)
  : name === 'flock' ? ((argI32(a[1]) & 4) === 0 && (argI32(a[1]) & ~4) !== 8) : false;
const isBlocking = (name, a) => BLOCKING.has(name) || ((name === 'fcntl' || name === 'flock') && lockWaits(name, a));
// The serve loop's synchronous path (_serveLoop, FAST_*): what kind of import idx is. 1: an ordinary
// syscall, its handler answers at once (or with a promise: a FUSE file). 2: read/readv, the same when
// the fd cannot make it wait (readNoWait). 3: fcntl/flock, the same unless they wait for a lock.
// -1: everything else goes through serveReq (blocking calls, exit, and what the loop takes itself).
const FAST_SLOW = new Set(['exit', 'exit_group', 'posix_spawn', 'execve', 'execveat', 'fork', 'vfork', 'clone', 'clone3']);
function fastKind(nm) {
  if (!nm || !nm.startsWith('wali.SYS_')) return -1;
  const s = nm.slice(9);
  if (s === 'read' || s === 'readv') return 2;
  if (s === 'fcntl' || s === 'flock') return 3;
  if (s === 'mmap') return 5;   // its handler takes the i64 arguments as BigInt (_sysHandler)
  return (BLOCKING.has(s) || FAST_SLOW.has(s)) ? -1 : 1;
}
// sysAsync('read') goes straight to sys for these: nothing to wait for (a plain file, a device,
// a pipe that has data or is at EOF).
const readNoWait = (h) => !h || h.nonblock || (!h.fusedev && h.std !== 0 && !h.hostcall && h.pty === undefined && !h.ino && !h.tfd && !h.sock
  && (!h.fifo || h.fifo.chunks.length > 0 || fifoEOF(h.fifo)) && (!h.spair || h.spair.rd.chunks.length > 0 || h.spair.rd.writers <= 0));
// Binaries linked against the OLDER wali-musl, whose fork() is plain musl _Fork(): it
// expects the syscall itself to return twice, which only Asyncify can do here. Without
// it the vfork protocol below would hand such a binary a pid it never treats as "run
// the child branch now", and it would then block forever on its own pipes -- so answer
// ENOSYS instead (python raises OSError at once). Everything built with the current
// toolchain carries the fork() macro and never hits this. A CPython rebuilt against the
// current wali-musl exports __wali_fork_begin and is let through (Process.forkMacro).
const PLAIN_MUSL_FORK = /python/i;
const inflight = new Set();   // live child task promises
// Process-worker control block. Mirrored in wali-proc-worker.js -- change both.
// i32[4]/i32[5] carry a handler address + signal number for KCTL.SIGNAL. 16 argument
// slots (i64 each) at ARGS: WASI path_open takes 9 and the block used to hold 8, so the
// 9th -- the OUT pointer for the opened fd -- was dropped and the fd landed at address 0.
const KCTL = { BYTES: 512, ARGS: 64, RET: 192, MAXARGS: 16, IDLE: 0, REQ: 1, REPLY: 2, DONE: 3, DIE: 4, FORKED: 5,
               SIGNAL: 6, SIGDONE: 7 };
// A module's import/export lists and ABI note, read once per module: WebAssembly.Module.imports()
// builds a fresh array of a few hundred objects per call, and every process start asked 3 times
// (plus exports twice, custom sections twice): ~1 ms of each start (2026-12-10).
const modMetaC = new WeakMap();
function modMeta(mod) {
  let m = modMetaC.get(mod);
  if (!m) {
    const imports = WebAssembly.Module.imports(mod), exports = WebAssembly.Module.exports(mod);
    const abi = WebAssembly.Module.customSections(mod, 'wali.abi').map((b) => td.decode(new Uint8Array(b)));
    m = { imports, needWasi: imports.some((i) => i.module === 'wasi_snapshot_preview1'),
          forkMacro: exports.some((e) => e.name === '__wali_fork_begin'),
          ilp32: abi.some((t) => t.includes('ilp32')), lp64: abi.some((t) => t.includes('lp64')) };
    modMetaC.set(mod, m);
  }
  return m;
}
// DEAD MEMORIES ARE HANDED ON (2026-12-11). A process memory nobody runs on any more -- a pooled
// worker pushed out of a full recycle queue, a worker ended at exit -- was left to the garbage collector, while the next spare or cold start made a new one
// (busybox: 8.1 MB reserved, ~1.8 MB in RAM each). The collector runs late: a 360-command loop
// held 103 such memories, 178 MB of RAM. They now wait here and the next start takes one.
// The wipe must not read pages that were never used (a read brings a page into RAM; wiping a
// memory whole made every reused one cost its full 8 MB), so only stack-first programs are kept
// (layoutOf): from the initial stack pointer up every page is checked, below it the dead stack's
// pages, top down, until DEADMEM_GAP clean ones in a row (as clearBelow in wali-proc-worker.js).
// A memory that grew stays grown, and the wipe and the fork copy read a grown tail whole, so one
// that grew past DEADMEM_GROWN is not kept. A fresh start on a grown memory gives the tail to its
// mmap free list (seedGrownTail), so its mallocs fill the tail instead of growing it further.
// A worker ended from outside (a kill, a trap) may still be on its last instruction when it is
// terminated: its memory (`hot`) is not handed on until DEADMEM_COOL_MS later. One whose guest
// had exited is idle: those can be taken at once (with the
// wait on all of them a fast loop found the list too young to use and made new memories).
const DEADMEM_MAX = 6, DEADMEM_GROWN = 3 << 20, DEADMEM_GAP = 16, DEADMEM_COOL_MS = 200;
const deadMems = [];   // { m, lo, t, initial, maximum }
let retireN = 0;
let deadMemKept = 0, deadMemReused = 0, deadMemLost = 0, gcNudges = 0, retireNudgeLost = 0;
const deadWhy = { full: 0, layout: 0, size: 0, dup: 0, other: 0, newSpare: 0, newProc: 0, maxLen: 0 };
// A memory that could not be kept (list full, grown too far) is garbage only the collector frees,
// and nothing tells the collector: a dead 8 MB wasm memory weighs a few bytes on the JS heap. The
// nudge: buffers that are made and dropped at once (never written, so they cost no RAM) count
// against the engine's external-memory budget, and going over it starts a collection.
function gcNudge() { gcNudges++; try { for (let i = 0; i < 8; i++) new ArrayBuffer(32 << 20); } catch (_) {} }
function keepDeadMem(modKey, memory, hot) {
  if (!memory || LOWMEM) return;
  if (!slotKeep()) { slotFreed(); return; }   // another kernel waits for it
  const n = deadMems.length; keepDeadMem1(modKey, memory, hot);
  if (deadMems.length === n && (++deadMemLost & 7) === 0) gcNudge();
}
function keepDeadMem1(modKey, memory, hot) {
  try {
    if (!memory || LOWMEM || !(memory.buffer instanceof SharedArrayBuffer)) { deadWhy.other++; return; }
    if (deadMems.length >= DEADMEM_MAX) { deadWhy.full++; return; }
    const L = layoutOf(modKey), lim = modSharedMem.get(modKey);
    if (!L || !(L.spTop > 0) || !lim) { deadWhy.layout++; return; }
    const len = memory.buffer.byteLength;
    if (len > deadWhy.maxLen) deadWhy.maxLen = len;
    if (len < lim.initial * PAGE || len > lim.initial * PAGE + DEADMEM_GROWN) { deadWhy.size++; return; }
    for (const e of deadMems) if (e.m === memory) { deadWhy.dup++; return; }
    for (const fb of fbMaps.values()) if (fb && fb.sab === memory.buffer) return;   // the page still reads a framebuffer in it
    deadMems.push({ m: memory, lo: Math.floor(L.spTop / PAGE) * PAGE, t: hot ? Date.now() : 0, initial: lim.initial, maximum: lim.maximum });
    deadMemKept++; poolUsed = Date.now();
  } catch (_) {}
}
function takeDeadMem(lim) {
  const now = Date.now();
  for (let i = 0; i < deadMems.length; i++) {
    const e = deadMems[i];
    if (e.initial !== lim.initial || e.maximum !== lim.maximum) continue;
    if (now - e.t < DEADMEM_COOL_MS) { deadWhy.cool = (deadWhy.cool || 0) + 1; continue; }
    deadMems.splice(i, 1);
    try {
      const buf = e.m.buffer, len = buf.byteLength, d = new Int32Array(buf, 0, len >>> 2), u8 = new Uint8Array(buf), W = PAGE >>> 2;
      const nz = (a) => { for (let j = a >>> 2, x = j + W; j < x; j += 8) if (d[j] | d[j + 1] | d[j + 2] | d[j + 3] | d[j + 4] | d[j + 5] | d[j + 6] | d[j + 7]) return true; return false; };
      for (let a = e.lo; a < len; a += PAGE) if (nz(a)) u8.fill(0, a, a + PAGE);
      for (let a = e.lo - PAGE, clean = 0; a >= 0 && clean < DEADMEM_GAP; a -= PAGE) { if (nz(a)) { u8.fill(0, a, a + PAGE); clean = 0; } else clean++; }
    } catch (_) { continue; }
    deadMemReused++; return e.m;
  }
  return null;
}
// SAFARI'S ADDRESS SPACE (2026-12-25). JavaScriptCore reserves a shared memory's whole maximum when it is made, out of
// one 32 GB pool per page that every ArrayBuffer comes from too (128 memories of 256 MB, 37 of 1 GB). Programs declare
// 2 GB: the XFCE desktop's first dozen used the pool up in 0.3 s, and then not even a small array could be made. So there a
// memory gets a share of what is left as its maximum: a lone program nearly all it declares, a full desktop less each.
// A quarter of the pool stays free for everything else: with none left the page dies. A start past that is out of memory (EAGAIN).
const RESERVE_POOL = WEBKIT ? 24 * 2 ** 30 : 0, RESERVE_SHARE = 16;
let reserved = 0;
const memMax = new WeakMap();   // memory -> its maximum in pages, where it is not the one its module declares
const reserveGone = RESERVE_POOL && typeof FinalizationRegistry === 'function' ? new FinalizationRegistry((n) => { reserved -= n; }) : null;
function reserve(o, bytes) { if (!RESERVE_POOL) return; reserved += bytes; if (reserveGone) reserveGone.register(o, bytes); if (reserved > RESERVE_POOL / 2) gcNudge(); }
function newProcMemory(lim, need) {   // need: pages it must be able to hold (a fork child: its parent's)
  if (!RESERVE_POOL) return new WebAssembly.Memory({ initial: lim.initial, maximum: lim.maximum, shared: true });
  const least = Math.max(lim.initial, need || 0);
  let max = Math.min(lim.maximum, Math.max(least + 256, Math.floor((RESERVE_POOL - reserved) / RESERVE_SHARE / PAGE)));
  if (reserved + max * PAGE > RESERVE_POOL) { gcNudge(); throw new RangeError('Out of memory'); }
  for (;;) {
    try { const m = new WebAssembly.Memory({ initial: lim.initial, maximum: max, shared: true }); memMax.set(m, max); reserve(m, max * PAGE); return m; }
    catch (e) { if (max <= least) throw e; if (poolWaits()) throw e; max = Math.max(least, max >> 1); }
  }
}
function newBulk() {
  try { const b = new SharedArrayBuffer(1 << 20, { maxByteLength: 64 << 20 }); reserve(b, 64 << 20); return b; }
  catch (_) { if (poolWaits() && OOM_RE.test(String(_))) throw _; return new SharedArrayBuffer(32 << 20); }
}
const planMeta = new WeakMap();   // WebAssembly.Module -> { sigs, names, sigv, parms, table, split } (_workerPlan)
// Yield to the event loop without the setTimeout(0) timer floor: the serve loops hit a
// waitAsync race in which the state already changed and the await must merely reschedule.
// setImmediate (node) and MessageChannel (browsers) reschedule in microseconds; a lost
// wakeup is impossible with a waiter QUEUE (a single onmessage slot loses the first
// resolver when two serve loops yield concurrently: shell + fork child).
// Zero a range of a process's memory. TypedArray.fill on shared memory runs at ~4 GB/s; wasm's
// memory.fill is a plain memset (~32 GB/s). Anonymous mmaps are zeroed here, and git maps and
// unmaps a buffer per object: a clone of a large repo zeroes 3.6 GB (4.3 s of this thread at the old
// speed), its index-pack 7-10 GB. One tiny module per memory: (import "e" "m" shared memory)
// (func f (memory.fill)).
const memZeroFns = new WeakMap();
const MEMZERO_WASM = new Uint8Array([0,0x61,0x73,0x6d,1,0,0,0, 1,7,1,0x60,3,0x7f,0x7f,0x7f,0, 2,11,1,1,0x65,1,0x6d,2,3,0,0x80,0x80,4,
  3,2,1,0, 7,5,1,1,0x66,0,0, 10,13,1,11,0,0x20,0,0x20,1,0x20,2,0xfc,0x0b,0,0x0b]);
let memZeroMod;
function memZero(memory, u8, base, len) {
  let f = memZeroFns.get(memory);
  if (f === undefined) {
    f = null;
    try { memZeroMod = memZeroMod || new WebAssembly.Module(MEMZERO_WASM); f = new WebAssembly.Instance(memZeroMod, { e: { m: memory } }).exports.f; } catch (_) {}   // not a shared wasm32 memory: plain fill
    memZeroFns.set(memory, f);
  }
  if (f) f(base, 0, len); else u8.fill(0, base, base + len);
}
const yieldNow = (typeof setImmediate === 'function') ? () => new Promise((res) => setImmediate(res))
  : (() => { const waiters = [], run = () => { const ws = waiters.splice(0); for (const r of ws) r(); };
      return () => new Promise((res) => { waiters.push(res); if (waiters.length === 1) eventTurn(run); });
    })();
const ASYNC_PAGES = 16;  // 1MB Asyncify unwind buffer, as in wali-proc-worker.js
// stdin: the page posts {t:'stdin'} chunks; a blocked read waits in sysAsync
let stdinChunks = [], stdinEOF = false, stdinWaiters = [];
let winRows = 24, winCols = 80; // terminal size (set by the page's {t:'winsize'} message)
function pushStdin(u8) { stdinChunks.push(u8); const w = stdinWaiters; stdinWaiters = []; for (const f of w) f(); }
function concatU8(arr) { let n = 0; for (const a of arr) n += a.length; const o = new Uint8Array(n); let k = 0; for (const a of arr) { o.set(a, k); k += a.length; } return o; }
function drainStdinAsync(max) { if (stdinChunks.length) { let b = concatU8(stdinChunks); const take = b.subarray(0, max); const rest = b.subarray(take.length); stdinChunks = rest.length ? [rest.slice()] : []; return take.slice(); } if (stdinEOF) return new Uint8Array(0); return null; }
let manifest = {};            // basename -> module key (url)
const pkgAdded = new Set();
const pkgAddedMsgs = new Map();   // name -> the add-pkg message, so a VM snapshot can bring the package back (vm-snapshot)   // names `apk add` registered mid-session: they outrank a busybox applet (see resolveExec)
function resolveModuleKey(p, selfKey) {
  if (p === '/proc/self/exe') return selfKey;
  const base = p.slice(p.lastIndexOf('/') + 1);
  for (const k of Object.keys(manifest)) {
    if (base === k || (k.endsWith('*') && base.startsWith(k.slice(0, -1)))) return manifest[k];
  }
  return null;
}
// ---- pseudo-terminals (module-level; master in parent, slave in child) ----
const ptys = new Map(); let nextPtyId = 0;
const ICANON = 0x2, ECHO = 0x8, ISIG = 0x1, ICRNL = 0x100, OPOST = 0x1, ONLCR = 0x4;
function defaultTermios() { const t = new Uint8Array(60); const dv = new DataView(t.buffer);
  dv.setUint32(0, ICRNL | 0x400, true); dv.setUint32(4, OPOST | ONLCR, true);
  dv.setUint32(8, 0xbf, true); dv.setUint32(12, ISIG | ICANON | ECHO | 0x10, true);
  // c_cc @17: VINTR=^C, VQUIT=^\, VERASE=DEL, VKILL=^U, VEOF=^D, VMIN=1, VSUSP=^Z
  t[17] = 3; t[18] = 28; t[19] = 127; t[20] = 21; t[21] = 4; t[23] = 1; t[27] = 26; return t; }

// ---- serial ports (desktop app only): /dev/ttyS<N> is the PC's COM<N+1>, the WSL convention ----
// The relay on the PC opens the port (desktop/wisp/udp-serial.js); the fd is a WISP stream like
// a socket, so read/write/poll/close are the socket paths. Raw only: no line discipline (echo,
// canonical lines, CR/NL mapping) is applied, whatever the termios says -- what a serial program
// (pyserial, minicom, a Modbus RTU tool) sets anyway. tcsetattr sends speed/size/parity/stop
// bits/CRTSCTS to the relay; TIOCM* sets DTR/RTS.
let serialCache = { at: 0, names: [] };
function serialPorts() {   // ['COM3', ...] that exist on the PC now (2 s cache); [] outside the desktop app
  if (Date.now() - serialCache.at < 2000) return serialCache.names;
  let names = [];
  try { const br = initWisp(); if (br.OP && br.OP.SERIALLIST) { const r = br.call(br.OP.SERIALLIST, 0, 0, 0);
    const n = r.res > 0 ? r.res : 0; names = td.decode(r.data.slice(0, n)).split('\n').map((l) => l.split('\t')[0].trim()).filter((x) => /^COM\d+$/i.test(x)); } } catch (_) {}
  serialCache = { at: Date.now(), names }; return names;
}
const serialDevOf = (p) => { if (!p.startsWith('/dev/ttyS')) return null; const m = /^\/dev\/ttyS(\d{1,3})$/.exec(p); return m ? 'COM' + (+m[1] + 1) : null; };
const serialHas = (com) => serialPorts().some((x) => x.toUpperCase() === com.toUpperCase());
// Linux CBAUD codes -> baud (B0..B38400, then the 0o10000 extended set)
const SERIAL_BAUD = [0, 50, 75, 110, 134, 150, 200, 300, 600, 1200, 1800, 2400, 4800, 9600, 19200, 38400];
const SERIAL_BAUDX = [0, 57600, 115200, 230400, 460800, 500000, 576000, 921600, 1000000, 1152000, 1500000, 2000000, 2500000, 3000000, 3500000, 4000000];
function serialTermios() {   // 9600 8N1 raw, CREAD|CLOCAL
  const t = new Uint8Array(60); const dv = new DataView(t.buffer);
  dv.setUint32(8, 0o15 | 0o60 | 0o200 | 0o4000, true); t[23] = 1; dv.setUint32(52, 9600, true); dv.setUint32(56, 9600, true); return t; }
function serialSendCfg(sock) {   // termios -> 0xF7 [baud:u32][bits][parity][stop][rtscts]
  const dv = new DataView(sock.termios.buffer), cf = dv.getUint32(8, true);
  const code = cf & 0o10017; let baud = code & 0o10000 ? SERIAL_BAUDX[code & 0o17] : SERIAL_BAUD[code];
  if ((code & 0o10017) === 0o10000) baud = dv.getUint32(56, true);   // BOTHER: c_ospeed
  const bits = [5, 6, 7, 8][(cf >> 4) & 3], parity = (cf & 0o400) ? ((cf & 0o1000) ? 1 : 2) : 0;
  const p = new Uint8Array(8); new DataView(p.buffer).setUint32(0, baud || 9600, true);
  p[4] = bits; p[5] = parity; p[6] = (cf & 0o100) ? 2 : 1; p[7] = (cf & 0o20000000000) ? 1 : 0;
  const br = initWisp(); br.call(br.OP.SERIALCFG, sock.id, 0, 0, p);
}
function newPty() { const id = nextPtyId++; ptys.set(id, { toSlave: [], toMaster: [], line: [], termios: defaultTermios(), rows: winRows, cols: winCols, pgrp: 0, slaveWaiters: [], masterWaiters: [] }); return id; }
function wakePty(list) { if (list && list.length) { const w = list.splice(0); for (const f of w) f(); } }
// The character devices open() knows, as stat says them on Linux. By every road: fstatat with
// AT_SYMLINK_NOFOLLOW (how glibc's lstat asks) said /dev/null does not exist. Each has its own
// inode: a program compares st_dev and st_ino with /dev/null's to know where its output goes.
const DEV_STAT = new Map([['null', 1, 3], ['zero', 1, 5], ['full', 1, 7], ['random', 1, 8], ['urandom', 1, 9], ['tty', 5, 0], ['stdin', 5, 0], ['stdout', 5, 0], ['stderr', 5, 0]]
  .map(([n, major, minor], i) => ['/dev/' + n, { size: 0, mode: 0o020666, uid: 0, gid: 0, dev: 6, ino: 10 + i, rdev: (major << 8) | minor }]));
function ptyStatObj(id, master) { return { size: 0, mode: 0o020620, nlink: 1, uid: 1000, gid: 5, dev: 6, ino: master ? 2 : 1000 + id, rdev: master ? ((5 << 8) | 2) : ((136 << 8) | id) }; }
const tflag = (p, off) => new DataView(p.termios.buffer).getUint32(off, true);
let termPty = null; // pty-terminal mode: the root shell runs on this pty; master <-> page
function pumpTerm(p) { // flush a terminal pty's master-side bytes to the page (screen)
  if (termPty === null || ptys.get(termPty) !== p || !p.toMaster.length) return;
  self.postMessage({ t: 'out', fd: 1, s: td.decode(Uint8Array.from(p.toMaster)) }); p.toMaster.length = 0;
}
function ptyMasterWrite(p, bytes) { const lf = tflag(p, 12), canon = lf & ICANON, echo = lf & ECHO, icrnl = tflag(p, 0) & ICRNL;
  const isig = lf & ISIG;
  for (let c of bytes) {
    if (isig && c && (c === p.termios[17] || c === p.termios[18] || c === p.termios[27])) { // VINTR (^C) / VQUIT (^\) / VSUSP (^Z)
      const sig = c === p.termios[17] ? SIG.INT : c === p.termios[18] ? SIG.QUIT : SIG.TSTP;
      p.line = [];
      if (echo) p.toMaster.push(94, 64 + (c & 31)); // echo ^C / ^\ / ^Z
      if (p.pgrp) signalPgrp(p.pgrp, sig);
      else if (p.fg) postSignal(p.fg, sig);
      continue;
    }
    if (canon) {
      if (c && c === p.termios[21]) { // VEOF (^D): flush the pending line; on an empty line, queue EOF (read returns 0)
        if (p.line.length) { for (const x of p.line) p.toSlave.push(x); p.line = []; }
        else p.slaveEof = (p.slaveEof || 0) + 1;
        wakePty(p.slaveWaiters); continue;
      }
      if (c === 0x7f || c === 0x08) { if (p.line.length) { p.line.pop(); if (echo) p.toMaster.push(8, 32, 8); } continue; }
      if (c === 0x0d && icrnl) c = 0x0a; p.line.push(c);
      // Echo is OUTPUT: it goes through OPOST/ONLCR. Pushing the raw byte sent a bare
      // LF for Enter, so the cursor dropped a row and kept its column -- every line a
      // program read in canonical mode (git's "Username for ...:" prompt) came back
      // indented by the length of the prompt.
      if (echo) { if (c === 0x0a && (tflag(p, 4) & OPOST) && (tflag(p, 4) & ONLCR)) p.toMaster.push(0x0d, 0x0a); else p.toMaster.push(c); }
      if (c === 0x0a) { for (const x of p.line) p.toSlave.push(x); p.line = []; }
    } else { p.toSlave.push(c); if (echo) p.toMaster.push(c); } }
  if (p.toSlave.length) wakePty(p.slaveWaiters); if (p.toMaster.length) wakePty(p.masterWaiters); pumpTerm(p); }
function ptySlaveWrite(p, bytes) { const of = tflag(p, 4), onlcr = (of & OPOST) && (of & ONLCR);
  for (const c of bytes) { if (onlcr && c === 0x0a) p.toMaster.push(0x0d, 0x0a); else p.toMaster.push(c); }
  if (p.toMaster.length) wakePty(p.masterWaiters); pumpTerm(p); }

// writers/readers are refcounts (bumped on fork/dup of an end, dropped on close);
// a reader on an empty pipe waits (in sysAsync) until a write wakes it or the
// last writer closes (writers==0 => EOF). readWaiters holds suspend resolvers.
function mkPipe() { return { chunks: [], writers: 1, readers: 1, readWaiters: [] }; }
// Named pipes (mkfifo / mknod S_IFIFO). The node is a VFS file with f.fnode; every open of it
// shares ONE pipe (fnode.pipe) until all its ends are closed, then the next open starts a
// fresh one (unread data is dropped, as on Linux). Linux blocks open() until the other side
// arrives; here open() returns at once and the same thing is seen at the next step instead:
// a reader WAITS (not EOF) until a writer has connected, and a writer's data is kept until a
// reader comes (no EPIPE before any reader ever opened). git's test-lib (git daemon output)
// and every shell script that mkfifo's a pipe between two jobs depend on that.
const fifoEOF = (f) => f.writers <= 0 && !(f.named && !f.hadWriter);       // read() would see end-of-file
const fifoNoReader = (f) => f.readers <= 0 && !(f.named && !f.hadReader);  // write() would see EPIPE
function fifoDrop(h) {                     // one end of h's pipe closed
  const f = h.fifo;
  if (h.end === 'w') { if (--f.writers <= 0) wakePipe(f); } else if (h.end === 'r') { if (--f.readers <= 0) wakeWriters(f); }
  // All ends closed: the next open starts afresh -- unless a writer left data no reader has
  // seen yet (on Linux that writer would still sit in open() until a reader came).
  if (f.named && f.readers <= 0 && f.writers <= 0 && f.node && f.node.pipe === f && !(f.chunks.length && !f.hadReader)) f.node.pipe = null;
}
function fifoOpen(f, acc) {                // an open() of a named pipe node: the handle's fifo/end
  const node = f.fnode;
  if (!node.pipe) { node.pipe = { chunks: [], writers: 0, readers: 0, readWaiters: [], named: true, hadWriter: false, hadReader: false, node }; }
  const pp = node.pipe;
  if (acc === 1) { pp.writers++; pp.hadWriter = true; wakePipe(pp); return { fifo: pp, end: 'w' }; }
  pp.readers++; pp.hadReader = true;
  if (acc === 2) { pp.writers++; pp.hadWriter = true; return { fifo: pp, end: 'r', alsoW: true }; }   // O_RDWR: both ends (Linux allows it on a FIFO)
  return { fifo: pp, end: 'r' };
}
function wakePipe(fifo) { if (fifo.readWaiters && fifo.readWaiters.length) { const w = fifo.readWaiters; fifo.readWaiters = []; for (const f of w) f(); } }
// A write to a pipe wakes its sleeping reader once the writer waits for something itself, or has filled what
// a Linux pipe holds (64 KB: there it would wait now): the writer keeps its CPU meanwhile, as on Linux. Woken
// at every write, the readers of `head | cat | wc` fell asleep and were woken 3,000 times for 10 MB, and each
// time cost more than its read (2026-12-30). A writer that computes on holds its reader for KPOLL_IDLE_MS at
// most (kPoll).
const kHeld = new Map();   // writer's tid -> { fifo, n: bytes since, t }
function wakePipeLater(tid, fifo, n) {
  let e = kHeld.get(tid); if (e && e.fifo !== fifo) { heldWake(tid); e = null; }
  if (!fifo.readWaiters.length) return;
  if (!e) kHeld.set(tid, e = { fifo, n: 0, t: performance.now() });
  if ((e.n += n) >= 65536) heldWake(tid);
}
function heldWake(tid) { const e = kHeld.get(tid); if (e) { kHeld.delete(tid); wakePipe(e.fifo); } }
function heldWakeAll(before) { for (const [tid, e] of kHeld) if (e.t < before) heldWake(tid); }
// ---- servers started on their first client ----
// The host registers a server per port/socket path (e.g. the X display -- 127.0.0.1:6000
// and /tmp/.X11-unix/X0 -- served by Xvfb + a window manager). A connect() that finds nobody
// listening there starts it ONCE, if its program (need) is installed, and waits until it
// listens (sysAsync 'connect'; at most AUTOSTART_MS). So `DISPLAY=:0 xeyes` just works, and
// so does opening the display pane first. The session runs in its own session id, outside
// any run: a tool deadline (killall) or a suspend (stopall) does not take it down; it ends
// when the kernel does. If it dies, the next client starts it again (not within 5 s of the
// last start: a server that cannot come up is not restarted in a loop).
const autostarts = [];
const daemonSids = new Set();
const AUTOSTART_MS = 30000;
let autostartNextPid = 1 << 21;            // own pid range: a run resets nextPid, the session outlives runs
const isDaemon = (P) => !!(P.daemon || daemonSids.has(P.sid));
// Entry fields: ports, paths, argv, env as before; need = a program that must be installed
// (a manifest name, `apk add`ed lazily or not, or a file on /bin, /usr/bin, /usr/local/bin);
// wait = ms a client waits for it to listen (default AUTOSTART_MS).
// argv is exec'd the way execve would (PATH, the manifest, "#!" scripts): argv[0] may be a
// package program (`rclone`), not only a busybox applet. It used to be started straight on
// busybox, so ['rclone', 'rcd', ...] died at once with "rclone: applet not found" and only
// `sh -c 'exec rclone ...'` worked.
function autostartSet(list) {
  for (const e of Array.isArray(list) ? list : []) {
    if (!e || !Array.isArray(e.argv) || !e.argv.length) continue;
    const ports = (e.ports || []).map((x) => x | 0), paths = (e.paths || []).map(String);
    const old = autostarts.find((A) => A.ports.some((p) => ports.includes(p)) || A.paths.some((p) => paths.includes(p)));
    const A = old || {};
    Object.assign(A, { ports, paths, need: e.need || '', argv: e.argv.map(String), env: e.env || {}, wait: e.wait > 0 ? +e.wait : AUTOSTART_MS });
    if (old) { A.at = 0; A.fails = 0; }   // a changed entry may start again at once
    if (!old) autostarts.push(A);
  }
}
const autostartFor = (port, path) => autostarts.find((A) => port != null ? A.ports.includes(port) : A.paths.includes(path));
// Installed = in the manifest (that includes `apk add`'s lazy "fetched on first run" entries),
// or a real file (not the 16-byte '#!wali-manifest' PATH stub of a program the manifest lost).
function pkgPresent(name) {
  if (!name) return true;
  if (manifest[name]) return true;
  for (const d of ['/usr/local/bin/', '/usr/bin/', '/bin/']) { const f = files.get(d + name); if (f && f.sym === undefined && f.size > 16) return true; }
  return false;
}
const autostartReady = (A) => !!A && !!rootProc && pkgPresent(A.need);
// The program autostart runs: a busybox applet directly, anything else through `sh -c 'exec "$@"'`
// so execve's own resolution picks it (a package's wasm, a script, a file on PATH).
function autostartArgv(A) {
  const a0 = A.argv[0];
  if (!a0.includes('/') && manifest[a0] && manifest[a0] === manifest['busybox'] && !pkgAdded.has(a0)) return A.argv;
  return ['sh', '-c', 'exec "$@"', 'sh', ...A.argv];
}
// true = its server is (now) starting: the caller should wait and try again
function autostartKick(A) {
  if (!A || !autostartReady(A)) return false;
  const now = Date.now();
  if (A.pid && procs.has(A.pid)) return now < A.until;          // started, not listening yet
  // It just died: not in a loop. The pause grows with each failure in a row (5 s .. 60 s).
  if (A.at && now - A.at < Math.min(60000, 5000 * (1 << Math.min(4, Math.max(0, (A.fails || 1) - 1))))) return false;
  const env = (rootProc.env || []).filter((kv) => !Object.prototype.hasOwnProperty.call(A.env, kv.slice(0, kv.indexOf('='))))
    .concat(Object.entries(A.env).map(([k, v]) => k + '=' + v));
  const P = new Process(manifest['busybox'] || rootProc.modKey, autostartArgv(A), env, new Map([[0, { devnull: true }], [1, { devnull: true }], [2, { devnull: true }]]), '/');
  procs.delete(P.pid); P.pid = autostartNextPid++; P.pgid = P.sid = P.pid; P.ppid = 0; procs.set(P.pid, P);
  P.daemon = true; daemonSids.add(P.pid);
  A.pid = P.pid; A.at = now; A.until = now + (A.wait || AUTOSTART_MS); A.starts = (A.starts || 0) + 1;
  const done = (code) => {
    daemonSids.delete(P.pid);
    A.lastExit = { code: typeof code === 'number' ? code : -1, at: Date.now(), ms: Date.now() - now };
    A.fails = Date.now() - now > 60000 ? 0 : (A.fails || 0) + 1;   // a long life resets the back-off
    try { self.postMessage({ t: 'autostart-exit', ports: A.ports, paths: A.paths, argv: A.argv, code: A.lastExit.code, ms: A.lastExit.ms }); } catch (_) {}
  };
  P.run().then(done, () => done(-1));
  return true;
}
// Why a client of A's port was refused (for the host's 'refused' message).
function autostartWhy(A) {
  if (!A) return '';
  if (!rootProc) return ' (its server autostarts after the kernel\'s first run)';
  if (!pkgPresent(A.need)) return ' (its server needs ' + A.need + ', which is not installed: apk add it)';
  if (A.lastExit) return ' (its server `' + A.argv.join(' ').slice(0, 80) + '` exited with code ' + A.lastExit.code + ' after ' + A.lastExit.ms + ' ms; it is not restarted for a few seconds)';
  return '';
}
// The host end of a loopback connection (see 'tcp-open' in onmessage). up = page -> guest
// server, down = guest server -> page; the guest side is exactly what accept() hands out.
// The host end of the zero-copy display: the page asks for the framebuffer region Xvfb
// mmap'ed from its -fbdir file (the mmap case registers it). Retries for a while: Xvfb
// mmaps when the session starts, and the panel may ask before that. The reply carries the
// process's SharedArrayBuffer itself -- the page reads live pixels out of it, no copies.
function hostFbufOpen(mp, t0) {
  if (!mp) return;
  for (const [path, e] of fbMaps) {
    if (!procs.get(e.pid)) { fbMaps.delete(path); continue; }   // the X server is gone
    try { mp.postMessage({ t: 'fbuf', path, buf: e.sab, base: e.base, len: e.len }); } catch (_) {}
    return;
  }
  if (!t0) { t0 = Date.now(); try { mp.postMessage({ t: 'starting' }); } catch (_) {} }
  if (Date.now() - t0 < 8000) setTimeout(() => hostFbufOpen(mp, t0), 250);
  else { try { mp.postMessage({ t: 'fbuf', ok: false, why: 'no Xvfb -fbdir framebuffer mmap seen' }); } catch (_) {} }
}
function hostTcpOpen(mp, dport, t0) {
  if (!mp) return;
  const L = localListeners.get(dport) || localListeners6.get(dport);
  if (!L && autostartKick(autostartFor(dport))) {   // e.g. the display pane opened before any X client ran
    if (!t0) { try { mp.postMessage({ t: 'starting', dport }); } catch (_) {} }
    setTimeout(() => hostTcpOpen(mp, dport, t0 || Date.now()), 100);
    return; }
  if (!L) {
    try { mp.postMessage({ t: 'refused', why: 'nothing is listening on 127.0.0.1:' + dport + autostartWhy(autostartFor(dport)) }); mp.close(); } catch (_) {}
    try { self.postMessage({ t: 'tcp-closed', dport }); } catch (_) {}   // the host counts opens and closes
    return; }
  const up = mkPipe(), down = mkPipe();
  L.backlog.push({ srv: { rd: up, wr: down } });
  let closed = false;
  const end = (tell) => {
    if (closed) return; closed = true;
    if (--up.writers <= 0) wakePipe(up);   // the server reads EOF
    down.readers--;                        // its next write gets EPIPE
    if (tell) { try { mp.postMessage({ t: 'eof' }); } catch (_) {} }
    try { mp.close(); } catch (_) {}
    try { self.postMessage({ t: 'tcp-closed', dport }); } catch (_) {}
  };
  const drain = () => {
    if (closed) return;
    if (down.chunks.length) { const b = pipeRead(down, Infinity); try { mp.postMessage({ t: 'data', b: b.buffer }, [b.buffer]); } catch (_) { end(false); return; } }
    if (down.writers <= 0) { end(true); return; }   // the server closed its end
    down.readWaiters.push(drain);
  };
  mp.onmessage = (ev) => {
    const d = ev.data; if (!d || closed) return;
    if (d.t === 'data' && d.b) { if (up.readers <= 0) { end(true); return; } up.chunks.push(new Uint8Array(d.b)); wakePipe(up); }
    else if (d.t === 'close') end(false);
  };
  try { mp.postMessage({ t: 'open', dport }); } catch (_) {}
  drain();
}
// Free every loopback listener (localListeners) that no live process holds a socket of any
// more. close() freed the port only for an UNSHARED fd, and a process killed or exiting with
// its listener open never freed it: git daemon (its socket shared with each forked child)
// was stopped and could not listen again -- "Address in use" (git's t5570 restarts it).
// Deferred a turn, so the exiting process has left `procs` by then.
let listenerSweepQueued = false;
function listenerSweepSoon() {
  if (listenerSweepQueued || (!localListeners.size && !localListeners6.size && !unixListeners.size)) return;
  listenerSweepQueued = true;
  setTimeout(() => {
    listenerSweepQueued = false;
    const held = new Set();
    for (const P of procs.values()) {
      if (P._dead !== undefined) continue;
      try { for (const h of P.fds.values()) if (h && h.sock && h.sock.local) held.add(h.sock.local); } catch (_) {}
    }
    for (const LM of [localListeners, localListeners6]) for (const [port, L] of [...LM]) if (!held.has(L)) LM.delete(port);
    for (const [path, L] of [...unixListeners]) if (!held.has(L)) unixListeners.delete(path);
  }, 0);
}
function releaseFds(fdMap) { const inoSeen = new Set(); for (const h of fdMap.values()) {
  if (h && h.sock && h.sock.listener) listenerSweepSoon();
  if (h && h.fifo) { fifoDrop(h); if (h.alsoW) fifoDrop({ fifo: h.fifo, end: 'w' }); }
  else if (h && h.spair) { if (--h.spair.wr.writers <= 0) wakePipe(h.spair.wr); h.spair.rd.readers--; }
  else if (h && h.file && h.file.brId) opfsMaybeRelease(h.file);
  else if (h && (h.fusedev || h.fuse)) fuseFdDrop(h);
  else if (h && h.ino) inoCloseFd(h);
  if (h && h.file && h.path && inoLive && !inoSeen.has(h.off || h)) { inoSeen.add(h.off || h); inoEmit(h.path, h.acc ? IN.CLOSE_WRITE : IN.CLOSE_NOWRITE); } } }   // a process that exits with files open
function wakeWaiters(S) { if (S.waitWaiters.length) { const w = S.waitWaiters; S.waitWaiters = []; for (const f of w) f(); } }
// execve: drop close-on-exec fds from the image's table (POSIX). Pipe ends must
// release their refcount or the reader never sees EOF (writers stays high).
function execDropCloexec(fdMap) {
  for (const [fd, h] of [...fdMap]) if (h && h.cloexec) {
    if (h.sock && h.sock.listener) listenerSweepSoon();
    if (h.fifo) { fifoDrop(h); if (h.alsoW) fifoDrop({ fifo: h.fifo, end: 'w' }); }
    else if (h.spair) { if (--h.spair.wr.writers <= 0) wakePipe(h.spair.wr); h.spair.rd.readers--; }
    else if (h.fusedev || h.fuse) fuseFdDrop(h);
    else if (h.ino) inoCloseFd(h);
    fdMap.delete(fd);
  }
  return fdMap;
}

// ---- signals (mirror of the node host): per-process handlers/mask/pending;
// delivery at syscall boundaries; handlers invoked via the exported function
// table (--export-table --table-base=16), else default action. ----
const SIG = { HUP:1, INT:2, QUIT:3, ILL:4, ABRT:6, KILL:9, USR1:10, SEGV:11, USR2:12, PIPE:13, ALRM:14, TERM:15, CHLD:17, CONT:18, STOP:19, TSTP:20, TTIN:21, TTOU:22, URG:23, WINCH:28 };
const SIG_DFL_IGNORE = new Set([SIG.CHLD, SIG.CONT, SIG.URG, SIG.WINCH]);
// SIGNAL DISPOSITION SENTINELS. In THIS ABI a handler is a FUNCTION-TABLE INDEX, so the
// only non-handler values are SIG_DFL (0) and SIG_IGN (-2, i.e. 0xFFFFFFFE unsigned).
// Measured in-guest: a real handler printed as pointer 1, SIG_IGN as 4294967294, SIG_DFL 0.
//
// The old code also treated ptr === 1 as SIG_IGN, "classic ABI". That is WRONG here: index
// 1 is the FIRST function in the table, which is exactly where a small program's handler
// lands -- so its signals were silently dropped. It cost nothing visible in the shell
// (busybox's handlers sit at high indices) and everything in configure, whose test
// programs are one function long: OpenSSH's `SA_RESTARTed signals interrupt select()`
// check parks in select(NULL) waiting for an alarm that the kernel discarded, so every
// OpenSSH build hung there forever rather than being slow.
const isSigIgn = (ptr) => ptr === -2 || ptr === 0xFFFFFFFE;
const isSigHandler = (ptr) => !!ptr && !isSigIgn(ptr);          // 0 = SIG_DFL
const SIG_STOPPERS = new Set([SIG.STOP, SIG.TSTP, SIG.TTIN, SIG.TTOU]);
// SysV shared memory: host-side buffers, snapshot in/out at attach/detach (see node host)
const shmSegs = new Map(), shmById = new Map(); let nextShmId = 1;
// MAP_SHARED file mmaps (Xvfb's -fbdir framebuffer): path -> { pid, sab, base, len }. The process
// keeps drawing into that region of its own memory; 'fbuf-open' hands the page the same SharedArrayBuffer, so it reads live pixels with no copies.
const fbMaps = new Map();
const procs = new Map();             // live pid -> Process (kill routing)
// ZOMBIES: an exited child its parent has not wait()ed for yet. Linux keeps such a pid
// (in its process group) until it is reaped; here the Process left procs the moment it
// exited, so getpgid(pid), kill(pid, 0) and kill(-pgid, ...) on a finished-but-unreaped
// child said ESRCH -- os.getpgid() after a quick posix_spawn raised ProcessLookupError.
// pid -> { ppid, pgid }; cleared by wait4 and, like init reaping orphans, when the parent
// itself exits. A parent ignoring SIGCHLD gets none (Linux auto-reaps those).
const zombies = new Map();
// ---- capabilities (capabilities(7)) ----
// { e, p, i, b }: the effective, permitted, inheritable and bounding sets, as BigInt masks. They
// follow the uids (a process with uid 0 has them all, one without has none), so cred.cap is only
// there once capset or PR_CAPBSET_DROP changed something. The permission checks of this kernel
// still go by euid === 0: a root process that gives a capability up reads that back, but is not
// refused anything yet.
const CAP_LAST = 40, CAP_FULL = (1n << 41n) - 1n, CAP_SETPCAP = 8n;   // CAP_CHECKPOINT_RESTORE is the last one of Linux 6.1
function capsOf(c) {
  if (c.cap) return c.cap;
  return { e: c.euid === 0 ? CAP_FULL : 0n, p: (c.uid === 0 || c.euid === 0 || c.suid === 0) ? CAP_FULL : 0n, i: 0n, b: CAP_FULL };
}
// After a set*uid call (cap_emulate_setxuid): no uid is 0 any more -> all gone; euid left 0 ->
// none in effect; euid came back to 0 -> the permitted ones in effect.
function capSetuid(c, old) {
  if (!c.cap) return;
  const root = (x) => x.uid === 0 || x.euid === 0 || x.suid === 0, k = { ...c.cap };
  if (root(old) && !root(c)) k.e = k.p = 0n;
  if (old.euid === 0 && c.euid !== 0) k.e = 0n;
  if (old.euid !== 0 && c.euid === 0) k.e = k.p;
  c.cap = k;
}
// The credentials after execve: root gets everything in its bounding set again, others nothing.
function credExec(c) {
  if (!c.cap) return { ...c };
  const { i, b } = c.cap, p = (c.uid === 0 || c.euid === 0) ? (i | b) : 0n;
  return { ...c, cap: { e: c.euid === 0 ? p : 0n, p, i, b } };
}
const capPtrBad = (S, p, n) => { S.refresh(); return !(p > 0) || p + n > S.u8.length; };
// ---- /proc ------------------------------------------------------------------------
// A read-only view of THIS kernel's process table, generated at open/stat time; nothing
// is stored in the VFS. There was no /proc at all, so busybox ps/pgrep/pkill/top had
// nothing to read and printed empty tables. What it holds, per process: stat, status,
// cmdline, comm, environ, statm, cwd/exe links and fd/; plus the global uptime, loadavg,
// meminfo (the same numbers sysinfo reports), cpuinfo, stat, version, mounts.
// task/<tid>/ has the same files for each thread. CPU times are the ones getrusage reports.
// /sys is generated the same way, and holds only the CPUs (/sys/devices/system/cpu).
// Honest gaps: the browser does not say which core ran what, so /proc/stat gives every CPU an
// equal share; zombies are not listed; the load average is 0.
const KSTART = Date.now();                    // kernel boot (uptime, process start times)
const isProcPath = (p) => p === '/proc' || p === '/sys' || p.startsWith('/proc/') || p.startsWith('/sys/');
const PROC_PID_FILES = ['cmdline', 'comm', 'environ', 'mountinfo', 'mounts', 'stat', 'statm', 'status'];
// Stack-first layout (wasm-ld --stack-first, busybox's): the C stack is [0, initial
// __stack_pointer) and grows down, the data starts above it. Memory below a process's stack
// pointer is then dead stack -- nothing reads it before writing it -- so a fork does not copy
// it and a reset does not clear it (a real fork copies the parent's dead stack garbage too).
// Only when the layout is proven: the initial stack pointer is exported and lies at or below
// the pristine image's first non-zero page. Otherwise lo = 0: the full path.
// The pristine image of a program whose stack comes first (8 MB of zeros, then its data): only the
// pages from the stack top up are read and kept. Reading the whole memory brought all of it into
// RAM twice: once in the process (a read of a never-used page makes it real) and once in the copy.
// The copy lives in reserved pages (a growable buffer) so its never-written pages cost no RAM either. Not in a wasm memory:
// a tab has room for about 60 of those on a phone, and one per program and chat used up half of them (2027-01-01).
// A program whose data comes first (python, git: thread builds, data placed by the start function)
// got a dense copy: 10 MB each, all of it in RAM, for 0.7-3.5 MB of data. Now the same page-wise
// copy from address 0: only pages that hold something are kept (2026-12-12).
function takePristine(modKey, buf, g) {
  const src = new Uint8Array(buf), len = src.length;
  const sp = g && typeof g.__stack_pointer === 'number' ? g.__stack_pointer : -1;
  const top = sp > 0 ? sp : modStackTop.get(modKey) || -1;   // (reading a never-used page makes it real: 8 MB of RAM for each such program)
  let lo = top > 0 ? Math.floor(top / PAGE) * PAGE : -1;
  const s32 = new Int32Array(buf, 0, len >>> 2), W = PAGE >>> 2;
  const nz = (a) => { const e = Math.min((a >>> 2) + W, s32.length); for (let i = a >>> 2; i < e; i++) if (s32[i]) return true; return false; };
  let stackFirst = lo >= 32 * PAGE && lo < len;
  if (stackFirst) for (let a = 0; a < 4 * PAGE; a += PAGE) if (nz(a)) { stackFirst = false; break; }
  if (stackFirst) for (let a = lo - 16 * PAGE; a < lo; a += PAGE) if (nz(a)) { stackFirst = false; break; }
  if (!stackFirst) lo = 0;
  let snap;
  // shared, so a pooled worker can reset its own memory from it (preReincarnate: restore)
  try { snap = new Uint8Array(new SharedArrayBuffer(len, { maxByteLength: len }), 0, len); }
  catch (_) { try { snap = new Uint8Array(new WebAssembly.Memory({ initial: Math.ceil(len / PAGE) }).buffer, 0, len); } catch (_) { return src.slice(); } }
  const runs = []; let hw = 0;
  for (let a = lo; a < len; a += PAGE) { if (!nz(a)) continue; const e = Math.min(a + PAGE, len); snap.set(src.subarray(a, e), a); hw = e;
    if (runs.length && runs[runs.length - 1][1] === a) runs[runs.length - 1][1] = e; else runs.push([a, e]); }
  if (runs.length) modLayout.set(modKey, { spTop: stackFirst && sp > 0 ? sp : -1, snapRuns: runs, snapHW: hw });
  return snap;
}
const modLayout = new Map();   // modKey -> { spTop, snapRuns: [[from, to)...], snapHW } | null
function layoutOf(modKey) {
  if (modLayout.has(modKey)) return modLayout.get(modKey);
  const snap = pristineSnap.get(modKey), g = pristineGlobals.get(modKey);
  if (!snap || !g) return null;                       // not known yet: ask again next time
  let info = null;
  try {
    const s32 = new Int32Array(snap.buffer, snap.byteOffset, snap.length >>> 2), W = PAGE >>> 2;
    const runs = []; let first = -1, hw = 0;
    for (let a = 0; a < snap.length; a += PAGE) {
      let nz = false; const e = Math.min((a >>> 2) + W, s32.length);
      for (let i = a >>> 2; i < e; i++) if (s32[i]) { nz = true; break; }
      if (!nz) continue;
      if (first < 0) first = a;
      hw = Math.min(a + PAGE, snap.length);
      if (runs.length && runs[runs.length - 1][1] === a) runs[runs.length - 1][1] = hw; else runs.push([a, hw]);
    }
    const spTop = typeof g.__stack_pointer === 'number' ? g.__stack_pointer : -1;
    info = { spTop: (spTop > 0 && first >= 0 && spTop <= first) ? spTop : -1, snapRuns: runs, snapHW: hw };
  } catch (_) { info = null; }
  modLayout.set(modKey, info);
  return info;
}
// Hygiene for that skip: a recycled worker's memory below the initial stack pointer still holds its
// previous process's stack; the worker zeroes it when reused (clearBelow in wali-proc-worker.js), so a
// new process never sees another one's data (a fresh Linux process sees zeros).
const deadBelow = (modKey, sp) => {
  const L = layoutOf(modKey);
  if (!L || L.spTop < 0 || !(sp > 0) || sp > L.spTop) return 0;
  return Math.floor(sp / PAGE) * PAGE;
};
// A reincarnated worker's reset to the pristine image, page-sparse: copy the image's
// non-zero runs, clear the pages the previous life left non-zero elsewhere; below the
// initial stack pointer (stack-first) nothing, as at a fresh start that stack is dead too.
function restorePages(u8, snap, L, memory) {
  const lo = L.spTop > 0 ? Math.floor(L.spTop / PAGE) * PAGE : 0;
  const d32 = new Int32Array(u8.buffer, u8.byteOffset, u8.length >>> 2), W = PAGE >>> 2;
  const fc = memory && (u8.length & (PAGE - 1)) === 0 ? fcpFor(memory, memory) : null;   // SIMD page test (fcp.wat nz)
  const pageNZ = fc ? (w0) => fc.nz(w0 << 2) !== 0 : (w0) => { const e = Math.min(w0 + W, d32.length);
    let i = w0; for (const e8 = e - 7; i < e8; i += 8) if (d32[i] | d32[i + 1] | d32[i + 2] | d32[i + 3] | d32[i + 4] | d32[i + 5] | d32[i + 6] | d32[i + 7]) return true;
    for (; i < e; i++) if (d32[i]) return true; return false; };
  let dhw = u8.length;
  for (let a = Math.floor((u8.length - 1) / PAGE) * PAGE; a >= lo; a -= PAGE) { if (pageNZ(a >>> 2)) break; dhw = a; }
  let r = 0; const runs = L.snapRuns;
  for (let a = lo; a < Math.max(dhw, L.snapHW); a += PAGE) {
    while (r < runs.length && runs[r][1] <= a) r++;
    if (r < runs.length && runs[r][0] <= a) continue;            // inside an image run: copied below
    if (a < dhw && pageNZ(a >>> 2)) u8.fill(0, a, Math.min(a + PAGE, u8.length));
  }
  for (const [x, y] of runs) if (y > lo) { const f = Math.max(x, lo); u8.set(snap.subarray(f, y), f); }
}

// Fork's memory copy, page-sparse. A busybox shell's memory is mostly zero: the reserved stack
// area below its data (~8 MB, only its top used), the data, then a heap chunk that can sit
// several MB higher. Copying [0, high-water) moved 10-35 MB per fork to carry ~0.6 MB of
// state (2026-12-03, OPFS rig: 70-83% of a spawn loop's time). Now: copy the source pages
// that hold anything, and clear the destination pages that still hold something (a
// reincarnated worker's previous life) where the source is zero. Same result as
// fill(0) + set(src[0..hw)), byte for byte.
// The same copy in wasm (kernel/wasm/fcp.wat): SIMD scans + memory.copy between the two
// memories, ~3x the JS loop (2026-12-14). One instance per (child memory, parent memory) pair.
const FCP_WASM = 'AGFzbQEAAAABCgJgAX8Bf2AAAX8CFQIBbQFkAgMBgIAEAW0BcwIDAYCABAMIBwAAAAEBAQAHEgMCbnoAAgJodwAEBGNvcHkABgq0AwdLAQJ/IAAhASAAQYCABGohAgNAIAH9AAQAIAH9AAQQ/VAgAf0ABCAgAf0ABDD9UP1Q/VMEQEEBDwsgAUHAAGohASABIAJJDQALQQALTwECfyAAIQEgAEGAgARqIQIDQCAB/QBEAQAgAf0ARAEQ/VAgAf0ARAEgIAH9AEQBMP1Q/VD9UwRAQQEPCyABQcAAaiEBIAEgAkkNAAtBAAsGACAAEAALMgEBfz8BQRB0IQACQANAIABFDQEgAEGAgARrEAEEQAwCCyAAQYCABGshAAwACwALIAALBAAQAwsyAQF/PwBBEHQhAAJAA0AgAEUNASAAQYCABGsQAARADAILIABBgIAEayEADAALAAsgAAujAQEFfxADIQEQBSECIAEgAiABIAJLGyEDQX8hBSAAIQQCQANAIAQgA08NAQJAIAQgAUkEQCAEEAEEQCAFQQBIBEAgBCEFCwwCCwsgBUEATgRAIAUgBSAEIAVr/AoAAUF/IQULIAQgAkkEQCAEEAAEQCAEQQBBgIAE/AsACwsLIARBgIAEaiEEDAALAAsgBUEATgRAIAUgBSABIAVr/AoAAQsgAQs=';
let fcpMod; const fcpInst = new WeakMap();
function fcpFor(dstMem, srcMem) {
  if (fcpMod === undefined) { try { fcpMod = new WebAssembly.Module(Uint8Array.from(atob(FCP_WASM), (c) => c.charCodeAt(0))); } catch (_) { fcpMod = null; } }
  if (!fcpMod || !dstMem || !srcMem || !(dstMem.buffer instanceof SharedArrayBuffer) || !(srcMem.buffer instanceof SharedArrayBuffer)) return null;
  let m = fcpInst.get(dstMem); if (!m) { m = new WeakMap(); fcpInst.set(dstMem, m); }
  let x = m.get(srcMem);
  if (x === undefined) { try { x = new WebAssembly.Instance(fcpMod, { m: { d: dstMem, s: srcMem } }).exports; } catch (_) { x = null; } m.set(srcMem, x); }
  return x;
}
function forkCopyPages(dst8, src8, hw, lo = 0, wipe = [], dfc = null, sfc = null, was = dst8.length) {   // wipe: [from, to) that the child must read as zeros
  wipe = [...wipe].sort((x, y) => x[0] - y[0]);
  const s32 = new Int32Array(src8.buffer, src8.byteOffset, src8.length >>> 2);
  const d32 = new Int32Array(dst8.buffer, dst8.byteOffset, dst8.length >>> 2);
  const W = PAGE >>> 2;
  // 8 words per step, OR-accumulated: 1.7x the plain loop's speed on all-zero pages (node 24).
  const pageNZ = (a32, w0) => { const fc = a32 === d32 ? dfc : sfc; if (fc) return fc.nz(w0 << 2) !== 0;
    const e = Math.min(w0 + W, a32.length);
    let i = w0; for (const e8 = e - 7; i < e8; i += 8) if (a32[i] | a32[i + 1] | a32[i + 2] | a32[i + 3] | a32[i + 4] | a32[i + 5] | a32[i + 6] | a32[i + 7]) return true;
    for (; i < e; i++) if (a32[i]) return true; return false; };
  let dhw = was;                         // the destination's own high-water (top-down, cheap)
  for (let a = Math.floor((was - 1) / PAGE) * PAGE; a >= 0; a -= PAGE) { if (pageNZ(d32, a >>> 2)) break; dhw = a; }
  const end = Math.max(hw, dhw);
  let run = -1, w = 0;
  for (let a = lo; a < end; a += PAGE) {
    while (w < wipe.length && wipe[w][1] < a + PAGE) w++;
    if (a < hw && !(w < wipe.length && wipe[w][0] <= a) && pageNZ(s32, a >>> 2)) { if (run < 0) run = a; continue; }
    if (run >= 0) { dst8.set(src8.subarray(run, a), run); run = -1; }
    if (a < dhw && pageNZ(d32, a >>> 2)) dst8.fill(0, a, Math.min(a + PAGE, dst8.length));
  }
  if (run >= 0) dst8.set(src8.subarray(run, hw), run);
  for (const [x, y] of wipe) if (x % PAGE || y % PAGE) dst8.fill(0, x, y);
}
const PROC_FILES = ['walios-disk', 'walios-mem', 'cpuinfo', 'loadavg', 'meminfo', 'mounts', 'stat', 'uptime', 'version'];
const procComm = (P) => P.comm || String((P.argv && P.argv[0]) || '?').split('/').pop().slice(0, 15);   // comm: prctl(PR_SET_NAME)
// The CPU count: the machine's cores, as Linux reports them. Every process and thread is its
// own worker, so they do run in parallel; nproc, os.cpu_count(), /proc/cpuinfo and
// sched_getaffinity all say this, and git, make -j$(nproc), xz -T0 size their threads from it.
// It was 1, which kept git's index-pack on one thread. Too many jobs for the memory is the
// runtime OOM handling's business, as on Linux -- not a smaller CPU count.
const PROC_CPUS = Math.max(1, Math.min(1024, (self.navigator && navigator.hardwareConcurrency) | 0 || 1));
const procUid = (P) => (P.cred && P.cred.euid) || 0;
function procFdTarget(h) {
  return h.pty !== undefined ? (h.master ? '/dev/ptmx' : '/dev/pts/' + h.pty) : h.path ? h.path : h.std !== undefined ? '/dev/tty'
       : (h.fifo || h.spair) ? 'pipe:[' + inoOf(h.fifo || h.spair) + ']' : h.sock ? 'socket:[' + inoOf(h.sock) + ']' : '/dev/null';
}
function procMemBytes(P) { try { return P.memory ? P.memory.buffer.byteLength : 0; } catch (_) { return 0; } }
const procTids = (P) => [P.pid, ...(P._threads || []).map((w) => w._tid)];
function procText(S, P, name, tid = 0) {   // tid: the thread's own file (task/<tid>/), else the process's
  const pid = tid || P.pid, mem = procMemBytes(P), ticks = (ms) => Math.max(0, Math.round((ms - KSTART) / 10));   // HZ = 100
  let busy = P === S; if (!busy) for (const r of cpuLive) if (r.P === P && (!tid || r.tid === tid) && r.f64[KCPU_SINCE] > 0) busy = true;
  const state = busy ? 'R' : 'S', nthr = procTids(P).length, thr = tid && (P._threads || []).find((w) => w._tid === tid), comm = (thr && thr._comm) || procComm(P), uid = procUid(P), gid = (P.cred && P.cred.egid) || 0;
  switch (name) {
    case 'stat': { const c = tid ? taskCpu(P, tid) : procCpu(P), hz = (ms) => Math.floor(ms / 10);
      return `${pid} (${comm}) ${state} ${P.ppid || 0} ${P.pgid || P.pid} ${P.sid || P.pid} 0 -1 4194560 0 0 0 0 ${hz(c.u)} ${hz(c.s)} 0 0 20 0 ${nthr} 0 ${ticks(P.startMs || KSTART)} ${mem} ${Math.ceil(mem / 4096)} 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n`; }
    case 'statm': { const pg = Math.ceil(mem / 4096); return `${pg} ${pg} 0 0 0 ${pg} 0\n`; }
    case 'status': return `Name:\t${comm}\nUmask:\t${('000' + (P.umask ?? 0o22).toString(8)).slice(-4)}\nState:\t${state === 'R' ? 'R (running)' : 'S (sleeping)'}\n`
      + `Tgid:\t${P.pid}\nPid:\t${pid}\nPPid:\t${P.ppid || 0}\nTracerPid:\t0\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\nGid:\t${gid}\t${gid}\t${gid}\t${gid}\n`
      + `FDSize:\t${Math.max(64, P.nextFd || 0)}\nVmSize:\t${mem >> 10} kB\nVmRSS:\t${mem >> 10} kB\nThreads:\t${nthr}\n`
      + (() => { const c = capsOf(P.cred), x = (m) => m.toString(16).padStart(16, '0'); return `CapInh:\t${x(c.i)}\nCapPrm:\t${x(c.p)}\nCapEff:\t${x(c.e)}\nCapBnd:\t${x(c.b)}\nCapAmb:\t${x(0n)}\n`; })();
    case 'cmdline': return (P.argv || []).map((a) => a + '\0').join('');
    case 'comm': return comm + '\n';
    case 'environ': return (P.env || []).map((e) => e + '\0').join('');
    case 'mounts': return mountsText();
    case 'mountinfo': return mountinfoText();
  }
  return '';
}
function procGlobalText(name) { if (name === 'walios-disk') return dskStatText() + poolStatText(); if (name === 'walios-mem') return memStatText();
  const up = (Date.now() - KSTART) / 1000, n = procs.size, cpus = PROC_CPUS;
  switch (name) {
    case 'uptime': return `${up.toFixed(2)} ${(up * cpus).toFixed(2)}\n`;
    case 'loadavg': return `0.00 0.00 0.00 1/${n} ${nextPid - 1}\n`;
    case 'meminfo': return 'MemTotal:        4194304 kB\nMemFree:         2097152 kB\nMemAvailable:    2097152 kB\nBuffers:               0 kB\nCached:                0 kB\nSwapTotal:             0 kB\nSwapFree:              0 kB\n';
    case 'cpuinfo': return Array.from({ length: cpus }, (_, i) => `processor\t: ${i}\nmodel name\t: WebAssembly (walios)\ncpu MHz\t\t: 0.000\nbogomips\t: 0.00\n\n`).join('');
    case 'stat': { const c = machineCpu(), t = (ms, k) => Math.floor(ms / 10 / k), line = (k) => `${t(c.u, k)} 0 ${t(c.s, k)} ${t(c.idle, k)} 0 0 0 0 0 0\n`;
      return `cpu  ${line(1)}${Array.from({ length: cpus }, (_, i) => `cpu${i} ${line(cpus)}`).join('')}intr 0\nctxt 0\nbtime ${Math.floor(KSTART / 1000)}\nprocesses ${nextPid - 100}\nprocs_running ${Math.max(1, c.run)}\nprocs_blocked 0\n`; }
    case 'version': return 'Linux version 6.1.0-wali (walios) #1 WALI-browser\n';
    case 'mounts': return mountsText();
  }
  return '';
}
// Resolve a /proc path for process S. Returns null (no such entry) or one of
//   { kind: 'dir', path, names: Map(name -> 'dir'|'file'|'link'), uid }
//   { kind: 'file', path, text, uid }   { kind: 'link', path, target }
//   { kind: 'redirect', path }          -- leaves /proc (cwd/... or a followed link): resolve normally
const SYS_CPU = { online: 1, possible: 1, present: 1 };   // each "0-<last>"
function sysNode(p, segs) {
  const dir = (names) => ({ kind: 'dir', path: '/' + segs.join('/'), names: new Map(names), uid: 0 });
  const up = ['sys', 'devices', 'system', 'cpu'], n = segs.length;
  if (!segs.slice(0, 4).every((x, i) => x === up[i])) return null;
  if (n < 4) return dir([[up[n], 'dir']]);
  if (n === 4) return dir([...Array.from({ length: PROC_CPUS }, (_, i) => ['cpu' + i, 'dir']), ...Object.keys(SYS_CPU).map((f) => [f, 'file'])]);
  const m = /^cpu(0|[1-9]\d*)$/.exec(segs[4]);
  if (m) return n === 5 && +m[1] < PROC_CPUS ? dir([]) : null;
  return n === 5 && Object.hasOwn(SYS_CPU, segs[4]) ? { kind: 'file', path: p, text: PROC_CPUS > 1 ? `0-${PROC_CPUS - 1}\n` : '0\n', uid: 0 } : null;
}
function procNode(S, p, follow = true) {
  const segs = p.split('/').filter(Boolean);
  if (segs[0] === 'sys') return sysNode(p, segs);
  if (segs[0] !== 'proc') return null;
  if (segs[1] === 'self' || segs[1] === 'thread-self') {
    const target = '/proc/' + S.pid;
    if (segs.length === 2 && !follow) return { kind: 'link', path: p, target: String(S.pid) };
    return procNode(S, target + (segs.length > 2 ? '/' + segs.slice(2).join('/') : ''), follow);
  }
  if (segs.length === 1) {
    const names = new Map([['self', 'link'], ['thread-self', 'link']]);
    for (const pid of [...procs.keys()].sort((a, b) => a - b)) names.set(String(pid), 'dir');
    for (const f of PROC_FILES) names.set(f, 'file');
    return { kind: 'dir', path: '/proc', names, uid: 0 };
  }
  if (!/^\d+$/.test(segs[1])) {
    if (segs.length === 2 && PROC_FILES.includes(segs[1])) return { kind: 'file', path: p, text: procGlobalText(segs[1]), uid: 0 };
    return null;
  }
  const P = procs.get(+segs[1]); if (!P) return null;
  const uid = procUid(P); let base = '/proc/' + P.pid, tid = 0;
  if (segs[2] === 'task') {   // task/<tid>/...: the thread's files, resolved as the process's below
    if (segs.length === 3) return { kind: 'dir', path: base + '/task', names: new Map(procTids(P).map((t) => [String(t), 'dir'])), uid };
    tid = /^\d+$/.test(segs[3]) ? +segs[3] : 0;
    if (!tid || !procTids(P).includes(tid) || segs[4] === 'task') return null;
    base += '/task/' + tid; segs.splice(2, 2);
  }
  if (segs.length === 2) {
    const names = new Map([['cwd', 'link'], ['exe', 'link'], ['fd', 'dir'], ...(tid ? [] : [['task', 'dir']])]);
    for (const f of PROC_PID_FILES) names.set(f, 'file');
    return { kind: 'dir', path: base, names, uid };
  }
  const leaf = segs[2], rest = segs.slice(3);
  const link = (target, more) => {
    if (more.length) return target.startsWith('/') ? { kind: 'redirect', path: target.replace(/\/$/, '') + '/' + more.join('/') } : null;
    if (!follow) return { kind: 'link', path: p, target };
    return target.startsWith('/') ? (isProcPath(target) ? procNode(S, target, true) : { kind: 'redirect', path: target }) : null;   // pipe:[..] cannot be opened by path
  };
  if (PROC_PID_FILES.includes(leaf)) return rest.length ? null : { kind: 'file', path: p, text: procText(S, P, leaf, tid), uid };
  if (leaf === 'cwd') return link((P.cwd && P.cwd.p) || '/', rest);
  if (leaf === 'exe') return rest.length ? null : link('/bin/' + String((P.argv && P.argv[0]) || 'wasm').split('/').pop(), []);
  if (leaf === 'fd') {
    const fds = P.fds;
    if (!rest.length) { const names = new Map(); for (const k of [...fds.keys()].sort((a, b) => a - b)) names.set(String(k), 'link'); return { kind: 'dir', path: base + '/fd', names, uid }; }
    const h = /^\d+$/.test(rest[0]) ? fds.get(+rest[0]) : null; if (!h) return null;
    return link(procFdTarget(h), rest.slice(1));
  }
  return null;
}
function procStat(n) {
  if (n.kind === 'dir') return { size: 0, mode: 0o040555, uid: n.uid, gid: n.uid, ino: inoOf(n.path), nlink: 2 };
  if (n.kind === 'link') return { size: n.target.length, mode: 0o120777, uid: 0, gid: 0, ino: inoOf(n.path) };
  return { size: 0, mode: 0o100444, uid: n.uid, gid: n.uid, ino: inoOf(n.path) };
}

// ================= mount table =================
// What is mounted where: /proc/mounts reads it, mount(2)/umount2(2) change it, and a path's
// filesystem is the longest mount path that contains it (mountOf). The built-in mounts are
// the RAM root, /proc, /dev and the OPFS workspace (opfsMount, set by the run message); their
// syscalls are served by the code above and below as before. Added at run time:
//   fuse  -- served by a FUSE daemon (a guest process) through /dev/fuse (FUSE section below)
//   bind  -- another directory seen under a second path (mount --bind; see bindXlate)
// Users who mount nothing pay nothing: FUSE routing is skipped while fuseLive is 0 and bind
// translation while bindLive is 0.
const mountTab = [];                  // longest path first
let mountSeq = 0, fuseLive = 0, bindLive = 0, fuseConnSeq = 0, fuseFilesOpen = 0;
// Host reads (2026-12-07): the host can already hold a file of a FUSE mount it set up (e.g. a
// Dropbox folder's files read ahead in one zip, for rclone's mount at /root). It names that mount
// ({t:'host-read', mount}); a read-only open of a regular file there asks it first ({t:'host-read-q',
// id, key, size, mtime} with what the daemon shows) and, given bytes of exactly that size, serves the
// reads from them: no OPEN, READ, FLUSH or RELEASE reaches the daemon for that file. No answer, or
// none in HOST_READ_MS, opens through the daemon as before.
let hostRead = null, hostReadSeq = 0;
const hostReadWait = new Map(), HOST_READ_MS = 30000;
function hostReadAsk(key, at) {
  return new Promise((res) => {
    const id = ++hostReadSeq;
    const t = setTimeout(() => { if (hostReadWait.delete(id)) res(null); }, HOST_READ_MS);
    hostReadWait.set(id, (b) => { clearTimeout(t); res(b); });
    try { self.postMessage({ t: 'host-read-q', id, key, size: at.size, mtime: at.mtimeX ? at.mtimeX[0] : Math.floor(at.mtimeMs / 1000) }); }
    catch (_) { hostReadWait.delete(id); clearTimeout(t); res(null); }
  });
}
const underPath = (p, root) => root === '/' || p === root || p.startsWith(root + '/');
function mountRecount() {
  mountTab.sort((x, y) => (y.path.length - x.path.length) || (y.id - x.id));
  bindLive = mountTab.filter((m) => m.type === 'bind').length;
  fuseLive = mountTab.filter((m) => m.type === 'fuse').length + fuseFilesOpen;
}
function mountAdd(m) { m.id = ++mountSeq; mountTab.push(m); mountRecount(); return m; }
function mountRemove(m) { const i = mountTab.indexOf(m); if (i >= 0) mountTab.splice(i, 1); mountRecount(); }
function mountOf(p) { for (const m of mountTab) if (underPath(p, m.path)) return m; return null; }
mountAdd({ path: '/', type: 'ram', source: 'rootfs', fstype: 'rootfs', opts: 'rw' });
mountAdd({ path: '/proc', type: 'proc', source: 'proc', fstype: 'proc', opts: 'rw,nosuid,nodev,noexec' });
mountAdd({ path: '/sys', type: 'proc', source: 'sysfs', fstype: 'sysfs', opts: 'rw,nosuid,nodev,noexec' });
mkdirp('/dev/shm');   // shm_open()
mountAdd({ path: '/dev', type: 'dev', source: 'devtmpfs', fstype: 'devtmpfs', opts: 'rw,nosuid' });
let opfsMountEnt = null;
function opfsAlsoSet(list) {          // the run message's other bridge folders (opfsAlso)
  for (const a of Array.isArray(list) ? list : []) {
    const p = norm(String(a && a[0] || ''), '/'), rel = String(a && a[1] || '').replace(/^\/+|\/+$/g, '');
    if (p === '/' || !rel || opfsAlso.some((x) => x[0] === p)) continue;
    opfsAlso.push([p, rel]); mkdirp(p); mountAdd({ path: p, type: 'opfs', source: 'opfs', fstype: 'opfs', opts: 'rw' });
  }
}
function mountSetOpfs(p) {           // the run message names the workspace mount point
  if (opfsMountEnt && opfsMountEnt.path === p) return;
  if (opfsMountEnt) { mountRemove(opfsMountEnt); opfsMountEnt = null; }
  if (p) opfsMountEnt = mountAdd({ path: p, type: 'opfs', source: 'opfs', fstype: 'opfs', opts: 'rw' });
}
const mountEsc = (s) => s.replace(/[ \t\n\\]/g, (c) => '\\' + c.charCodeAt(0).toString(8).padStart(3, '0'));
function mountsText() {
  return [...mountTab].sort((x, y) => x.id - y.id).map((m) => `${mountEsc(m.source)} ${mountEsc(m.path)} ${m.fstype} ${m.opts} 0 0\n`).join('');
}
// /proc/<pid>/mountinfo (proc(5)): mount id, parent id, major:minor, root, mount point,
// per-mount options, optional fields, "-", fstype, source, superblock options. What Go's
// FUSE libraries (bazil.org/fuse, go-fuse: rclone mount) and util-linux read.
function mountinfoText() {
  const devOf = (m) => m.type === 'fuse' ? `0:${40 + m.conn.id}` : m.type === 'bind' ? null : m.type === 'ram' || m.type === 'opfs' ? '0:1' : `0:${m.id + 1}`;
  return [...mountTab].sort((x, y) => x.id - y.id).map((m) => {
    const par = m.path === '/' ? m : mountTab.find((q) => q !== m && q.id < m.id && underPath(m.path, q.path)) || m;
    let dev = devOf(m), root = '/';
    if (m.type === 'bind') { const src = mountOf(m.src) || m; dev = devOf(src) || '0:1'; root = src.path === '/' ? m.src : (m.src.slice(src.path.length) || '/'); }
    const mo = m.opts.split(',').filter((o) => /^(rw|ro|nosuid|nodev|noexec|relatime|noatime)$/.test(o)).join(',') || 'rw';
    const so = m.opts.split(',').filter((o) => !/^(nosuid|nodev|noexec|relatime|noatime|bind)$/.test(o)).join(',') || 'rw';
    return `${m.id + 20} ${par.id + 20} ${dev} ${mountEsc(root)} ${mountEsc(m.path)} ${mo} - ${m.fstype} ${mountEsc(m.source)} ${so}\n`;
  }).join('');
}
// A bind mount shows directory m.src under m.path: a path under m.path is the same path under
// m.src. Applied where every syscall path is made (Process.atPath), so the filesystem behind
// m.src -- RAM, the OPFS mount or a FUSE mount -- serves it unchanged. (Deviation: getcwd and
// /proc/self/cwd inside a bind mount name the source path.)
function bindXlate(p) {
  for (let i = 0; i < 8; i++) {
    const m = mountOf(p); if (!m || m.type !== 'bind') return p;
    p = p === m.path ? m.src : (m.src === '/' ? '' : m.src) + p.slice(m.path.length);
  }
  return p;
}

// ================= FUSE =================
// The Linux FUSE kernel protocol (include/uapi/linux/fuse.h, 7.36 offered, 7.31+ accepted):
// a filesystem served by a guest process (the daemon: libfuse, bazil/fuse, go-fuse...) that
// opened /dev/fuse and passed the fd to mount(2) as "fd=N". A syscall on a path under the
// mount becomes FUSE requests (LOOKUP per path component, GETATTR, OPEN, READ...), queued on
// the connection; the daemon read()s them from /dev/fuse and write()s the replies.
//
// The daemon is another walios process served by THIS thread, so a request must never block
// the thread the way the OPFS SAB bridge does: every syscall that touches a FUSE mount or a
// FUSE file is answered with a promise (fuseRoute, at the top of Process.sys), which the
// serve loop awaits -- the calling process parks, everything else (the daemon included)
// keeps running. The
// daemon's read() on /dev/fuse parks on the connection's readWaiters like a pipe read, and
// poll/select/epoll on it arm the same waiters.
//
// Kernel-side caches follow the daemon's timeouts: a LOOKUP answer (entry) is trusted for
// entry_valid, attributes for attr_valid; 0 means ask every time. NOTIFY_INVAL_ENTRY/INODE drop
// them. Nodes are FORGOTten (with their lookup count) once no cached name and no open file
// refers to them. A daemon that closes /dev/fuse (or dies) leaves the mount answering ENOTCONN
// until umount, as on Linux; a signal that would kill the caller ends its wait (EINTR, the
// daemon gets INTERRUPT), a handled one sends INTERRUPT and keeps waiting.
const FUSE_OP = { LOOKUP: 1, FORGET: 2, GETATTR: 3, SETATTR: 4, READLINK: 5, SYMLINK: 6, MKNOD: 8, MKDIR: 9, UNLINK: 10, RMDIR: 11,
  RENAME: 12, LINK: 13, OPEN: 14, READ: 15, WRITE: 16, STATFS: 17, RELEASE: 18, FSYNC: 20, FLUSH: 25, INIT: 26, OPENDIR: 27,
  READDIR: 28, RELEASEDIR: 29, FSYNCDIR: 30, ACCESS: 34, CREATE: 35, INTERRUPT: 36, DESTROY: 38, READDIRPLUS: 44, RENAME2: 45 };
const FUSE_MINOR = 36;
// INIT flags offered: ASYNC_READ 1, ATOMIC_O_TRUNC 1<<3, BIG_WRITES 1<<5, DONT_MASK 1<<6,
// DO_READDIRPLUS 1<<13, READDIRPLUS_AUTO 1<<14, PARALLEL_DIROPS 1<<18, MAX_PAGES 1<<22, INIT_EXT 1<<30
const FUSE_INIT_FLAGS = (1 | (1 << 3) | (1 << 5) | (1 << 6) | (1 << 13) | (1 << 14) | (1 << 18) | (1 << 22) | (1 << 30)) >>> 0;
const FUSE_CAP = { ATOMIC_O_TRUNC: 1 << 3, DO_READDIRPLUS: 1 << 13 };
const FUSE_IO = 131072;               // bytes per READ/WRITE request (max_write lowers writes)
const EN = { NODEV: 19, NOTCONN: 107, DEADLK: 35, LOOP: 40, NAMETOOLONG: 36, NOTSUP: 95 };
// (fuseConnSeq, fuseFilesOpen: declared with the mount table, which counts open FUSE files at load time)
class FuseConn {
  constructor() {
    this.id = ++fuseConnSeq; this.q = []; this.readWaiters = []; this.pending = new Map(); this.uniq = 0;
    this.refs = 1;                    // fds that refer to this /dev/fuse open (dup, fork)
    this.mount = null; this.dead = false; this.ended = false; this.deadErr = EN.NOTCONN;
    this.init = null; this.initWait = []; this.parked = 0;
    this.entries = new Map();         // path relative to the mount -> { nodeid (0 = negative), exp }
    this.attrs = new Map();           // nodeid -> { at, exp }
    this.nodes = new Map();           // nodeid -> { nlookup, keys: Set, open }
    this.noAccess = false; this.noCreate = false; this.noPlus = false; this.noFlush = false; this.noFsync = false;
    this.openFiles = 0;
  }
}
const fuseNow = () => performance.now();
const fuseValid = (dv, sOff, nOff) => Number(dv.getBigUint64(sOff, true)) * 1000 + dv.getUint32(nOff, true) / 1e6;
function fuseAttr(dv, o) {
  return { ino: Number(dv.getBigUint64(o, true)), size: Number(dv.getBigUint64(o + 8, true)),
    mtimeMs: Number(dv.getBigUint64(o + 32, true)) * 1000 + dv.getUint32(o + 52, true) / 1e6,
    // all three times, to the nanosecond (stat's st_atim / st_mtim / st_ctim)
    atimeX: [Number(dv.getBigInt64(o + 24, true)), dv.getUint32(o + 48, true)], mtimeX: [Number(dv.getBigInt64(o + 32, true)), dv.getUint32(o + 52, true)],
    ctimeMs: Number(dv.getBigInt64(o + 40, true)) * 1000 + dv.getUint32(o + 56, true) / 1e6,
    mode: dv.getUint32(o + 60, true), nlink: dv.getUint32(o + 64, true), uid: dv.getUint32(o + 68, true),
    gid: dv.getUint32(o + 72, true), rdev: devFrom32(dv.getUint32(o + 76, true)) };
}
// Device numbers: userspace dev_t (musl/glibc 64-bit makedev) <-> the 32-bit "new" encoding
// the FUSE protocol carries (Linux new_encode_dev / new_decode_dev).
function devMajMin(d) { d = BigInt.asUintN(64, BigInt(d)); return [Number(((d >> 32n) & 0xfffff000n) | ((d >> 8n) & 0xfffn)), Number(((d >> 12n) & 0xffffff00n) | (d & 0xffn))]; }
function devTo32(d) { const [ma, mi] = devMajMin(d); return ((mi & 0xff) | ((ma & 0xfff) << 8) | ((mi & ~0xff) << 12)) >>> 0; }
function devFrom32(v) { const ma = (v & 0xfff00) >>> 8, mi = (v & 0xff) | ((v >>> 12) & 0xfff00);
  return Number((BigInt(ma & 0xfffff000) << 32n) | (BigInt(ma & 0xfff) << 8n) | (BigInt(mi & 0xffffff00) << 12n) | BigInt(mi & 0xff)); }
const fuseIsDir = (at) => (at.mode & 0o170000) === 0o040000;
const fuseIsLnk = (at) => (at.mode & 0o170000) === 0o120000;
function fuseBody(n) { const b = new Uint8Array(n); return { b, dv: new DataView(b.buffer) }; }
function fuseName(...names) {        // NUL-terminated names, back to back
  const parts = names.map((s) => te.encode(s)); const out = new Uint8Array(parts.reduce((t, x) => t + x.length + 1, 0));
  let o = 0; for (const x of parts) { out.set(x, o); o += x.length + 1; } return out;
}
const fuseCat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a, 0); o.set(b, a.length); return o; };
function fuseMsg(conn, op, nodeid, S, body, unique) {
  const msg = new Uint8Array(40 + body.length), dv = new DataView(msg.buffer);
  dv.setUint32(0, msg.length, true); dv.setUint32(4, op, true); dv.setBigUint64(8, BigInt(unique), true);
  dv.setBigUint64(16, BigInt(nodeid), true);
  dv.setUint32(24, S ? (S.cred.euid >>> 0) : 0, true); dv.setUint32(28, S ? (S.cred.egid >>> 0) : 0, true); dv.setUint32(32, S ? S.pid : 0, true);
  msg.set(body, 40);
  return msg;
}
function fuseQueue(conn, msg) { conn.q.push(msg); wakePipe(conn); }
// Would the caller's pending signals kill it (or stop the wait for good)? Then it stops waiting.
function fuseFatalPending(S) {
  for (const sg of S.sig.pending) {
    if (sg === SIG.KILL) return true;
    if ((S.sig.mask >> BigInt(sg - 1)) & 1n) continue;
    const h = S.sig.handlers.get(sg);
    if (!(h && h.ptr) && !SIG_DFL_IGNORE.has(sg) && !SIG_STOPPERS.has(sg)) return true;
  }
  return false;
}
// Does S hold this connection's /dev/fuse fd (it is the daemon)? With no daemon read parked,
// a request from the daemon itself could never be answered: EDEADLK instead of a hang.
function fuseHolds(S, conn) { for (const h of S.fds.values()) if (h && h.fusedev === conn) return true; return false; }
// One request -> { err, data }. S = the calling process (its creds in the header; null: the kernel).
async function fuseRequest(conn, op, nodeid, S, body) {
  if (conn.dead) return { err: conn.deadErr };
  if (op !== FUSE_OP.INIT && !conn.init) { await new Promise((res) => conn.initWait.push(res)); if (conn.dead) return { err: conn.deadErr }; }
  if (S && conn.parked === 0 && fuseHolds(S, conn)) return { err: EN.DEADLK };
  const unique = (conn.uniq += 2);
  if (op === FUSE_OP.FORGET) { fuseQueue(conn, fuseMsg(conn, op, nodeid, S, body, unique)); return { err: 0 }; }   // no reply
  const req = { op, done: false, res: null, wake: [] };
  conn.pending.set(unique, req);
  fuseQueue(conn, fuseMsg(conn, op, nodeid, S, body, unique));
  let interrupted = false;
  while (!req.done) {
    const w = S ? await S.sigRace((fin) => req.wake.push(() => fin('ev'))) : await new Promise((res) => req.wake.push(() => res('ev')));
    if (req.done) break;
    if (w !== 'sig' || !S) continue;
    if (!interrupted) {                 // FUSE_INTERRUPT: same unique with bit 0 set, as Linux does
      interrupted = true;
      const ib = fuseBody(8); ib.dv.setBigUint64(0, BigInt(unique), true);
      if (!conn.dead && !conn.noInterrupt) fuseQueue(conn, fuseMsg(conn, FUSE_OP.INTERRUPT, 0, S, ib.b, unique | 1));
    }
    if (fuseFatalPending(S)) { conn.pending.delete(unique); return { err: E.INTR }; }
  }
  return req.res;
}
function fuseSettle(req, res) { if (req.done) return; req.done = true; req.res = res; const w = req.wake; req.wake = []; for (const f of w) f(); }
// The daemon is gone (its last /dev/fuse fd closed) or the connection failed: every waiter gets
// errno, every later request too. The mount stays until umount (Linux: ENOTCONN).
function fuseAbort(conn, errno = EN.NOTCONN) {
  if (conn.dead) return;
  conn.dead = true; conn.deadErr = errno; conn.ended = true; conn.q = [];
  for (const req of conn.pending.values()) fuseSettle(req, { err: errno });
  conn.pending.clear();
  const iw = conn.initWait; conn.initWait = []; for (const f of iw) f();
  wakePipe(conn);
}
// Unmounted and no file open any more: the daemon's next read() gets ENODEV (how it learns to exit).
function fuseMaybeEnd(conn) {
  if (conn.mount || conn.openFiles > 0 || conn.ended) return;
  conn.ended = true; conn.q = [];
  for (const req of conn.pending.values()) fuseSettle(req, { err: EN.NOTCONN });
  conn.pending.clear();
  wakePipe(conn);
}
function fuseFdRetain(h) {
  if (!h) return;
  if (h.fusedev) h.fusedev.refs++;
  if (h.fuse) h.fuse.refs++;
}
// One fd referring to a /dev/fuse open or a FUSE file is gone (close, dup2 over it, exec
// cloexec, process exit). The last one of a file sends FLUSH + RELEASE without waiting.
function fuseFdDrop(h) {
  if (!h) return;
  if (h.fusedev) { if (--h.fusedev.refs <= 0) fuseAbort(h.fusedev); }
  if (h.fuse) { const f = h.fuse; if (--f.refs <= 0) fuseRelease(f, null); }
}
// The open file description's last reference: RELEASE(DIR) (FLUSH first for a file, unless S
// already sent it from close()). -> promise of the RELEASE's { err }.
function fuseRelease(f, S) {
  if (f.released) return Promise.resolve({ err: 0 });
  f.released = true;
  const conn = f.conn;
  fuseFilesOpen--; conn.openFiles--; mountRecount();
  const node = conn.nodes.get(f.nodeid); if (node) node.open--;
  if (f.host) { f.host = null; fuseForgetMaybe(conn, f.nodeid); fuseMaybeEnd(conn); return Promise.resolve({ err: 0 }); }   // the daemon never opened it
  const rb = fuseBody(24); rb.dv.setBigUint64(0, BigInt(f.fh), true); rb.dv.setUint32(8, f.flags >>> 0, true);
  const p = fuseRequest(conn, f.dir ? FUSE_OP.RELEASEDIR : FUSE_OP.RELEASE, f.nodeid, S, rb.b).then((r) => {
    fuseForgetMaybe(conn, f.nodeid); fuseMaybeEnd(conn); return r; });
  return p;
}
function fuseForgetMaybe(conn, nodeid) {
  if (nodeid === 1) return;
  const node = conn.nodes.get(nodeid);
  if (!node || node.keys.size || node.open > 0) return;
  conn.nodes.delete(nodeid); conn.attrs.delete(nodeid);
  if (node.nlookup > 0 && !conn.dead && conn.init) {
    const fb = fuseBody(8); fb.dv.setBigUint64(0, BigInt(node.nlookup), true);
    fuseQueue(conn, fuseMsg(conn, FUSE_OP.FORGET, nodeid, null, fb.b, (conn.uniq += 2)));
  }
}
// Drop cached names: `key` and (sub) everything below it. Their nodes are forgotten when unused.
function fuseEvict(conn, key, sub = true) {
  for (const [k, e] of [...conn.entries]) {
    if (k !== key && !(sub && (key === '' || k.startsWith(key + '/')))) continue;
    conn.entries.delete(k);
    if (e.nodeid) { const node = conn.nodes.get(e.nodeid); if (node) node.keys.delete(k); fuseForgetMaybe(conn, e.nodeid); }
  }
}
// A fuse_entry_out at dv/o for name `key`: the daemon counted one more lookup of the node.
function fuseNoteEntry(conn, key, dv, o) {
  const nodeid = Number(dv.getBigUint64(o, true)), now = fuseNow();
  if (!nodeid) { conn.entries.set(key, { nodeid: 0, exp: now + fuseValid(dv, o + 16, o + 32) }); return 0; }
  const old = conn.entries.get(key);
  let node = conn.nodes.get(nodeid); if (!node) conn.nodes.set(nodeid, node = { nlookup: 0, keys: new Set(), open: 0 });
  node.nlookup++;
  if (old && old.nodeid && old.nodeid !== nodeid) { const on = conn.nodes.get(old.nodeid); if (on) on.keys.delete(key); conn.entries.set(key, { nodeid, exp: 0 }); fuseForgetMaybe(conn, old.nodeid); }
  node.keys.add(key);
  conn.entries.set(key, { nodeid, exp: now + fuseValid(dv, o + 16, o + 32) });
  conn.attrs.set(nodeid, { at: fuseAttr(dv, o + 40), exp: now + fuseValid(dv, o + 24, o + 36) });
  return nodeid;
}
// The daemon's notifications (write() of a message with unique 0; error = the code).
function fuseNotify(conn, code, data) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const pathOf = (nodeid) => { if (nodeid === 1) return ''; const n = conn.nodes.get(nodeid); return n && n.keys.size ? n.keys.values().next().value : null; };
  switch (code) {
    case 2: {                                   // NOTIFY_INVAL_INODE { ino, off, len }
      if (data.length < 24) return -E.INVAL;
      conn.attrs.delete(Number(dv.getBigUint64(0, true))); return 0; }
    case 3: case 6: {                           // NOTIFY_INVAL_ENTRY { parent, namelen, flags } name / NOTIFY_DELETE { parent, child, namelen }
      const hdr = code === 3 ? 16 : 24; if (data.length < hdr) return -E.INVAL;
      const parent = Number(dv.getBigUint64(0, true)), nl = dv.getUint32(code === 3 ? 8 : 16, true);
      if (data.length < hdr + nl) return -E.INVAL;
      const name = td.decode(data.subarray(hdr, hdr + nl)), pp = pathOf(parent);
      if (pp === null) return code === 6 ? -E.NOENT : 0;   // nothing cached under it
      const key = pp ? pp + '/' + name : name;
      if (code === 6) { const e = conn.entries.get(key); if (e) conn.attrs.delete(e.nodeid); }
      fuseEvict(conn, key); return 0; }
    case 1: return 0;                           // NOTIFY_POLL: poll() here re-asks anyway
    default: return -38;                        // STORE / RETRIEVE (no page cache here)
  }
}
// write() on /dev/fuse: one complete reply or notification. -> bytes taken or -errno.
function fuseDevWrite(conn, bytes) {
  if (conn.ended) return -EN.NODEV;
  if (bytes.length < 16) return -E.INVAL;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = dv.getUint32(0, true), error = dv.getInt32(4, true), unique = Number(dv.getBigUint64(8, true));
  if (len !== bytes.length) return -E.INVAL;
  const data = bytes.slice(16);
  if (unique === 0) { const r = fuseNotify(conn, error, data); return r < 0 ? r : len; }
  if (error > 0 || error < -4095) return -E.INVAL;
  // An answer to an INTERRUPT (odd unique): ENOSYS = the daemon does not do interrupts, so none
  // are sent again (Linux: fc->no_interrupt); anything else is dropped. Never an error to it.
  if (unique % 2) { if (error === -38) conn.noInterrupt = true; return len; }
  const req = conn.pending.get(unique);
  if (!req) return -E.NOENT;                    // answered after the caller gave up (interrupted): dropped
  conn.pending.delete(unique);
  if (req.op === FUSE_OP.INIT) {
    const d = new DataView(data.buffer);
    if (error || data.length < 8 || d.getUint32(0, true) !== 7) { fuseSettle(req, { err: E.CONNREFUSED }); fuseAbort(conn, E.CONNREFUSED); return len; }
    const minor = d.getUint32(4, true), flags = data.length >= 16 ? d.getUint32(12, true) : 0;
    const maxWrite = data.length >= 24 ? d.getUint32(20, true) : 4096;
    conn.init = { minor: Math.min(minor, FUSE_MINOR), flags, maxWrite: Math.max(4096, Math.min(maxWrite || 4096, FUSE_IO)) };
    if (!(flags & FUSE_CAP.DO_READDIRPLUS)) conn.noPlus = true;
    const iw = conn.initWait; conn.initWait = []; for (const f of iw) f();
  }
  fuseSettle(req, { err: error ? -error : 0, data });
  return len;
}
// read() on /dev/fuse (non-blocking part; a blocking one waits in sysAsync). -> message or errno.
function fuseDevRead(conn, n) {
  if (conn.ended) return EN.NODEV;
  if (!conn.q.length) return E.AGAIN;
  if (n < conn.q[0].length) return E.INVAL;   // Linux: the buffer must hold a whole request
  return conn.q.shift();
}
// mount(2) for -t fuse[.subtype]: "fd=N,rootmode=...,user_id=...,group_id=...[,allow_other,...]"
function fuseMount(S, source, target, fstype, flags, data) {
  const opts = {}; for (const kv of String(data || '').split(',')) { if (!kv) continue; const i = kv.indexOf('='); opts[i < 0 ? kv : kv.slice(0, i)] = i < 0 ? true : kv.slice(i + 1); }
  if (!/^\d+$/.test(String(opts.fd)) || opts.rootmode === undefined || opts.user_id === undefined || opts.group_id === undefined) return E.INVAL;
  const h = S.fds.get(+opts.fd); if (!h || !h.fusedev) return E.INVAL;
  const conn = h.fusedev; if (conn.mount || conn.dead) return E.INVAL;
  const keep = ['default_permissions', 'allow_other', 'max_read', 'blksize'].filter((k) => opts[k] !== undefined).map((k) => opts[k] === true ? k : k + '=' + opts[k]);
  const ro = flags & 1;
  const m = mountAdd({ path: target, type: 'fuse', source: source || fstype, fstype, conn, dev: 40 + conn.id,   // st_dev = makedev(0, 40+id), as mountinfo says
    opts: [ro ? 'ro' : 'rw', 'nosuid', 'nodev', 'relatime', 'user_id=' + opts.user_id, 'group_id=' + opts.group_id, ...keep].join(','), ro: !!ro, defaultPerms: opts.default_permissions !== undefined,
    allowOther: opts.allow_other !== undefined, ownerUid: +opts.user_id, ownerGid: +opts.group_id });
  conn.mount = m;
  // INIT now; the daemon answers it from its first read(). Requests wait for the answer.
  const ib = fuseBody(64);
  ib.dv.setUint32(0, 7, true); ib.dv.setUint32(4, FUSE_MINOR, true); ib.dv.setUint32(8, FUSE_IO, true); ib.dv.setUint32(12, FUSE_INIT_FLAGS, true);
  fuseRequest(conn, FUSE_OP.INIT, 0, null, ib.b);
  return 0;
}
function fuseUmount(m, flags) {
  const conn = m.conn;
  if (!(flags & 3) && conn.openFiles > 0) return E.BUSY || 16;   // MNT_FORCE 1 / MNT_DETACH 2 go ahead
  mountRemove(m); conn.mount = null;
  if (flags & 1) fuseAbort(conn);             // MNT_FORCE: abort the connection
  fuseEvict(conn, '');
  fuseMaybeEnd(conn);
  return 0;
}
// A FUSE syscall's view of the process and its mount: requests made through it restore the
// caller's thread id after every wait (another thread's syscall may have run meanwhile).
function fuseCtx(S, m) { const tid = S.curTid; return { S, m, conn: m.conn, back: () => { S.curTid = tid; } }; }
async function fcall(ctx, op, nodeid, body) { const r = await fuseRequest(ctx.conn, op, nodeid, ctx.S, body); ctx.back(); return r; }
async function fuseLookup(ctx, parent, key, name) {
  const conn = ctx.conn, e = conn.entries.get(key);
  if (e && e.exp > fuseNow()) { if (!e.nodeid) return { err: E.NOENT }; const ga = await fuseGetattr(ctx, e.nodeid); return ga.err ? { err: ga.err } : { nodeid: e.nodeid, at: ga.at }; }
  if (te.encode(name).length > 255) return { err: EN.NAMETOOLONG };
  const r = await fcall(ctx, FUSE_OP.LOOKUP, parent, fuseName(name));
  if (r.err) { if (e) fuseEvict(conn, key); return { err: r.err }; }
  if (r.data.length < 128) return { err: E.IO };
  const dv = new DataView(r.data.buffer), nodeid = fuseNoteEntry(conn, key, dv, 0);
  return nodeid ? { nodeid, at: fuseAttr(dv, 40) } : { err: E.NOENT };
}
async function fuseGetattr(ctx, nodeid, fh) {
  const c = ctx.conn.attrs.get(nodeid);
  if (c && c.exp > fuseNow()) return { at: c.at };
  const gb = fuseBody(16);
  if (fh !== undefined) { gb.dv.setUint32(0, 1, true); gb.dv.setBigUint64(8, BigInt(fh), true); }   // FUSE_GETATTR_FH
  const r = await fcall(ctx, FUSE_OP.GETATTR, nodeid, gb.b);
  if (r.err) return { err: r.err };
  if (r.data.length < 104) return { err: E.IO };
  const dv = new DataView(r.data.buffer), at = fuseAttr(dv, 16);
  ctx.conn.attrs.set(nodeid, { at, exp: fuseNow() + fuseValid(dv, 0, 8) });
  return { at };
}
// Resolve path p (absolute, inside ctx.m) -> { nodeid, key, at } or { err } (err ENOENT keeps
// parent/name/key, which create-type calls use), or { redirect } when a symlink in it leads
// out of this mount. follow: whether a symlink as the LAST component is followed.
async function fuseWalk(ctx, p, follow, depth = 0) {
  const m = ctx.m;
  const rel = p === m.path ? '' : p.slice(m.path === '/' ? 1 : m.path.length + 1);
  const segs = rel ? rel.split('/') : [];
  let nodeid = 1, key = '';
  const ra = await fuseGetattr(ctx, 1); if (ra.err) return { err: ra.err };
  let at = ra.at;
  for (let i = 0; i < segs.length; i++) {
    if (!fuseIsDir(at)) return { err: E.NOTDIR };
    if (m.defaultPerms && !fuseMayAccess(ctx.S, m, at, 1)) return { err: E.ACCES };   // search permission on each directory
    const name = segs[i], k = key ? key + '/' + name : name;
    const lr = await fuseLookup(ctx, nodeid, k, name);
    if (lr.err) return (lr.err === E.NOENT && i === segs.length - 1) ? { err: E.NOENT, parent: nodeid, name, key: k } : { err: lr.err };
    const ga = { at: lr.at };
    if (fuseIsLnk(ga.at) && (i < segs.length - 1 || follow)) {
      if (depth >= MAXSYMLINKS) return { err: EN.LOOP };
      const rl = await fcall(ctx, FUSE_OP.READLINK, lr.nodeid, EMPTY_U8); if (rl.err) return { err: rl.err };
      const tgt = td.decode(rl.data), here = m.path + (key ? '/' + key : '');
      const np = norm((tgt.startsWith('/') ? tgt : (m.path === '/' ? '' : here) + '/' + tgt) + '/' + segs.slice(i + 1).join('/'), '/');
      if (!underPath(np, m.path) || mountOf(np) !== m) return { redirect: np };
      return fuseWalk(ctx, np, follow, depth + 1);
    }
    nodeid = lr.nodeid; key = k; at = lr.at;
  }
  return { nodeid, key, at };
}
const fuseKeyParent = (key) => key.includes('/') ? key.slice(0, key.lastIndexOf('/')) : '';
const fuseStatObj = (m, at) => ({ dev: m.dev, ino: at.ino, nlink: at.nlink, mode: at.mode, uid: at.uid, gid: at.gid, rdev: at.rdev, size: at.size, mtimeMs: at.mtimeMs,
  ctimeMs: at.ctimeMs, atimeX: at.atimeX, mtimeX: at.mtimeX });
// Parent dir of p inside the mount: { nodeid (parent), name, key } for a name to create/remove.
async function fuseParent(ctx, p) {
  const i = p.lastIndexOf('/'), dir = p.slice(0, i) || '/', name = p.slice(i + 1);
  if (!name || !underPath(dir, ctx.m.path) || p === ctx.m.path) return { err: p === ctx.m.path ? E.BUSY || 16 : E.INVAL };
  const w = await fuseWalk(ctx, dir, true);
  if (w.redirect) return { err: E.XDEV };
  if (w.err) return { err: w.err };
  if (!fuseIsDir(w.at)) return { err: E.NOTDIR };
  return { nodeid: w.nodeid, name, key: w.key ? w.key + "/" + name : name, dirKey: w.key, at: w.at };
}
// default_permissions: changing a directory's entries needs write + search on it; with the
// sticky bit only the owner of the entry or of the directory (or root) may remove/rename it
// (EPERM, as Linux). -> errno or 0. Without default_permissions the daemon decides.
function fuseDirWrite(S, m, dirAt) {
  if (!m.defaultPerms || !dirAt) return 0;
  return fuseMayAccess(S, m, dirAt, 3) ? 0 : E.ACCES;
}
function fuseSticky(S, m, dirAt, at) {
  if (!m.defaultPerms || !dirAt || !at || S.cred.euid === 0 || !(dirAt.mode & 0o1000)) return 0;
  return (at.uid === S.cred.euid || dirAt.uid === S.cred.euid) ? 0 : E.PERM;
}
function fuseMayAccess(S, m, at, want) {   // default_permissions: the kernel checks mode bits itself
  if (!want || S.cred.euid === 0) return true;
  const cls = at.uid === S.cred.euid ? 6 : (at.gid === S.cred.egid || (S.cred.groups || []).includes(at.gid)) ? 3 : 0;
  return !(want & ~((at.mode >> cls) & 7));
}
// The open file description of a FUSE file: shared by dup/fork copies of the fd (refs).
function fuseOpenFile(ctx, nodeid, key, fh, flags, dir, openFlags) {
  const conn = ctx.conn; fuseFilesOpen++; conn.openFiles++; mountRecount();
  let node = conn.nodes.get(nodeid); if (!node && nodeid !== 1) conn.nodes.set(nodeid, node = { nlookup: 0, keys: new Set(), open: 0 });
  if (node) node.open++;
  return { conn, m: ctx.m, nodeid, key, fh, flags, dir, refs: 1, direct: !!(openFlags & 1), released: false };
}
async function fuseSetattr(ctx, nodeid, set) {   // set: { mode, uid, gid, size, mtimeMs ('now'), atime/mtime ('now' | [sec, nsec]), fh }
  const sb = fuseBody(88); let valid = 0; const dv = sb.dv;
  if (set.mode !== undefined) { valid |= 1; dv.setUint32(68, set.mode >>> 0, true); }
  if (set.uid !== undefined) { valid |= 2; dv.setUint32(76, set.uid >>> 0, true); }
  if (set.gid !== undefined) { valid |= 4; dv.setUint32(80, set.gid >>> 0, true); }
  if (set.size !== undefined) { valid |= 8; dv.setBigUint64(16, BigInt(set.size), true); }
  if (set.mtimeMs !== undefined) {
    if (set.mtimeMs === 'now') valid |= 32 | 256;
    else { valid |= 32; const ms = Math.max(0, set.mtimeMs); dv.setBigUint64(40, BigInt(Math.floor(ms / 1000)), true); dv.setUint32(60, Math.floor((ms % 1000) * 1e6), true); }
  }
  if (set.atimeNow) valid |= 16 | 128;
  const tset = (x, bit, nowBit, so, no) => { if (x === undefined || x === 'omit') return; if (x === 'now') { valid |= bit | nowBit; return; }
    valid |= bit; dv.setBigInt64(so, BigInt(x[0]), true); dv.setUint32(no, x[1] >>> 0, true); };
  tset(set.atime, 16, 128, 32, 56); tset(set.mtime, 32, 256, 40, 60);
  if (set.fh !== undefined) { valid |= 64; dv.setBigUint64(8, BigInt(set.fh), true); }
  dv.setUint32(0, valid, true);
  if (set.size !== undefined) fuseRaDrop(ctx.conn, nodeid);
  const r = await fcall(ctx, FUSE_OP.SETATTR, nodeid, sb.b);
  if (r.err) return r.err;
  if (r.data.length >= 104) { const d = new DataView(r.data.buffer); ctx.conn.attrs.set(nodeid, { at: fuseAttr(d, 16), exp: fuseNow() + fuseValid(d, 0, 8) }); }
  else ctx.conn.attrs.delete(nodeid);
  return 0;
}
// Read-ahead per open file (Linux: the page cache, filled FUSE_IO at a time). Every read() was one
// READ request of exactly its size, a round trip to the daemon process: busybox grep reads 1 KB at a
// time, so a 6 KB file was 7 trips, and grep -r through an rclone mount ran 5-9x slower than on the
// same files directly (grep-cloud-bench fuse-local, 400 files: 0.39 s direct, 1.90-3.43 s mounted).
// Now a small read fetches FUSE_IO and the following reads are served from it. Not for a file the
// daemon opened with FOPEN_DIRECT_IO (f.direct), and dropped when anything writes or truncates the
// node (conn.raGen, bumped by fuseWriteAt / fuseSetattr), as the page cache would be.
function fuseRaDrop(conn, nodeid) { conn.raGen = conn.raGen || new Map(); conn.raGen.set(nodeid, (conn.raGen.get(nodeid) || 0) + 1); }
async function fuseReadAt(ctx, f, pos, n) {   // -> Uint8Array or errno (number)
  if (f.host) return f.host.subarray(Math.min(pos, f.host.length), Math.min(pos + n, f.host.length));
  if (f.direct || n >= FUSE_IO) return fuseReadRaw(ctx, f, pos, n);
  const gen = (ctx.conn.raGen && ctx.conn.raGen.get(f.nodeid)) || 0, ra = f.ra;
  if (ra && ra.gen === gen && pos >= ra.pos) {
    const off = pos - ra.pos, end = ra.b.length;
    if (off + n <= end) return ra.b.subarray(off, off + n);       // wholly inside the buffer
    if (ra.eof && off <= end) return ra.b.subarray(off, end);     // runs into EOF: what is there
  }
  const b = await fuseReadRaw(ctx, f, pos, FUSE_IO);
  if (typeof b === 'number') return b;
  f.ra = { pos, b, eof: b.length < FUSE_IO, gen };
  return b.length > n ? b.subarray(0, n) : b;
}
async function fuseReadRaw(ctx, f, pos, n) {   // -> Uint8Array or errno (number)
  if (f.host) return f.host.subarray(Math.min(pos, f.host.length), Math.min(pos + n, f.host.length));
  const parts = []; let got = 0;
  while (got < n) {
    const ask = Math.min(n - got, FUSE_IO);
    const rb = fuseBody(40); rb.dv.setBigUint64(0, BigInt(f.fh), true); rb.dv.setBigUint64(8, BigInt(pos + got), true); rb.dv.setUint32(16, ask, true); rb.dv.setUint32(32, f.flags >>> 0, true);
    const r = await fcall(ctx, FUSE_OP.READ, f.nodeid, rb.b);
    if (r.err) { if (!got) return r.err; break; }
    const d = r.data.length > ask ? r.data.subarray(0, ask) : r.data;
    if (d.length) { parts.push(d); got += d.length; }
    if (d.length < ask) break;                // EOF (or a short read, which FUSE treats as EOF without direct_io)
  }
  return parts.length === 1 ? parts[0] : concatU8(parts);
}
async function fuseWriteAt(ctx, f, pos, bytes) {   // -> count or -errno
  const maxW = (ctx.conn.init && ctx.conn.init.maxWrite) || 4096; let done = 0;
  while (done < bytes.length) {
    const n = Math.min(bytes.length - done, maxW);
    const wb = fuseBody(40); wb.dv.setBigUint64(0, BigInt(f.fh), true); wb.dv.setBigUint64(8, BigInt(pos + done), true); wb.dv.setUint32(16, n, true); wb.dv.setUint32(32, f.flags >>> 0, true);
    const r = await fcall(ctx, FUSE_OP.WRITE, f.nodeid, fuseCat(wb.b, bytes.subarray(done, done + n)));
    if (r.err) { if (!done) return -r.err; break; }
    const w = r.data.length >= 4 ? new DataView(r.data.buffer).getUint32(0, true) : 0;
    done += w; if (w < n) break;
  }
  ctx.conn.attrs.delete(f.nodeid);            // size / mtime changed
  fuseRaDrop(ctx.conn, f.nodeid);
  return done;
}
// ---- syscall routing ----
// Called at the top of Process.sys while anything FUSE is live: undefined = not FUSE (the
// ordinary handlers run), else a promise of the syscall's result.
const FUSE_FD_SYS = new Set(['read', 'readv', 'pread64', 'pread', 'preadv', 'preadv2', 'write', 'writev', 'pwrite64', 'pwrite', 'pwritev', 'pwritev2',
  'close', 'lseek', 'fstat', 'getdents64', 'fsync', 'fdatasync', 'ftruncate', 'fchmod', 'fchown', 'fstatfs', 'fchdir', 'mmap', 'fallocate']);
function fuseRoute(S, name, a) {
  if (FUSE_FD_SYS.has(name)) {
    const h = S.fds.get(name === 'mmap' ? a[4] : a[0]);
    if (!h || !h.fuse || (name === 'mmap' && (a[3] & 0x20))) return undefined;
    return fuseFdSys(S, name, a, h);
  }
  if (name === 'newfstatat' && a[1] && S.cstr(a[1]) === '') { const h = S.fds.get(a[0]); return h && h.fuse ? fuseFdSys(S, 'fstat', [a[0], a[2]], h) : undefined; }
  if (name === 'utimensat' && !a[1]) { const h = S.fds.get(a[0]); return h && h.fuse ? fuseFdSys(S, 'futimens', a, h) : undefined; }
  if (!fuseLive || fuseFilesOpen === fuseLive) return undefined;   // files open, but nothing mounted
  const P = (dirfd, ptr) => S.atPath(dirfd, S.cstr(ptr));
  let p, p2, follow = true;
  switch (name) {
    case 'open': p = P(-100, a[0]); break;
    case 'openat': p = P(a[0], a[1]); break;
    case 'stat': p = P(-100, a[0]); break;
    case 'lstat': p = P(-100, a[0]); follow = false; break;
    case 'newfstatat': p = P(a[0], a[1]); follow = !((a[3] | 0) & 0x100); break;
    case 'access': p = P(-100, a[0]); break;
    case 'faccessat': case 'faccessat2': p = P(a[0], a[1]); break;
    case 'readlink': p = P(-100, a[0]); follow = false; break;
    case 'readlinkat': p = P(a[0], a[1]); follow = false; break;
    case 'unlink': case 'rmdir': p = P(-100, a[0]); follow = false; break;
    case 'unlinkat': p = P(a[0], a[1]); follow = false; break;
    case 'mkdir': p = P(-100, a[0]); follow = false; break;
    case 'mkdirat': p = P(a[0], a[1]); follow = false; break;
    case 'mknod': p = P(-100, a[0]); follow = false; break;
    case 'mknodat': p = P(a[0], a[1]); follow = false; break;
    case 'rename': p = P(-100, a[0]); p2 = P(-100, a[1]); follow = false; break;
    case 'renameat': case 'renameat2': p = P(a[0], a[1]); p2 = P(a[2], a[3]); follow = false; break;
    case 'link': p = S.follow(P(-100, a[0])); p2 = P(-100, a[1]); follow = false; break;
    case 'linkat': p = P(a[0], a[1]); if ((a[4] | 0) & 0x400) p = S.follow(p); p2 = P(a[2], a[3]); follow = false; break;
    case 'symlink': p = P(-100, a[1]); follow = false; break;
    case 'symlinkat': p = P(a[1], a[2]); follow = false; break;
    case 'chdir': p = P(-100, a[0]); break;
    case 'chmod': p = P(-100, a[0]); break;
    case 'fchmodat': p = P(a[0], a[1]); break;
    case 'chown': p = P(-100, a[0]); break;
    case 'lchown': p = P(-100, a[0]); follow = false; break;
    case 'fchownat': p = P(a[0], a[1]); follow = !((a[4] | 0) & 0x100); break;
    case 'truncate': p = P(-100, a[0]); break;
    case 'utimes': p = P(-100, a[0]); break;
    case 'utimensat': p = P(a[0], a[1]); follow = !((a[3] | 0) & 0x100); break;
    case 'statfs': p = P(-100, a[0]); break;
    case 'umount2': case 'mount': return undefined;
    default: return undefined;
  }
  // The FUSE mount behind p: directly, or through symlinks of the ordinary filesystems on
  // the way (S.follow resolves those; a FUSE path stays as it is).
  const fm = (q) => { const m = mountOf(q); return m && m.type === 'fuse' ? m : null; };
  let m = fm(p), m2 = p2 !== undefined ? fm(p2) : null;
  if (!m && follow) { const q = S.follow(p); if (q !== p && (m = fm(q))) p = q; }
  if (!m && !m2) return undefined;
  if (p2 !== undefined && m !== m2) return Promise.resolve(err(E.XDEV));   // rename/link across filesystems
  return fusePathSys(S, name, a, m, p, p2, follow);
}
// Run an ordinary (synchronous) handler from a FUSE syscall.
async function fuseLegacy(ctx, fn) {
  ctx.back(); return fn();
}
// Path syscalls on a FUSE mount.
async function fusePathSys(S, name, a, m, p, p2, follow) {
  const ctx = fuseCtx(S, m), conn = m.conn;
  // Without allow_other only the mounting user may use the mount (Linux: fuse_allow_current_process)
  if (!m.allowOther && (S.cred.euid !== m.ownerUid || S.cred.egid !== m.ownerGid)) return err(E.ACCES);
  if (conn.dead) return err(conn.deadErr);
  const rofs = () => m.ro ? err(30) : null;    // EROFS
  switch (name) {
    case 'stat': case 'lstat': case 'newfstatat': {
      const sp = name === 'newfstatat' ? a[2] : a[1];
      const w = await fuseWalk(ctx, p, follow);
      if (w.redirect) return fuseLegacy(ctx, () => S.statPath(w.redirect, sp, follow));
      if (w.err) return err(w.err);
      S.putStat(sp, fuseStatObj(m, w.at)); return 0n; }
    case 'access': case 'faccessat': case 'faccessat2': {
      const mask = (name === 'access' ? a[1] : a[2]) & 7;
      const w = await fuseWalk(ctx, p, true);
      if (w.redirect) return fuseLegacy(ctx, () => { opfsFault(w.redirect, false); const rf = S.follow(w.redirect); return (dirs.has(rf) || files.has(rf)) ? 0n : err(E.NOENT); });
      if (w.err) return err(w.err);
      if (!mask) return 0n;
      if ((mask & 2) && m.ro) return err(30);
      if (m.defaultPerms || conn.noAccess) {
        if ((mask & 1) && !fuseIsDir(w.at) && !(w.at.mode & 0o111)) return err(E.ACCES);
        return fuseMayAccess(S, m, w.at, mask & 6) ? 0n : err(E.ACCES);
      }
      const ab = fuseBody(8); ab.dv.setUint32(0, mask, true);
      const r = await fcall(ctx, FUSE_OP.ACCESS, w.nodeid, ab.b);
      if (r.err === 38) { conn.noAccess = true; return 0n; }
      return r.err ? err(r.err) : 0n; }
    case 'readlink': case 'readlinkat': {
      const lbuf = name === 'readlink' ? a[1] : a[2], llen = name === 'readlink' ? a[2] : a[3];
      const w = await fuseWalk(ctx, p, false);
      if (w.err) return err(w.err);
      if (!fuseIsLnk(w.at)) return err(E.INVAL);
      const r = await fcall(ctx, FUSE_OP.READLINK, w.nodeid, EMPTY_U8); if (r.err) return err(r.err);
      const n = Math.min(r.data.length, llen >>> 0); S.wbytes(lbuf, r.data.subarray(0, n)); return BigInt(n); }
    case 'open': case 'openat': return fuseOpen(ctx, p, name === 'open' ? a[1] : a[2], name === 'open' ? a[2] : a[3]);
    case 'chdir': {
      const w = await fuseWalk(ctx, p, true);
      if (w.redirect) return err(E.NOENT);
      if (w.err) return err(w.err);
      if (!fuseIsDir(w.at)) return err(E.NOTDIR);
      S.cwd.p = p; return 0n; }
    case 'mkdir': case 'mkdirat': {
      if (p === m.path) return err(E.EXIST);   // the mount point itself exists (Linux: EEXIST, not EBUSY; `mkdir -p /mnt/x` makes it first)
      if (rofs()) return rofs();
      const pp = await fuseParent(ctx, p); if (pp.err) return err(pp.err);
      const ex = await fuseLookup(ctx, pp.nodeid, pp.key, pp.name); if (!ex.err) return err(E.EXIST);
      { const pe = fuseDirWrite(S, m, pp.at); if (pe) return err(pe); }
      const mode = ((name === 'mkdir' ? a[1] : a[2]) & 0o7777);
      const mb = fuseBody(8); mb.dv.setUint32(0, mode & ~S.umask, true); mb.dv.setUint32(4, S.umask, true);
      const r = await fcall(ctx, FUSE_OP.MKDIR, pp.nodeid, fuseCat(mb.b, fuseName(pp.name)));
      if (r.err) return err(r.err);
      if (r.data.length >= 128) fuseNoteEntry(conn, pp.key, new DataView(r.data.buffer), 0);
      conn.attrs.delete(pp.nodeid); return 0n; }
    case 'mknod': case 'mknodat': {
      if (rofs()) return rofs();
      const mode = (name === 'mknod' ? a[1] : a[2]) | 0, fmt = mode & 0o170000;
      if (fmt === 0o040000) return err(E.PERM);
      if (![0, 0o100000, 0o010000, 0o020000, 0o060000, 0o140000].includes(fmt)) return err(E.INVAL);
      if ((fmt === 0o020000 || fmt === 0o060000) && S.cred.euid !== 0) return err(E.PERM);   // CAP_MKNOD
      const pp = await fuseParent(ctx, p); if (pp.err) return err(pp.err);
      { const ex = await fuseLookup(ctx, pp.nodeid, pp.key, pp.name); if (!ex.err) return err(E.EXIST); }
      { const pe = fuseDirWrite(S, m, pp.at); if (pe) return err(pe); }
      const dev = (fmt === 0o020000 || fmt === 0o060000) ? devTo32((name === 'mknod' ? a[2] : a[3]) ?? 0) : 0;
      const mb = fuseBody(16); mb.dv.setUint32(0, ((fmt || 0o100000) | (mode & 0o7777 & ~S.umask)) >>> 0, true); mb.dv.setUint32(4, dev, true); mb.dv.setUint32(8, S.umask, true);
      const r = await fcall(ctx, FUSE_OP.MKNOD, pp.nodeid, fuseCat(mb.b, fuseName(pp.name)));
      if (r.err) return err(r.err);
      let nid; if (r.data.length >= 128) nid = fuseNoteEntry(conn, pp.key, new DataView(r.data.buffer), 0);
      conn.attrs.delete(pp.nodeid); return a.wantNode ? { nodeid: nid } : 0n; }
    case 'unlink': case 'rmdir': case 'unlinkat': {
      if (rofs()) return rofs();
      const dir = name === 'rmdir' || (name === 'unlinkat' && (a[2] & 0x200));
      const pp = await fuseParent(ctx, p); if (pp.err) return err(pp.err);
      { const w = await fuseLookup(ctx, pp.nodeid, pp.key, pp.name);
        if (w.err) return err(w.err);
        if (!dir && fuseIsDir(w.at)) return err(E.ISDIR);   // unlink of a directory is EISDIR
        if (dir && !fuseIsDir(w.at)) return err(E.NOTDIR);
        const pe = fuseDirWrite(S, m, pp.at) || fuseSticky(S, m, pp.at, w.at); if (pe) return err(pe); }
      const r = await fcall(ctx, dir ? FUSE_OP.RMDIR : FUSE_OP.UNLINK, pp.nodeid, fuseName(pp.name));
      if (r.err) return err(r.err);
      const e = conn.entries.get(pp.key); if (e && e.nodeid) conn.attrs.delete(e.nodeid);   // nlink changed
      fuseEvict(conn, pp.key); conn.attrs.delete(pp.nodeid); return 0n; }
    case 'rename': case 'renameat': case 'renameat2': {
      if (rofs()) return rofs();
      const flags = name === 'renameat2' ? (a[4] >>> 0) : 0;
      if (p2 === p) return 0n;
      if (underPath(p2, p)) return err(E.INVAL);
      const pa = await fuseParent(ctx, p); if (pa.err) return err(pa.err);
      const pb = await fuseParent(ctx, p2); if (pb.err) return err(pb.err);
      if (m.defaultPerms) {
        const sw = await fuseLookup(ctx, pa.nodeid, pa.key, pa.name); if (sw.err) return err(sw.err);
        const tw = await fuseLookup(ctx, pb.nodeid, pb.key, pb.name);
        const pe = fuseDirWrite(S, m, pa.at) || fuseDirWrite(S, m, pb.at) || fuseSticky(S, m, pa.at, sw.at) || (!tw.err && fuseSticky(S, m, pb.at, tw.at))
          || (fuseIsDir(sw.at) && pa.nodeid !== pb.nodeid && !fuseMayAccess(S, m, sw.at, 2) ? E.ACCES : 0);   // moving a directory rewrites its ".."
        if (pe) return err(pe);
      }
      let r;
      if (flags) {
        const rb = fuseBody(16); rb.dv.setBigUint64(0, BigInt(pb.nodeid), true); rb.dv.setUint32(8, flags, true);
        r = await fcall(ctx, FUSE_OP.RENAME2, pa.nodeid, fuseCat(rb.b, fuseName(pa.name, pb.name)));
      } else {
        const rb = fuseBody(8); rb.dv.setBigUint64(0, BigInt(pb.nodeid), true);
        r = await fcall(ctx, FUSE_OP.RENAME, pa.nodeid, fuseCat(rb.b, fuseName(pa.name, pb.name)));
      }
      if (r.err) return err(r.err);
      fuseEvict(conn, pa.key); fuseEvict(conn, pb.key); conn.attrs.delete(pa.nodeid); conn.attrs.delete(pb.nodeid);
      return 0n; }
    case 'link': case 'linkat': {
      if (rofs()) return rofs();
      const w = await fuseWalk(ctx, p, false); if (w.err) return err(w.err);
      if (fuseIsDir(w.at)) return err(E.PERM);
      const pb = await fuseParent(ctx, p2); if (pb.err) return err(pb.err);
      { const ex = await fuseLookup(ctx, pb.nodeid, pb.key, pb.name); if (!ex.err) return err(E.EXIST); }
      { const pe = fuseDirWrite(S, m, pb.at); if (pe) return err(pe); }
      const lb = fuseBody(8); lb.dv.setBigUint64(0, BigInt(w.nodeid), true);
      const r = await fcall(ctx, FUSE_OP.LINK, pb.nodeid, fuseCat(lb.b, fuseName(pb.name)));
      if (r.err) return err(r.err);
      if (r.data.length >= 128) fuseNoteEntry(conn, pb.key, new DataView(r.data.buffer), 0);
      conn.attrs.delete(w.nodeid); conn.attrs.delete(pb.nodeid); return 0n; }
    case 'symlink': case 'symlinkat': {
      if (rofs()) return rofs();
      const tgt = S.cstr(a[0]);
      const pp = await fuseParent(ctx, p); if (pp.err) return err(pp.err);
      { const ex = await fuseLookup(ctx, pp.nodeid, pp.key, pp.name); if (!ex.err) return err(E.EXIST); }
      { const pe = fuseDirWrite(S, m, pp.at); if (pe) return err(pe); }
      const r = await fcall(ctx, FUSE_OP.SYMLINK, pp.nodeid, fuseName(pp.name, tgt));
      if (r.err) return err(r.err);
      if (r.data.length >= 128) fuseNoteEntry(conn, pp.key, new DataView(r.data.buffer), 0);
      conn.attrs.delete(pp.nodeid); return 0n; }
    case 'chmod': case 'fchmodat': case 'chown': case 'lchown': case 'fchownat': case 'truncate': case 'utimes': case 'utimensat': {
      if (rofs()) return rofs();
      const w = await fuseWalk(ctx, p, follow);
      if (w.redirect) return err(E.NOENT);
      if (w.err) return err(w.err);
      const set = {};
      if (name === 'chmod' || name === 'fchmodat') {
        const pe = fuseModeSet(S, m, w.at, (name === 'chmod' ? a[1] : a[2]) & 0o7777, set); if (pe) return err(pe);
      } else if (name === 'truncate') {
        if (fuseIsDir(w.at)) return err(E.ISDIR);
        if (Number(a[1]) < 0) return err(E.INVAL);
        if (m.defaultPerms && !fuseMayAccess(S, m, w.at, 2)) return err(E.ACCES);
        set.size = Number(a[1]);
      } else if (name === 'utimes' || name === 'utimensat') {
        const t = fuseTimes(S, name, name === 'utimes' ? a[1] : a[2]); if (t === null) return 0n; if (t.err) return err(t.err);
        const pe = fuseTimesOk(S, m, w.at, t); if (pe) return err(pe);
        set.atime = t.atime; set.mtime = t.mtime;
      } else {
        const pi = name === 'fchownat' ? 1 : 0;
        const pe = fuseOwnerSet(S, m, w.at, a[pi + 1] | 0, a[pi + 2] | 0, set); if (pe) return err(pe);
        if (!Object.keys(set).length) return 0n;
      }
      const e2 = await fuseSetattr(ctx, w.nodeid, set); return e2 ? err(e2) : 0n; }
    case 'statfs': {
      const w = await fuseWalk(ctx, p, true); if (w.err) return err(w.err);
      return fuseStatfs(ctx, w.nodeid, a[1]); }
  }
  return err(E.NOSYS);
}
// utimes / utimensat / futimens times -> { atime, mtime }: each 'now', 'omit' or [sec, nsec];
// null when both are UTIME_OMIT (nothing to do), { err } for a bad nanosecond count.
function fuseTimes(S, name, tp) {
  if (!tp) return { atime: 'now', mtime: 'now' };
  S.refresh();
  const tv = name === 'utimes' || name === 'futimesat';
  const rd = (o) => { const sec = Number(S.r64(o)); if (tv) return [sec, Number(S.r64(o + 8)) * 1000];
    const ns = S.tsNs(o); if (ns === 0x3fffffff) return 'now'; if (ns === 0x3ffffffe) return 'omit';
    return ns < 0 || ns > 999999999 ? null : [sec, ns]; };
  const at = rd(tp), mt = rd(tp + 16);
  if (at === null || mt === null) return { err: E.INVAL };
  if (at === 'omit' && mt === 'omit') return null;
  return { atime: at, mtime: mt };
}
// Who may set times (default_permissions; Linux's utimes rules): explicit times -- the owner
// or root (EPERM); only "now" -- also anyone with write permission (EACCES).
function fuseTimesOk(S, m, at, t) {
  if (!m.defaultPerms || S.cred.euid === 0 || at.uid === S.cred.euid) return 0;
  if (Array.isArray(t.atime) || Array.isArray(t.mtime)) return E.PERM;
  return fuseMayAccess(S, m, at, 2) ? 0 : E.ACCES;
}
// chmod (setattr_prepare): the owner or root; a non-root caller outside the group loses S_ISGID.
function fuseModeSet(S, m, at, md, set) {
  if (S.cred.euid !== 0 && at.uid !== S.cred.euid) return E.PERM;
  if (S.cred.euid !== 0 && !inGroup(S, at.gid)) md &= ~0o2000;
  set.mode = (at.mode & 0o170000) | md; return 0;
}
// chown (chown_ok / chgrp_ok): root anything, the owner its own uid and a group it is in; a
// non-directory loses S_ISUID, and S_ISGID when group-executable (sent as a mode change in
// the same SETATTR, as Linux does without handle_killpriv).
function fuseOwnerSet(S, m, at, u, g, set) {
  if (m.defaultPerms && S.cred.euid !== 0) {
    if (u !== -1 && !(at.uid === S.cred.euid && u === at.uid)) return E.PERM;
    if (g !== -1 && !(at.uid === S.cred.euid && (g === at.gid || inGroup(S, g)))) return E.PERM;
  }
  if (u !== -1) set.uid = u; if (g !== -1) set.gid = g;
  if (!fuseIsDir(at)) { let md = at.mode & 0o7777; if (md & 0o4000) md &= ~0o4000; if ((md & 0o2010) === 0o2010) md &= ~0o2000;
    if (md !== (at.mode & 0o7777)) set.mode = (at.mode & 0o170000) | md; }
  return 0;
}
async function fuseStatfs(ctx, nodeid, sp) {
  const r = await fcall(ctx, FUSE_OP.STATFS, nodeid, EMPTY_U8);
  const S = ctx.S; S.refresh(); S.u8.fill(0, sp, sp + 120);
  S.i64(sp, 0x65735546n);                      // FUSE_SUPER_MAGIC
  if (r.err === 38 || (!r.err && r.data.length < 80)) { S.i64(sp + 8, 4096n); S.i64(sp + 64, 255n); S.i64(sp + 72, 4096n); return 0n; }   // ENOSYS: Linux reports zeros
  if (r.err) return err(r.err);
  const d = new DataView(r.data.buffer);
  for (let i = 0; i < 5; i++) S.i64(sp + 16 + 8 * i, d.getBigUint64(8 * i, true));          // blocks bfree bavail files ffree
  S.i64(sp + 8, BigInt(d.getUint32(40, true))); S.i64(sp + 64, BigInt(d.getUint32(44, true)));
  S.i64(sp + 72, BigInt(d.getUint32(48, true) || d.getUint32(40, true)));
  return 0n;
}
// open/openat/creat on a FUSE path -> fd.
async function fuseOpen(ctx, p, flags, mode) {
  const S = ctx.S, m = ctx.m, conn = ctx.conn;
  const O_CREAT = 0o100, O_EXCL = 0o200, O_TRUNC = 0o1000, O_APPEND = 0o2000, O_DIRECTORY = 0o200000, O_NOFOLLOW = 0o400000;
  const ce = !!(flags & 0o2000000), acc = flags & 3;
  // the flags the daemon sees: the access mode and file status flags (no create/trunc/cloexec bits)
  const fFlags = flags & ~(O_CREAT | O_EXCL | 0o400 | 0o2000000) & ~((conn.init && (conn.init.flags & FUSE_CAP.ATOMIC_O_TRUNC)) ? 0 : O_TRUNC);
  let w = await fuseWalk(ctx, p, !(flags & O_NOFOLLOW) && !((flags & O_CREAT) && (flags & O_EXCL)));
  if (w.redirect) return fuseLegacy(ctx, () => S.openAt(w.redirect, flags, mode));
  if (!w.err && (flags & O_CREAT) && (flags & O_EXCL)) return err(E.EXIST);
  if (!w.err && fuseIsLnk(w.at)) return err(EN.LOOP);   // O_NOFOLLOW on a symlink
  let fh, openFlags = 0, nodeid, key;
  if (w.err) {
    if (w.err !== E.NOENT || !(flags & O_CREAT) || w.parent === undefined) return err(w.err);
    if (m.defaultPerms) { const pa = await fuseGetattr(ctx, w.parent); if (pa.err) return err(pa.err); const pe = fuseDirWrite(S, m, pa.at); if (pe) return err(pe); }
    if (m.ro) return err(30);
    const cmode = (0o100000 | ((mode ?? 0o666) & 0o7777 & ~S.umask)) >>> 0;
    if (!conn.noCreate) {
      const cb = fuseBody(16); cb.dv.setUint32(0, (fFlags | (flags & (O_CREAT | O_EXCL))) >>> 0, true);   /* CREATE keeps O_CREAT/O_EXCL, as Linux sends them (libfuse passthrough open()s with them) */ cb.dv.setUint32(4, cmode, true); cb.dv.setUint32(8, S.umask, true);
      const r = await fcall(ctx, FUSE_OP.CREATE, w.parent, fuseCat(cb.b, fuseName(w.name)));
      if (r.err === 38) conn.noCreate = true;
      else if (r.err) return err(r.err);
      else {
        if (r.data.length < 144) return err(E.IO);
        const d = new DataView(r.data.buffer);
        nodeid = fuseNoteEntry(conn, w.key, d, 0); key = w.key;
        fh = Number(d.getBigUint64(128, true)); openFlags = d.getUint32(136, true);
        conn.attrs.delete(w.parent);
      }
    }
    if (nodeid === undefined) {                 // no CREATE: MKNOD + OPEN, as Linux falls back
      const mb = fuseBody(16); mb.dv.setUint32(0, cmode, true); mb.dv.setUint32(8, S.umask, true);
      const r = await fcall(ctx, FUSE_OP.MKNOD, w.parent, fuseCat(mb.b, fuseName(w.name)));
      if (r.err) return err(r.err);
      if (r.data.length < 128) return err(E.IO);
      nodeid = fuseNoteEntry(conn, w.key, new DataView(r.data.buffer), 0); key = w.key;
      conn.attrs.delete(w.parent);
    }
  } else { nodeid = w.nodeid; key = w.key; }
  const at = w.at || (await fuseGetattr(ctx, nodeid)).at || { mode: 0o100644 };
  const isDir = fuseIsDir(at);
  if (isDir && (acc || (flags & O_TRUNC))) return err(E.ISDIR);
  if (!isDir && (flags & O_DIRECTORY)) return err(E.NOTDIR);
  if (m.ro && (acc || (flags & O_TRUNC))) return err(30);
  if (m.defaultPerms && !w.err && !fuseMayAccess(S, m, at, (acc !== 1 ? 4 : 0) | (acc !== 0 || (flags & O_TRUNC) ? 2 : 0))) return err(E.ACCES);
  // Special files are the kernel's, not the daemon's (Linux init_special_inode / may_open):
  // a FIFO is a pipe kept here, a device on a nodev mount is EACCES (else no driver: ENXIO),
  // a socket node ENXIO.
  { const fmt = at.mode & 0o170000;
    if (fmt === 0o020000 || fmt === 0o060000) return err(/(^|,)nodev(,|$)/.test(m.opts) ? E.ACCES : E.NXIO);
    if (fmt === 0o140000) return err(E.NXIO);
    if (fmt === 0o010000) {
      const k = conn.id + ':' + nodeid; let fnode = fuseFifos.get(k); if (!fnode) fuseFifos.set(k, fnode = { fnode: { pipe: null } });
      if (acc === 1 && (flags & 0o4000) && !(fnode.fnode.pipe && fnode.fnode.pipe.readers > 0)) return err(E.NXIO);
      const g = S.allocFd(); S.fds.set(g, { ...fifoOpen(fnode, acc), cloexec: ce, nonblock: !!(flags & 0o4000) }); return BigInt(g);
    } }
  if (fh === undefined && hostRead && m.path === hostRead.mount && !isDir && acc === 0 && !(flags & (O_TRUNC | O_CREAT)) && (at.mode & 0o170000) === 0o100000 && at.size > 0 && key) {
    const b = await hostReadAsk(key, at); ctx.back();
    if (b && b.length === at.size) {
      const f = fuseOpenFile(ctx, nodeid, key, 0, fFlags, false, 0); f.host = b;
      const g = S.allocFd();
      S.fds.set(g, { path: p, fuse: f, dir: false, off: { v: 0 }, append: !!(flags & O_APPEND), cloexec: ce, acc, nonblock: !!(flags & 0o4000) });
      return BigInt(g);
    }
  }
  if (fh === undefined) {
    const ob = fuseBody(8); ob.dv.setUint32(0, isDir ? (flags & ~(O_CREAT | O_EXCL | O_TRUNC | 0o2000000)) >>> 0 : fFlags >>> 0, true);
    const r = await fcall(ctx, isDir ? FUSE_OP.OPENDIR : FUSE_OP.OPEN, nodeid, ob.b);
    if (r.err) return err(r.err);
    if (r.data.length >= 16) { const d = new DataView(r.data.buffer); fh = Number(d.getBigUint64(0, true)); openFlags = d.getUint32(8, true); } else fh = 0;
  }
  const f = fuseOpenFile(ctx, nodeid, key, fh, isDir ? flags : fFlags, isDir, openFlags);
  if ((flags & O_TRUNC) && !isDir && !(conn.init && (conn.init.flags & FUSE_CAP.ATOMIC_O_TRUNC))) {
    const e2 = await fuseSetattr(ctx, nodeid, { size: 0, fh });
    if (e2) { fuseRelease(f, S); return err(e2); }
  }
  if ((flags & O_TRUNC) || (flags & O_CREAT)) conn.attrs.delete(nodeid);
  const g = S.allocFd();
  S.fds.set(g, { path: p, fuse: f, dir: isDir, off: { v: 0 }, append: !!(flags & O_APPEND), cloexec: ce, acc, nonblock: !!(flags & 0o4000) });
  return BigInt(g);
}
// Syscalls on an fd of a FUSE file or directory.
async function fuseFdSys(S, name, a, h) {
  const f = h.fuse, ctx = fuseCtx(S, f.m), conn = f.conn;
  if (name === 'close') {
    S.fds.delete(a[0]); S.dirState.delete(a[0]);
    if (--f.refs > 0) {                         // another fd still refers to it: FLUSH only (Linux flushes on every close)
      if (!f.dir && !conn.dead && !conn.noFlush) fuseFlush(ctx, f);
      return 0n; }
    let fe = 0;
    if (!f.dir && !conn.dead && !conn.noFlush) fe = await fuseFlush(ctx, f);
    f.flushed = true;
    fuseRelease(f, S);                          // RELEASE is not waited for (Linux neither)
    return fe ? err(fe) : 0n;
  }
  if (conn.dead) return err(conn.deadErr);
  switch (name) {
    case 'read': case 'pread64': case 'pread': {
      if (f.dir) return err(E.ISDIR);
      if (h.acc === 1) return err(E.BADF);
      const pos = name === 'read' ? h.off.v : Number(a[3]);
      const b = await fuseReadAt(ctx, f, pos, a[2] >>> 0); if (typeof b === 'number') return err(b);
      S.wbytes(a[1], b); if (name === 'read') h.off.v += b.length; return BigInt(b.length); }
    case 'readv': case 'preadv': case 'preadv2': {
      if (f.dir) return err(E.ISDIR);
      if (h.acc === 1) return err(E.BADF);
      const iov = []; let total = 0;
      for (let i = 0; i < a[2]; i++) { const ip = S.r32(a[1] + i * 8), l = S.r32(a[1] + i * 8 + 4); if (l) { iov.push([ip, l]); total += l; } }
      const pos = name === 'readv' ? h.off.v : Number(a[3]);
      const b = await fuseReadAt(ctx, f, pos, total); if (typeof b === 'number') return err(b);
      let done = 0; for (const [ip, l] of iov) { if (done >= b.length) break; const k = Math.min(l, b.length - done); S.wbytes(ip, b.subarray(done, done + k)); done += k; }
      if (name === 'readv') h.off.v += b.length; return BigInt(b.length); }
    case 'write': case 'pwrite64': case 'pwrite': case 'writev': case 'pwritev': case 'pwritev2': {
      if (f.dir) return err(E.ISDIR);
      if (h.acc === 0) return err(E.BADF);
      S.refresh();
      let bytes;
      if (name === 'write' || name === 'pwrite64' || name === 'pwrite') { if ((a[2] | 0) < 0) return err(E.INVAL); bytes = S.u8.slice(a[1], a[1] + (a[2] >>> 0)); }
      else { const parts = []; for (let i = 0; i < a[2]; i++) { const ip = S.r32(a[1] + i * 8), l = S.r32(a[1] + i * 8 + 4); if (l) parts.push(S.u8.slice(ip, ip + l)); } bytes = concatU8(parts); }
      const positional = name !== 'write' && name !== 'writev';
      let pos = positional ? Number(a[3]) : h.off.v;
      if (h.append && !positional) { conn.attrs.delete(f.nodeid); const ga = await fuseGetattr(ctx, f.nodeid, f.fh); if (ga.err) return err(ga.err); pos = ga.at.size; }
      if (!bytes.length) return 0n;
      if (S.cred.euid !== 0) {   // a non-root write drops S_ISUID / S_ISGID (Linux, without handle_killpriv: a SETATTR of the mode)
        const ga = await fuseGetattr(ctx, f.nodeid); if (!ga.err) { const md = ga.at.mode; let k = md;
          if (k & 0o4000) k &= ~0o4000; if ((k & 0o2010) === 0o2010) k &= ~0o2000;
          if (k !== md) { const e2 = await fuseSetattr(ctx, f.nodeid, { mode: k, fh: f.fh }); if (e2) return err(e2); } } }
      const w = await fuseWriteAt(ctx, f, pos, bytes); if (w < 0) return err(-w);
      if (!positional) h.off.v = pos + w; return BigInt(w); }
    case 'lseek': {
      const o = h.off, wh = a[2] | 0;
      let base;
      if (wh === 0) base = 0; else if (wh === 1) base = o.v;
      else if (wh === 2) { conn.attrs.delete(f.nodeid); const ga = await fuseGetattr(ctx, f.nodeid, f.host ? undefined : f.fh); if (ga.err) return err(ga.err); base = ga.at.size; }
      else return err(E.INVAL);
      const nv = base + Number(a[1]); if (nv < 0) return err(E.INVAL);
      o.v = nv; if (f.dir && wh === 0 && nv === 0) S.dirState.delete(a[0]);   // rewinddir
      return BigInt(nv); }
    case 'fstat': {
      const ga = await fuseGetattr(ctx, f.nodeid, f.dir || f.host ? undefined : f.fh); if (ga.err) return err(ga.err);
      S.putStat(a[1], fuseStatObj(f.m, ga.at)); return 0n; }
    case 'fstatfs': return fuseStatfs(ctx, f.nodeid, a[1]);
    case 'fchdir': { if (!f.dir) return err(E.NOTDIR); S.cwd.p = h.path; return 0n; }
    case 'fsync': case 'fdatasync': {
      if (f.host || (f.dir ? conn.noFsyncDir : conn.noFsync)) return 0n;
      const fb = fuseBody(16); fb.dv.setBigUint64(0, BigInt(f.fh), true); fb.dv.setUint32(8, name === 'fdatasync' ? 1 : 0, true);
      const r = await fcall(ctx, f.dir ? FUSE_OP.FSYNCDIR : FUSE_OP.FSYNC, f.nodeid, fb.b);
      if (r.err === 38) { if (f.dir) conn.noFsyncDir = true; else conn.noFsync = true; return 0n; }
      return r.err ? err(r.err) : 0n; }
    case 'ftruncate': {
      if (f.dir) return err(E.ISDIR);
      if (h.acc === 0) return err(E.INVAL);
      const e2 = await fuseSetattr(ctx, f.nodeid, { size: Number(a[1]), fh: f.fh }); return e2 ? err(e2) : 0n; }
    case 'fallocate': return err(EN.NOTSUP);
    case 'fchmod': {
      const ga = await fuseGetattr(ctx, f.nodeid); if (ga.err) return err(ga.err);
      const set = {}; const pe = fuseModeSet(S, f.m, ga.at, a[1] & 0o7777, set); if (pe) return err(pe);
      const e2 = await fuseSetattr(ctx, f.nodeid, set); return e2 ? err(e2) : 0n; }
    case 'fchown': {
      const ga = await fuseGetattr(ctx, f.nodeid); if (ga.err) return err(ga.err);
      const set = {}; const pe = fuseOwnerSet(S, f.m, ga.at, a[1] | 0, a[2] | 0, set); if (pe) return err(pe);
      if (!Object.keys(set).length) return 0n;
      const e2 = await fuseSetattr(ctx, f.nodeid, set); return e2 ? err(e2) : 0n; }
    case 'futimens': {
      const t = fuseTimes(S, 'utimensat', a[2]); if (t === null) return 0n; if (t.err) return err(t.err);
      const ga = await fuseGetattr(ctx, f.nodeid); if (ga.err) return err(ga.err);
      const pe = fuseTimesOk(S, f.m, ga.at, t); if (pe) return err(pe);
      const set = { atime: t.atime, mtime: t.mtime }; if (!f.dir && !f.host) set.fh = f.fh;
      const e2 = await fuseSetattr(ctx, f.nodeid, set); return e2 ? err(e2) : 0n; }
    case 'mmap': {                              // a private copy of the range (no shared mappings of FUSE files)
      if (f.dir) return err(E.ACCES);
      const len = a[1] >>> 0, base = S.mmapAlloc(len);
      if (base < 0) return BigInt(base);
      const b = await fuseReadAt(ctx, f, Number(a[5]), len); if (typeof b === 'number') return err(b);
      S.wbytes(base, b); return BigInt(base); }
    case 'getdents64': return fuseGetdents(ctx, h, a);
  }
  return err(E.NOSYS);
}
async function fuseFlush(ctx, f) {
  if (f.host) return 0;
  const fb = fuseBody(24); fb.dv.setBigUint64(0, BigInt(f.fh), true);
  const r = await fcall(ctx, FUSE_OP.FLUSH, f.nodeid, fb.b);
  if (r.err === 38) { ctx.conn.noFlush = true; return 0; }
  return r.err || 0;
}
// getdents64 on a FUSE directory: the whole listing is read on the first call (READDIRPLUS,
// which also primes the name and attribute caches, or READDIR), then handed out in pieces.
async function fuseGetdents(ctx, h, a) {
  const S = ctx.S, f = h.fuse, conn = ctx.conn;
  if (!f.dir) return err(E.NOTDIR);
  let st = S.dirState.get(a[0]);
  if (!st) {
    const ents = []; let off = 0;
    for (;;) {
      const plus = !conn.noPlus;
      const rb = fuseBody(40); rb.dv.setBigUint64(0, BigInt(f.fh), true); rb.dv.setBigUint64(8, BigInt(off), true); rb.dv.setUint32(16, 65536, true);
      const r = await fcall(ctx, plus ? FUSE_OP.READDIRPLUS : FUSE_OP.READDIR, f.nodeid, rb.b);
      if (r.err === 38 && plus) { conn.noPlus = true; continue; }
      if (r.err) { if (!ents.length) return err(r.err); break; }
      if (!r.data.length) break;
      const d = new DataView(r.data.buffer); let q = 0, last = off;
      while (q + (plus ? 152 : 24) <= r.data.length) {
        const eo = q; if (plus) q += 128;
        const ino = d.getBigUint64(q, true), doff = Number(d.getBigUint64(q + 8, true)), nl = d.getUint32(q + 16, true), type = d.getUint32(q + 20, true);
        if (q + 24 + nl > r.data.length) break;
        const nm = td.decode(r.data.subarray(q + 24, q + 24 + nl));
        if (plus && nm !== '.' && nm !== '..' && d.getBigUint64(eo, true) !== 0n) fuseNoteEntry(conn, f.key ? f.key + '/' + nm : nm, d, eo);
        ents.push({ nm, ino, type }); last = doff;
        q += (24 + nl + 7) & ~7;
      }
      if (last === off) break;                  // no progress: the daemon has nothing more
      off = last;
      if (ents.length > 1000000) break;
    }
    if (!ents.some((e) => e.nm === '.')) ents.unshift({ nm: '.', ino: 1n, type: 4 }, { nm: '..', ino: 1n, type: 4 });
    st = { ents, pos: 0 }; S.dirState.set(a[0], st);
  }
  let off = 0;
  S.refresh();
  while (st.pos < st.ents.length) {
    const e = st.ents[st.pos], nb = te.encode(e.nm), reclen = (19 + nb.length + 1 + 7) & ~7;
    if (off + reclen > a[2]) break;
    S.i64(a[1] + off, e.ino || 1n); S.i64(a[1] + off + 8, BigInt(st.pos + 1));
    S.refresh(); S.dv.setUint16(a[1] + off + 16, reclen, true); S.u8[a[1] + off + 18] = e.type || 0;
    S.wbytes(a[1] + off + 19, nb); S.u8[a[1] + off + 19 + nb.length] = 0;
    off += reclen; st.pos++;
  }
  if (!off && st.pos < st.ents.length) return err(E.INVAL);   // buffer too small for the next entry
  return BigInt(off);
}
// unlink / rmdir on a resolved path (the bodies of the syscalls; unlinkat shares them).
function unlinkPath(S, p) {
  if (isProcPath(p)) return err(E.ACCES);
  // Linux: unlink() of a directory is EISDIR, not ENOENT (Python's os.remove, Git's
  // remove-or-rmdir fallbacks all branch on it).
  // (Linux's may_delete order: the name must exist, then write+search on its directory, the
  // sticky rule, and only then EISDIR.)
  opfsFault(p); if (!files.has(p) && !dirs.has(p)) return err(E.NOENT);
  { const pe = mayDeleteIn(S, parentOf(p), nodeAt(p)); if (pe) return err(pe); }
  if (!files.has(p)) return err(E.ISDIR);
  if (protectedDelete(S, p)) return err(E.PERM);
  const f = files.get(p);
  // Its last name goes while a process has it open: POSIX keeps the file until the last close,
  // and the open fds still read and write it (pjdfstest unlink/14; a temp file unlinked at once).
  // The store copy is deleted now, so its bytes move into this kernel's RAM first, where those
  // fds find them (the same file object). (Past ORPHAN_MAX the fds get errors, as before.)
  let orphan = null, bigOrphan = false;
  if (f.br !== undefined && !f.pendingFrom && !(f.nlinkRef && f.nlinkRef.n > 1) && opfsFileInUse(f)) {
    const omax = +((S.env || []).find((x) => x.startsWith('WALIOS_ORPHAN_MAX=')) || '').slice(18) || ORPHAN_MAX;   // (tests lower it)
    if (f.size > omax) bigOrphan = !!opfsHandle(f);   // too big for RAM: parked in the store instead (below); needs its open id
    else { const b = fileRead(f, 0, f.size); if (!fileIoError && b.length === f.size) orphan = b.slice(); }
  }
  linkDrop(f);   // one name fewer (st_nlink; its last name: open fds see 0); the inode's ctime moves
  if (f.pendingFrom) {                       // a pending link alias: never stored, nothing to delete
    const pl = pendingLinks.get(p); if (pl) { clearTimeout(pl.timer); pendingLinks.delete(p); }
    rmEntry(p); return 0n;
  }
  if (f.br !== undefined && pendingLinks.size) {
    // The source of pending links goes: the store file is RENAMED to the first new name
    // (git's link-then-unlink of every object) instead of copied and deleted.
    const heirs = [...pendingLinks].filter(([, pl]) => pl.src === f);
    if (heirs.length && !opfsFileInUse(f)) {
      const [pb0, pl0] = heirs[0], fa = files.get(pb0);
      if (f.brId) { try { initOpfs().call(OFS.CLOSE, f.brId, 0, 0, null); } catch (_) {} f.brId = 0; if (f.brRel) { clearTimeout(f.brRel); f.brRel = 0; } }
      const r = opfsPathOp(OFS.RENAME, f.br, opfsRel(pb0));
      if (r >= 0 && fa) {
        clearTimeout(pl0.timer); pendingLinks.delete(pb0); delete fa.pendingFrom;
        for (const [pbx, plx] of heirs.slice(1)) { plx.src = fa; const fx = files.get(pbx); if (fx) fx.pendingFrom = fa; }
        rmEntry(p); return 0n;
      }
    }
    if (heirs.length) linkFlushFrom(f);      // otherwise: copies first, then the ordinary unlink
  }
  if (bigOrphan && orphanPark(f)) { rmEntry(p); return 0n; }
  if (f.br !== undefined) { const r = opfsPathOp(OFS.UNLINK, f.br); if (r < 0) return BigInt(r); f.brId = 0; }
  if (orphan) {                              // a RAM file from here on, same inode number
    f.pino = inoOf(f); delete f.br; f.data = orphan; f.wb = null; f.wbErr = 0; delete f.wbOk; delete f.opfsM;
    if (f.brRel) { clearTimeout(f.brRel); f.brRel = 0; }
  }
  rmEntry(p); return 0n;
}
const ORPHAN_MAX = 256 << 20;
// An unlinked file still open and too big to hold in RAM: its store file moves (by handle: the
// open ids follow a rename) into ORPHAN_DIR at the mount's root, which this kernel never lists
// (opfsLoadDir) and the app's sync keeps local-only (dropbox.js isLocalOnlyRel); the last close
// deletes it (opfsMaybeRelease). One a dead kernel left behind is swept after a day.
const ORPHAN_DIR = '.walios-unlinked', ORPHAN_SWEEP_MS = 86400000;
const kernelTag = Math.random().toString(36).slice(2, 8);
let orphanSeq = 0, orphanSwept = false;
function orphanPark(f) {
  opfsPathOp(OFS.MKDIR, ORPHAN_DIR);   // (exists already: fine)
  const rel = ORPHAN_DIR + '/' + Date.now().toString(36) + '-' + kernelTag + '-' + (++orphanSeq);
  if (opfsPathOp(OFS.RENAME, f.br, rel) < 0) return false;
  f.pino = inoOf(f); f.br = rel; f.orphanRel = rel;
  if (!orphanSwept) {                // off this syscall (a listing can make it wait), once per kernel
    orphanSwept = true;
    setTimeout(() => { try { orphanSweep(); } catch (_) {} }, 0);
  }
  return true;
}
function orphanSweep() {             // leftovers of kernels that died with the file still open
  const br = initOpfs(); if (!br) return;
  const pb = te.encode(ORPHAN_DIR), r = br.call(OFS.READDIR, pb.length, 0, 0, pb);
  if (r.res <= 0) return;
  const now = Date.now();
  for (const e of JSON.parse(td.decode(r.data.slice(0, r.res)))) {
    if (e.d || !(now - (e.m || now) > ORPHAN_SWEEP_MS)) continue;
    opfsPathOp(OFS.UNLINK, ORPHAN_DIR + '/' + e.n);
  }
}
function rmdirPath(S, p) {
  if (isProcPath(p)) return err(E.ACCES);
  opfsFault(p); if (!dirs.has(p) && !files.has(p)) return err(E.NOENT);
  { const pe = mayDeleteIn(S, parentOf(p), nodeAt(p)); if (pe) return err(pe); }
  if (!dirs.has(p)) return err(E.NOTDIR);
  if (p === '/' || (mountOf(p) || {}).path === p) return err(E2.BUSY);   // a mount point
  if (protectedDelete(S, p)) return err(E.PERM);
  if (dirs.get(p).size) return err(E.NOTEMPTY);
  if (inOpfs(p) && !isOpfsTop(p)) { const r = opfsPathOp(OFS.RMDIR, opfsRel(p)); if (r < 0 && r !== -E.NOENT) return BigInt(r); }
  rmEntry(p); return 0n;
}
// ================= Linux path and permission semantics (RAM filesystem) =================
// What path resolution owes every path syscall before the syscall's own work, in Linux's
// order (pjdfstest checks each): EFAULT for a path outside the process's memory, ENOENT for
// "", ENAMETOOLONG for a path of PATH_MAX (4096) bytes or more or a component longer than
// NAME_MAX (255), then a walk of the components: EACCES where a directory denies search (x)
// to a non-root caller, ENOTDIR where a non-directory is used as one, ELOOP after 40
// symlinks (Linux's MAXSYMLINKS; follow() below gave up silently after 8). The walk only
// ANSWERS errors it is sure of: a missing name, /proc, /dev and FUSE mounts (the daemon or
// fuseWalk checks there) are left to the syscall. The OPFS workspace is listed as it walks.
const PATH_MAX = 4096, NAME_MAX = 255, MAXSYMLINKS = 40;
const E2 = { FAULT: 14, BUSY: 16, MLINK: 31, NAMETOOLONG: 36, LOOP: 40, TXTBSY: 26, FBIG: 27, ROFS: 30 };
// A directory's owner and permission bits (RAM and OPFS directories keep them in side maps).
// stat(2) of a RAM / OPFS directory: st_nlink = 2 + its subdirectories (".", its name in the
// parent, and each child's ".."), as Linux filesystems count.
const nlinkC = new Map(); let nlinkGen = -1;
function dirStatObj(p) {
  if (!dirMtimes.has(p)) dirTouch(p);
  const a = dirAttr(p);
  // nlink = 2 + subdirectories: a walk over every entry (git stats its big .git/objects), so kept
  // while nsGen stands still -- a directory is only made or removed through dirs.set/delete, which move it
  let n = nlinkC.get(p);
  if (n === undefined || nlinkGen !== nsGen) {
    if (nlinkGen !== nsGen) { nlinkC.clear(); nlinkGen = nsGen; }
    const kids = dirs.get(p); n = 2;
    if (kids) for (const k of kids) if (dirs.has(p === '/' ? '/' + k : p + '/' + k)) n++;
    if (nlinkC.size < 4096) nlinkC.set(p, n);
  }
  const x = dirExact.get(p);
  return { size: 4096, mode: a.mode, ino: inoOf(p), uid: a.uid, gid: a.gid, nlink: n, mtimeMs: dirMtimes.get(p), ctimeMs: dirCtimes.get(p),
           atimeMs: dirAtimes.get(p), atimeX: x && x[0], mtimeX: x && x[1] };
}
function fileTimes(f) {
  const x = f.timesX && f.timesX.m === f.mtimeMs ? f.timesX : null;
  return { mtimeMs: f.mtimeMs, atimeMs: f.atimeMs, ctimeMs: f.ctimeMs, atimeX: x && f.atimeMs === x.a ? x.ax : undefined, mtimeX: x ? x.mx : undefined };
}
function fileStatObj(f) {
  const x = f.timesX && f.timesX.m === f.mtimeMs ? f.timesX : null;   // (fileTimes inline: no spread)
  return { mtimeMs: f.mtimeMs, atimeMs: f.atimeMs, ctimeMs: f.ctimeMs, atimeX: x && f.atimeMs === x.a ? x.ax : undefined, mtimeX: x ? x.mx : undefined, size: f.fnode || f.dev !== undefined || f.sock ? 0 : f.size, mode: f.mode, uid: f.uid ?? 0, gid: f.gid ?? 0, ino: inoOf(f),
           nlink: f.unlinked ? 0 : f.nlinkRef ? f.nlinkRef.n : 1, rdev: f.rdev || 0 };
}
// anyone may create files in these, as on Linux (a server that drops root: PostgreSQL's shared memory)
const OPEN_DIRS = new Set(['/tmp', '/var/tmp', '/dev/shm']);
function dirAttr(p) { const ow = dirOwners.get(p); return { uid: ow ? ow.uid : 0, gid: ow ? ow.gid : 0, mode: 0o040000 | (dirModes.has(p) ? dirModes.get(p) : OPEN_DIRS.has(p) ? 0o1777 : 0o755) }; }
// rwx for this process (want: r4 w2 x1). Root passes r/w always and x on a directory; x on
// a file needs some x bit (Linux's CAP_DAC_OVERRIDE rule).
function credMay(S, o, want) {
  if (S.cred.euid === 0) return !(want & 1) || (o.mode & 0o170000) === 0o040000 || !!(o.mode & 0o111);
  const g = S.cred.groups || [];
  const cls = o.uid === S.cred.euid ? 6 : (o.gid === S.cred.egid || g.includes(o.gid)) ? 3 : 0;
  return !(want & ~((o.mode >> cls) & 7));
}
// ---- inodes at a resolved path (RAM files, RAM/OPFS directories) ----
// the last component as written ("a/b/." -> "."), before normalizing drops it
const lastComp = (raw) => { const q = raw.split('/').filter(Boolean); return q.length ? q[q.length - 1] : ''; };
const parentOf = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);
function nodeAt(p) {
  if (dirs.has(p)) return { dir: p, ...dirAttr(p) };
  const f = files.get(p);
  return f ? { f, uid: f.uid ?? 0, gid: f.gid ?? 0, mode: f.mode } : null;
}
function nodeTouchC(n) { if (n.dir !== undefined) dirTouchC(n.dir); else linkCtime(n.f); }
function nodeSetMode(n, bits) {
  if (n.dir !== undefined) dirSetMode(n.dir, bits);
  else for (const g of linkPeers(n.f)) { g.mode = (g.mode & ~0o7777) | (bits & 0o7777); opfsSaveMode(g); }
  n.mode = (n.mode & ~0o7777) | (bits & 0o7777); nodeTouchC(n);
}
function nodeSetOwner(n, uid, gid) {
  if (n.dir !== undefined) { if (uid === 0 && gid === 0) dirOwners.delete(n.dir); else dirOwners.set(n.dir, { uid, gid }); opfsSaveOwner(n.dir, uid, gid); }
  else for (const g of linkPeers(n.f)) { g.uid = uid; g.gid = gid; if (g.br !== undefined) opfsSaveOwner(fileAbs(g), uid, gid); }
  n.uid = uid; n.gid = gid; nodeTouchC(n);
}
const inGroup = (S, g) => g === S.cred.egid || (S.cred.groups || []).includes(g);
// Linux may_create / may_delete for a non-root caller: write and search on the directory;
// with its sticky bit only the owner of the entry or of the directory may remove or replace
// it. -> errno or 0. (Root: always allowed. /root directories too: their owners are kept
// by the bridge, see opfsSaveOwner; the workspace root itself is root's 0755.)
function mayCreateIn(S, par) {
  if (S.cred.euid === 0 || !dirs.has(par)) return 0;
  return credMay(S, dirAttr(par), 3) ? 0 : E.ACCES;
}
function mayDeleteIn(S, par, n) {
  const e = mayCreateIn(S, par); if (e) return e;
  if (S.cred.euid === 0 || !dirs.has(par)) return 0;
  const d = dirAttr(par);
  if ((d.mode & 0o1000) && n && n.uid !== S.cred.euid && d.uid !== S.cred.euid) return E.PERM;
  return 0;
}
// Owner of a new inode in par: the caller's euid, and the directory's group when it is
// setgid (BSD group semantics; a new subdirectory inherits the setgid bit too).
// A FIFO, device node or socket: an in-memory node wherever it lives (OPFS stores only bytes),
// so on /root too it is renamed and linked as the same node, never copied into the store.
const isSpecialNode = (f) => !!(f && (f.fnode || f.dev !== undefined || f.sock));
function newOwner(S, par) {
  const d = dirs.has(par) ? dirAttr(par) : null;
  return (d && (d.mode & 0o2000)) ? { uid: S.cred.euid, gid: d.gid, sgid: true } : { uid: S.cred.euid, gid: S.cred.egid, sgid: false };
}
// The largest file ext4 holds with 4 KiB blocks (16 TiB - 4 KiB): EFBIG past it, as there.
const MAX_FILE_SIZE = 2 ** 44 - 4096;
function modeChange(S, n, md) {
  if (S.cred.euid !== 0 && n.uid !== S.cred.euid) return err(E.PERM);
  let bits = md & 0o7777;
  if (S.cred.euid !== 0 && !inGroup(S, n.gid)) bits &= ~0o2000;
  if (n.f && n.f.sym !== undefined) return 0n;   // (a symlink's own mode never changes on Linux)
  nodeSetMode(n, bits); return 0n;
}
function ownerChange(S, n, u, g) {
  if (S.cred.euid !== 0) {
    if (u !== -1 && !(n.uid === S.cred.euid && u === n.uid)) return err(E.PERM);
    if (g !== -1 && !(n.uid === S.cred.euid && (g === n.gid || inGroup(S, g)))) return err(E.PERM);
  }
  nodeSetOwner(n, u !== -1 ? u : n.uid, g !== -1 ? g : n.gid);
  if (n.dir === undefined && n.f.sym === undefined) {
    let m = n.f.mode;
    if (m & 0o4000) m &= ~0o4000;
    if ((m & 0o2010) === 0o2010) m &= ~0o2000;
    if (m !== n.f.mode) for (const g of linkPeers(n.f)) { g.mode = m; opfsSaveMode(g); }
  }
  return 0n;
}
// A write by a caller without CAP_FSETID (non-root) drops S_ISUID, and S_ISGID when the
// file is group-executable (Linux file_remove_privs): a setuid program edited by someone
// else stops being one.
// atime as Linux's default "relatime": a read moves it when it is not newer than the mtime or
// the ctime, or is a day old (atime used to move only by utimensat, as on a noatime mount).
function relatime(f) {
  const now = Date.now(), at = f.atimeMs ?? f.mtimeMs ?? 0;
  if (at <= (f.mtimeMs ?? 0) || at <= (f.ctimeMs ?? 0) || now - at >= 86400000) f.atimeMs = now;
}
function relatimeDir(p) {
  const now = Date.now(), at = dirAtimes.get(p) ?? dirMtimes.get(p) ?? 0;
  if (at <= (dirMtimes.get(p) ?? 0) || at <= (dirCtimes.get(p) ?? 0) || now - at >= 86400000) {
    dirAtimes.set(p, now); const x = dirExact.get(p); if (x && x[0]) dirExact.set(p, [undefined, x[1]]); }
}
function killPriv(f) {
  let m = f.mode; if (m & 0o4000) m &= ~0o4000; if ((m & 0o2010) === 0o2010) m &= ~0o2000;
  if (m !== f.mode) { for (const g of linkPeers(f)) { g.mode = m; opfsSaveMode(g); } linkCtime(f); }
}
function truncFile(f, n) {
  f.dv = (f.dv | 0) + 1; if (f.dsk) dskDirty++; f.dskAO = false;
  if (n < 0) return err(E.INVAL);
  if (n > MAX_FILE_SIZE) return err(E2.FBIG);
  if (f.fnode || f.dev || f.sock) return err(E.INVAL);
  if (f.br !== undefined) { const id = opfsHandle(f, true); if (id) initOpfs().call(OFS.TRUNC, id, n, 0, null); f.ownWrite = true;
    linkMirror(f, (g, gid) => { initOpfs().call(OFS.TRUNC, gid, n, 0, null); g.size = n; g.mtimeMs = g.ctimeMs = Date.now(); g.ownWrite = true; }); }
  else if (f.lzOut) dskLzTrunc(f, n);
  else if (f.pages) sparseTrunc(f, n);
  else if (f.data && n < f.size) f.data.fill(0, n, Math.min(f.size, f.data.length));
  f.mtimeMs = f.ctimeMs = Date.now();
  if (f.sm) smTrunc(f, n);
  f.size = n; return 0n;
}
// ---- AF_UNIX sockets (stream), served inside this kernel ----
// bind() makes the socket's inode (S_IFSOCK, mode 0777 & ~umask) at its path -- EADDRINUSE
// when the name exists -- or names it in the abstract namespace (sun_path[0] = 0); listen()
// hangs a backlog on the inode, connect() finds it by path (write permission on it needed)
// and the two ends are a socketpair, exactly as loopback TCP (localListeners) is served.
const unixAbstract = new Map();       // abstract name -> socket node { sockL }
const fuseFifos = new Map();          // "<FUSE connection>:<nodeid>" -> the pipe behind a FIFO on a FUSE mount
const unixFuse = new Map();           // "<FUSE connection>:<nodeid>" -> socket node, for sockets on a FUSE mount
function unixPath(S, sa, len) {
  S.refresh(); if (len < 2 || S.dv.getUint16(sa, true) !== 1) return { e: E.INVAL };
  const n = Math.min(len - 2, 108); const b = S.u8.slice(sa + 2, sa + 2 + n);
  if (n > 0 && b[0] === 0) return { abs: td.decode(b.subarray(1)) };
  const z = b.indexOf(0); const path = td.decode(z >= 0 ? b.subarray(0, z) : b);
  if (!path) return { e: E.INVAL };
  return { path };
}
function unixBind(S, h, sa, len) {
  if (h.sock.unixNode) return err(E.INVAL);
  const u = unixPath(S, sa, len); if (u.e) return err(u.e);
  if (u.abs !== undefined) { if (unixAbstract.has(u.abs)) return err(E.ADDRINUSE); const node = { sockL: null }; unixAbstract.set(u.abs, node); h.sock.unixNode = node; h.sock.unixName = '\0' + u.abs; return 0n; }
  { const pe = pathCheck(S, -100, u.path, false); if (pe) return err(pe); }
  const p = S.atPath(-100, u.path), par = parentOf(p);
  if (fuseLive) { const m = mountOf(p); if (m && m.type === 'fuse') return (async () => {   // on a FUSE mount: the daemon makes the inode
    const r = await fusePathSys(S, 'mknodat', Object.assign([0, 0, 0o140777, 0], { wantNode: true }), m, p, undefined, false);
    if (typeof r === 'bigint') return r === err(E.EXIST) ? err(E.ADDRINUSE) : r;
    const node = { sockL: null }; unixFuse.set(m.conn.id + ':' + r.nodeid, node); h.sock.unixNode = node; h.sock.unixName = u.path; return 0n; })(); }
  opfsFault(par); opfsFault(p);
  if (!dirs.has(par)) return err(files.has(par) ? E.NOTDIR : E.NOENT);
  if (files.has(p) || dirs.has(p)) return err(E.ADDRINUSE);
  { const pe = mayCreateIn(S, par); if (pe) return err(pe); }
  addFile(p, new Uint8Array(0), 0o140000 | (0o777 & ~S.umask));
  const nf = files.get(p), ow = newOwner(S, par); nf.uid = ow.uid; nf.gid = ow.gid; nf.sock = true; nf.sockL = null;
  h.sock.unixNode = nf; h.sock.unixName = u.path; return 0n;
}
function unixConnect(S, h, sa, len) {
  const u = unixPath(S, sa, len); if (u.e) return err(u.e);
  let node;
  if (u.abs !== undefined) { node = unixAbstract.get(u.abs); if (!node) return err(E.CONNREFUSED); }
  else {
    { const pe = pathCheck(S, -100, u.path, true); if (pe) return err(pe); }
    const p = S.follow(S.atPath(-100, u.path));
    if (fuseLive) { const m = mountOf(p); if (m && m.type === 'fuse') return (async () => {
      const ctx = fuseCtx(S, m), w = await fuseWalk(ctx, p, true); if (w.err) return err(w.err); if (w.redirect) return err(E.CONNREFUSED);
      if ((w.at.mode & 0o170000) !== 0o140000) return err(E.CONNREFUSED);
      if (m.defaultPerms && !fuseMayAccess(S, m, w.at, 2)) return err(E.ACCES);
      const nd = unixFuse.get(m.conn.id + ':' + w.nodeid); return unixJoin(h, nd && nd.sockL); })(); }
    opfsFault(p);
    node = files.get(p);
    if (!node) {   // nothing ever bound it: maybe its server autostarts (the X display)
      if (autostartKick(autostartFor(null, p))) { S.autoWait = true; return err(E.AGAIN); }
      return err(dirs.has(p) ? E.CONNREFUSED : E.NOENT); }
    if (!node.sock) return err(E.CONNREFUSED);
    if (!credMay(S, { uid: node.uid ?? 0, gid: node.gid ?? 0, mode: node.mode }, 2)) return err(E.ACCES);
  }
  return unixJoin(h, node.sockL);
}
function unixJoin(h, L) {
  if (!L) return err(E.CONNREFUSED);
  const f1 = mkPipe(), f2 = mkPipe();
  L.backlog.push({ srv: { rd: f1, wr: f2 }, cred: L.cred });   // peer cred for SO_PEERCRED (ssh-agent getpeereid)
  h.spair = { rd: f2, wr: f1 }; h.peer = L.cred; h.sock.connectedLocal = true;
  return 0n;
}
function pathPtrBad(S, p) { S.refresh(); const a = p >>> 0; return a === 0 || a >= S.u8.length; }
// pathCheck's answers while files/dirs stand still (nsGen), for root only (no search-permission
// checks) and outside the OPFS mount (whose listings are faulted in as it walks): ~1.7 us of each
// path syscall (2026-12-14).
const pcC = new Map(); let pcGen = -1, pcOpfs = false, pcMiss = false;
function pathCheck(S, dirfd, raw, follow) {
  if (S.cred.euid !== 0 || fuseLive || bindLive || raw === '') return pathCheckWalk(S, dirfd, raw, follow);
  const base = raw[0] === '/' ? '' : (dirfd | 0) === -100 ? S.cwd.p : null;
  if (base === null || raw.includes('..') || inOpfs(base || raw)) return pathCheckWalk(S, dirfd, raw, follow);
  if (pcGen !== nsGen) { pcC.clear(); pcGen = nsGen; }
  const key = (follow ? 'F' : 'N') + base + '\0' + raw;
  let r = pcC.get(key); if (r !== undefined) return r;
  pcOpfs = false; pcMiss = false; r = pathCheckWalk(S, dirfd, raw, follow);
  // (not an error -- ENOTDIR comes and goes with a plain file -- nor a walk that stopped at a missing
  //  middle component, which a plain file created there turns into ENOTDIR)
  if (pcGen === nsGen && !pcOpfs && !pcMiss && r === 0) {   // (not a walk that went into the OPFS mount through a symlink)
    if (pcC.size >= 8192) pcC.clear(); pcC.set(key, r); }
  return r;
}
function pathCheckWalk(S, dirfd, raw, follow) {
  if (raw === '') return E.NOENT;
  if (raw.length >= PATH_MAX / 3 && te.encode(raw).length >= PATH_MAX) return E2.NAMETOOLONG;
  if (raw.length > NAME_MAX / 3) for (const c of raw.split('/')) if (c.length > NAME_MAX / 3 && te.encode(c).length > NAME_MAX) return E2.NAMETOOLONG;
  if (bindLive) return 0;
  let cur;
  if (raw[0] === '/') cur = '/';
  else if ((dirfd | 0) === -100) cur = S.cwd.p;
  else { const h = S.fds.get(dirfd | 0); if (!h) return E.BADF;
    if (h.fuse) return 0;
    if (!h.dir || h.proc) return h.dir ? 0 : E.NOTDIR;
    cur = h.path; }
  const q = raw.split('/').filter(Boolean);
  if (raw.length > 1 && raw.endsWith('/')) { q.push('.'); follow = true; }   // "x/": x must be a directory (followed)
  let hops = 0;
  while (q.length) {
    const c = q.shift(), last = q.length === 0;
    if (c === '.') continue;
    if (c === '..') { cur = cur.slice(0, cur.lastIndexOf('/')) || '/'; continue; }
    if (isProcPath(cur) || cur === '/dev' || cur.startsWith('/dev/')) return 0;
    // /root: list the directory first (cached; the syscall itself faults the same path), then
    // walk it like RAM -- ENOTDIR through a file, ELOOP, EACCES without search permission
    // were all answered ENOENT or not at all there.
    if (inOpfs(cur)) { pcOpfs = true; opfsFault(cur); }
    if (!dirs.has(cur)) return 0;
    if (S.cred.euid !== 0 && !credMay(S, dirAttr(cur), 1)) return E.ACCES;
    const nxt = cur === '/' ? '/' + c : cur + '/' + c;
    if (fuseLive) { const m = mountOf(nxt); if (m && m.type === 'fuse') return 0; }
    if (last && !follow) return 0;
    const f = files.get(nxt);
    if (f && f.sym !== undefined) {
      if (++hops > MAXSYMLINKS) return E2.LOOP;
      if (f.sym === '') return E.NOENT;
      if (f.sym[0] === '/') cur = '/';
      q.unshift(...f.sym.split('/').filter(Boolean));
      if (f.sym.length > 1 && f.sym.endsWith('/') && last) q.push('.');
      continue;
    }
    if (f) { if (!last) return E.NOTDIR; return 0; }
    if (!dirs.has(nxt)) { if (!last) pcMiss = true; return 0; }   // missing: the syscall answers (ENOENT, or creates it)
    cur = nxt;
  }
  return 0;
}
// Which syscalls take which paths: [dirfd arg (null = AT_FDCWD), path arg, follow the final
// component (true/false, or the AT_* flags arg and the bit that says follow / nofollow)].
const PATH_ARGS = {
  open: [[null, 0, 'open']], openat: [[0, 1, 'openat']], creat: [[null, 0, true]],
  stat: [[null, 0, true]], lstat: [[null, 0, false]], newfstatat: [[0, 1, ['nofollow', 3]]], statx: [[0, 1, ['nofollow', 2]]],
  access: [[null, 0, true]], faccessat: [[0, 1, true]], faccessat2: [[0, 1, ['nofollow', 3]]],
  readlink: [[null, 0, false]], readlinkat: [[0, 1, false]],
  unlink: [[null, 0, false]], rmdir: [[null, 0, false]], unlinkat: [[0, 1, false]],
  mknod: [[null, 0, false]], mknodat: [[0, 1, false]], mkdir: [[null, 0, false]], mkdirat: [[0, 1, false]],
  chdir: [[null, 0, true]], chmod: [[null, 0, true]], fchmodat: [[0, 1, true]],
  chown: [[null, 0, true]], lchown: [[null, 0, false]], fchownat: [[0, 1, ['nofollow', 4]]],
  truncate: [[null, 0, true]], truncate64: [[null, 0, true]], utimes: [[null, 0, true]], futimesat: [[0, 1, true]], utimensat: [[0, 1, ['nofollow', 3]]],
  statfs: [[null, 0, true]], symlink: [[null, 1, false]], symlinkat: [[1, 2, false]],
  rename: [[null, 0, false], [null, 1, false]], renameat: [[0, 1, false], [2, 3, false]], renameat2: [[0, 1, false], [2, 3, false]],
  link: [[null, 0, false], [null, 1, false]], linkat: [[0, 1, ['follow', 4]], [2, 3, false]],
};
// ---- the folders this run may write in (multi-folder chats) ---------------------------------
// A chat that may write in several workspace folders gets /root = the whole workspace, and the
// bridge refuses (EROFS) a change outside those folders (opfs-worker writeAllowed). But most
// changes go to the bridge fire-and-forget (unlink, mkdir, rename, chmod, chown, truncate...):
// the kernel had already applied them and said 0, so `rm` "worked", the file came back with
// the next listing, and a refused chmod/chown stayed in this kernel's memory. The host now sends
// the same folders (m.opfsWritable) and the kernel refuses first, with the same rule.
let opfsWritable = null;
const WRITE_SYSCALLS = new Set(['creat', 'unlink', 'unlinkat', 'rmdir', 'mknod', 'mknodat', 'mkdir', 'mkdirat', 'chmod', 'fchmodat',
  'chown', 'lchown', 'fchownat', 'truncate', 'truncate64', 'utimes', 'futimesat', 'utimensat', 'symlink', 'symlinkat',
  'rename', 'renameat', 'renameat2', 'link', 'linkat']);
const MAKE_SYSCALLS = new Set(['mkdir', 'mkdirat', 'mknod', 'mknodat', 'symlink', 'symlinkat', 'link', 'linkat']);
function opfsRO(p) {
  if (!opfsWritable || !inOpfs(p)) return false;
  const r = opfsRel(p);
  // (opfs-worker writeAllowed: the home's dot-folders -- HOME=/root keeps caches and settings
  // there -- and the app's own shared folder are writable from every chat)
  if (r.startsWith('.') || inAppDir(r)) return false;
  return !opfsWritable.some((w) => r === w || r.startsWith(w + '/'));
}
// The same rule in a disk image mounted with m.diskWritable (a multi-folder chat on the image):
// the image keeps a change outside those folders only in this kernel's RAM (dskDiff: refused),
// so the guest was told 0 and the file was gone at the next run -- `echo x > /root/other/f`
// "worked". Refused up front instead. The image root's dot-folders (HOME=/root: caches,
// settings) and the app's own folder stay writable, in RAM, as the bridge's rule has it.
function dskRO(p) {
  if (!dsk || !dsk.writable || dskSkip(p)) return false;
  const kr = dskRelOf(p); if (kr === null) return false;
  const r = dskIRel(dskOut(p)); if (r === null || r === '') return false;
  if (r.startsWith('.') || inAppDir(r)) return false;
  return !dskMayWrite(dskOut(p));
}
const fenceOn = () => !!(opfsWritable || (dsk && dsk.writable));
const pathRO = (p) => opfsRO(p) || dskRO(p);
// -> errno or 0, before the syscall runs
function sysPathCheck(S, name, a) {
  if (fenceOn() && (name === 'fchmod' || name === 'fchown')) { const h = S.fds.get(a[0]); if (h && h.path && pathRO(h.path)) return E2.ROFS; }
  const spec = PATH_ARGS[name]; if (!spec) return 0;
  // "." / ".." as the last component, before any filesystem (FUSE included) sees the call:
  // rmdir -> EINVAL / ENOTEMPTY, rename -> EBUSY (Linux's do_rmdir / do_renameat2)
  if (name === 'rmdir' || (name === 'unlinkat' && (a[2] & 0x200)) || name.startsWith('rename')) {
    for (const [, pi] of spec) { if (pathPtrBad(S, a[pi])) return E2.FAULT; const lc = lastComp(S.cstr(a[pi]));
      if (lc === '.' || lc === '..') return name.startsWith('rename') ? E2.BUSY : lc === '.' ? E.INVAL : E.NOTEMPTY; }
  }
  for (const [di, pi, fl] of spec) {
    const ptr = a[pi];
    if (name === 'utimensat' && !ptr) return 0;                 // futimens: the fd itself
    if (pathPtrBad(S, ptr)) return E2.FAULT;
    const raw = S.cstr(ptr);
    if (raw === '' && Array.isArray(fl) && (a[fl[1]] & 0x1000)) continue;   // AT_EMPTY_PATH
    let follow = fl;
    if (fl === 'open' || fl === 'openat') { const flags = a[fl === 'open' ? 1 : 2] | 0; follow = !(flags & 0o400000) && !((flags & 0o300) === 0o300); }
    else if (Array.isArray(fl)) follow = fl[0] === 'follow' ? !!(a[fl[1]] & 0x400) : !(a[fl[1]] & 0x100);
    if (name === 'symlink' || name === 'symlinkat') {          // the target is stored, not walked: only its length counts
      const tp = a[0]; if (pathPtrBad(S, tp)) return E2.FAULT;
      const t = S.cstr(tp); if (t.length >= PATH_MAX / 3 && te.encode(t).length >= PATH_MAX) return E2.NAMETOOLONG; }
    const e = pathCheck(S, di === null ? -100 : a[di], raw, follow);
    if (e) return e;
    if (fenceOn()) {
      // a change outside the writable folders: EROFS (link: only the NEW name counts; open: only
      // for writing, creating or truncating)
      let w = WRITE_SYSCALLS.has(name);
      if (fl === 'open' || fl === 'openat') w = !!(a[fl === 'open' ? 1 : 2] & (0o3 | 0o100 | 0o1000));
      if ((name === 'link' || name === 'linkat') && pi === spec[0][1]) w = false;
      if (w) { let p = S.atPath(di === null ? -100 : a[di], raw); if (follow) p = S.follow(p);
        if (pathRO(p)) {
          // Linux looks the name up first: making what is already there is EEXIST even on a read-only
          // filesystem (`mkdir -p /ro/there/new` goes on from it, and stops at EROFS)
          if (MAKE_SYSCALLS.has(name)) { opfsFault(p); if (dirs.has(p) || files.has(p)) return E.EXIST; }
          return E2.ROFS;
        } }
    }
  }
  return 0;
}
function addZombie(pid, parent, pgid) {
  if (!parent || procs.get(parent.pid) !== parent) return;
  const h = parent.sig && parent.sig.handlers.get(SIG.CHLD);
  if (h && isSigIgn(h.ptr)) return;
  zombies.set(pid, { ppid: parent.pid, pgid });
}
let rootProc = null;                 // tree root (fallback Ctrl-C target)
function postSignal(P, sig) {
  if (!P || !sig) return;
  if (sig === SIG.CONT) { for (const st of SIG_STOPPERS) P.sig.pending.delete(st); // POSIX: CONT discards pending stops
    if (P.stopped) { P.stopped = 0; const c = P.contWaiters; P.contWaiters = []; for (const f of c) f(); } }
  if (SIG_STOPPERS.has(sig)) P.sig.pending.delete(SIG.CONT);   // and a stop discards a pending CONT
  const h = P.sig.handlers.get(sig);
  if (h && isSigIgn(h.ptr) && sig !== SIG.KILL) return;         // SIG_IGN
  if ((!h || !h.ptr) && SIG_DFL_IGNORE.has(sig)) return;       // default-ignore
  P.sig.pending.add(sig);
  const w = P.sig.waiters; P.sig.waiters = []; for (const f of w) f('sig');
  fxKick(P);
  // A signal whose action is to kill (SIGKILL, or a default-terminate one with no handler)
  // is otherwise only acted on at the target's next syscall. A process spinning in pure
  // computation (node's `for(;;){}`, a JS-heavy test) never makes one, so `timeout`'s
  // SIGTERM -- even kill -9 -- never landed. On Linux it does: end it from outside.
  // The grace lets a process that is in or near a syscall die through the normal path.
  const fatal = sig === SIG.KILL || (!(h && isSigHandler(h.ptr)) && !SIG_STOPPERS.has(sig));
  if (fatal) setTimeout(() => {
    if (procs.get(P.pid) !== P || !P._main || !P.sig.pending.has(sig)) return;
    if (sig !== SIG.KILL && ((P.sig.mask >> BigInt(sig - 1)) & 1n)) return;   // blocked stays pending
    const h2 = P.sig.handlers.get(sig);
    if (sig !== SIG.KILL && h2 && (isSigHandler(h2.ptr) || isSigIgn(h2.ptr))) return;   // handled/ignored meanwhile
    if (P.inChild && P.inChild()) return;
    P.sig.pending.delete(sig);
    P.groupExit(SIGEXIT + sig);
  }, 200);
}
function signalPgrp(pgid, sig) { let n = 0; for (const P of procs.values()) if (P.pgid === pgid) { postSignal(P, sig); n++; } return n; }
// a child just STOPPED (job control): the parent must learn about it â€” SIGCHLD plus a
// wake of its suspended wait4(WUNTRACED), exactly like on exit. Without this, ^Z left
// the shell asleep in waitpid forever (it is only woken when a child *exits*).
function notifyStopped(child) {
  for (const P of procs.values()) if (P !== child && P.childTasks && P.childTasks.has(child.pid)) { postSignal(P, SIG.CHLD); wakeWaiters(P); return; }
}
// A pipe's writer waits while more than PIPE_MAX is unread, as on Linux (its limit: 64 KB to 1 MB):
// without that `fast | slow` queues everything in RAM. Only under the tab's memory budget. The
// write itself is done (nothing is split); its caller goes on once half has been read. A process
// that also holds the reading end is let through: nobody else may be there to read.
const PIPE_MAX = 1 << 20;
let pipeOver = null;   // set by sys 'write', taken by _sysHandler
async function pipeDrained(S, f, r) {
  for (const h of S.fds.values()) if (h && h.fifo === f && (h.end === 'r' || h.alsoW)) return r;
  while (f.n > PIPE_MAX / 2 && !fifoNoReader(f)) {
    if (await S.sigRace((res) => (f.writeWaiters = f.writeWaiters || []).push(() => res('ev'))) === 'sig') break;   // delivered at its next call
  }
  return r;
}
function wakeWriters(f) { if (f.writeWaiters && f.writeWaiters.length) { const w = f.writeWaiters; f.writeWaiters = []; for (const g of w) g(); } }
// read() of a pipe or a local socket: straight into the program's memory. A chunk's bytes (write()'s own
// copy) are given back at once (transfer(0)): left to the collector, 300 MB through two pipes stood at
// 1.3 GB in WebKit (2026-12-22), and the 860 MB of pictures Chromium sends the X server while it opens a
// page at 900 MB in Chrome (2026-12-30).
const BUF_FREE = typeof ArrayBuffer.prototype.transfer === 'function';
function pipeReadTo(S, fifo, p, n) {
  let t = 0;
  while (fifo.chunks.length && t < n) {
    const c = fifo.chunks[0], take = Math.min(c.length, n - t);
    S.wbytes(p + t, take === c.length ? c : c.subarray(0, take)); t += take;
    if (take < c.length) { fifo.chunks[0] = c.subarray(take); continue; }
    fifo.chunks.shift();
    if (BUF_FREE && c.buffer.byteLength >= 4096) { try { c.buffer.transfer(0); } catch (_) {} }
  }
  if (fifo.n > 0) { fifo.n = Math.max(0, fifo.n - t); if (fifo.n <= PIPE_MAX / 2) wakeWriters(fifo); }
  return t;
}
function pipeRead(fifo, n) {
  if (!fifo.chunks.length) return new Uint8Array(0);
  let total = 0; const parts = [];
  while (fifo.chunks.length && total < n) {
    const c = fifo.chunks[0];
    const take = Math.min(c.length, n - total);
    parts.push(c.subarray(0, take)); total += take;
    if (take === c.length) fifo.chunks.shift(); else fifo.chunks[0] = c.subarray(take);
  }
  const out = new Uint8Array(total); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  if (fifo.n > 0) { fifo.n = Math.max(0, fifo.n - total); if (fifo.n <= PIPE_MAX / 2) wakeWriters(fifo); }
  return out;
}

// ---- stdio ----
// Host diagnostics go straight to the page, not through the pty. Under a terminal that
// means no ONLCR: a bare "\n" moved the cursor down but not back, and the next program
// output was drawn from that column -- the "staircase" `ls` after a walios: warning.
// Translate the way the pty would, and start on a fresh line.
// stdout/stderr bytes -> text with a streaming decoder per fd: a UTF-8 character split across
// two write() calls (Ã— â†’ Ã©...) came out as two U+FFFD before (run_walios output, 2026-11-10).
const _stdDec = new Map();
function stdDec(fd) { let d = _stdDec.get(fd); if (!d) _stdDec.set(fd, d = new TextDecoder()); return d; }
function post(s, fd) {
  if (termPty !== null && (fd === 2 || fd === 1)) s = '\r\n' + String(s).replace(/\r?\n/g, '\r\n').replace(/\r\n$/, '') + '\r\n';
  self.postMessage({ t: 'out', fd: fd || 1, s });
}

// ---- /dev/hostcall ----
// One request per line, in either encoding the stdio channel accepted: plain JSON, or
// \x02<base64 json>\x03 (the Python clients' frame). The reply comes back on the same fd,
// one line, in the SAME encoding, so a client only has to change which fd it uses.
// `mount` is served right here (the kernel owns loadTar); every other op goes to the
// host as {t:'hostcall', id, frame} and comes back as {t:'hostcall-reply', id, reply}.
let hostcallSeq = 0;
const hostcallPending = new Map();       // kernel id -> { ch, f, plain }
function b64enc(str) { const b = te.encode(str); let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(bin); }
function b64dec(s) { return td.decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0))); }
function hostcallDeliver(ch, obj, plain) {
  const body = JSON.stringify(obj);
  ch.chunks.push(te.encode((plain ? body : '\x02' + b64enc(body) + '\x03') + '\n'));
  const w = ch.waiters; ch.waiters = []; for (const f of w) f();
}
function hostcallWrite(ch, bytes) {
  ch.inbuf += td.decode(bytes);
  let nl;
  while ((nl = ch.inbuf.indexOf('\n')) >= 0) {
    let raw = ch.inbuf.slice(0, nl).trim(); ch.inbuf = ch.inbuf.slice(nl + 1);
    if (!raw) continue;
    let plain = false, f = null;
    if (raw.startsWith('\x02')) raw = raw.slice(1, raw.endsWith('\x03') ? -1 : undefined);
    try { f = JSON.parse(b64dec(raw)); } catch (_) { try { f = JSON.parse(raw); plain = true; } catch (_2) { post('[host] /dev/hostcall: unparseable request\n', 2); continue; } }
    if (!f || f.t !== 'call') continue;
    const a = f.args || {};
    if (f.op === 'mount') {
      if (!a.url) { hostcallDeliver(ch, { t: 'reply', id: f.id, ok_call: false, error: 'mount without url' }, plain); continue; }
      loadTar(a.url, a.prefix).then(() => hostcallDeliver(ch, { t: 'reply', id: f.id, ok_call: true }, plain),
                                    (e) => hostcallDeliver(ch, { t: 'reply', id: f.id, ok_call: false, error: String((e && e.message) || e) }, plain));
      continue;
    }
    const kid = ++hostcallSeq;
    hostcallPending.set(kid, { ch, f, plain });
    try { self.postMessage({ t: 'hostcall', id: kid, frame: f }); }
    catch (e) { hostcallPending.delete(kid); hostcallDeliver(ch, { t: 'reply', id: f.id, ok_call: false, error: String((e && e.message) || e) }, plain); }
  }
}
function hostcallReply(kid, reply) {
  const p = hostcallPending.get(kid); if (!p) return;
  hostcallPending.delete(kid);
  hostcallDeliver(p.ch, Object.assign({ t: 'reply', id: p.f.id }, reply || { ok_call: false, error: 'empty reply' }), p.plain);
}
// ---- WISP socket bridge: a sibling wisp-worker (spawned by the page) owns the
// WebSocket; we share a SAB with it (set via the 'wisp-sab' message). ----
let wisp = null, wispSab = null;
// The kernel thread waits (Atomics.wait) for every WISP op it sends: how many, and how long it
// was blocked, per op -- the 'kstats' reply carries it (a host can tell a kernel that is busy
// waiting on its socket bridge from one that is busy running guests).
const wispStat = { calls: 0, ms: 0, maxMs: 0, op: {}, fast: 0 };
function wispStatAdd(op, ms) {
  wispStat.calls++; wispStat.ms += ms; if (ms > wispStat.maxMs) wispStat.maxMs = ms;
  const o = wispStat.op[op] || (wispStat.op[op] = { n: 0, ms: 0 }); o.n++; o.ms += ms;
}
function initWisp() {
  if (wisp) return wisp;
  if (!wispSab) { post('[host] no WISP bridge (sockets unavailable)\n', 2); return { call: () => ({ res: -38, data: new Uint8Array(0) }), OP: {} }; }
  const sab = wispSab;
  // A host that sized the SAB for it (32 + 64 KB + RBYTES) gets wisp-worker.js's readiness
  // table at the tail: poll() on a socket then reads [id, state] there instead of waiting on a
  // POLL round trip, which stopped this whole kernel thread for each socket polled (Go's
  // netpoller polls every armed socket every 10 ms: ~2000 round trips/s, a third of the
  // kernel's time, with 32 rclone listings open). Unknown slot -> the round trip, as before.
  // Only when the worker has written the table's magic: an older wisp-worker.js given the big SAB
  // uses all of it as its window, and a 64 KB window here would cut its larger reads short.
  const RBYTES = 8 + 512 * 8, hasReady = sab.byteLength >= 32 + 65536 + RBYTES && Atomics.load(new Int32Array(sab, sab.byteLength - RBYTES, 2), 0) === 0x57524459;
  const ctl = new Int32Array(sab, 0, 8), wdata = new Uint8Array(sab, 32, hasReady ? sab.byteLength - 32 - RBYTES : sab.byteLength - 32);
  const rdy = hasReady ? new Int32Array(sab, sab.byteLength - RBYTES, RBYTES / 4) : null;
  const fastPoll = (id) => {
    if (!rdy || id <= 0 || Atomics.load(rdy, 0) !== 0x57524459) return -1;
    const i = 2 + (id % 512) * 2;
    if (Atomics.load(rdy, i) !== id) return -1;
    const v = Atomics.load(rdy, i + 1);
    return Atomics.load(rdy, i) === id ? v : -1;
  };
  // Socket receive buffer. git reads a pack as pkt-lines (a 4-byte length, then up to 64 KB):
  // ~46,000 reads in a clone of a large repo, each a round trip to wisp-worker.js that held this whole
  // kernel thread. A RECV now asks for the full window; what the caller did not take waits here
  // and the next reads are answered without a round trip. POLL says readable while bytes wait
  // here (the worker's own queue, and its readiness table, no longer hold them); CLOSE drops them.
  const rx = new Map();   // socket id -> { buf, off }
  const rxRecv = (a0, a1) => {
    const s = rx.get(a0);
    if (s) {
      const k = Math.min(a1 | 0, s.buf.length - s.off), out = s.buf.subarray(s.off, s.off + k);
      s.off += k; if (s.off >= s.buf.length) rx.delete(a0);
      wispStat.rxHit = (wispStat.rxHit || 0) + 1;
      return { res: k, aux: 0, data: out };
    }
    return null;
  };
  // MSG_PEEK: the bytes stay queued here for the next RECV (a datagram whole, in rxu). It used to take them:
  // Chromium peeks one byte to see whether an idle connection is still up, and lost the first byte of the next TLS record.
  const rxu = new Map();   // UDP socket id -> the datagram peeked at
  const peek = (op, a0, a1) => {
    const m = op === 8 ? rxu : rx;
    if (!m.has(a0)) {
      const r = callRaw(op, a0, wdata.length, 0); if (r.res <= 0) return r;
      m.set(a0, op === 8 ? wdata.slice(0, r.res) : { buf: wdata.slice(0, r.res), off: 0 });
    }
    const x = m.get(a0), b = op === 8 ? x : x.buf.subarray(x.off), k = Math.min(a1, b.length);
    return { res: k, aux: 0, data: b.subarray(0, k) };
  };
  const call = (op, a0, a1, a2, bytes) => {
    if (op === 8 && rxu.has(a0)) { const r = peek(8, a0, a1); rxu.delete(a0); return r; }
    if (op === 5 && rxu.has(a0)) return { res: 1, aux: 0, data: wdata };
    if (op === 4) rxu.delete(a0);
    if (op === 3) {
      if (a1 <= 0) return rx.has(a0) ? { res: 0, aux: 0, data: wdata } : callRaw(op, a0, a1, a2, bytes);
      const hit = rxRecv(a0, a1); if (hit) return hit;
      if (a1 >= wdata.length) return callRaw(op, a0, a1, a2, bytes);
      const r = callRaw(op, a0, wdata.length, a2, bytes);
      if (r.res > a1) { rx.set(a0, { buf: wdata.slice(a1, r.res), off: 0 }); return { res: a1, aux: r.aux, data: wdata }; }
      return r;
    }
    if (op === 5 && rx.has(a0)) return { res: 1, aux: 0, data: wdata };
    if (op === 4) rx.delete(a0);
    return callRaw(op, a0, a1, a2, bytes);
  };
  const callRaw = (op, a0, a1, a2, bytes) => {
    if (op === 5) { const v = fastPoll(a0); if (v >= 0) { wispStat.fast++; return { res: v, aux: 0, data: wdata }; } }
    // never past the data window (a write() bigger than it threw a RangeError out of the
    // syscall): a stream socket takes a partial write, the caller sends the rest
    if (op === 2 && bytes && bytes.length > wdata.length) { bytes = bytes.subarray(0, wdata.length); a1 = bytes.length; }
    if (bytes) wdata.set(bytes, 0);
    ctl[2] = op; ctl[3] = a0 | 0; ctl[4] = a1 | 0; ctl[5] = a2 | 0;
    const prev = Atomics.load(ctl, 1), t0 = performance.now();
    Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);
    while (Atomics.load(ctl, 1) === prev) Atomics.wait(ctl, 1, prev, 500);   // (not endless: see park in wali-proc-worker.js)
    wispStatAdd(op, performance.now() - t0);
    return { res: ctl[6], aux: ctl[7], data: wdata };
  };
  wisp = { call, peek, OP: { CONNECT: 1, SEND: 2, RECV: 3, CLOSE: 4, POLL: 5, UDP: 6, SENDTO: 7, RECVFROM: 8, LISTEN: 10, ACCEPT: 11, PING: 9, PINGPOLL: 12, SERIALCFG: 13, SIGNALS: 14, SERIALLIST: 15, CONNSTATE: 16 } };
  return wisp;
}
function readSockaddr(S, p) { S.refresh();
  const fam = S.dv.getUint16(p, true), port = S.dv.getUint16(p + 2, false); let ip;
  if (fam === 10) {
    // Canonical text (RFC 5952): the groups were joined uncompressed, so '::' (the any-address
    // busybox nc -l binds) read as 0:0:0:0:0:0:0:0, missed the loopback check and went to the
    // relay, which cannot listen: "nc: listen: Address in use". A v4-mapped ::ffff:a.b.c.d is
    // that IPv4 address, as a dual-stack socket treats it.
    const g = []; for (let i = 0; i < 16; i += 2) g.push(S.dv.getUint16(p + 8 + i, false));
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) ip = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
    else {
      let bs = -1, bl = 0;
      for (let i = 0; i < 8;) { if (g[i]) { i++; continue; } let j = i; while (j < 8 && !g[j]) j++; if (j - i > bl && j - i >= 2) { bs = i; bl = j - i; } i = j; }
      const h = g.map((x) => x.toString(16));
      ip = bs < 0 ? h.join(':') : h.slice(0, bs).join(':') + '::' + h.slice(bs + bl).join(':');
    }
  }
  else ip = `${S.u8[p+4]}.${S.u8[p+5]}.${S.u8[p+6]}.${S.u8[p+7]}`; return { ip, port }; }
function writeSockaddr(S, p, d) { S.refresh(); S.u8.fill(0, p, p + 16);
  S.dv.setUint16(p, 2, true); S.dv.setUint16(p + 2, d.port, false);
  const o = d.ip.split('.').map(Number); S.u8[p+4]=o[0]; S.u8[p+5]=o[1]; S.u8[p+6]=o[2]; S.u8[p+7]=o[3]; return 16; }

// Internet checksum (RFC 1071): 16-bit one's-complement sum, for our synthetic
// ICMP echo replies (the relay confirms reachability; the client owns the packet).
function inetChecksum(b) { let s = 0; for (let i = 0; i + 1 < b.length; i += 2) s += (b[i] << 8) | b[i + 1];
  if (b.length & 1) s += b[b.length - 1] << 8; while (s >> 16) s = (s & 0xffff) + (s >> 16); return (~s) & 0xffff; }
// Build the ICMP echo REPLY the guest's ping expects: echo the request's id/seq and
// data (so its RTT timestamp round-trips), and â€” for a SOCK_RAW socket â€” prepend a
// minimal IPv4 header with the pinged host as source (ping reads ihl then the ICMP).
function buildIcmpReply(pg) { const data = pg.data || new Uint8Array(0);
  const icmp = new Uint8Array(8 + data.length);
  icmp[0] = 0; icmp[1] = 0; icmp[4] = (pg.icmpId >> 8) & 255; icmp[5] = pg.icmpId & 255;
  icmp[6] = (pg.icmpSeq >> 8) & 255; icmp[7] = pg.icmpSeq & 255; icmp.set(data, 8);
  const ck = inetChecksum(icmp); icmp[2] = (ck >> 8) & 255; icmp[3] = ck & 255;
  if (!pg.rawhdr) return icmp;
  const ip = new Uint8Array(20 + icmp.length), dv = new DataView(ip.buffer);
  ip[0] = 0x45; dv.setUint16(2, ip.length, false); ip[8] = 64; ip[9] = 1;   // ttl=64, proto=ICMP
  const src = pg.dst.ip.split('.').map(Number); for (let i = 0; i < 4; i++) ip[12 + i] = src[i] || 0;
  ip[16] = 127; ip[17] = 0; ip[18] = 0; ip[19] = 1;                          // dst = 127.0.0.1 (loopback)
  const ick = inetChecksum(ip.subarray(0, 20)); ip[10] = (ick >> 8) & 255; ip[11] = ick & 255;
  ip.set(icmp, 20); return ip; }

// A death by signal is recorded as SIGEXIT + sig, not as the shell's 128 + sig: wait4 must say
// WIFSIGNALED with the signal (node's child.signalCode, Python's -sig returncode, a shell's own
// 128+sig all derive from that). Codes 0..255 stay ordinary exits; where a code leaves the kernel
// as a number for people (the run's exit code) exitCodeOf() gives the familiar 128 + sig.
const SIGEXIT = 0x1000;
// an exit status as a byte, as Linux keeps it -- but a death by signal keeps its SIGEXIT mark
const exitByte = (code) => (code >= SIGEXIT ? code : code & 0xff);
const exitCodeOf = (code) => (code >= SIGEXIT ? 128 + ((code - SIGEXIT) & 0x7f) : code);
// Thrown on every exit. NOT an Error: capturing a stack was ~2.5% of the kernel thread under a
// 200-spawn loop, and the stackTraceLimit dance that avoided it was itself the top function of
// the kernel profile in a $(...) loop (2026-12-14: 112 of ~860 ms). No one reads its stack.
class ExitError { constructor(code, group) { this.code = code; this.group = !!group; this.message = 'exit'; } toString() { return 'ExitError: exit ' + this.code; } }   // group: exit_group/proc_exit -- the whole process, not just the calling thread
// A JS exception thrown from an import and crossing wasm frames comes back wrapped in a
// WebAssembly.Exception carrying the JS tag, so `e instanceof ExitError` is FALSE on the
// SYNCHRONOUS path: a clean exit(0) was reported as a trap (exit 139). Measured -- even
// `echo ok` printed its output and then "died".
function unwrapJS(e) {
  try {
    if (typeof WebAssembly.JSTag !== 'undefined' && e instanceof WebAssembly.Exception && e.is(WebAssembly.JSTag))
      return e.getArg(WebAssembly.JSTag, 0);
  } catch (_) {}
  return e;
}

// ================= Process =================
// exitGuard(fn): run fn ~300 ms from now (at most ~400). One timer serves every pending guard.
const exitGuards = []; let exitGuardTimer = 0;
function exitGuard(fn) {
  exitGuards.push({ at: performance.now() + 300, fn });
  if (!exitGuardTimer) exitGuardTimer = setTimeout(exitGuardRun, 300);
}
function exitGuardRun() {
  exitGuardTimer = 0; const now = performance.now(); let k = 0;
  for (; k < exitGuards.length && exitGuards[k].at <= now + 1; k++) { try { exitGuards[k].fn(); } catch (_) {} }
  exitGuards.splice(0, k);
  if (exitGuards.length) exitGuardTimer = setTimeout(exitGuardRun, Math.max(1, exitGuards[0].at - now));
}
class Process {
  gen = killGen;   // see killedGen
  runId = ++runSeq;   // see forkRoom; fork and posix_spawn children take their parent's
  // The fd table is per PROCESS -- except inside a vfork child window, where the thread
  // that called fork() runs the child branch on a COPY (see sys 'fork'); every OTHER
  // thread keeps seeing the parent's table. The copy used to be installed process-wide,
  // so a sibling thread's close() in the window hit the child's copy instead of its own.
  // The same rule covers everything else the child branch may change before it execs --
  // cwd (run_command's cmd->dir), umask, signal dispositions and mask (git resets every
  // handler to SIG_DFL in the child). Those used to be changed process-wide and put back at
  // CHILD_DONE, so a sibling thread ran with the CHILD's state for the whole window: a
  // SIGPIPE it raised took the default action (kill) instead of the parent's handler, and
  // a relative path resolved against the child's cwd.
  _win() { const cs = this.childStack; if (cs && cs.length) { const c = cs[cs.length - 1]; if (c.tid === (this.curTid || 0)) return c; } return null; }
  get fds() { const c = this._win(); return c ? c.fds : this._fds; }
  set fds(v) { this._fds = v; }
  get cwd() { const c = this._win(); return c ? c.cwd : this._cwd; }
  set cwd(v) { this._cwd = v; }
  get umask() { const c = this._win(); return c ? c.umask : this._umask; }
  set umask(v) { const c = this._win(); if (c) c.umask = v; else this._umask = v; }
  get sig() { const c = this._win(); return c ? c.sig : this._sig; }
  set sig(v) { this._sig = v; }
  // Process group and session, also per window: subprocess's start_new_session /
  // process_group= call setsid()/setpgid() in the child branch, which used to move the
  // PARENT into the new session and group. The exec'd image takes the window's values.
  get pgid() { const c = this._win(); return c && c.pgid !== undefined ? c.pgid : this._pgid; }
  set pgid(v) { const c = this._win(); if (c && c.pgid !== undefined) c.pgid = v; else this._pgid = v; }
  get sid() { const c = this._win(); return c && c.sid !== undefined ? c.sid : this._sid; }
  set sid(v) { const c = this._win(); if (c && c.sid !== undefined) c.sid = v; else this._sid = v; }
  // The pid the RUNNING context has: the child's inside a vfork window.
  get selfPid() { const c = this._win(); return c ? c.pid : this.pid; }
  constructor(modKey, argv, env, fdTable, cwd) {
    this.modKey = modKey; modTouch(modKey);
    this.argv = argv; this.env = env;   // env: array of "K=V"
    this.fds = fdTable;
    this.nextFd = Math.max(3, ...[...fdTable.keys()].map(k => k + 1));
    // A wasm32-wasi program can only reach the filesystem through PREOPENED directory
    // fds: wasi-libc scans fd 3, 4, ... at startup (fd_prestat_get) and resolves every
    // path against the preopen whose name is its longest prefix -- no preopen, no way
    // to open ANY path, and libc answers ENOENT before the host is even asked. The
    // boot code gave the ROOT module fd 3 = "/", and the wasi-threads path did the same,
    // but a plain WASI child exec'd from the shell (qjs, qjsc, ...) got nothing: `qjs -e`
    // worked while `qjs /tmp/t.js` and std.open() failed "No such file". Every WASI
    // process now gets fd 3 = "/" unless the table already has a preopen. (Relative
    // paths still resolve against "/", not the shell's cwd: wasi-libc has no cwd of its
    // own -- pass absolute paths to WASI programs.)
    { const mod = modCache.get(modKey);
      if (mod && modMeta(mod).needWasi
          && ![...fdTable.values()].some(h => h && h.preopen)) {
        if (!fdTable.has(3)) { fdTable.set(3, { preopen: '/', dir: true, path: '/' }); this.nextFd = Math.max(this.nextFd, 4); }
        else post('[host] wasi: fd 3 is already open, so no "/" preopen could be installed -- this program cannot open files by path\n', 2);
      } }
    this.cwd = { p: cwd || '/' };
    this.pid = allocPid();
    this.startMs = Date.now();       // /proc/<pid>/stat starttime (execve keeps the old one: startProcess)
    this.heapBrk = 0;
    this.dlHandles = [];             // dlopen()'d side modules (wasm dynamic linking)
    this.mmapFree = [];              // recycled anon regions [{base,len}], address-sorted
    this.mmapLive = new Map();       // base -> len, so munmap knows the true extent
    this.childStack = [];
    this.dirState = new Map();
    this.pending = [];
    this.reaped = new Map();
    this.childTasks = new Map();     // pid -> in-flight child task
    this.waitWaiters = [];           // resolvers for a process suspended in wait4
    this.syscalls = 0;
    this.pgid = this.pid; this.sid = this.pid;
    // Signal masks are PER THREAD (POSIX). This was one mask for the whole process, and musl's
    // thread exit blocks every application signal in the exiting thread -- so after ANY thread
    // ended, the main thread had 61 signals blocked: SIGPIPE stayed pending (git, with its
    // preload-index threads, wrote on into a closed pipe and exited 0 instead of dying 141),
    // and Ctrl-C / SIGCHLD went quiet in every threaded program. Unknown tids read the main
    // thread's mask; threadSpawn gives a new thread its creator's.
    const masks = new Map([[0, 0n]]), P = this;
    this.sig = { handlers: new Map(), pending: new Set(), waiters: [], masks, intr: new Set(),   // intr: see tkill
      get mask() { const t = P.curTid || 0; return masks.has(t) ? masks.get(t) : masks.get(0); },
      set mask(v) { masks.set(P.curTid || 0, v); } };
    this.timers = new Map();         // which(0=ITIMER_REAL) -> {deadline, intervalMs, to}
    this.stopped = 0; this.stopReported = false; this.contWaiters = [];
    this.cred = { uid: 0, euid: 0, suid: 0, gid: 0, egid: 0, sgid: 0, groups: [] }; // root by default
    this.shmAt = new Map();          // SysV shm attachments: base -> segment
    this.futexWaiters = new Map();   // pthread futexes: uaddr -> [{fin, addr, gone, woken}] (see sysAsync 'futex')
    this.curTid = 0;                 // tid of the thread whose syscall is being served (0 = main)
    this.umask = 0o22;
    procs.set(this.pid, this);
  }
  retire() {
    smGone(this);
    // 8, not 16: with less garbage per process start V8 collects less often by itself. Only when a
    // memory was really let go since the last nudge (or every 64th): with workers and memories
    // recycled there is nothing for the collector to find, and the 8 x 32 MB buffers were ~0.2 ms
    // of every process in a $(...) loop (2026-12-14).
    if ((++retireN & 7) === 0 && (deadMemLost !== retireNudgeLost || (retireN & 63) === 0)) { retireNudgeLost = deadMemLost; gcNudge(); }
    if (this.ppid && this.ppid !== this.pid) { const c = procCpu(this); exitRu.set(this.pid, { u: c.u + (this.cu || 0), s: c.s + (this.cs || 0) }); }
    if (lockTab.size) { const me = this.pid; procs.delete(this.pid);
      lockDrop((f, l) => (l.kind === 'posix' && l.owner === me) || (l.kind !== 'posix' && !ofdLive(l.owner))); }
    rmEntry(`/.wali_env_${this.pid}`); // else one env file per exec'd process accumulates in / forever
    procs.delete(this.pid); slotFreed();
    if (this.ppid && this.ppid !== this.pid) addZombie(this.pid, procs.get(this.ppid), this.pgid);
    for (const [zp, z] of zombies) if (z.ppid === this.pid) { zombies.delete(zp); exitRu.delete(zp); }   // init reaps our unreaped children
    for (const t of this.timers.values()) if (t.to) clearTimeout(t.to);
    this.timers.clear();
    const w = this.sig.waiters; this.sig.waiters = []; for (const f of w) f('sig');
  }
  pollTimers() {
    if (!this.timers.size) return;
    const now = Date.now();
    for (const [which, t] of this.timers) {
      if (t.deadline && now >= t.deadline) {
        // Cancel the OTHER source before delivering. Without this the pending
        // setTimeout still fired after we deleted the entry, so one one-shot timer
        // delivered SIGALRM twice.
        if (t.to) { clearTimeout(t.to); t.to = null; }
        if (t.intervalMs > 0) { t.deadline = now + t.intervalMs;
                                if (t.fire) t.to = setTimeout(t.fire, t.intervalMs); }
        else this.timers.delete(which);
        postSignal(this, SIG.ALRM);
      }
    }
  }
  armItimer(which, valueMs, intervalMs) {
    const old = this.timers.get(which);
    if (old && old.to) clearTimeout(old.to);
    this.timers.delete(which);
    if (valueMs <= 0) return;
    const t = { deadline: Date.now() + valueMs, intervalMs, to: null };
    {
      const fire = () => { postSignal(this, SIG.ALRM);
        if (t.intervalMs > 0) { t.deadline = Date.now() + t.intervalMs; t.to = setTimeout(fire, t.intervalMs); }
        else this.timers.delete(which); };
      t.fire = fire;              // so pollTimers can re-arm the other source
      t.to = setTimeout(fire, valueMs);
    }
    this.timers.set(which, t);
  }
  predeliver() {
    // Worker model: delivery needs the guest's own thread, so the serve loop drives it
    // through predeliverAsync/callGuest. Consuming the queue here would swallow the
    // signal and warn about --export-table instead.
    if (this.callGuest) return null;
    if (!this.sig.pending.size) return null;
    // After a handler runs, scan again: a signal raised WHILE it ran (blocked then) is
    // delivered as the handler returns, as on Linux -- not at some later syscall the program
    // may never make (git's sigchain re-raises SIGTERM to reach the next handler, then the
    // default action; test-tool exited 0 instead of dying by the signal).
    for (let rescan = 0; rescan < 64; rescan++) { let ran = false;
    for (const sig of [...this.sig.pending]) {
      if (this.sig.mask & (1n << BigInt(sig - 1))) continue;
      this.sig.pending.delete(sig);
      const h = this.sig.handlers.get(sig);
      if (h && isSigIgn(h.ptr)) continue;                    // SIG_IGN
      if (h && isSigHandler(h.ptr) && sig !== SIG.KILL) {
        const table = this.inst && this.inst.exports.__indirect_function_table;
        if (table) {
          try { table.get(h.ptr)(sig); this.sigDelivered = true;
            if (!(h.flags & 0x10000000)) this.sigAllRestart = false; // !SA_RESTART
            ran = true; break; }
          catch (e) { post(`[host] signal handler trap pid ${this.pid} sig ${sig}: ${e}\n`, 2); }
        } else if (!this.warnedNoTable) { this.warnedNoTable = true;
          post(`[host] pid ${this.pid} (${(this.argv||[]).slice(0,2).join(' ')}): handler set for signal ${sig} but binary lacks --export-table; default action\n`, 2); }
      }
      if (SIG_DFL_IGNORE.has(sig)) continue;
      if (SIG_STOPPERS.has(sig)) {                           // job control: park until SIGCONT
        if (!this.inChild()) { this.stopped = sig; this.stopReported = false; notifyStopped(this); }
        continue;
      }
      if (this.inChild()) return this.parkChild({ exited: SIGEXIT + sig });
      throw new ExitError(SIGEXIT + sig, true);   // the whole process, whichever thread took it
    }
    if (!ran) break; }
    return null;
  }
  // Async delivery: run the handler in the guest worker (callGuest), where it sits on
  // the instance's own thread and its syscalls come back here as ordinary requests.
  // This is what makes busybox ping (SIGALRM handler -> sendto) work. Every process
  // runs on its own worker, so callGuest is always set for anything that can carry a
  // handler; a guest whose binary lacks --export-table takes the default action.
  async predeliverAsync() {
    if (!this.sig.pending.size) return null;
    for (let rescan = 0; rescan < 64; rescan++) { let ran = false;   // see predeliver
    for (const sig of [...this.sig.pending]) {
      if (this.sig.mask & (1n << BigInt(sig - 1))) continue;
      this.sig.pending.delete(sig);
      const h = this.sig.handlers.get(sig);
      if (h && isSigIgn(h.ptr)) continue;                    // SIG_IGN
      if (h && isSigHandler(h.ptr) && sig !== SIG.KILL) {
        if (this.callGuest && this._plan && !this._plan.table) {
          // Worker model, binary linked without --export-table: there is no way to reach
          // the handler, so fall through to the default action -- but SAY SO. This used to
          // be a silent downgrade (the warning below sits in the !callGuest branch, which
          // this path never reaches), so a program whose handler was simply unreachable
          // looked like one whose signal never arrived. bin/cc passes --export-table now;
          // this stays for binaries built elsewhere.
          if (!this.warnedNoTable) { this.warnedNoTable = true;
            post(`[host] pid ${this.pid} (${(this.argv || []).slice(0, 2).join(' ')}): signal ${sig} has a handler but this binary exports no __indirect_function_table (link with -Wl,--export-table) -- taking the DEFAULT action instead
`, 2); }
        } else if (this.callGuest && this.curTid && this.curTid !== this.pid) {
          // Woken on one of the process's OTHER threads (a futex or ppoll the signal
          // interrupted): leave the signal pending for the main thread's next syscall.
          // callGuest drives the MAIN thread's control block. From here it overwrote a
          // request the main thread had just posted: the handler ran, the request was
          // never served, and both sides waited forever -- xfce4-terminal froze when its
          // shell exited (closing it with the window's X: "not responding").
          this.sig.pending.add(sig); continue;
        } else if (this.callGuest) {
          // The instance is on another thread; ask it to run the handler.
          const savedMask = this.sig.mask;
          this.sig.mask |= (1n << BigInt(sig - 1)) | BigInt(h.mask || 0n);
          try { await this.callGuest(h.ptr, sig); this.sigDelivered = true;
            if (!(h.flags & 0x10000000)) this.sigAllRestart = false;
            ran = true; break; }
          catch (e) { if (e instanceof ExitError) throw e;
            post(`[host] signal handler trap pid ${this.pid} sig ${sig}: ${e}\n`, 2); }
          finally { this.sig.mask = savedMask; }
        } else if (!this.warnedNoTable) { this.warnedNoTable = true;
          post(`[host] pid ${this.pid} (${(this.argv||[]).slice(0,2).join(' ')}): handler set for signal ${sig} but binary lacks --export-table; default action\n`, 2); }
      }
      if (SIG_DFL_IGNORE.has(sig)) continue;
      // Job control was COSMETIC: a stopper set P.stopped and told the parent (so ^Z made
      // the shell print "Stopped" and hand back the prompt) but the child NEVER stopped
      // running. contWaiters was initialised and drained by SIGCONT, yet nothing ever
      // pushed to it, so no code path waited for one. Measured: a `kill -STOP` on a busy
      // job kept writing straight through it -- 9652 bytes before the stop, 20944 after,
      // 32532 later still.
      // Now it really parks: this is the ASYNC delivery path, so the syscall simply does
      // not return until SIGCONT drains contWaiters (line ~579). The kernel is an async
      // syscall server, so a parked process costs nothing while it waits.
      // NB the SYNC twin (predeliver) cannot await and still only sets the flag; a process
      // spinning in pure computation therefore parks at its next BLOCKING syscall, not
      // instantly. That is fine for builds, which are syscall-bound, but it is why the
      // caller must keep a kill fallback for a genuine runaway.
      if (SIG_STOPPERS.has(sig)) {
        if (!this.inChild()) {
          this.stopped = sig; this.stopReported = false; notifyStopped(this);
          await new Promise((res) => { this.contWaiters.push(res); });
        }
        continue;
      }
      if (this.inChild()) return this.parkChild({ exited: SIGEXIT + sig });
      throw new ExitError(SIGEXIT + sig, true);   // the whole process, whichever thread took it
    }
    if (!ran) break; }
    return null;
  }
  async onSigWakeAsync(restartable) {   // deliver pending signals (handlers run in the guest worker), then EINTR or restart
    if (this.sig.intr.size && this.sig.intr.delete(this.curTid)) return err(E.INTR);
    this.sigDelivered = false; this.sigAllRestart = true;
    const dv = await this.predeliverAsync(); if (dv !== null) return dv;
    if (!this.sigDelivered) return null;
    return (restartable && this.sigAllRestart) ? null : err(E.INTR);
  }
  // A WISP socket's connect result (wisp-worker.js connState): 0 connected, -EAGAIN still
  // connecting, or -errno it failed with. connect() used to return 0 as soon as the CONNECT went
  // out, so every port looked open (nmap -sT) and a refused connection read as a hang-up. A
  // failure stays in h.sock.failed (poll reports POLLERR|POLLHUP from then on) and in
  // h.sock.soError until SO_ERROR (or connect) reads it, as on Linux.
  sockConn(h) {
    const k = h.sock; if (!k.connecting) return k.failed ? -k.failed : 0;
    const br = initWisp(), r = br.call(br.OP.CONNSTATE, k.id, 0, 0).res;
    if (r === -E.AGAIN) return r;
    k.connecting = false;
    // EINVAL: a wisp-worker.js without CONNSTATE (connected, as before); EBADF: no such stream
    if (r < 0 && r !== -E.INVAL && r !== -E.BADF) { k.failed = -r; k.soError = -r; }
    return k.failed ? -k.failed : 0;
  }
  // Wait until a WISP socket is readable or a signal arrives. Polls the bridge
  // on a short timer and races it against a pending signal so a stuck recv stays
  // interruptible by ^C. Returns an EINTR (or restart) sentinel, or null once readable.
  async sockWait(h) {
    const tid = this.curTid;   // re-asserted after each wait (see sysAsync)
    const br = initWisp();
    while (true) {
      if (h.sock.icmp) {
        const pg = h.sock.ping;
        if (pg && pg.status === null) { const pk = br.call(br.OP.PINGPOLL, pg.id, 0, 0);
          if (pk.res === 0) { pg.status = 0; return null; }       // got a reply -> recv synthesises it
          if (pk.res !== -11) { pg.status = pk.res; h.sock.ping = null; } } // unreachable: wait for ping's own timeout
      } else {
        const pk = br.call(br.OP.POLL, h.sock.id, 0, 0);
        if (pk.res !== 0) return null;                            // readable, or error/closed -> let S.sys report it
      }
      const w = await this.sigRace(res => setTimeout(() => res('t'), 5));
      if (w === 'sig') { const v = await (this.curTid = tid, this).onSigWakeAsync(true); if (v !== null) return v; }
    }
  }
  // pselect6/ppoll/epoll_pwait: the signal mask that applies only while the call waits. A program
  // blocks a signal, checks its state, then waits with it let through, so none is lost in between
  // (GNU make's jobserver, SIGCHLD: without this `make -j4` slept forever once its children had
  // exited while it waited for a free slot). -> a function that puts the old mask back, or null.
  waitMask(name, a) {
    let p = 0; this.refresh();
    if (name === 'ppoll') p = a[3]; else if (name === 'epoll_pwait') p = a[4];
    else if (name === 'pselect6' && a[5]) p = this.rP(Number(a[5]));   // -> { sigset pointer, its size }
    p = Number(p || 0); if (!p) return null;
    const sg = this.sig, tid = this.curTid || 0, old = sg.mask; sg.mask = BigInt.asUintN(64, this.r64(p));
    return () => { sg.masks.set(tid, old); };   // (this thread's: curTid may be another's by now)
  }
  sigRace(arm) {
    return new Promise((res) => {
      // A waiter leaves the list when it is done, however it ends (woken, timed out, signal): the
      // list was emptied only by a signal, so every futex wait of a threaded program that never
      // got one stayed in it -- 264,086 dead entries after one 3-thread git index-pack.
      let done = false, listed = false;
      const fin = (v) => { if (done) return; done = true;
        if (listed) { const ws = this.sig.waiters, i = ws.lastIndexOf(fin); if (i >= 0) ws.splice(i, 1); }
        res(v); };
      arm(fin); if (!done) { this.sig.waiters.push(fin); listed = true; }
    });
  }
  // poll, select and epoll_wait: wait for any of these waiter lists, a signal ('sig') or ms (false).
  // The waiter leaves every list when the wait ends, however it ends: only a list that fired was
  // emptied, so a server left one waiter per call on each of its quiet connections (wineserver:
  // thousands of them, all run and collected when one did speak; 2026-12-29).
  async waitAny(lists, ms) {
    let cb, t = 0;
    try { return await this.sigRace((fin) => { cb = () => fin(true); for (const l of lists) l.push(cb);
      if (Number.isFinite(ms)) t = setTimeout(() => fin(false), ms); }); }
    finally { if (t) clearTimeout(t); for (const l of lists) { const i = l.lastIndexOf(cb); if (i >= 0) l.splice(i, 1); } }
  }
  // the waiter list of what reading this fd waits for; null: a socket (polled), or nothing to wait for
  waitList(h) {
    if (h.fifo) return h.fifo.readWaiters;
    if (h.spair) return h.spair.rd.readWaiters;
    if (h.pty !== undefined) { const p = ptys.get(h.pty); return h.master ? p.masterWaiters : p.slaveWaiters; }
    if (h.tfd) return h.tfd.waiters;
    if (h.fusedev) return h.fusedev.readWaiters;
    if (h.sock && h.sock.nl) return h.sock.nl.readWaiters;
    if (udpLocalOnly(h)) return h.sock.lq.readWaiters;
    return h.std === 0 ? stdinWaiters : null;
  }
  nextTimerDeadline() {
    let d = 0;
    for (const t of this.timers.values()) if (t.deadline && (!d || t.deadline < d)) d = t.deadline;
    return d;
  }
  sleepMs(name, a) { // handles clock_nanosleep TIMER_ABSTIME
    const abs = name === 'clock_nanosleep' && (a[1] & 1);
    const tp = name === 'nanosleep' ? a[0] : a[2];
    if (!tp) return 0;
    this.refresh();
    const sec = Number(this.r64(tp)), ns = this.tsNs(tp);
    if (!abs) return sec * 1000 + ns / 1e6;
    const nowMs = ((a[0] | 0) === 1 || (a[0] | 0) === 4) ? performance.now() : Date.now();
    return sec * 1000 + ns / 1e6 - nowMs;
  }
  wrTs(p, ms) { this.i64(p, BigInt(Math.floor(ms / 1000))); this.i64(p + 8, BigInt(Math.round((ms % 1000) * 1e6))); }
  wrItimer(p, which) { // struct itimerval as musl passes it: long[4] {interval s, us, value s, us}
    const t = this.timers.get(which);
    const iv = t ? t.intervalMs : 0, rem = t && t.deadline ? Math.max(0, t.deadline - Date.now()) : 0;
    this.wLong(p, 0, Math.floor(iv / 1000)); this.wLong(p, 1, Math.round((iv % 1000) * 1000));
    this.wLong(p, 2, Math.floor(rem / 1000)); this.wLong(p, 3, Math.round((rem % 1000) * 1000));
  }
  pollTfd(_t) { /* timerfd expirations are driven by the setTimeout armed in timerfd_settime */ }
  selectReady(fd, forWrite) { // one fd's readiness, for select() (mirrors poll's logic)
    const h = this.fds.get(fd);
    if (!h) return true;                                  // report ready; the read/write reports EBADF
    if (h.sock && h.sock.id && (h.sock.connecting || h.sock.failed)) { const c = this.sockConn(h);
      if (c === -E.AGAIN) return false;                   // still connecting
      if (c < 0) return true; }                           // the connect failed: readable and writable (SO_ERROR says why)
    if (forWrite) return true;                            // pipes/sockets buffer unboundedly here
    if (h.std === 0) return stdinChunks.length > 0 || stdinEOF;
    if (h.std !== undefined) return true;
    if (h.fifo) return h.fifo.chunks.length > 0 || fifoEOF(h.fifo);
    if (h.spair) return h.spair.rd.chunks.length > 0 || h.spair.rd.writers <= 0;
    // A listening socket is "readable" when a connection is waiting, which is how a
    // poll/select-driven server (rather than a blocking-accept one) learns to accept.
    if (h.sock && h.sock.local && h.sock.listener) return h.sock.local.backlog.length > 0;
    if (h.pty !== undefined) { const p = ptys.get(h.pty); return h.master ? p.toMaster.length > 0 : (p.toSlave.length > 0 || !!p.slaveEof); }
    if (h.tfd) { this.pollTfd(h.tfd); return h.tfd.count > 0; }
    if (h.fusedev) return h.fusedev.q.length > 0 || h.fusedev.ended;
    if (h.ep) return this.epollPeek(h.ep);                // epoll fd: readable when epoll_wait would report
    // (these two fell to the last line, always ready: Chromium's network watcher, told to read a netlink socket
    //  with nothing in it, asked again at once, for as long as it ran: 58,000 rounds a launch, 2026-12-30)
    if (h.sock && h.sock.nl) return h.sock.nlq.length > 0;
    if (udpLocalOnly(h)) return h.sock.lq.pkts.length > 0;
    if (h.sock && h.sock.icmp) { const pg = h.sock.ping;
      if (pg && pg.status === null) { const pk = initWisp().call(initWisp().OP.PINGPOLL, pg.id, 0, 0);
        if (pk.res === 0) pg.status = 0; else if (pk.res !== -11) pg.status = pk.res; }
      return !!(pg && pg.status === 0); }
    if (h.sock && h.sock.id) { const pk = initWisp().call(initWisp().OP.POLL, h.sock.id, 0, 0); return pk.res !== 0; }
    return true;
  }
  // An fd whose readiness never changes here: regular and /proc files, directories.
  fdStatic(h) { return !!h && !(h.std === 0 || h.fifo || h.spair || h.sock || h.pty !== undefined || h.tfd || h.fusedev || h.ep); }
  // The events one epoll item reports now; `commit` records what EPOLLET/EPOLLONESHOT consumed.
  epollItem(fd, it, commit) {
    let re = 0;
    if (!this.fds.has(fd)) re |= 0x10;                                   // EPOLLHUP for a closed fd
    else { const h = this.fds.get(fd), c = h && h.sock && h.sock.id && (h.sock.connecting || h.sock.failed) ? this.sockConn(h) : 0;
           if (c === -E.AGAIN) { /* still connecting: nothing yet */ }
           else if (c < 0) re |= (it.events & 1) | 0x18;                 // the connect failed: EPOLLERR|EPOLLHUP
           else { if ((it.events & 1) && this.selectReady(fd, false)) re |= 1;  // EPOLLIN
                  if (it.events & 4) re |= 4; } }                        // EPOLLOUT: always writable here
    // EPOLLET: a static fd and EPOLLOUT (always writable) are reported once, not on every wait.
    // Level reporting spun libmount's monitor (glib's GUnixMountMonitor): it drains
    // /proc/self/mountinfo with `while (epoll_wait(fd, ev, 1, 0) > 0)`, so thunar and xfdesktop's
    // icons never started. Fifos/sockets/ptys keep level reporting (an ET reader drains to EAGAIN).
    if (it.events & 0x80000000) {
      const edge = this.fdStatic(this.fds.get(fd)) ? re : (re & 4), fresh = edge & ~(it.etSeen || 0);
      if (commit) it.etSeen = edge;
      if (edge && !fresh) re &= ~edge;
    }
    if (it.events & 0x40000000) { if (it.fired) re = 0; else if (re && commit) it.fired = true; } // EPOLLONESHOT: off until EPOLL_CTL_MOD
    return re;
  }
  epollEval(ep, evp, maxev) { // write ready epoll_events (x86_64 PACKED layout: events u32 @0, data u64 @4, stride 12)
    this.refresh(); let n = 0;
    for (const [fd, it] of ep) {
      if (n >= maxev) break;
      const re = this.epollItem(fd, it, true);
      if (re) { this.i32(evp + n * 12, re); this.i64(evp + n * 12 + 4, it.data); n++; }
    }
    return n;
  }
  // poll()/select() on an epoll fd: readable when epoll_wait would report something. It was
  // "always ready": glib polls libmount's monitor fd (mountinfo + an inotify fd) at default
  // priority, so the main loop spun and starved GTK's redraws (thunar mapped a window and never
  // painted it). `wait` (poll's wait lists) gets the waiters of nested fds that are not ready.
  epollPeek(ep, wait) {
    let ready = false;
    for (const [fd, it] of ep) {
      if (this.epollItem(fd, it, false)) { ready = true; continue; }
      const h = wait && (it.events & 1) && this.fds.get(fd);
      if (!h) { const hs = wait && (it.events & 4) && this.fds.get(fd); if (hs && hs.sock && hs.sock.connecting) wait.sock = true; continue; }   // EPOLLOUT on a connecting socket: ticker
      if (h.std === 0) wait.stdin = true;
      else if (h.fifo) wait.fifos.push(h.fifo);
      else if (h.spair) wait.fifos.push(h.spair.rd);
      else if (h.tfd) wait.ptys.push(h.tfd.waiters);
      else if (h.pty !== undefined) { const p = ptys.get(h.pty); if (p) wait.ptys.push(h.master ? p.masterWaiters : p.slaveWaiters); }
      else if (h.fusedev) wait.fifos.push(h.fusedev);
      else if (h.sock && h.sock.nl) wait.fifos.push(h.sock.nl);
      else if (h.sock || h.ep) wait.sock = true;                       // ticker
    }
    return ready;
  }
  selectParse(name, a) { // shared select/pselect6 decode: fd lists + timeout ms (-1 = infinite)
    this.refresh();
    const nfds = Math.min(Math.max(a[0] | 0, 0), 1024), rp = a[1], wp = a[2], ep = a[3], tp = a[4]; // FD_SETSIZE clamp (garbage nfds must not scan gigabits)
    const bit = (p, fd) => p ? (this.u8[p + (fd >> 3)] >> (fd & 7)) & 1 : 0;
    const rd = [], wr = [];
    for (let fd = 0; fd < nfds; fd++) { if (bit(rp, fd)) rd.push(fd); if (bit(wp, fd)) wr.push(fd); }
    let tmo = -1;
    // musl passes the timeout as long[2] {s, us} (select) or {s, ns} (pselect6)
    if (tp) { const s = this.rLong(tp, 0), x = this.rLong(tp, 1); tmo = s * 1000 + x / (name === 'select' ? 1000 : 1e6); }
    const nb = (nfds + 7) >> 3;
    const commit = () => { this.refresh(); let n = 0;
      for (const p2 of [rp, wp, ep]) if (p2) this.u8.fill(0, p2, p2 + nb);
      for (const fd of rd) if (this.selectReady(fd, false)) { this.u8[rp + (fd >> 3)] |= 1 << (fd & 7); n++; }
      for (const fd of wr) if (this.selectReady(fd, true)) { this.u8[wp + (fd >> 3)] |= 1 << (fd & 7); n++; }
      return n; };
    return { rd, wr, tmo, commit };
  }
  allocFd() { let g = 0; while (this.fds.has(g)) g++; return g; } // POSIX lowest-free fd
  bumpFifo(h) { if (h && h.fifo) { if (h.end === 'w') h.fifo.writers++; else if (h.end === 'r') { h.fifo.readers++; if (h.alsoW) h.fifo.writers++; } } else if (h && h.spair) { h.spair.wr.writers++; h.spair.rd.readers++; } else if (h && (h.fusedev || h.fuse)) fuseFdRetain(h); else if (h && h.ino) h.ino.refs++; }
  refresh() { const buf = this.memory.buffer; if (this.membuf !== buf || (this.u8 && this.u8.byteLength !== buf.byteLength)) { this.membuf = buf; this.u8 = new Uint8Array(buf); this.dv = new DataView(buf); } }
  // (the last one decoded is kept for the rest of the same syscall, kSerial: a path syscall decoded its
  //  path in sysPathCheck and again in its handler)
  cstr(p) { p >>>= 0; if (p === this._csP && this._csN === kSerial) return this._csS;
    this.refresh(); const u = this.u8, n = u.length; let e = p, hi = 0; while (e < n && u[e] !== 0) hi |= u[e++];
    // a short ASCII string straight from the shared memory; TextDecoder needs a copy first (it refuses SAB views)
    const s = hi < 128 && e - p <= 256 ? String.fromCharCode.apply(null, u.subarray(p, e)) : td.decode(u.slice(p, e));
    this._csP = p; this._csN = kSerial; this._csS = s; return s; }   // (stops at the end of memory: a bad pointer is not an endless loop)
  wbytes(p, b) { this.refresh(); this.u8.set(b, p); this._csP = -1; }   // (a write to the guest's memory drops cstr's memo)
  wstr(p, s, max) { const b = te.encode(s); const n = max ? Math.min(b.length, max - 1) : b.length; this.wbytes(p, b.subarray(0, n)); this.u8[p + n] = 0; return n; }
  // argv/env strings: bytes, not UTF-8 (bdec/benc)
  cstrB(p) { this.refresh(); let e = p; while (this.u8[e] !== 0) e++; return bdec(this.u8.slice(p, e)); }
  wstrB(p, s) { const b = benc(s); this.wbytes(p, b); this.u8[p + b.length] = 0; return b.length; }
  i64(p, v) { this.refresh(); this.dv.setBigInt64(p, BigInt(v), true); }
  i32(p, v) { this.refresh(); this.dv.setInt32(p, Number(v), true); }
  r32(p) { this.refresh(); return this.dv.getInt32(p, true); }
  r64(p) { this.refresh(); return this.dv.getBigInt64(p, true); }
  // C long in this process's ABI (makeImports reads it from the module): WALI's wasm32 has a
  // 64-bit long, walios ILP32 binaries (custom section wali.abi = "ilp32") a 32-bit one.
  // Element i of a long[] (musl passes select/ppoll/itimer/rusage times as long[]), and a
  // timespec's tv_nsec: a long after the 64-bit tv_sec, whose other half is ILP32 padding.
  get L() { return this.ilp32 ? 4 : 8; }
  // LP64 processes (wali.abi "lp64": Go's linux/wasm, which uses linux/amd64's struct
  // layouts) keep pointers and size_t in 8-byte struct slots; C binaries use 4.
  get P() { return this.lp64 ? 8 : 4; }
  rP(p) { this.refresh(); return this.lp64 ? Number(this.dv.getBigUint64(p, true)) : this.r32(p); }
  wP(p, v) { this.refresh(); if (this.lp64) this.dv.setBigUint64(p, BigInt(v), true); else this.i32(p, v); }
  iovAt(base, i) { const P = this.P; return [this.rP(base + i * 2 * P), this.rP(base + i * 2 * P + P)]; }   // iovec[i] -> [base, len]
  // msghdr: name, namelen, iov, iovlen, control, controllen, flags; cmsghdr header size
  get msg() { return this.lp64 ? { name: 0, namelen: 8, iov: 16, iovlen: 24 } : { name: 0, namelen: 4, iov: 8, iovlen: 12 }; }
  rLong(p, i = 0) { this.refresh(); return this.ilp32 ? this.dv.getInt32(p + 4 * i, true) : Number(this.dv.getBigInt64(p + 8 * i, true)); }
  // struct rusage as the kernel ABI lays it out: ru_utime/ru_stime as {long sec, long usec}
  // then 14 longs (musl converts to its time64 timeval on 32-bit). Times in ms.
  putRusage(p, uMs, sMs) {
    if (!p) return; this.refresh(); this.u8.fill(0, p, p + 18 * this.L);
    const tv = (i, ms) => { const us = Math.max(0, Math.round(ms * 1000)); this.wLong(p, i, Math.floor(us / 1e6)); this.wLong(p, i + 1, us % 1e6); };
    tv(0, uMs); tv(2, sMs);
  }
  wLong(p, i, v) { this.refresh(); if (this.ilp32) this.dv.setInt32(p + 4 * i, Number(v), true); else this.dv.setBigInt64(p + 8 * i, BigInt(v), true); }
  tsNs(p) { return this.rLong(p + 8); }
  // struct msghdr / cmsghdr: 64-bit long pads msg_iovlen and msg_controllen to 8 bytes and the
  // cmsghdr header to 16; ILP32 has neither pad.
  get msgCtl() { return this.lp64 ? { ctl: 32, ctllen: 40, flags: 48, hdr: 16 } : this.ilp32 ? { ctl: 16, ctllen: 20, flags: 24, hdr: 12 } : { ctl: 20, ctllen: 24, flags: 32, hdr: 16 }; }
  rPtrArray(p) { const out = []; for (;;) { const q = this.rP(p); if (!q) break; out.push(this.cstrB(q)); p += this.P; } return out; }
  // An envp: a shell passes the same environment to every command it starts, and decoding it
  // string by string was ~0.04 ms of each posix_spawn (2026-12-14). Entries whose bytes match
  // the last call's are reused; all of them matching returns the very same array (envBytes
  // then skips its key too).
  rEnvArray(p) {
    this.refresh(); const u = this.u8, n = u.length;
    const C = this._envC || (this._envC = { raw: [], strs: [], arr: null });
    const out = []; let same = true;
    for (let i = 0; ; i++, p += this.P) {
      const q = this.rP(p) >>> 0; if (!q) break;
      let e = q; while (e < n && u[e] !== 0) e++;
      const r = C.raw[i];
      let eq = r !== undefined && r.length === e - q;
      if (eq) for (let k = 0, L = r.length; k < L; k++) if (r[k] !== u[q + k]) { eq = false; break; }
      if (eq) out.push(C.strs[i]);
      else { const b = u.slice(q, e); C.raw[i] = b; C.strs[i] = bdec(b); out.push(C.strs[i]); same = false; }
    }
    if (same && C.arr && C.arr.length === out.length) return C.arr;
    C.raw.length = out.length; C.strs.length = out.length; C.arr = out;
    return out;
  }
  // A syscall's path, with symlinks in its PARENT components resolved (the last one is left for
  // the caller: open/stat follow it, lstat/unlink/rename/mkdir do not) -- what Linux does for
  // every path argument. mkdir/unlink/rmdir/rename took the path literally, so `mkdir
  // there/sub` with `there` a symlink worked by accident in RAM and failed on the OPFS mount
  // (git checkout-index --prefix=<symlinked dir>/: "cannot create directory ... Is a directory").
  atPath(dirfd, s) {
    let p;
    if (s.startsWith('/')) p = norm(s, '/');
    else if ((dirfd | 0) === -100) p = norm(s, this.cwd.p);
    else { const h = this.fds.get(dirfd); p = norm(s, h && h.path && (h.dir || dirs.has(h.path) || (h.fuse && h.fuse.dir)) ? h.path : this.cwd.p); }   // h.dir: /proc is in no table, and openat(proc_fd, "100") looked in the cwd
    if (bindLive) p = bindXlate(p);
    // /dev/fd is Linux's symlink to /proc/self/fd: bash's process substitution hands the
    // command /dev/fd/63 (bats: `done < <(...)`), and `cat /dev/fd/0` is an old idiom. It
    // did not exist (ENOENT).
    if (p === '/dev/fd' || p.startsWith('/dev/fd/')) p = '/proc/self' + p.slice(4);
    // A trailing slash names the DIRECTORY, so a final symlink is followed even by lstat
    // (POSIX path resolution): `stat link/`, `ls -ld link/` see the directory.
    if (s.length > 1 && s.endsWith('/')) return this.follow(p);
    return this.followDir(p);
  }
  // ---- wasm dynamic linking: load a CPython C-extension .so (a PIC wasm side module) ----
  // Shares the interpreter's linear memory + growable table; resolves env.<Py*> from the
  // MAIN module's exports; bump-allocates the module's own data/table region. dlopen()/dlsym()
  // in the guest (wali_dlfcn.c) upcall here via env.__wali_dlopen / env.__wali_dlsym.
  // ---- anonymous mmap pool ----
  // wasm linear memory only ever GROWS, so a no-op munmap means a malloc/free-heavy
  // guest never reuses anything: musl's mallocng creates and destroys size-class
  // groups constantly, each one a fresh mmap, each mmap a memory.grow. Measured in
  // Chrome before this pool: ~226us for a 1KB bytearray and ~7.7ms for 1MB, which is
  // what made `import pandas` exceed 120s in the browser while taking ~3s on the node
  // host. Recycling regions turns the common case into a free-list hit with no grow.
  mmapAlloc(len) {
    const need = Math.max(PAGE, Math.ceil(len / PAGE) * PAGE);
    const fl = mmapPool ? this.mmapFree : [];
    for (let i = 0; i < fl.length; i++) {
      if (fl[i].len < need) continue;
      const base = fl[i].base;
      const z = fl[i].z;
      if (fl[i].len === need) fl.splice(i, 1); else { fl[i].base += need; fl[i].len -= need; }
      this.refresh();
      if (!z) memZero(this.memory, this.u8, base, need);   // an anonymous mapping must read as zero (z: never written since the grow)
      this.mmapLive.set(base, need);
      return base;
    }
    // Past the program's OWN maximum: malloc gets NULL, and that says nothing about the device. It
    // used to reach memory.grow, whose failure was learned as the device's ceiling: after one
    // MemoryError in a python on an iPhone (128 MB a process) no command could start for a minute.
    this.refresh();
    if (this.membuf.byteLength + need > this.mmapMaxBytes()) return -E.NOMEM;
    if (!footprintRoom(need)) return -E.NOMEM;   // the tab's budget
    // GROW AHEAD. memory.grow costs ~80-110 us per call whatever its size (V8, shared memory,
    // 2026-12-14): python3 grew 64 KB at a time, 83-88 times (7.4 ms) per start. Grow by a sixteenth
    // of the memory (256 KB-8 MB: python3 now grows 4-8 times, a busybox memory ends ~0.5 MB bigger) and keep the rest as free mapping space marked zero (fresh pages
    // are), so handing it out later neither grows nor fills. Falls back to the exact size at
    // the module maximum or the footprint budget.
    // The base is what grow() returns (the old size), never the byteLength read here (only the
    // ahead size uses it): the memory is shared, and the process's thread workers grow it too
    // (side-module TLS blocks, dlopen) -- between a read and the grow, both sides took the same
    // pages (HiGHS's MIP threads: heap corruption in scipy.optimize.milp).
    this.refresh();
    const size = this.membuf.byteLength;
    let grow = need, base;
    const ahead = Math.min(8 << 20, Math.max(256 << 10, Math.ceil(size / 16 / PAGE) * PAGE));
    if (mmapPool && ahead > need && size + ahead <= this.mmapMaxBytes() && footprintRoom(ahead, null, 'ahead')) grow = ahead;
    try { base = this.memory.grow(grow / PAGE) * PAGE; }
    catch (e) { if (grow === need) { if (size + need <= this.mmapMaxBytes()) noteMemCeil(true); return -E.NOMEM; } grow = need; try { base = this.memory.grow(need / PAGE) * PAGE; } catch (e2) { if (size + need <= this.mmapMaxBytes()) noteMemCeil(true); return -E.NOMEM; } }   // the tab is out of memory or address space: malloc gets NULL
    this.refresh();
    this.mmapLive.set(base, need);
    if (grow > need) this.mmapFreeAdd(base + need, grow - need, true);
    return base;
  }
  // ---- mmap at an address (MAP_FIXED, MAP_FIXED_NOREPLACE, hints) ----
  // Linear memory has three kinds of bytes: live mappings (mmapLive), free mapping space
  // (mmapFree, plus everything past the current end of memory, up to the module's maximum), and
  // the rest -- the binary's data, its stack, brk, side modules -- which a hint or
  // MAP_FIXED_NOREPLACE must treat as taken. MAP_FIXED takes the range whatever it holds, as on
  // Linux (it replaces mappings; clobbering the program's own data is the program's business).
  // Addresses are byte-exact; lengths round up to 4 KB (Linux's page).
  mmapRangeFree(addr, end) {
    this.refresh();
    const size = this.membuf.byteLength, fl = this.mmapFree;
    let pos = addr;
    while (pos < end) {
      if (pos >= size) return this.memory.buffer.byteLength + (end - pos) <= this.mmapMaxBytes();
      let lo = 0, hi = fl.length - 1, hit = null;
      while (lo <= hi) { const mid = (lo + hi) >> 1, b = fl[mid]; if (pos < b.base) hi = mid - 1; else if (pos >= b.base + b.len) lo = mid + 1; else { hit = b; break; } }
      if (!hit) return false;
      pos = hit.base + hit.len;
    }
    return true;
  }
  mmapMaxBytes() {
    const got = memMax.get(this.memory); if (got) return got * PAGE;
    if (this._mmapMax === undefined) {
      let pages = 65536;   // 4 GB: wasm32's ceiling when the module states no maximum
      const lim = modSharedMem.get(this.modKey); if (lim && lim.maximum) pages = lim.maximum;
      if (LOWMEM) pages = Math.max(Math.min(pages, 2048), (lim && lim.initial) || 0);   // as getSharedMemory makes it
      this._mmapMax = pages * PAGE;
    }
    return this._mmapMax;
  }
  // Make [addr, end) a live mapping: grow memory to cover it, take it out of the free list and
  // out of any live mapping it overlaps (those are split, as munmap would), zero it.
  // false = beyond the module's maximum memory.
  mmapClaim(addr, end) {
    this.refresh();
    const size = this.membuf.byteLength;
    if (end > size) {
      const pages = Math.ceil((end - size) / PAGE);
      if (size + pages * PAGE > this.mmapMaxBytes()) return false;
      if (!footprintRoom(pages * PAGE)) return false;   // iOS footprint budget
      let old;
      try { old = this.memory.grow(pages) * PAGE; } catch (_) { noteMemCeil(true); return false; }
      this.refresh();
      // A thread worker grew the shared memory since the read above (see mmapAlloc): the pages
      // this grow added start later. They are free mapping space; try again from the new end.
      if (old !== size) { this.mmapFreeAdd(old, pages * PAGE, true); return this.mmapClaim(addr, end); }
      // the new memory past the range (and before it, when the address was a hint past the end)
      // is free mapping space -- ours only up to what this grow added
      const nsize = old + pages * PAGE;
      if (addr > size) this.mmapFreeAdd(size, addr - size, true);
      if (nsize > end) this.mmapFreeAdd(end, nsize - end, true);
    }
    // out of the free list
    const fl = this.mmapFree, out = [];
    for (const b of fl) {
      const be = b.base + b.len;
      if (be <= addr || b.base >= end) { out.push(b); continue; }
      if (b.base < addr) out.push({ base: b.base, len: addr - b.base, z: b.z });
      if (be > end) out.push({ base: end, len: be - end, z: b.z });
    }
    this.mmapFree = out;
    // out of overlapping live mappings
    for (const [b, l] of [...this.mmapLive]) {
      const be = b + l;
      if (be <= addr || b >= end) continue;
      this.mmapLive.delete(b);
      if (b < addr) this.mmapLive.set(b, addr - b);
      if (be > end) this.mmapLive.set(end, be - end);
    }
    this.mmapLive.set(addr, end - addr);
    this.refresh(); memZero(this.memory, this.u8, addr, end - addr);
    return true;
  }
  // a fresh program on a memory an earlier one grew (a recycled worker's, a handed-on dead one):
  // the part past the initial size is free mapping space, not lost
  seedGrownTail() {
    try { const lim = modSharedMem.get(this.modKey); if (!lim || !mmapPool || this.mmapFree.length || this.mmapLive.size) return;
      const n0 = lim.initial * PAGE, n = this.memory.buffer.byteLength;
      // THE FORK BUFFER COMES OUT OF THE TAIL (2026-12-12). Each program that forked grew its memory by
      // the 1 MB unwind buffer; on a reused memory that was 1 MB more every time, until the memory was
      // too big to keep and became garbage (one new memory per command in a shell loop).
      const ab = ASYNC_PAGES * PAGE; this._asyncTail = 0;
      if (n - n0 >= ab) { this._asyncTail = n0; if (n - n0 > ab) this.mmapFreeAdd(n0 + ab, n - n0 - ab); }
      else if (n > n0) this.mmapFreeAdd(n0, n - n0); } catch (_) {}
  }
  // z: the range is known to be all zero (memory grown and never handed out). A merged block is
  // zero only if both halves are.
  keepOnFork(lo, hi) {
    if (this.wipe) this.wipe = this.wipe.flatMap(([x, y]) => (y <= lo || x >= hi ? [[x, y]] : [[x, lo], [hi, y]].filter(([p, q]) => q > p)));
  }
  mmapFreeAdd(base, len, z = false) {
    if (len <= 0) return;
    const fl = this.mmapFree;
    let lo = 0, hi = fl.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (fl[mid].base < base) lo = mid + 1; else hi = mid; }
    fl.splice(lo, 0, { base, len, z });
    if (lo + 1 < fl.length && fl[lo].base + fl[lo].len === fl[lo + 1].base) { fl[lo].len += fl[lo + 1].len; fl[lo].z = fl[lo].z && fl[lo + 1].z; fl.splice(lo + 1, 1); }
    if (lo > 0 && fl[lo - 1].base + fl[lo - 1].len === fl[lo].base) { fl[lo - 1].len += fl[lo].len; fl[lo - 1].z = fl[lo - 1].z && fl[lo].z; fl.splice(lo, 1); }
  }
  mmapLiveOverlaps(addr, end) { for (const [b, l] of this.mmapLive) if (b < end && b + l > addr) return true; return false; }
  // mmap(addr, len, prot, flags, fd, off) -> base or -errno
  mmapDo(addr, len, flags) {
    const FIXED = 0x10, NOREPLACE = 0x100000;
    const need = Math.ceil(len / 4096) * 4096, end = addr + need;
    if (flags & (FIXED | NOREPLACE)) {
      if (addr % 4096) return -E.INVAL;
      if (end > 0x100000000) return -E.NOMEM;
      if ((flags & NOREPLACE) && !(flags & FIXED)) {
        if (!this.mmapRangeFree(addr, end)) return -E.EXIST;
      }
      return this.mmapClaim(addr, end) ? addr : -E.NOMEM;
    }
    // a hint: honoured when the page-aligned range is free mapping space
    if (addr && !(addr % 4096) && end <= 0x100000000 && this.mmapRangeFree(addr, end) && this.mmapClaim(addr, end)) return addr;
    return this.mmapAlloc(len);
  }
  mmapRelease(base, len) {
    const n = Math.max(PAGE, Math.ceil(len / PAGE) * PAGE), end = base + n;
    // A guest may unmap only PART of a mapping (aligned allocators mmap extra and
    // trim the head/tail), so locate the live region that CONTAINS this range and
    // split it. Recycling a range we cannot account for would risk handing the same
    // memory out twice, so an unrecognised release leaks instead: never corrupt.
    let hb = -1, hl = 0;
    for (const [b, l] of this.mmapLive) { if (base >= b && end <= b + l) { hb = b; hl = l; break; } }
    if (hb < 0) return;
    this.mmapLive.delete(hb);
    if (base > hb) this.mmapLive.set(hb, base - hb);          // head stays mapped
    if (end < hb + hl) this.mmapLive.set(end, hb + hl - end); // tail stays mapped
    // Insert in address order with a binary search and coalesce ONLY the immediate
    // neighbours. Re-sorting and re-scanning the whole list on every release is
    // O(n log n) per call, which turns into the dominant cost once a big import has
    // produced thousands of free blocks.
    const fl = this.mmapFree;
    let lo = 0, hi = fl.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (fl[mid].base < base) lo = mid + 1; else hi = mid; }
    fl.splice(lo, 0, { base, len: n, z: false });   // written by the guest: zeroed when handed out again
    if (lo + 1 < fl.length && fl[lo].base + fl[lo].len === fl[lo + 1].base) { fl[lo].len += fl[lo + 1].len; fl.splice(lo + 1, 1); }
    if (lo > 0 && fl[lo - 1].base + fl[lo - 1].len === fl[lo].base) { fl[lo - 1].len += fl[lo].len; fl[lo - 1].z = false; fl.splice(lo, 1); }
  }

  dlopen(guestPath) {
    if (/^lib(c|pthread|rt|m|dl|util|xnet)\.so(\..*)?$/.test(guestPath)) return 0x7fff0000;   // libc itself, as musl's ldso answers (see wali-proc-worker.js LIBC_SELF)
    let _ph = 'resolve';
    try {
      const p = this.follow(this.atPath(-100, guestPath)); opfsFault(p);
      const f = files.get(p); if (!f) throw new Error('not found: ' + p);
      const bytes = fileRead(f, 0, f.size);
      _ph = 'abi'; const mis = abiMismatch(this, bytes, p); if (mis) throw new Error(mis);
      _ph = 'compile';
      const mod = new WebAssembly.Module(bytes);
      const info = parseDylink(mod);
      const exp = this.inst.exports, table = exp.__indirect_function_table;
      let memBase = 0;
      if (info.memsize > 0) {
        // honor the module's required data alignment (dylink memalign, log2) â€” malloc only gives 16B;
        // over-allocate + round up so higher-aligned statics (SIMD/64B) land correctly.
        const align = 1 << (info.memalign || 0);
        // Take the region the way the host's own mmap does (grow at the end of
        // linear memory) instead of calling the guest's malloc. A guest call made from
        // THIS JS frame can park â€” musl's malloc drops into an mmap/brk syscall â€” and
        // that is why dlopen failed for EVERY C extension in the browser while working
        // in the node host (asyncify).
        // memory.grow is a pure JS-side operation, and `case 'mmap'` allocates with
        // exactly this base+grow pattern, so the two allocators stay consistent.
        _ph = 'grow';
        const raw = this.memory.grow(Math.ceil((info.memsize + align) / 65536)) * 65536;   // the old size, atomically (see mmapAlloc)
        memBase = align > 1 ? ((raw + align - 1) & ~(align - 1)) : raw;
        // grown pages are zero, but be explicit: the module's BSS must start zeroed
        this.refresh(); this.u8.fill(0, memBase, memBase + info.memsize);
      }
      const tableBase = table.length;
      if (info.tablesize > 0) table.grow(info.tablesize);
      const Gi = v => new WebAssembly.Global({ value: 'i32', mutable: false }, v >>> 0);
      const BASE = new Set(['memory', '__indirect_function_table', '__stack_pointer', '__memory_base', '__table_base']);
      const env = { memory: exp.memory, __indirect_function_table: table, __stack_pointer: exp.__stack_pointer,
                    __memory_base: Gi(memBase), __table_base: Gi(tableBase) };
      const gotMem = {}, gotFunc = {};
      // Functions this module imports AND defines itself (see dlSelfThunks), bound in wasm.
      const ownFns = new Set(WebAssembly.Module.exports(mod).filter(e => e.kind === 'function').map(e => e.name));
      const selfNames = WebAssembly.Module.imports(mod).filter(im => im.module === 'env' && im.kind === 'function' && !BASE.has(im.name) && exp[im.name] === undefined && ownFns.has(im.name)).map(im => im.name);
      const selfThunk = selfNames.length ? dlSelfThunks(bytes, selfNames) : null;
      for (const im of WebAssembly.Module.imports(mod)) {
        if (im.module === 'env') { if (BASE.has(im.name)) continue; const s = exp[im.name];
          if (s === undefined && selfThunk && selfThunk.fns[im.name]) { env[im.name] = selfThunk.fns[im.name]; continue; }
          if (s === undefined && !unknownSyscalls.has('dlsym:' + im.name)) { unknownSyscalls.add('dlsym:' + im.name); post(`[host] dlopen: unresolved env.${im.name}\n`, 2); }
          // Self-resolving trampoline (parity with the node host loader). A symbol the
          // MAIN doesn't export may still be DEFINED BY THIS .so: libc++ weak template
          // instantiations are imported AND exported by the same module (ft2font's
          // std::__hash_table<...,FT2Font*>::__do_rehash is the canonical case). Binding
          // it to `undefined` is a LinkError; binding it to ()=>0 silently corrupts (a
          // rehash that never allocates -> the next insert indexes a 0-size bucket array
          // -> "memory access out of bounds"). Resolve at CALL time to this module's own
          // export, else another loaded .so's, else throw loudly.
          env[im.name] = (s !== undefined) ? s : ((...a) => {
            const self = inst.exports[im.name];
            if (typeof self === 'function') return self(...a);
            const alt = this.dlHandles.map(h => h.inst.exports[im.name]).find(f => typeof f === 'function');
            if (alt) return alt(...a);
            throw new Error('[host] unresolved dynamic fn: ' + im.name);
          }); }
        else if (im.module === 'GOT.mem') { const s = exp[im.name]; gotMem[im.name] = new WebAssembly.Global({ value: 'i32', mutable: true }, (s && s.value !== undefined) ? s.value : Number(s || 0)); }
        else if (im.module === 'GOT.func') { gotFunc[im.name] = new WebAssembly.Global({ value: 'i32', mutable: true }, this.funcIdx(exp[im.name], { h: -1, name: im.name })); }
      }
      // (a libc function the sysroot declares in the "wali" import module -- the fenv calls --
      // is the main's own export when the main defines it: scipy's boost code calls fegetexceptflag)
      const waliProxy = new Proxy(this.wali || {}, { get: (t, n) => t[n] || (typeof n !== 'string' ? undefined : (typeof exp[n] === 'function' ? exp[n] : (() => { throw new Error('[host] unresolved wali import from side module: ' + n); }))) });
      _ph = 'instantiate';
      const inst = new WebAssembly.Instance(mod, { env, wali: waliProxy, 'GOT.mem': gotMem, 'GOT.func': gotFunc });
      if (selfThunk) selfNames.forEach((n, i) => selfThunk.table.set(i, inst.exports[n]));
      // GOT back-fill, and it MUST run before the relocs. A GOT entry for a symbol the
      // .so defines ITSELF was seeded 0 above (the main has no such export), and
      // __wasm_apply_data_relocs BAKES GOT values into memory (PyMethodDef ml_meth
      // function pointers, type slots) -> a 0 becomes a permanent null function pointer
      // and the first call_indirect traps. This is the Pillow/lxml encoder fix.
      for (const k in gotMem) { const e = inst.exports[k]; if (e && e.value !== undefined) gotMem[k].value = memBase + e.value; }
      for (const k in gotFunc) { if (gotFunc[k].value === 0) { const e = inst.exports[k]; if (typeof e === 'function') gotFunc[k].value = this.funcIdx(e, { h: this.dlHandles.length, name: k }); } }
      _ph = 'apply_data_relocs';
      if (inst.exports.__wasm_apply_data_relocs) inst.exports.__wasm_apply_data_relocs();
      // Thread-locals (C++ EH's __wasm_lpad_context, ...): the .so has its own __tls_base, 0 until
      // __wasm_init_tls points it at a block, and a TLS access at 0 silently corrupts low memory.
      // The block is taken the same way as the data region above.
      let tlsBase = -1, tlsSize = 0;
      if (typeof inst.exports.__wasm_init_tls === 'function') {
        _ph = 'init_tls';
        const ts = inst.exports.__tls_size ? inst.exports.__tls_size.value : 0;
        const ta = Math.max(inst.exports.__tls_align ? inst.exports.__tls_align.value : 16, 16);
        const raw = this.memory.grow(Math.ceil((ts + ta) / 65536) || 1) * 65536;   // the old size, atomically (see mmapAlloc)
        const tb = (raw + ta - 1) & ~(ta - 1);
        this.refresh(); this.u8.fill(0, tb, tb + ts);
        inst.exports.__wasm_init_tls(tb);
        tlsBase = tb; tlsSize = ts;
      }
      _ph = 'call_ctors';
      if (inst.exports.__wasm_call_ctors) inst.exports.__wasm_call_ctors();
      this.refresh();
      { const gf = {}; for (const k in gotFunc) gf[k] = gotFunc[k].value;   // side modules a thread re-links (dl-state)
        (this.dlRecs = this.dlRecs || []).push({ mod, memBase, memSize: info.memsize || 0, tableBase, tlsBase, tlsSize, gotFunc: gf }); }
      this.dlHandles.push({ inst, symCache: new Map() });
      return this.dlHandles.length - 1;
    } catch (e) {
      post('[host] dlopen(' + guestPath + ') failed at [' + (typeof _ph === 'string' ? _ph : '?') + ']: ' + e.message + '\n', 2); return _ph === 'abi' ? -2 : -1;   // -2: wrong ABI (wali_dlfcn.c)
    }
  }
  dlsym(handle, sym) {
    // -1: the whole program (dlopen(NULL), RTLD_DEFAULT; wali_dlfcn.c) -- the main's exports,
    // then each loaded module's, as Linux's global symbol search goes
    if (handle === -1) {
      const c = this.dlGlobal || (this.dlGlobal = new Map());
      if (c.has(sym)) return c.get(sym);
      let at = -1, fn = this.inst.exports[sym];
      if (typeof fn !== 'function') { at = this.dlHandles.findIndex((x) => typeof x.inst.exports[sym] === 'function'); if (at < 0) return -1; fn = this.dlHandles[at].inst.exports[sym]; }
      const idx = this.funcIdx(fn, { h: at, name: sym }); c.set(sym, idx); return idx;
    }
    if (handle === 0x7fff0000) return this.dlsym(-1, sym);   // libc itself (dlopen above)
    const h = this.dlHandles[handle]; if (!h) return -1;
    if (h.symCache.has(sym)) return h.symCache.get(sym);
    const fn = h.inst.exports[sym]; if (typeof fn !== 'function') return -1;
    const idx = this.funcIdx(fn, { h: handle, name: sym }); h.symCache.set(sym, idx); return idx;
  }
  // Install a funcref into the shared table, return its index (dlsym / GOT.func). `desc` says
  // which export it is, so a thread can refill the slot (dl-state).
  funcIdx(fn, desc) {
    if (typeof fn !== 'function') return 0;
    const table = this.inst.exports.__indirect_function_table;
    const idx = table.length; table.grow(1); table.set(idx, fn);
    if (desc) (this.tableLog = this.tableLog || new Map()).set(idx, desc);
    return idx;
  }
  // (Numbers, not BigInt: 16 BigInt allocations were most of an lstat, 2026-12-14; a BigInt field still works)
  putStat(p, o) {
    this.refresh(); const dv = this.dv; this.u8.fill(0, p, p + 144);
    const w = (off, v) => { if (typeof v === 'bigint') { dv.setBigInt64(p + off, v, true); return; }
      const hi = Math.floor(v / 4294967296); dv.setUint32(p + off, v - hi * 4294967296, true); dv.setInt32(p + off + 4, hi, true); };
    w(0, o.dev || 1); w(8, o.ino || 1); w(16, o.nlink ?? 1);
    dv.setInt32(p + 24, Number(o.mode), true); dv.setInt32(p + 28, Number(o.uid ?? 1000), true); dv.setInt32(p + 32, Number(o.gid ?? 1000), true);
    w(40, o.rdev || 0);
    w(48, o.size); w(56, 4096); w(64, Math.ceil(Number(o.size) / 512));
    const t = (off, ms) => { const s = Math.floor(ms / 1000); w(off, s); w(off + 8, Math.min(999999999, Math.round((ms - s * 1000) * 1e6))); };
    const tx = (off, x) => { w(off, x[0]); w(off + 8, x[1]); };
    // ?? not ||: mtime 0 (the epoch, `touch -d @0`, git chmtime =0) is a time, not "unknown".
    // atime and ctime default to the mtime; X = the exact [sec, nsec] utimensat set.
    { const mt = o.mtimeMs ?? Date.now();
      if (o.atimeX) tx(72, o.atimeX); else t(72, o.atimeMs ?? mt);
      if (o.mtimeX) tx(88, o.mtimeX); else t(88, mt);
      t(104, o.ctimeMs ?? mt); }
  }

  followDir(p) {         // resolve symlinks in the parent components only (lstat semantics)
    const i = p.lastIndexOf('/');
    return i <= 0 ? p : this.follow(p.slice(0, i)) + p.slice(i);
  }
  follow(p, depth = 0) { // resolve symlinks (parents + final component), max 40 hops (Linux's MAXSYMLINKS; pathCheck answers ELOOP past it)
    if (depth === 0) {
      if (followGen !== nsGen) { followC.clear(); followGen = nsGen; }
      let r = followC.get(p); if (r !== undefined) return r;
      r = this.follow(p, 1);
      if (followGen === nsGen) { if (followC.size >= 8192) followC.clear(); followC.set(p, r); }
      return r;
    }
    if (depth > 41) return p;
    const segs = p.split('/').filter(Boolean); let cur = '';
    for (let i = 0; i < segs.length; i++) {
      cur += '/' + segs[i];
      const f = files.get(cur);
      if (f && f.sym !== undefined) {
        const tgt = f.sym.startsWith('/') ? f.sym : cur.slice(0, cur.lastIndexOf('/') + 1) + f.sym;
        return this.follow(norm(tgt + '/' + segs.slice(i + 1).join('/'), '/'), depth + 1);
      }
    }
    return p;
  }
  // classic rwx check against this process's creds (euid 0 bypasses; want: r4 w2)
  syncShmOne(base, at) { // 3-way byte merge: local vs shadow vs segment truth
    this.refresh();
    const local = this.u8.subarray(base, base + at.seg.size), truth = at.seg.buf, shadow = at.shadow;
    for (let i = 0; i < shadow.length; i++) {
      if (local[i] !== shadow[i]) { truth[i] = local[i]; shadow[i] = local[i]; }
      else if (truth[i] !== shadow[i]) { local[i] = truth[i]; shadow[i] = truth[i]; }
    }
  }
  syncShm() { for (const [base, at] of this.shmAt) this.syncShmOne(base, at); }
  mayAccess(f, want) {
    if (this.cred.euid === 0) return true;
    const cls = (f.uid ?? 0) === this.cred.euid ? 6 : ((f.gid ?? 0) === this.cred.egid || (this.cred.groups || []).includes(f.gid ?? 0)) ? 3 : 0;
    return !(want & ~((f.mode >> cls) & 7));
  }
  statPath(path2, sp, followLinks = true) {
    if (path2 === '/proc/self/exe') { this.putStat(sp, { size: 1, mode: 0o100755 }); return 0n; }
    if (path2 === '/dev/hostcall') { this.putStat(sp, { size: 0, mode: 0o020666 }); return 0n; }   // so `[ -e /dev/hostcall ]` and os.path.exists() say yes
    if (path2 === '/dev/fuse') { this.putStat(sp, { size: 0, mode: 0o020666, rdev: (10 << 8) | 229 }); return 0n; }
    if (DEV_STAT.has(path2)) { this.putStat(sp, DEV_STAT.get(path2)); return 0n; }
    { const com = serialDevOf(path2); if (com) { if (!serialHas(com)) return err(E.NOENT); this.putStat(sp, { size: 0, mode: 0o020660 }); return 0n; } }
    if (isProcPath(path2)) {
      const n = procNode(this, path2, followLinks);
      if (!n) return err(E.NOENT);
      if (n.kind === 'redirect') return this.statPath(n.path, sp, followLinks);
      this.putStat(sp, procStat(n)); return 0n;
    }
    // lstat still resolves the PARENT components (only the final one is left alone), and
    // the OPFS fault-in has to happen on the resolved path -- `ls /files/` stats each
    // entry as /files/<name> with lstat, which used to miss everything behind the link.
    path2 = followLinks ? this.follow(path2) : this.followDir(path2);
    opfsFault(path2, false);
    if (dirs.has(path2)) { this.putStat(sp, dirStatObj(path2)); return 0n; }
    let f = files.get(path2); if (!f) return err(E.NOENT);
    if (f.sym !== undefined) { this.putStat(sp, { ...fileTimes(f), size: te.encode(f.sym).length, mode: 0o120777, ino: inoOf(f), uid: f.uid ?? 0, gid: f.gid ?? 0, nlink: f.nlinkRef ? f.nlinkRef.n : 1 }); return 0n; }
    if (f.mtimeDirty) { opfsSettleMtime(f, path2); f = files.get(path2) || f; }
    this.putStat(sp, fileStatObj(f));
    return 0n;
  }
  openAt(path2, flags, mode) {
    const O_CREAT = 0o100, O_TRUNC = 0o1000, O_APPEND = 0o2000, O_DIRECTORY = 0o200000, O_EXCL = 0o200;
    const ce = !!(flags & 0o2000000); // O_CLOEXEC: dropped from the fd table at execve
    if (path2 === '/proc/self/exe') { const g = this.allocFd(); this.fds.set(g, { exe: true, cloexec: ce }); return BigInt(g); }
    opfsFault(path2);
    // O_NONBLOCK honoured: vte opens the master non-blocking and reads it from GTK's main loop
    if (path2 === '/dev/ptmx') { const id = newPty(); const g = this.allocFd(); this.fds.set(g, { pty: id, master: true, cloexec: ce, nonblock: !!(flags & 0o4000) }); return BigInt(g); }
    if (path2 === '/dev/null') { const g = this.allocFd(); this.fds.set(g, { devnull: true, cloexec: ce }); return BigInt(g); }
    // /dev/fuse: each open is a new FUSE connection, handed to mount(2) as fd=N (see FUSE)
    if (path2 === '/dev/fuse') { const g = this.allocFd(); this.fds.set(g, { fusedev: new FuseConn(), cloexec: ce, nonblock: !!(flags & 0o4000) }); return BigInt(g); }
    { const com = serialDevOf(path2); if (com) {   // serial port (desktop app): a WISP stream to COM<N+1>
      if (!serialHas(com)) return err(E.NOENT);
      const br = initWisp(); const spec = te.encode(`${com}|0|S`);
      const r = br.call(br.OP.CONNECT, spec.length, 0, 0, spec); if (r.res < 0) return BigInt(r.res);
      const nb = !!(flags & 0o4000), g = this.allocFd();
      this.fds.set(g, { sock: { id: r.res, serial: com, termios: serialTermios(), nonblock: nb }, cloexec: ce, nonblock: nb, path: path2 });
      return BigInt(g); } }
    // /dev/stdin, /dev/stdout, /dev/stderr: open() them and you get a DUP of that fd, which
    // is what Linux gives you (they are symlinks into /proc/self/fd). Shell and build glue
    // leans on them constantly -- `cmd > /dev/stdout`, `... < /dev/stdin`, and the
    // "write to stdout by name" idiom autoconf and many Makefiles use -- and here they did
    // not exist at all, so every one of those was a plain ENOENT.
    {
      const stdio = { '/dev/stdin': 0, '/dev/stdout': 1, '/dev/stderr': 2 };
      if (path2 in stdio) {
        const src = this.fds.get(stdio[path2]);
        if (!src) return err(E.BADF);
        const g = this.allocFd();
        // A dup SHARES the open-file description (offset included), which is why this
        // copies the handle by reference rather than making a fresh one -- the same rule
        // the fork/dup2 paths follow.
        this.fds.set(g, { ...src, cloexec: ce });
        this.bumpFifo(src);
        return BigInt(g);
      }
    }
    // /dev/zero and /dev/full. zero reads as endless NULs and swallows writes; full does
    // the same on read but every write fails ENOSPC, which is exactly what it is for --
    // configure scripts and test suites use it to check an out-of-space path.
    if (path2 === '/dev/zero') { const g = this.allocFd(); this.fds.set(g, { devzero: true, cloexec: ce }); return BigInt(g); }
    if (path2 === '/dev/full') { const g = this.allocFd(); this.fds.set(g, { devzero: true, devfull: true, cloexec: ce }); return BigInt(g); }
    // /dev/hostcall: the guest<->host RPC channel that does NOT ride stdio. The old channel
    // (frames on fd 1, replies on fd 0) broke the moment a program was piped or fed a
    // heredoc: `python3 -c "import matplotlib" | head` sent its bundle request into the
    // pipe and waited for a reply on stdin that went to the shell. Each open() is an
    // independent channel; write one request per line, read one reply line back.
    if (path2 === '/dev/hostcall') { const g = this.allocFd(); this.fds.set(g, { hostcall: { inbuf: '', chunks: [], waiters: [] }, cloexec: ce }); return BigInt(g); }
    if (path2 === '/dev/urandom' || path2 === '/dev/random' || path2 === '/dev/hwrng') { const g = this.allocFd(); this.fds.set(g, { devrandom: true, cloexec: ce }); return BigInt(g); }
    // /dev/tty = the process's CONTROLLING terminal. ssh (and sudo, passwd, git) read
    // prompts here, NOT from stdin â€” so without this an unknown-host "yes/no" or a
    // password prompt can't be answered and the tool fails outright.
    if (path2 === '/dev/tty') { let ptyId = this.ctty;
      if (ptyId === undefined) for (const fd of [0, 1, 2]) { const h0 = this.fds.get(fd); if (h0 && h0.pty !== undefined) { ptyId = h0.pty; break; } }
      if (ptyId === undefined || ptyId === null) ptyId = termPty;
      if (ptyId !== undefined && ptyId !== null && ptys.has(ptyId)) { const g = this.allocFd(); this.fds.set(g, { pty: ptyId, master: false, cloexec: ce }); return BigInt(g); }
      return err(E.NXIO); }
    { const m = path2.match(/^\/dev\/pts\/(\d+)$/); if (m) { const id = +m[1]; if (!ptys.has(id)) return err(E.NOENT); ptys.get(id).fg = this; const g = this.allocFd(); this.fds.set(g, { pty: id, master: false, cloexec: ce }); return BigInt(g); } }
    if (isProcPath(path2)) {      // read-only, generated now (see procNode)
      // /proc/self/fd/N of a pipe or socket (process substitution's /dev/fd/63): Linux opens the
      // same pipe again; here, a dup of it (a pipe has no offset to keep apart). A file or a
      // device still opens anew by its path, below.
      { const m = path2.match(/^\/proc\/(?:self|thread-self|(\d+))\/fd\/(\d+)$/);
        if (m && (!m[1] || +m[1] === this.pid)) { const src = this.fds.get(+m[2]);
          if (src && !procFdTarget(src).startsWith('/')) { const g = this.allocFd(); this.fds.set(g, { ...src, cloexec: ce }); this.bumpFifo(src); return BigInt(g); } } }
      const n = procNode(this, path2, true);
      if (!n) return err((flags & O_CREAT) ? E.ACCES : E.NOENT);
      if (n.kind === 'redirect') return this.openAt(n.path, flags, mode);
      if ((flags & 3) || (flags & (O_CREAT | O_TRUNC))) return err(E.ACCES);
      if (n.kind !== 'dir' && (flags & O_DIRECTORY)) return err(E.NOTDIR);
      const g = this.allocFd();
      if (n.kind === 'dir') { this.fds.set(g, { path: n.path, dir: true, proc: true, cloexec: ce }); return BigInt(g); }
      const data = benc(n.text);   // /proc/<pid>/cmdline, environ: the argv/env bytes
      this.fds.set(g, { path: n.path, file: { data, size: data.length, mode: 0o100444, uid: n.uid, gid: n.uid, mtimeMs: Date.now() }, off: { v: 0 }, append: false, cloexec: ce });
      return BigInt(g);
    }
    // O_NOFOLLOW: a symlink as the LAST component is ELOOP (git opens .gitattributes, .gitignore and
    // .mailmap that way so an in-tree symlink cannot point them outside the repo). It was followed.
    if (flags & 0o400000) { const lp = this.followDir(path2); opfsFault(lp); const lf = files.get(lp); if (lf && lf.sym !== undefined) return err(40); }
    // O_CREAT|O_EXCL never follows a final symlink: the name exists, EEXIST -- even a dangling
    // link. It was followed and the TARGET created: git apply --reject's .rej went through a
    // planted symlink into the file it pointed at (t4115), exactly what O_EXCL is there to stop.
    if ((flags & O_CREAT) && (flags & O_EXCL)) { const lf = files.get(this.followDir(path2));   // no opfsFault: for a missing name it re-lists the directory (every exclusive create -- git gc ran 60% slower); opfsFault(path2) at the top already listed it
      if (lf && lf.sym !== undefined) return err(E.EXIST); }
    path2 = this.follow(path2);   // a symlink to a directory (/files -> /root) opens the directory it points at
    opfsFault(path2);             // ...and the fault-in must be on the RESOLVED path
    // A directory opened for writing (or truncated) is EISDIR on Linux; it opened as a directory
    // fd, so the write silently went nowhere -- git format-patch "wrote" a cover letter onto a
    // directory and exited 0 (t4014).
    if (dirs.has(path2) && (flags & O_CREAT) && (flags & O_EXCL)) return err(E.EXIST);
    if (dirs.has(path2) && ((flags & 3) || (flags & (O_TRUNC | O_CREAT)))) return err(E.ISDIR);
    if (dirs.has(path2) && this.cred.euid !== 0 && !credMay(this, dirAttr(path2), 4)) return err(E.ACCES);   // reading a directory needs r
    if (dirs.has(path2)) { const g = this.allocFd(); this.fds.set(g, { path: path2, dir: true, cloexec: ce }); return BigInt(g); }
    if (flags & O_DIRECTORY) {   // POSIX: a MISSING dir is ENOENT, not ENOTDIR (git index-pack scans objects/XX and treats ENOTDIR as fatal)
      if (files.has(path2)) return err(E.NOTDIR);                                   // path exists as a file
      // nearest ancestor that exists: a file -> ENOTDIR, else ENOENT (as Linux: a missing parent is
      // ENOENT too -- dbus-daemon gave up on "/etc/dbus-1/session.d: Not a directory")
      let _par = path2;
      do { _par = _par.slice(0, _par.lastIndexOf('/')) || '/'; } while (_par !== '/' && !dirs.has(_par) && !files.has(_par));
      return err(files.has(_par) ? E.NOTDIR : E.NOENT);
    }
    path2 = this.follow(path2);
    let f = files.get(path2);
    if (f && pendingLinks.size && (f.pendingFrom || (flags & 3) || (flags & O_TRUNC))) { linkFlushPath(path2); f = files.get(path2); }
    if (f && (flags & O_CREAT) && (flags & O_EXCL)) return err(E.EXIST);   // before any permission check, as Linux
    if (f && f.sym === undefined) {   // existing file: enforce rw bits (O_TRUNC needs w even with O_RDONLY)
      const acc = flags & 3, want = (acc !== 1 ? 4 : 0) | (acc !== 0 ? 2 : 0) | ((flags & O_TRUNC) ? 2 : 0);
      if (!credMay(this, { uid: f.uid ?? 0, gid: f.gid ?? 0, mode: f.mode }, want)) return err(E.ACCES);
    }
    if (f && (f.dev || f.sock)) return err(E.NXIO);   // a device node with no driver / a socket node
    // O_WRONLY|O_NONBLOCK on a FIFO nobody reads: ENXIO (it would otherwise wait for a reader)
    if (f && f.fnode && (flags & 3) === 1 && (flags & 0o4000) && !(f.fnode.pipe && f.fnode.pipe.readers > 0)) return err(E.NXIO);
    if (f && f.fnode) {               // a named pipe: an end of its shared pipe (see fifoOpen)
      const g = this.allocFd();
      this.fds.set(g, { ...fifoOpen(f, flags & 3), cloexec: ce, nonblock: !!(flags & 0o4000) });
      return BigInt(g);
    }
    if (!f) {
      if (!(flags & O_CREAT)) return err(E.NOENT);
      // The parent directory must exist: O_CREAT makes the file, never its directories (addFile
      // would mkdir -p them). mkstemp("nodir/tXXXXXX") succeeded instead of ENOENT (t0070).
      { const par = path2.slice(0, path2.lastIndexOf('/')) || '/';   // (opfsFault(path2) above has listed it)
        if (!dirs.has(par)) return err(files.has(par) ? E.NOTDIR : E.NOENT);
        const pe = mayCreateIn(this, par); if (pe) return err(pe); }
      // (mode 0 is mode 0: open(O_CREAT, 0) makes a file nobody may open again -- `|| 0o666`
      // gave it rw-rw-rw-. The new file is the caller's: setgid parent -> the parent's group.)
      addFile(path2, new Uint8Array(0), 0o100000 | ((mode ?? 0o666) & ~this.umask & 0o7777));
      f = files.get(path2);
      { const ow = newOwner(this, parentOf(path2)); f.uid = ow.uid; f.gid = ow.gid; if (ow.uid || ow.gid) opfsSaveOwner(path2, ow.uid, ow.gid); }
      if (inOpfs(path2)) { f.br = opfsRel(path2); f.data = null;
        // O_CREAT|O_EXCL is decided AT THE STORAGE LAYER: the worker answers EEXIST when the
        // file is already there (its serialized request loop makes check-and-create atomic),
        // so a lock file git took in another tab's kernel is honoured here too.
        if (!opfsHandle(f, true, !!(flags & O_EXCL)) && opfsOpenErr === E.EXIST) { rmEntry(path2); return err(E.EXIST); }   // new files under the mount persist
        if ((f.mode & 0o7777) !== (OPFS_DEFAULT_MODE & 0o7777)) opfsSaveMode(f); }   // ...and so does a 0600 asked for at create (ssh-keygen)
    } else if ((flags & O_CREAT) && (flags & O_EXCL)) return err(E.EXIST);
    if (flags & O_TRUNC) {
      if (f.br !== undefined) { const id = opfsHandle(f, true); if (id) initOpfs().call(OFS.TRUNC, id, 0, 0, null); f.ownWrite = true; f.mtimeMs = f.ctimeMs = Date.now();
        linkMirror(f, (g, gid) => { initOpfs().call(OFS.TRUNC, gid, 0, 0, null); g.size = 0; g.mtimeMs = g.ctimeMs = f.mtimeMs; g.ownWrite = true; }); }   // a hard link's other names
      else { f.data = new Uint8Array(0); f.mtimeMs = f.ctimeMs = Date.now(); }
      if (f.sm) smTrunc(f, 0);
      f.size = 0; f.dv = (f.dv | 0) + 1; if (f.dsk) dskDirty++; f.dskAO = false;
    }
    const g = this.allocFd();
    // `off` is a shared cell (the POSIX "open file description" offset). dup/dup2/F_DUPFD and
    // fork copy the handle with `{...h}`, which copies `off` BY REFERENCE â€” so all those fds
    // share ONE file offset. Storing the offset as a bare number would give each a private copy,
    // which corrupts `{ echo a; cmd|cmd; echo b; } > file` (forked writers clobber each other).
    this.fds.set(g, { path: path2, file: f, off: { v: (flags & O_APPEND) ? f.size : 0 }, append: !!(flags & O_APPEND), cloexec: ce, acc: flags & 3 });
    return BigInt(g);
  }
  // Only the thread that called fork() is "in the child": its fork() returned 0 and it is
  // running the child branch until execve/_exit. A sibling thread's syscalls -- git's
  // sideband demuxer exiting while the main thread spawns index-pack -- used to count as
  // the child's: the thread's exit(0) was taken for the child's _exit and closed the
  // window, so the main thread's execve then replaced the PARENT. git fetch turned into
  // index-pack, read the shell's stdin and died with "fatal: early EOF" on every
  // deepening fetch of a shallow clone (a race: whichever finished first).
  inChild() { const cs = this.childStack; return cs.length > 0 && cs[cs.length - 1].tid === (this.curTid || 0); }
  parkChild(fill) {
    const ctx = this.childStack.pop();
    // The child branch ran on a COPY of the fd table, with a ref taken on every pipe
    // end it inherited (see sys 'fork'). An exec HANDS that copy to the new image,
    // which releases it when it finishes â€” but a child that merely EXITS was dropping
    // the copy on the floor, so each pipe end kept a phantom writer for ever and the
    // reader never saw EOF. That is why `git clone ... | tail` hung: git forks
    // children that exit without exec'ing, and every one of them left the pipe to
    // `tail` looking like it still had a writer.
    if (!fill.exec) releaseFds(ctx.fds);
    this.unVfork(ctx);
    if (!fill.exec) addZombie(ctx.pid, this, this.pgid);       // an exec'd child is a live process, not a zombie
    this.pending.push({ pid: ctx.pid, ...fill });
    // The window is closed: this process is the PARENT again, so anything the child sent it
    // is deliverable now (see 'kill' above).
    if (this.sigQueuedForParent && this.sigQueuedForParent.length) {
      const q = this.sigQueuedForParent; this.sigQueuedForParent = [];
      for (const sg of q) postSignal(this, sg);
    }
    return CHILD_DONE;
  }
  // The child branch ran in this process (vfork protocol, see sys 'fork'): give the
  // parent back the cwd, umask and signal state it had before fork().
  unVfork(_ctx) { /* nothing to put back: the child branch only ever touched its own view (see _win) */ }

  sys(name, a) { return inoLive ? inoSys(this, name, a) : this.sys0(name, a); }   // inotify: events of the calls that change files
  sys0(name, a) {
    const S = this; kSerial++;
    if (dsk) dskSysHook(name, a);
    if (PATH_ARGS[name] || (fenceOn() && (name === 'fchmod' || name === 'fchown'))) { const pe = sysPathCheck(S, name, a); if (pe) return err(pe); }
    // FUSE: a syscall on a FUSE mount or file is answered with a promise (fuseRoute)
    if (fuseLive) { const fr = fuseRoute(S, name, a); if (fr !== undefined) return fr; }
    switch (name) {
      case 'read': {
        const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        if (h.fusedev) { const m = fuseDevRead(h.fusedev, a[2] >>> 0); if (typeof m === 'number') return err(m); S.wbytes(a[1], m); return BigInt(m.length); }
        if (h.file && h.acc === 1) return err(E.BADF);   // O_WRONLY
        if (h.std !== undefined) { if (h.std !== 0) return err(E.BADF);
          const b = drainStdinAsync(a[2]); if (b === null) return h.nonblock ? err(E.AGAIN) : 0n; S.wbytes(a[1], b); return BigInt(b.length); }
        if (h.fifo) { if (!h.fifo.chunks.length && h.nonblock && !fifoEOF(h.fifo)) return err(E.AGAIN); return BigInt(pipeReadTo(S, h.fifo, a[1], a[2])); }
        if (h.spair) { if (!h.spair.rd.chunks.length && h.nonblock && h.spair.rd.writers > 0) return err(E.AGAIN); return BigInt(pipeReadTo(S, h.spair.rd, a[1], a[2])); }
        if (h.hostcall) { if (!h.hostcall.chunks.length) return err(E.AGAIN); const b = pipeRead(h.hostcall, a[2]); S.wbytes(a[1], b); return BigInt(b.length); }   // a blocking read waits in sysAsync
        if (h.devnull) return 0n;
        if (h.devzero) { const n = a[2] | 0; if (n < 0) return err(E.INVAL); S.refresh(); S.u8.fill(0, a[1], a[1] + n); S._csP = -1; return BigInt(n); }   // endless NULs
        if (h.devrandom) { const n = a[2] | 0; let done = 0; while (done < n) { const k = Math.min(n - done, 65536); const b = new Uint8Array(k); crypto.getRandomValues(b); S.wbytes(a[1] + done, b); done += k; } return BigInt(n); }
        if (h.ino) return inoRead(S, h, a[1], a[2] >>> 0);   // inotify events (a blocking read waits in sysAsync)
        if (h.tfd) { const t = h.tfd; // timerfd: 8-byte expiration count (a blocking read waits in sysAsync)
          if (!t.count) return err(E.AGAIN);
          if (a[2] < 8) return err(E.INVAL);
          S.i64(a[1], BigInt(t.sem ? 1 : t.count)); t.count = t.sem ? t.count - 1 : 0; return 8n; }
        if (h.pty !== undefined) { const p = ptys.get(h.pty); const q = h.master ? p.toMaster : p.toSlave;
          if (!q.length) {
            if (!h.master && p.slaveEof) { p.slaveEof--; return 0n; } // ^D on an empty line = EOF
            return S.sigDelivered ? err(E.INTR) : err(E.AGAIN); } // ^C at this boundary reads as EINTR
          // TIOCPKT (vte): every master read starts with a status byte; 0 = plain data follows
          if (h.master && p.pkt) { if (a[2] < 2) return err(E.INVAL); const k = Math.min(q.length, a[2] - 1);
            S.wbytes(a[1], Uint8Array.from([0, ...q.splice(0, k)])); return BigInt(k + 1); }
          const k = Math.min(q.length, a[2]); S.wbytes(a[1], Uint8Array.from(q.splice(0, k))); return BigInt(k); }
        if (h.sock && h.sock.udp && h.sock.lq && (h.sock.lq.pkts.length || !h.sock.wispUsed)) { const d = h.sock.lq.pkts.shift(); if (!d) return err(E.AGAIN);
          const k = Math.min(d.data.length, a[2]); S.wbytes(a[1], d.data.subarray(0, k)); return BigInt(k); }
        if (h.sock) { const br = initWisp(); if (h.sock.nonblock) { const pk = br.call(br.OP.POLL, h.sock.id, 0, 0); if (pk.res <= 0) return err(E.AGAIN); } const r = br.call(h.sock.udp ? br.OP.RECVFROM : br.OP.RECV, h.sock.id, a[2], 0); if (r.res <= 0) return BigInt(r.res); S.wbytes(a[1], r.data.subarray(0, r.res)); return BigInt(r.res); }
        if (h.dir) return err(E.ISDIR);
        if (!h.file) return err(E.BADF);
        const got = fileRead(h.file, h.off.v, a[2], { S, ptr: a[1] }); { const ie = ioFailed(); if (ie) return err(ie); } h.off.v += got; relatime(h.file); return BigInt(got);
      }
      case 'write': { if ((a[2] | 0) < 0) return err(E.INVAL); // guard: negative size must not slice from the end
        const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        if (h.file && h.acc === 0) return err(E.BADF);   // O_RDONLY: was written anyway
        S.refresh();
        if (h.fusedev) { const r = fuseDevWrite(h.fusedev, S.u8.slice(a[1], a[1] + a[2])); return BigInt(r); }
        if (h.tfd && h.tfd.efd) { // eventfd: an 8-byte value added to the counter, which wakes its readers
          if ((a[2] | 0) < 8) return err(E.INVAL);
          const v = Number(S.dv.getBigUint64(a[1], true)); if (v >= 2 ** 53) return err(E.INVAL);
          h.tfd.count += v; if (v) { const w = h.tfd.waiters; h.tfd.waiters = []; for (const f of w) f('ev'); }
          return 8n; }
        if (h.std !== undefined) { const sfd = h.std === 0 ? 1 : h.std; post(stdDec(sfd).decode(S.u8.slice(a[1], a[1] + a[2]), { stream: true }), sfd); return BigInt(a[2]); }
        if (h.fifo) { if (fifoNoReader(h.fifo)) { postSignal(S, SIG.PIPE); return err(E.PIPE); } // no reader will ever come back: SIGPIPE (dfl kills) + EPIPE
          // POSIX: a 0-length write to a pipe transfers nothing and has no effect.
          // Pushing an empty chunk woke the reader, which read 0 bytes and took it
          // for EOF -- a writer that probed with write(fd, p, 0) silently killed its
          // own pipeline.
          if (a[2] === 0) return 0n;
          h.fifo.chunks.push(S.u8.slice(a[1], a[1] + a[2])); wakePipeLater(S.curTid || S.pid, h.fifo, a[2]);
          if (FOOTPRINT_BUDGET && (h.fifo.n = (h.fifo.n || 0) + a[2]) > PIPE_MAX && !h.nonblock) pipeOver = h.fifo;
          return BigInt(a[2]); }
        if (h.spair) { if (h.spair.wr.readers <= 0 || h.spair.wr.shut) { postSignal(S, SIG.PIPE); return err(E.PIPE); } // peer end closed, or we shut down writing
          if (a[2] === 0) return 0n;                                   // same rule as the pipe above
          h.spair.wr.chunks.push(S.u8.slice(a[1], a[1] + a[2])); wakePipe(h.spair.wr); return BigInt(a[2]); }
        if (h.devnull) return BigInt(a[2]);
        if (h.devfull) return err(E.NOSPC);      // the whole point of /dev/full
        if (h.devzero) return BigInt(a[2]);
        if (h.hostcall) { hostcallWrite(h.hostcall, S.u8.slice(a[1], a[1] + a[2])); return BigInt(a[2]); }
        if (h.devrandom) return BigInt(a[2]);
        if (h.pty !== undefined) { const p = ptys.get(h.pty); const b = S.u8.slice(a[1], a[1] + a[2]); if (h.master) ptyMasterWrite(p, b); else ptySlaveWrite(p, b); return BigInt(a[2]); }
        // write() on a CONNECTED UDP socket is a datagram to its connect() address (Go's
        // resolver does exactly this); OP.SEND is the TCP stream op and failed with EPIPE.
        if (h.sock && h.sock.udp && h.sock.dest && isLoopDest(h.sock.dest.ip)) return udpSendLocal(h, h.sock.dest, S.u8.slice(a[1], a[1] + a[2]));
        if (h.sock && h.sock.udp) { if (!h.sock.dest) return err(E.DESTADDRREQ || 89); h.sock.wispUsed = true; const br = initWisp(); const payload = S.u8.slice(a[1], a[1] + a[2]);
          const addr = te.encode(`${h.sock.dest.ip}|${h.sock.dest.port}`); const packed = new Uint8Array(payload.length + addr.length); packed.set(payload, 0); packed.set(addr, payload.length);
          h.sock.lastDest = h.sock.dest; const r = br.call(br.OP.SENDTO, h.sock.id, payload.length, addr.length, packed); return BigInt(r.res); }
        if (h.sock) { const br = initWisp(); const r = br.call(br.OP.SEND, h.sock.id, a[2], 0, S.u8.slice(a[1], a[1] + a[2])); return BigInt(r.res); }
        if (!h.file) return err(E.BADF);
        if (S.cred.euid !== 0) killPriv(h.file);
        const w = fileWrite(h.file, h.append ? h.file.size : h.off.v, S.u8.subarray(a[1], a[1] + a[2]), h.append); { const ie = ioFailed(); if (ie) return err(ie); } if (h.append) h.off.v = h.file.size; else h.off.v += w; return BigInt(w);
      }
      case 'writev': {
        { const h = S.fds.get(a[0]); if (h && h.fusedev) {   // one reply, gathered from the iovecs (libfuse writes header + payload); iovAt keeps it correct for LP64 Go daemons (rclone) too
          const parts = []; for (let i = 0; i < a[2]; i++) { const [p, l] = S.iovAt(a[1], i); if (l) parts.push(S.u8.slice(p, p + l)); }
          return BigInt(fuseDevWrite(h.fusedev, concatU8(parts))); } }
        let t = 0n; for (let i = 0; i < a[2]; i++) { const [p, l] = S.iovAt(a[1], i); if (!l) continue; const r = S.sys('write', [a[0], p, l]); if (r < 0n) return t > 0n ? t : r; t += r; } return t; }      case 'readv': {
        { const h0 = S.fds.get(a[0]); if (h0 && h0.file && h0.acc === 1) return err(E.BADF); }   // O_WRONLY
        { const h = S.fds.get(a[0]); if (h && h.fusedev) {   // one request, scattered over the iovecs
          const iov = []; let total = 0; for (let i = 0; i < a[2]; i++) { const [p, l] = S.iovAt(a[1], i); if (l) { iov.push([p, l]); total += l; } }
          const m = fuseDevRead(h.fusedev, total); if (typeof m === 'number') return err(m);
          let done = 0; for (const [p, l] of iov) { if (done >= m.length) break; const k = Math.min(l, m.length - done); S.wbytes(p, m.subarray(done, done + k)); done += k; }
          return BigInt(m.length); } }
        // A regular file is read in ONE fileRead for all the buffers, then scattered: the
        // per-buffer loop below moved the offset and wrote guest memory after the first
        // buffer. musl's stdio reads files with a 2-buffer readv.
        { const h = S.fds.get(a[0]);
          if (h && h.file && !h.dir && h.std === undefined && !h.fifo && !h.spair && !h.sock && h.pty === undefined && !h.hostcall && !h.tfd && !h.devnull && !h.devzero && !h.devrandom) {
            const iov = []; let total = 0;
            for (let i = 0; i < a[2]; i++) { const [p, l] = S.iovAt(a[1], i); if (l) { iov.push([p, l]); total += l; } }
            const b = fileRead(h.file, h.off.v, total); { const ie = ioFailed(); if (ie) return err(ie); }
            let done = 0;
            for (const [p, l] of iov) { if (done >= b.length) break; const k = Math.min(l, b.length - done); S.wbytes(p, b.subarray(done, done + k)); done += k; }
            h.off.v += b.length; relatime(h.file); return BigInt(b.length);
          } }
        // A relay socket: ONE receive for all the buffers, then scattered, as for files above. A
        // receive per buffer took bytes off the relay's queue for each buffer in turn. musl's
        // stdio reads with a 2-buffer readv.
        { const h = S.fds.get(a[0]);
          if (h && h.sock && !(h.sock.udp && h.sock.lq && (h.sock.lq.pkts.length || !h.sock.wispUsed)) && !h.fifo && !h.spair && h.pty === undefined && !h.hostcall) {
            const iov = []; let total = 0;
            for (let i = 0; i < a[2]; i++) { const [p, l] = S.iovAt(a[1], i); if (l) { iov.push([p, l]); total += l; } }
            if (!total) return 0n;
            const br = initWisp();
            if (h.sock.nonblock) { const pk = br.call(br.OP.POLL, h.sock.id, 0, 0); if (pk.res <= 0) return err(E.AGAIN); }
            const r = br.call(h.sock.udp ? br.OP.RECVFROM : br.OP.RECV, h.sock.id, total, 0); if (r.res <= 0) return BigInt(r.res);
            const b = r.data.subarray(0, r.res); let done = 0;
            for (const [p, l] of iov) { if (done >= b.length) break; const k = Math.min(l, b.length - done); S.wbytes(p, b.subarray(done, done + k)); done += k; }
            return BigInt(b.length);
          } }
        let t = 0n; for (let i = 0; i < a[2]; i++) { const [p, l] = S.iovAt(a[1], i); if (!l) continue; const r = S.sys('read', [a[0], p, l]); if (r < 0n) return t > 0n ? t : r; t += r; if (Number(r) < l) break; } return t; }
      case 'pread64': case 'pread': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF); if (!h.file) return err(E.SPIPE); if (h.acc === 1) return err(E.BADF);
        const got = fileRead(h.file, Number(a[3]), a[2], { S, ptr: a[1] }); { const ie = ioFailed(); if (ie) return err(ie); } relatime(h.file); return BigInt(got); }   // positional read, does NOT move the fd offset (git reads packs this way)
      case 'pwrite64': case 'pwrite': { const h = S.fds.get(a[0]); if (!h || !h.file || h.acc === 0) return err(E.BADF);
        if (S.cred.euid !== 0) killPriv(h.file);
        const w = fileWrite(h.file, Number(a[3]), S.u8.subarray(a[1], a[1] + a[2])); { const ie = ioFailed(); if (ie) return err(ie); } return BigInt(w); }   // a failed write was a silent 0
      case 'open': return S.openAt(S.atPath(-100, S.cstr(a[0])), a[1], a[2]);
      case 'openat': return S.openAt(S.atPath(a[0], S.cstr(a[1])), a[2], a[3]);
      case 'close': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        if (h.fusedev || h.fuse) { S.fds.delete(a[0]); S.dirState.delete(a[0]); fuseFdDrop(h); return 0n; }
        if (h.fifo) { fifoDrop(h); if (h.alsoW) fifoDrop({ fifo: h.fifo, end: 'w' }); S.fds.delete(a[0]); return 0n; }
        if (h.spair) { if (--h.spair.wr.writers <= 0) wakePipe(h.spair.wr); h.spair.rd.readers--; S.fds.delete(a[0]); return 0n; }
        if (h.ino) { S.fds.delete(a[0]); inoCloseFd(h); return 0n; }
        if (h.tfd) { if (h.tfd.to) clearTimeout(h.tfd.to); const w = h.tfd.waiters; h.tfd.waiters = []; for (const f of w) f('t'); S.fds.delete(a[0]); return 0n; }
        // a dup'd/forked socket fd shares ONE wisp stream â€” only an unshared close may
        // tear it down, or a child's close_range kills the parent's live connection.
        // Closing a local listener frees the port, or the next bind of it would get a
        // (this time genuine) EADDRINUSE from a listener nobody can reach any more.
        if (h.sock && h.sock.unix && h.sock.listener && !h.shared && h.sock.unixNode && h.sock.unixNode.sockL === h.sock.local) h.sock.unixNode.sockL = null;
        if (h.sock && h.sock.local && h.sock.listener && !h.shared
            && (h.sock.local.v6 ? localListeners6 : localListeners).get(h.sock.local.port) === h.sock.local) (h.sock.local.v6 ? localListeners6 : localListeners).delete(h.sock.local.port);
        else if (h.sock && h.sock.listener) { S.fds.delete(a[0]); listenerSweepSoon(); }   // shared: free it once nobody holds it
        if (h.sock && h.sock.lq && !h.shared && localUdp.get(h.sock.lqPort) === h.sock.lq) localUdp.delete(h.sock.lqPort);
        if (h.sock && h.sock.id && !h.shared) initWisp().call(initWisp().OP.CLOSE, h.sock.id, 0, 0);
        S.fds.delete(a[0]); S.dirState.delete(a[0]);
        if (h.file && lockTab.has(h.file)) { const f0 = h.file, me = S.selfPid, ofd = h.off;
          lockDrop((f, l) => f === f0 && ((l.kind === 'posix' && l.owner === me) || (l.kind !== 'posix' && l.owner === ofd && !ofdLive(ofd)))); }
        if (h.file && h.file.brId) opfsMaybeRelease(h.file);   // last fd gone -> give the OPFS lock back
        if (h.file && h.file.br !== undefined && (h.file.wb || h.file.wbErr)) {   // held writes go now; a failure is close()'s error
          wbFlush(h.file); const late = wbTake(h.file); if (late < 0) return err(ioErrno(late)); }
        return 0n; }
      case 'lseek': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        // /dev/null, /dev/zero and /dev/random seek to 0 on Linux (ssh appends to a known_hosts
        // of /dev/null: "Failed to add terminating newline ... Invalid seek")
        if (h.devnull || h.devrandom || h.devzero) return 0n;
        if (h.std !== undefined || h.fifo || h.sock || h.pty !== undefined || h.fusedev) return err(E.SPIPE);
        const size = h.file ? h.file.size : 0; const o = (h.off ??= { v: 0 });
        o.v = a[2] === 0 ? Number(a[1]) : a[2] === 1 ? o.v + Number(a[1]) : size + Number(a[1]);
        return BigInt(o.v); }
      case 'fstat': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        if (h.pty !== undefined) { S.putStat(a[1], ptyStatObj(h.pty, h.master)); return 0n; }
        if (h.devnull) { S.putStat(a[1], DEV_STAT.get('/dev/null')); return 0n; }
        if (h.fusedev) { S.putStat(a[1], { size: 0, mode: 0o020666, rdev: (10 << 8) | 229 }); return 0n; }
        if (h.devzero) { S.putStat(a[1], DEV_STAT.get(h.devfull ? '/dev/full' : '/dev/zero')); return 0n; }
        if (h.devrandom) { S.putStat(a[1], DEV_STAT.get('/dev/urandom')); return 0n; }
        if (h.sock && h.sock.serial) { S.putStat(a[1], { size: 0, mode: 0o020660 }); return 0n; }   // serial port: a character device
        if (h.std !== undefined || h.fifo || h.sock || h.spair) { S.putStat(a[1], { size: 0, mode: (h.fifo || h.sock || h.spair) ? 0o010600 : 0o020620 }); return 0n; }
        if (h.exe) { S.putStat(a[1], { size: 1, mode: 0o100755 }); return 0n; }
        // An open OPFS-backed file: stat THE FILE (not whatever its path names now) with its
        // CURRENT size from the bridge -- another tab may have rewritten or replaced it, and
        // git mmaps exactly st_size bytes (see the bridge's STAT).
        if (h.file && h.file.br !== undefined && h.file.sym === undefined) {
          const f = h.file, id = opfsHandle(f);
          // A size the bridge reported moments ago (the OPEN just before -- git's open+fstat) is
          // current: skip the round trip. Only an fd whose size is older asks again.
          if (f.mtimeDirty) opfsSettleMtime(f, h.path);
          if (id && !(Date.now() - (f.sizeAt || 0) < 25)) { const r = initOpfs().call(OFS.STAT, id, 0, 0, null); if (r.res >= 0) { const ab = auxBig(r); if (ab > 0) { f.size = ab - 1; f.sizeAt = Date.now(); } } }
          S.putStat(a[1], fileStatObj(f));
          return 0n;
        }
        // An open RAM file: stat THE FILE, not its path -- renamed or unlinked since, the path
        // names something else or nothing (an unlinked file reports st_nlink 0).
        if (h.file && !h.dir && h.file.br === undefined && !isProcPath(h.path || '')) { S.putStat(a[1], fileStatObj(h.file)); return 0n; }
        // no path: an anonymous inode (eventfd, epoll, timerfd, inotify, signalfd) -- Linux says mode 0600, no type
        if (typeof h.path !== 'string') { S.putStat(a[1], { size: 0, mode: 0o600 }); return 0n; }
        return S.statPath(h.path, a[1]); }
      default: return S.sys0_1(name, a);
    }
  }
  // (sys0, continued: V8 optimizes a function only below a bytecode size the whole switch was far over,
  //  so every syscall ran its handler in the slower tiers; split by hand, 2026-12-14)
  sys0_1(name, a) {
    const S = this;
    switch (name) {
      case 'stat': case 'lstat': { const p = S.atPath(-100, S.cstr(a[0])); let m;
        if (p === '/dev/ptmx') { S.putStat(a[1], ptyStatObj(0, true)); return 0n; }
        if ((m = p.match(/^\/dev\/pts\/(\d+)$/))) { if (!ptys.has(+m[1])) return err(E.NOENT); S.putStat(a[1], ptyStatObj(+m[1], false)); return 0n; }
        return S.statPath(p, a[1], name === 'stat'); }
      // flags (a[3]) & AT_SYMLINK_NOFOLLOW (0x100) is lstat: musl's lstat() is fstatat(AT_FDCWD,
      // path, st, AT_SYMLINK_NOFOLLOW). This followed links regardless, so an rsync'd symlink
      // whose target was not copied yet "failed to stat" (ENOENT). busybox calls SYS_lstat.
      case 'newfstatat': { const s = S.cstr(a[1]); return s === '' ? S.sys('fstat', [a[0], a[2]]) : S.statPath(S.atPath(a[0], s), a[2], !((a[3] | 0) & 0x100)); }
      case 'access': case 'faccessat': case 'faccessat2': {
        const p = name === 'access' ? S.atPath(-100, S.cstr(a[0])) : S.atPath(a[0], S.cstr(a[1]));
        if (p === '/proc/self/exe') return 0n;
        if (isProcPath(p)) {
          const n = procNode(S, p, true); if (!n) return err(E.NOENT);
          const want = (name === 'access' ? (a[1] | 0) : (a[2] | 0)) & 6;
          if (n.kind !== 'redirect') return (want & 2) ? err(E.ACCES) : 0n;   // /proc itself is read-only
          // left /proc (/proc/self/cwd/x, a followed fd link): the ordinary check on the real path
          opfsFault(n.path); const rf = S.follow(n.path);
          if (dirs.has(rf)) return 0n;
          const f = files.get(rf); if (!f) return err(E.NOENT);
          return (!want || S.mayAccess(f, want)) ? 0n : err(E.ACCES);
        }
        if (p === '/dev/null' || p === '/dev/tty' || p === '/dev/ptmx' || p === '/dev/urandom' || p === '/dev/random'
            || p === '/dev/zero' || p === '/dev/full' || p === '/dev/stdin' || p === '/dev/stdout' || p === '/dev/stderr' || p === '/dev/fuse')
          return 0n; // devices exist (scripts' `test -e`)
        { const m = p.match(/^\/dev\/pts\/(\d+)$/); if (m) return ptys.has(+m[1]) ? 0n : err(E.NOENT); }
        opfsFault(p, false); const pf = S.follow(p);
        const want = (name === 'access' ? (a[1] | 0) : (a[2] | 0)) & 7;
        if (dirs.has(pf)) return 0n;
        const f = files.get(pf); if (!f) return err(E.NOENT);
        // X_OK on a regular file needs an execute bit -- for root too (Linux: root passes X_OK
        // only if SOME x bit is set). git skips a hook that is not executable ("hook was ignored
        // because it's not set as executable"); with X_OK always true it ran it (t7503, t7504).
        if ((want & 1) && f.sym === undefined && !((f.mode ?? 0o100644) & 0o111)) return err(E.ACCES);
        return (!want || S.mayAccess(f, want)) ? 0n : err(E.ACCES); }
      case 'readlink': case 'readlinkat': { const p = S.atPath(name === 'readlink' ? -100 : a[0], S.cstr(name === 'readlink' ? a[0] : a[1]));
        const lbuf = name === 'readlink' ? a[1] : a[2], llen = name === 'readlink' ? a[2] : a[3];
        // readlink: copy at most llen bytes, NO NUL terminator, return the count
        const put = (str) => { const b = te.encode(str); const n = Math.min(b.length, llen); S.wbytes(lbuf, b.subarray(0, n)); return BigInt(n); };
        opfsFault(p); const lf = files.get(p);
        if (lf && lf.sym !== undefined) return put(lf.sym);
        if (p === '/proc/self/exe') return put('/bin/' + (S.argv[0] || 'wasm'));
        let m2; if ((m2 = p.match(/^\/proc\/self\/fd\/(\d+)$/))) { const h = S.fds.get(+m2[1]); if (!h) return err(E.BADF);
          return put(h.pty !== undefined ? (h.master ? '/dev/ptmx' : '/dev/pts/' + h.pty) : h.path ? h.path : h.std !== undefined ? '/dev/tty' : '/dev/null'); }
        if (isProcPath(p)) { const n = procNode(S, p, false); if (!n) return err(E.NOENT);
          if (n.kind === 'link') return put(n.target);
          if (n.kind !== 'redirect') return err(E.INVAL);
          opfsFault(n.path); const rl = files.get(n.path);   // /proc/self/cwd/x: x itself may be a symlink
          if (rl && rl.sym !== undefined) return put(rl.sym); }
        return err(E.INVAL); }
      case 'unlink': return unlinkPath(S, S.atPath(-100, S.cstr(a[0])));
      case 'rmdir': { const r = S.cstr(a[0]), lc = lastComp(r); if (lc === '.') return err(E.INVAL); if (lc === '..') return err(E.NOTEMPTY);
        return rmdirPath(S, S.atPath(-100, r)); }
      // unlinkat(dirfd, path, flags): AT_REMOVEDIR (0x200) = rmdir. It was missing (ENOSYS), and
      // Python's shutil.rmtree deletes through it (os.unlink/os.rmdir with dir_fd): every
      // rmtree failed -- pip's temp-dir cleanup printed "Function not implemented" tracebacks.
      case 'unlinkat': { const r = S.cstr(a[1]);
        if (a[2] & 0x200) { const lc = lastComp(r); if (lc === '.') return err(E.INVAL); if (lc === '..') return err(E.NOTEMPTY); }
        const p = S.atPath(a[0], r); return (a[2] & 0x200) ? rmdirPath(S, p) : unlinkPath(S, p); }
      case 'mknod': case 'mknodat': {
        // mkfifo(3) is mknod(path, S_IFIFO|mode, 0). Named pipes live in the kernel's file
        // table only (on the mount too: OPFS cannot hold one; a fresh kernel does not see it).
        // A type-less mode makes a regular file, as POSIX says. Device nodes (root only, as
        // CAP_MKNOD) and socket nodes are inodes with no driver behind them: stat sees their
        // type and st_rdev, open() is ENXIO (Linux, for a major nothing registered).
        const p = name === 'mknod' ? S.atPath(-100, S.cstr(a[0])) : S.atPath(a[0], S.cstr(a[1]));
        const mode = (name === 'mknod' ? a[1] : a[2]) | 0, fmt = mode & 0o170000;
        if (fmt === 0o040000) return err(E.PERM);
        if (![0, 0o100000, 0o010000, 0o020000, 0o060000, 0o140000].includes(fmt)) return err(E.INVAL);
        if ((fmt === 0o020000 || fmt === 0o060000) && S.cred.euid !== 0) return err(E.PERM);
        const par = p.slice(0, p.lastIndexOf('/')) || '/'; opfsFault(par); opfsFault(p);
        if (!dirs.has(par)) return err(files.has(par) ? E.NOTDIR : E.NOENT);
        if (files.has(p) || dirs.has(p)) return err(E.EXIST);
        { const pe = mayCreateIn(S, par); if (pe) return err(pe); }
        const perm = mode & 0o7777 & ~S.umask;
        if (fmt === 0o010000 || fmt === 0o020000 || fmt === 0o060000 || fmt === 0o140000) {
          addFile(p, new Uint8Array(0), fmt | perm);
          const nf = files.get(p), ow = newOwner(S, par); nf.uid = ow.uid; nf.gid = ow.gid; nf.ctimeMs = nf.mtimeMs;
          if (fmt === 0o010000) nf.fnode = { pipe: null };
          else if (fmt === 0o140000) nf.sock = true;
          else { const d = name === 'mknod' ? a[2] : a[3]; nf.dev = true; nf.rdev = Number(BigInt.asUintN(64, BigInt(d ?? 0))); }
          return 0n;
        }
        // regular file: the ordinary create path (OPFS-backed on the mount)
        const fd = S.openAt(p, 0o100 | 0o200 | 1, perm);
        if (fd < 0n) return fd;
        S.sys('close', [Number(fd)]); return 0n; }
      // mkdirat: rsync's receiver makes every directory with it (it was ENOSYS, so `rsync -a`
      // of a tree failed on each subdirectory). Same semantics, relative to a dirfd.
      case 'mkdir': case 'mkdirat': { const p = name === 'mkdir' ? S.atPath(-100, S.cstr(a[0])) : S.atPath(a[0], S.cstr(a[1])); opfsFault(p);
        // POSIX: mkdir(2) on an existing path is EEXIST. This used to call mkdirp()
        // straight away, which is idempotent, so the syscall had `mkdir -p` semantics and
        // silently succeeded on a directory that was already there. `mkdir -p` still works:
        // busybox tolerates EEXIST itself, which is exactly how it is meant to be built.
        if (dirs.has(p) || files.has(p)) return err(E.EXIST);
        // ...and in a directory that does not exist it is ENOENT (ENOTDIR under a file): mkdirp
        // made the missing parents too, so `mkdir a/b/c` worked without -p.
        { const par = p.slice(0, p.lastIndexOf('/')) || '/'; if (!dirs.has(par)) return err(files.has(par) ? E.NOTDIR : E.NOENT); }
        { const pe = mayCreateIn(S, parentOf(p)); if (pe) return err(pe); }
        // the new directory: the caller's (setgid parent: the parent's group, and setgid too);
        // mkdir's mode keeps permission and sticky bits only, as Linux
        const ow = newOwner(S, parentOf(p));
        mkdirp(p); if (ow.uid !== 0 || ow.gid !== 0) { dirOwners.set(p, { uid: ow.uid, gid: ow.gid }); opfsSaveOwner(p, ow.uid, ow.gid); }
        { const want = ((name === 'mkdir' ? a[1] : a[2]) & 0o1777 & ~S.umask) | (ow.sgid ? 0o2000 : 0); if (want !== 0o755) dirSetMode(p, want); else dirModes.set(p, want); }
        // opfsLoaded is a MAP (path -> when we last listed it), not a Set. This said
        // .add(p), which threw TypeError -- and the dispatcher turns ANY handler exception
        // into -1, so every mkdir in the workspace reported EPERM "Operation not permitted"
        // while having actually SUCCEEDED (the directory was there afterwards, which is what
        // made it so confusing). It broke `tar x` into /root, `mkdir -p`, git clone into a new
        // directory, and `mkdir ~/.ssh`. We just created it and it is empty, so record it as
        // freshly listed rather than force a re-listing.
        if (inOpfs(p) && !isOpfsTop(p)) { const r = opfsPathOp(OFS.MKDIR, opfsRel(p)); if (r < 0) return BigInt(r); opfsLoaded.set(p, Date.now()); }
        return 0n; }
      case 'rename': case 'renameat': case 'renameat2': {
        const ra = S.cstr(name === 'rename' ? a[0] : a[1]), rb = S.cstr(name === 'rename' ? a[1] : a[3]);
        // "." or ".." as either last component: EBUSY (Linux's do_renameat2)
        if (['.', '..'].includes(lastComp(ra)) || ['.', '..'].includes(lastComp(rb))) return err(E2.BUSY);
        const pa = name === 'rename' ? S.atPath(-100, ra) : S.atPath(a[0], ra);
        const pb = name === 'rename' ? S.atPath(-100, rb) : S.atPath(a[2], rb);
        const rflags = name === 'renameat2' ? (a[4] | 0) : 0;   // RENAME_NOREPLACE 1 (RENAME_EXCHANGE 2: not supported)
        if (rflags & ~1) return err(E.INVAL);
        opfsFault(pa); opfsFault(pb);
        linkFlushPath(pa); linkFlushPath(pb);   // pending link() copies (see pendingLinks)
        // Linux's checks, in its order: the source exists, the target's directory exists; a
        // source that is an ancestor of the target is EINVAL, a target that is an ancestor of
        // the source ENOTEMPTY; the same inode under both names does nothing; then may_delete
        // on the source (write+search on its directory, sticky), may_delete on an existing
        // target (and ENOTDIR / EISDIR when the types differ) or may_create on the target's
        // directory; a directory moving to another directory needs write on itself (its "..").
        const na = nodeAt(pa); if (!na) return err(E.NOENT);
        { const par = parentOf(pb); opfsFault(par); if (!dirs.has(par)) return err(files.has(par) ? E.NOTDIR : E.NOENT); }
        const nb = nodeAt(pb);
        if (na.dir !== undefined && pb.startsWith(pa + '/')) return err(E.INVAL);
        if (nb && nb.dir !== undefined && pa.startsWith(pb + '/')) return err(E.NOTEMPTY);
        if (pa === pb || (na.f && nb && nb.f === na.f)) return 0n;   // POSIX: two names of one file: nothing happens
        if (nb && (rflags & 1)) return err(E.EXIST);
        { const pe = mayDeleteIn(S, parentOf(pa), na); if (pe) return err(pe); }
        if (nb) { const pe = mayDeleteIn(S, parentOf(pb), nb); if (pe) return err(pe);
          if (na.dir !== undefined && nb.dir === undefined) return err(E.NOTDIR);
          if (na.dir === undefined && nb.dir !== undefined) return err(E.ISDIR); }
        else { const pe = mayCreateIn(S, parentOf(pb)); if (pe) return err(pe); }
        if (na.dir !== undefined && parentOf(pa) !== parentOf(pb) && S.cred.euid !== 0 && !credMay(S, na, 2)) return err(E.ACCES);
        if (!isAppPath(pb) && protectedDelete(S, pa)) return err(E.PERM);   // moving out of the workspace == deleting it
        // the new name keeps the old file's identity: mode (+x!), owner, times, symlink target
        const keepAttrs = (nf, of) => { nf.mode = of.mode; if (of.uid !== undefined) nf.uid = of.uid; if (of.gid !== undefined) nf.gid = of.gid; nf.mtimeMs = of.mtimeMs;
          nf.atimeMs = of.atimeMs; nf.timesX = of.timesX; nf.ctimeMs = Date.now(); if (of.sym !== undefined) { nf.sym = of.sym; nsGen++; } };
        const dropTarget = () => { if (nb && nb.f) linkDrop(nb.f); };   // the replaced file: one link fewer (rename/23)
        if (dirs.has(pa)) {                              // directory rename: re-key the whole subtree
          if (dirs.has(pb) && dirs.get(pb).size) return err(E.NOTEMPTY);
          const opa = inOpfs(pa), opb = inOpfs(pb);
          if (opa !== opb || (opa && (opfsTop(pa) !== opfsTop(pb) || isOpfsTop(pa) || isOpfsTop(pb)))) return err(E.XDEV); // RAM<->OPFS: mv copies
          if (opa) {
            // OPFS -> OPFS: the bridge moves every file by handle (no copying), crash-safe via
            // its rename journal. EXDEV only when the tree holds cloud-only files (mv then
            // copies them through the store, downloading them, as before).
            const r = opfsPathOp(OFS.RENAMEDIR, opfsRel(pa), opfsRel(pb));
            if (r < 0) return BigInt(r);
            for (const k of [...opfsLoaded.keys()]) if (k === pa || k.startsWith(pa + '/') || k === pb || k.startsWith(pb + '/')) opfsLoaded.delete(k);
          }
          if (opa) {
            const carry = [];
            for (const k of dirs.keys()) if (k === pa || k.startsWith(pa + '/')) carry.push([pb + k.slice(pa.length), inoOf(k)]);
            for (const [k, v] of files) if (k.startsWith(pa + '/') && v.br !== undefined) v.pino = inoOf(v);
            for (const k of [...opfsDirIno.keys()]) if (k === pa || k.startsWith(pa + '/') || k === pb || k.startsWith(pb + '/')) opfsDirIno.delete(k);
            for (const [k, v] of carry) opfsDirIno.set(k, v);
          }
          rmEntry(pb);
          const paParent = pa.slice(0, pa.lastIndexOf('/')) || '/';
          const pd = dirs.get(paParent); if (pd) { pd.delete(pa.slice(pa.lastIndexOf('/') + 1)); dirTouch(paParent); }
          for (const [k, v] of [...files]) if (k.startsWith(pa + '/')) { files.delete(k); const nk = pb + k.slice(pa.length); files.set(nk, v); if (v.br !== undefined) v.br = opfsRel(nk); }
          for (const [k, v] of [...dirs]) if (k === pa || k.startsWith(pa + '/')) { dirs.delete(k); dirs.set(pb + k.slice(pa.length), v); }
          // ...and the directories' own attributes and inode numbers go with them
          for (const M of [dirOwners, dirModes, dirMtimes, dirCtimes, dirAtimes, dirExact, dirInos])
            for (const [k, v] of [...M]) if (k === pa || k.startsWith(pa + '/')) { M.delete(k); M.set(pb + k.slice(pa.length), v); }
          const pbParent = pb.slice(0, pb.lastIndexOf('/')) || '/'; mkdirp(pbParent);
          dirs.get(pbParent).add(pb.slice(pb.lastIndexOf('/') + 1)); dirTouch(pbParent); dirTouchC(pb);
          return 0n; }
        const f = files.get(pa); if (!f) return err(E.NOENT);
        if (f.br !== undefined && inOpfs(pb)) {          // OPFS -> OPFS: rename in the store
          const ino = inoOf(f);
          const r = opfsPathOp(OFS.RENAME, f.br, opfsRel(pb)); if (r < 0) return BigInt(r);
          dropTarget(); rmEntry(pb); rmEntry(pa);
          addFile(pb, new Uint8Array(0)); const nf = files.get(pb);
          nf.br = opfsRel(pb); nf.brId = 0; nf.data = null; nf.size = f.size; keepAttrs(nf, f); nf.pino = ino; linkSwap(f, nf); linkCtime(nf);
          if ((nf.mode & 0o7777) !== (OPFS_DEFAULT_MODE & 0o7777)) opfsSaveMode(nf); return 0n; }
        if (f.br !== undefined) {                        // OPFS -> RAM: pull bytes out, drop the store copy
          const bytes = fileRead(f, 0, f.size); const r = opfsPathOp(OFS.UNLINK, f.br); if (r < 0) return BigInt(r);
          dropTarget(); rmEntry(pb); rmEntry(pa); addFile(pb, bytes.slice()); keepAttrs(files.get(pb), f); return 0n; }
        if (inOpfs(pb) && !isSpecialNode(f)) {           // RAM -> OPFS: persist into the store
          const bytes = f.data ? f.data.subarray(0, f.size) : new Uint8Array(0);
          dropTarget(); rmEntry(pb); rmEntry(pa);
          addFile(pb, new Uint8Array(0)); const nf = files.get(pb);
          nf.br = opfsRel(pb); nf.data = null; nf.size = 0;
          if (!opfsHandle(nf, true)) return err(E.ACCES);
          initOpfs().call(OFS.TRUNC, nf.brId, 0, 0, null);
          fileWrite(nf, 0, bytes); keepAttrs(nf, f);
          if ((nf.mode & 0o7777) !== (OPFS_DEFAULT_MODE & 0o7777)) opfsSaveMode(nf); return 0n; }
        // RAM -> RAM: the same inode under its new name (hard links, inode number, pipe node...)
        // (a special node renamed over a /root file: that file leaves the store too)
        if (nb && nb.f && nb.f.br !== undefined) { const r = opfsPathOp(OFS.UNLINK, nb.f.br); if (r < 0) return BigInt(r); }
        dropTarget(); rmEntry(pb); rmEntry(pa);
        { const par = parentOf(pb); mkdirp(par); dirs.get(par).add(baseOf(pb)); dirTouch(par); }
        files.set(pb, f); f.ctimeMs = Date.now(); return 0n; }
      default: return S.sys0_2(name, a);
    }
  }
  // (sys0, continued: V8 optimizes a function only below a bytecode size the whole switch was far over,
  //  so every syscall ran its handler in the slower tiers; split by hand, 2026-12-14)
  sys0_2(name, a) {
    const S = this;
    switch (name) {
      case 'chdir': { let p = S.atPath(-100, S.cstr(a[0]));
        if (isProcPath(p)) { const n = procNode(S, p, true); if (!n) return err(E.NOENT);
          if (n.kind === 'dir') { S.cwd.p = n.path; return 0n; }
          if (n.kind !== 'redirect') return err(E.NOTDIR);
          p = n.path; }                  // cd /proc/self/cwd: into the real directory
        // chdir FOLLOWS the final component too: `cd link` with link -> a directory enters that
        // directory, and the cwd (getcwd, `pwd -P`) is the resolved path, as on Linux. Only the
        // parents were resolved, so every cd into a symlinked directory failed ENOTDIR (git's
        // t2300 cd_to_toplevel; any repo reached through a link).
        p = S.follow(p);
        opfsFault(p); if (!dirs.has(p)) return err(files.has(p) ? E.NOTDIR : E.NOENT); S.cwd.p = p; return 0n; }
      case 'fchdir': { const h = S.fds.get(a[0]); if (!h || !h.dir) return err(E.BADF); S.cwd.p = h.path; return 0n; }
      case 'getcwd': { if (te.encode(S.cwd.p).length + 1 > (a[1] >>> 0)) return err(34);   // ERANGE: was silently truncated
        return BigInt(S.wstr(a[0], S.cwd.p, a[1]) + 1); }
      // chmod: the owner or root. A non-root caller outside the file's group loses S_ISGID
      // silently (Linux, without CAP_FSETID). ctime moves.
      case 'chmod': case 'fchmodat': { const p = S.follow(S.atPath(name === 'chmod' ? -100 : a[0], S.cstr(name === 'chmod' ? a[0] : a[1])));
        opfsFault(p); linkFlushPath(p);
        const n = nodeAt(p); if (!n) return err(E.NOENT);
        return modeChange(S, n, name === 'chmod' ? a[1] : a[2]); }
      case 'fchmod': { const h = S.fds.get(a[0]); if (!h || (!h.file && !h.dir)) return err(E.BADF);
        const n = h.dir ? (dirs.has(h.path) ? nodeAt(h.path) : null) : { f: h.file, uid: h.file.uid ?? 0, gid: h.file.gid ?? 0, mode: h.file.mode };
        if (!n) return err(E.NOENT);
        return modeChange(S, n, a[1]); }
      // chown (Linux chown_ok / chgrp_ok): root may set anything; the owner may only "change"
      // the uid to itself and the gid to a group it is in; -1 leaves either as it is. A
      // non-directory loses S_ISUID, and S_ISGID when group-executable, whoever changes it.
      case 'chown': case 'lchown': case 'fchownat': { const pi = name === 'fchownat' ? 1 : 0, di = name === 'fchownat' ? a[0] : -100;
        const nofollow = name === 'lchown' || (name === 'fchownat' && (a[4] & 0x100));
        let p = S.atPath(di, S.cstr(a[pi])); if (!nofollow) p = S.follow(p);
        opfsFault(p); linkFlushPath(p);
        const n = nodeAt(p); if (!n) return err(E.NOENT);
        return ownerChange(S, n, a[pi + 1] | 0, a[pi + 2] | 0); }
      case 'fchown': { const h = S.fds.get(a[0]); if (!h || (!h.file && !h.dir)) return err(E.BADF);
        const n = h.dir ? (dirs.has(h.path) ? nodeAt(h.path) : null) : { f: h.file, uid: h.file.uid ?? 0, gid: h.file.gid ?? 0, mode: h.file.mode };
        if (!n) return err(E.NOENT);
        return ownerChange(S, n, a[1] | 0, a[2] | 0); }
      case 'umask': { const old = S.umask; S.umask = a[0] & 0o777; return BigInt(old); }
      case 'symlink': case 'symlinkat': { const tgt = S.cstr(a[0]);
        const lp = S.atPath(name === 'symlink' ? -100 : a[1], S.cstr(name === 'symlink' ? a[1] : a[2]));
        opfsFault(lp); if (files.has(lp) || dirs.has(lp)) return err(E.EXIST);
        { const par = parentOf(lp); opfsFault(par); if (!dirs.has(par)) return err(files.has(par) ? E.NOTDIR : E.NOENT);
          const pe = mayCreateIn(S, par); if (pe) return err(pe); }
        if (inOpfs(lp) && !isOpfsTop(lp)) { const e = opfsSymlink(lp, tgt); if (e) return err(e); }
        addFile(lp, new Uint8Array(0), 0o120777); const lf = files.get(lp);
        if (inOpfs(lp)) { lf.br = opfsRel(lp); lf.data = null; lf.size = te.encode(tgt).length; }
        lf.sym = tgt; { const ow = newOwner(S, parentOf(lp)); lf.uid = ow.uid; lf.gid = ow.gid; if (ow.uid || ow.gid) opfsSaveOwner(lp, ow.uid, ow.gid); } return 0n; }
      case 'link': case 'linkat': { const oi = name === 'link' ? 0 : 1, ni = name === 'link' ? 1 : 3;
        // link() does not follow a final symlink (the link itself gets a new name); linkat
        // follows only with AT_SYMLINK_FOLLOW. Linux's order: the source must exist, the new
        // name's directory must, the new name must not (EEXIST), same filesystem (EXDEV), write
        // permission on the new directory (EACCES), and no directory as the source (EPERM).
        let pa = S.atPath(name === 'link' ? -100 : a[0], S.cstr(a[oi]));
        if (name === 'linkat' && (a[4] & 0x400)) pa = S.follow(pa);
        const pb = S.atPath(name === 'link' ? -100 : a[2], S.cstr(a[ni]));
        opfsFault(pa); const f = files.get(pa); if (!f && !dirs.has(pa)) return err(E.NOENT);
        opfsFault(pb);
        { const par = parentOf(pb); opfsFault(par); if (!dirs.has(par)) return err(files.has(par) ? E.NOTDIR : E.NOENT); }
        if (files.has(pb) || dirs.has(pb)) return err(E.EXIST);
        if ((dirs.has(pa) ? inOpfs(pa) : (f.br !== undefined || (isSpecialNode(f) && inOpfs(pa)))) !== inOpfs(pb)) return err(E.XDEV); // RAM <-> the mount: two filesystems
        { const pe = mayCreateIn(S, parentOf(pb)); if (pe) return err(pe); }
        if (!f) return err(E.PERM);                                  // no links to directories
        linkCtime(f);                                                // the inode changed (its link count)
        if (f.br !== undefined) {
          // On the mount: OPFS has no hard links, so the bridge makes a COPY under the new
          // name, mode and mtime included (opfs-worker OP.LINK). git's clone --local and its pack
          // tmp files link objects that never change, which is what this serves; writes through
          // one name are not seen through the other. A bridge without the op (the desktop folder
          // one) answers EINVAL: EPERM then, as a filesystem without links.
          const parent = pb.slice(0, pb.lastIndexOf('/')) || '/';
          opfsFault(parent); if (!dirs.has(parent)) return err(E.NOENT);
          if (!initOpfs()) return err(E.IO);
          if (f.pendingFrom) linkMaterialize(pa);   // a link of a link: the first one becomes real
          dirs.get(parent).add(pb.slice(pb.lastIndexOf('/') + 1)); dirTouch(parent);   // a new entry: the directory's mtime/ctime move
          // Same inode as the source, in this kernel: git's clone --local checks a fresh link by
          // comparing st_ino/mode/size/uid with the source ("hardlink different from source").
          // A pending alias (pendingLinks above): the copy -- or a rename -- comes later.
          // st_nlink: both names count each other in this kernel (find -links, git's t5605)
          const ref = f.nlinkRef || (f.nlinkRef = { n: 1 }); ref.n++;
          if (!ref.peers) ref.peers = new Set([f]);
          const lf = { br: opfsRel(pb), size: f.size, mtimeMs: f.mtimeMs, opfsM: undefined, data: null, mode: f.mode, ctimeMs: f.ctimeMs, atimeMs: f.atimeMs,
                       linkIno: inoOf(f), pendingFrom: f, nlinkRef: ref, ...(f.uid !== undefined ? { uid: f.uid, gid: f.gid } : {}) };
          ref.peers.add(lf); files.set(pb, lf);
          pendingLinks.set(pb, { src: f, timer: linkTimer(pb) });
          return 0n;
        }
        const parent = pb.slice(0, pb.lastIndexOf('/')) || '/'; mkdirp(parent);
        dirs.get(parent).add(pb.slice(pb.lastIndexOf('/') + 1)); dirTouch(parent);
        (f.nlinkRef || (f.nlinkRef = { n: 1 })).n++;
        files.set(pb, f); return 0n; } // same object: a real hard link
      // truncate/ftruncate: EISDIR for a directory, EACCES without write permission, EINVAL for
      // a negative length or a read-only fd, EFBIG past the largest file; mtime and ctime move
      // (Linux sets both on every truncate). A RAM file shrinks its bytes too: data past the
      // new end must read back as zeros when the file grows again.
      case 'truncate': case 'truncate64': { const p = S.follow(S.atPath(-100, S.cstr(a[0]))); opfsFault(p); linkFlushPath(p);
        if (dirs.has(p)) return err(E.ISDIR);
        const f = files.get(p); if (!f) return err(E.NOENT);
        if (!credMay(S, { uid: f.uid ?? 0, gid: f.gid ?? 0, mode: f.mode }, 2)) return err(E.ACCES);
        return truncFile(f, Number(a[1])); }
      case 'ftruncate': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF); if (!h.file) return err(h.dir ? E.ISDIR : E.INVAL); if (h.acc === 0) return err(E.INVAL);   // Linux: EINVAL for a read-only fd
        const f = h.file; linkFlushFrom(f);
        return truncFile(f, Number(a[1])); }
      case 'fsync': case 'fdatasync': {
        // A durability barrier for OPFS-backed files: the bridge flushes the file's writer, or
        // (file locked elsewhere, writes in a private copy) tries to save the copy -- EIO if it
        // cannot. A held write that failed earlier on this file (write-behind) is reported
        // here too. RAM files have nothing to make durable.
        const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        const f = h.file;
        if (f && f.sm) smPull(f, 0, f.size);
        if (!f || f.br === undefined || !f.brId) { if (dsk && h.path && underPath(h.path, dsk.mount)) dskSync('fsync', 'always'); return 0n; }
        const br = initOpfs(); if (!br) return err(E.IO);
        { wbFlush(f); const held = wbTake(f); if (held < 0) return err(ioErrno(held)); }   // held writes first (write-behind)
        const r = br.call(OFS.FSYNC, f.brId, 0, 0, null);
        if (r.res < 0) return err(ioErrno(r.res));
        return 0n;
      }
      // utimensat / utimes / futimesat / futimens: atime and mtime, each a time, "now"
      // (UTIME_NOW, or no times at all) or left alone (UTIME_OMIT); ctime moves. Who may (Linux):
      // explicit times -- the owner or root (else EPERM); only "now" -- also anyone who may
      // write the file (else EACCES). Times keep their nanoseconds (st_*tim).
      case 'utimensat': case 'utimes': case 'futimesat': {
        const UTIME_NOW = 0x3fffffff, UTIME_OMIT = 0x3ffffffe;
        let f, dirP = null;
        if (name === 'utimensat' && !a[1]) { const h = S.fds.get(a[0]); if (!h || (!h.file && !h.dir)) return err(E.BADF); if (h.dir) dirP = h.path; else f = h.file; } // futimens: NULL path = the fd itself
        else { let p = name === 'utimes' ? S.atPath(-100, S.cstr(a[0])) : S.atPath(a[0], S.cstr(a[1]));
          if (!(name === 'utimensat' && (a[3] & 0x100))) p = S.follow(p);   // AT_SYMLINK_NOFOLLOW: the link itself
          opfsFault(p); linkFlushPath(p);
          if (dirs.has(p)) dirP = p;
          else { f = files.get(p); if (!f) return err(E.NOENT); } }
        const tp = name === 'utimes' ? a[1] : a[2];
        const tv = name !== 'utimensat';      // utimes, futimesat: struct timeval (usec)
        let at = 'now', mtt = 'now';          // 'now' | 'omit' | [sec, nsec]
        if (tp) { S.refresh();
          const rd = (o) => { const sec = Number(S.r64(o)); if (tv) return [sec, Number(S.r64(o + 8)) * 1000];
            const ns = S.tsNs(o); if (ns === UTIME_NOW) return 'now'; if (ns === UTIME_OMIT) return 'omit';
            if (ns < 0 || ns > 999999999) return null; return [sec, ns]; };
          at = rd(tp); mtt = rd(tp + 16);
          if (at === null || mtt === null) return err(E.INVAL); }
        if (at === 'omit' && mtt === 'omit') return 0n;
        { const n = dirP !== null ? nodeAt(dirP) : { f, uid: f.uid ?? 0, gid: f.gid ?? 0, mode: f.mode };
          if (S.cred.euid !== 0 && n && n.uid !== S.cred.euid) {
            if ((at !== 'now' && at !== 'omit') || (mtt !== 'now' && mtt !== 'omit')) return err(E.PERM);
            if (!credMay(S, n, 2)) return err(E.ACCES);
          } }
        const now = Date.now(), ms = (x) => x === 'now' ? now : x[0] * 1000 + x[1] / 1e6, ex = (x) => x === 'now' ? undefined : x;
        // A directory's time was ignored: git's untracked cache (t7063) back-dates directories
        // with chmtime and then expects the change to be seen. Kept in this kernel (dirMtimes).
        if (dirP !== null) {
          const old = dirExact.get(dirP) || [];
          if (mtt !== 'omit') dirMtimes.set(dirP, ms(mtt));
          if (at !== 'omit') dirAtimes.set(dirP, ms(at));
          dirCtimes.set(dirP, now);
          dirExact.set(dirP, [at === 'omit' ? old[0] : ex(at), mtt === 'omit' ? old[1] : ex(mtt)]);
          return 0n; }
        { const ox = f.timesX && f.timesX.m === f.mtimeMs ? f.timesX : null;
          const ax0 = ox && ox.a === f.atimeMs ? ox.ax : undefined, mx0 = ox ? ox.mx : undefined;
          if (at !== 'omit') f.atimeMs = ms(at);
          f.ctimeMs = now;
          if (mtt === 'omit') { f.timesX = { m: f.mtimeMs, a: f.atimeMs, ax: at === 'omit' ? ax0 : ex(at), mx: mx0 }; return 0n; }
          f.timesX = { m: ms(mtt), a: f.atimeMs, ax: at === 'omit' ? ax0 : ex(at), mx: ex(mtt) }; }
        const mt = ms(mtt);
        f.mtimeMs = mt;
        // On the mount the time must outlive this kernel's memory: OPFS keeps its own
        // lastModified, which the next listing reported instead (git's cruft packs, prune and
        // repack read object mtimes a test set with chmtime; tar x / touch -d / make stamps).
        // The bridge records it beside the file (opfs-worker MT_KEY); listings then report it,
        // so opfsM -- what this kernel expects the next listing to say -- is that value.
        if (f.br !== undefined && f.sym === undefined) {
          const br = initOpfs();
          if (br) { const ms = Math.max(0, Math.round(mt)), pb = te.encode(f.br);
            try { const r = br.call(OFS.SETMTIME, pb.length, Math.floor(ms / 1000) | 0, ms % 1000, pb); if (r.res >= 0) { f.opfsM = ms; f.ownWrite = false; } } catch (_) {} }
        }
        return 0n; }
      default: return S.sys0_3(name, a);
    }
  }
  // (sys0, continued: V8 optimizes a function only below a bytecode size the whole switch was far over,
  //  so every syscall ran its handler in the slower tiers; split by hand, 2026-12-14)
  sys0_3(name, a) {
    const S = this;
    switch (name) {
      case 'statfs': case 'fstatfs': { const sp2 = a[1]; S.refresh();
        S.u8.fill(0, sp2, sp2 + 120);
        S.i64(sp2, 0x858458f6n); S.i64(sp2 + 8, 4096n); S.i64(sp2 + 16, 1n << 20n);
        S.i64(sp2 + 24, 1n << 19n); S.i64(sp2 + 32, 1n << 19n); S.i64(sp2 + 40, 1n << 16n);
        S.i64(sp2 + 48, 1n << 15n); S.i64(sp2 + 64, 255n); S.i64(sp2 + 72, 4096n); return 0n; }
      case 'dup': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF); h.shared = true; const g = S.allocFd(); S.fds.set(g, { ...h, cloexec: false }); S.bumpFifo(h); return BigInt(g); }
      case 'dup2': case 'dup3': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF); h.shared = true;
        if (a[0] !== a[1]) { const old = S.fds.get(a[1]);
          if (old && old.fifo) { fifoDrop(old); if (old.alsoW) fifoDrop({ fifo: old.fifo, end: 'w' }); }
          else if (old && old.spair) { if (--old.spair.wr.writers <= 0) wakePipe(old.spair.wr); old.spair.rd.readers--; }
          else if (old && (old.fusedev || old.fuse)) fuseFdDrop(old);
          else if (old && old.ino) inoCloseFd(old);
          S.fds.set(a[1], { ...h, cloexec: name === 'dup3' && !!(a[2] & 0o2000000) }); S.bumpFifo(h); } return BigInt(a[1]); }
      case 'pipe': case 'pipe2': {
        const nb = name === 'pipe2' && !!(a[1] & 0x800);
        const cx = name === 'pipe2' && !!(a[1] & 0o2000000);
        const fifo = mkPipe();
        const r = S.allocFd(); S.fds.set(r, { fifo, end: 'r', nonblock: nb, cloexec: cx });
        const w = S.allocFd(); S.fds.set(w, { fifo, end: 'w', nonblock: nb, cloexec: cx });
        S.i32(a[0], r); S.i32(a[0] + 4, w); return 0n; }
      case 'socketpair': { const nb = !!(a[1] & 0x800), cx = !!(a[1] & 0x80000);
        const f1 = mkPipe(), f2 = mkPipe();
        const A = S.allocFd(); S.fds.set(A, { spair: { rd: f2, wr: f1 }, nonblock: nb, cloexec: cx });
        const B = S.allocFd(); S.fds.set(B, { spair: { rd: f1, wr: f2 }, nonblock: nb, cloexec: cx });
        S.i32(a[3], A); S.i32(a[3] + 4, B); return 0n; }

      case 'fork': case 'vfork': {
        // The vfork protocol of wali-musl. Its fork() is a macro: __wali_fork() -> this
        // syscall, which answers the CHILD pid, then setjmp -> fork() evaluates to 0 and
        // the child branch runs HERE, in the parent, against a copy of the fd table.
        // When that branch reaches execve/_exit we answer CHILD_DONE (0x7e57): the libc
        // wrapper longjmps back to the fork site, which now evaluates to the saved pid,
        // and the parent branch continues. Binaries built with the current toolchain carry
        // this wrapper (git, the remote helpers, python_cxx since its rebuild) -- one that
        // exports asyncify_* (busybox) never gets here; its fork is the real, twice-returning one.
        if (PLAIN_MUSL_FORK.test(S.modKey || '') && !S.forkMacro) {
          if (!unknownSyscalls.has('fork:plainmusl')) {
            unknownSyscalls.add('fork:plainmusl');
            post('[host] this binary was linked against the older wali-musl (plain fork(), no Asyncify) -> fork ENOSYS; use the walios shell for subprocess work' + String.fromCharCode(10), 2);
          }
          return err(E.NOSYS);
        }
        const pid = allocPid();
        const cfds = new Map([...S.fds].map(([k, v]) => { v.shared = true; return [k, { ...v }]; })); // both copies shared: closing one must not tear down the backing socket
        for (const v of cfds.values()) S.bumpFifo(v); // child inherits a ref on each pipe end
        // The child branch runs on the parent's state: chdir/sigaction/sigprocmask/umask
        // in it belong to the child, so snapshot them and put them back at CHILD_DONE.
        // The child's own view of the process state (see _win()): its fd copy, cwd, umask
        // and signal table; pending signals and their waiters stay the process's.
        const psig = S.sig;
        const csig = { handlers: new Map(psig.handlers), mask: psig.mask,
                       get pending() { return psig.pending; }, get intr() { return psig.intr; }, get waiters() { return psig.waiters; }, set waiters(v) { psig.waiters = v; } };
        S.childStack.push({ pid, fds: cfds, tid: S.curTid || 0, cwd: { p: S.cwd.p }, umask: S.umask, sig: csig, pgid: S.pgid, sid: S.sid });
        return BigInt(pid); }
      // execve is served by the worker loop (a new image on a fresh worker under the same
      // pid); wait4 and every other name in BLOCKING run in sysAsync.
      case 'exit': case 'exit_group': {
        if (S.inChild()) return S.parkChild({ exited: a[0] & 0xff });
        throw new ExitError(a[0], name === 'exit_group'); }
      case 'brk': { S.refresh(); if (!S.heapBrk) S.heapBrk = S.membuf.byteLength;
        if (a[0] === 0 || a[0] <= S.heapBrk) return BigInt(S.heapBrk); return err(E.NOMEM); }
      case 'mmap': {
        if (!(a[1] >>> 0)) return err(E.INVAL);
        if (!(a[3] & 0x20)) { const h = S.fds.get(a[4]); if (!h || !h.file) return err(E.BADF); }
        const base = S.mmapDo(a[0] >>> 0, a[1] >>> 0, a[3] | 0);
        if (base >= 0 && (a[3] & 0x10)) smUnmap(S, base, a[1] >>> 0);   // MAP_FIXED over a shared map
        if (base < 0) return BigInt(base);
        if (!(a[3] & 0x20)) {
          const h = S.fds.get(a[4]); if (!h || !h.file) return err(E.BADF);
          fileRead(h.file, Number(a[5]), a[1], { S, ptr: base });   // straight in: git maps whole packs this way
          if (a[3] & 1) {   // MAP_SHARED (and MAP_SHARED_VALIDATE): see fbMaps, smPull
            fbMaps.set(h.path, { pid: S.pid, sab: S.membuf, base, len: a[1] >>> 0 });
            if (!h.file.dev && !h.file.fnode) smAdd(S, h.file, base, Number(a[5]), a[1] >>> 0, !!(a[2] & 2) && h.acc !== 0);
          }
        }
        return BigInt(base); }
      case 'munmap': { smUnmap(S, a[0] >>> 0, a[1] >>> 0); S.mmapRelease(a[0] >>> 0, a[1]); S.keepOnFork(a[0] >>> 0, (a[0] >>> 0) + (a[1] >>> 0)); return 0n; }
      case 'mprotect':   // a shared map opened for writing later
        if (S.smaps && (a[2] & 2)) for (const m of S.smaps) if (m.base < (a[0] >>> 0) + (a[1] >>> 0) && m.base + m.len > (a[0] >>> 0)) m.w = true;
        return 0n;
      case 'madvise': {   // MADV_WIPEONFORK: a fork's child reads zeros there (forkCopyPages); MADV_KEEPONFORK undoes it
        const lo = a[0] >>> 0, hi = lo + (a[1] >>> 0), adv = a[2] | 0;
        if (adv === 18 || adv === 19) S.keepOnFork(lo, hi);
        if (adv === 18) (S.wipe || (S.wipe = [])).push([lo, hi]);
        return 0n; }
      case 'msync':   // MS_ASYNC only schedules the write (Xvfb's -fbdir block handler calls it every cycle); a reader of the file sees the stores anyway (fileRead)
        if ((a[2] & 4) && S.smaps) for (const m of [...S.smaps]) if (m.w) { const b = Math.max(m.base, a[0] >>> 0), e = Math.min(m.base + m.len, (a[0] >>> 0) + (a[1] >>> 0)); if (b < e) smPull(m.f, m.off + (b - m.base), e - b, m); }
        return 0n;
      case 'mremap': {
        // As Linux: the old range must be mapped (EFAULT), a mapping moves only with
        // MREMAP_MAYMOVE (without it, growing answers ENOMEM: Linux cannot grow it in place
        // either), and a moved or shrunk mapping gives its old pages back. The old version
        // copied from wherever a[0] pointed (a negative a[0] counted from the END of memory),
        // moved without MAYMOVE and never freed (2026-12-01: musl's main-thread stack probe,
        // pthread_getattr_np, "succeeded" on address -8192).
        const old = a[0] >>> 0, olen = a[1] >>> 0, nlen = a[2] >>> 0, fl = a[3] | 0;
        S.refresh();
        if (S.smaps && S.smaps.size && !a.smDone) {   // a shared file map: it stays one at its new place and size
          let sm = null; for (const m of S.smaps) if (m.base === old && m.len <= Math.ceil(olen / 4096) * 4096) { sm = m; break; }
          if (sm) {
            if (sm.w) smPull(sm.f, sm.off, sm.len, sm);
            smDel(sm); a.smDone = true;
            const r = S.sys('mremap', a), at = Number(r);
            if (at < 0) { smAdd(S, sm.f, sm.base, sm.off, sm.len, sm.w); return r; }
            if (nlen > sm.len) fileRead(sm.f, sm.off + sm.len, nlen - sm.len, { S, ptr: at + sm.len });
            smAdd(S, sm.f, at, sm.off, nlen, sm.w); return r;
          }
        }
        if ((old & 4095) || !nlen || (fl & ~3) || ((fl & 2) && !(fl & 1))) return err(E.INVAL);   // MREMAP_FIXED needs MAYMOVE
        if (!olen || old < 4096 || old + olen > S.membuf.byteLength) return err(E2.FAULT);
        let live = false;
        for (const [b, l] of S.mmapLive) if (old >= b && old + olen <= b + l) { live = true; break; }
        if (nlen <= olen && !(fl & 2)) {
          const keep = Math.ceil(nlen / PAGE) * PAGE;
          if (live && keep < olen) S.mmapRelease(old + keep, olen - keep);
          return BigInt(old);
        }
        // Linux grows in place when the pages after the mapping are free
        const oend = old + Math.ceil(olen / 4096) * 4096, nend = old + Math.ceil(nlen / 4096) * 4096;
        if (live && !(fl & 2) && S.mmapRangeFree(oend, nend) && S.mmapClaim(oend, nend)) {
          for (const [b0, l0] of S.mmapLive) if (old >= b0 && old < b0 + l0 && b0 + l0 === oend) { S.mmapLive.delete(oend); S.mmapLive.set(b0, nend - b0); break; }
          return BigInt(old);
        }
        if (!(fl & 1)) return err(E.NOMEM);
        const b = (fl & 2) ? S.mmapDo(a[4] >>> 0, nlen, 0x10 | 0x20) : Number(S.sys('mmap', [0, nlen, 3, 0x22, -1, 0n])); if (b < 0) return BigInt(b);
        S.refresh(); S.u8.copyWithin(b, old, old + olen);
        if (live) S.mmapRelease(old, olen);
        return BigInt(b); }
      case 'shmget': { const key = a[0] | 0, size = a[1] >>> 0, flags = a[2] | 0;
        let seg = key !== 0 ? shmSegs.get(key) : null;
        if (!seg) {
          if (key !== 0 && !(flags & 0o1000)) return err(E.NOENT); // no IPC_CREAT
          seg = { id: nextShmId++, key, buf: new Uint8Array(size), size };
          shmSegs.set(key || -seg.id, seg); shmById.set(seg.id, seg);
        }
        return BigInt(seg.id); }
      case 'shmat': { const seg = shmById.get(a[0] | 0); if (!seg) return err(E.INVAL);
        if (!footprintRoom(Math.ceil(seg.size / PAGE) * PAGE)) return err(E.NOMEM);   // iOS footprint budget
        let base;   // the old size, atomically (see mmapAlloc)
        try { base = S.memory.grow(Math.ceil(seg.size / PAGE)) * PAGE; } catch (e) { noteMemCeil(true); return err(E.NOMEM); }
        S.refresh();
        S.wbytes(base, seg.buf);
        S.shmAt.set(base, { seg, shadow: seg.buf.slice() }); fxShm(S);
        return BigInt(base); }
      case 'shmdt': { const base = a[0] >>> 0; const at = S.shmAt.get(base); if (!at) return err(E.INVAL);
        S.syncShmOne(base, at); S.shmAt.delete(base); return 0n; }
      case 'shmctl': { if ((a[1] | 0) === 0) { const seg = shmById.get(a[0] | 0); if (seg) { shmById.delete(seg.id); shmSegs.delete(seg.key || -seg.id); } } return 0n; } // IPC_RMID
      case 'getdents64': {
        const h = S.fds.get(a[0]); if (!h || !h.dir) return err(E.BADF);
        let st = S.dirState.get(a[0]);
        if (!st && !h.proc && dirs.has(h.path)) relatimeDir(h.path);   // a listing reads the directory (atime, relatime)
        if (!st) {
          // Re-read the OPFS listing at the start of each enumeration, so entries
          // created by another tab / the host app since we first looked show up
          // (the fault-in cache is once-only and would otherwise be stale).
          if (h.proc) {
            const n = procNode(S, h.path, true);
            const kinds = n && n.kind === 'dir' ? n.names : new Map();
            st = { names: ['.', '..', ...kinds.keys()], kinds, pos: 0 };
          } else {
            // ...unless it was listed a moment ago: opening the directory has just listed it,
            // and re-reading at once made every folder of a walk cost two listings (each a
            // round trip to the bridge in a PC folder).
            if (inOpfs(h.path)) { const at = opfsLoaded.get(h.path); if (!(at !== undefined && at >= opfsEpoch && Date.now() - at < OPFS_ENUM_FRESH)) opfsLoadDir(h.path, true, true); }
            st = { names: ['.', '..', ...(dirs.get(h.path) || [])], pos: 0 };   // || []: it may have just been found gone
            if (h.path === '/') for (const n of ['proc', 'sys']) if (!st.names.includes(n)) st.names.push(n);
            if (h.path === '/dev') for (const c of serialPorts()) { const n = 'ttyS' + (+c.slice(3) - 1); if (!st.names.includes(n)) st.names.push(n); }
          }
          S.dirState.set(a[0], st);
        }
        // (one refresh, Number writes, ASCII names copied by hand: a TextEncoder allocation, two BigInts and
        //  three refreshes per entry were ~1.3 us of each, 2026-12-14)
        let off = 0; S.refresh(); const u8 = S.u8, dv = S.dv, base = a[1] >>> 0, pre = h.path === '/' ? '/' : h.path + '/';
        while (st.pos < st.names.length) {
          const nm = st.names[st.pos]; let nb = null, nlen = nm.length;
          for (let i = 0; i < nm.length; i++) if (nm.charCodeAt(i) > 0x7f) { nb = te.encode(nm); nlen = nb.length; break; }
          const reclen = (19 + nlen + 1 + 7) & ~7;
          if (off + reclen > a[2]) break;
          const full = pre + nm;
          const fe = files.get(full);
          const pk = st.kinds && st.kinds.get(nm);
          const type = pk ? (pk === 'dir' ? 4 : pk === 'link' ? 10 : 8)
                     : dirs.has(full) || full === '/proc' || full === '/sys' || nm === '.' || nm === '..' ? 4 : (fe && fe.sym !== undefined) ? 10 : 8; // DT_DIR/DT_LNK/DT_REG
          // d_ino is the entry's st_ino, as on Linux. It was 1 for every entry, and bash's getcwd
          // (it walks "..", matching d_ino against stat(".")) found no match outside "/":
          // "shell-init: error retrieving current directory" on every bash start.
          const ino = nm === '.' ? inoOf(h.path) : nm === '..' ? inoOf(h.path === '/' ? '/' : h.path.slice(0, h.path.lastIndexOf('/')) || '/')
                    : fe ? inoOf(fe) : inoOf(full);
          const r = base + off;
          dv.setUint32(r, ino >>> 0, true); dv.setUint32(r + 4, Math.floor(ino / 4294967296), true); dv.setUint32(r + 8, st.pos + 1, true); dv.setUint32(r + 12, 0, true);
          dv.setUint16(r + 16, reclen, true); u8[r + 18] = type;
          if (nb) u8.set(nb, r + 19); else for (let i = 0; i < nlen; i++) u8[r + 19 + i] = nm.charCodeAt(i);
          u8[r + 19 + nlen] = 0;
          off += reclen; st.pos++;
        }
        S._csP = -1; return BigInt(off); }
      default: return S.sys0_4(name, a);
    }
  }
  // (sys0, continued: V8 optimizes a function only below a bytecode size the whole switch was far over,
  //  so every syscall ran its handler in the slower tiers; split by hand, 2026-12-14)
  sys0_4(name, a) {
    const S = this;
    switch (name) {
      case 'ioctl': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF); S.refresh(); const req = a[1] >>> 0;
        if (req === 0x5421) { const on = S.r32(a[2]) !== 0; h.nonblock = on; if (h.sock) h.sock.nonblock = on; return 0n; } // FIONBIO
        if (req === 0x541b) { let n = 0; // FIONREAD: bytes available to read
          if (h.ino) for (const e of h.ino.q) n += 16 + (e.name ? (inoEnc.encode(e.name).length + 1 + 15) & ~15 : 0);
          else if (h.fifo) n = h.fifo.chunks.reduce((t, c) => t + c.length, 0);
          else if (h.spair) n = h.spair.rd.chunks.reduce((t, c) => t + c.length, 0);
          else if (h.pty !== undefined) { const p = ptys.get(h.pty); n = (h.master ? p.toMaster : p.toSlave).length; }
          else if (h.file) n = Math.max(0, h.file.size - (h.off ? h.off.v : 0));
          else if (h.sock && h.sock.id) { const pk = initWisp().call(initWisp().OP.POLL, h.sock.id, 0, 0); n = pk.res > 0 ? pk.res : 0; }
          S.i32(a[2], n); return 0n; }
        if (h.pty !== undefined) { const p = ptys.get(h.pty);
          switch (req) {
            case 0x5401: S.wbytes(a[2], p.termios); return 0n;
            case 0x5402: case 0x5403: case 0x5404: p.termios = S.u8.slice(a[2], a[2] + 60); return 0n;
            case 0x5413: S.dv.setUint16(a[2], p.rows, true); S.dv.setUint16(a[2] + 2, p.cols, true); S.i32(a[2] + 4, 0); return 0n;
            case 0x5414: p.rows = S.dv.getUint16(a[2], true); p.cols = S.dv.getUint16(a[2] + 2, true); return 0n;
            case 0x80045430: S.i32(a[2], h.pty); return 0n;
            case 0x40045431: return 0n;
            case 0x540e: S.ctty = h.pty; return 0n;
            case 0x5420: if (h.master) p.pkt = S.r32(a[2]) !== 0; return 0n;   // TIOCPKT (packet mode on the master)
            case 0x540f: S.i32(a[2], p.pgrp || S.pid); return 0n;
            case 0x5410: p.pgrp = S.r32(a[2]); return 0n;
            // TIOCGPTPEER: Linux's value is _IO('T', 0x41) = 0x5441 (vte asks with that; the arg is
            // the open flags: O_CLOEXEC 0x80000, O_NONBLOCK 0x800); 0x40045441 kept for older callers
            case 0x5441: case 0x40045441: { const p2 = ptys.get(h.pty); if (p2) p2.fg = S; const fl = Number(BigInt.asUintN(32, BigInt(a[2] || 0)));
              const g = S.allocFd(); S.fds.set(g, { pty: h.pty, master: false, cloexec: req === 0x5441 && !!(fl & 0x80000), nonblock: req === 0x5441 && !!(fl & 0x800) }); return BigInt(g); }
            default: return 0n;
          } }
        if (h.sock && h.sock.serial) { const sk = h.sock, br = initWisp();
          switch (req) {
            case 0x5401: S.wbytes(a[2], sk.termios); return 0n;                                   // TCGETS
            case 0x5402: case 0x5403: case 0x5404:                                                // TCSETS / W / F
              sk.termios = S.u8.slice(a[2], a[2] + 60); serialSendCfg(sk); return 0n;
            case 0x5415: S.i32(a[2], sk.mctrl ?? (0x002 | 0x004 | 0x020 | 0x040 | 0x100)); return 0n;   // TIOCMGET: LE|DTR|RTS|CTS|DSR|CD
            case 0x5416: case 0x5417: case 0x5418: {                                              // TIOCMBIS / BIC / SET
              const v = S.r32(a[2]); let m = sk.mctrl ?? (0x002 | 0x004 | 0x020 | 0x040 | 0x100);
              m = req === 0x5416 ? (m | v) : req === 0x5417 ? (m & ~v) : v; sk.mctrl = m;
              const touch = req === 0x5418 ? 0x006 : v;
              br.call(br.OP.SIGNALS, sk.id, 0, 0, Uint8Array.of(touch & 0x002 ? +!!(m & 0x002) : 0xff, touch & 0x004 ? +!!(m & 0x004) : 0xff, 0xff)); return 0n; }
            case 0x5427: br.call(br.OP.SIGNALS, sk.id, 0, 0, Uint8Array.of(0xff, 0xff, 1)); return 0n;   // TIOCSBRK
            case 0x5428: br.call(br.OP.SIGNALS, sk.id, 0, 0, Uint8Array.of(0xff, 0xff, 0)); return 0n;   // TIOCCBRK
            case 0x5409: case 0x540a: case 0x540b: case 0x540c: case 0x540d: return 0n;            // TCSBRK TCXONC TCFLSH TIOCEXCL TIOCNXCL
            case 0x5413: S.u8.fill(0, a[2], a[2] + 8); return 0n;                                 // TIOCGWINSZ: 0x0
            default: return 0n;
          } }
        if (h.std === undefined) return err(E.NOTTY);
        if (req === 0x5413) { S.dv.setUint16(a[2], winRows, true); S.dv.setUint16(a[2] + 2, winCols, true); S.i32(a[2] + 4, 0); } // ssh reads local tty size here
        if (req === 0x5401) S.wbytes(a[2], defaultTermios());
        return 0n; }
      case 'fcntl': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        if (a[1] === 0 || a[1] === 1030) { // F_DUPFD / F_DUPFD_CLOEXEC: arg is a 32-bit int (the
          // minimum fd). musl passes it variadic as a 64-bit long with garbage high bits, so mask
          // to 32 bits â€” else the dup lands at a bogus fd number and poisons the fd table.
          const min = Number(BigInt.asUintN(32, BigInt(a[2] || 0))); let g = min; while (S.fds.has(g)) g++;
          h.shared = true; S.fds.set(g, { ...h, cloexec: a[1] === 1030 }); S.bumpFifo(h); return BigInt(g);
        }
        if (a[1] === 1) return h.cloexec ? 1n : 0n;                      // F_GETFD
        // F_SETFD / F_SETFL: same 64-bit vararg with garbage high bits. Number() of such a
        // value rounds (doubles carry 53 bits), so `Number(x) & 1` read FD_CLOEXEC as 0 --
        // git's notify pipe then stayed open in the exec'd pack-objects and send-pack waited
        // on it forever (every `git push` hung after the ref negotiation).
        const lo = (x) => Number(BigInt.asUintN(32, BigInt(x || 0)));
        if (a[1] === 2) { h.cloexec = !!(lo(a[2]) & 1); return 0n; }     // F_SETFD (FD_CLOEXEC)
        if (a[1] === 3) return BigInt(2 | (h.nonblock ? 0x800 : 0));
        // F_SETFL: a socket's reads and writes test h.sock.nonblock (as FIONBIO sets it). Setting only
        // h.nonblock left a socket made non-blocking this way blocking: c-ares (the farm's curl, so
        // git's https helper) reads its DNS socket until EAGAIN, and that last read waited 5 s.
        if (a[1] === 4) { h.nonblock = !!(lo(a[2]) & 0x800); if (h.sock) h.sock.nonblock = h.nonblock; return 0n; }
        if (a[1] === 5 || a[1] === 6 || a[1] === 7 || a[1] === 36 || a[1] === 37 || a[1] === 38) return lockTry(S, 'fcntl', [a[0], a[1], a[2]]);
        return 0n; }
      case 'flock': return lockTry(S, 'flock', a);
      // mount(2): FUSE (fstype fuse / fuse.<subtype>, data "fd=N,rootmode=..,user_id=..,group_id=..")
      // and bind mounts (MS_BIND). The mount table (mountTab) is what /proc/mounts lists.
      case 'mount': {
        if (S.cred.euid !== 0) return err(E.PERM);
        const src = a[0] ? S.cstr(a[0]) : '', fstype = a[2] ? S.cstr(a[2]) : '', flags = a[3] >>> 0, data = a[4] ? S.cstr(a[4]) : '';
        const tgt = S.follow(S.atPath(-100, S.cstr(a[1])));
        opfsFault(tgt);
        const tm = mountOf(tgt);
        if (!dirs.has(tgt) && !(tm && tm.path === tgt && tm.type === 'fuse')) return err(files.has(tgt) ? E.NOTDIR : E.NOENT);
        if (flags & 32) return 0n;                                   // MS_REMOUNT: options are not tracked
        if (flags & 4096) {                                          // MS_BIND
          const sp = S.follow(S.atPath(-100, src)); opfsFault(sp);
          const sm = mountOf(sp);
          if (!dirs.has(sp) && !(sm && sm.type === 'fuse')) return err(E.NOENT);
          if (underPath(sp, tgt) && sp !== tgt) return err(EN.LOOP);
          mountAdd({ path: tgt, type: 'bind', src: sp, source: sp, fstype: (sm && sm.fstype) || 'none', opts: (flags & 1) ? 'ro' : 'rw' });
          return 0n; }
        if (fstype === 'fuse' || fstype.startsWith('fuse.')) { const e2 = fuseMount(S, src, tgt, fstype, flags, data); return e2 ? err(e2) : 0n; }
        return err(EN.NODEV); }                                      // no such filesystem type
      case 'umount2': case 'umount': {
        if (S.cred.euid !== 0) return err(E.PERM);
        const flags = name === 'umount2' ? (a[1] >>> 0) : 0;
        if (flags & ~0xf) return err(E.INVAL);
        const tgt = S.follow(S.atPath(-100, S.cstr(a[0])));
        const m = mountTab.find((x) => x.path === tgt && (x.type === 'fuse' || x.type === 'bind'));
        if (!m) return err(E.INVAL);                                 // not a mount point
        if (m.type === 'bind') { mountRemove(m); return 0n; }
        const e2 = fuseUmount(m, flags); return e2 ? err(e2) : 0n; }
      case 'clock_gettime': { if (a[0] === 2 || a[0] === 3) {   // CLOCK_PROCESS/THREAD_CPUTIME_ID: CPU used, not the wall clock
          const c = procCpu(S), ms = c.u + c.s; S.i64(a[1], BigInt(Math.floor(ms / 1000))); S.i64(a[1] + 8, BigInt(Math.floor((ms % 1000) * 1e6))); return 0n; }
        if (a[0] === 1 || a[0] === 4 || a[0] === 6 || a[0] === 7) {   // MONOTONIC, _RAW, _COARSE, BOOTTIME (the last two answered the real time)
          const ms = performance.now(); S.i64(a[1], BigInt(Math.floor(ms / 1000))); S.i64(a[1] + 8, BigInt(Math.floor((ms % 1000) * 1e6))); return 0n; }
        // CLOCK_REALTIME with sub-ms resolution, as on Linux: musl's mkdtemp/mkstemp name their
        // retries from tv_nsec, and Date.now()'s whole ms gave all 100 retries in one ms the same
        // name (git's mks_tempfile_dt died "unable to create temp-file: File exists", t4020)
        const ms = nowEpoch(); S.i64(a[1], BigInt(Math.floor(ms / 1000))); S.i64(a[1] + 8, BigInt(Math.floor((ms % 1000) * 1e6))); return 0n; }
      case 'gettimeofday': { const ms = nowEpoch(); S.i64(a[0], BigInt(Math.floor(ms / 1000))); S.i64(a[0] + 8, BigInt(Math.floor((ms % 1000) * 1000))); return 0n; }
      case 'clock_getres': { if (a[1]) { S.i64(a[1], 0n); S.i64(a[1] + 8, 1000n); } return 0n; }
      case 'times': { if (a[0]) { const c = procCpu(S), t = (ms) => Math.floor(ms / 10);   // clock_t ticks, CLK_TCK 100
          S.wLong(a[0], 0, t(c.u)); S.wLong(a[0], 1, t(c.s)); S.wLong(a[0], 2, t(S.cu || 0)); S.wLong(a[0], 3, t(S.cs || 0)); }
        return BigInt(Math.floor(performance.now() / 10) & 0x7fffffff); }
      case 'setitimer': { const which = a[0] | 0; S.refresh();
        if (a[2]) S.wrItimer(a[2], which);
        if (a[1] && which === 0) {
          const ivMs = S.rLong(a[1], 0) * 1000 + S.rLong(a[1], 1) / 1000;
          const vMs = S.rLong(a[1], 2) * 1000 + S.rLong(a[1], 3) / 1000;
          S.armItimer(0, vMs, ivMs);
        }
        return 0n; }
      case 'getitimer': { if (a[1]) { S.refresh(); S.wrItimer(a[1], a[0] | 0); } return 0n; }
      // inotify (see inoSys): the fd's tfd.count = queued events, so it polls like an eventfd
      case 'inotify_init': case 'inotify_init1': { const fl = name === 'inotify_init1' ? (a[0] | 0) : 0;
        if (fl & ~(0x800 | 0x80000)) return err(E.INVAL);
        const g = S.allocFd(), tfd = { count: 0, deadline: 0, intervalMs: 0, to: null, waiters: [] };
        S.fds.set(g, { ino: { wds: new Map(), nextWd: 1, q: [], tfd, refs: 1 }, tfd, nonblock: !!(fl & 0x800), cloexec: !!(fl & 0x80000) });
        return BigInt(g); }
      case 'inotify_add_watch': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF); if (!h.ino) return err(E.INVAL);
        let mask = a[2] >>> 0; if (!(mask & IN_ALL)) return err(E.INVAL);
        if ((mask & IN.MASK_ADD) && (mask & IN.MASK_CREATE)) return err(E.INVAL);
        let p = S.atPath(-100, S.cstr(a[1])); opfsFault(p);
        if (!(mask & IN.DONT_FOLLOW)) p = S.follow(p);
        if (!dirs.has(p) && !files.has(p)) return err(E.NOENT);
        if ((mask & IN.ONLYDIR) && !dirs.has(p)) return err(E.NOTDIR);
        const ino = h.ino, s = inoWatches.get(p) || new Set();
        for (const x of s) if (x.ino === ino) {   // already watched by this instance: same wd
          if (mask & IN.MASK_CREATE) return err(E.EXIST);
          const w = ino.wds.get(x.wd); w.mask = (mask & IN.MASK_ADD) ? (w.mask | mask) : mask; return BigInt(x.wd); }
        const wd = ino.nextWd++; ino.wds.set(wd, { path: p, mask }); s.add({ ino, wd }); inoWatches.set(p, s); inoLive++;
        return BigInt(wd); }
      case 'inotify_rm_watch': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF); if (!h.ino) return err(E.INVAL);
        if (!h.ino.wds.has(a[1] | 0)) return err(E.INVAL); inoUnwatch(h.ino, a[1] | 0); return 0n; }
      // eventfd(initval, flags): a counter a write adds to and a read takes (all of it, or 1 with
      // EFD_SEMAPHORE), waiting while it is 0 -- timerfd's machinery (count, waiters, read, poll/
      // select/epoll readiness, close) without the timer. GLib's main loop wakes itself with one:
      // ENOSYS sent it to a pipe and every GLib/GTK program printed a warning.
      case 'eventfd': case 'eventfd2': { const fl = name === 'eventfd2' ? (a[1] | 0) : 0, g = S.allocFd();
        S.fds.set(g, { tfd: { count: Number(a[0]) >>> 0, deadline: 0, intervalMs: 0, to: null, waiters: [], efd: true, sem: !!(fl & 1) },
                       nonblock: !!(fl & 0x800), cloexec: !!(fl & 0x80000) });
        return BigInt(g); }
      case 'timerfd_create': { const g = S.allocFd();
        S.fds.set(g, { tfd: { count: 0, deadline: 0, intervalMs: 0, to: null, waiters: [], mono: a[0] === 1 || a[0] === 7 }, nonblock: !!(a[1] & 0x800), cloexec: !!(a[1] & 0x80000) });
        return BigInt(g); }
      case 'timerfd_settime': { const h = S.fds.get(a[0]); if (!h || !h.tfd) return err(E.BADF);
        S.refresh(); const t = h.tfd;
        if (a[3]) { S.wrTs(a[3], t.intervalMs); S.wrTs(a[3] + 16, t.deadline ? Math.max(0, t.deadline - Date.now()) : 0); }
        const ivMs = Number(S.r64(a[2])) * 1000 + S.tsNs(a[2]) / 1e6;
        let vMs = Number(S.r64(a[2] + 16)) * 1000 + S.tsNs(a[2] + 16) / 1e6;
        // TFD_TIMER_ABSTIME: a time on the timer's own clock (a monotonic one was read as a date, so
        // it fired at once). A time already past fires now; only 0 disarms.
        if ((a[1] & 1) && vMs > 0) vMs = Math.max(1e-3, vMs - (t.mono ? performance.now() : nowEpoch()));
        if (t.to) { clearTimeout(t.to); t.to = null; }
        t.deadline = 0; t.intervalMs = ivMs; t.count = 0;
        if (vMs > 0) { t.deadline = Date.now() + vMs;
          { const fire = () => { t.count++; const w = t.waiters; t.waiters = []; for (const f of w) f('t');
              if (t.intervalMs > 0) { t.deadline = Date.now() + t.intervalMs; t.to = setTimeout(fire, t.intervalMs); } else { t.deadline = 0; t.to = null; } };
            t.to = setTimeout(fire, vMs); } }
        return 0n; }
      default: return S.sys0_5(name, a);
    }
  }
  // (sys0, continued: V8 optimizes a function only below a bytecode size the whole switch was far over,
  //  so every syscall ran its handler in the slower tiers; split by hand, 2026-12-14)
  sys0_5(name, a) {
    const S = this;
    switch (name) {
      case 'timerfd_gettime': { const h = S.fds.get(a[0]); if (!h || !h.tfd) return err(E.BADF); S.refresh();
        S.wrTs(a[1], h.tfd.intervalMs); S.wrTs(a[1] + 16, h.tfd.deadline ? Math.max(0, h.tfd.deadline - Date.now()) : 0);
        return 0n; }
      case 'uname': { ['Linux', 'wali', '6.1.0-wali', '#1 WALI-browser', 'wasm32', ''].forEach((s, i) => S.wstr(a[0] + i * 65, s, 65)); return 0n; }
      case 'getuid': return BigInt(S.cred.uid); case 'geteuid': return BigInt(S.cred.euid);
      case 'getgid': return BigInt(S.cred.gid); case 'getegid': return BigInt(S.cred.egid);
      case 'setuid': { const u = a[0] | 0, was = { ...S.cred };
        if (S.cred.euid === 0) { S.cred.uid = S.cred.euid = S.cred.suid = u; capSetuid(S.cred, was); return 0n; }
        if (u === S.cred.uid || u === S.cred.suid) { S.cred.euid = u; capSetuid(S.cred, was); return 0n; }
        return err(E.PERM); }
      case 'setgid': { const g = a[0] | 0;
        if (S.cred.euid === 0) { S.cred.gid = S.cred.egid = S.cred.sgid = g; return 0n; }
        if (g === S.cred.gid || g === S.cred.sgid) { S.cred.egid = g; return 0n; }
        return err(E.PERM); }
      case 'setreuid': case 'setresuid': { const ids = name === 'setreuid' ? [a[0] | 0, a[1] | 0, -1] : [a[0] | 0, a[1] | 0, a[2] | 0];
        const ok = (x) => x === -1 || S.cred.euid === 0 || x === S.cred.uid || x === S.cred.euid || x === S.cred.suid;
        if (!ids.every(ok)) return err(E.PERM);
        const was = { ...S.cred };
        if (ids[0] !== -1) S.cred.uid = ids[0]; if (ids[1] !== -1) S.cred.euid = ids[1]; if (ids[2] !== -1) S.cred.suid = ids[2];
        capSetuid(S.cred, was);
        return 0n; }
      case 'setregid': case 'setresgid': { const ids = name === 'setregid' ? [a[0] | 0, a[1] | 0, -1] : [a[0] | 0, a[1] | 0, a[2] | 0];
        const ok = (x) => x === -1 || S.cred.euid === 0 || x === S.cred.gid || x === S.cred.egid || x === S.cred.sgid;
        if (!ids.every(ok)) return err(E.PERM);
        if (ids[0] !== -1) S.cred.gid = ids[0]; if (ids[1] !== -1) S.cred.egid = ids[1]; if (ids[2] !== -1) S.cred.sgid = ids[2];
        return 0n; }
      // The filesystem checks here go by the effective ids, so a different fsuid is not taken: the answer
      // is the current one, which is also how Linux refuses (no error: callers ask twice to see).
      case 'setfsuid': return BigInt(S.cred.euid); case 'setfsgid': return BigInt(S.cred.egid);
      case 'getresuid': { S.i32(a[0], S.cred.uid); S.i32(a[1], S.cred.euid); S.i32(a[2], S.cred.suid); return 0n; }
      case 'getresgid': { S.i32(a[0], S.cred.gid); S.i32(a[1], S.cred.egid); S.i32(a[2], S.cred.sgid); return 0n; }
      case 'getgroups': { const size = a[0] | 0, g = S.cred.groups || [];
        if (size === 0) return BigInt(g.length);
        if (size < g.length) return err(E.INVAL);
        S.refresh(); for (let i = 0; i < g.length; i++) S.i32(a[1] + i * 4, g[i]); return BigInt(g.length); }
      case 'setgroups': { if (S.cred.euid !== 0) return err(E.PERM);
        const n = a[0] | 0; S.refresh(); const g = [];
        for (let i = 0; i < n; i++) g.push(S.r32(a[1] + i * 4));
        S.cred.groups = g; return 0n; }
      case 'chroot': return 0n;
      case 'getpid': return BigInt(S.inChild() ? S.childStack[S.childStack.length - 1].pid : S.pid);
      // ORPHANS REPARENT TO INIT. This returned S.ppid unconditionally, so a child whose
      // parent had already exited still named the DEAD pid -- Linux says 1. It matters
      // because the idiom for "did my parent survive?" is exactly this comparison, and
      // OpenSSH's configure uses it to decide whether to SIGKILL:
      //     pid = getppid(); ... kill(pid, SIGTERM); sleep(1);
      //     if (getppid() == pid) kill(pid, SIGKILL);   /* "parent did not exit, shoot it" */
      // With a stale ppid that test is always true, so the child fires SIGKILL at a pid it
      // no longer owns -- which, once pids are reused, is somebody else's process.
      case 'getppid': { if (S.inChild()) return BigInt(S.pid);
        const pp = S.ppid || 0;
        return BigInt(pp && procs.has(pp) ? pp : 1); }
      case 'gettid': return BigInt(S.curTid || S.pid);
      case 'getpgid': { const q = a[0] | 0; if (!q || q === S.selfPid) return BigInt(S.pgid);
        const T = procs.get(q); if (T) return BigInt(T.pgid);
        const Z = zombies.get(q); return Z ? BigInt(Z.pgid) : err(E.SRCH); }
      case 'getpgrp': return BigInt(S.pgid);
      case 'setpgid': { const q = a[0] | 0, me = S.selfPid; const T = (!q || q === me) ? S : procs.get(q);
        if (!T) return err(E.SRCH); T.pgid = (a[1] | 0) || (T === S ? me : T.pid); return 0n; }
      case 'setsid': { const me = S.selfPid; S.pgid = me; S.sid = me; return BigInt(me); }
      case 'getsid': { const q = a[0] | 0; if (!q || q === S.selfPid) return BigInt(S.sid);
        const T = procs.get(q); return T ? BigInt(T.sid) : err(E.SRCH); }
      case 'set_tid_address': return BigInt(S.curTid || S.pid);
      case 'tkill': case 'tgkill': case 'kill': {
        const sig = name === 'tgkill' ? (a[2] | 0) : (a[1] | 0);
        const pid = name === 'tgkill' ? (a[1] | 0) : (a[0] | 0);
        const isSelf = (q) => q === S.pid || (S.inChild() && S.childStack.some(c => c.pid === q));
        if (!sig) { if (name === 'kill' && pid <= 0) return 0n; return (procs.has(pid) || isSelf(pid) || zombies.has(pid)) ? 0n : err(E.SRCH); }
        const targets = [];
        if (name === 'kill' && pid <= 0) {
          if (pid === -1) { for (const T of procs.values()) if (T !== S) targets.push(T); } // Linux: -1 excludes the caller
          else { const pg = pid === 0 ? S.pgid : -pid; for (const T of procs.values()) if (T.pgid === pg) targets.push(T); }
          if (!targets.length) return [...zombies.values()].some((z) => z.pgid === (pid === 0 ? S.pgid : -pid)) ? 0n : err(E.SRCH);
        } else if (name === 'kill' && S.inChild() && pid === S.pid) {
          // THE CHILD IS SIGNALLING ITS PARENT, and in the vfork protocol both run on THIS
          // Process object -- the child inside the parent's window, the parent suspended at
          // the fork site. Delivering now runs the PARENT's handler in the CHILD's context
          // and consumes the signal, so the parent resumes having never seen it.
          //
          // That is the whole reason OpenSSH's configure hung: its SA_RESTART probe forks,
          // the child kills the parent, and the parent then waits in select(NULL) for a
          // signal the child had already absorbed. Measured: kill(128) from child 136 was
          // "delivering to [128]" -- correct pid, wrong running context.
          //
          // So queue it. parkChild() drains the queue when the window closes, which is
          // exactly when the parent becomes the running context again; predeliver runs at
          // its next syscall entry, so a parked select() returns EINTR as POSIX promises.
          (S.sigQueuedForParent || (S.sigQueuedForParent = [])).push(sig);
          return 0n;
        } else if (name !== 'kill' && pid >= 2 && pid <= (S._nextTid || 1) && !procs.has(pid)) {
          // tkill/tgkill of one of this process's own threads (threadSpawn's tids 2..N): the
          // signal goes to the process (its handler runs on the main thread). It was ESRCH, and Blink,
          // which interrupts its other threads with tkill at exit, aborted (minio: trap).
          // What that thread is blocked in ends with EINTR (onSigWakeAsync), unless the handler is
          // SA_RESTART: a read() of a pipe went on waiting, and ECL never exited.
          const h = S.sig.handlers.get(sig);
          if (h && isSigHandler(h.ptr) && !(h.flags & 0x10000000)) S.sig.intr.add(pid);
          targets.push(S);
        } else {
          const T = procs.get(pid) || (isSelf(pid) ? S : null);
          if (!T) return zombies.has(pid) ? 0n : err(E.SRCH);          // a zombie accepts and ignores signals
          targets.push(T);
        }
        for (const T of targets) postSignal(T, sig);
        return 0n; }
      case 'rt_sigaction': { const sig = a[0] | 0; S.refresh();
        const old = S.sig.handlers.get(sig);
        if (a[2]) { S.i32(a[2], old ? old.ptr : 0); S.i32(a[2] + 4, old ? old.flags : 0); S.i64(a[2] + 8, 0n); S.i64(a[2] + 16, BigInt.asIntN(64, (old && old.mask) || 0n)); }
        // k_sigaction (verified by dumping a real sigaction call): handler@0, flags@4, sa_mask@16
        if (a[1]) S.sig.handlers.set(sig, S.lp64 ? { ptr: S.rP(a[1]), flags: S.r32(a[1] + 8), mask: BigInt.asUintN(64, S.r64(a[1] + 24)) } : { ptr: S.r32(a[1]), flags: S.r32(a[1] + 4), mask: BigInt.asUintN(64, S.r64(a[1] + 16)) });
        return 0n; }
      case 'rt_sigprocmask': { const how = a[0] | 0; S.refresh();
        // Read the new set BEFORE writing the old one: ash's sigprocmask2() passes the SAME
        // buffer for both (block everything, get the old mask back in place). Writing first
        // replaced the guest's fillset with the old mask, so nothing was blocked between
        // its "any SIGCHLD yet?" check and sigsuspend(old) -- a child exiting in that window
        // had its SIGCHLD delivered early, and sigsuspend then waited for a signal that had
        // already been consumed: `sleep 5 & kill $!; wait $!` hung about one run in five.
        const m = a[1] ? BigInt.asUintN(64, S.r64(a[1])) : null;
        if (a[2]) S.i64(a[2], BigInt.asIntN(64, S.sig.mask));
        if (m !== null) { if (how === 0) S.sig.mask |= m; else if (how === 1) S.sig.mask &= ~m; else S.sig.mask = m; }
        return 0n; }
      case 'rt_sigpending': { S.refresh(); let m = 0n; for (const s of S.sig.pending) m |= 1n << BigInt(s - 1); S.i64(a[0], BigInt.asIntN(64, m)); return 0n; }
      case 'prctl': {
        // PR_SET_NAME / PR_GET_NAME: the task name /proc/<pid>/comm and stat show. busybox
        // runs a NOEXEC applet (sleep, yes, ...) in the forked shell WITHOUT exec and names
        // it this way (set_task_comm), which is how pidof / killall / pgrep find it.
        // A thread names only itself (Python names each one; ps and htop showed the last as the process).
        const thr = S.curTid && (S._threads || []).find((w) => w._tid === S.curTid);
        if ((a[0] | 0) === 15) { const n = S.cstr(a[1]).slice(0, 15); if (thr) thr._comm = n; else S.comm = n; return 0n; }
        if ((a[0] | 0) === 16) { S.wstr(a[1], (thr && thr._comm) || procComm(S), 16); return 0n; }
        // PR_CAPBSET_READ / _DROP: libcap finds the last capability by asking until EINVAL
        if ((a[0] | 0) === 23 || (a[0] | 0) === 24) { const c = capsOf(S.cred), n = a[1];
          if (!(n >= 0 && n <= CAP_LAST)) return err(E.INVAL);
          if ((a[0] | 0) === 23) return (c.b >> BigInt(n)) & 1n;
          if (!((c.e >> CAP_SETPCAP) & 1n)) return err(E.PERM);
          S.cred.cap = { ...c, b: c.b & ~(1n << BigInt(n)) }; return 0n; }
        return 0n; }
      // capget(2) / capset(2). The header is { u32 version, int pid }, the data one (v1) or two
      // (v2, v3) of { u32 effective, permitted, inheritable }. An unknown version is answered with
      // the one this kernel prefers, which is how libcap asks for it (with no data pointer).
      case 'capget': case 'capset': { const hp = a[0], dp = a[1];
        if (capPtrBad(S, hp, 8)) return err(E2.FAULT);
        const ver = S.r32(hp) >>> 0, n = ver === 0x19980330 ? 1 : (ver === 0x20071026 || ver === 0x20080522) ? 2 : 0;
        if (!n) { S.i32(hp, 0x20080522); return name === 'capget' && !dp ? 0n : err(E.INVAL); }
        const pid = S.r32(hp + 4), self = !pid || pid === S.selfPid || pid === S.curTid;
        if (name === 'capget') {
          if (!dp) return 0n;
          if (pid < 0) return err(E.INVAL);
          const T = self ? S : procs.get(pid); if (!T) return err(E.SRCH);
          if (capPtrBad(S, dp, 12 * n)) return err(E2.FAULT);
          const c = capsOf(T.cred);
          for (let k = 0; k < n; k++) [c.e, c.p, c.i].forEach((m, j) => S.i32(dp + 12 * k + 4 * j, Number(BigInt.asIntN(32, m >> BigInt(32 * k)))));
          return 0n; }
        if (!self) return err(E.PERM);
        if (capPtrBad(S, dp, 12 * n)) return err(E2.FAULT);
        const [e, p, i] = [0, 1, 2].map((j) => { let m = 0n; for (let k = 0; k < n; k++) m |= BigInt(S.r32(dp + 12 * k + 4 * j) >>> 0) << BigInt(32 * k); return m & CAP_FULL; });
        const o = capsOf(S.cred), within = (x, y) => (x & ~y) === 0n;
        if (!((o.e >> CAP_SETPCAP) & 1n) && !within(i, o.i | o.p)) return err(E.PERM);
        if (!within(i, o.i | o.b) || !within(p, o.p) || !within(e, p)) return err(E.PERM);
        S.cred.cap = { e, p, i, b: o.b };
        return 0n; }
      case 'sigaltstack': case 'rt_sigreturn': return 0n;
      // Not implemented, ON PURPOSE and quietly: callers try them as a fast path and fall back
      // to read/write on ENOSYS (Python's shutil.copyfile, coreutils cp). As unknown syscalls
      // they printed "unimplemented syscall ... this program may fail" on every file copy.
      case 'sendfile': case 'copy_file_range': return err(E.NOSYS);
      // posix_fadvise / readahead: ADVICE about the page cache, which this kernel does not
      // have. Success without doing anything is what Linux returns for advice it ignores (xz
      // calls fadvise(SEQUENTIAL) on every input; it printed "unimplemented syscall").
      case 'readahead': return 0n;
      // tgkill of a thread in ANOTHER process, for Blink (neither is a Linux system call). Its threads say
      // where their pending-signal bits and their "look here" flag are; a sender's signal is set there, and
      // what the thread is blocked in ends with EINTR, as for a tkill inside the process. (Wine's server
      // suspends the threads of its clients this way; .NET does it at every garbage collection.)
      case 'thread_reg': { const T = S.guestThreads || (S.guestThreads = new Map());                              // guest tid, bits, flag
        const at = S.guestBits || (S.guestBits = new Map()), old = T.get(a[0] | 0);                                // this kernel's tid -> its bits
        if (a[1] && (a[0] | 0) === S.pid) { T.clear(); at.clear(); } else if (old) at.delete(old.tid);                // (a main thread starts: after an exec the others are gone)
        if (a[1]) { const t = { tid: S.curTid || S.pid, sigs: a[1] >>> 0, flag: a[2] >>> 0 }; T.set(a[0] | 0, t); at.set(t.tid, t.sigs); } else T.delete(a[0] | 0);
        return 0n; }
      case 'thread_kill': { const T = procs.get(a[0] | 0), t = T && T.guestThreads && T.guestThreads.get(a[1] | 0), sig = a[2] | 0;   // pid, guest tid, signal
        if (!t) return err(E.SRCH);
        if (!sig) return 0n;
        const b = T.memory.buffer, w = new Int32Array(b), i = t.sigs >>> 2;
        Atomics.or(w, i + (sig > 32 ? 1 : 0), 1 << ((sig - 1) & 31));
        Atomics.store(new Uint8Array(b), t.flag, 1);
        // SIGSYS, Blink's own nudge, until the thread has taken them: one between its look and its sleep is lost
        const nudge = () => { if (procs.get(T.pid) !== T || T.guestThreads.get(a[1] | 0) !== t || !(Atomics.load(w, i) || Atomics.load(w, i + 1))) return;
          T.sig.intr.add(t.tid); postSignal(T, 31); setTimeout(nudge, 5); };
        nudge();
        return 0n; }
      // Blink's live shared maps (see shmLive): none of these is a Linux system call.
      case 'shm_live': { const h = (a[0] | 0) < 0 ? null : S.fds.get(a[0]); if (!h && (a[0] | 0) >= 0) return 0n;   // fd, offset, length, protection
        return BigInt(shmLive(S, h, Number(a[1]), Number(a[2]), a[3] | 0)); }
      case 'shm_page': return BigInt(shmTouch(S, a[0] | 0, a[1] >>> 0));                                          // segment, page
      case 'shm_drop': { const g = liveSegs.get(a[0] | 0); if (g && S.live && S.live.has(g)) shmDrop(S, g, Number(a[1])); return 0n; }   // segment, pages
      case 'shm_sync': { const g = liveSegs.get(a[0] | 0);                                                        // segment, first page, pages
        if (g && g.f && g.f.sm && S.live && S.live.has(g)) smPull(g.f, Number(a[1]) * SHM_PG, Number(a[2]) * SHM_PG, g); return 0n; }
      case 'fadvise': case 'fadvise64': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        if ((a[3] | 0) === 4 && h.file && !Number(a[1]) && !Number(a[2])) fileCold(h.file);
        return 0n; }
      // Extended attributes: this VFS has none, so EOPNOTSUPP (95), what Linux answers on a
      // filesystem mounted without xattr support. rsync probes lgetxattr at startup; as an
      // unknown syscall it printed "unimplemented syscall" on every run.
      case 'getxattr': case 'lgetxattr': case 'fgetxattr': case 'setxattr': case 'lsetxattr': case 'fsetxattr':
      case 'listxattr': case 'llistxattr': case 'flistxattr': case 'removexattr': case 'lremovexattr': case 'fremovexattr':
        return err(95);
      case 'futex': { const uaddr = a[0] >>> 0, fop = a[1] & 0x7f, val = a[2] | 0;
        S.refresh(); S.syncShm();
        let at = null, base = 0;
        for (const [b, x] of S.shmAt) if (uaddr >= b && uaddr < b + x.seg.size) { at = x; base = b; break; }
        if (fop === 1 || fop === 10) { if (!at) return 0n; // WAKE
          const off = uaddr - base, wl = at.seg.waiters && at.seg.waiters.get(off); let n = 0;
          if (wl) while (wl.length && n < val) { wl.shift()('wake'); n++; } return BigInt(n); }
        if (fop === 0 || fop === 9) { // WAIT: value check only -- a real wait is the guest's own memory.atomic.wait
          if (S.dv.getInt32(uaddr, true) !== val) return err(E.AGAIN);
          return 0n; }
        return 0n; }
      case 'sched_getaffinity': { // a mask of PROC_CPUS cpus; Linux copies its cpumask (whole longs) and returns its size
        const n = Math.ceil(PROC_CPUS / 64) * 8; if ((a[1] >>> 0) < n) return err(E.INVAL);
        S.refresh(); S.u8.fill(0, a[2], a[2] + n); for (let i = 0; i < PROC_CPUS; i++) S.u8[a[2] + (i >> 3)] |= 1 << (i & 7);
        return BigInt(n); }
      // Scheduling and robust-futex calls a single-CPU, non-real-time Linux answers trivially.
      // They reached the kernel only through musl's typed wrappers before; now raw syscall()
      // dispatches them too (build/compiler/sysroot32/syscalls-extra.py), so they must not ENOSYS.
      case 'sched_setaffinity': return 0n;
      // preadv/pwritev(2)(fd, iov, cnt, pos_l, pos_h[, flags]): pread64/pwrite64 per buffer at
      // a moving offset; a short transfer ends the call. A 32-bit caller splits the offset into
      // two longs (musl: (long)off, (long)(off>>32)); a 64-bit one passes it whole in pos_l.
      case 'preadv': case 'preadv2': case 'pwritev': case 'pwritev2': {
        const lo = Number(a[3]), hi = Number(a[4]) >>> 0;
        let off = hi ? (lo >>> 0) + hi * 4294967296 : (lo < 0 ? lo >>> 0 : lo);
        if (name.endsWith('2') && off === 0xFFFFFFFF && hi === 0xFFFFFFFF) return S.sys(name.startsWith('p') && name[1] === 'r' ? 'readv' : 'writev', [a[0], a[1], a[2]]);   // offset -1: current position
        const op = name[1] === 'r' ? 'pread64' : 'pwrite64';
        let t = 0n;
        for (let i = 0; i < (a[2] | 0); i++) {
          const [p, l] = S.iovAt(a[1], i); if (!l) continue;
          const r = S.sys(op, [a[0], p, l, BigInt(off)]);
          if (r < 0n) return t > 0n ? t : r;
          t += r; off += Number(r);
          if (Number(r) < l) break;
        }
        return t; }
      // fallocate(fd, mode, off, len): mode 0 extends the file to off+len (zeros); punching holes
      // and the other modes are EOPNOTSUPP, as on a filesystem without them
      case 'fallocate': {
        const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        if (!h.file) return err(h.dir ? E.ISDIR : E2.NODEV || 19);
        if (h.acc === 0) return err(E.BADF);
        if ((a[1] | 0) !== 0) return err(95);
        const off = Number(a[2]), len = Number(a[3]);
        if (off < 0 || len <= 0) return err(E.INVAL);
        if (off + len > h.file.size) { const r = S.sys('ftruncate', [a[0], BigInt(off + len)]); if (r < 0n) return r; }
        return 0n; }
      default: return S.sys0_6(name, a);
    }
  }
  // (sys0, continued: V8 optimizes a function only below a bytecode size the whole switch was far over,
  //  so every syscall ran its handler in the slower tiers; split by hand, 2026-12-14)
  sys0_6(name, a) {
    const S = this;
    switch (name) {
      case 'set_robust_list': return 0n;
      case 'get_robust_list': { if (a[1]) S.i32(a[1], 0); if (a[2]) S.i32(a[2], 12); return 0n; }   // (head, len) of a struct robust_list_head
      case 'sched_getparam': { if (a[1]) S.i32(a[1], 0); return 0n; }
      case 'sched_setparam': return 0n;
      case 'sched_getscheduler': return 0n;                                  // SCHED_OTHER
      case 'sched_setscheduler': return (a[1] | 0) === 0 ? 0n : err(E.PERM);   // real-time classes need privilege
      case 'sched_get_priority_max': case 'sched_get_priority_min': { const pol = a[0] | 0; return (pol === 1 || pol === 2) ? (name.endsWith('max') ? 99n : 1n) : 0n; }
      case 'sched_rr_get_interval': { if (a[1]) { S.i64(a[1], 0n); S.wLong(a[1] + 8, 0, 100000000); } return 0n; }   // 100 ms
      case 'getpriority': return 20n;                                         // the kernel's 20 - nice, nice 0
      case 'setpriority': return 0n;
      case 'getcpu': { if (a[0]) S.i32(a[0], 0); if (a[1]) S.i32(a[1], 0); return 0n; }
      case 'sync': if (dsk) dskSync('sync', 'always'); return 0n;
      case 'syncfs': if (!S.fds.has(a[0])) return err(E.BADF); if (dsk) dskSync('syncfs', 'always'); return 0n;
      case 'personality': return 0n;                                          // PER_LINUX (a query and a set both answer the old one)
      case 'time': { const t = BigInt(Math.floor(nowEpoch() / 1000)); if (a[0]) S.i64(a[0], t); return t; }
      // memfd_create: an anonymous RAM file with no name in the tree; /proc/self/fd/N reads
      // "/memfd:<name> (deleted)" as on Linux.
      case 'memfd_create': {
        const fl = a[1] >>> 0;
        if (fl & ~(1 | 2 | 8 | 0x10 | (0x3F << 26))) return err(E.INVAL);
        if (fl & 4) return err(E.INVAL);                                      // MFD_HUGETLB: no hugetlbfs
        const nm = a[0] ? S.cstr(a[0]) : ''; if (nm.length > 249) return err(E.INVAL);
        const t = Date.now(), g = S.allocFd();
        S.fds.set(g, { path: `/memfd:${nm} (deleted)`, file: { data: new Uint8Array(0), size: 0, mode: 0o100777, uid: S.cred.euid, gid: S.cred.egid, mtimeMs: t, ctimeMs: t, atimeMs: t, memfd: true },
          off: { v: 0 }, append: false, cloexec: !!(fl & 1), acc: 2 });
        return BigInt(g); }
      case 'sched_yield': return 0n;
      // membarrier(cmd, flags): wasm shared memory is sequentially consistent and every thread
      // reaches the kernel through atomics, so the barrier asked for has already happened.
      // ENOSYS sent musl to its fallback -- signal every thread of the process and wait for
      // each -- which hung a threaded Tcl started from python (tkinter's first update()).
      // QUERY (0) answers GLOBAL | PRIVATE_EXPEDITED | REGISTER_PRIVATE_EXPEDITED.
      case 'membarrier': return (a[0] | 0) === 0 ? 1n | 8n | 16n : 0n;
      // RLIMIT_NOFILE (res 7) MUST be small: closefrom()/close-all-fds loops up to this
      // limit, so a huge value = millions of close() calls (ssh spun ~8.3M and took ~10s).
      case 'prlimit64': { const res = a[1] | 0, v = res === 7 ? 1024n : res === 9 ? BigInt(S.mmapMaxBytes()) : 0x800000n; if (a[3]) { S.i64(a[3], v); S.i64(a[3] + 8, v); } return 0n; }
      case 'getrlimit': { const res = a[0] | 0, v = res === 7 ? 1024n : res === 9 ? BigInt(S.mmapMaxBytes()) : 0x800000n; S.i64(a[1], v); S.i64(a[1] + 8, v); return 0n; }
      case 'setrlimit': return 0n;
      case 'close_range': { const first = a[0] >>> 0, last = a[1] >>> 0;  // close only the OPEN fds in range (O(open), not O(range))
        // CLOSE_RANGE_CLOEXEC (4): only mark them close-on-exec (vte's spawn child: it then dup2s
        // the pty onto 0-2; closing here took the pty away -> TIOCSCTTY EBADF -> abort).
        // CLOSE_RANGE_UNSHARE (2): the fd table is already this process's own.
        if ((a[2] >>> 0) & 4) { for (const [fd, h] of S.fds) if (fd >= first && fd <= last && h) h.cloexec = true; return 0n; }
        for (const fd of [...S.fds.keys()]) if (fd >= first && fd <= last) S.sys('close', [fd]); return 0n; }
      // the kernel's rusage = long[18] (two timevals as long pairs, then 14 counters); musl
      // converts the ILP32 one into its 64-bit-time struct
      case 'getrusage': { const who = a[0] | 0;   // RUSAGE_SELF 0, _CHILDREN -1, _THREAD 1 (= the process)
        if (who === -1) S.putRusage(a[1], S.cu || 0, S.cs || 0);
        else if (who === 0 || who === 1) { const c = procCpu(S); S.putRusage(a[1], c.u, c.s); }
        else return err(E.INVAL);
        return 0n; }
      case 'sysinfo': { // uptime, loads[3], totalram, freeram, ... (unsigned long), procs (u16),
        // pad, totalhigh (11 L), freehigh (12 L), mem_unit (u32, 13 L): 4 GiB total / 2 GiB free
        // in 4 KiB units (an ILP32 unsigned long cannot count 4 GiB of bytes)
        const L = S.L, p = a[0]; S.refresh(); S.u8.fill(0, p, p + 13 * L + 4);
        S.wLong(p, 0, Math.floor((Date.now() - KSTART) / 1000)); S.wLong(p, 4, 1 << 20); S.wLong(p, 5, 1 << 19);   // real uptime, as /proc/uptime
        S.dv.setUint16(p + 10 * L, 1, true); S.dv.setUint32(p + 13 * L, 4096, true);
        return 0n; }
      case 'getrandom': { const b = new Uint8Array(Math.min(a[1], 65536)); crypto.getRandomValues(b); S.wbytes(a[0], b); return BigInt(b.length); }
      // ---- epoll (level-triggered approximation over the same readiness logic).
      // CPython's asyncio picks EpollSelector on linux builds â€” ENOSYS killed it outright.
      case 'epoll_create': case 'epoll_create1': { const g = S.allocFd();
        S.fds.set(g, { ep: new Map(), cloexec: name === 'epoll_create1' && !!(a[0] & 0x80000) });
        return BigInt(g); }
      case 'epoll_ctl': { const h = S.fds.get(a[0]); if (!h || !h.ep) return err(E.BADF);
        const op = a[1] | 0, fd = a[2] | 0;
        if (op === 2) return h.ep.delete(fd) ? 0n : err(E.NOENT);        // EPOLL_CTL_DEL
        if (!S.fds.has(fd)) return err(E.BADF);
        S.refresh(); const it = { events: S.r32(a[3]), data: S.r64(a[3] + 4) };
        if (op === 1) { if (h.ep.has(fd)) return err(E.EXIST); h.ep.set(fd, it); return 0n; } // ADD
        if (op === 3) { if (!h.ep.has(fd)) return err(E.NOENT); h.ep.set(fd, it); return 0n; } // MOD
        return err(E.INVAL); }
      // SOCK_NONBLOCK in the type argument has to land on the FD as well as on the
      // socket. The blocking-wait guards in sysAsync test h.nonblock, and only
      // ioctl(FIONBIO) was setting that â€” so a socket born non-blocking (curl does
      // socket(AF_INET, SOCK_STREAM|SOCK_NONBLOCK, IPPROTO_TCP)) still took the
      // waiting path, and recvfrom parked in sockWait instead of returning EAGAIN.
      // On a keep-alive connection nothing more ever arrives, so curl hung there for
      // ever and its own --max-time timer never got to run. `Connection: close` hid
      // it: the server closes, the wait ends, and curl finishes.
      case 'socket': { const dom = a[0] & 0xff, type = a[1] & 0xff, proto = a[2] | 0, nonblock = !!(a[1] & 0x800), cx = !!(a[1] & 0x80000);
        // AF_UNIX stream sockets (and seqpacket, served as a stream): inside this kernel, see unixBind
        if (dom === 1 && (type === 1 || type === 5)) { const g = S.allocFd(); S.fds.set(g, { sock: { id: 0, dom: 1, unix: true, nonblock }, cloexec: cx, nonblock }); return BigInt(g); }
        // NETLINK_ROUTE (AF_NETLINK=16): just enough for musl's getifaddrs/if_nameindex -- a dump
        // of links and addresses (see nlRouteReply). It was ENOSYS: Xvfb, avahi-style tools and
        // anything listing interfaces got none ("getifaddrs returns Function not implemented").
        // NETLINK_CONNECTOR (11, v86d): a socket that binds and sends, and on which nothing ever
        // arrives (no kernel subsystem to talk to). Every other family stays ENOSYS: generic
        // netlink and netfilter users (libnl's genl-ctrl-list, iptables-nft, conntrack) report
        // that cleanly, while a socket that never answers made them fail with EAGAIN or carry on
        // (farm e2e A/B e2e-x86-93: libnl3, iptables, conntrack-tools differed from Linux).
        if (dom === 16 && (proto === 0 || proto === 11)) { const g = S.allocFd(); S.fds.set(g, { sock: { id: 0, nl: { readWaiters: [] }, nlproto: proto, nlq: [], nonblock }, cloexec: cx, nonblock }); return BigInt(g); }
        if (dom !== 2 && dom !== 10) return err(E.NOSYS);
        const br = initWisp();
        // ICMP: SOCK_RAW (rawhdr -> recv includes the IP header) or the unprivileged
        // SOCK_DGRAM "ping socket" (IPPROTO_ICMP). Reachability comes from the relay.
        if (type === 3 || (type === 2 && (proto === 1 || proto === 58))) {
          const g = S.allocFd(); S.fds.set(g, { sock: { id: 0, icmp: true, rawhdr: type === 3, v6: dom === 10, nonblock }, cloexec: cx, nonblock }); return BigInt(g); }
        if (type === 2) { const r = br.call(br.OP.UDP, 0, 0, 0); const g = S.allocFd(); S.fds.set(g, { sock: { id: r.res > 0 ? r.res : 0, udp: true, nonblock }, cloexec: cx, nonblock }); return BigInt(g); }   // no relay: still a socket, loopback-only
        const g = S.allocFd(); S.fds.set(g, { sock: { id: 0, dom, nonblock }, cloexec: cx, nonblock }); return BigInt(g); }
      case 'bind': { const h = S.fds.get(a[0]); if (!h || !h.sock) return err(E.BADF);
        if (h.sock.unix) return unixBind(S, h, a[1], a[2] >>> 0);
        if (h.sock.nl) return 0n;   // netlink: any port id is fine, nothing else is on the bus
        S.refresh(); h.sock.bindAddr = readSockaddr(S, a[1]);
        if (h.sock.udp && isLocalBindIp(h.sock.bindAddr.ip)) return udpBindLocal(h, h.sock.bindAddr.port) ? 0n : err(E.ADDRINUSE);
        if (!h.sock.bindAddr.port && isLocalBindIp(h.sock.bindAddr.ip)) {      // port 0: an ephemeral one
          const ep = allocEphemeralPort(); if (!ep) return err(E.ADDRINUSE);
          h.sock.bindAddr.port = ep; h.sock.boundPort = ep; }
        return 0n; }
      case 'listen': { const h = S.fds.get(a[0]); if (!h || !h.sock) return err(E.BADF);
        if (h.sock.unix) { if (!h.sock.unixNode) return err(E.INVAL);
          const L = h.sock.local || { port: 0, backlog: [], unix: true, cred: { pid: S.selfPid, uid: S.cred.euid, gid: S.cred.egid } };
          h.sock.unixNode.sockL = L; h.sock.listener = true; h.sock.local = L; return 0n; }
        const ba = h.sock.bindAddr || { ip: '0.0.0.0', port: 0 };
        // Loopback/any: keep it in the kernel. See localListeners above for why the relay
        // path cannot serve this (and reported every port as already in use).
        if (isLocalBindIp(ba.ip)) {
          if (!ba.port) {                                          // listen() without bind(): Linux autobinds
            const ep = allocEphemeralPort(); if (!ep) return err(E.ADDRINUSE);
            ba.port = ep; h.sock.bindAddr = ba; }
          const v6 = h.sock.dom === 10 && !!h.sock.v6only, LM = v6 ? localListeners6 : localListeners;
          const prev = LM.get(ba.port);
          if (prev && prev !== h.sock.local) return err(E.ADDRINUSE);   // a REAL collision, unlike before
          const L = h.sock.local || { port: ba.port, backlog: [], v6 };
          LM.set(ba.port, L);
          h.sock.listener = true; h.sock.local = L; h.sock.boundPort = ba.port;
          return 0n; }
        const br = initWisp(); if (!br.OP.LISTEN) return err(E.NOSYS);
        const r = br.call(br.OP.LISTEN, ba.port, 0, 0);
        if (r.res < 0) return BigInt(r.res);
        h.sock.id = r.res; h.sock.listener = true; h.sock.boundPort = r.aux;
        return 0n; }
      case 'accept': case 'accept4': { const h = S.fds.get(a[0]); if (!h || !h.sock || !h.sock.listener) return err(E.INVAL);
        if (h.sock.local) {
          const c = h.sock.local.backlog.shift();
          // EAGAIN is how a blocking accept waits here: sysAsync retries it. Same contract
          // the relay accept below documents, so nothing special is needed to park.
          if (!c) return err(E.AGAIN);
          S.refresh();
          if (h.sock.unix) { if (a[1]) writeSun(S, a[1], a[2], null); }   // the connecting end is unnamed
          else if (a[1]) { const n = writeSockaddr(S, a[1], { ip: '127.0.0.1', port: h.sock.local.port }); if (a[2]) S.i32(a[2], n); }
          const g = S.allocFd();
          S.fds.set(g, { spair: c.srv, peer: c.cred, unixName: h.sock.unix ? h.sock.local.path : undefined, nonblock: !!(a[3] & 0x800), cloexec: !!(a[3] & 0x80000) });
          return BigInt(g); }
        const br = initWisp();
        const r = br.call(br.OP.ACCEPT, h.sock.id, 1, 0);   // never park here: sysAsync loops on EAGAIN
        if (r.res < 0) return BigInt(r.res);
        S.refresh();
        const [pip, pport] = td.decode(r.data.slice(0, r.aux)).split('|');
        if (a[1]) { const n = writeSockaddr(S, a[1], { ip: pip || '0.0.0.0', port: +pport || 0 }); if (a[2]) S.i32(a[2], n); }
        const g = S.allocFd(); S.fds.set(g, { sock: { id: r.res, dom: h.sock.dom, nonblock: !!(a[3] & 0x800) }, cloexec: !!(a[3] & 0x80000) });
        return BigInt(g); }
      default: return S.sys0_7(name, a);
    }
  }
  // (sys0, continued: V8 optimizes a function only below a bytecode size the whole switch was far over,
  //  so every syscall ran its handler in the slower tiers; split by hand, 2026-12-14)
  sys0_7(name, a) {
    const S = this;
    switch (name) {
      case 'connect': { const h = S.fds.get(a[0]); if (!h || !h.sock) return err(E.BADF); S.refresh();
        if (h.sock.unix) return unixConnect(S, h, a[1], a[2] >>> 0);
        const dst = readSockaddr(S, a[1]);
        if (h.sock.udp || h.sock.icmp) { h.sock.dest = dst; return 0n; }
        // A loopback destination is served in here, by whoever is listening on that port.
        // The two ends are an ordinary socketpair, so from here on this fd behaves like any
        // connected socket (read/write/poll/close all go through the spair paths, which are
        // checked BEFORE h.sock everywhere).
        if (dst.ip && (dst.ip === '127.0.0.1' || dst.ip.startsWith('127.') || dst.ip === '::1')) {
          const L = (dst.ip === '::1' && localListeners6.get(dst.port)) || localListeners.get(dst.port);
          if (!L) {
            if (autostartKick(autostartFor(dst.port))) { S.autoWait = true; return err(E.AGAIN); }   // its server is starting: sysAsync waits
            return err(E.CONNREFUSED); }          // nothing listening: the honest answer
          const f1 = mkPipe(), f2 = mkPipe();
          L.backlog.push({ srv: { rd: f1, wr: f2 }, cred: L.cred });   // peer cred for SO_PEERCRED (ssh-agent getpeereid)
          h.spair = { rd: f2, wr: f1 };
          h.sock.connectedLocal = true;
          return 0n; }
        // connect() again on a socket that has one going: EALREADY while it is, EISCONN once it
        // is up; a failure is reported once, then the socket may try again (Linux's rules).
        if (h.sock.id && !h.sock.listener) { const c = S.sockConn(h);
          if (c === -E.AGAIN) return err(E.ALREADY);
          if (!c) return err(E.ISCONN);
          if (h.sock.soError) { h.sock.soError = 0; return BigInt(c); }
          initWisp().call(initWisp().OP.CLOSE, h.sock.id, 0, 0); h.sock.id = 0; h.sock.failed = 0; }
        const br = initWisp(); const spec = te.encode(`${dst.ip}|${dst.port}${h.sock.tls ? '|T' : ''}`);
        const r = br.call(br.OP.CONNECT, spec.length, 0, 0, spec); if (r.res < 0) return BigInt(r.res); h.sock.id = r.res;
        // Connected only once the relay says so (sockConn). Non-blocking: EINPROGRESS, then poll
        // for POLLOUT and read SO_ERROR. Blocking: sysAsync 'connect' waits for the result.
        h.sock.connecting = true; h.sock.failed = 0; h.sock.soError = 0;
        if (!(h.nonblock || h.sock.nonblock)) S.connWait = h;
        return err(E.INPROGRESS); }
      case 'sendto': case 'sendmsg': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        if (h.spair) { S.refresh(); let payload;
          if (name === 'sendmsg') {
            const iov = S.rP(a[1] + S.msg.iov), iovn = S.rP(a[1] + S.msg.iovlen); const parts = [];
            for (let i = 0; i < iovn; i++) { const [p, l] = S.iovAt(iov, i); if (l) parts.push(S.u8.subarray(p, p + l)); }
            payload = concatU8(parts);
            const M = S.msgCtl, ctl = S.rP(a[1] + M.ctl), ctllen = S.rP(a[1] + M.ctllen);
            if (ctl && ctllen >= M.hdr) { const clen = S.r32(ctl), lvl = S.r32(ctl + M.hdr - 8), typ = S.r32(ctl + M.hdr - 4);
              if (lvl === 1 && typ === 1) { const nf = (clen - M.hdr) >> 2; h.spair.wr.fds = h.spair.wr.fds || [];
                for (let i = 0; i < nf; i++) { const fd = S.r32(ctl + M.hdr + i * 4); const hh = S.fds.get(fd); if (hh) { h.spair.wr.fds.push({ ...hh, shared: true }); S.bumpFifo(hh); } } } }
          } else payload = S.u8.slice(a[1], a[1] + a[2]);
          if (h.spair.wr.readers <= 0 || h.spair.wr.shut) { postSignal(S, SIG.PIPE); return err(E.PIPE); }
          h.spair.wr.chunks.push(payload); wakePipe(h.spair.wr); return BigInt(payload.length); }
        if (!h.sock) return err(E.BADF);
        if (h.sock.nl) { S.refresh(); let req;   // a netlink request: its reply is queued for the next recv
          if (name === 'sendmsg') { const M = S.msg, iov = S.rP(a[1] + M.iov), iovn = S.rP(a[1] + M.iovlen), parts = [];
            for (let i = 0; i < iovn; i++) { const [p, l] = S.iovAt(iov, i); if (l) parts.push(S.u8.slice(p, p + l)); }
            req = concatU8(parts); }
          else req = S.u8.slice(a[1], a[1] + a[2]);
          if (!h.sock.nlproto) { h.sock.nlq.push(nlRouteReply(req, S.pid)); wakePipe(h.sock.nl); } return BigInt(req.length); }
        if (h.sock.unix) return err(h.sock.dgram ? E.CONNREFUSED : 107);   // unconnected AF_UNIX: ENOTCONN
        const br = initWisp(); S.refresh(); let payload, dest = h.sock.dest;
        if (name === 'sendmsg') { const np = S.rP(a[1] + S.msg.name); if (np) dest = readSockaddr(S, np);
          const iov = S.rP(a[1] + S.msg.iov), iovn = S.rP(a[1] + S.msg.iovlen); const parts = [];
          for (let i = 0; i < iovn; i++) { const [p, l] = S.iovAt(iov, i); if (l) parts.push(S.u8.slice(p, p + l)); }
          payload = new Uint8Array(parts.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of parts) { payload.set(x, o); o += x.length; } }
        else { payload = S.u8.slice(a[1], a[1] + a[2]); if (a[4]) dest = readSockaddr(S, a[4]); }
        if (h.sock.icmp) { if (!dest) return err(E.INVAL); h.sock.lastDest = dest;
          // payload = ICMP echo request; ask the relay to ping the host (it resolves
          // the synthetic IP back to a name), and remember id/seq/data for the reply.
          const icmpId = payload.length >= 6 ? ((payload[4] << 8) | payload[5]) : 0;
          const icmpSeq = payload.length >= 8 ? ((payload[6] << 8) | payload[7]) : 0;
          const spec = te.encode(dest.ip);
          const kr = br.call(br.OP.PING, spec.length, 0, 0, spec);   // kickoff -> ping id
          h.sock.ping = { id: kr.res, dst: dest, icmpId, icmpSeq, data: payload.slice(8), rawhdr: h.sock.rawhdr, status: null };
          return BigInt(payload.length); }
        if (h.sock.udp && dest && isLoopDest(dest.ip)) return udpSendLocal(h, dest, payload);
        if (h.sock.udp) { if (!dest) return err(E.INVAL); h.sock.lastDest = dest; h.sock.wispUsed = true;
          const addr = te.encode(`${dest.ip}|${dest.port}`); const packed = new Uint8Array(payload.length + addr.length); packed.set(payload, 0); packed.set(addr, payload.length);
          const r = br.call(br.OP.SENDTO, h.sock.id, payload.length, addr.length, packed); return BigInt(r.res); }
        const r = br.call(br.OP.SEND, h.sock.id, payload.length, 0, payload); return BigInt(r.res); }
      case 'recvmsg': case 'recvfrom': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        if (h.spair) { S.refresh();
          const mfl = Number(name === 'recvfrom' ? a[3] : a[2]) >>> 0;
          if (!h.spair.rd.chunks.length && (!h.spair.rd.fds || !h.spair.rd.fds.length)) { if (h.spair.rd.writers <= 0) {   // end of file: also says that no control data came (Wine's server read what was left in its buffer as a message)
              if (name === 'recvmsg') { S.wP(a[1] + S.msgCtl.ctllen, 0); S.i32(a[1] + S.msgCtl.flags, 0); } return 0n; }
            if (h.nonblock || mfl & 0x40) return err(E.AGAIN); }
          if (mfl & 2) {   // MSG_PEEK: nothing is taken
            const all = concatU8(h.spair.rd.chunks), bufs = []; let done = 0;
            if (name === 'recvfrom') bufs.push([a[1], a[2]]); else { const iov = S.rP(a[1] + S.msg.iov), iovn = S.rP(a[1] + S.msg.iovlen); for (let i = 0; i < iovn; i++) bufs.push(S.iovAt(iov, i)); if (S.rP(a[1] + S.msgCtl.ctl)) S.wP(a[1] + S.msgCtl.ctllen, 0); }
            for (const [p, l] of bufs) { if (done >= all.length) break; const k = Math.min(l, all.length - done); S.wbytes(p, all.subarray(done, done + k)); done += k; }
            return BigInt(done); }
          // recvfrom is NOT recvmsg: its a[1] is a plain buffer and a[2] its length, while
          // recvmsg's a[1] is a msghdr. The code below reads a[1]+8 as an iov pointer, so a
          // recvfrom landed on a wild address -- and the exception that followed came back
          // as -1, i.e. EPERM, which is what conn.recv() reported after a local accept:
          //     PermissionError: [Errno 1] Operation not permitted
          // The sendto/sendmsg twin already separates the two; this side never did, because
          // until loopback sockets existed nothing reached it by the recvfrom shape (the
          // socketpair users all go through recvmsg, for SCM_RIGHTS).
          if (name === 'recvfrom') {
            const n0 = pipeReadTo(S, h.spair.rd, a[1], a[2]);
            if (a[4]) { const n = writeSockaddr(S, a[4], { ip: '127.0.0.1', port: 0 }); if (a[5]) S.i32(a[5], n); }
            return BigInt(n0); }
          const iov = S.rP(a[1] + S.msg.iov), iovn = S.rP(a[1] + S.msg.iovlen); let total = 0;
          for (let i = 0; i < iovn; i++) { const [p, l] = S.iovAt(iov, i); if (!l) continue; const k = pipeReadTo(S, h.spair.rd, p, l); total += k; if (k < l) break; }
          const M = S.msgCtl, ctl = S.rP(a[1] + M.ctl), ctllen = S.rP(a[1] + M.ctllen);
          if (ctl && ctllen >= M.hdr + 4 && h.spair.rd.fds && h.spair.rd.fds.length) { const hh = h.spair.rd.fds.shift(); const g = S.allocFd(); S.fds.set(g, hh);
            S.i32(ctl, M.hdr + 4); S.i32(ctl + M.hdr - 8, 1); S.i32(ctl + M.hdr - 4, 1); S.i32(ctl + M.hdr, g); S.wP(a[1] + M.ctllen, M.hdr + 4);
          } else if (ctl) S.wP(a[1] + M.ctllen, 0);
          return BigInt(total); }
        if (!h.sock) return err(E.BADF);
        if (h.sock.nl) { S.refresh();   // netlink: the queued reply, one datagram per call; nothing queued = EAGAIN
          const q = h.sock.nlq; if (!q.length) return err(E.AGAIN);
          const nla = (p, lp) => { if (!p) return; S.u8.fill(0, p, p + 12); S.dv.setUint16(p, 16, true); if (lp) S.i32(lp, 12); };   // sockaddr_nl, from the kernel (pid 0)
          // MSG_PEEK (2) leaves the datagram queued, MSG_TRUNC (0x20) returns its full length:
          // kea/libnl peek first to size the buffer, then read it (the peek used to consume it
          // and the real read got EAGAIN: "Error 11 while processing reply from netlink socket")
          const fl = Number(name === 'recvfrom' ? a[3] : a[2]) >>> 0, peek = fl & 2, trunc = fl & 0x20;
          if (name === 'recvfrom') { const b = peek ? q[0] : q.shift(); const n = Math.min(b.length, a[2] >>> 0); if (a[1]) S.wbytes(a[1], b.subarray(0, n)); nla(a[4], a[5]); return BigInt(trunc ? b.length : n); }
          const b = peek ? q[0] : q.shift(), iov = S.rP(a[1] + S.msg.iov), iovn = S.rP(a[1] + S.msg.iovlen); let off = 0;
          for (let i = 0; i < iovn && off < b.length; i++) { const [p, l] = S.iovAt(iov, i); const k = Math.min(l, b.length - off); S.wbytes(p, b.subarray(off, off + k)); off += k; }
          nla(S.rP(a[1] + S.msg.name), a[1] + S.msg.namelen); const M = S.msgCtl; if (S.rP(a[1] + M.ctl)) S.wP(a[1] + M.ctllen, 0);
          return BigInt(trunc ? b.length : off); }
        if (h.sock.unix) return h.nonblock ? err(E.AGAIN) : err(107);      // unconnected AF_UNIX: nothing will ever arrive
        if (h.sock.icmp) { const pg = h.sock.ping;   // reply synthesised locally once the relay confirms
          if (pg && pg.status === null) { const pk = initWisp().call(initWisp().OP.PINGPOLL, pg.id, 0, 0);  // self-drive (nonblock ping via poll)
            if (pk.res === 0) pg.status = 0; else if (pk.res !== -11) pg.status = pk.res; }
          if (!pg || pg.status !== 0) return err(E.AGAIN);   // no reply yet / unreachable -> ping's own timeout ends it
          const pkt = buildIcmpReply(pg); h.sock.ping = null;
          if (name === 'recvfrom') { const k = Math.min(pkt.length, a[2]); S.wbytes(a[1], pkt.subarray(0, k));
            if (a[4]) { const n = writeSockaddr(S, a[4], pg.dst); if (a[5]) S.i32(a[5], n); } return BigInt(k); }
          const np = S.rP(a[1] + S.msg.name); if (np) { const n = writeSockaddr(S, np, pg.dst); S.i32(a[1] + S.msg.namelen, n); }
          const iov = S.rP(a[1] + S.msg.iov), iovn = S.rP(a[1] + S.msg.iovlen); let off = 0, tot = 0;
          for (let i = 0; i < iovn && off < pkt.length; i++) { const [p, l] = S.iovAt(iov, i); if (!l) continue;
            const k = Math.min(l, pkt.length - off); S.wbytes(p, pkt.subarray(off, off + k)); off += k; tot += k; }
          if (S.rP(a[1] + S.msgCtl.ctl)) S.wP(a[1] + S.msgCtl.ctllen, 0); return BigInt(tot); }
        // a datagram from the local queue: one per call, source address included; a short
        // buffer truncates it (the rest is lost, as on Linux)
        if (h.sock.udp && h.sock.lq && (h.sock.lq.pkts.length || !h.sock.wispUsed)) {
          // MSG_PEEK (2): look without taking -- `nc -u -l` peeks the first datagram for its peer
          const peek = ((name === 'recvfrom' ? a[3] : a[2]) & 2) !== 0;
          const d = peek ? h.sock.lq.pkts[0] : h.sock.lq.pkts.shift();
          if (!d) return err(E.AGAIN);
          S.refresh();
          if (name === 'recvfrom') {
            const k = Math.min(d.data.length, a[2]); S.wbytes(a[1], d.data.subarray(0, k));
            if (a[4]) { const n = writeSockaddr(S, a[4], d.from); if (a[5]) S.i32(a[5], n); }
            return BigInt(k); }
          const np = S.rP(a[1] + S.msg.name); if (np) { const n = writeSockaddr(S, np, d.from); S.i32(a[1] + S.msg.namelen, n); }
          const iov = S.rP(a[1] + S.msg.iov), iovn = S.rP(a[1] + S.msg.iovlen); let off = 0;
          for (let i = 0; i < iovn && off < d.data.length; i++) { const [pp, l] = S.iovAt(iov, i); if (!l) continue;
            const k = Math.min(l, d.data.length - off); S.wbytes(pp, d.data.subarray(off, off + k)); off += k; }
          if (S.rP(a[1] + S.msgCtl.ctl)) S.wP(a[1] + S.msgCtl.ctllen, 0); return BigInt(off); }
        const br = initWisp(); const op = h.sock.udp ? br.OP.RECVFROM : br.OP.RECV;
        const mfl = Number(name === 'recvfrom' ? a[3] : a[2]) >>> 0, take = (n) => mfl & 2 ? br.peek(op, h.sock.id, n) : br.call(op, h.sock.id, n, 0);   // MSG_PEEK
        if (h.sock.nonblock || mfl & 0x40) { const pk = br.call(br.OP.POLL, h.sock.id, 0, 0); if (pk.res <= 0) return err(E.AGAIN); }
        if (name === 'recvfrom') { const r = take(a[2]); if (r.res <= 0) return BigInt(r.res); S.wbytes(a[1], r.data.subarray(0, r.res));
          if (a[4] && h.sock.lastDest) { const n = writeSockaddr(S, a[4], h.sock.lastDest); if (a[5]) S.i32(a[5], n); } return BigInt(r.res); }
        const np = S.rP(a[1] + S.msg.name); if (np && h.sock.lastDest) { const n = writeSockaddr(S, np, h.sock.lastDest); S.i32(a[1] + S.msg.namelen, n); }
        // one receive for all the buffers, then scattered (as readv)
        const iov = S.rP(a[1] + S.msg.iov), iovn = S.rP(a[1] + S.msg.iovlen), bufs = []; let total = 0;
        for (let i = 0; i < iovn; i++) { const [p, l] = S.iovAt(iov, i); if (l) { bufs.push([p, l]); total += l; } }
        if (!total) return 0n;
        const r = take(total); if (r.res <= 0) return BigInt(r.res);
        let done = 0; for (const [p, l] of bufs) { if (done >= r.res) break; const k = Math.min(l, r.res - done); S.wbytes(p, r.data.subarray(done, done + k)); done += k; }
        return BigInt(r.res); }
      case 'getsockname': case 'getpeername': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        S.refresh();
        // netlink: a sockaddr_nl (family 16, port id = pid, no groups; 12 bytes) -- kea's interface
        // detection checks it ("getsockname() returned unexpected data for netlink socket")
        if (h.sock && h.sock.nl) { S.u8.fill(0, a[1], a[1] + 12); S.dv.setUint16(a[1], 16, true); if (name === 'getsockname') S.dv.setUint32(a[1] + 4, S.pid, true); if (a[2]) S.i32(a[2], 12); return 0n; }
        if (h.spair) { // AF_UNIX pair is unnamed â€” python's socket(fileno=) sniffs the family here (EBADF broke asyncio's self-pipe)
          // ...except the ends of a NAMED unix socket: the accepted end's own name is the
          // listener's path, the connecting end's peer is the path it connected to
          writeSun(S, a[1], a[2], name === 'getsockname' ? h.unixName : h.unixPeer); return 0n; }
        if (!h.sock) return err(E.BADF);
        if (h.sock.unix) { const b = te.encode(name === 'getsockname' ? (h.sock.unixName || '') : ''); S.u8.fill(0, a[1], a[1] + 2 + b.length + 1);
          S.dv.setUint16(a[1], 1, true); S.wbytes(a[1] + 2, b); if (a[2]) S.i32(a[2], 2 + b.length + (b.length ? 1 : 0)); return 0n; }
        const ba = (name === 'getpeername' ? (h.sock.dest || h.sock.lastDest) : null) || h.sock.bindAddr || { ip: '0.0.0.0', port: 0 };
        const n = writeSockaddr(S, a[1], { ip: ba.ip === '::' ? '0.0.0.0' : ba.ip, port: (name === 'getsockname' && h.sock.boundPort) || ba.port });
        if (a[2]) S.i32(a[2], n); return 0n; }
      case 'setsockopt': { // private: level 0x5457 ('WT') marks this socket TLS -> WISP relay terminates (wisp.js conntype 3)
        const h = S.fds.get(a[0]); if (h && h.sock && (a[1]|0) === 0x5457) h.sock.tls = true;
        if (h && h.sock && (a[1]|0) === 41 && (a[2]|0) === 26 && a[3]) { S.refresh(); h.sock.v6only = S.r32(a[3]) !== 0; }   // IPV6_V6ONLY
        return 0n; }
      // shutdown(2) on a local (socketpair) connection: SHUT_WR / SHUT_RDWR end this side's
      // writing, so the peer reads EOF -- what node's socket.end(), `nc -N` and every HTTP
      // client closing its request side rely on. It was a no-op, so a loopback server that
      // answered and ended was never seen to end: the client waited, and server.close() with
      // it. Every EOF check already reads `writers <= 0`; later writes get EPIPE, as on Linux.
      case 'shutdown': { const h = S.fds.get(a[0]); if (!h) return err(E.BADF);
        const how = a[1] | 0;
        if (h.spair && (how === 1 || how === 2) && !h.spair.wr.shut) {
          h.spair.wr.shut = true; h.spair.wr.writers = 0; wakePipe(h.spair.wr); }
        return 0n; }
      case 'getsockopt': { // enough for ssh/curl. SOL_SOCKET=1: SO_ERROR=4 ->0 (connected),
        // SO_TYPE=3 -> socket type, SO_SNDBUF=7/SO_RCVBUF=8 -> a real size (ssh sizes its
        // channel window from these; returning 0 stalls the session). Everything else -> 0.
        const level = a[1] | 0, opt = a[2] | 0, optval = a[3], optlen = a[4];
        // SO_PEERCRED (17): struct ucred { pid, uid, gid } of the other end. ssh-agent refuses a
        // client whose uid is not its own (getpeereid); this returned 4 bytes of 0 and left uid
        // and gid as whatever was in the caller's buffer. A plain socketpair's peer is ourselves.
        if (level === 1 && opt === 17) { const h = S.fds.get(a[0]);
          const c = (h && h.peer) || { pid: S.selfPid, uid: S.cred.euid, gid: S.cred.egid };
          if (optval) { S.i32(optval, c.pid); S.i32(optval + 4, c.uid); S.i32(optval + 8, c.gid); }
          if (optlen) S.i32(optlen, 12); return 0n; }
        // SO_ERROR (4): a WISP connect's failure, once (see sockConn). nmap -sT, python's
        // create_connection with a timeout, curl: connect non-blocking, poll, then read this.
        if (level === 1 && opt === 4) { const h = S.fds.get(a[0]); let v = 0;
          if (h && h.sock && h.sock.id) { if (h.sock.connecting) S.sockConn(h); v = h.sock.soError || 0; h.sock.soError = 0; }
          if (optval) S.i32(optval, v); if (optlen) S.i32(optlen, 4); return 0n; }
        if (optval) { let v = 0;
          if (level === 1 && opt === 3) { const h = S.fds.get(a[0]); v = (h && h.sock && (h.sock.udp || h.sock.icmp || h.sock.dgram)) ? 2 : 1; } // SO_TYPE
          else if (level === 1 && (opt === 7 || opt === 8)) v = 262144; // SO_SNDBUF / SO_RCVBUF
          S.i32(optval, v); }
        if (optlen) S.i32(optlen, 4);
        return 0n; }
      default:
        // NOT '[host]'-prefixed: the terminal routes those to console.debug, which
        // Chrome hides unless Verbose is on -- so the one line that explains why a
        // program just died was invisible exactly when it mattered (this is how the
        // ppoll gap above stayed hidden). Once per syscall name, so it cannot spam.
        if (!unknownSyscalls.has(name)) { unknownSyscalls.add(name); post(`walios: unimplemented syscall SYS_${name} (ENOSYS) -- this program may fail\n`, 2); }
        return err(E.NOSYS);
    }
  }

  // ---- async syscall path: the BLOCKING names (the rest delegate to sys) ----
  async sysAsync(name, a) {
    const S = this;
    // Another thread's syscall may be served while this one is parked, and curTid is what
    // inChild()/fds key on -- so put the caller back before anything that consults them.
    const tid = S.curTid; const back = () => { S.curTid = tid; };
    switch (name) {
      case 'read': case 'readv': {
        const h = S.fds.get(a[0]);
        if (h && h.fusedev && !h.nonblock) { const c = h.fusedev;   // the daemon waits for the next request
          while (!c.q.length && !c.ended) { c.parked++; let w;
            try { w = await S.sigRace(res => c.readWaiters.push(() => res('ev'))); } finally { c.parked--; }
            if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; } }
          return (back(), S).sys(name, a); }
        if (h && h.std === 0 && !h.nonblock) { while (!stdinChunks.length && !stdinEOF) { dskPrompt(S); const w = await S.sigRace(res => stdinWaiters.push(() => res('ev')));
          if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; } } return (back(), S).sys(name, a); }
        if (h && h.hostcall && !h.nonblock) { while (!h.hostcall.chunks.length) {
          const w = await S.sigRace(res => h.hostcall.waiters.push(() => res('ev')));
          if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; } } return (back(), S).sys(name, a); }
        if (h && h.pty !== undefined && !h.nonblock) { const p = ptys.get(h.pty); const q = () => h.master ? p.toMaster : p.toSlave; const wl = h.master ? p.masterWaiters : p.slaveWaiters;
          while (!q().length && !(!h.master && p.slaveEof)) { if (!h.master) dskPrompt(S); const w = await S.sigRace(res => wl.push(() => res('ev')));
            if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; } } return (back(), S).sys(name, a); }
        if (h && h.fifo && !h.nonblock) { while (!h.fifo.chunks.length && !fifoEOF(h.fifo)) {           const w = await S.sigRace(res => h.fifo.readWaiters.push(() => res('ev')));
          if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; } } return (back(), S).sys(name, a); }
        if (h && h.spair && !h.nonblock) { while (!h.spair.rd.chunks.length && h.spair.rd.writers > 0) {           const w = await S.sigRace(res => h.spair.rd.readWaiters.push(() => res('ev')));
          if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; } } return (back(), S).sys(name, a); }
        if (h && h.ino && !h.nonblock) { while (!h.ino.q.length) {
            const w = await S.sigRace(res => h.tfd.waiters.push(res));
            if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; } }
          return (back(), S).sys(name, a); }
        if (h && h.tfd && !h.nonblock) { while (!h.tfd.count) {
            const w = await S.sigRace(res => h.tfd.waiters.push(res));
            if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; } }
          return (back(), S).sys(name, a); }   // (readv too: its a[2] counts buffers, not bytes)
        if (udpLocalOnly(h) && !h.nonblock && !h.sock.nonblock) { while (!h.sock.lq.pkts.length) { const w = await S.sigRace(res => h.sock.lq.readWaiters.push(() => res('ev')));
          if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; } } return (back(), S).sys(name, a); }
        // Blocking socket read: poll the WISP bridge with a signal race instead of a
        // frozen Atomics.wait, so ^C (SIGINT) can interrupt a stuck recv (e.g. telnet).
        if (h && h.sock && (h.sock.id || h.sock.icmp) && !h.nonblock) { const v = await S.sockWait(h); if (v !== null) return v; }
        return (back(), S).sys(name, a);
      }
      case 'recvmsg': case 'recvfrom': {
        const h = S.fds.get(a[0]);
        if (Number(name === 'recvfrom' ? a[3] : a[2]) & 0x40) return (back(), S).sys(name, a);   // MSG_DONTWAIT
        if (h && h.spair && !h.nonblock) { while (!h.spair.rd.chunks.length && (!h.spair.rd.fds || !h.spair.rd.fds.length) && h.spair.rd.writers > 0) {           const w = await S.sigRace(res => h.spair.rd.readWaiters.push(() => res('ev')));
          if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; } } }
        if (udpLocalOnly(h) && !h.nonblock && !h.sock.nonblock) { while (!h.sock.lq.pkts.length) { const w = await S.sigRace(res => h.sock.lq.readWaiters.push(() => res('ev')));
          if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; } } return (back(), S).sys(name, a); }
        if (h && h.sock && (h.sock.id || h.sock.icmp) && !h.nonblock) { const v = await S.sockWait(h); if (v !== null) return v; }
        return (back(), S).sys(name, a);
      }
      case 'futex': {
        // Real futexes for pthreads (wali-musl's __wait/__wake go through SYS_futex, not
        // memory.atomic.wait). Every thread of a process is served by this one kernel
        // thread, so "check the value, then register the waiter" is atomic with respect to
        // any WAKE: a waker's store+WAKE either lands before our check (we see the new
        // value: EAGAIN) or after our registration (we are woken). A SysV shm address is
        // the cross-PROCESS futex and keeps its own path in sys().
        const uaddr = a[0] >>> 0, fop = a[1] & 0x7f, val = a[2] | 0;
        S.refresh();
        for (const [b, x] of S.shmAt) if (uaddr >= b && uaddr < b + x.seg.size) return (back(), S).sys(name, a);
        // A waiter is { fin, addr, gone, woken }: addr changes when REQUEUE moves it; gone is set
        // the moment it stops waiting (woken, timed out, signal), so a WAKE never spends itself
        // on a waiter that is already leaving -- that lost the wake for the next one in line.
        const fwWake = (addr, max) => {
          const wl = S.futexWaiters.get(addr); let n = 0;
          while (wl && wl.length && n < max) { const e = wl.shift(); if (e.gone) continue; e.gone = e.woken = true; e.fin('wake'); n++; }
          if (wl && !wl.length) S.futexWaiters.delete(addr);
          return n;
        };
        if (fop === 1 || fop === 10) return BigInt(fwWake(uaddr, val));   // FUTEX_WAKE / WAKE_BITSET
        if (fop === 3 || fop === 4) {                        // FUTEX_REQUEUE / CMP_REQUEUE
          // musl's condition variables hand a signalled waiter over to the mutex with REQUEUE
          // (pthread_cond_timedwait.c unlock_requeue). Answering it with "0, nothing moved" left
          // that waiter asleep on the condvar word, which nobody wakes again: git grep's work
          // queue deadlocked under contention (t7810 --threads=8..10 on 4-core CI runners).
          if (fop === 4 && S.dv.getInt32(uaddr, true) !== (a[5] | 0)) return err(E.AGAIN);
          const uaddr2 = a[4] >>> 0, nMove = Number(a[3]) | 0;
          let n = fwWake(uaddr, val), m = 0;
          const wl = S.futexWaiters.get(uaddr);
          if (wl && nMove > 0 && uaddr2 !== uaddr) {
            let wl2 = S.futexWaiters.get(uaddr2); if (!wl2) S.futexWaiters.set(uaddr2, wl2 = []);
            while (wl.length && m < nMove) { const e = wl.shift(); if (e.gone) continue; e.addr = uaddr2; wl2.push(e); m++; }
            if (!wl.length) S.futexWaiters.delete(uaddr);
          }
          return BigInt(n + m); }
        if (fop === 0 || fop === 9) {                        // FUTEX_WAIT / WAIT_BITSET (absolute time)
          if (S.dv.getInt32(uaddr, true) !== val) return err(E.AGAIN);
          let ms = Infinity;
          if (a[3]) { const abs = fop === 9, realtime = !!(a[1] & 0x100);
            ms = Number(S.r64(a[3])) * 1000 + S.tsNs(a[3]) / 1e6;
            if (abs) ms -= realtime ? nowEpoch() : performance.now(); }
          let wl = S.futexWaiters.get(uaddr); if (!wl) S.futexWaiters.set(uaddr, wl = []);
          const e = { fin: null, addr: uaddr, gone: false, woken: false };
          const w = await S.sigRace((fin) => { e.fin = fin; wl.push(e);
            if (Number.isFinite(ms)) setTimeout(() => { if (!e.gone) { e.gone = true; fin('t'); } }, Math.max(0, Math.min(ms, 3600000))); });
          e.gone = true;
          const cur = S.futexWaiters.get(e.addr);
          if (cur) { const k = cur.indexOf(e); if (k >= 0) cur.splice(k, 1); if (!cur.length) S.futexWaiters.delete(e.addr); }
          if (w === 'wake' || e.woken) return 0n;
          if (w === 't') return err(E.TIMEDOUT);
          const v = await (back(), S).onSigWakeAsync(false); if (v !== null) return v;
          return err(E.INTR); }
        return (back(), S).sys(name, a);
      }
      case 'fcntl': case 'flock': {
        // F_SETLKW / F_OFD_SETLKW / flock without LOCK_NB: wait for the lock, interruptible.
        // Woken by any unlock in this kernel; polled every 50ms for holders in other tabs.
        const blocking = name === 'flock' ? !((a[1] | 0) & 4) && ((a[1] | 0) & ~4) !== 8 : (a[1] === 7 || a[1] === 38);
        if (!blocking) return (back(), S).sys(name, a);
        for (;;) {
          const r = (back(), S).sys(name, name === 'flock' ? [a[0], (a[1] | 0) | 4] : [a[0], a[1] === 7 ? 6 : 37, a[2]]);
          if (r !== -BigInt(E.AGAIN)) return r;
          let mine = null;
          const w = await S.sigRace((fin) => { mine = fin; lockWaiters.add(fin); setTimeout(() => fin('t'), 50); });
          lockWaiters.delete(mine);
          if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(false); if (v !== null) return v; return err(E.INTR); }
        }
      }
      case 'nanosleep': case 'clock_nanosleep': { // interruptible (EINTR) + TIMER_ABSTIME
        const end = Date.now() + S.sleepMs(name, a);
        while (Date.now() < end) {
          const w = await S.sigRace(res => setTimeout(() => res('t'), Math.min(end - Date.now(), 3600000)));
          if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(false);
            if (v !== null) {   // EINTR: a relative sleep reports the unslept time in *rem (POSIX)
              const rem = name === 'nanosleep' ? a[1] : (a[1] & 1) ? 0 : a[3];
              if (rem) { S.refresh(); S.wrTs(rem, Math.max(0, end - Date.now())); }
              return v;
            } }
        }
        return 0n;
      }
      case 'pause': case 'sigsuspend': case 'rt_sigsuspend': { // suspend until a signal is DELIVERED
        const oldMask = S.sig.mask, sg = S.sig, tid = S.curTid || 0;
        if (name !== 'pause' && a[0]) { S.refresh(); S.sig.mask = BigInt.asUintN(64, S.r64(a[0])); }
        try {
          for (;;) {
            if (S.sig.pending.size || S.sig.intr.size) { const v = await (back(), S).onSigWakeAsync(false); if (v !== null) return v; }
            await S.sigRace(() => {});
          }
        } finally { if (name !== 'pause') sg.masks.set(tid, oldMask); }   // (this thread's: curTid may be another's by now)
      }
      case 'accept': case 'accept4': { // probe + wait so siblings run while we wait
        const h = S.fds.get(a[0]); if (!h || !h.sock || !h.sock.listener) return err(E.INVAL);
        for (;;) {
          const r = (back(), S).sys(name, a);
          if (r !== BigInt(-E.AGAIN) || h.nonblock || h.sock.nonblock) return r;
          const w = await S.sigRace(res => setTimeout(() => res('t'), 20));
          if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; }
        }
      }
      case 'wait4': return await S.wait4Async(a);
      case 'connect': {   // waits while an autostarted server comes up (sys sets autoWait), and for a
        // blocking WISP connect's result (sys sets connWait)
        for (;;) {
          S.autoWait = false; S.connWait = null;
          const r = (back(), S).sys(name, a);
          if (S.connWait) { const h = S.connWait; S.connWait = null;
            for (;;) {
              back(); const c = S.sockConn(h);
              if (c !== -E.AGAIN) { if (c < 0) { h.sock.soError = 0; return BigInt(c); } return 0n; }
              const w = await S.sigRace((fin) => setTimeout(() => fin('t'), 10));
              if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; }
            } }
          if (!(S.autoWait && r === err(E.AGAIN))) return r;
          const w = await S.sigRace((fin) => setTimeout(() => fin('t'), 50));
          if (w === 'sig') { const v = await (back(), S).onSigWakeAsync(true); if (v !== null) return v; }
        } }
      case 'poll': case 'ppoll': return await S.pollAsync(name, a);
      case 'select': case 'pselect6': { // suspend-capable select: waiters for fifos/ptys/stdin, ticker for sockets
        const { rd, wr, tmo, commit } = S.selectParse(name, a);
        const end = tmo >= 0 ? Date.now() + tmo : Infinity;
        const unmask = S.waitMask(name, a);
        try { for (;;) {
          back();   // the caller's fd table again after a wait (see pollAsync)
          if (rd.some(fd => S.selectReady(fd, false)) || wr.some(fd => S.selectReady(fd, true))) return BigInt(commit());
          if (unmask && S.sig.pending.size) { const v = await S.onSigWakeAsync(false); if (v !== null) return v; back(); }
          const remaining = end - Date.now();
          if (remaining <= 0) { commit(); return 0n; }
          let hasSock = false; const lists = [];
          for (const fd of rd) { const h = S.fds.get(fd), l = h && S.waitList(h); if (l) lists.push(l); else if (h && h.sock) hasSock = true; }
          for (const fd of wr) { const h = S.fds.get(fd); if (h && h.sock && h.sock.connecting) hasSock = true; }
          const woke = await S.waitAny(lists, Math.min(hasSock ? 15 : (lists.length ? Infinity : 50), remaining));
          if (woke === 'sig') { const v = await (back(), S).onSigWakeAsync(false); if (v !== null) return v; }
        } } finally { if (unmask) unmask(); } }
      case 'epoll_wait': case 'epoll_pwait': { // suspend-capable epoll: waiters for fifos/ptys/stdin, ticker for sockets
        const h = S.fds.get(a[0]); if (!h || !h.ep) return err(E.BADF);
        const evp = a[1], maxev = Math.max(1, Math.min(a[2] | 0, 4096)), tmo = a[3] | 0;
        const end = tmo >= 0 ? Date.now() + tmo : Infinity;
        const ran = S.curTid === S.pid && S.sigDelivered;   // a handler ran as this call began: a wait it was to end must not sleep
        const unmask = S.waitMask(name, a);
        try { for (;;) {
          back();   // the caller's fd table again after a wait (see pollAsync)
          const n = S.epollEval(h.ep, evp, maxev);
          if (n > 0) return BigInt(n);
          if (ran) return err(E.INTR);
          if (unmask && S.sig.pending.size) { const v = await S.onSigWakeAsync(false); if (v !== null) return v; back(); }
          const remaining = end - Date.now();
          if (remaining <= 0) return 0n;
          const fconns = [];   // FUSE daemons waiting here count as able to serve (fuseRequest's EDEADLK guard)
          for (const [fd, it] of h.ep) { const hh = (it.events & 1) && S.fds.get(fd); if (hh && hh.fusedev) { fconns.push(hh.fusedev); hh.fusedev.parked++; } }
          let woke;
          let hasSock = false; const lists = [];
          for (const [fd, it] of h.ep) { const hh = (it.events & 1) && S.fds.get(fd), l = hh && S.waitList(hh); if (l) lists.push(l); else if (hh && hh.sock) hasSock = true; }
          try { woke = await S.waitAny(lists, Math.min(hasSock ? 15 : (lists.length ? Infinity : 50), remaining)); } finally { for (const c of fconns) c.parked--; }
          if (woke === 'sig') { const v = await (back(), S).onSigWakeAsync(false); if (v !== null) return v; }
        } } finally { if (unmask) unmask(); } }
      default: return (back(), S).sys(name, a);
    }
  }
  // WASI fd_read has no async twin (it is not a wali.SYS_ name), so the serve loop parks
  // here first: wait until the fd has data or EOF, then let the synchronous shim read it.
  // Without this a WASI program reading a pipe or the terminal saw EOF at once.
  async waitReadable(fd) {
    const S = this, h = S.fds.get(fd); if (!h || h.nonblock) return;
    const race = (arm) => S.sigRace((res) => arm(() => res('ev')));
    if (h.std === 0) { while (!stdinChunks.length && !stdinEOF) dskPrompt(S), await race((f) => stdinWaiters.push(f)); return; }
    if (h.pty !== undefined) { const p = ptys.get(h.pty); const q = () => h.master ? p.toMaster : p.toSlave; const wl = h.master ? p.masterWaiters : p.slaveWaiters;
      while (!q().length && !(!h.master && p.slaveEof)) { if (!h.master) dskPrompt(S); await race((f) => wl.push(f)); } return; }
    if (h.fifo) { while (!h.fifo.chunks.length && !fifoEOF(h.fifo)) await race((f) => h.fifo.readWaiters.push(f)); return; }
    if (h.hostcall) { while (!h.hostcall.chunks.length) await race((f) => h.hostcall.waiters.push(f)); return; }
  }
  async wait4Async(a) {
    const S = this; const want = a[0] | 0;
    while (S.pending.length) { const c = S.pending.shift(); if (c.exited !== undefined) S.reaped.set(c.pid, c.exited); }
    for (;;) {
      let pid = -1;
      if (want > 0) { if (S.reaped.has(want)) pid = want; }
      else if (S.reaped.size) pid = S.reaped.keys().next().value;
      if (pid >= 0) { const code = S.reaped.get(pid); S.reaped.delete(pid); zombies.delete(pid); if (a[1]) S.i32(a[1], code >= SIGEXIT ? ((code - SIGEXIT) & 0x7f) : (code & 0xff) << 8);
        const ru = exitRu.get(pid) || { u: 0, s: 0 }; exitRu.delete(pid);
        S.cu = (S.cu || 0) + ru.u; S.cs = (S.cs || 0) + ru.s;   // now part of our RUSAGE_CHILDREN
        if (a[3]) S.putRusage(a[3], ru.u, ru.s);
        return BigInt(pid); }
      if (a[2] & 2) { // WUNTRACED: report a stopped child once
        for (const cpid of S.childTasks.keys()) {
          if (want > 0 && cpid !== want) continue;
          const C = procs.get(cpid);
          if (C && C.stopped && !C.stopReported) { C.stopReported = true;
            if (a[1]) S.i32(a[1], (C.stopped << 8) | 0x7f); return BigInt(cpid); }
        }
      }
      const stillRunning = want > 0 ? S.childTasks.has(want) : S.childTasks.size > 0;
      if (!stillRunning) return err(E.CHILD);
      if (a[2] & 1) return 0n; // WNOHANG
      const w = await S.sigRace(res => S.waitWaiters.push(() => res('ev')));
      // Linux's do_wait looks for a child to reap BEFORE it looks at pending signals: a child
      // whose exit also raised SIGCHLD is returned, and the handler runs on the way out (here:
      // at the next syscall). Running it first made every shell's wait4 come back EINTR and
      // go round again (2026-12-14).
      if (w === 'sig') { if (want > 0 ? S.reaped.has(want) : S.reaped.size > 0) continue;
        const v = await S.onSigWakeAsync(true); if (v !== null) return v; }
    }
  }
  async pollAsync(name, a) {
    const S = this; const nfds = a[1];
    // Another thread's syscall may be served while this poll is parked, and S.fds keys on
    // curTid: inside a sibling thread's vfork window it is the CHILD's fd table. Re-evaluated
    // there, an fd the child closed (CLOEXEC at exec) came back POLLNVAL, so GLib read its
    // inotify fd with nothing queued and aborted (ik_source_dispatch: iks->is_bored): the XFCE
    // panel died whenever it launched an app. Put the caller back before every evaluation.
    const tid = S.curTid;
    S.refresh();
    const timeout = name === 'poll' ? (a[2] | 0)
      : (a[2] ? Math.ceil(S.rLong(a[2], 0) * 1000 + S.rLong(a[2], 1) / 1e6) : -1); // ppoll: musl's long[2] {s, ns} or NULL
    const evalReady = () => { S.curTid = tid; S.refresh(); let ready = 0; const waitFifos = []; const waitPtys = []; let waitStdin = false, waitSock = false;
      for (let i = 0; i < nfds; i++) {
        const fd = S.r32(a[0] + i * 8), ev = S.dv.getInt16(a[0] + i * 8 + 4, true);
        const h = S.fds.get(fd); let re = 0;
        if (h && h.std === 0) { const rdy = stdinChunks.length || stdinEOF; if ((ev & 1) && rdy) re |= 1; if (ev & 4) re |= 4; if (!rdy) waitStdin = true; }
        else if (h && h.fifo) { const rdy = h.fifo.chunks.length || fifoEOF(h.fifo); if ((ev & 1) && rdy) re |= 1; if (ev & 4) re |= 4; if (!rdy) waitFifos.push(h.fifo); }
        else if (h && h.spair) { const rdy = h.spair.rd.chunks.length || h.spair.rd.writers <= 0; if ((ev & 1) && rdy) re |= 1; if (ev & 4) re |= 4; if (!rdy) waitFifos.push(h.spair.rd); }
        else if (udpLocalOnly(h)) { const rdy = h.sock.lq.pkts.length > 0; if ((ev & 1) && rdy) re |= 1; if (ev & 4) re |= 4; if (!rdy) waitFifos.push(h.sock.lq); }
        else if (h && h.sock && h.sock.nl) { const rdy = h.sock.nlq.length > 0; if ((ev & 1) && rdy) re |= 1; if (ev & 4) re |= 4; if (!rdy) waitFifos.push(h.sock.nl); }
        // An in-kernel listener (loopback TCP, AF_UNIX) is readable when a connection waits. It
        // fell to the catch-all below (always ready), so a poll-driven server spun: ssh-agent
        // logged "accept from AUTH_SOCKET: Resource temporarily unavailable" in a tight loop.
        else if (h && h.sock && h.sock.local && h.sock.listener) { const rdy = h.sock.local.backlog.length > 0; if ((ev & 1) && rdy) re |= 1; else if (ev & 1) waitSock = true; }
        else if (h && h.sock && h.sock.id) { const c = (h.sock.connecting || h.sock.failed) ? S.sockConn(h) : 0;
          if (c === -E.AGAIN) waitSock = true;                            // still connecting: neither readable nor writable
          else if (c < 0) re |= (ev & 1) | 0x18;                          // the connect failed: POLLERR|POLLHUP (+POLLIN), as Linux
          else { const pk = initWisp().call(initWisp().OP.POLL, h.sock.id, 0, 0); if ((ev & 1) && pk.res > 0) re |= 1; else if (ev & 1) waitSock = true; if (ev & 4) re |= 4; } }
        else if (h && h.pty !== undefined) { const p = ptys.get(h.pty); const q = h.master ? p.toMaster : p.toSlave; const rdy = q.length || (!h.master && p.slaveEof); if ((ev & 1) && rdy) re |= 1; if (ev & 4) re |= 4; if (!rdy) waitPtys.push(h.master ? p.masterWaiters : p.slaveWaiters); }
        else if (h && h.tfd) { S.pollTfd(h.tfd); if ((ev & 1) && h.tfd.count > 0) re |= 1; if (!h.tfd.count) waitPtys.push(h.tfd.waiters); }
        else if (h && h.fusedev) { const c = h.fusedev, rdy = c.q.length || c.ended; if ((ev & 1) && rdy) re |= 1; if (c.ended) re |= 8; if (ev & 4) re |= 4; if (!rdy) waitFifos.push(c); }   // POLLERR once unmounted (libfuse's fuse_kern_unmount asks)
        else if (h && h.ep) { const w = { fifos: waitFifos, ptys: waitPtys, stdin: false, sock: false };   // epoll fd: see epollPeek
          if ((ev & 1) && S.epollPeek(h.ep, w)) re |= 1; if (ev & 4) re |= 4; if (w.stdin) waitStdin = true; if (w.sock) waitSock = true; }
        else if (fd < 0) re = 0; else if (!h) re = 0x20; else re = ev & 5;
        S.dv.setInt16(a[0] + i * 8 + 6, re, true); if (re) ready++;
      }
      return { ready, waitFifos, waitPtys, waitStdin, waitSock };
    };
    const deadline = timeout >= 0 ? Date.now() + timeout : Infinity;
    const unmask = S.waitMask(name, a);
    try { for (;;) {
      const r = evalReady();
      if (r.ready > 0) return BigInt(r.ready);
      if (unmask && S.sig.pending.size) { const v = await S.onSigWakeAsync(false); if (v !== null) return v; S.curTid = tid; }
      const remaining = deadline - Date.now();
      if (remaining <= 0) return 0n;
      // A FUSE daemon waiting in poll() for its next request (Go's netpoller, bazil/go-fuse)
      // counts as able to serve one (the EDEADLK guard in fuseRequest).
      const fconns = r.waitFifos.filter((f) => f instanceof FuseConn);
      for (const c of fconns) c.parked++;
      let woke;
      // A WISP socket has no event-driven waiter â€” its readiness must be re-polled on
      // a short ticker, ALWAYS, even when a pty/stdin/fifo waiter is also armed. Without
      // this, poll([socket, stdin]) blocks on stdin and never notices socket data (the
      // ssh handshake deadlock). Also tick when there's nothing else to wake us.
      const lists = [...r.waitFifos.map((f) => f.readWaiters), ...r.waitPtys]; if (r.waitStdin) lists.push(stdinWaiters);
      if (r.waitStdin || r.waitPtys.length) dskPrompt(S);
      try { woke = await S.waitAny(lists, Math.min(r.waitSock ? 15 : (lists.length ? Infinity : 50), remaining)); } finally { for (const c of fconns) c.parked--; }
      if (woke === 'sig') { S.curTid = tid; const v = await S.onSigWakeAsync(false); if (v !== null) return v; }
    } } finally { if (unmask) unmask(); }
  }

  // A PROCESS'S SYSCALL TABLE IS BUILT AS IT IS USED (2026-12-12). Every process start made two
  // closures per syscall its program imports (busybox: 350 of them, 45 KB a start) of which a
  // command calls about twenty. Now a handler is made at its first call (_serveLoop).
  _sysHandler(sysname) {
    const S = this;
    const map = (a2) => a2.map(x => typeof x === 'bigint' && sysname !== 'mmap' ? i64arg(x) : x);
    return (...a2) => {
      S.syscalls++; syscallTotal++;
      S.pollTimers();
      if (S.shmAt.size) S.syncShm();
      S.sigDelivered = false;
      const dv = S.predeliver(); if (dv !== null) return dv;
      const r = S.sys(sysname, map(a2));
      if (pipeOver) { const f = pipeOver; pipeOver = null; if (typeof r === 'bigint' && r > 0n) return pipeDrained(S, f, r); }
      return r;
    };
  }
  makeImports(mod) {
    const wali = {}; const extra = {};
    const S = this;
    const MM = modMeta(mod), needWasi = MM.needWasi;
    const wasi = needWasi ? this.makeWasi() : null;
    // A binary whose libc carries the vfork protocol exports its entry point (CPython
    // links with --export-dynamic); see PLAIN_MUSL_FORK.
    this.forkMacro = MM.forkMacro;
    // walios ILP32 binaries (32-bit long; walios/build/sysroot32) say so in a custom section
    this.ilp32 = MM.ilp32;
    this.lp64 = MM.lp64;
    for (const im of MM.imports) {
      if (im.module === 'wasi_snapshot_preview1') {
        (extra.wasi_snapshot_preview1 = extra.wasi_snapshot_preview1 || {})[im.name] =
          wasi[im.name] || ((...a2) => { if (!unknownSyscalls.has('wasi.' + im.name)) { unknownSyscalls.add('wasi.' + im.name); post(`[host] WASI stub ${im.name}\n`, 2); } return 0; });
        continue;
      }
      if (im.module === 'env' && im.name === 'memory' && im.kind === 'memory') {
        (extra.env = extra.env || {}).memory = S.getSharedMemory();   // wasi-threads: shared linear memory
        continue;
      }
      if (im.module === 'wasi' && im.name === 'thread-spawn') {
        (extra.wasi = extra.wasi || {})['thread-spawn'] = (startArg) => S.threadSpawn(startArg);
        continue;
      }
      if (im.module === 'env' && (im.name === '__wali_dlopen' || im.name === '__wali_dlsym')) {
        (extra.env = extra.env || {})[im.name] = im.name === '__wali_dlopen'
          ? (pathPtr, _flags) => S.dlopen(S.cstr(pathPtr))
          : (handle, symPtr) => S.dlsym(handle, S.cstr(symPtr));
        continue;
      }
      if (im.module === 'walijit') {   // blink.wasm's translator: the real ones are per instance (wali-proc-worker.js)
        (extra.walijit = extra.walijit || {})[im.name] = im.name === 'stat' ? () => {} : () => -1;
        continue;
      }
      if (im.module !== 'wali') {
        (extra[im.module] = extra[im.module] || {})[im.name] = () => -38n;
        continue;
      }
      const name = im.name;
      if (name === '__init' || name === '__deinit') wali[name] = () => 0;
      // walios libc (build/compiler/libc/src/env/initenv.c, 2026-12-14): the environment copied straight
      // into the caller's buffer -- one call (usually answered by the process worker itself,
      // see putArgv) instead of a file to create, open, fstat, read and close. Returns the bytes
      // needed; copies only when size covers them.
      else if (name === '__get_init_env0') wali[name] = (buf, sz) => {
        const out = S.env.length ? envBytes(S.env) : new Uint8Array(0);
        if (buf && (sz | 0) >= out.length) S.wbytes(buf, out);
        return out.length;
      };
      else if (name === '__get_init_envfile0') wali[name] = (buf, sz) => {
        // walios libc (build/compiler/libc/src/env/initenv.c): the environment as a NUL-separated file,
        // like /proc/self/environ -- values may contain newlines (a multi-line GIT_EDITOR,
        // autoconf's as_nl). Binaries built before it import __get_init_envfile below.
        if (!S.env.length) return 0;
        // A loop starts process after process with the same environment: encode it once
        // (TextEncoder over the whole env was ~0.05 ms of every process start, 2026-12-14).
        // Each process still gets its own copy of the bytes.
        let out = envBytes(S.env).slice();
        addFile(`/.wali_env_${S.pid}`, out);
        S.wstr(buf, `/.wali_env_${S.pid}`, sz); return 1;
      };
      else if (name === '__get_init_envfile') wali[name] = (buf, sz) => {
        if (!S.env.length) return 0;
        // The env reaches a new process as a NEWLINE-SEPARATED file that wali-musl's
        // init_env() splits and putenv()s token by token. So a VALUE that itself contains a
        // newline splits into a fragment with no '=', musl's putenv rejects it (EINVAL), and
        // init_env aborts the process with WALI_ENV_READ_FAIL before main ever runs.
        //
        // That killed EVERY autotools build. Autoconf's preamble is literally
        //     as_nl='<newline>' ; export as_nl
        // so from that line on every command configure spawned died instantly with a silent
        // exit 3 (259 & 0xff) -- no message, no stderr. Even `sh -c :` failed. It looked like
        // a broken compiler; it was the environment.
        //
        // Properly this file should be NUL-separated like Linux's /proc/self/environ, but the
        // reader is compiled into every wasm binary we ship, so that is a libc change plus a
        // relink of everything. Until then drop what we cannot represent, LOUDLY, rather than
        // let it kill the process: losing a variable beats losing the process, and configure
        // re-derives as_nl at the top of every script anyway.
        const safe = [], bad = [];
        for (const e of S.env) { if (e.indexOf('\n') >= 0) bad.push(e.slice(0, e.indexOf('=')) || '?'); else safe.push(e); }
        if (bad.length) WARN('env: dropped ' + bad.length + ' variable(s) whose value contains a newline (' + bad.join(', ') + '): the env file is newline-separated, so a child cannot receive them');
        if (!safe.length) return 0;
        addFile(`/.wali_env_${S.pid}`, benc(safe.join('\n') + '\n'));
        S.wstr(buf, `/.wali_env_${S.pid}`, sz); return 1;
      };
      else if (name === 'log_execution') { // wasm-opt --log-execution preemption hook
        // (see build/compiler/instrument-preempt.sh; instrumented binaries must be linked
        // WITHOUT --shared-memory so the start section stays uninstrumented)
        let fuel = 0;
        wali[name] = () => { if (++fuel & 0x3fff) return; S.pollTimers(); if (S.sig.pending.size) { S.sigDelivered = false; S.predeliver(); } };
      }
      else if (name === '__cl_get_argc') wali[name] = () => S.argv.length;
      else if (name === '__cl_get_argv_len') wali[name] = (i) => benc(S.argv[i] || '').length;
      else if (name === '__cl_copy_argv') wali[name] = (buf, i) => S.wstrB(buf, S.argv[i] || '');
      else if (name === '__proc_exit') wali[name] = (c) => { throw new ExitError(c, true); };
      else if (name === 'setjmp' || name === 'sigsetjmp' || name === '_setjmp') wali[name] = () => 0;
      else if (name === "__wasm_thread_spawn") {
        // WALI pthread_create hook (wali-musl pthread_create.c): __wasm_thread_spawn(entry,
        // args) must start a new thread that runs the module's exported
        // __wasm_thread_start_libc(tid, args) -- which sets __stack_pointer and __tls_base
        // from args and calls the user function -- and return its tid (>0), or a negative
        // value that musl maps to EAGAIN. A thread is a second instance of the module on
        // the same shared memory (threadSpawn), so the module must IMPORT its memory
        // (relink with --import-memory if a binary defines its own). For a binary
        // that still defines its memory, threadSpawn answers -1 and Python raises
        // RuntimeError, as before. (The old catch-all returned 0n: SUCCESS with tid 0, and
        // the BigInt tripped a type error that trapped the whole interpreter, exit 139.)
        wali[name] = (_entryFn, args) => S.threadSpawn(Number(args), '__wasm_thread_start_libc');
      }
      else if (name === 'longjmp' || name === 'siglongjmp' || name === '_longjmp') wali[name] = () => { throw new Error('host-import longjmp (old binary)'); };
      else if (name.startsWith('SYS_')) {
        // fork never reaches here: the worker unwinds it locally (Asyncify) and asks for a
        // pid through the FORKED handshake. BLOCKING names are dispatched to sysAsync by the
        // serve loop before the handler table is consulted. The handler itself is made at
        // its first call (_sysHandler).
      } else wali[name] = (...a2) => {
        // Loud by design: this was `() => 0n`, which silently reports success for a
        // host call that never happened. Nothing legitimately lands here today --
        // checked across every .wasm and all 95 .so, the ONLY unhandled wali import
        // was __wasm_thread_spawn, handled above -- so reaching this is a real bug.
        throw new Error("[host] unimplemented host import wali." + name + " (" + a2.length + " args) - refusing to silently return 0");
      };
    }
      // C99 floating-point environment. numpy (_multiarray_umath, _simd, _umath_linalg)
      // imports these but the MAIN does not, so they arrive ONLY via the dlopen
      // side-module proxy below. wasm exposes no FP status register, so 0 is the
      // CORRECT answer rather than a stub: fetestexcept -> no exception flags raised,
      // feraiseexcept -> nothing to raise, success. Consequence: numpy cannot emit its
      // divide-by-zero / overflow / invalid RuntimeWarnings. Anything OTHER than these
      // two reaching the proxy is a genuine unresolved import and throws.
      if (!wali.fetestexcept) wali.fetestexcept = () => 0;
      if (!wali.feraiseexcept) wali.feraiseexcept = () => 0;
    this.wali = wali;                 // expose for side-module (dlopen) imports
    return { wali, ...extra };
  }

  // ---- WASI preview1 shim (browser): run standard wasm32-wasi binaries,
  //      incl. the eventual clang.wasm, over the in-memory VFS + terminal ----
  makeWasi() {
    const S = this;
    const OK = 0, BADF = 8, NOENT = 44;
    // Linux errno (negative BigInt from sys()) -> WASI preview1 errno.
    const WASI_ERRNO = { [E.PERM]: 63, [E.NOENT]: 44, [E.INTR]: 27, [E.IO]: 29, [E.BADF]: 8, [E.AGAIN]: 6, [E.NOMEM]: 48, [E.ACCES]: 2, [E.EXIST]: 20, [E.NOTDIR]: 54, [E.ISDIR]: 31, [E.INVAL]: 28, [E.PIPE]: 64, [E.NOSYS]: 52, [E.NOTEMPTY]: 55 };
    const wasiErrno = (r) => WASI_ERRNO[Number(-r)] || 29;   // unknown -> EIO
    const iovs = (ptr, n) => { const r = []; for (let i = 0; i < n; i++) r.push([S.r32(ptr + i * 8), S.r32(ptr + i * 8 + 4)]); return r; };
    const w = {
      proc_exit: (code) => { throw new ExitError(code, true); },
      // ONE read and ONE write for every kind of fd. These used to be a second copy of the
      // Linux-ABI branches with kinds missing: no pty, so a WASI program's output vanished
      // in the terminal (`qjs -e "print('x')"` printed nothing in /walios/ while working in
      // the walios() tool); no socketpair, no /dev/random, no wake of a parked pipe reader.
      // Now they are the same code path as the WALI syscalls, iov by iov, with errnos
      // translated -- a new fd kind is handled in one place or in none.
      fd_write: (fd, iptr, icnt, nptr) => { let tot = 0;
        for (const [p, l] of iovs(iptr, icnt)) { if (!l) continue;
          const r = S.sys('write', [fd, p, l]); if (r < 0n) return wasiErrno(r);
          tot += Number(r); if (Number(r) < l) break; }
        S.i32(nptr, tot); return OK; },
      fd_read: (fd, iptr, icnt, nptr) => { let tot = 0;
        // Blocking happened BEFORE this ran: the serve loop parks in waitReadable() for a
        // WASI fd_read, so EAGAIN from a blocking fd here means EOF, not "try later".
        for (const [p, l] of iovs(iptr, icnt)) { if (!l) continue;
          const h = S.fds.get(fd); let r = S.sys('read', [fd, p, l]);
          if (r === err(E.AGAIN) && h && !h.nonblock) r = 0n;
          if (r < 0n) return wasiErrno(r);
          tot += Number(r); if (Number(r) < l) break; }
        S.i32(nptr, tot); return OK; },
      // Through the real close: it drops pipe refcounts (a WASI writer's exit must give the
      // reader EOF), tears down unshared sockets and releases the file's OPFS lock -- a bare
      // fds.delete did none of that.
      fd_close: (fd) => { const r = S.sys('close', [fd]); return r < 0n ? wasiErrno(r) : OK; },
      fd_seek: (fd, off, whence, nptr) => { const h = S.fds.get(fd); if (!h || !h.file) return BADF;
        const size = h.file.size; const o = (h.off ??= { v: 0 }); o.v = whence === 0 ? Number(off) : whence === 1 ? o.v + Number(off) : size + Number(off);
        S.dv.setBigInt64(nptr, BigInt(o.v), true); return OK; },
      fd_fdstat_get: (fd, ptr) => { S.refresh(); S.u8.fill(0, ptr, ptr + 24); const h = S.fds.get(fd);
        S.u8[ptr] = h ? (h.dir ? 3 : (h.std !== undefined || h.fifo || h.pty !== undefined) ? 2 : 4) : 4;  // filetype
        S.dv.setBigUint64(ptr + 8, ~0n, true);    // fs_rights_base: grant all rights (preopen -> files inherit these)
        S.dv.setBigUint64(ptr + 16, ~0n, true);   // fs_rights_inheriting
        return OK; },
      fd_prestat_get: (fd, ptr) => { const h = S.fds.get(fd); if (h && h.preopen) { S.u8[ptr] = 0; S.i32(ptr + 4, h.preopen.length); return OK; } return BADF; },
      fd_prestat_dir_name: (fd, ptr, len) => { const h = S.fds.get(fd); if (!h || !h.preopen) return BADF; S.wbytes(ptr, te.encode(h.preopen).subarray(0, len)); return OK; },
      path_open: (dirfd, df, pptr, plen, oflags, r1, r2, fdflags, fdptr) => {
        const name = td.decode(S.u8.slice(pptr, pptr + plen));
        const h = S.fds.get(dirfd); const base = h && h.preopen ? h.preopen : S.cwd.p;
        const g = S.openAt(norm(name, base), (oflags & 1) ? 0o1101 : 0, 0o644);
        if (g < 0n) return NOENT; S.i32(fdptr, Number(g)); return OK; },
      // --- filestat / dir reads (rustc scans the sysroot rlibs) ---
      fd_filestat_get: (fd, buf) => { S.refresh(); const h = S.fds.get(fd); if (!h) return BADF;
        S.u8.fill(0, buf, buf + 64);
        S.dv.setBigUint64(buf, 1n, true);                                                              // dev
        S.dv.setBigUint64(buf + 8, BigInt(h.file ? inoOf(h.file) : h.dir ? inoOf(h.path) : 1), true); // ino: unique per file (see inoOf)
        S.u8[buf + 16] = h.dir ? 3 : (h.std !== undefined || h.fifo) ? 2 : 4;   // filetype
        S.dv.setBigUint64(buf + 24, 1n, true);                                   // nlink
        S.dv.setBigUint64(buf + 32, BigInt(h.file ? h.file.size : 0), true);     // size
        return OK; },
      path_filestat_get: (dirfd, flags, pptr, plen, buf) => { S.refresh();
        const name = td.decode(S.u8.slice(pptr, pptr + plen));
        const h = S.fds.get(dirfd); const base = h && h.preopen ? h.preopen : S.cwd.p;
        let p = norm(name, base); opfsFault(p); const pf = S.follow(p);
        S.u8.fill(0, buf, buf + 64); S.dv.setBigUint64(buf, 1n, true);   // dev
        if (dirs.has(pf)) { S.u8[buf + 16] = 3; S.dv.setBigUint64(buf + 8, BigInt(inoOf(pf)), true); S.dv.setBigUint64(buf + 24, 1n, true); return OK; }
        const f = files.get(pf); if (!f) return NOENT;
        S.dv.setBigUint64(buf + 8, BigInt(inoOf(f)), true);                  // ino: unique per file
        S.u8[buf + 16] = f.sym !== undefined ? 7 : 4; S.dv.setBigUint64(buf + 24, 1n, true);
        S.dv.setBigUint64(buf + 32, BigInt(f.size), true);
        if (f.mtimeMs) { const ns = BigInt(Math.floor(f.mtimeMs)) * 1000000n; S.dv.setBigUint64(buf + 40, ns, true); S.dv.setBigUint64(buf + 48, ns, true); S.dv.setBigUint64(buf + 56, ns, true); }
        return OK; },
      fd_pread: (fd, iptr, icnt, offset, nptr) => { S.refresh(); let tot = 0; const h = S.fds.get(fd);
        if (!h || !h.file) return BADF; let off = Number(offset);
        for (const [p, l] of iovs(iptr, icnt)) { if (!l) continue; const b = fileRead(h.file, off, l); S.wbytes(p, b); off += b.length; tot += b.length; if (b.length < l) break; }
        S.i32(nptr, tot); return OK; },
      fd_readdir: (fd, buf, buf_len, cookie, nptr) => { S.refresh(); const h = S.fds.get(fd); if (!h || !h.dir) return BADF;
        opfsFault(h.path); const set = dirs.get(h.path); if (!set) return BADF;
        const names = ['.', '..', ...set]; let written = 0; const start = Number(cookie);
        // WASI: fill the buffer as full as possible; a partial final entry (written==buf_len)
        // tells libc to page again. Stopping short (written<buf_len) signals end-of-dir, so
        // NEVER break early with room to spare or libc misses the remaining entries.
        for (let i = start; i < names.length; i++) {
          const nm = names[i]; const nb = te.encode(nm);
          const hdr = new Uint8Array(24); const hv = new DataView(hdr.buffer);
          hv.setBigUint64(0, BigInt(i + 1), true);             // d_next = resume-at index
          hv.setBigUint64(8, BigInt(i + 1), true);             // d_ino (MUST be non-zero: 0 = skipped slot)
          hv.setUint32(16, nb.length, true);                   // d_namlen
          const cp = norm(nm, h.path); hdr[20] = (nm === '.' || nm === '..' || dirs.has(cp)) ? 3 : 4; // d_type
          const hcopy = Math.min(24, buf_len - written); if (hcopy <= 0) break;
          S.u8.set(hdr.subarray(0, hcopy), buf + written); written += hcopy; if (hcopy < 24) break;
          const ncopy = Math.min(nb.length, buf_len - written);
          S.u8.set(nb.subarray(0, ncopy), buf + written); written += ncopy; if (ncopy < nb.length) break;
        }
        S.i32(nptr, written); return OK; },
      path_readlink: (dirfd, pptr, plen, buf, blen, nptr) => { S.refresh();
        const name = td.decode(S.u8.slice(pptr, pptr + plen)); const h = S.fds.get(dirfd);
        const base = h && h.preopen ? h.preopen : S.cwd.p; const p = norm(name, base); opfsFault(p);
        const f = files.get(p); if (!f || f.sym === undefined) return NOENT;
        const b = te.encode(f.sym).subarray(0, blen); S.wbytes(buf, b); S.i32(nptr, b.length); return OK; },
      path_create_directory: (dirfd, pptr, plen) => { const name = td.decode(S.u8.slice(pptr, pptr + plen));
        const h = S.fds.get(dirfd); const base = h && h.preopen ? h.preopen : S.cwd.p; mkdirp(norm(name, base)); return OK; },
      // protectedDelete on BOTH ABIs. The Linux syscalls (unlink/rmdir/rename) have
      // gated the app's own folder since the `rm -rf` incidents, but these three went
      // straight to rmEntry() -- so a wasm32-wasi guest could still delete it.
      // EPERM is 63 in preview1.
      path_unlink_file: (dirfd, pptr, plen) => { const name = td.decode(S.u8.slice(pptr, pptr + plen));
        const h = S.fds.get(dirfd); const base = h && h.preopen ? h.preopen : S.cwd.p; const p = norm(name, base);
        if (!files.has(p)) return NOENT;
        if (protectedDelete(S, p)) return 63;
        rmEntry(p); return OK; },
      path_remove_directory: (dirfd, pptr, plen) => { const name = td.decode(S.u8.slice(pptr, pptr + plen));
        const h = S.fds.get(dirfd); const base = h && h.preopen ? h.preopen : S.cwd.p; const p = norm(name, base);
        if (!dirs.has(p)) return NOENT;
        if (protectedDelete(S, p)) return 63;
        rmEntry(p); return OK; },
      path_rename: (odfd, optr, olen, ndfd, nptr, nlen) => { S.refresh();
        const on = td.decode(S.u8.slice(optr, optr + olen)), nn = td.decode(S.u8.slice(nptr, nptr + nlen));
        const oh = S.fds.get(odfd), nh = S.fds.get(ndfd);
        const op = norm(on, oh && oh.preopen ? oh.preopen : S.cwd.p);
        const np = norm(nn, nh && nh.preopen ? nh.preopen : S.cwd.p);
        opfsFault(op); const f = files.get(op); if (!f) return NOENT;
        if (!isAppPath(np) && protectedDelete(S, op)) return 63;   // moving out of the workspace == deleting it
        const bytes = (f.br !== undefined || f.lzOut || f.pages || f.bz) ? fileRead(f, 0, f.size) : f.data.subarray(0, f.size);
        addFile(np, bytes.slice(), f.mode || 0o100644); rmEntry(op); return OK; },
      path_link: (odfd, oflags, optr, olen, ndfd, nptr, nlen) => { S.refresh();
        const on = td.decode(S.u8.slice(optr, optr + olen)), nn = td.decode(S.u8.slice(nptr, nptr + nlen));
        const oh = S.fds.get(odfd), nh = S.fds.get(ndfd);
        const op = norm(on, oh && oh.preopen ? oh.preopen : S.cwd.p);
        const np = norm(nn, nh && nh.preopen ? nh.preopen : S.cwd.p);
        opfsFault(op); const f = files.get(op); if (!f) return NOENT;
        const bytes = (f.br !== undefined || f.lzOut || f.pages || f.bz) ? fileRead(f, 0, f.size) : f.data.subarray(0, f.size);
        addFile(np, bytes.slice(), f.mode || 0o100644); return OK; },
      // LLVM (yowasp's clang, run as a guest) needs these three as well.
      path_symlink: (optr, olen, dirfd, nptr, nlen) => { S.refresh();
        const target = td.decode(S.u8.slice(optr, optr + olen)), nn = td.decode(S.u8.slice(nptr, nptr + nlen));
        const h = S.fds.get(dirfd); const lp = norm(nn, h && h.preopen ? h.preopen : S.cwd.p);
        opfsFault(lp); if (files.has(lp) || dirs.has(lp)) return 20;                // EEXIST
        if (inOpfs(lp) && !isOpfsTop(lp)) { const e = opfsSymlink(lp, target); if (e) return e === E.EXIST ? 20 : 29; }
        addFile(lp, new Uint8Array(0), 0o120777); const lf = files.get(lp);
        if (inOpfs(lp)) { lf.br = opfsRel(lp); lf.data = null; lf.size = te.encode(target).length; }
        lf.sym = target; return OK; },
      fd_filestat_set_size: (fd, size) => { const h = S.fds.get(fd); if (!h || !h.file) return BADF;
        const n = Number(size); const f = h.file;
        if (f.br !== undefined) { const id = opfsHandle(f, true); if (id) initOpfs().call(OFS.TRUNC, id, n, 0, null); f.size = n; f.ownWrite = true; f.mtimeMs = Date.now();
          linkMirror(f, (g, gid) => { initOpfs().call(OFS.TRUNC, gid, n, 0, null); g.size = n; g.mtimeMs = f.mtimeMs; g.ownWrite = true; }); return OK; }
        if (n <= f.size) { f.size = n; return OK; }
        const nd = new Uint8Array(Math.max(n, f.data ? f.data.length : 0)); if (f.data) nd.set(f.data.subarray(0, f.size)); f.data = nd; f.size = n; return OK; },
      fd_filestat_set_times: () => OK,
      environ_sizes_get: (cptr, sptr) => { S.i32(cptr, S.env.length); S.i32(sptr, S.env.reduce((a, e) => a + benc(e).length + 1, 0)); return OK; },
      environ_get: (eptr, bptr) => { let b = bptr; for (const e of S.env) { S.i32(eptr, b); eptr += 4; b += S.wstrB(b, e) + 1; } return OK; },
      args_sizes_get: (cptr, sptr) => { S.i32(cptr, S.argv.length); S.i32(sptr, S.argv.reduce((a, e) => a + benc(e).length + 1, 0)); return OK; },
      args_get: (aptr, bptr) => { let b = bptr; for (const a of S.argv) { S.i32(aptr, b); aptr += 4; b += S.wstrB(b, a) + 1; } return OK; },
      clock_time_get: (id, prec, ptr) => { S.dv.setBigInt64(ptr, BigInt(Date.now()) * 1000000n, true); return OK; },
      random_get: (ptr, len) => { const b = new Uint8Array(len); crypto.getRandomValues(b); S.wbytes(ptr, b); return OK; },
      fd_fdstat_set_flags: () => OK, fd_sync: () => OK, fd_datasync: () => OK, sched_yield: () => OK,
      // poll_oneoff used to be `() => OK` -- success with *nevents never written, so libc
      // read a stack leftover as the event count. Report every subscription as fired
      // right away (a clock sub returns immediately, so a timer loop spins rather than
      // sleeps; an fd sub says readable) and write the count. subscription = 48 bytes
      // {userdata u64, tag u8, u: clock{..} | fd_readwrite{fd u32 @16}}; event = 32 bytes
      // {userdata u64, error u16, type u8, fd_readwrite{nbytes u64 @16, flags u16 @24}}.
      poll_oneoff: (inp, outp, nsubs, nevp) => { S.refresh();
        for (let i = 0; i < nsubs; i++) { const s = inp + i * 48, e = outp + i * 32;
          S.u8.fill(0, e, e + 32);
          S.dv.setBigUint64(e, S.dv.getBigUint64(s, true), true);   // userdata
          S.u8[e + 10] = S.u8[s + 8];                                  // type = subscription tag
          if (S.u8[s + 8] !== 0) S.dv.setBigUint64(e + 16, 1n, true); // fd_read/fd_write: "1 byte available"
        }
        S.i32(nevp, nsubs); return OK; },
    };
    // EVERY entry re-syncs the memory views first. The guest grows linear memory
    // between calls (malloc -> memory.grow), which detaches the old ArrayBuffer; a
    // function that touched S.dv/S.u8 without refresh() then threw on a detached
    // buffer and the process died with exit 139. Measured with QuickJS: `qjs -q`
    // grows once during JS_NewRuntime and the next call is clock_time_get -- every
    // real run crashed while `--version` (no growth) worked. Wrapping here beats
    // auditing each entry forever: refresh() is two comparisons when nothing changed.
    for (const k of Object.keys(w)) { const f = w[k]; w[k] = (...a) => { S.refresh(); return f(...a); }; }
    return w;
  }

  // wasi-threads: the shared linear memory (env.memory import), created once per process
  getSharedMemory() {
    if (!this.sharedMem) {
      let lim = modSharedMem.get(this.modKey) || { initial: 256, maximum: LOWMEM ? 2048 : 16384 }; if (LOWMEM && lim.maximum > 2048) lim = { initial: lim.initial, maximum: Math.max(2048, lim.initial) };   // vfs29: cpython is built with --max-memory=2GB and the binary's own declared plan wins over the fallback cap, so iOS python still reserved the 2GB memory and jetsam killed the tab - clamp the declared plan too (import matching allows provided.max <= import.max)
      this.sharedMem = takeDeadMem(lim) || (deadWhy.newProc++, newProcMemory(lim));
    }
    return this.sharedMem;
  }

  // Run this process on its OWN thread and serve its syscalls from here.
  //
  // The guest parks in Atomics.wait inside a host import; this kernel thread stays free,
  // so other processes keep running and a blocked read no longer stops the world. Every
  // syscall implementation is reused verbatim -- the handler table is the same one
  // makeImports() builds -- because the guest's linear memory is SHARED and therefore
  // visible from here. A module that IMPORTS its memory (wasm32-wasi-threads builds:
  // qjs, rustc) is handed one created here, and a wasi `thread-spawn` starts another
  // worker on the same memory (threadSpawn) served by the same loop. This used to be a
  // second, WASI-only proxy (runProxied) with its own worker source and SAB layout.
  _workerPlan(mod) {   // (planMeta: the part that depends on the module alone)
    const sigs = modSigs.get(this.modKey);
    if (!sigs) return null;
    let PM = planMeta.get(mod);
    if (PM && PM.sigs === sigs) return this._workerPlanFrom(mod, PM);
    const fns = WebAssembly.Module.imports(mod).filter((i) => i.kind === 'function');
    const names = fns.map((i) => i.module + '.' + i.name);
    names.push('@.dlbytes');                     // kernel-only op, not a wasm import
    // Rebuild each argument as the type the module DECLARED. wasm hands a JS import
    // its i32 params as Numbers and its i64 params as BigInts; the SAB carries every
    // slot as an i64, so converting back by declared type is what makes the handler
    // see exactly what a direct wasm call would have passed it. Without this,
    // __get_init_envfile got a BigInt where wstr() wanted a Number and died with
    // "Cannot mix BigInt and other types" before the guest printed anything.
    const sigv = names.map((n) => ((sigs.get(n) || {}).retI64 ? 1 : 0));
    const parms = names.map((n) => (sigs.get(n) || {}).params || []);
    // A signal handler is a function-table index the worker calls (callGuest). Without
    // the table export there is nothing to call: predeliverAsync must take the default
    // action instead of asking the worker to run a handler it cannot reach.
    const table = WebAssembly.Module.exports(mod).some((e) => e.name === '__indirect_function_table' && e.kind === 'table');
    PM = { sigs, names, sigv, parms, table, split: names.map((n) => { const dot = n.indexOf('.'); return [n.slice(0, dot), n.slice(dot + 1)]; }) };
    planMeta.set(mod, PM);
    return this._workerPlanFrom(mod, PM);
  }
  _workerPlanFrom(mod, PM) {
    const imp = this.makeImports(mod);     // the handler table (syscalls: made at first call, _sysHandler)
    const sp = PM.split, handlers = new Array(sp.length);
    for (let i = 0; i < sp.length; i++) { const bag = imp[sp[i][0]]; handlers[i] = (bag && bag[sp[i][1]]) || null; }
    const memory = (imp.env && imp.env.memory instanceof WebAssembly.Memory) ? imp.env.memory : null;   // imported shared memory
    return { names: PM.names, sigv: PM.sigv, parms: PM.parms, handlers, memory, table: PM.table };
  }

  // [oom-lab] Proc-worker creation + init handshake, factored out verbatim from
  // runInWorker so the OOM retry path can boot a fresh worker without duplicating it.
  async _bootProcWorker(mod, plan, bulk, spare, st, recw) {
    this._bulk = bulk;
    const pre = !!(recw && recw.ctl && recw.names === plan.names);   // reset ahead by preReincarnate
    const ctl = spare ? spare.ctl : pre ? recw.ctl : new SharedArrayBuffer(KCTL.BYTES);   // a recycled worker gets a fresh control block
    const w = (spare || recw) ? (spare ? spare.w : recw.w) : new Worker(NODE_STUB_RE.test(this.modKey) ? NODE_WORKER_URL : 'wali-proc-worker.js?v=pw17');
    this.procWorker = w;
    // A spare announced (or will announce) 'ready' through its own promise: await THAT one, and
    // route a late 'ready' to its settle (installing this onmessage replaces the spare's handler).
    // Everything else (cold boot, reincarnation) gets a fresh promise.
    let ready;
    if (spare) { ready = spare.ready; this._procReady = spare.settle; }
    else if (pre) { ready = recw.ready; this._procReady = recw.settle; }
    else ready = new Promise((res) => { this._procReady = res; });
    this._parked = pre;
    if (recw && recw.ctl && !pre) parkGo(recw.ctl, KPARK_BYE, []);   // parked for another plan: back to its event loop first
    if (recw && !pre) { const L = layoutOf(this.modKey); w.__names = plan.names;
      w.postMessage({ t: 'reincarnate', ctl, names: plan.names, sigs: plan.sigv, bulk, globals: pristineGlobals.get(this.modKey) || {},
                      clearBelow: (L && L.spTop > 0) ? Math.floor(L.spTop / PAGE) * PAGE : 0 }); }
    this._ctl = ctl;
    w.onmessage = (ev) => {
      const m = ev.data;
      if (m.t === 'ready') { this._procReady(m); return; }
      if (m.t === 'wallaby-render') { self.postMessage({ t: 'wallaby-render', id: m.id, html: m.html, base: m.base, sab: m.sab }); return; }   // hybrid renderer: to the tab
      if (m.t === 'dl-state') { this.dlState = m; return; }   // its side modules, for the threads it starts (threadSpawn)
      if (m.t === 'warn') { post('[host] ' + m.s + '\n', 2); return; }
      // (a WASI program's abort() is an `unreachable` in a function named abort: it has said why
      // itself, e.g. rustc after a compile error, and its wasm stack buried that message)
      if (m.t === 'trap') { st.trap = true; if (!/^[^\n]*unreachable[^\n]*\n\s*at (\S*\.)?abort[ (]/.test(String(m.error))) post(`[host] trap in pid ${this.pid}: ${m.error}\n`, 2); return; }
      if (m.t === 'node-thread') { this.nodeThreadRoute(m, this.pid); return; }
      if (m.t === 'node-lib') { nodeLibTake(m); return; }
      if (m.t === 'node-warm') { if (Array.isArray(m.ids)) nodeWarmIds = m.ids; return; }
      if (m.t === 'exit') { st.exit = m.code; st.dl = m.dl; st.exitSelf = true; if (st.onExit) st.onExit(); }   // the guest itself said it is done: its worker is idle
    };
    if (NODE_STUB_RE.test(this.modKey)) this._nodeMain = w;
    w.onerror = (ev) => {
                          post(`[host] process worker for pid ${this.pid} failed: ${ev.message || ev}\n`, 2);
                          if (st.exit === null) st.exit = 139; Atomics.store(new Int32Array(ctl), 0, KCTL.DONE); Atomics.notify(new Int32Array(ctl), 0); };
    if (!spare && !recw) w.postMessage({ t: 'init', kto: performance.timeOrigin, mod, ctl, names: plan.names, sigs: plan.sigv, bulk, memory: plan.memory, shm: shmMemory(plan.names), nodeLib: NODE_STUB_RE.test(this.modKey) ? nodeLibShared : undefined });
    const r = await ready;
    return { w, ctl, st, r, recw };
  }

  async runInWorker(opts) {
    procCount++;
    const mod = modCache.get(this.modKey);
    if (!mod) { post(`[host] no module for ${this.modKey}\n`, 2); return 127; }
    // Take a spare BEFORE building the plan: for a module that imports its memory,
    // makeImports hands out this.sharedMem, which has to be the memory the spare's
    // instance was built on.
    // A recycled worker needs its memory reset to the pristine image (restorePages scans it), a
    // spare that finished booting costs nothing. So: a recycled one whose memory stayed near the
    // pristine size (busybox: cheap to reset) first, else a ready spare, else a recycled one.
    // With fork children recycled too (see execve), always preferring recycled made a git
    // init/commit/merge/gc script ~20% slower (its workers grow large); always preferring a ready
    // spare lost the spawn-loop gain (each exec then waited for a new spare). 2026-12-06.
    const rq = recycled.get(this.modKey), snapLen = (pristineSnap.get(this.modKey) || { length: 0 }).length;
    const cheapRecycled = !!(rq && rq.length && rq[0].memBytes <= snapLen + RECYCLE_CHEAP_BYTES);
    if (RESERVE_POOL && opts && opts.forkFrom && !this.sharedMem) {   // a child of a program that grew: a memory that can hold it
      const lim = modSharedMem.get(this.modKey), n = opts.forkFrom.memory.buffer.byteLength / PAGE;
      if (lim && n > lim.initial + 256) try { this.sharedMem = newProcMemory(lim, n); } catch (_) { try { this.sharedMem = await waitRoom(() => newProcMemory(lim, n)); } catch (_) {} }
    }
    const readySpare = (this.sharedMem || cheapRecycled) ? null : takeSpare(this.modKey, true);
    const recw = (readySpare || this.sharedMem) ? null : takeRecycled(this.modKey);
    if (recw && recw.memory) this.sharedMem = recw.memory;
    const spare = readySpare || ((recw || this.sharedMem) ? null : takeSpare(this.modKey));
    if (spare && spare.memory) this.sharedMem = spare.memory;
    { const k = (opts && opts.forkFrom ? "f" : "s") + (recw ? "Rec" : readySpare ? "Rdy" : spare ? "Spr" : this.sharedMem ? "Own" : "Cold"); deadWhy[k] = (deadWhy[k] || 0) + 1; }
    let plan;
    try { plan = this._workerPlan(mod); }
    catch (e) {
      // [oom-lab] The HOST side allocates too: getSharedMemory() runs new WebAssembly.Memory()
      // inside _workerPlan(), and at the tab's wasm budget that throws. It used to escape as a
      // fatal unhandled rejection that killed the WHOLE session (exit 127, 2026-11-29 OOM-repro
      // validation). Treat it like the worker-side OOM: free one pinned spare, wait for a live
      // process to exit, retry; then fail THIS process with 137, naming the real cause.
      const s = String((e && e.message) || e);
      if (OOM_RE.test(s)) try { plan = await waitRoom(() => this._workerPlan(mod), this); } catch (_) {}
      if (!plan && OOM_RE.test(s)) noteMemCeil();
      if (!plan && OOM_RE.test(s) && !(opts && opts.forkFrom)) {   // a fork child fails fast: fork gets EAGAIN
        wasmMemPressure = true;
        for (let attempt = 1; attempt <= 3 && !plan; attempt++) {
          dropSpareAny();
          await waitForMemRoom(400 * attempt);
          post(`[host] pid ${this.pid} start OOM (host side), retry ${attempt}/3 (procs=${procs.size})\n`, 2);
          try { plan = this._workerPlan(mod); } catch (_) {}
        }
        wasmMemPressure = false;
      }
      if (!plan) { const oom = oomNote(s); this._startFailed = true; if (!(opts && opts.forkFrom)) post(`[host] pid ${this.pid} failed to start: ${s}${oom}\n`, 2); this.retire(); return oom ? 137 : 127; }
    }
    if (!plan) { post(`[host] no import signatures for ${this.modKey} (compiled without bytes)\n`, 2); return 127; }
    this._plan = plan;
    // Staging buffer for dlopen: the guest links side modules itself (it owns the
    // instance) but cannot read the VFS, and a parked thread cannot be handed a new
    // SharedArrayBuffer -- so one growable buffer is installed up front and every .so
    // travels through it. Growable SAB is Chrome 111+; fall back to a fixed 32MB.
    let bulk;
    if (spare) { bulk = spare.bulk; }
    else if (recw && recw.ctl && recw.bulk && recw.names === plan.names) { bulk = recw.bulk; }
    else {
      try { bulk = newBulk(); }
      catch (e) {   // unhandled, the program neither ran nor ended
        try { bulk = await waitRoom(newBulk, this); } catch (_) {}
        if (!bulk) { noteMemCeil(); this._startFailed = true; if (recw) try { recw.w.terminate(); } catch (_) {} if (!(opts && opts.forkFrom)) post(`[host] pid ${this.pid} failed to start: ${e.message}${oomNote(String(e.message))}\n`, 2); this.retire(); return 137; }
      }
    }
    this._bulk = bulk;
    const st = { exit: null };
    const boot0 = await this._bootProcWorker(mod, plan, bulk, spare, st, recw);
    let w = boot0.w, r = boot0.r, ctl = boot0.ctl;
    // [oom-lab] An instantiate OOM is TRANSIENT: the tab's wasm budget is exhausted
    // right now, not this binary broken. Free one pinned spare memory, wait for a
    // live process to exit, and retry on a fresh cold worker (bounded retries).
    for (const t0 = Date.now(); !r.ok && OOM_RE.test(r.error || '') && await memWait(t0, this);) {
      try { w.terminate(); } catch (_) {}
      const b = await this._bootProcWorker(mod, plan, bulk, null, st, null);
      w = b.w; r = b.r; ctl = b.ctl;
    }
    if (!r.ok && OOM_RE.test(r.error || '')) noteMemCeil();
    if (!r.ok && OOM_RE.test(r.error || '') && !(opts && opts.forkFrom)) {   // a fork child fails fast: fork gets EAGAIN
      wasmMemPressure = true;
      for (let attempt = 1; attempt <= 3 && !r.ok; attempt++) {
        try { w.terminate(); } catch (_) {}   // a failed boot worker is dead weight: it may pin a memory (WebKit frees terminated-worker memories lazily)
        dropSpareAny();
        await waitForMemRoom(400 * attempt);
        post(`[host] pid ${this.pid} start OOM, retry ${attempt}/3 (procs=${procs.size})\n`, 2);
        const b = await this._bootProcWorker(mod, plan, bulk, null, st, null);
        w = b.w; r = b.r; ctl = b.ctl;
      }
      // [oom-kill] Still exhausted and nothing freed a memory on its own (iPhone: long-lived
      // services never exit and backgrounded tabs freeze the live ones) -- every further
      // start would OOM forever. OOM-kill the youngest OTHER live process (Linux oom-killer
      // semantics: it is most likely the transient burst, not a service), then boot once more.
      if (!r.ok && procs.size > 1) {
        let victim = null;
        for (const P of procs.values()) { if (P === this || isDaemon(P)) continue; if (!victim || P.pid > victim.pid) victim = P; }
        if (!victim) for (const P of procs.values()) { if (P === this) continue; if (!victim || P.pid > victim.pid) victim = P; }
        if (victim) {
          post(`[host] OOM: killing pid ${victim.pid} to free wasm memory\n`, 2);
          try { victim.groupExit(137); } catch (_) {}
          await waitForMemRoom(600);
          try { w.terminate(); } catch (_) {}
          const b = await this._bootProcWorker(mod, plan, bulk, null, st, null);
          w = b.w; r = b.r; ctl = b.ctl;
        }
      }
      wasmMemPressure = false;
    }
    this.procWorker = w; this._ctl = ctl;
    // Start the NEXT ones warming while this process runs -- a shell or a build is the same
    // few modules over and over, so the guess is nearly always right.
    try { if (!wasmMemPressure) prepareSpare(this.modKey, plan); } catch (_) {}
    if (!r.ok) { const oom = oomNote(r.error); this._startFailed = true; if (!(opts && opts.forkFrom)) post(`[host] pid ${this.pid} failed to start: ${r.error}${oom}\n`, 2); w.terminate(); this.retire(); return oom ? 137 : 127; }
    this.memory = r.memory; this.membuf = null; this.refresh();
    if (r.globals && !pristineGlobals.has(this.modKey)) pristineGlobals.set(this.modKey, r.globals);
    if (!pristineSnap.has(this.modKey)) {
      try { pristineSnap.set(this.modKey, takePristine(this.modKey, this.memory.buffer, r.globals || pristineGlobals.get(this.modKey))); } catch (_) {}
    } else if (recw && !(opts && opts.forkFrom) && !r.restored) {
      // Reincarnated worker: wipe the previous life's memory back to the pristine image.
      try { const u8 = new Uint8Array(this.memory.buffer), snap = pristineSnap.get(this.modKey);
        const L = layoutOf(this.modKey);
        if (L) restorePages(u8, snap, L, this.memory); else { u8.set(snap); if (u8.length > snap.length) u8.fill(0, snap.length); }
        this.membuf = null; this.refresh(); } catch (_) {}
    }

    if (opts && opts.forkFrom) {
      // Copy the parent's linear memory -- this IS its stack, which is what makes fork
      // work at all. The parent is parked unwound while we do it, so the snapshot is
      // consistent. Skip a trailing run of zero pages: the child's memory is already zero
      // there.
      const pmaps = opts.forkFrom.smaps ? [...opts.forkFrom.smaps] : [];
      for (const m of pmaps) if (m.w) smPull(m.f, m.off, m.len, m);   // so that a byte of the child's that differs from the file is the child's own store
      const src = new Uint8Array(opts.forkFrom.memory.buffer);
      const was = this.memory.buffer.byteLength, need = src.length - was;   // (what is past `was` is new: zeros)
      if (need > 0) {
        try { this.memory.grow(Math.ceil(need / PAGE)); }
        catch (e) { noteMemCeil(); this._startFailed = true; try { w.terminate(); } catch (_) {} this.retire(); return 137; }   // out of memory (or address space): fork gets EAGAIN
        this.membuf = null; this.refresh();
      }
      const fc = fcpFor(this.memory, opts.forkFrom.memory), wipe = opts.forkFrom.wipe;
      if (wipe && wipe.length) {
        forkCopyPages(new Uint8Array(this.memory.buffer), src, src.length, deadBelow(this.modKey, opts.sp), wipe, fcpFor(this.memory, this.memory), fcpFor(opts.forkFrom.memory, opts.forkFrom.memory), was);
        this.wipe = wipe.slice();
      } else if (fc) fc.copy(deadBelow(this.modKey, opts.sp));
      else {
      // (32 bits at a time: byte by byte this scan was ~4 ms of a ~15 ms fork of busybox sh)
      let hw = src.length;
      const w32 = new Int32Array(src.buffer, 0, src.length >>> 2);
      for (let a = Math.floor((src.length - 1) / PAGE) * PAGE; a >= 0; a -= PAGE) {
        let nz = false; const end = Math.min(a + PAGE, src.length);
        for (let b = a >>> 2, e = end >>> 2; b < e; b++) if (w32[b]) { nz = true; break; }
        if (!nz) for (let b = (end >>> 2) << 2; b < end; b++) if (src[b]) { nz = true; break; }   // (a ragged tail)
        if (nz) break;
        hw = a;
      }
      const dst8 = new Uint8Array(this.memory.buffer);
      forkCopyPages(dst8, src, hw, deadBelow(this.modKey, opts.sp));
      }
      for (const m of pmaps) smAdd(this, m.f, m.base, m.off, m.len, m.w);   // the child has its parent's shared file maps
      if (opts.onForkReady) opts.onForkReady();
      if (this._parked) { const th = opts.thread;
        parkGo(ctl, KPARK_REWIND, [opts.asyncifyBuf, opts.sp, opts.tls, th ? (th.entry === 'wasi_thread_start' ? 1 : 2) : 0, th ? th.tid : 0, th ? th.startArg : 0]); }
      else w.postMessage({ t: 'rewind', asyncifyBuf: opts.asyncifyBuf, sp: opts.sp, tls: opts.tls, thread: opts.thread || null });
    } else {
      this.seedGrownTail();
      // argv and the pid go along, so the worker answers libc's start-up calls itself
      // (__init, __cl_get_argc / _argv_len / _copy_argv, set_tid_address): 6+ round trips to this
      // thread per process start, each one queued behind the start-up work still running here.
      const an = putArgv(this._bulk, this.argv, this.env);
      if (this._parked) parkGo(ctl, KPARK_RUN, [this._asyncTail || 0, an, this.pid]);
      else w.postMessage({ t: 'run', asyncTail: this._asyncTail || 0, argvN: an, pid: this.pid });
    }
    const res = await this._serve(w, ctl, plan, bulk, st, true, this.pid);
    for (const t of this._threads || []) { try { t.terminate(); } catch (_) {} }
    // Its other threads' serve loops end too: nothing else would wake them, and each kept this Process
    // and its memory alive for good (every threaded program that ended, 2026-12-23).
    if (this._goneRes) this._goneRes();
    if (res.replaced !== undefined) return res.replaced;   // execve: the new image owns this pid; it retires itself
    this.retire();
    return res.code;
  }

  // wasi-threads: pthread_create in the guest -> a new worker running
  // wasi_thread_start(tid, arg) on THIS process's memory, served by the same loop as the
  // main thread. The kernel (never blocked) creates it, so a main thread that parks in a
  // futex right after spawning cannot deadlock the start. Returns the tid.
  threadSpawn(startArg, entry) {
    entry = entry || 'wasi_thread_start';
    const plan = this._plan;
    const mod = modCache.get(this.modKey);
    if (!plan || !mod || !this.memory) return -1;
    // A node process's thread (worker_threads): another node worker on the same process --
    // same pid, fds and memory, its own control block -- which boots a node realm in thread
    // mode instead of calling a wasm entry, so the wasm-entry checks below do not apply.
    const isNode = NODE_STUB_RE.test(this.modKey);
    // A second instance only shares memory if the module IMPORTS it. One that defines its
    // own would get a private copy -- threads that cannot see each other -- so refuse.
    if (!plan.memory && !isNode) {
      if (!unknownSyscalls.has('threads:' + this.modKey)) { unknownSyscalls.add('threads:' + this.modKey);
        post(`[host] pid ${this.pid}: this binary defines its own memory, so threads cannot share it -> pthread_create EAGAIN (relink with --import-memory)\n`, 2); }
      return -1;
    }
    if (!isNode && !WebAssembly.Module.exports(mod).some((e) => e.name === entry)) { post(`[host] pid ${this.pid}: no ${entry} export; cannot start a thread\n`, 2); return -1; }
    if (killedGen(this) || !forkRoom(0, this)) return -1;   // being killed, or near the learned memory ceiling: pthread_create EAGAIN
    const tid = this._nextTid = (this._nextTid || 1) + 1;
    if (this.sig.masks) this.sig.masks.set(tid, this.sig.mask);   // a new thread starts with its creator's mask
    const ctl = new SharedArrayBuffer(KCTL.BYTES);
    const w = new Worker(isNode ? NODE_WORKER_URL : 'wali-proc-worker.js?v=pw17');
    w._ph = 'new';   // thread startup phase, shown in the stats list: new -> ready -> run
    w._tid = tid; w._ctl = ctl;
    if (isNode) (this._nodeThreads = this._nodeThreads || new Map()).set(tid, w);
    (this._threads = this._threads || []).push(w);
    const st = { exit: null };
    const ready = new Promise((res) => {
      w.onmessage = (ev) => { const m = ev.data;
        if (m.t === 'ready') { w._ph = 'ready'; res(m); }
        else if (m.t === 'warn') post('[host] ' + m.s + '\n', 2);
        else if (m.t === 'dl-state') this.dlState = m;
        else if (m.t === 'trap') post(`[host] thread ${tid} of pid ${this.pid}: ${m.error}\n`, 2);
        else if (m.t === 'node-thread') this.nodeThreadRoute(m, tid)
        else if (m.t === 'node-lib') nodeLibTake(m)
        else if (m.t === 'exit') { w._gotExit = true; if (w._exitSeen) w._exitSeen(); } };
    });
    w.onerror = (ev) => { post(`[host] thread ${tid} of pid ${this.pid} failed: ${ev.message || ev}\n`, 2);
                          Atomics.store(new Int32Array(ctl), 0, KCTL.DONE); Atomics.notify(new Int32Array(ctl), 0); };
    // dl: the side modules the process has dlopen()ed (its workers report them: 'dl-state'). A
    // thread's start function can live in one -- Tcl's notifier thread, started from inside
    // _tkinter.so -- and a new instance of the main module alone has no such table slot: the
    // thread never ran and its creator waited for it forever (tkinter's first update()).
    w.postMessage({ t: 'init', kto: performance.timeOrigin, mod, ctl, names: plan.names, sigs: plan.sigv, bulk: this._bulk, memory: this.memory, shm: shmMemory(plan.names), dl: this.dlState || undefined, nodeLib: isNode ? nodeLibShared : undefined });
    ready.then((r) => {
      if (!r.ok) { post(`[host] thread ${tid} of pid ${this.pid} failed to start: ${r.error}\n`, 2); return; }
      w._ph = 'run'; w.postMessage({ t: 'run', mode: 'thread', entry, tid, startArg: Number(startArg) });
      return this._serve(w, ctl, plan, this._bulk, st, false, tid);
    }).catch((e) => post(`[host] thread ${tid} of pid ${this.pid}: ${(e && e.stack) || e}\n`, 2))
      .finally(() => {
        const end = () => {
          // Its own {kind:'exit'} to the parent can still be lost (not dispatched here before
          // the worker ended); the parent's Worker would wait for 'exit' forever. Report it.
          if (isNode && !w._exitRouted && w._parentTid !== undefined) { w._exitRouted = true;
            this.nodeThreadRoute({ to: w._parentTid, data: { kind: 'exit', code: Atomics.load(new Int32Array(ctl), 3) | 0 } }, tid); }
          try { w.terminate(); } catch (_) {} const i = (this._threads || []).indexOf(w); if (i >= 0) this._threads.splice(i, 1);
          if (this._nodeThreads && this._nodeThreads.get(tid) === w) this._nodeThreads.delete(tid); };
        // A node thread reports its end to its parent in a message ({kind:'exit'}) posted just
        // before it sets DONE; terminate() drops messages not yet dispatched here, and then the
        // parent's Worker never saw 'exit' (one of ten workers hung, test-worker-console-
        // listeners). Its {t:'exit'} is its very last message: end the worker once that arrived.
        if (isNode && !w._gotExit) { const t = setTimeout(end, 1000); w._exitSeen = () => { clearTimeout(t); end(); }; }
        else end(); });
    return tid;
  }

  // worker_threads messaging between the threads of a node process: {t:'node-thread', to, data}
  // from one thread worker is handed to another (`to`: a tid; the main thread is tid 0 or the
  // pid). Through postMessage, so SharedArrayBuffers stay shared and nothing is copied twice.
  nodeThreadRoute(m, fromTid) {
    const to = m.to | 0;
    const target = (to === 0 || to === this.pid) ? this._nodeMain : (this._nodeThreads && this._nodeThreads.get(to));
    if (!target) return;
    // who started a thread, and whether its end was reported (see threadSpawn's finally)
    if (m.data && m.data.kind === 'setup' && target !== this._nodeMain) target._parentTid = fromTid === this.pid ? 0 : fromTid;
    if (m.data && m.data.kind === 'exit') { const src = this._nodeThreads && this._nodeThreads.get(fromTid); if (src) src._exitRouted = true; }
    try { target.postMessage({ t: 'node-thread', from: (fromTid === this.pid ? 0 : fromTid), data: m.data }); } catch (e) { post(`[host] node-thread message from ${fromTid} to ${to}: ${e}\n`, 2); }
    // worker.terminate() is a request the thread handles on its own loop -- one spinning in
    // JS (a microtask or timer storm, `for(;;)`) never gets to it. Node stops it regardless
    // (V8 TerminateExecution). Here: if it is still running shortly after, end its worker
    // and tell the thread that asked, as the thread itself would have (exit code 1).
    if (m.data && m.data.kind === 'terminate' && target !== this._nodeMain) {
      const back = fromTid === this.pid ? 0 : fromTid;
      setTimeout(() => {
        if (!this._nodeThreads || this._nodeThreads.get(to) !== target) return;   // it ended on its own
        this._nodeThreads.delete(to); target._exitRouted = true;
        try { target.terminate(); } catch (_) {}
        if (target._ctl) { const c = new Int32Array(target._ctl); Atomics.store(c, 0, KCTL.DONE); Atomics.notify(c, 0); }
        this.nodeThreadRoute({ to: back, data: { kind: 'exit', code: 1 } }, to);
      }, 100);
    }
  }

  // exit_group from any thread: the whole process ends with that code -- every thread
  // worker and the main worker are terminated, and the main serve loop is released.
  groupExit(code) {
    const m = this._main; if (!m) return;
    for (const t of this._threads || []) { try { t.terminate(); } catch (_) {} }
    try { m.w.terminate(); } catch (_) {}
    m.st.exit = exitByte(code);
    Atomics.store(m.i32, 0, KCTL.DONE); Atomics.notify(m.i32, 0);
    if (this._goneRes) this._goneRes();
  }

  // Serve one worker (the main thread of this process, or one of its wasi threads) until
  // it reports DONE. Returns { code } or, when the main thread exec'd a new image,
  // { replaced: <exit code of the image that took over this pid> }.
  async _serve(w, ctl, plan, bulk, st, isMain, tid) {
    const rec = { P: this, tid: isMain ? this.pid : tid, f64: new Float64Array(ctl) };
    cpuLive.add(rec);
    try { return await this._serveLoop(w, ctl, plan, bulk, st, isMain, tid); }
    finally { cpuLive.delete(rec); const c = cpuOfRec(rec); this.cpuMs = (this.cpuMs || 0) + c; cpuDoneMs += c; if (!isMain) this.cpuThrMs = (this.cpuThrMs || 0) + c;
      if (this._fxCtls) for (const x of this._fxCtls) if (x.buffer === ctl) this._fxCtls.delete(x); }
  }
  async _serveLoop(w, ctl, plan, bulk, st, isMain, tid) {
    const { names, parms, handlers } = plan;
    const I64 = 0x7e;
    const i32 = new Int32Array(ctl), i64 = new BigInt64Array(ctl);
    Atomics.store(i32, FX_ADDR, 0); Atomics.store(i32, FX_KICK, 0); Atomics.store(i32, FX_SHM, this.shmAt.size ? 1 : 0);
    (this._fxCtls || (this._fxCtls = new Set())).add(i32);
    const reply = (v) => { i64[KCTL.RET >> 3] = v; Atomics.store(i32, 0, KCTL.REPLY); Atomics.notify(i32, 0); };
    if (isMain) this._main = { w, i32, st };   // so a thread's exit_group can end the process (groupExit)
    // Resolved by groupExit: every serve loop of this process (main and threads) races its
    // waits against it, because the main thread may be parked in a syscall that the dead
    // thread was going to complete -- CPython's main waiting on the GIL futex while the
    // thread that held it called os._exit -- and would otherwise never see DONE.
    const gone = this._gone || (this._gone = new Promise((res) => { this._goneRes = res; }));
    // orGone(p): p, or undefined once the process is gone. Not Promise.race([p, gone]): each race left 312
    // bytes on 'gone' for as long as the process lived (Chromium's start: hundreds of MB; 2026-12-30).
    let exited = false; const cuts = new Set(); gone.then(() => { exited = true; for (const c of cuts) c(); });
    const orGone = (p) => new Promise((res, rej) => { if (exited) return res(); cuts.add(res);
      p.then((v) => { cuts.delete(res); res(v); }, (e) => { cuts.delete(res); rej(e); }); });

    // One request, served. Lifted out of the loop because a signal handler runs
    // INSIDE the guest and makes its own syscalls, so the nested loop in callGuest
    // has to serve them with exactly this code.
    const dieWith = (e) => {
      // An exit (exit/exit_group/__proc_exit). They used to unwind the GUEST's stack when the instance
      // lives here. It does not any more, so the guest would take the return
      // value and keep running. Answer with DIE and let its stub throw.
      // From a THREAD, exit_group (os._exit, exit(), a fatal error) used to end only
      // that thread's worker while the main thread kept running.
      if (!isMain && e.group) this.groupExit(e.code);
      st.exit = exitByte(e.code);
      // (a guest that exited inside a signal handler may be finished already: its DONE must stay)
      const s0 = Atomics.load(i32, 0);
      if (s0 !== KCTL.DONE && s0 !== KCTL.DIE) {
        Atomics.store(i32, 3, st.exit | 0);
        Atomics.store(i32, 0, KCTL.DIE);
        Atomics.notify(i32, 0);
      }
      // DIE asks the guest to unwind; a JS guest (node) turns it into an exception that
      // its own code can catch and swallow, then makes its next syscall as if alive --
      // `timeout`'s SIGTERM, even kill -9, then never ended it. An exit does not need the
      // process's cooperation on Linux: if it is not gone shortly, end it from here.
      // (one shared timer for all of them: a setTimeout per exit was ~0.05 ms of every process)
      if (isMain) { const code = e.code; exitGuard(() => {
        if (!exited && procs.get(this.pid) === this && Atomics.load(i32, 0) !== KCTL.DONE) this.groupExit(code);
      }); }
    };
    const serveReq = async () => {
      kReqs++; kSerial++;
      const idx = Atomics.load(i32, 1), argc = Atomics.load(i32, 2);
      const pk = parms[idx];
      const args = [];
      for (let k = 0; k < argc; k++) {
        const raw = i64[(KCTL.ARGS >> 3) + k];
        args.push(pk[k] === I64 ? raw : Number(raw));
      }
      let ret = 0n;
      try {
        // Deliver anything pending BEFORE the call (predeliver's job). It has to be the async twin here: the sync one
        // cannot re-enter the guest, and with it disabled a SIGPIPE queued by write()
        // was simply never delivered -- `yes` kept writing to a pipe with no reader
        // forever, so the pipeline printed the right answer and then hung.
        if (this.sig.intr.size) this.sig.intr.delete(tid);   // came while it was in no call: nothing to interrupt
        this.curTid = tid;      // before predeliver: a fatal signal parks the CHILD only if the window check sees the right thread
        if (isMain) {
          this.sigDelivered = false;
          const dv0 = this.sig.pending.size ? await this.predeliverAsync() : null;
          if (dv0 !== null) { reply((typeof dv0 === 'bigint') ? dv0 : BigInt(Math.trunc(Number(dv0) || 0))); return; }
        }
        const nm = names[idx];
        const sysname = nm.startsWith('wali.SYS_') ? nm.slice(9) : null;
        let v;
        this.curTid = tid;      // which thread of this process is calling (gettid, set_tid_address)
        if (nm === 'wasi_snapshot_preview1.fd_read') { await this.waitReadable(args[0]); this.curTid = tid; }   // WASI's blocking read
        if (sysname && isBlocking(sysname, args)) {
          // A blocking syscall must NOT run inline on this thread: sysAsync is the
          // promise-based twin; awaiting it keeps the event loop free, which is the
          // whole point of running guests on their own threads.
          if (this.shmAt.size) this.syncShm();   // SysV shm, as _sysHandler does for the other calls
          const margs = args.map((x) => (typeof x === 'bigint' && sysname !== 'mmap') ? i64arg(x) : x);
          if (STRACE) stracePost(`[strace ${this.pid}${tid && tid !== this.pid ? '.' + tid : ''}] ${sysname}(${margs.join(', ')}) ...\n`, 2);   // entry of a blocking call: a hang shows who is parked where
          // (a thread_kill came since its thread last looked: the call would sleep through it)
          const bits = this.guestBits && sysname !== 'execve' && sysname !== 'connect' && this.guestBits.get(tid), w32 = bits && new Int32Array(this.memory.buffer);
          const tk = performance.now(), pr = w32 && (Atomics.load(w32, bits >>> 2) || Atomics.load(w32, (bits >>> 2) + 1)) ? err(E.INTR) : S_await(this, sysname, margs);   // (its synchronous part counts as kernel load)
          { const dk = performance.now() - tk; kBusyMs += dk; this.sysMs = (this.sysMs || 0) + dk; }
          if (kHeld.size) heldWake(tid);   // this thread may wait now: its pipe's reader goes on
          v = await pr;
          if (this.shmAt.size && !exited) this.syncShm();   // what the others wrote while it waited
          this.curTid = tid;    // another thread's syscall may have been served meanwhile (inChild/fds key on it)
        } else if ((sysname === 'exit_group' || sysname === 'exit') && !this.inChild()) {
          // the process exit, without throwing ExitError up through sys0: that throw was the
          // hottest line of sys0 in a spawn loop (2026-12-14). Same handling as the catch below.
          const c = args[0]; return dieWith(new ExitError(typeof c === 'bigint' ? i64arg(c) : c, sysname === 'exit_group'));
        } else {
          const h = handlers[idx] || (nm.startsWith('wali.SYS_') ? (handlers[idx] = this._sysHandler(nm.slice(9))) : null);
          if (!h) throw new Error('no handler for ' + nm);
          const tk = performance.now();
          try { v = h(...args); } finally { const dk = performance.now() - tk; kBusyMs += dk; this.sysMs = (this.sysMs || 0) + dk; }
          if (v && typeof v.then === 'function') { v = await v; this.curTid = tid; }   // a FUSE syscall: the process waits, this thread does not
        }
        ret = (typeof v === 'bigint') ? v : BigInt(Math.trunc(Number(v) || 0));
      } catch (e0) {
        const e = unwrapJS(e0);
        if (e instanceof ExitError) return dieWith(e);
        post(`[host] pid ${this.pid} syscall ${names[idx]}: ${e.stack || e}\n`, 2); ret = -1n;
      }
      if (STRACE) stracePost(`[strace ${this.pid}${tid && tid !== this.pid ? '.' + tid : ''}${this.inChild() ? '>' + this.childStack[this.childStack.length - 1].pid : ''}] ${names[idx].replace(/^wali\.SYS_/, '')}(${args.map(String).join(', ')}) = ${ret}\n`, 2);
      reply(ret);
    };

    if (isMain) {
      // Run a signal handler in the guest and wait for it to come back. The instance
      // (and its indirect function table) lives in the worker, so the handler runs
      // there, at the point the guest made the syscall that is delivering it; its
      // own syscalls come back here as ordinary requests, hence the nested loop.
      this.callGuest = async (ptr, sig) => {
        Atomics.store(i32, 4, ptr | 0);
        Atomics.store(i32, 5, sig | 0);
        Atomics.store(i32, 0, KCTL.SIGNAL);
        Atomics.notify(i32, 0);
        for (;;) {
          const st2 = Atomics.load(i32, 0);
          if (st2 === KCTL.SIGDONE) return;
          // The handler exited instead of returning (see the ST_DIE note in
          // wali-proc-worker.js). Raise it as the exit it is, so the process dies the
          // ordinary way -- reaped, parent woken -- rather than looking like a handler
          // that came back to a guest which is in fact already unwinding.
          // DONE: it has finished unwinding since we answered its exit. Taken for a return, the
          // interrupted call started again and waited for ever (a ping without answers prints its
          // statistics and exits in its SIGALRM handler: about 1 in 5 never ended, 2026-12-31).
          if (st2 === KCTL.DIE || st2 === KCTL.DONE) throw new ExitError(st.exit !== null ? st.exit : exitByte(Atomics.load(i32, 3)), true);
          if (st2 === KCTL.REQ) { await serveReq(); continue; }
          const q2 = Atomics.waitAsync(i32, 0, st2);
          if (q2.async) await q2.value; else await yieldNow();
        }
      };
    }

    // Serve until the guest reports it is finished. waitAsync keeps this thread's event
    // loop alive, which is the whole point: postMessage, timers and other processes'
    // replies all still get through while this one is parked.
    let justServed = false;
    const fastK = plan.fastK || (plan.fastK = new Int8Array(names.length));
    let fastRun = 0;
    // The common syscall, served at once (by this loop, or by the shared poller kPoll while this
    // loop waits): serveReq is an async function raced against 'gone', so every call paid two
    // promises and a microtask turn -- most of a ~3 us round trip (dd bs=1: 3.0 us per syscall here,
    // 0.1 natively; 2026-12-14). Same steps as serveReq's non-blocking branch.
    // 0: not one of those (serveReq takes it); 1: answered; 2: an exit, dieWith ran; else the
    // handler's promise (a FUSE file): fastPending awaits it.
    const tryFast = () => {
      if (STRACE) return 0;
      const idx = Atomics.load(i32, 1);
      let k = fastK[idx]; if (k === 0) k = fastK[idx] = fastKind(names[idx]);
      if (k <= 0 || (isMain && this.sig.pending.size)) return 0;
      this.curTid = tid;
      // (an i32 parameter is the low word of its sign-extended slot: read as such, no BigInt made)
      const argc = Atomics.load(i32, 2), pk = parms[idx], b = KCTL.ARGS >> 3, b32 = KCTL.ARGS >> 2, args = new Array(argc);
      // An i64 one as the Number _sysHandler would make of it (i64arg), from its two words. mmap's stay BigInt.
      for (let j = 0; j < argc; j++) {
        if (pk[j] !== I64) { args[j] = i32[b32 + 2 * j]; continue; }
        if (k === 5) { args[j] = i64[b + j]; continue; }
        const lo = i32[b32 + 2 * j], v = i32[b32 + 2 * j + 1] * 4294967296 + (lo >>> 0);
        args[j] = Number.isSafeInteger(v) ? v : lo;
      }
      if (!(k === 1 || k === 5 || (k === 2 ? readNoWait(this.fds.get(args[0])) : !lockWaits(names[idx].slice(9), args)))) return 0;
      kReqs++;
      if (isMain) this.sigDelivered = false;
      let ret;
      try {
        const h = handlers[idx] || (handlers[idx] = this._sysHandler(names[idx].slice(9)));
        // (handler time sampled, one call in 8 counted 8 times: two clock reads per call were ~13% of
        //  the kernel thread under dd bs=1; system time is tick-sampled on Linux too)
        let v;
        if ((++kTimeTick & 7) !== 0) v = h(...args);
        else { const tk = performance.now();
          try { v = h(...args); } finally { const dk = (performance.now() - tk) * 8; kBusyMs += dk; this.sysMs = (this.sysMs || 0) + dk; } }
        if (v && typeof v.then === 'function') { v.__idx = idx; return v; }
        ret = (typeof v === 'bigint') ? v : BigInt(Math.trunc(Number(v) || 0));
      } catch (e0) {
        const e = unwrapJS(e0);
        if (e instanceof ExitError) { dieWith(e); return 2; }
        post(`[host] pid ${this.pid} syscall ${names[idx]}: ${e.stack || e}\n`, 2); ret = -1n;
      }
      reply(ret); return 1;
    };
    // The rest of a tryFast whose handler returned a promise: its value, as reply() wants it, or
    // null when nothing is left to reply (exit: dieWith ran; or the process is gone).
    const fastPending = async (pr) => {
      const idx = pr.__idx;
      try {
        const v = await orGone(pr); if (exited) return null; this.curTid = tid;
        return (typeof v === 'bigint') ? v : BigInt(Math.trunc(Number(v) || 0));
      } catch (e0) {
        const e = unwrapJS(e0);
        if (e instanceof ExitError) { dieWith(e); return null; }
        post(`[host] pid ${this.pid} syscall ${names[idx]}: ${e.stack || e}\n`, 2); return -1n;
      }
    };
    for (;;) {
      const state = Atomics.load(i32, 0);
      // The common syscall, served right here: serveReq is an async function raced against
      // 'gone', so every call paid two promises and a microtask turn -- most of a ~3 us round trip
      // (dd bs=1: 3.0 us per syscall here, 0.1 natively; 2026-12-14). Same steps as serveReq's
      // non-blocking branch. A microtask turn every 16 calls still lets other processes' resolved
      // waits (a pipe reader this write just woke) run as before.
      if (state === KCTL.REQ) kSerial++;
      if (state === KCTL.REQ && (++fastRun & 15)) {
        const r = tryFast();
        if (r === 1 || r === 2) { justServed = true; continue; }
        if (r) { const ret = await fastPending(r); if (exited) break; if (ret !== null) reply(ret); justServed = true; continue; }
      }
      if (state === KCTL.DONE) break;
      if (state === KCTL.FORKED) {
        // The guest has unwound and wants a child. Build it, boot its worker and copy the
        // snapshot BEFORE replying -- the parent must not resume until the copy is taken.
        // From ANY thread: git starts its filters, parallel-checkout workers and other async
        // helpers from a pthread, which forks and execs. That fork's unwind used to end the
        // thread silently (only the main thread had the handshake) and the main thread then
        // waited forever on the pipe the helper should have fed -- every clean/smudge filter
        // (git-lfs too) hung. The child, like on Linux, is a copy of just the calling thread;
        // it rewinds through that thread's entry instead of _start (proc worker driveThread).
        if (!isMain) this.curTid = tid;   // the child inherits THIS thread's signal mask
        let parentBytes = 0; try { parentBytes = this.memory.buffer.byteLength; } catch (_) {}
        if (!await forkGate(parentBytes, this)) { reply(BigInt(-E.AGAIN)); continue; }
        if (!isMain) this.curTid = tid;   // (other threads ran while it waited)   // being killed, or near the learned memory ceiling
        const childPid = allocPid();
        const child = this.spawnForkChildMeta(childPid);
        const buf = Number(i64[KCTL.RET >> 3]);
        const sp = Number(i64[KCTL.ARGS >> 3]), tls = Number(i64[(KCTL.ARGS >> 3) + 1]);   // parent's stack pointer / TLS base (-1: not exported)
        const tEntry = Number(i64[(KCTL.ARGS >> 3) + 2]);   // 0: main (_start); 1 wasi_thread_start; 2 __wasm_thread_start_libc
        const thread = tEntry > 0 ? { entry: tEntry === 1 ? 'wasi_thread_start' : '__wasm_thread_start_libc',
          tid: Number(i64[(KCTL.ARGS >> 3) + 3]), startArg: Number(i64[(KCTL.ARGS >> 3) + 4]) } : null;
        let started;
        const boot = new Promise((res) => { started = res; });
        const task = child.runInWorker({ forkFrom: this, asyncifyBuf: buf, sp, tls, thread, onForkReady: started })
          .then((code) => {
            if (child._startFailed) { releaseFds(child.fds); this.childTasks.delete(childPid); return code; }   // never ran: fork answered EAGAIN
            this.reaped.set(childPid, code);
            if (STRACE) stracePost(`[strace ${childPid}] exited ${code} (fork child of ${this.pid})\n`, 2);
            releaseFds(child.fds);
            this.childTasks.delete(childPid);
            postSignal(this, SIG.CHLD); wakeWaiters(this);
            return code;
          });
        inflight.add(task); task.finally(() => inflight.delete(task));
        this.childTasks.set(childPid, task);
        await Promise.race([boot, task]);
        reply(BigInt(child._startFailed ? -E.AGAIN : childPid));
        continue;
      }
      if (state === KCTL.REQ && names[Atomics.load(i32, 1)] === '@.dlbytes') {
        // Resolve the .so the way dlopen used to, and copy it into the staging buffer.
        let n = -1;
        try {
          const p = this.follow(this.atPath(-100, this.cstr(Number(i64[KCTL.ARGS >> 3]))));
          opfsFault(p);
          const f = files.get(p);
          if (f) {
            const bytes = fileRead(f, 0, f.size);
            const mis = abiMismatch(this, bytes, p); if (mis) { post('[host] dlopen: ' + mis + '\n', 2); reply(-2n); continue; }
            if (bulk.byteLength < bytes.length) {
              if (bulk.grow) bulk.grow(Math.min(bulk.maxByteLength, Math.ceil(bytes.length / 65536) * 65536));
              else throw new Error('.so larger than the staging buffer');
            }
            if (bulk.byteLength < bytes.length) throw new Error('.so does not fit the staging buffer');
            new Uint8Array(bulk).set(bytes);
            n = bytes.length;
          }
        } catch (e) { post('[host] dlbytes: ' + ((e && e.message) || e) + '\n', 2); n = -1; }
        reply(BigInt(n));
        continue;
      }
      // posix_spawn(pathPtr, argvPtr, envpPtr, fdmapPtr, fdmapLen) -> pid | -errno
      // fdmapLen pairs of int32 [childFd, parentFd]; parentFd < 0 closes childFd.
      // fdmapLen's HIGH 16 bits are flags (bit 0: setsid). They ride on an argument every
      // caller already passes: a 6th one would read a stale slot for the old 5-arg callers.
      // Unlike execve this starts a NEW pid and leaves the caller running, so the
      // existing wait4/SIGCHLD machinery reaps it with no change.
      if (state === KCTL.REQ && names[Atomics.load(i32, 1)] === 'wali.SYS_posix_spawn') {
        this.curTid = tid;
        const b = KCTL.ARGS >> 3;
        const a0 = Number(i64[b]), a1 = Number(i64[b + 1]), a2 = Number(i64[b + 2]),
              a3 = Number(i64[b + 3]), a4 = Number(i64[b + 4]);
        let path = '', av = [], ev = null; const spec = [];
        try {
          path = this.cstr(a0); av = this.rPtrArray(a1);
          ev = a2 ? this.rEnvArray(a2) : null;
          for (let k = 0; k < (a4 & 0xffff); k++) spec.push([this.r32(a3 + k * 8), this.r32(a3 + k * 8 + 4)]);
        } catch (_) { reply(BigInt(-E.INVAL)); continue; }
        const target = await resolveExec(path, av, this.cwd.p, this.modKey, 0);
        // The await let other threads run and they move curTid, which is what fds keys
        // on (see the execve handler for what that cost the last time).
        this.curTid = tid;
        if (!target || target.eacces || target.enoexec) { reply(BigInt(-execErrno(target))); continue; }
        let childFds;
        try { childFds = spawnFdTable(this.fds, spec); }
        catch (e) { reply(BigInt(-(e && e.badf ? E.BADF : E.INVAL))); continue; }
        const roomy = await forkGate(0, this); this.curTid = tid;
        if (!roomy) { releaseFds(childFds); reply(BigInt(-E.AGAIN)); continue; }   // being killed, or near the learned memory ceiling
        const proc = new Process(target.key, target.argv, target.x86 ? x86Env(ev || this.env) : ev || this.env, childFds, this.cwd.p);
        if (this.cred) proc.cred = credExec(this.cred);
        proc.umask = this.umask;   // POSIX: inherited (every child started with 022: git's shared-repo dirs came out 755 under umask 002)
        proc.ppid = this.pid; proc.pgid = this.pgid; proc.sid = this.sid; proc.gen = this.gen; proc.runId = this.runId;
        if (a4 >>> 16 & 1) { proc.pgid = proc.pid; proc.sid = proc.pid; }   // POSIX_SPAWN_SETSID
        const childPid = proc.pid;
        if (STRACE) stracePost(`[strace ${this.pid}] posix_spawn(${JSON.stringify(path)}) = ${childPid}
`, 2);
        const task = Promise.resolve(proc.run()).then((code) => {
          this.reaped.set(childPid, code === null ? 127 : code);
          releaseFds(childFds);
          this.childTasks.delete(childPid);
          postSignal(this, SIG.CHLD); wakeWaiters(this);
          return code;
        });
        inflight.add(task); task.finally(() => inflight.delete(task));
        this.childTasks.set(childPid, task);
        reply(BigInt(childPid));
        continue;
      }
      if (state === KCTL.REQ && names[Atomics.load(i32, 1)] === 'wali.SYS_execve') {
        this.curTid = tid;
        // A thread may fork+exec (the child branch runs on IT): served here like the main
        // thread's. A thread replacing the whole image is not supported.
        if (!isMain && !this.inChild()) { post('[host] pid ' + this.pid + ': execve from a thread outside fork() is not supported (ENOSYS)\n', 2); reply(BigInt(-E.NOSYS)); continue; }
        // execve replaces this process's image. The image is a wasm instance living in
        // the worker, so "replace" means: start the new one on a fresh worker under the
        // SAME pid, and tell this worker to stop. Resolve (and fetch/compile) FIRST, so a
        // missing program is an ordinary ENOENT to the guest rather than a dead process.
        const a0 = Number(i64[KCTL.ARGS >> 3]), a1 = Number(i64[(KCTL.ARGS >> 3) + 1]), a2 = Number(i64[(KCTL.ARGS >> 3) + 2]);
        this.curTid = tid;
        let path = '', av = [], ev = [];
        try { path = this.cstr(a0); av = this.rPtrArray(a1); ev = a2 ? this.rEnvArray(a2) : []; } catch (_) {}
        if (STRACE) stracePost(`[strace ${this.pid}${this.inChild() ? '>' + this.childStack[this.childStack.length - 1].pid : ''}] execve(${JSON.stringify(path)}) ...\n`, 2);
        const target = await resolveExec(path, av, this.cwd.p, this.modKey, 0);
        // The await above let other threads' syscalls run, and they move curTid -- which is
        // what inChild()/fds key on. Put this thread back before deciding WHOSE execve this
        // is: with a sideband thread busy during index-pack's spawn, the vfork child's exec
        // was taken for the parent's and git fetch turned into index-pack.
        this.curTid = tid;
        if (!target || target.eacces || target.enoexec) { reply(BigInt(-execErrno(target))); continue; }
        const fdsnap = execDropCloexec(this.fds);
        if (this.inChild()) {
          // vfork protocol (see sys 'fork'): the guest is in the child branch, so this
          // execve is the CHILD's. Start it on its own worker under the pid fork()
          // reported, hand the parent its state back and answer CHILD_DONE so the libc
          // wrapper longjmps to the fork site.
          const ctx = this.childStack[this.childStack.length - 1];
          const childPid = ctx.pid;
          const ccwd = this.cwd.p;   // the child's cwd: read it before the pop puts the parent's view back
          this.childStack.pop(); this.unVfork(ctx);
          const task = Promise.resolve(startProcess(target, ev, fdsnap, ccwd, this.cred, childPid, this.umask)).then((code) => {
            this.reaped.set(childPid, code === null ? 127 : code);
            releaseFds(fdsnap);
            this.childTasks.delete(childPid);
            postSignal(this, SIG.CHLD); wakeWaiters(this);
            return code;
          });
          const cp = procs.get(childPid); if (cp) { cp.ppid = this.pid; cp.pgid = ctx.pgid; cp.sid = ctx.sid; }
          inflight.add(task); task.finally(() => inflight.delete(task));
          this.childTasks.set(childPid, task);
          reply(CHILD_DONE);
          continue;
        }
        smGone(this);
        Atomics.store(i32, 3, 0);
        Atomics.store(i32, 0, KCTL.DIE);
        Atomics.notify(i32, 0);
        // Reuse this worker instead of terminating it. DIE unwinds the guest out of its hostCall
        // and the worker posts 'exit' (st.exitSelf) within a fraction of a millisecond; then it is
        // as idle as one whose guest exited, so it goes to the recycle pool -- BEFORE the new image
        // starts, so that image (or the next fork) can take it instead of booting a new worker.
        // Terminating it here meant every fork+exec used up two pooled workers: when busybox
        // had one spare, so the exec waited ~10 ms for a cold Worker + instantiate
        // (2026-12-06, 'busybox true' x200, kernel timeline).
        // Wait for that only when the new image would otherwise boot a worker cold; with a pooled
        // one ready, start the image now and pool this worker when its 'exit' lands (~1 ms later).
        const memW = this.memory, keyW = this.modKey, bulkW = this._bulk;
        const recycleW = (ok) => { st.onExit = null;
          if (ok && !st.trap && !st.dl && !(this._threads && this._threads.length) && memW) offerRecycled(keyW, w, memW, bulkW);
          else { try { w.terminate(); } catch (_) {} } };
        const exitW = st.exitSelf ? Promise.resolve(true) : new Promise((res) => { const t = setTimeout(() => res(false), 100); st.onExit = () => { clearTimeout(t); res(true); }; });
        const pooled = (recycled.get(target.key) || []).length + (spares.get(target.key) || []).length;
        if (pooled) exitW.then(recycleW); else recycleW(await exitW);
        const code = await startProcess(target, ev, fdsnap, this.cwd.p, this.cred, this.pid, this.umask);
        // NOT retire(): the new image owns this pid now, and retire() does
        // procs.delete(this.pid) -- which would delete the process that just replaced us
        // and leave the parent's wait4 with nothing to reap.
        return { replaced: exitByte(code === null ? 127 : code) };
      }
      if (state === KCTL.REQ) { await orGone(serveReq()); if (exited) break; justServed = true; continue; }
      // Poll before parking. A guest busy with syscalls sends its next request a few
      // microseconds after our reply, but waitAsync only resumes this loop on a later turn
      // of the event loop: profiled under busybox awk (a flush per printed line), the guest
      // sat 90% in hostCall waiting while this thread was 74% idle. Only right after serving
      // a request, and only for KSPIN_MS, so a quiet process costs the other processes at
      // most that once before we park as before.
      if (justServed) {
        justServed = false;
        // After an exit answered with DIE, wait here for the worker to unwind and store DONE
        // (tens of us): parked in waitAsync, this loop saw it only on a later event-loop turn,
        // ~0.6 ms of every process exit before its parent's wait4 could return (2026-12-14).
        const t0 = performance.now(); let s2 = Atomics.load(i32, 0);
        const lim = s2 === KCTL.DIE ? KDIE_SPIN_MS : KSPIN_MS;
        while (((s2 = Atomics.load(i32, 0)) === KCTL.IDLE || s2 === KCTL.REPLY || s2 === KCTL.DIE) && performance.now() - t0 < lim) {}
        if (s2 === KCTL.REQ || s2 === KCTL.DONE || s2 === KCTL.FORKED) continue;
      }
      // (the state as it is now: with the one read before the spin, a program that took its reply meanwhile
      //  counted as a change, and this loop left for a turn of the event loop: up to 1 ms, 2026-12-29)
      const now = Atomics.load(i32, 0); if (now === KCTL.REQ || now === KCTL.DONE || now === KCTL.FORKED) continue;
      const kw = kWait(i32, now, tryFast);   // (the shared poller, then waitAsync: see KPOLL_IDLE_MS)
      if (!kw) continue;
      await orGone(kw.p);
      if (exited) { kDrop(kw); break; }
      if (kw && kw.served) {   // the poller answered with tryFast: an exit (2) or a pending handler (a promise) is ours to finish
        if (kw.served !== 2) { const ret = await fastPending(kw.served); if (exited) break; if (ret !== null) reply(ret); }
        justServed = true; continue;
      }
    }
    const code = st.exit !== null ? st.exit : (Atomics.load(i32, 3) | 0);
    // wali-musl uses codes ABOVE 255 for startup failures precisely so they can be told apart
    // from a real main() status (init_env.h: WALI_STARTUP_FAIL 257 .. WALI_ENV_MALLOC_FAIL 261).
    // Masking to a byte threw that distinction away: ENV_READ_FAIL 259 became a baffling silent
    // "exit 3". Say what actually happened.
    if (code > 255 && code < SIGEXIT) {
      const WALI_FAIL = { 257: 'startup failed', 258: 'cleanup failed', 259: 'could not read its environment file',
                          260: 'could not get its environment filename', 261: 'out of memory building its environment' };
      post(`[host] pid ${this.pid} died before main: ${WALI_FAIL[code] || 'wali startup code ' + code}\n`, 2);
    }
    if (isMain) smGone(this);   // before this memory can be another process's
    try { w.__waliMemBytes = this.memory ? this.memory.buffer.byteLength : 0; } catch (_) {}
    // Only a MAIN worker whose guest posted its own 'exit' is idle and reusable. One ended from
    // outside -- groupExit (killall at a tool deadline, the OOM killer, a thread's exit_group)
    // -- is already terminated, or may still sit in Atomics.wait: reused, the next process of
    // this module never got 'ready' and hung until its own deadline.
    if (isMain && st.exitSelf && !st.trap && !st.dl && !(this._threads && this._threads.length) && code >= 0 && code < 256) { deadWhy.eNow = (deadWhy.eNow || 0) + 1; offerRecycled(this.modKey, w, this.memory, this._bulk); }
    // A node THREAD posts its exit report to its parent just before DONE; terminate() here
    // dropped it whenever it was not dispatched yet, and the parent's Worker never fired
    // 'exit'. threadSpawn ends that worker once its last message ({t:'exit'}) has arrived.
    // THE EXIT MESSAGE IS ONE TASK BEHIND (2026-12-12). A worker stores DONE and then posts 'exit'; this
    // loop wakes on DONE first, so st.exitSelf was still false and the worker was terminated instead
    // of pooled -- for every process that exited while this loop was parked (a shell loop: all of
    // them), each costing a new worker and a memory left to cool. Its worker and memory are pooled
    // when the message lands; one that never says so (killed while running) ends as before.
    else if (isMain && !exited && !st.trap && !st.dl && !(this._threads && this._threads.length) && code >= 0 && code < 256 && !NODE_STUB_RE.test(this.modKey)) {
      const memW = this.memory, keyW = this.modKey, bulkW = this._bulk;
      const t = setTimeout(() => { st.onExit = null; deadWhy.eTimeout = (deadWhy.eTimeout || 0) + 1; try { w.terminate(); } catch (_) {} keepDeadMem(keyW, memW, true); }, 100);
      st.onExit = () => { clearTimeout(t); st.onExit = null;
        if (!st.trap && !st.dl) { st.exitLate = true; deadWhy.eLate = (deadWhy.eLate || 0) + 1; offerRecycled(keyW, w, memW, bulkW); } else { try { w.terminate(); } catch (_) {} keepDeadMem(keyW, memW, true); } };
    }
    else if (isMain || !NODE_STUB_RE.test(this.modKey)) { try { w.terminate(); } catch (_) {} { const k = "eKill" + (exited ? "G" : "") + (st.exit !== null ? "X" : "") + (st.trap ? "T" : "") + (isMain ? "" : "t"); deadWhy[k] = (deadWhy[k] || 0) + 1; }
      if (isMain && !st.dl && !(this._threads && this._threads.length)) keepDeadMem(this.modKey, this.memory, true); }
    return { code: exitByte(code) };
  }

  run() { return this.runInWorker(); }

  // A fork child's Process, without the instance: the child's module is
  // instantiated on ITS thread and the memory copy happens in runInWorker.
  spawnForkChildMeta(childPid) {
    const child = new Process(this.modKey, this.argv, this.env, new Map(), this.cwd.p);
    procs.delete(child.pid);
    child.gen = this.gen; child.runId = this.runId;
    child.pid = childPid; child.pgid = this.pgid; child.sid = this.sid; child.ppid = this.pid; child.cred = { ...this.cred }; child.umask = this.umask;
    for (const [b, at] of this.shmAt) child.shmAt.set(b, { seg: at.seg, shadow: at.shadow.slice() });
    if (this.live) { child.live = new Map(this.live); for (const g of child.live.keys()) g.procs++; }
    procs.set(childPid, child);
    child.fds = new Map([...this.fds].map(([k, v]) => { v.shared = true; return [k, { ...v }]; }));
    for (const v of child.fds.values()) child.bumpFifo(v);
    child.heapBrk = this.heapBrk; child.ctty = this.ctty; child.ilp32 = this.ilp32; child.lp64 = this.lp64; child.comm = this.comm;   // fork keeps the task name; execve resets it
    child.nextFd = this.nextFd; child.umask = this.umask;
    child.sig.handlers = new Map(this.sig.handlers); child.sig.mask = this.sig.mask;
    return child;
  }

}

let lazyTars = {};                 // moduleKey -> [[tarUrl, mountPrefix], ...] (loaded once, on first exec)
let mmapPool = true;               // recycle munmap'd anon regions; run-message `noMmapPool` disables (A/B only)
const lazyTarsDone = new Set();
const lazyTarsBusy = new Map();     // moduleKey -> the companion mount in flight
// lazily fetch+compile a manifest URL on first use, plus any companion tar the
// program needs (e.g. python.wasm -> pylib.tar.gz at /py). Returns whether the
// key is (now) compiled. VFS keys are compiled at resolve time.
async function ensureModule(key) {
  modTouch(key);
  if (!key || key.startsWith('vfs:')) return !!modCache.has(key);
  if (!modCache.has(key)) {
    try {
      const t0 = performance.now();
      // Fetch bytes (not compileStreaming) so we can parse a shared env.memory import
      // (wasi-threads binaries like rustc.wasm) and record its limits for the memory the kernel creates.
      // The host hears of it, to say so when the download takes a while.
      self.postMessage({ t: 'program-load', key, on: true });
      try {
        const resp = await fetchArt(key);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);   // not the error text compiled as wasm
        let buf = new Uint8Array(await resp.arrayBuffer());
        if (buf[0] === 0x1f && buf[1] === 0x8b) buf = new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());   // a .wasm.gz
        compileGuest(key, buf);
      } finally { self.postMessage({ t: 'program-load', key, on: false }); }
      post(`[host] loaded ${key} (${(performance.now() - t0).toFixed(0)}ms)\n`, 2);
    } catch (e) { post(`[host] failed to load ${key}: ${e.message || e}\n`, 2); return false; }
  }
  // companion data (python's stdlib at /py, etc.). Marked done only once every tar is in: it
  // used to be marked BEFORE mounting, so a mount that failed or was cut short (a `timeout 30
  // python3` killed during the first, slow pylib mount on a loaded PC) left /py empty and
  // every later python3 in that kernel died "No module named 'encodings'" (lean A/B co2vol,
  // 2026-11-10: 80 failed runs). A failed mount is retried by the next exec; concurrent
  // execs share the one mount in flight.
  if (lazyTars[key] && !lazyTarsDone.has(key)) {
    let p = lazyTarsBusy.get(key);
    if (!p) {
      p = (async () => {
        let ok = true;
        for (const [url, prefix] of lazyTars[key]) { try { await loadTar(url, prefix); } catch (e) { ok = false; post(`[host] companion ${url} failed: ${e.message || e}\n`, 2); } }
        if (ok) lazyTarsDone.add(key);
        lazyTarsBusy.delete(key);
        return ok;
      })();
      lazyTarsBusy.set(key, p);
    }
    await p;
  }
  return true;
}

// Resolve a program name to a module key WITHOUT requiring it compiled yet â€” the
// async exec path calls ensureModule() on the result. VFS binaries are compiled
// here (bytes are local). Returns the key, or null if unresolvable.
function resolveExecKey(p, cwd, selfKey) {
  let key = resolveModuleKey(p, selfKey);   // manifest URL (maybe uncompiled) or null
  if (!key) {
    // not in the manifest â€” maybe it's a wasm binary sitting in the VFS
    // (e.g. one microcc just emitted, or a file under the OPFS mount).
    const vp = p.startsWith('/') ? norm(p, '/') : norm(p, cwd);
    opfsFault(vp);
    const f = files.get(vp);
    if (f) {
      const bytes = (f.br !== undefined || f.lzOut || f.pages || f.bz) ? fileRead(f, 0, f.size) : f.data.subarray(0, f.size);
      if (bytes[0] === 0 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d) {
        // Keyed by content identity too: `cc` rewrites /root/hello and the next `./hello`
        // must run the NEW binary, not the cached compile of the old one.
        key = 'vfs:' + vp + '@' + f.size + ':' + Math.floor(f.mtimeMs || 0);
        if (!modCache.has(key)) compileGuest(key, bytes.slice());   // incl. the import signatures the process worker needs
      }
    }
  }
  // busybox multi-call fallback: any still-unresolved name runs busybox, which
  // dispatches on argv[0] (busybox itself may still be a lazy manifest URL).
  //
  // NOT for an explicit path to a file that does not exist. That must be ENOENT, or
  // execvp() can never walk $PATH: it tries /bin/foo first, the fallback makes that
  // "succeed" by running busybox, busybox prints "foo: applet not found" and exits -- and
  // the loop never reaches /usr/bin/foo, where the program actually is. Measured:
  //     timeout 260 build-pkg tree   -> "build-pkg: applet not found"  (it is in /usr/bin)
  //     timeout 5 /usr/bin/build-pkg -> runs
  // which silently broke `timeout CMD`, `env CMD`, `find -exec CMD` and anything else that
  // spawns a helper by name. A whole batch of package builds reported failure in 0s each
  // because of it -- none of them had started.
  //
  // A name with NO slash still falls back: "run the applet" is the intended meaning there,
  // and that is what /bin/sed and the other 17-byte applet stubs rely on (they EXIST, so
  // they come through the branch above and are not affected by this).
  const explicitPath = p.includes('/');
  const existsInVfs = files.has(p.startsWith('/') ? norm(p, '/') : norm(p, cwd));
  if (!key && explicitPath && !existsInVfs) {
    return null;                       // -> ENOENT, so the caller's PATH walk continues
  }
  if (!key && manifest['busybox']) key = manifest['busybox'];
  if (!key) { post(`[host] execve: cannot resolve ${p}\n`, 2); return null; }
  return key;
}

// ---- x86-64 programs (binfmt) ----
// An x86-64 Linux ELF runs through Blink, the x86-64 emulator built as wasm, the way Linux's
// binfmt_misc hands a foreign binary to qemu-user. The x86-64 root (Debian/Ubuntu files) sits
// at X86_ROOT and Blink overlays it on "/", so the guest sees its own /usr/bin/python3 and libc
// first and walios' files for everything else (/root, /tmp, the user's projects).
// Blink is the VFS wasm at BLINK_PATH, or the manifest's "blink" when a host provides one.
const X86_ROOT = '/opt/x86_64';
const BLINK_PATH = '/usr/libexec/blink';
// walios' own Python setup (PY_ENV) points at the wasm CPython's stdlib; an x86 python3 given
// those dies "No module named 'encodings'" or loads wasm-only shims. Dropped for x86 guests
// only when they are still walios' values, so a user's own PYTHONPATH reaches the guest.
const X86_ENV_DROP = [
  ['PYTHONHOME', (v) => v === '/py'],
  ['PYTHONPATH', (v) => v.split(':').some((d) => d === '/py/Lib' || d.startsWith('/site-packages'))],
];
function x86Env(envp) {
  const out = envp.filter((kv) => {
    const i = kv.indexOf('='); const k = i < 0 ? kv : kv.slice(0, i);
    const d = X86_ENV_DROP.find(([n]) => n === k);
    return !(d && d[1](kv.slice(i + 1)));
  });
  if (!out.some((kv) => kv.startsWith('BLINK_OVERLAYS='))) out.push('BLINK_OVERLAYS=' + X86_ROOT + ':/');
  return out;
}
// vfsFollow, except that an absolute link INSIDE the x86 root points into the root (Debian's
// /usr/bin/x -> /etc/alternatives/x), as it does for the guest.
function x86Follow(vp) {
  for (let hop = 0; hop < 16; hop++) {
    const inRoot = vp.startsWith(X86_ROOT + '/');
    const segs = vp.split('/').filter(Boolean); let cur = '', moved = false;
    for (let i = 0; i < segs.length; i++) {
      cur += '/' + segs[i];
      if (inOpfs(cur)) opfsFault(cur);
      const f = files.get(cur);
      if (f && f.sym !== undefined) {
        const tgt = f.sym.startsWith('/') ? (inRoot ? X86_ROOT + f.sym : f.sym) : cur.slice(0, cur.lastIndexOf('/') + 1) + f.sym;
        vp = norm(tgt + '/' + segs.slice(i + 1).join('/'), '/'); moved = true; break;
      }
    }
    if (!moved) return vp;
  }
  return vp;
}
function blinkAvailable() {
  if (manifest['blink']) return true;
  opfsFault(BLINK_PATH);
  return files.has(BLINK_PATH);
}
// p names an x86-64 ELF -> run Blink on it. `blink -0 PROG ARGV0 ARGS...` keeps the
// program's own argv[0]. PROG is the path as the GUEST sees it (the x86 root stripped), so
// python3 finds its prefix /usr and its stdlib in the root. null = not an x86-64 ELF.
function x86ExecRewrite(p, argv, cwd) {
  if (!p.includes('/')) return null;
  const vp0 = p.startsWith('/') ? norm(p, '/') : norm(p, cwd);
  const vp = x86Follow(vp0);
  opfsFault(vp);
  const f = files.get(vp);
  if (!f || f.sym !== undefined || (!f.lzOut && !f.bz && f.data === undefined && f.br === undefined) || f.size < 64) return null;
  const h = (f.br !== undefined || f.lzOut || f.pages || f.bz) ? fileRead(f, 0, 20) : f.data.subarray(0, 20);   // (lzOut, bz: f.data would read the whole program from the disk: 7 times Chromium's 47 MB per start)
  if (!(h[0] === 0x7f && h[1] === 0x45 && h[2] === 0x4c && h[3] === 0x46)) return null;
  if (h[4] !== 2 || h[5] !== 1 || (h[18] | (h[19] << 8)) !== 62) {
    return { enoexec: true, why: `${vp0}: not an x86-64 program (ELF class ${h[4]}, machine ${h[18] | (h[19] << 8)})` };
  }
  if (!((f.mode ?? 0o100755) & 0o111)) return { eacces: true };
  if (!blinkAvailable()) return { enoexec: true, why: `${vp0}: x86-64 program, but the x86-64 emulator is not installed (${BLINK_PATH})` };
  const gp = vp0.startsWith(X86_ROOT + '/') ? vp0.slice(X86_ROOT.length) : vp0;
  // argv[0] as given, but a path into the root is the guest's path too (the shell passes the
  // full path, and python3 derives sys.prefix from it).
  let a0 = argv && argv.length ? String(argv[0]) : gp;
  if (a0.startsWith(X86_ROOT + '/')) a0 = a0.slice(X86_ROOT.length);
  return { path: manifest['blink'] ? 'blink' : BLINK_PATH, argv: ['blink', '-0', gp, a0, ...argv.slice(1)] };
}

// execve of a NON-wasm file: "#!" scripts run their interpreter with the script
// path appended (what make/configure/libtool need); an executable file without a
// shebang runs as a shell script (the kernel-ENOEXEC fallback shells implement).
// Manifest names win (checked by the callers) so /bin stubs never reach this.
// `given`: the script's name as execve got it -- what the interpreter receives as its file
// argument, so the script's $0 is "hooks/update", not an absolute path (git's t1416 compares).
function scriptExecRewrite(p, argv, cwd, given) {
  const vp = p.startsWith('/') ? norm(p, '/') : norm(p, cwd);
  const name = given || vp;
  opfsFault(vp);
  const f = files.get(vp);
  if (!f || f.sym !== undefined || !f.lzOut && !f.bz && f.data === undefined && f.br === undefined) return null;
  const head = (f.br !== undefined || f.lzOut || f.pages || f.bz) ? fileRead(f, 0, 256) : f.data.subarray(0, Math.min(256, f.size));
  if (head.length >= 4 && head[0] === 0 && head[1] === 0x61 && head[2] === 0x73 && head[3] === 0x6d) return null; // wasm
  if (head.length >= 2 && head[0] === 0x23 && head[1] === 0x21) { // '#!'
    let nl = head.indexOf(0x0a); if (nl < 0) nl = head.length;
    const line = td.decode(head.subarray(2, nl)).trim();
    if (!line || !line.startsWith('/')) return null;           // e.g. the '#!wali-manifest' /bin stubs
    const sp = line.search(/\s/);
    const interp = sp < 0 ? line : line.slice(0, sp);
    const arg = sp < 0 ? '' : line.slice(sp + 1).trim();
    return { path: interp, argv: [interp.split('/').pop(), ...(arg ? [arg] : []), name, ...argv.slice(1)] };
  }
  // Not a script and not wasm: a binary this kernel cannot run (an ELF, say) is ENOEXEC, as on
  // Linux. The NUL test comes AFTER the '#!' check: Linux runs any file that starts with '#!',
  // whatever bytes follow (a git fsmonitor hook that prints a NUL was turned away here).
  if (head.includes(0)) return { enoexec: true };
  if (f.mode & 0o111) return { path: '/bin/sh', argv: ['sh', name, ...argv.slice(1)] }; // ENOEXEC fallback
  return null;
}

// Await a blocking syscall on the kernel's event loop. CHILD_DONE is the vfork protocol's
// internal sentinel and must never reach a guest. Only a call made in that child branch can end with it: elsewhere
// 0x7e57 is an answer like any other. A read of 32,343 bytes said "end of file", and a shell whose child was
// pid 32343 slept for good (pjdfstest rename/09, 2026-12-31).
async function S_await(S, sysname, args) {
  const child = S.inChild(), v = await S.sysAsync(sysname, args);
  return (child && v === CHILD_DONE) ? 0n : v;
}

// ---- the ONE exec path ----
// Resolve what execve(p) should run: a "#!" script rewrite, or a wasm module -- fetched
// and compiled HERE on first use, since this thread is never blocked. null = ENOENT.
// (cc/clang/ar used to be forwarded to a compiler running on the PAGE, which only the
// terminal answered -- in the tool `cc` hung to the timeout. clang is a guest now.) Every caller (boot, the worker
// loop's execve, the vfork child's execve) goes through resolveExec + startProcess, so
// pid/pgid inheritance, the fd table and lazy loading are decided in one place.
// execvp() also accepts a BARE name and looks it up along $PATH. The shell does that
// itself, so shell-run commands were fine; a program exec'ing a bare name was not. Manifest
// names still win (checked first), so `sed` keeps resolving to busybox rather than to a
// stray /bin/sed stub. /bin:/usr/bin is hardcoded because this layer has no env, and it is
// walios' PATH.
function pathSearch(p, cwd) {
  if (!p || p.includes('/')) return null;
  for (const d of ['/bin', '/usr/bin']) {
    const cand = d + '/' + p;
    opfsFault(cand);
    if (files.has(cand)) return cand;
  }
  return null;
}

// Resolve symlinks in a VFS path (every component, the last one too: exec follows it), max 8
// hops -- Process.follow without a process. A program reached through a symlinked DIRECTORY
// was "not found": git's compiled-in exec-path is a symlink to /usr/libexec/git-core, and
// `git submodule` died "die() should not be called in child" when GIT_EXEC_PATH was unset.
function vfsFollow(p, depth = 0) {
  if (depth > 8) return p;
  const segs = p.split('/').filter(Boolean); let cur = '';
  for (let i = 0; i < segs.length; i++) {
    cur += '/' + segs[i];
    if (inOpfs(cur)) opfsFault(cur);
    const f = files.get(cur);
    if (f && f.sym !== undefined) {
      const tgt = f.sym.startsWith('/') ? f.sym : cur.slice(0, cur.lastIndexOf('/') + 1) + f.sym;
      return vfsFollow(norm(tgt + '/' + segs.slice(i + 1).join('/'), '/'), depth + 1);
    }
  }
  return p;
}
// A real wasm FILE at an explicit path runs that file, as on Linux, even when its name is a
// manifest program's: `apk add openssh` puts ssh 10.6 at /usr/bin/ssh (and /usr/local/bin/ssh
// links to it), while the built-in ssh is the manifest's. Its /bin/ssh is a '#!wali-manifest'
// stub, not wasm, so a path to the stub (and a bare name) still resolves by name.
function vfsWasmKey(p, cwd) {
  if (!p.includes('/') || p === '/proc/self/exe') return null;
  const vp = vfsFollow(p.startsWith('/') ? norm(p, '/') : norm(p, cwd));
  opfsFault(vp);
  const f = files.get(vp);
  if (!f || f.sym !== undefined || (!f.lzOut && f.data === undefined && f.br === undefined) || f.size < 8) return null;
  const head = (f.br !== undefined || f.lzOut || f.pages || f.bz) ? fileRead(f, 0, 4) : f.data.subarray(0, 4);
  if (!(head[0] === 0 && head[1] === 0x61 && head[2] === 0x73 && head[3] === 0x6d)) return null;
  if (!((f.mode ?? 0o100755) & 0o111)) return null;   // not executable: the EACCES path below
  const key = 'vfs:' + vp + '@' + f.size + ':' + Math.floor(f.mtimeMs || 0);
  { const k = vfsAlias.get(key); if (k && modCache.has(k)) return k; }
  if (!modCache.has(key)) {
    const bytes = ((f.br !== undefined || f.lzOut || f.pages || f.bz) ? fileRead(f, 0, f.size) : f.data.subarray(0, f.size)).slice();
    const same = printKey.get(contentPrint(bytes));
    if (same && same !== key && modCache.has(same)) { vfsAlias.set(key, same); return same; }
    try { compileGuest(key, bytes); }
    catch (e) { post(`[host] ${vp}: not a loadable wasm program (${e.message || e}), running the built-in\n`, 2); return null; }
  }
  return key;
}
// resolveExec's refusals as an errno: null = ENOENT, {eacces} = EACCES, {enoexec} = ENOEXEC
const execErrno = (t) => (!t ? E.NOENT : t.eacces ? E.ACCES : E.NOEXEC);
async function resolveExec(p, argv, cwd, selfKey, depth) {
  let given = p;   // the name a "#!" interpreter receives: the path as execve got it (Linux)
  if (resolveModuleKey(p, selfKey)) {
    const vk = vfsWasmKey(p, cwd);
    if (vk) return (await ensureModule(vk)) ? { key: vk, argv } : null;
  }
  if (p.includes('/') && !resolveModuleKey(p, selfKey)) {
    const vp = vfsFollow(p.startsWith('/') ? norm(p, '/') : norm(p, cwd));
    if (vp !== (p.startsWith('/') ? norm(p, '/') : norm(p, cwd))) p = vp;
  }
  // An x86-64 ELF at an explicit path runs through Blink even when its name is a manifest
  // program's: /opt/x86_64/usr/bin/python3 is NOT walios' python3.
  if ((depth || 0) < 4) {
    const x = x86ExecRewrite(p, argv, cwd);
    if (x && (x.eacces || x.enoexec)) { if (x.why) post(`[host] execve: ${x.why}\n`, 2); return x; }
    if (x) {
      const t = await resolveExec(x.path, x.argv, cwd, selfKey, (depth || 0) + 1);
      if (t && !t.eacces && !t.enoexec) t.x86 = true;
      return t;
    }
  }
  if (!resolveModuleKey(p, selfKey)) {
    const onPath = pathSearch(p, cwd);
    if (onPath) { p = onPath; given = onPath; }
  }
  if (!resolveModuleKey(p, selfKey) && p.includes('/') && (depth || 0) < 4) {
    const x = x86ExecRewrite(p, argv, cwd);   // a bare name found on $PATH
    if (x && (x.eacces || x.enoexec)) { if (x.why) post(`[host] execve: ${x.why}\n`, 2); return x; }
    if (x) {
      const t = await resolveExec(x.path, x.argv, cwd, selfKey, (depth || 0) + 1);
      if (t && !t.eacces && !t.enoexec) t.x86 = true;
      return t;
    }
  }
  if (!resolveModuleKey(p, selfKey)) {
    // A file with no execute bit at all is EACCES, as on Linux -- it ran anyway (git's
    // run_command must report EACCES for a non-executable script, t0061). Manifest programs
    // never get here; their /bin stubs are 0755.
    const vp = p.startsWith('/') ? norm(p, '/') : norm(p, cwd);
    opfsFault(vp); const xf = files.get(vp);
    if (xf && xf.sym === undefined && !((xf.mode ?? 0o100755) & 0o111)) return { eacces: true };
  }
  if (!resolveModuleKey(p, selfKey) && (depth || 0) < 4) {
    const sc = scriptExecRewrite(p, argv, cwd, given);
    if (sc && sc.enoexec) return sc;
    if (sc) return resolveExec(sc.path, sc.argv, cwd, selfKey, (depth || 0) + 1);
  }
  let key = resolveExecKey(p, cwd, selfKey);
  if (!key) return null;
  // ash is built FEATURE_SH_STANDALONE: an applet name never goes through $PATH, a plain
  // applet re-execs as execve("/proc/self/exe", ["tree", ...]). So a package `apk add`ed
  // under an applet's name must be swapped in HERE, or `apk add tree` keeps running
  // busybox's tree. NOEXEC/NOFORK applets (find, which, ...) never exec; apk says so.
  const a0 = argv && argv[0] ? String(argv[0]).split('/').pop() : '';
  if (a0 && key === manifest['busybox'] && pkgAdded.has(a0) && manifest[a0]) key = manifest[a0];
  if (!(await ensureModule(key))) return null;   // LAZY: fetch + compile on first exec
  return { key, argv };
}

// A spawned child SHARES fd handles with its parent (both hold the same pipe), so every
// inherited handle must take a reference; releaseFds() gives it back when the child
// exits. Getting this wrong does not fail loudly -- the reader simply never sees EOF.
function retainFd(h) {
  if (!h) return h;
  if (h.fifo) { if (h.end === 'w') h.fifo.writers++; else if (h.end === 'r') { h.fifo.readers++; if (h.alsoW) h.fifo.writers++; } }
  else if (h.spair) { h.spair.wr.writers++; h.spair.rd.readers++; }
  else if (h.fusedev || h.fuse) fuseFdRetain(h);
  else if (h.ino) h.ino.refs++;
  return h;
}
// Build the child's fd table: the parent's non-cloexec fds, then the explicit
// redirections. An explicit action wins over FD_CLOEXEC, exactly as dup2 clears it --
// node marks its pipe ends cloexec and then maps them onto 0/1/2.
function spawnFdTable(parentFds, spec) {
  const out = new Map();
  for (const [fd, h] of parentFds) if (!(h && h.cloexec)) out.set(fd, h);
  for (const [childFd, parentFd] of spec) {
    if (parentFd < 0) { out.delete(childFd); continue; }
    const h = parentFds.get(parentFd);
    if (!h) { const e = new Error('EBADF'); e.badf = true; throw e; }
    // a COPY without FD_CLOEXEC, as dup2 makes: node's child pipes are O_CLOEXEC, and the
    // child keeping the flag lost its stdout at its own next exec (`sh -c ls` printed nothing)
    h.shared = true;
    out.set(childFd, { ...h, cloexec: false });
  }
  for (const h of out.values()) retainFd(h);
  return out;
}

// Start a resolved program as a process on its own worker. `asPid` is the pid of the
// image it replaces -- execve keeps pid, pgid and ppid -- otherwise it gets a fresh one.
// Returns a promise of the exit code (null = could not start).
function startProcess(target, envp, fdTable, cwd, cred, asPid, umask) {
  if (target.x86) envp = x86Env(envp || []);
  const proc = new Process(target.key, target.argv, envp, fdTable, cwd);
  if (umask !== undefined) proc.umask = umask;
  if (STRACE) stracePost(`[strace ${asPid || proc.pid}] exec ${target.key} ${JSON.stringify(target.argv.slice(0, 8))}\n`, 2);
  if (cred) proc.cred = credExec(cred);
  if (asPid) {
    const old = procs.get(asPid); procs.delete(proc.pid); proc.pid = asPid;
    if (old && umask === undefined) proc.umask = old.umask;   // execve keeps the umask
    proc.pgid = old ? old.pgid : asPid; proc.sid = old ? old.sid : asPid;
    if (old && old.ppid) proc.ppid = old.ppid;
    // POSIX: the signal mask and PENDING signals survive execve (handlers reset). A kill
    // that raced the child between fork and exec used to vanish with the old Process
    // object -- `sleep 5 & kill $!` then ran the full 5s and reported 0.
    if (old) { proc.sig.mask = old.sig.mask; for (const s of old.sig.pending) proc.sig.pending.add(s); proc.startMs = old.startMs || proc.startMs;
      const c = procCpu(old); proc.cpuPrevU = c.u; proc.cpuPrevS = c.s; proc.cu = old.cu || 0; proc.cs = old.cs || 0; }   // execve keeps the pid's CPU time
    else for (const Q of procs.values()) if (Q.childTasks && Q.childTasks.has(asPid)) { proc.ppid = Q.pid; break; }
    procs.set(asPid, proc);
  }
  return proc.run();
}

async function runProgramInWorker(p, argv, envp, fdTable, cwd, selfKey, cred, asPid) {
  const target = await resolveExec(p, argv, cwd, selfKey, 0);
  if (!target || target.eacces || target.enoexec) return null;
  return await startProcess(target, envp, fdTable, cwd, cred, asPid);
}

// ================= entry =================
self.onmessage = async (ev) => {
  const m = ev.data;
  if (m.t === 'wisp-sab') { wispSab = m.sab; return; }
  if (m.t === 'host-read') { hostRead = m.mount ? { mount: m.mount } : null; return; }
  if (m.t === 'host-read-r') { const r = hostReadWait.get(m.id); if (r) { hostReadWait.delete(m.id); r(m.b ? new Uint8Array(m.b) : null); } return; }
  if (m.t === 'add-pkg') { // register a package into the live manifest -> runnable (lazy-compiled on first exec)
    if (m.name && m.url) {
      manifest[m.name] = m.url; pkgAdded.add(m.name);
      pkgAddedMsgs.set(m.name, { name: m.name, url: m.url, tars: m.tars, lazyTars: m.lazyTars });
      // lazyTars is keyed by MODULE URL (see ensureModule), not by name. `tars` is the
      // repo index's [[url, prefix], ...] for this binary; `lazyTars` is the older
      // {url: tars} object form terminal.html sends -- merge it as-is.
      if (Array.isArray(m.tars) && m.tars.length) lazyTars[m.url] = m.tars;
      if (m.lazyTars && typeof m.lazyTars === 'object') Object.assign(lazyTars, m.lazyTars);
      // Same /bin/<name> stub boot gives every manifest program: the shell stat()s
      // $PATH before exec, so a package added mid-session was "not found" by name
      // until the next boot, even though execve could already resolve it.
      const bp = '/bin/' + m.name;
      if (!files.has(bp)) { mkdirp('/bin'); addFile(bp, te.encode('#!wali-manifest\n'), 0o100755); }
    }
    return; }
  // a host call may have written files under /root (dbx get, soffice, look's renders): re-read
  // listings from now on, or the very next command misses them for OPFS_LIST_TTL (2026-11-10)
  if (m.t === 'hostcall-reply') { opfsEpoch = Date.now(); hostcallReply(m.id, m.reply); return; }
  if (m.t === 'vm-snapshot') { if (STATELESS) { self.postMessage({ t: 'vm-snapshot', id: m.id, files: 0, skipped: 0, bytes: 0, pkgs: [] }); return; }   // stateless: reply empty - the host then DELETES the stored entry (see _waliosVmSave)   // per-conversation VM state; see vmSnapshot
    let r;
    try { r = vmSnapshot(m.roots || ['/tmp', '/usr/local', '/opt'], m.max || (128 << 20)); }
    catch (e) { r = { error: String((e && e.message) || e) }; }
    r.pkgs = [...pkgAddedMsgs.values()];
    self.postMessage(Object.assign({ t: 'vm-snapshot', id: m.id }, r), r.buf ? [r.buf.buffer] : []);
    return; }
  if (m.t === 'mount-tar') {   // lazy package bundle, requested by the guest on an import miss
    loadTar(m.url, m.prefix).then(() => self.postMessage({ t: 'tar-mounted', url: m.url, ok: true }),
                                  (e) => self.postMessage({ t: 'tar-mounted', url: m.url, ok: false, err: String(e && e.message || e) }));
    return; }
  // Which loopback ports have a guest server listening (the X display pane asks before it
  // hands over a port: an X server is 127.0.0.1:6000+N).
  if (m.t === 'listening') { self.postMessage({ t: 'listening', id: m.id, ports: [...new Set([...localListeners.keys(), ...localListeners6.keys()])], auto: autostarts.filter(autostartReady).flatMap((A) => A.ports) }); return; }
  // Servers started on their first client (see autostarts): [{ ports, paths, need, argv, env }].
  if (m.t === 'autostart') { autostartSet(m.list); return; }
  // A HOST-side client of a guest loopback server: m.mp is a MessagePort whose other end the
  // page holds (modules/walios-x11.js, the X display pane). It is connect() to 127.0.0.1:dport
  // done from outside: the same socketpair a guest connect pushes on the listener's backlog,
  // with the page as the client end. Port messages: {t:'data', b:ArrayBuffer} both ways,
  // {t:'close'} page -> here, {t:'open'} / {t:'eof'} / {t:'refused'} here -> page.
  if (m.t === 'tcp-open') { hostTcpOpen(m.mp, m.dport | 0); return; }
  // Kernel health on demand (the run's 1 s stats only flow while a run is going; a daemon
  // between runs is invisible without this).
  if (m.t === 'kstats') { let r; try { r = Object.assign(statsSnapshot(performance.now()), { wisp: wispStat, autostarts: autostarts.map((A) => ({ ports: A.ports, pid: A.pid && procs.has(A.pid) ? A.pid : 0, starts: A.starts || 0, lastExit: A.lastExit || null })) }); } catch (e) { r = { error: String(e) }; } self.postMessage(Object.assign(r, { t: 'kstats', id: m.id })); return; }
  if (m.t === 'fbuf-open') { hostFbufOpen(m.mp); return; }
  if (m.t === 'opfs-sab') { opfsSab = m.sab; opfsScope = typeof m.scope === 'string' ? m.scope.replace(/^\/+|\/+$/g, '') : ''; return; }
  if (m.t === 'winsize') { if (m.rows) winRows = m.rows; if (m.cols) winCols = m.cols;
    for (const p of ptys.values()) { p.rows = winRows; p.cols = winCols; if (p.pgrp) signalPgrp(p.pgrp, SIG.WINCH); } // POSIX: a size change raises SIGWINCH on the fg group so TUIs (vi, ssh) re-render
    return; }
  if (m.t === 'killall') {
    // Stop every process but KEEP this kernel: the VFS, the compiled modules and the OPFS
    // bridge all survive. The tool's deadline used to terminate the whole worker, which
    // threw away /tmp along with it -- so a build that ran out of budget lost the work it
    // had already done, every time. groupExit() is the same teardown exit_group uses, so a
    // parked wait4 or a blocked read is released rather than left hanging.
    // 137 = 128 + SIGKILL, what a shell reports for a killed job.
    // Every generation up to now (see killedGen): this pass, then a few more for the children
    // whose fork was in flight (a fork bomb), which inherit the old generation.
    const g = ++killGen;
    const pass = () => { for (const P of [...procs.values()]) { if (isDaemon(P) || P.gen >= g) continue; try { P.groupExit(137); } catch (_) {} } };
    pass(); for (let i = 1; i <= 50; i++) setTimeout(pass, i * 100);   // 5 s: a phone starts a process in ~0.5-2 s
    self.postMessage({ t: 'killed-all' });
    return; }
  // SUSPEND / RESUME. killall preserves the FILESYSTEM but destroys the RUN: a ./configure
  // that ran out of budget still had to start over, because configure is not resumable.
  // These park the processes instead, so the work in flight survives and the next call
  // carries on from the same instruction.
  //
  // The reply says how many are CONFIRMED parked, not how many were signalled, because the
  // two differ: a stopper is honoured in the async delivery path, so a process parks at its
  // next BLOCKING syscall. Builds are syscall-bound and park within milliseconds, but a
  // process spinning in pure computation would not -- and the caller must be able to tell,
  // so it can fall back to killing rather than silently leave something burning CPU.
  if (m.t === 'stopall' || m.t === 'contall') {
    const sig = m.t === 'stopall' ? SIG.STOP : SIG.CONT;
    const all = [...procs.values()].filter((P) => !isDaemon(P));
    for (const P of all) { try { postSignal(P, sig); } catch (_) {} }
    const settle = () => {
      const parked = all.filter((P) => procs.has(P.pid) && P.stopped).length;
      // computing: not parked, but running its own code rather than blocked in a syscall
      // (a Cython or compiler step can go minutes without one). The pending STOP parks it
      // at its next syscall, so the caller may count it as parked; one blocked IN a syscall
      // it may not (that is the stuck case).
      const busy = new Set(); for (const r of cpuLive) if (r.f64[KCPU_SINCE] > 0) busy.add(r.P);
      const computing = all.filter((P) => procs.has(P.pid) && !P.stopped && busy.has(P)).length;
      const live = all.filter((P) => procs.has(P.pid)).length;
      for (const P of all) {
        if (procs.has(P.pid) && !P.stopped) {
          post('[host] pid=' + P.pid + ' NOT parked: ' + (P.argv || []).join(' ').slice(0, 70)
            + ' inChild=' + P.inChild() + ' pendingSig=' + [...P.sig.pending]
            + ' queuedForParent=' + JSON.stringify(P.sigQueuedForParent || []) + '\n', 2);
        }
      }
      self.postMessage({ t: m.t === 'stopall' ? 'stopped-all' : 'contd-all', parked, live, computing });
    };
    // One turn of the loop is enough for anything already blocked in a syscall; the grace
    // gives a running process time to reach its next one.
    if (m.t === 'stopall') setTimeout(settle, 250); else settle();
    return; }
  if (m.t === 'sigint') { // page-level Ctrl-C -> guest foreground group (pty pgrp if set, else the root)
    let fg = 0; for (const p of ptys.values()) if (p.pgrp) fg = p.pgrp;
    if (!(fg && signalPgrp(fg, SIG.INT))) postSignal(rootProc, SIG.INT);
    return; }
  if (m.t === 'stdin') { opfsEpoch = Date.now();   // input from the host (a warm REPL's next run, a keystroke): later OPFS listings are re-read once
    const b = typeof m.data === 'string' ? te.encode(m.data) : new Uint8Array(m.data);
    if (b.some((c) => c === 13 || c === 10 || c === 3 || c === 4 || c === 26)) ttyEnters++;   // before the input wakes its reader (dskPrompt)
    if (termPty !== null) ptyMasterWrite(ptys.get(termPty), b); else pushStdin(b); return; } // terminal: keystrokes -> pty; else async stdin
  if (m.t === 'stdin-eof') { stdinEOF = true; const w = stdinWaiters; stdinWaiters = []; for (const f of w) f(); return; }
  if (m.t === 'dumpfile') { try { const p = norm(m.path, '/'); const f = files.get(p);
    if (!f) { self.postMessage({ t: 'dumpfile', path: m.path, b64: null }); return; }
    const bytes = (f.br !== undefined || f.lzOut || f.pages || f.bz) ? fileRead(f, 0, f.size) : f.data.subarray(0, f.size);
    let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    self.postMessage({ t: 'dumpfile', path: m.path, b64: btoa(s) }); } catch (e) { self.postMessage({ t: 'dumpfile', path: m.path, b64: null, err: String(e) }); } return; }
  if (m.t === 'readfile') { try { const p = norm(m.path, '/'); const f = files.get(p); const isdir = dirs.has(p);
    const kids = isdir ? [...dirs.get(p)].slice(0, 12) : null;
    self.postMessage({ t: 'readfile', path: m.path, size: f ? f.size : -1, isdir, kids }); } catch (e) { self.postMessage({ t: 'readfile', path: m.path, size: -2 }); } return; }
  if (m.t === 'host-cfg') { hostCfg(m); return; }
  if (m.t === 'fsop') { dskFsop(m); return; }
  // The host is about to read what a run wrote, or has just written into the image itself (a
  // host op called from inside the run: dbx get, soffice, ...): one pass now, so each side sees
  // the other's files before the run goes on -- as the OPFS bridge's files were seen at once.
  if (m.t === 'disk-sync') {
    const done = () => { try { self.postMessage({ t: 'disk-synced', id: m.id }); } catch (_) {} };
    if (!dsk || dsk.dead) { done(); return; }
    dskSync('host', 'always').then(done, done);
    return;
  }
  if (m.t !== 'run') return;
  try {
    const boot0 = performance.now();
    // The page measured the terminal before it sent this; without it every pty was
    // born 80x24 and the shell's line editor wrapped at 80 in a much wider window.
    // Must happen before newPty(): newPty copies these into the pty it creates.
    if (m.cols) winCols = m.cols;
    if (m.rows) winRows = m.rows;
    STRACE = !!m.strace;
    if (m.packages && m.packages.index) { if (!PKG_CFG || PKG_CFG.index !== m.packages.index) pkgFilesP = null; PKG_CFG = m.packages; }
    if (m.footprintBudgetMB > 0) FOOTPRINT_BUDGET = m.footprintBudgetMB * 1048576;   // tests: the iOS footprint budget on any browser
    tabMemJoin(m.tabMem); if (FOOTPRINT_BUDGET) swapOpen();
    opfsEpoch = Date.now();   // listings from earlier runs are refreshed on first use (see opfsLoadDir)
    // One engine: a worker per process, blocking on SharedArrayBuffer. A page that is not
    // cross-origin isolated (an Android app before 1.9.1, a WebView without the allowlist) has no SAB.
    if (typeof SharedArrayBuffer !== 'function') throw new Error('walios needs a cross-origin isolated page (SharedArrayBuffer); this page is not isolated, so walios cannot run here');
    // Blob: tars are the saved-kernel snapshot (host IndexedDB handback, _waliosVmRestore).
    // A corrupt or evicted one (iOS evicts IndexedDB under memory pressure) must not throw
    // out of the boot path and fatally poison EVERY future run of the conversation before
    // any command executes (iPhone exit-127 loop, 2026-11-16 / re-fix 2026-11-29): drop it,
    // tell the host to delete the stored entry, start cold. Real asset tars stay strict.
    // Asset tars fetch CONCURRENTLY -- a cold boot on a phone used to download them one by
    // one, stacking serial RTTs onto the 84s first-call incident (2026-11-29) -- then install
    // in message order, so mount precedence is unchanged and a failed asset tar still fails
    // the boot (strict). Blob: tars (the saved-kernel snapshot) stay sequential and guarded.
    const _bootTars = [], _bootBlobs = [];
    for (const t of m.tars || []) (/^blob:/.test(t[0]) ? _bootBlobs : _bootTars).push(t);
    let _bootErr = null;
    const _bootBytes = await Promise.all(_bootTars.map(([url, prefix]) => tarFetch(url, prefix, true).catch((e) => (e instanceof Error ? e : new Error(String(e))))));
    _bootTars.forEach(([url, prefix], i) => {
      const b = _bootBytes[i];
      if (b instanceof Error) { post(`[host] bundle ${url} failed: ${b.message || b}\n`, 2); if (!_bootErr) _bootErr = b; return; }
      b();
    });
    if (_bootErr) throw _bootErr;
    for (const [url, prefix] of _bootBlobs) {
      try { await loadTar(url, prefix); }
      catch (e) {
        post(`[host] saved kernel snapshot unreadable, starting cold: ${e.message || e}\n`, 2);
        try { self.postMessage({ t: 'vm-snap-bad' }); } catch (_) {}
      }
    }

    if (m.disk && m.opfs && norm(m.opfs, '/') === norm(m.disk, '/')) m.opfs = null;   // the bridge never goes on top of the disk image (a host's default opfs: '/root')
    if (m.opfs) {
      opfsMount = norm(m.opfs, '/'); mkdirp(opfsMount); mountSetOpfs(opfsMount);
      // Hidden directories of the mount (m.opfsHidden, e.g. ['.mnt']: the desktop's whole-PC view,
      // which the run links at /mnt): they resolve and list their own contents, but never show in
      // the mount root's listing, so find / grep -r / du / git from /root never walk into them.
      opfsWritable = Array.isArray(m.opfsWritable) && m.opfsWritable.length
        ? m.opfsWritable.map((w) => String(w).replace(/^\/+|\/+$/g, '')).filter(Boolean) : null;
      for (const h of (Array.isArray(m.opfsHidden) ? m.opfsHidden : [])) {
        const hp = opfsMount + '/' + String(h).replace(/^\/+|\/+$/g, '');
        if (hp !== opfsMount + '/' && !dirs.has(hp)) { dirs.set(hp, new Set()); dirTouch(hp); }
      }
      post(opfsSab ? `[host] OPFS lazily mounted at ${opfsMount}\n` : `[host] OPFS requested but no opfs bridge; ${opfsMount} is RAM-only\n`, 2);
    }
    opfsAlsoSet(m.opfsAlso);   // before the disk image: what the bridge serves is never the image's
    if (m.diskFailReload) self.__dskFailReload = m.diskFailReload | 0;   // tests: the next reload throws after this many records (a read failing midway)
    if (m.diskVerify) { self.__dskVerify = true; if (dsk) dsk.verify = true; }   // tests: scan every pass, count changes the mutation count missed
    if (m.disk) { if (!dsk) await dskMount(norm(m.disk, '/'), m.diskStore || '.walios-image', { prefix: m.diskPrefix, writable: m.diskWritable, migrate: m.diskMigrate, as: m.diskAs, cache: m.diskCache, share: m.diskShare, blob: m.diskBlob }); else await dskSync('run-start'); }   // /root in a disk image
    if (m.disk && dsk && dsk.dead) {   // never a RAM-only /root that silently loses what is written
      if (!dsk.legacy && await dskLegacyNow(dsk.store)) dsk.legacy = true;
      try { self.postMessage({ t: 'disk-gone', legacy: !!dsk.legacy }); } catch (_) {}
      throw new Error(dsk.legacy ? 'ESTALE: the workspace was moved back to plain OPFS in another tab: reload this tab' : 'EIO: the disk image (/root) could not be opened: reload this tab');
    }
    // Bind mounts the host asks for (m.binds: [[source, target], ...]), as `mount --bind` makes
    // them (the guest's busybox has no mount applet): the home's ~/.ssh and caches kept out of an
    // rclone /root (a host's cloud mount). Once per kernel; both ends are made.
    for (const b of (Array.isArray(m.binds) ? m.binds : [])) {
      const sp = norm(String(b && b[0] || ''), '/'), tp = norm(String(b && b[1] || ''), '/');
      if (sp === '/' || tp === '/' || underPath(sp, tp) || underPath(tp, sp) || mountTab.some((x) => x.path === tp)) continue;
      mkdirp(sp); mkdirp(tp);
      mountAdd({ path: tp, type: 'bind', src: sp, source: sp, fstype: (mountOf(sp) || {}).fstype || 'none', opts: 'rw' });
    }
    manifest = m.manifest || {};
    if (m.autostart) autostartSet(m.autostart);   // servers started on their first client (the X display)
    lazyTars = m.lazyTars || {};   // moduleKey -> companion tars, mounted on first exec of that program
    // Packages `apk add` registered in this kernel stay installed across runs, as they would on
    // Linux: each run's manifest dropped them, so a process still running from an earlier run
    // (a daemon, a background job) exec'd a packaged program in the gap before the next `apk
    // add` and busybox said "applet not found" (pjdfstest rename/09 through a FUSE daemon).
    for (const [n, pm] of pkgAddedMsgs) { manifest[n] = pm.url;
      if (Array.isArray(pm.tars) && pm.tars.length) lazyTars[pm.url] = pm.tars;
      if (pm.lazyTars && typeof pm.lazyTars === 'object') Object.assign(lazyTars, pm.lazyTars); }
    if (m.noMmapPool) { mmapPool = false; post('[host] mmap pool DISABLED (always-grow)\n', 2); }
    // PATH discoverability: the shell stat()s $PATH for a command before exec'ing
    // it, so give every manifest program a tiny executable stub at /bin/<name>.
    // execve resolves the real module by basename via the manifest (the stub's
    // bytes are never run), so this only lets `python`, `ssh`, etc. be found by
    // name and appear in tab-completion. Non-applet programs would be "not found"
    // otherwise (rootfs /bin is empty).
    for (const name of new Set(Object.keys(manifest))) {
      const bp = '/bin/' + name;
      if (!files.has(bp)) addFile(bp, te.encode('#!wali-manifest\n'), 0o100755);
    }
    addFile('/etc/resolv.conf', te.encode('nameserver 1.1.1.1\n')); // DNS goes via DoH in the WISP worker
    addFile('/etc/hosts', te.encode('127.0.0.1 localhost\n'));
    // seed VFS with inline binaries (e.g. wasm just produced by clang.wasm)
    // A seeded "#!" script is meant to be RUN by name, and busybox will not exec a 0644
    // file -- every host used to need a `chmod +x` prelude for its own seeds.
    if (m.blobs) for (const [p, buf] of Object.entries(m.blobs)) { const u = new Uint8Array(buf);
      addFile(norm(p, '/'), u, m.blobModes && m.blobModes[p] ? 0o100000 | m.blobModes[p] : (u.length > 1 && u[0] === 0x23 && u[1] === 0x21) ? 0o100755 : 0o100644); }
    // Symlinks the host wants in place before the guest runs, e.g. /files -> /root so the
    // paths the Pyodide backend taught the model ("/files/app/scripts/x.py") resolve
    // here too: both roots are the same OPFS directory.
    if (m.links) for (const [p, tgt] of Object.entries(m.links)) { const lp = norm(p, '/');
      if (!files.has(lp) && !dirs.has(lp)) { addFile(lp, new Uint8Array(0), 0o120777); files.get(lp).sym = tgt; } }
    // Compile the ROOT module; everything else lazy-compiles on its first exec (ensureModule).
    for (const rk of new Set([m.vfsMain ? null : m.wasm])) {
      if (rk && !modCache.has(rk)) {
        // compileStreaming never hands back the bytes, and the process-worker proxy
        // needs the import signatures, so read the buffer and compile from it.
        const rb = new Uint8Array(await (await fetchArt(rk)).arrayBuffer());
        compileGuest(rk, rb);
      }
    }
    let rootKey = m.wasm;
    if (m.vfsMain) { // run a wasm sitting in the VFS as the root process
      const vp = norm(m.vfsMain, '/'); const f = files.get(vp);
      if (!f) throw new Error('vfsMain not found: ' + vp);
      rootKey = 'vfs:' + vp;
      const bytes = (f.br !== undefined || f.lzOut || f.pages || f.bz) ? fileRead(f, 0, f.size) : f.data.subarray(0, f.size);
      if (!modCache.has(rootKey)) compileGuest(rootKey, bytes.slice());
    }
    let rootFds;
    if (m.pty) { // terminal mode: run the shell on a fresh pty; bridge master <-> page
      termPty = newPty();
      rootFds = new Map([[0, { pty: termPty, master: false }], [1, { pty: termPty, master: false }], [2, { pty: termPty, master: false }]]);
    } else {
      termPty = null;
      rootFds = new Map([[0, { std: 0 }], [1, { std: 1 }], [2, { std: 2 }]]);
    }
    // WASI programs resolve absolute paths through PREOPENED dirs (libc scans fd 3+).
    // Give a wasi root module fd 3 = "/" so it can open the VFS by absolute path.
    { const rm = modCache.get(rootKey);
      if (rm && WebAssembly.Module.imports(rm).some(i => i.module === 'wasi_snapshot_preview1'))
        rootFds.set(3, { preopen: '/', dir: true, path: '/' }); }
    if (!await runGate(!!m.pty)) { self.postMessage({ t: 'exit', code: 137, ms: 0, syscalls: 0, procs: 0 }); return; }
    const env = Object.entries(m.env || {}).map(([k, v]) => k + '=' + v);
    nextPid = 100; syscallTotal = 0; procCount = 0; stdinChunks = []; stdinEOF = false; stdinWaiters = [];
    const root = new Process(rootKey, m.argv, env, rootFds, m.cwd || '/');
    if (m.uid !== undefined) { const u = m.uid | 0; root.cred = { uid: u, euid: u, suid: u, gid: u, egid: u, sgid: u }; } // run as a non-root user
    rootProc = root;
    self.postMessage({ t: 'boot', ms: performance.now() - boot0 });
    const t0 = performance.now();
    // Live gauges for the terminal header: total wasm memory across processes,
    // live process count, and cumulative syscalls (the page derives a rate = speed).
    // (+ the walios monitor's CPU / kernel-load / per-process numbers: statsSnapshot)
    let tickAt = performance.now();
    const statsTimer = setInterval(() => {
      const now = performance.now(), lag = Math.max(0, now - tickAt - 1000); tickAt = now;
      if (dsk && (dsk.tick = (dsk.tick | 0) + 1) % (DSK_TICK_MS / 1000) === 0) dskSync('tick');
      try { self.postMessage(Object.assign(statsSnapshot(t0), { lag: Math.round(lag) })); } catch (_) {}
    }, 1000);
    let code;
    try { code = await root.run(); }
    finally { runOn = false; slotFreed(); clearInterval(statsTimer); try { self.postMessage(Object.assign(statsSnapshot(t0), { lag: 0, done: true })); } catch (_) {} }
    for (let i = 0; pendingLinks.size && i < 100000; i++) {   // pending link() copies (see pendingLinks)
      const pb = pendingLinks.keys().next().value;
      try { linkMaterialize(pb); } catch (_) { const pl = pendingLinks.get(pb); if (pl) clearTimeout(pl.timer); pendingLinks.delete(pb); }
    }
    if (opfsBr) { try { opfsBr.call(OFS.RELEASE, 0, 0, 0, null); } catch {}
      for (const f of files.values()) { if (f.brRel) { clearTimeout(f.brRel); f.brRel = 0; } if (f.brId) f.brId = 0; } }
    if (dsk) await dskSync('run-end');
    straceFlush();
    self.postMessage({ t: 'exit', code: exitCodeOf(code), ms: performance.now() - t0, syscalls: syscallTotal, procs: procCount });
  } catch (e) {
    post('[host] fatal: ' + (e.stack || e) + '\n', 2);
    self.postMessage({ t: 'exit', code: 127, ms: 0, syscalls: syscallTotal, procs: procCount });
  }
};
