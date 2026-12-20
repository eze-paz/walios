// The relay side of net-router.js through walios's own network worker (kernel/wisp-worker.js, unchanged): the same carrier as net-wisp.js,
// but instead of a WebSocket of its own it uses the SharedArrayBuffer that walios gives its kernel ({t:'wisp-sab', sab}).
//
// That buffer carries one request at a time: [0] request number, [1] answered number, [2] op, [3..5] arguments, [6] result, [7] second result,
// bytes from offset 32 (64 KB), and at its end, when it is big enough, a readiness table: one slot of [id, state] per socket, state 1 = something to read
// or closed. The worker writes that table without waking anybody, so this side looks at it: often while data flows, rarely when nothing happens.
// A RECV is asked only for a socket the table calls readable, since the worker answers RECV only once there is data, and would hold every other request meanwhile.
//
// What walios's worker cannot say, and how it is handled (the same as net-wisp.js with a WISP 1 relay):
// - "connected": a connection counts as made after `grace` ms without a close (at once for a destination that sent data within `trust` ms);
//   a refusal that comes later shows as a reset.
// - "I have finished sending" (half close): once Linux has, the connection is closed when nothing has come back for `linger` ms.
// - why a connection closed: every close reads as a normal end; one that closes before any data and within `grace` reads as "refused".
// - walios's relay takes 32 streams on its one WebSocket, and refuses more: here at most `perSocket` connections are open at once, and further
//   ones wait for a place, up to `openTimeout` ms, then count as refused.
// Names: Linux asks 1.1.1.1 (its /etc/resolv.conf), and the worker answers every UDP query to port 53 itself, as on walios. Other UDP goes
// nowhere unless the worker has a local relay (walios's desktop app).
const OP = { CONNECT: 1, SEND: 2, RECV: 3, CLOSE: 4, POLL: 5, UDP: 6, SENDTO: 7, RECVFROM: 8, PING: 9, PINGPOLL: 12 };
const RMAGIC = 0x57524459, RSLOTS = 512, RBYTES = 8 + RSLOTS * 8, EAGAIN = -11, ENETUNREACH = -101;
const SLOW = new Set([OP.CONNECT, OP.SENDTO, OP.PING]);     // the worker may wait for its relay or a name: never wait for these without letting other work run
const enc = new TextEncoder();
// one turn of the event loop, without a timer's minimum delay
const ch = new MessageChannel(), turns = []; ch.port1.onmessage = () => turns.shift()?.(); ch.port1.unref?.();
const turn = () => new Promise((r) => { turns.push(r); ch.port2.postMessage(0); });
const now = () => performance.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class WispSab {
  // spin: ms this worker waits, blocked, for the answer to a quick request before it lets its other work run. fast/slow: ms between looks at the
  // readiness table while data flows, and at most when nothing has happened for a while.
  constructor({ wispSab = null, grace = 100, trust = 300e3, linger = 5000, perSocket = 30, openTimeout = 10000, spin = 1, fast = 0.05, hot = 50, slow = 20 } = {}) {
    Object.assign(this, { grace, trust, linger, perSocket, openTimeout, spin, fast, hot, slow }); this.tcp = 0; this.queue = [];
    this.noUdp = false; this.resolves = true; this.good = new Map(); this.socks = new Map(); this.jobs = []; this.running = false; this.looping = false; this.last = 0;
    this.attached = []; this.ctl = null; this.sabs = new Map(); this.cur = null; this.gen = 0; this.none = false; this.wake = new Int32Array(new SharedArrayBuffer(4)); this.dnsId = 0; this.qid = 1; this.dead = false;
    this.count = { calls: 0, recvs: 0, looks: 0, waitMs: 0 };
    if (wispSab) this.attach(wispSab);
  }
  // Several buffers, one per conversation of the tab (a walios host sends a wisp-sab per conversation and ends that worker when it drops it):
  // one is used at a time. Dropping the one in use resets its connections (those still opening fail as unreachable) and goes on with another;
  // with none left, new connections fail at once as unreachable (ENETUNREACH) until one comes. Before the first one, they wait for it up to 10 s.
  attach(sab, sid = '') {
    if (!(sab instanceof SharedArrayBuffer) || sab.byteLength < 32 + 4096) throw new Error('wisp-sab: not a SharedArrayBuffer of walios\'s wisp worker');
    this.sabs.delete(sid); this.sabs.set(sid, sab); if (!this.ctl || this.cur === sid) this.use(sid);
  }
  drop(sid = '') {
    if (!this.sabs.delete(sid) || sid !== this.cur) return;
    const c = this.ctl; this.gen++; this.ctl = null; this.cur = null; this.dnsId = 0; this.tcp = 0;
    if (c) { Atomics.add(c, 1, 1); Atomics.notify(c, 1); }   // a request waiting for the dropped worker's answer gets ENETUNREACH (run)
    for (const s of [...this.socks.values()]) s.gone(); this.socks.clear();
    const next = [...this.sabs.keys()].pop(); if (next !== undefined) this.use(next); else this.none = true;
  }
  use(sid) {
    const sab = this.sabs.get(sid); this.cur = sid; this.none = false;
    this.ctl = new Int32Array(sab, 0, 8);
    const big = sab.byteLength >= 32 + 65536 + RBYTES; this.data = new Uint8Array(sab, 32, big ? sab.byteLength - 32 - RBYTES : sab.byteLength - 32);
    this.rdy = big ? new Int32Array(sab, sab.byteLength - RBYTES, RBYTES / 4) : null;
    for (const f of this.attached.splice(0)) f(true);
  }
  ready(ms = 10000) { if (this.ctl) return Promise.resolve(true); if (this.dead || this.none) return Promise.resolve(false); return new Promise((r) => { this.attached.push(r); setTimeout(() => { const i = this.attached.indexOf(r); if (i >= 0) { this.attached.splice(i, 1); r(false); } }, ms); }); }
  // a place for one more connection on the relay's WebSocket: true, or false after openTimeout
  place() { if (this.tcp < this.perSocket) { this.tcp++; return Promise.resolve(true); } return new Promise((r) => { const e = { r, t: setTimeout(() => { this.queue.splice(this.queue.indexOf(e), 1); r(false); }, this.openTimeout) }; this.queue.push(e); }); }
  free() { const e = this.queue.shift(); if (e) { clearTimeout(e.t); e.r(true); } else if (this.tcp > 0) this.tcp--; }
  works(to) { this.good.delete(to); this.good.set(to, Date.now()); if (this.good.size > 1000) this.good.delete(this.good.keys().next().value); }
  close() { this.dead = true; for (const s of [...this.socks.values()]) s.abort(); for (const f of this.attached.splice(0)) f(false); }
  stats() { return { ...this.count, socks: this.socks.size, queued: this.jobs.length, sab: this.cur, sabs: this.sabs.size }; }

  // ---- one request at a time, in order. take: copy that many bytes of the answer (at most the result).
  call(op, a0 = 0, a1 = 0, a2 = 0, bytes = null, take = 0) { return new Promise((res) => { this.jobs.push({ op, a0, a1, a2, bytes, take, res, gen: this.gen }); if (!this.running) this.run(); }); }
  async run() {
    this.running = true;
    while (this.jobs.length) {
      const j = this.jobs.shift(), c = this.ctl, t0 = now(), g = this.gen; this.count.calls++;
      if (!c || j.gen !== g) { j.res({ res: ENETUNREACH, aux: 0, out: null }); continue; }   // asked of a buffer that was dropped since, or none
      if (j.bytes) this.data.set(j.bytes, 0);
      c[2] = j.op; c[3] = j.a0 | 0; c[4] = j.a1 | 0; c[5] = j.a2 | 0;
      const prev = Atomics.load(c, 1); Atomics.add(c, 0, 1); Atomics.notify(c, 0);
      if (this.spin > 0 && !SLOW.has(j.op)) Atomics.wait(c, 1, prev, this.spin);
      while (Atomics.load(c, 1) === prev) { const w = Atomics.waitAsync(c, 1, prev); if (w.async) await w.value; }
      if (this.gen !== g) { j.res({ res: ENETUNREACH, aux: 0, out: null }); continue; }
      const r = c[6], aux = c[7]; this.count.waitMs += now() - t0;
      j.res({ res: r, aux, out: j.take && r > 0 ? this.data.slice(0, Math.min(r, j.take)) : null });
    }
    this.running = false;
  }

  // ---- looking for sockets with something to read
  // 1 readable or closed, 0 not, -1 the table does not say (no table, or another socket has the slot)
  state(id) { const t = this.rdy; if (!t || Atomics.load(t, 0) !== RMAGIC) return -1; const i = 2 + (id % RSLOTS) * 2; if (Atomics.load(t, i) !== id) return -1; const v = Atomics.load(t, i + 1); return Atomics.load(t, i) === id ? v : -1; }
  busy() { this.last = now(); if (!this.looping) this.loop(); else { Atomics.add(this.wake, 0, 1); Atomics.notify(this.wake, 0); } }
  async loop() {
    this.looping = true;
    try {
      while (this.socks.size && !this.dead) {
        let any = false; this.count.looks++;
        for (const [id, s] of [...this.socks]) {
          if (!s.reading()) continue; let v = this.state(id);
          if (v < 0) v = (await this.call(OP.POLL, id)).res;
          if (v === 1 && this.socks.get(id) === s) { any = true; await s.pull(); }
        }
        if (any) { this.last = now(); continue; }
        // Soon after data moved, the answer to it is likely close: wait in slices of `fast` ms, blocked (a timed waitAsync sleeps a
        // millisecond or more), and let the worker's other work run between the slices. Later, wait longer and without holding the thread.
        const idle = now() - this.last, w = Atomics.load(this.wake, 0);
        if (idle < this.hot) { Atomics.wait(this.wake, 0, w, this.fast); await turn(); }
        else { const r = Atomics.waitAsync(this.wake, 0, w, Math.min(this.slow, idle / 10)); if (r.async) await r.value; }
      }
    } finally { this.looping = false; }
  }

  open(proto, host, port, h) { return proto === 'udp' ? new Udp(this, host, port, h) : new Tcp(this, host, port, h, proto === 'tls'); }

  // 0: it answered; 'net': no relay; anything else: no answer
  async ping(name, ip) {
    if (!(await this.ready())) return 'net';
    const spec = enc.encode(ip || name), { res: id } = await this.call(OP.PING, spec.length, 0, 0, spec);
    if (id < 0) return 'net';
    for (let i = 0; i < 400; i++) { const { res } = await this.call(OP.PINGPOLL, id); if (res !== EAGAIN) return res === 0 ? 0 : 1; await sleep(20); }
    return null;
  }
  // An A record through the worker's own name service (a query to port 53, as Linux sends it). An address, null: no such name, 'net': no relay.
  async resolve(name) {
    if (!(await this.ready())) return 'net';
    if (!this.dnsId) { const { res } = await this.call(OP.UDP); if (res <= 0) return undefined; this.dnsId = res; }
    const q = query(this.qid = (this.qid + 1) & 0xffff, name), addr = enc.encode('1.1.1.1|53'), b = new Uint8Array(q.length + addr.length); b.set(q); b.set(addr, q.length);
    await this.call(OP.SENDTO, this.dnsId, q.length, addr.length, b);
    if (this.state(this.dnsId) === 0) return undefined;
    const { out } = await this.call(OP.RECVFROM, this.dnsId, 4096, 0, null, 4096); if (!out || out.length < 12) return undefined;
    const code = out[3] & 15; if (code === 2) return 'net'; if (code === 3) return null; return firstA(out);
  }
}
class Tcp {
  constructor(w, host, port, h, tls) {
    Object.assign(this, { w, h, to: host + ':' + port }); this.id = 0; this.queued = 0; this.isOpen = false; this.closed = false; this.ending = false; this.finSent = false; this.heard = false; this.paused = false; this.timer = null; this.late = [];
    w.ready().then(async (ok) => {
      if (this.closed) return; if (!ok) { this.closed = true; return h.refuse('net'); }
      if (!(await w.place())) { if (!this.closed) { this.closed = true; h.refuse('refused'); } return; }
      if (this.closed) return w.free();
      const spec = enc.encode(host + '|' + port + (tls ? '|T' : '')), { res } = await w.call(OP.CONNECT, spec.length, 0, 0, spec);
      if (this.closed) { if (res > 0) w.call(OP.CLOSE, res); w.free(); return; }
      if (res <= 0) { this.closed = true; w.free(); return h.refuse(res === ENETUNREACH ? 'net' : 'refused'); }
      this.id = res; w.socks.set(res, this); w.busy();
      const g = w.good.get(this.to); if (g > Date.now() - w.trust) queueMicrotask(() => this.opened()); else this.timer = setTimeout(() => this.opened(), w.grace);
      for (const b of this.late.splice(0)) this.send(b);
    });
  }
  reading() { return !this.paused; }
  opened() { if (this.isOpen || this.closed) return; this.isOpen = true; clearTimeout(this.timer); this.h.open(); }
  write(b) { if (this.closed) return; this.queued += b.length; if (!this.id) this.late.push(b); else this.send(b); }
  send(b) {
    const W = this.w.data.length;
    for (let o = 0; o < b.length; o += W) { const part = b.subarray(o, Math.min(b.length, o + W));
      this.w.call(OP.SEND, this.id, part.length, 0, part).then(({ res }) => { this.queued -= part.length; if (this.closed) return; if (res < 0) return this.lost(); this.h.drain(); if (!this.queued && this.ending) this.finish(); }); }
    this.w.busy();
  }
  end() { if (this.closed || this.ending) return; this.ending = true; if (!this.queued) this.finish(); }
  finish() { if (this.finSent) return; this.finSent = true; this.wait(); }
  wait() { clearTimeout(this.timer); this.timer = setTimeout(() => { if (this.closed) return; this.shut(); this.h.end(); }, this.w.linger); }
  shut() { if (this.closed) return; this.closed = true; clearTimeout(this.timer); this.late = []; if (this.id) { this.w.socks.delete(this.id); this.w.call(OP.CLOSE, this.id); this.w.free(); } }
  abort() { this.shut(); }
  done() { this.shut(); }
  pause() { this.paused = true; }
  resume() { if (this.paused) { this.paused = false; this.w.busy(); } }
  // its worker was dropped: nothing more is asked of it
  gone() { if (this.closed) return; const open = this.isOpen; this.closed = true; clearTimeout(this.timer); this.late = []; if (open) this.h.reset(); else this.h.refuse('net'); }
  lost() { if (this.closed) return; const open = this.isOpen; this.shut(); if (open) this.h.reset(); else this.h.refuse('refused'); }
  // the table says readable: data, or the far end closed
  async pull() {
    const { res, out } = await this.w.call(OP.RECV, this.id, this.w.data.length, 0, null, this.w.data.length); if (this.closed) return; this.w.count.recvs++;
    if (res > 0) { this.opened(); if (!this.heard) { this.heard = true; this.w.works(this.to); } if (this.finSent) this.wait(); this.h.data(out); return; }
    if (res < 0) return this.lost();
    const open = this.isOpen; this.shut(); if (!this.heard) this.w.good.delete(this.to);
    if (open) this.h.end(); else this.h.refuse('refused');
  }
}

