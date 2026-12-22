import { releaseFile } from '../release-files.js';
// Penguin's core: one Linux machine that serves many conversations, each with walios's kernel messages
// (kernel/wali-worker.js of walios: run, stdin, killall, ... -> boot, out, exit, ...).
//
//   const mach = await startMachine({ base, plugs });     // boots Linux once
//   const s = mach.session(sid, (msg, transfer) => ...);   // a conversation; s.handle(msg) for each message it gets
//   s.end();                                               // its processes and its files in RAM go
//
// Inside Linux, /sbin/pengd (pengd.c) starts every run as a process of its own with its own pipes, and talks to this file by frames on
// the second virtio console. Each conversation is a mount namespace with an overlay over the shared base (guest/session.sh),
// held by one sleeping process; its runs enter it with nsenter. A conversation's processes are the ones in its namespace.
//
// Plug points for the other parts (files, packages, host calls, network, X11): see plugs.js. A plug may give devices and boot
// arguments, shell lines run once after boot, shell lines for each conversation's namespace, work before each run, and handlers
// for walios messages; the stubs in plugs.js answer every message the others will take over.
import { bootMachine, consoleDevice, entropyDevice } from '../host/dist/index.js';
import { stubs } from './plugs.js';

const te = new TextEncoder(), td = new TextDecoder(), APPLET_S = '#!busybox applet\n', APPLET = te.encode(APPLET_S);
const HERE = new URL('.', import.meta.url);

// ---- frames (pengd.c) ----
function encodeFrame(type, id, payload = new Uint8Array(0), aux = 0) {
  const f = new Uint8Array(12 + payload.length), v = new DataView(f.buffer);
  v.setUint32(0, payload.length, true); f[4] = type.charCodeAt(0); f[5] = aux; v.setUint32(8, id >>> 0, true); f.set(payload, 12); return f;
}
const nulList = (a) => a.map((s) => s + '\0').join('');
const u32 = (...n) => { const b = new Uint8Array(4 * n.length), v = new DataView(b.buffer); n.forEach((x, i) => v.setInt32(4 * i, x | 0, true)); return b; };
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, b) => n + b.length, 0)); let p = 0; for (const b of a) { o.set(b, p); p += b.length; } return o; };
export const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

// ---- a small ustar writer: files, dirs (GNU long names for long paths) ----
function tarOf(entries) {
  const parts = [], hdr = (name, size, mode, type, link = '') => {
    const h = new Uint8Array(512), put = (s, o, n) => h.set(te.encode(s).subarray(0, n), o), oct = (v, o, n) => put(v.toString(8).padStart(n - 1, '0') + '\0', o, n);
    put(name, 0, 100); oct(mode, 100, 8); oct(0, 108, 8); oct(0, 116, 8); oct(size, 124, 12); oct(Math.floor(Date.now() / 1000), 136, 12);
    h.fill(32, 148, 156); h[156] = type.charCodeAt(0); put(link, 157, 100); put('ustar\0', 257, 6); put('00', 263, 2);
    let s = 0; for (const b of h) s += b; put(s.toString(8).padStart(6, '0') + '\0 ', 148, 8); return h; };
  const pad = (n) => new Uint8Array((512 - (n % 512)) % 512);
  for (const e of entries) {
    const name = e.path.replace(/^\/+/, ''), nb = te.encode(name);
    if (nb.length > 99) { const l = cat(nb, new Uint8Array(1)); parts.push(hdr('././@LongLink', l.length, 0, 'L'), l, pad(l.length)); }
    if (e.dir) parts.push(hdr(name + '/', 0, e.mode ?? 0o755, '5'));
    else { const d = e.data; parts.push(hdr(name, d.length, e.mode ?? 0o644, '0'), d, pad(d.length)); }
  }
  parts.push(new Uint8Array(1024)); return cat(...parts);
}
async function gunzip(buf) { return new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()); }
async function sha(b) { const d = new Uint8Array(await crypto.subtle.digest('SHA-1', b)); return Array.from(d, (x) => x.toString(16).padStart(2, '0')).join(''); }

