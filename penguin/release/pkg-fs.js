// walios's packages and host calls for Penguin: one virtio-fs device (FUSE 7.x), mounted at /.walios. See notes/pkg-host.md.
//   run/<name>        the program the manifest names: fetched, converted for the shared memory and its companion tars unpacked on the first lookup
//   hostcall/<sid>    a channel: request lines in, reply lines out. /dev/hostcall links to hostcall/<sid>; <sid> is any name (the conversation;
//                     '-' = none) and comes with each request. Every open gets its own channel (see below)
//   ctl, ack, tar/<n> the guest helper's commands (it reads), its answers (it writes) and the tars it unpacks. Two files: one fd for both
//                     shares one offset, and the helper's answer was written over the commands queued behind the one it ran
//
// Channels without direct I/O: FUSE's direct I/O needs the program's pages pinned, which this kernel cannot do (a wasm program's memory is
// not the kernel's): every write ended in EFAULT. So a channel is an ordinary cached file that only grows: what the program writes, then the
// replies behind it. Its size is asked for (GETATTR, attributes are never kept) when a read goes past the end; while a request of the channel is
// unanswered, that question waits for the reply (at most WAIT ms, then the read finds nothing new and returns 0 bytes; walios's clients read
// again after an empty read). Waiting is kept short because virtio-fs passes no interrupts: a waiting program cannot be stopped, not even by
// SIGKILL, until it is answered. Each lookup of hostcall/<sid> makes a new node and its name is never kept, so each open has its own file.
import { VirtioDevice, public_handle } from './host/dist/virtio/device.js';

const td = new TextDecoder(), te = new TextEncoder(), WAIT = 2000;
const ENOENT = 2, EIO = 5, EACCES = 13, EINVAL = 22, ENOSYS = 38, ENOTDIR = 20, EISDIR = 21, EROFS = 30;
const DIR = 0o040000, REG = 0o100000, T0 = 1700000000;
const fail = (errno, msg) => Object.assign(new Error(msg || 'errno ' + errno), { errno });