class Udp {
  constructor(w, host, port, h) {
    Object.assign(this, { w, h }); this.id = 0; this.queued = 0; this.closed = false; this.late = []; this.addr = enc.encode(host + '|' + port);
    w.ready().then(async (ok) => {
      if (this.closed) return; if (!ok) { this.closed = true; return h.refuse('net'); }
      const { res } = await w.call(OP.UDP); if (this.closed) { if (res > 0) w.call(OP.CLOSE, res); return; }
      if (res <= 0) { this.closed = true; return h.refuse('net'); }
      this.id = res; w.socks.set(res, this); w.busy(); for (const b of this.late.splice(0)) this.send(b);
    });
  }
  reading() { return true; }
  write(b) { if (this.closed) return; this.queued += b.length; if (!this.id) this.late.push(b); else this.send(b); }
  send(b) { const a = this.addr, x = new Uint8Array(b.length + a.length); x.set(b); x.set(a, b.length);
    this.w.call(OP.SENDTO, this.id, b.length, a.length, x).then(({ res }) => { this.queued -= b.length; if (!this.closed && res < 0) { this.abort(); this.h.refuse(res === -111 ? 'blocked' : 'net'); } }); this.w.busy(); }
  async pull() { const { res, out } = await this.w.call(OP.RECVFROM, this.id, 65536, 0, null, 65536); if (!this.closed && res > 0) this.h.data(out); }
  end() {} pause() {} resume() {}
  gone() { if (this.closed) return; this.closed = true; this.late = []; this.h.refuse('net'); }
  abort() { if (this.closed) return; this.closed = true; this.late = []; if (this.id) { this.w.socks.delete(this.id); this.w.call(OP.CLOSE, this.id); } }
  done() { this.abort(); }
}

function query(id, name) {
  const parts = name.replace(/\.$/, '').split('.'), b = new Uint8Array(12 + parts.reduce((n, p) => n + p.length + 1, 0) + 5); b[0] = id >> 8; b[1] = id & 255; b[2] = 1; b[5] = 1;
  let o = 12; for (const p of parts) { b[o++] = p.length; for (let i = 0; i < p.length; i++) b[o++] = p.charCodeAt(i) & 255; } b[o++] = 0; b[o + 1] = 1; b[o + 3] = 1; return b;
}
function firstA(r) {
  const skip = (o) => { while (o < r.length) { const n = r[o]; if (n === 0) return o + 1; if (n >= 0xc0) return o + 2; o += n + 1; } return r.length; };
  let o = 12; const qd = (r[4] << 8) | r[5], an = (r[6] << 8) | r[7]; for (let i = 0; i < qd; i++) o = skip(o) + 4;
  for (let i = 0; i < an && o + 10 <= r.length; i++) { o = skip(o); const type = (r[o] << 8) | r[o + 1], len = (r[o + 8] << 8) | r[o + 9]; o += 10; if (type === 1 && len === 4) return r.subarray(o, o + 4).join('.'); o += len; }
  return null;
}