// ---- 'pkg:NAME' files, as walios's kernel finds them: the run message's package index and mirrors ----
const indexes = new Map();
export async function fetchArt(url, packages) {
  if (typeof url !== 'string' || !url.startsWith('pkg:')) return fetch(url);
  if (!packages?.index) throw new Error(url + ': no package index in the run message');
  let idx = indexes.get(packages.index); if (!idx) { idx = fetch(packages.index).then((r) => r.json()); indexes.set(packages.index, idx); idx.catch(() => indexes.delete(packages.index)); }
  const name = url.slice(4).replace(/\?.*$/, ''), f = (await idx).files?.[name]; if (!f) throw new Error(name + ': not in the package index');
  let last; for (const m of packages.mirrors || []) { if (!f[m]) continue; try { const r = await fetch(f[m]); if (r.ok) return r; last = new Error('HTTP ' + r.status); } catch (e) { last = e; } }
  throw last || new Error(name + ': on no mirror');
}

// Linux's RAM (notes/memory.md, pg-mem-caps): fixed, as on a real machine, instead of 4 GB. Browsers never give a wasm memory's pages back, so
// without it one heavy moment (a big file read or written) would fill Linux's cache and be paid for until the tab closes; with it Linux reclaims
// its cache. Generous: XFCE's unpacked packages alone are about 1 GB that Linux cannot reclaim (it ran with 1,536 MB, not with 1,280).
// The programs' memory (the pool) has no such ceiling: a number tuned to some workloads would give a user ENOMEM where walios succeeds.
export const DEFAULT_KERNEL_MB = 2048;
export async function startMachine(o = {}) {
  const plugs = [...(o.plugs || []), stubs], log = o.log || (() => {});
  // kernelMB: Linux's RAM in MB (DEFAULT_KERNEL_MB); 0: 4 GB as before
  const KERNEL_MB = o.kernelMB ?? DEFAULT_KERNEL_MB;
  const T0 = performance.now(), BLOCKS = o.blocks ?? 4095, cpus = o.cpus || 1;   // each virtual CPU brings 6 kernel threads, each a worker of 5 to 8 MB, and about 20 MB of kernel memory (notes/memory.md); more with { cpus }
  // the shared memory every program lives in, and the worker that moves waiting programs out when it is full
  let pool, sw, P;
  if (o.restMs !== undefined) globalThis.PENGUIN_REST_MS = o.restMs; if (o.restKeep !== undefined) globalThis.PENGUIN_REST_KEEP = o.restKeep;   // idle workers kept when the machine rests (host/dist/fast.js)
  if (o.workerPool ?? 8) { globalThis.WORKER_POOL = o.workerPool ?? 8; await (await import('../host/dist/platform.js')).preparePool(); }
  if (BLOCKS) { P = await import('../host/dist/pool.js'); pool = P.createPool(Math.min(65535, BLOCKS * 16));
    sw = new Worker(new URL('../host/dist/swap-worker.js', import.meta.url), { type: 'module' }); sw.postMessage({ ...pool, file: false }); await new Promise((r) => { sw.onmessage = r; }); }
  const initcpio = o.initcpio || new Uint8Array(await (await releaseFile(new URL(/AppleWebKit/.test(navigator.userAgent) && !/Chrom|Android/.test(navigator.userAgent) ? 'dist/init-webkit.cpio' : 'dist/init.cpio', HERE))).arrayBuffer());
  const extra = { devices: [], args: [] };
  for (const p of plugs) { const r = await p.setup?.({ post: o.post, log }); if (r) { extra.devices.push(...(r.devices || [])); extra.args.push(...(r.args || [])); } }

  // the control console: frames both ways
  let toGuest; const input = new ReadableStream({ start(c) { toGuest = c; } });
  const runs = new Map(), asks = new Map(); let nextId = 1, buf = new Uint8Array(0), hello; const ready = new Promise((r) => { hello = r; });
  const output = new WritableStream({ write(b) {
    buf = buf.length ? cat(buf, b) : new Uint8Array(b);
    let o2 = 0; const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    while (buf.length - o2 >= 12) { const len = v.getUint32(o2, true); if (buf.length - o2 - 12 < len) break;
      const type = String.fromCharCode(buf[o2 + 4]), aux = buf[o2 + 5], id = v.getUint32(o2 + 8, true), p = buf.slice(o2 + 12, o2 + 12 + len); o2 += 12 + len;
      got(type, aux, id, p); }
    buf = buf.slice(o2); } });
  function got(type, aux, id, p) {
    const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
    if (type === 'H') { log('[pengd] ' + td.decode(p)); hello(); return; }
    if (type === 'Q' || type === 'A') { const r = asks.get(id); asks.delete(id); r?.(type === 'A' ? dv.getUint32(0, true) : td.decode(p)); return; }
    const r = runs.get(id); if (!r) return;
    if (type === 'S') { r.pid = dv.getUint32(0, true); r.forks0 = p.length >= 8 ? dv.getUint32(4, true) : 0; r.onStart?.(r.pid); }
    else if (type === 'O') r.onOut?.(aux, p);
    else if (type === 'X') { r.code = dv.getInt32(0, true); r.forks1 = p.length >= 8 ? dv.getUint32(4, true) : 0; r.exited = true; r.onExit?.(r.code); }
    else if (type === 'D') { runs.delete(id); send('C', id); r.onDone?.(); }
  }
  const send = (type, id, payload, aux) => { if (!dead) toGuest.enqueue(encodeFrame(type, id, payload, aux)); };

  // workqueue.default_affinity_scope=system: one pool of unbound kernel workers for all CPUs instead of one per CPU (5 tasks, so 5 workers, fewer)
  const con0 = []; let con0n = 0;
  const machine = await bootMachine({ pool, cpus, kernelMB: KERNEL_MB, hibernate: o.hibernate, args: ['rdinit=/init', 'quiet', 'workqueue.default_affinity_scope=system', ...extra.args, ...(o.args || [])], initcpio,
    plugins: [consoleDevice(null, new WritableStream({ write(b) { const s = td.decode(b); con0.push(s); con0n += s.length; while (con0n > 65536) con0n -= con0.shift().length; log('[hvc0] ' + s); } })),
      consoleDevice(input, output), entropyDevice(), ...extra.devices] });
  let dead = null;
  machine.closed.then(() => { dead = new Error('the Linux machine stopped'); }, (e) => { dead = e || new Error('the Linux machine failed'); }).then(() => {
    for (const r of runs.values()) { r.onOut?.(2, te.encode('[host] fatal: ' + dead.message + '\n' + con0.join('').slice(-2000))); if (!r.exited) r.onExit?.(127); } runs.clear(); M.onDead?.(dead); });
  const bootTimeout = new Promise((_, no) => setTimeout(() => no(new Error('pengd did not start in 60 s: ' + con0.join('').slice(-1000))), 60000));
  // bare (ms): no pengd in the image (memory tests: the kernel alone); the machine counts as up after that long
  await Promise.race([o.bare ? new Promise((r) => setTimeout(r, o.bare)) : ready, bootTimeout, machine.closed.then(() => { throw dead; })]);
  const bootMs = performance.now() - T0;

  // a process: { id, pid, onStart, onOut(fd, bytes), onExit(code), onDone, stdin(b), eof(), kill(sig), winsize(c, r) }
  function spawn(argv, { env = [], pty = false, cols = 80, rows = 24 } = {}) {
    if (dead) throw dead;
    const id = nextId++, r = { id, argv };
    const head = new Uint8Array(8), v = new DataView(head.buffer); v.setUint32(0, pty ? 1 : 0, true); v.setUint16(4, cols, true); v.setUint16(6, rows, true);
    runs.set(id, r); send('R', id, cat(head, te.encode(nulList(argv) + '\0' + nulList(env) + '\0')));
    r.stdin = (b) => { b = typeof b === 'string' ? te.encode(b) : new Uint8Array(b); for (let i = 0; i < b.length; i += 65536) send('I', id, b.subarray(i, i + 65536)); };
    r.eof = () => send('E', id); r.kill = (sig) => send('K', id, u32(sig)); r.winsize = (c, w) => { const x = new Uint8Array(4), d = new DataView(x.buffer); d.setUint16(0, c, true); d.setUint16(2, w, true); send('W', id, x); };
    return r;
  }
  // a command whose output is wanted: { code, out, err }
  // raw: out and err as bytes (Uint8Array) instead of text
  function ctl(argv, { stdin, env = ['PATH=/usr/sbin:/usr/bin:/sbin:/bin'], raw = false } = {}) {
    return new Promise((yes) => { const o1 = [], o2 = []; const r = spawn(argv, { env });
      r.onOut = (fd, b) => (fd === 1 ? o1 : o2).push(b); r.onExit = (code) => { const a = cat(...o1), b = cat(...o2); yes(raw ? { code, out: a, err: b } : { code, out: td.decode(a), err: td.decode(b) }); };
      if (stdin) r.stdin(stdin); r.eof(); });
  }
  const ask = (type, payload) => new Promise((yes) => { if (dead) return yes(type === 'A' ? 0 : ''); const id = nextId++; asks.set(id, yes); send(type, id, payload); });
  // the processes of the mount namespace pid is in (pid left out): [{ pid, state, ticks, rss, comm }]
  const procs = async (pid) => (await ask('Q', u32(pid))).split('\n').filter(Boolean).map((l) => { const [p, st, t, rss, ...c] = l.split(' '); return { pid: +p, state: st, ticks: +t, rss: +rss, comm: c.join(' ') }; });
  const signalAll = (pid, sig, withPid = false) => ask('A', u32(sig, pid, withPid ? 1 : 0));

  const M = { bootMs, plugs, pool, spawn, ctl, procs, signalAll, log, sessions: new Map(), hostCfg: null, get dead() { return dead; }, cpus,
    stop: () => { machine.close?.(); sw?.terminate(); },
    // the kernel's memory: MB reserved so far (it grows by doubling) and MB of non-zero 4 KB pages; the CPUs
    memoryParts: () => { const w = new Int32Array(machine.memory.buffer); let used = 0;   // non-zero 4 KB pages: a floor for what the kernel touched
      for (let p = 0; p < w.length; p += 1024) for (let i = p, e = p + 1024; i < e; i += 4) if (w[i] | w[i + 1] | w[i + 2] | w[i + 3]) { used++; break; }
      return { kernelCapMB: KERNEL_MB, kernelMB: Math.round(machine.memory.buffer.byteLength / 1048576), kernelNonzeroMB: Math.round(used / 256), cpus }; },
    // pages of the shared memory in use (4 KB each)
    memory: () => { if (!pool) return null; const c = new Int32Array(pool.ctl); return Object.fromEntries(Object.entries(P.STATS).map(([k, i]) => [k, c[i]])); },
    session(sid, post) { sid = String(sid); if (!/^[\w.-]{1,64}$/.test(sid) || M.sessions.has(sid)) sid = 'c' + (M._n = (M._n || 0) + 1) + '-' + sid.replace(/[^\w.-]/g, '').slice(0, 40);
      const s = new Session(M, sid, post); M.sessions.set(s.sid, s); return s; },
    // the base files (the run message's first tar), once for the machine, before any conversation has its own view
    base(url, prefix, packages) { return (M._base ??= (async () => { M.baseUrl = url; await M.untar(null, url, prefix, packages); })()); },
    async untar(holder, url, prefix, packages) {
      const r = await fetchArt(url, packages); if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
      let b = new Uint8Array(await r.arrayBuffer()); if (b[0] === 0x1f && b[1] === 0x8b) b = await gunzip(b);
      const dir = prefix || '/', res = await ctl([...enter(holder), '/bin/sh', '-c', `mkdir -p ${q(dir)} && tar xf - -C ${q(dir)}`], { stdin: b });
      if (res.code) throw new Error(`${url}: tar: ${res.err.trim()}`);
    },
  };
  // shell lines of the plugs, once after boot (the packages helper, mounts every conversation shares)
  if (!o.bare) for (const p of plugs) { const lines = p.initLines?.(M); if (lines) { const r = await ctl(['/bin/sh', '-c', lines]); if (r.code) log('[plug ' + p.name + '] init: ' + r.err); } }
  return M;
}
// argv prefix that runs a command inside a conversation (holder: its holding process; null: the base)
const enter = (holder) => (holder ? ['/usr/bin/nsenter', '-t', String(holder), '-m', '-r', '-w'] : []);