export function pkgFs(api) {
  // api: { program(name) -> Promise<Uint8Array|null>|null, tar(n) -> Uint8Array, names() -> [names], hostcall(frame, reply(o), sid), ctl: { line(s), opened(ch), closed(ch) } }
  let ino = 2; const nodes = new Map(), byKey = new Map();
  const mk = (key, mode, more) => { let n = key && byKey.get(key); if (n) return n; n = { ino: ino++, key, mode, size: 0, ...more }; nodes.set(n.ino, n); if (key) byKey.set(key, n); return n; };
  const root = { ino: 1, key: '/', mode: DIR | 0o755, size: 0 }; nodes.set(1, root);
  const run = mk('/run', DIR | 0o755), tars = mk('/tar', DIR | 0o755), hcDir = mk('/hostcall', DIR | 0o755), ctl = mk('/ctl', REG | 0o600, { ch: chan(true, '') }), ack = mk('/ack', REG | 0o600, { ch: Object.assign(chan(true, ''), { sink: true }) });
  const handles = new Map(); let fh = 1;
  const lib = api.lib ? api.lib.attach(mk) : null;   // lib/: companion tars as read-only files (pkg-lazy.js)

  // A channel: its bytes (writes where they were written, replies appended), whether a reply came since the size was last told.
  function chan(isCtl, sid) { return { ctl: isCtl, sid, buf: new Uint8Array(1024), len: 0, gen: 0, pend: 0, in: '', waits: [], opened: 0,
    out: [], deliver(s) { this.out.push(te.encode(s)); for (const w of this.waits.splice(0)) w(); },
    // replies join the file only when its reader asks for the size: by then the reader's own writes are in, and the replies land behind them
    flush() { if (!this.out.length) return false; for (const b of this.out.splice(0)) { grow(this, this.len + b.length); this.buf.set(b, this.len); this.len += b.length; } this.gen++; return true; } }; }
  const grow = (c, n) => { if (n > c.buf.length) { const b = new Uint8Array(Math.max(n, c.buf.length * 2)); b.set(c.buf.subarray(0, c.len)); c.buf = b; } };

  async function lookup(dir, name) {
    if (dir === root) return { run, tar: tars, ctl, ack, hostcall: hcDir, ...(lib && { lib }) }[name] || null;
    if (dir === lib || dir.lib) return api.lib.lookup(dir, name);
    if (dir === hcDir) return mk(null, REG | 0o666, { ch: chan(false, name === '-' ? '' : name), temp: true });
    if (dir === run) { const p = api.program(name); if (!p) return null; const bytes = await p; if (!bytes) return null;
      // pg-mem-opt4: the node keeps no bytes; a read asks for the program again (kept by pkg-worker.js while used, else from Cache Storage)
      return mk('/run/' + name + '\0' + bytes.length + '\0' + (bytes.uid || ''), REG | 0o755, { size: bytes.length, read: async (off, want) => { const b = await api.program(name); if (!b) throw fail(EIO); if (off + want >= b.length) api.read?.(name, b);   // Linux has it all now (its page cache)
        return b.subarray(Math.min(off, b.length), Math.min(off + want, b.length)); } }); }
    if (dir === tars) { const b = api.tar(name); return b ? mk('/tar/' + name + '\0' + b.length, REG | 0o444, { bytes: b, temp: true }) : null; }
    return null;
  }
  const size = (n) => (n.ch ? n.ch.len : n.bytes ? n.bytes.length : n.size || 0);
  function listing(n) {
    if (n === root) return [['run', run], ['tar', tars], ['hostcall', hcDir], ['ctl', ctl], ['ack', ack], ...(lib ? [['lib', lib]] : [])];
    if (n === lib || n.lib) return api.lib.list(n);
    if (n === run) return api.names().map((x) => [x, null]);
    return [];
  }
  // the size of a channel; waits for a reply while the channel has a request without one (the helper's channel: always)
  async function chanSize(c) {
    if (!c.out.length && c.opened && ((c.ctl && !c.sink) || c.pend > 0)) await new Promise((r) => { const t = setTimeout(r, WAIT); c.waits.push(() => { clearTimeout(t); r(); }); });
    c.flush(); return c.len;
  }
  function write(n, off, data) {
    const c = n.ch; if (!c) throw fail(EACCES);
    if (off + data.length > c.len) { grow(c, off + data.length); c.len = off + data.length; } c.buf.set(data, off);
    c.in += td.decode(data, { stream: true }); let nl;
    while ((nl = c.in.indexOf('\n')) >= 0) { const line = c.in.slice(0, nl).trim(); c.in = c.in.slice(nl + 1); if (!line) continue; if (c.ctl) api.ctl.line(line); else frame(c, line); }
    return data.length;
  }
  function frame(c, raw) {
    let plain = false, f = null; if (raw.startsWith('\x02')) raw = raw.slice(1, raw.endsWith('\x03') ? -1 : undefined);
    try { f = JSON.parse(td.decode(Uint8Array.from(atob(raw), (x) => x.charCodeAt(0)))); } catch { try { f = JSON.parse(raw); plain = true; } catch { return; } }
    if (!f || f.t !== 'call') return;
    c.pend++; let done = false;
    const reply = (o) => { if (done) return; done = true; c.pend--; const body = JSON.stringify(Object.assign({ t: 'reply', id: f.id }, o)); c.deliver((plain ? body : '\x02' + b64(body) + '\x03') + '\n'); };
    try { api.hostcall(f, reply, c.sid); } catch (e) { reply({ ok_call: false, error: String(e.message || e) }); }
  }

  // ---- FUSE
  class Out { constructor() { this.b = new Uint8Array(256); this.v = new DataView(this.b.buffer); this.n = 16; }
    need(k) { if (this.n + k > this.b.length) { const b = new Uint8Array(Math.max(this.b.length * 2, this.n + k)); b.set(this.b); this.b = b; this.v = new DataView(b.buffer); } const o = this.n; this.n += k; return o; }
    u32(x) { const o = this.need(4); this.v.setUint32(o, x >>> 0, true); return this; } u64(x) { const o = this.need(8); this.v.setUint32(o, x >>> 0, true); this.v.setUint32(o + 4, Math.floor(x / 4294967296), true); return this; }
    zero(k) { const o = this.need(k); this.b.fill(0, o, this.n); return this; } bytes(a) { const o = this.need(a.length); this.b.set(a, o); return this; }
    pad() { return this.zero(-this.n & 7); } }   // need() may replace b: always call it first
  // a channel's time changes with every reply, so Linux drops what it cached of it
  const attr = (o, n, sz) => { const t = n.ch ? T0 + n.ch.gen : T0; o.u64(n.ino).u64(sz).u64(Math.ceil(sz / 512)).u64(t).u64(t).u64(t).u32(0).u32(0).u32(0).u32(n.mode).u32(n.mode & DIR ? 2 : 1).u32(0).u32(0).u32(0).u32(4096).u32(0); };
  // names: run/ is looked up again at every exec (apk add may change a program), channels never kept; attributes of channels never kept
  const entry = (o, n, ev) => { const k = n.lib ? 86400 : 0; o.u64(n.ino).u64(0).u64(k || ev).u64(k || (n.ch ? 0 : 1)).u32(0).u32(0); attr(o, n, size(n)); };   // lib/ never changes: kept a day
  const nodeOf = (id) => { const n = nodes.get(id); if (!n) throw fail(ENOENT); return n; };
  const forget = (id) => { const n = nodes.get(id); if (n?.temp && !n.ch?.opened) { nodes.delete(id); } };

  async function op(code, v, b, inSegs, o) {
    const u32 = (a) => v.getUint32(40 + a, true), u64 = (a) => u32(a) + u32(a + 4) * 4294967296, id = v.getUint32(16, true);
    const str = (a) => { let e = 40 + a; while (e < b.length && b[e]) e++; return td.decode(b.subarray(40 + a, e)); };
    switch (code) {
      case 26: { const want = u32(12); let f = 0; for (const bit of [0, 5, 18, 22, 23, 24]) if (want & (1 << bit)) f |= 1 << bit;   // ASYNC_READ BIG_WRITES PARALLEL_DIROPS MAX_PAGES CACHE_SYMLINKS NO_OPENDIR_SUPPORT
        o.u32(7).u32(Math.min(u32(4), 45)).u32(1 << 20).u32(f >>> 0).u32(64 | (48 << 16)).u32(1 << 20).u32(1).u32(256).u32(0).u32(0).u32(0).zero(20); return; }
      case 1: { const d = nodeOf(id), n = await lookup(d, str(0)); if (!n) throw fail(ENOENT); entry(o, n, d === root ? 1 : 0); return; }
      case 2: forget(id); return -1;
      case 42: for (let i = 0, c = u32(0); i < c; i++) forget(u32(8 + i * 16)); return -1;
      case 3: case 4: { const n = nodeOf(id), sz = n.ch ? await chanSize(n.ch) : size(n); o.u64(n.lib ? 86400 : n.ch ? 0 : 1).u32(0).u32(0); attr(o, n, sz); return; }   // SETATTR (O_TRUNC of a channel) changes nothing
      case 14: { const n = nodeOf(id); if (n.mode & DIR) throw fail(EISDIR); const h = { n, id: fh++ }; handles.set(h.id, h);
        if (n.ch) { if (!n.ch.opened++ && n.ch.ctl && !n.ch.sink) api.ctl.opened(n.ch); } o.u64(h.id).u32(n.ch ? 0 : 2).u32(0); return; }   // KEEP_CACHE for programs and tars
      case 15: { const h = handles.get(u64(0)), off = u64(8), want = u32(16); if (!h) throw fail(EINVAL); const n = h.n;
        if (n.read) { o.bytes(await n.read(off, want)); return; }
        const src = n.ch ? n.ch.buf.subarray(0, n.ch.len) : n.bytes || new Uint8Array(0); o.bytes(src.subarray(Math.min(off, src.length), Math.min(off + want, src.length))); return; }
      case 16: { const h = handles.get(u64(0)); if (!h) throw fail(EINVAL); const off = u64(8), sz = u32(16), data = new Uint8Array(sz); let k = 0, skip = 80;
        for (const s of inSegs) { if (skip >= s.length) { skip -= s.length; continue; } const p = s.subarray(skip, skip + sz - k); data.set(p, k); k += p.length; skip = 0; if (k >= sz) break; }
        o.u32(write(h.n, off, data)).u32(0); return; }
      case 18: { const h = handles.get(u64(0)); if (h) { handles.delete(h.id); const c = h.n.ch; if (c && !--c.opened) { if (c.ctl && !c.sink) api.ctl.closed(c); for (const w of c.waits.splice(0)) w(); } } return; }
      case 5: { const n = nodeOf(id); if (n.link === undefined) throw fail(EINVAL); o.bytes(te.encode(n.link)); return; }   // READLINK
      // OPENDIR: a folder of lib/ gains names when a tar is added to its view (Python's second bundle in /site-packages), so Linux keeps no listing of it;
      // every other folder is kept as before (CACHE_DIR | KEEP_CACHE, what Linux does by itself when OPENDIR is not answered, which it then asks no more)
      case 27: { const n = nodeOf(id); o.u64(0).u32(n.lib || n.libTop ? 0 : 10).u32(0); return; }
      case 25: case 29: case 20: case 38: return;
      case 17: o.u64(0).u64(0).u64(0).u64(0).u64(0).u32(4096).u32(255).u32(4096).u32(0).zero(24); return;
      case 28: { const n = nodeOf(id); if (!(n.mode & DIR)) throw fail(ENOTDIR); const from = u64(8), max = 16 + u32(16), l = [['.', n], ['..', root], ...listing(n)];
        for (let i = from; i < l.length; i++) { const [name, c] = l[i], nb = te.encode(name), len = (24 + nb.length + 7) & ~7; if (o.n + len > max) break;
          o.u64(c ? c.ino : 0x7fffffff).u64(i + 1).u32(nb.length).u32(c ? (c.mode >> 12) & 15 : 8).bytes(nb).pad(); } return; }
      default: throw fail(nodes.get(id)?.lib && [6, 8, 9, 10, 11, 12, 13, 21, 24, 35, 43, 45].includes(code) ? EROFS : ENOSYS);   // changes in lib/: read-only
    }
  }

  function handle(chain) {
    const inS = [], out = []; for (const x of chain) (x.writable ? out : inS).push(x.array);
    const head = new Uint8Array(40); { let k = 0; for (const s of inS) { if (k >= 40) break; const p = s.subarray(0, 40 - k); head.set(p, k); k += p.length; } }
    const hv = new DataView(head.buffer), code = hv.getUint32(4, true), len = code === 16 ? 80 : Math.min(hv.getUint32(0, true), 4096 + 40), b = new Uint8Array(len);
    { let k = 0; for (const s of inS) { if (k >= len) break; const p = s.subarray(0, len - k); b.set(p, k); k += p.length; } }
    const o = new Out();
    let done = (r, e) => { if (r === -1 && !e) return chain.release(0); if (e && !e.errno) console.error('[pkg]', e);
      const total = e ? 16 : o.n; o.v.setUint32(0, total, true); o.v.setInt32(4, e ? -(e.errno || EIO) : 0, true); o.b.set(b.subarray(8, 16), 8);
      const src = o.b.subarray(0, total); let k = 0; for (const s of out) { if (k >= src.length) break; const p = src.subarray(k, k + s.byteLength); s.set(p); k += p.length; } chain.release(total); };
    if (api.trace) { const id = hv.getUint32(16, true), n = nodes.get(id); if (n) { const t = performance.now(); api.trace(`> ${code} ${id} len=${n.ch?.len} out=${n.ch?.out.length}`); const d0 = done; done = (r, e) => { api.trace(`< ${code} ${id} ${Math.round(performance.now() - t)} ms len=${n.ch?.len}${e ? ' err ' + e.errno : ''}`); d0(r, e); }; } }
    let p; try { p = op(code, new DataView(b.buffer), b, inS, o); } catch (e) { done(0, e); return null; }
    return p.then((r) => done(r), (e) => done(0, e));
  }

  const config = new Uint8Array(40); config.set(te.encode('walios')); new DataView(config.buffer).setUint32(36, 1, true);
  class Dev extends VirtioDevice { constructor() { super({ id: 26, queues: 2, config, views: true }); }
    kick(_q, queue) { for (const chain of queue) { const p = handle(chain); if (p) this.spawn(p); } }
    reset() { handles.clear(); } }
  return { device: public_handle(new Dev(), {}) };
}
export function b64(s) { const b = te.encode(s); let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(bin); }