// ---- one conversation: walios's messages in, walios's messages out ----
export class Session {
  constructor(mach, sid, post) { Object.assign(this, { mach, sid, post, holder: 0, cur: null, cols: 120, rows: 40, seeded: new Map(), tarsDone: new Set(), plug: {}, ended: false }); }
  send(m, transfer) { if (!this.ended) try { this.post(m, transfer); } catch (_) {} }
  // the holding process of this conversation's namespace, made on first use
  ensure() {
    return (this._holder ??= (async () => {
      const setup = (await Promise.all(this.mach.plugs.map((p) => p.sessionLines?.(this)))).filter(Boolean).join('\n');
      const r = await this.mach.ctl(['/bin/sh', '/usr/lib/penguin/session.sh', this.sid, setup]);
      const pid = parseInt(r.out, 10); if (!(pid > 0)) { this._holder = null; throw new Error('no namespace for this conversation: ' + (r.err || r.out).trim()); }
      return (this.holder = pid);
    })());
  }
  handle(m) {
    if (!m || typeof m !== 'object' || this.ended) return;
    for (const p of this.mach.plugs) { const h = p.messages?.[m.t]; if (h) { const r = h(this, m); if (r !== undefined) return r; } }   // a handler that returns undefined passes on
    switch (m.t) {
      case 'host-cfg': this.mach.hostCfg = m; this.cfg = m; return;
      case 'run': return this.run(m);
      case 'stdin': { const b = typeof m.data === 'string' ? te.encode(m.data) : new Uint8Array(m.data); if (this.cur) this.cur.stdin(b); else (this.early ??= []).push(b); return; }
      case 'stdin-eof': if (this.cur) { if (!this.cur.pty) this.cur.eof(); } else this.earlyEof = true; return;
      case 'winsize': if (m.cols) this.cols = m.cols; if (m.rows) this.rows = m.rows; if (this.cur?.pty) this.cur.winsize(this.cols, this.rows); return;
      case 'sigint': if (this.cur?.pty) this.cur.stdin(new Uint8Array([3])); else this.cur?.kill(2); return;
      case 'killall': return this.killall();
      case 'stopall': case 'contall': return this.stopCont(m.t === 'stopall');
      case 'kstats': return this.stats(this.cur?.t0 ?? performance.now()).then((r) => this.send({ ...r, t: 'kstats', id: m.id }));
    }
  }
  async run(m) {
    const t0 = performance.now(), M = this.mach;
    const r = { t0, pty: !!m.pty }; this.cur = r; this.gen = (this.gen || 0) + 1; if (m.cols) this.cols = m.cols; if (m.rows) this.rows = m.rows;
    const fail = (e) => { this.send({ t: 'out', fd: 2, s: '[host] fatal: ' + ((e && e.stack) || e) + '\n' }); this.send({ t: 'exit', code: 127, ms: 0, syscalls: 0, procs: 0 }); if (this.cur === r) this.cur = null; };
    try {
      const tars = m.tars || [];
      if (tars.length && (!M.baseUrl || M.baseUrl === tars[0][0])) await M.base(tars[0][0], tars[0][1], m.packages);   // the base: shared by every conversation
      const holder = await this.ensure();
      for (const p of M.plugs) await p.beforeRun?.(this, m);
      // the run's other tars, then blob: tars (a host's saved snapshot of the conversation, walios's order). An unreadable snapshot must not stop
      // every run of the conversation (walios's iPhone exit-127 loop): it is skipped, the host is told (vm-snap-bad, it drops it), the run starts cold
      for (const [url, prefix] of tars) if (url !== M.baseUrl && !this.tarsDone.has(url) && !/^blob:/.test(url)) { await M.untar(holder, url, prefix, m.packages); this.tarsDone.add(url); }
      for (const [url, prefix] of tars) if (/^blob:/.test(url) && !this.tarsDone.has(url)) { this.tarsDone.add(url);
        try { await M.untar(holder, url, prefix, m.packages); } catch (e) { this.send({ t: 'out', fd: 2, s: '[host] saved kernel snapshot unreadable, starting cold: ' + ((e && e.message) || e) + '\n' }); this.send({ t: 'vm-snap-bad' }); } }
      await this.seed(m.blobs, m.links);
      if (this.ended || this.cur !== r) return;
      const env = Object.entries(m.env || {}).map(([k, v]) => k + '=' + v);
      const argv = m.argv && m.argv.length ? m.argv.map(String) : ['sh'];
      const p = M.spawn([...enter(holder), '/bin/sh', '-c', 'cd -- "$0" 2>/dev/null || cd /; exec "$@"', m.cwd || '/', ...argv], { env, pty: r.pty, cols: this.cols, rows: this.rows });
      Object.assign(r, p); r.stdin = p.stdin; r.eof = p.eof; r.kill = p.kill; r.winsize = p.winsize;
      const dec = { 1: new TextDecoder(), 2: new TextDecoder() };
      p.onOut = (fd, b) => { const s = dec[fd === 2 ? 2 : 1].decode(b, { stream: true }); if (s) this.send({ t: 'out', fd: fd === 2 ? 2 : 1, s }); };
      for (const b of this.early || []) p.stdin(b); this.early = null; if (this.earlyEof && !r.pty) p.eof(); this.earlyEof = false;
      this.send({ t: 'boot', ms: performance.now() - t0 });
      const t1 = performance.now();
      const tick = setInterval(() => this.stats(t1).then((s) => this.send(s)), 1000);
      p.onExit = async (code) => {
        clearInterval(tick);
        for (const pl of M.plugs) try { await pl.afterRun?.(this, m, code); } catch (e) { this.send({ t: 'out', fd: 2, s: '[host] ' + (pl.name || 'plug') + ' after the run: ' + ((e && e.message) || e) + '\n' }); }   // before 'exit', as walios's end-of-run disk pass
        for (const fd of [1, 2]) { const s = dec[fd].decode(); if (s) this.send({ t: 'out', fd, s }); }
        this.stats(t1).then((s) => this.send({ ...s, done: true }));
        this.send({ t: 'exit', code, ms: performance.now() - t1, syscalls: 0, procs: Math.max(1, (p.forks1 || 0) - (p.forks0 || 0)) });
        if (this.cur === r) this.cur = null;
      };
    } catch (e) { fail(e); }
  }
  // the run message's blobs and links, written into this conversation's files; unchanged ones are not written again
  async seed(blobs, links) {
    const files = [], applets = [];
    for (const [p0, b] of Object.entries(blobs || {})) { const p = '/' + String(p0).replace(/^\/+/, '');
      const u = b instanceof ArrayBuffer ? new Uint8Array(b) : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : te.encode(String(b));
      if (u.length === APPLET.length && td.decode(u) === APPLET_S) { if (!this.seeded.has(p)) { this.seeded.set(p, 1); applets.push(p); } continue; }
      const h = u.length + ':' + await sha(u); if (this.seeded.get(p) === h) continue; this.seeded.set(p, h);
      files.push({ path: p, data: u, mode: u[0] === 0x23 && u[1] === 0x21 ? 0o755 : 0o644 }); }
    const ln = Object.entries(links || {}).filter(([p]) => !this.seeded.has('@' + p)).map(([p, t]) => { this.seeded.set('@' + p, 1); return `[ -e ${q(p)} ] || [ -L ${q(p)} ] || { mkdir -p "$(dirname ${q(p)})"; ln -s ${q(t)} ${q(p)}; }`; });
    // walios's marker for a busybox applet's file (walios-backend.js toolBlobs): here a link to busybox where nothing is (the base has them all)
    if (applets.length) ln.push('for p in ' + applets.map(q).join(' ') + '; do [ -e "$p" ] || [ -L "$p" ] || { mkdir -p "${p%/*}"; ln -s /bin/busybox "$p"; }; done');
    if (!files.length && !ln.length) return;
    const r = await this.mach.ctl([...enter(this.holder), '/bin/sh', '-c', (files.length ? 'tar xf - -C / || exit 1\n' : '') + ln.join('\n')], { stdin: files.length ? tarOf(files) : undefined });
    if (r.code) { for (const f of files) this.seeded.delete(f.path); throw new Error('could not write the run\'s files: ' + r.err.trim()); }
  }
  async killall() {
    this.send({ t: 'killed-all' });
    if (!this.holder) return;
    this.cur?.kill?.(9);
    // again for 2 s, for children whose fork was in flight; a new run ends that (walios: kill generations)
    const g = this.gen; for (let i = 0; i < 10 && !this.ended && this.gen === g; i++) { await this.mach.signalAll(this.holder, 9); await new Promise((r) => setTimeout(r, 200)); }
  }
  async stopCont(stop) {
    if (!this.holder) { this.send({ t: stop ? 'stopped-all' : 'contd-all', parked: 0, live: 0, computing: 0 }); return; }
    await this.mach.signalAll(this.holder, stop ? 19 : 18);
    if (stop) await new Promise((r) => setTimeout(r, 250));
    const l = await this.mach.procs(this.holder);
    this.send({ t: stop ? 'stopped-all' : 'contd-all', parked: l.filter((p) => p.state === 'T').length, live: l.length, computing: l.filter((p) => p.state === 'R').length });
  }
  // walios's stats message, from the conversation's processes (syscalls and reqs are not counted by Linux: 0)
  async stats(t0) {
    const l = this.holder ? await this.mach.procs(this.holder) : [];
    return { t: 'stats', mem: l.reduce((n, p) => n + p.rss * 4096, 0), procs: l.length, syscalls: 0, reqs: 0, ms: performance.now() - t0, engine: 'linux',
      cores: this.mach.cpus, cpuMs: l.reduce((n, p) => n + p.ticks * 10, 0), kBusyMs: 0, running: l.filter((p) => p.state === 'R').length, threads: l.length, vfs: 0,
      list: l.map((p) => ({ pid: p.pid, comm: p.comm, mem: p.rss * 4096, cpu: p.ticks * 10, run: p.state === 'R' ? 1 : 0 })) };
  }
  // the conversation is over (its worker was terminated): every process of it, then its files in RAM
  async end() {
    if (this.ended) return; this.ended = true; this.mach.sessions.delete(this.sid);
    for (const p of this.mach.plugs) try { await p.end?.(this); } catch (_) {}
    try { await this._holder; } catch (_) {}
    if (this.holder) { this.cur?.kill?.(9); for (let i = 0; i < 3; i++) { await this.mach.signalAll(this.holder, 9, true); await new Promise((r) => setTimeout(r, 100)); } }
    await this.mach.ctl(['/bin/sh', '-c', `umount -l /run/pg/s/${this.sid}/m 2>/dev/null; rm -rf /run/pg/s/${this.sid}`]);
  }
}
