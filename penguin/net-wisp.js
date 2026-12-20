// The relay side of net-router.js: TCP, UDP, names and ping over WISP, the protocol walios uses (a WebSocket carrying numbered streams).
//   1 CONNECT  2 DATA  3 CONTINUE (how many DATA packets the relay takes)  4 CLOSE  5 INFO; walios's additions: f1/f2 ping, f6 resolve, fa pause/resume.
// WISP cannot say "connected" nor "I have sent everything, now you". A relay that can says so in an INFO packet, in the format of WISP 2,
// right before its first CONTINUE (walios and other WISP 1 clients skip it): feature 05 = a CONTINUE for the stream once it is connected,
// fb = packet fb, either way, ends one direction (we answer with an INFO naming fb; to a client that does not, the relay must send CLOSE). With any other relay a connection counts as made after `grace` ms without a CLOSE
// (at once where an earlier one got data within the last `trust` ms),
// and one that Linux has finished sending on is closed once nothing has come back for `linger` ms.
const T = { CONNECT: 1, DATA: 2, CONTINUE: 3, CLOSE: 4, INFO: 5, PING: 0xf1, PONG: 0xf2, RESOLVE: 0xf6, PAUSE: 0xfa, FIN: 0xfb };
const PIECE = 16384, BUFFERED = 1 << 20;       // Chromium cuts bigger WebSocket messages up, which some relays misread; bytes kept in the WebSocket
const enc = new TextEncoder(), none = new Uint8Array(0);
const why = (r) => (r === 0x42 || r === 0x43 || r === 0x4a ? 'host' : r === 0x48 || r === 0x49 ? 'blocked' : 'refused');

export class Wisp {
  constructor({ relay, grace = 100, trust = 300e3, linger = 5000, perSocket = 30, openTimeout = 10000 }) { Object.assign(this, { relay, grace, trust, linger, perSocket, openTimeout }); this.links = new Set(); this.noUdp = false; this.failedAt = -1e9; this.resolves = null; this.good = new Map(); }
  works(to) { this.good.delete(to); this.good.set(to, Date.now()); if (this.good.size > 1000) this.good.delete(this.good.keys().next().value); }
  close() { for (const l of this.links) l.ws?.close(); }
  // Relays allow a limited number of streams per WebSocket (walios's: 32), so more connections open more WebSockets.
  link() { for (const l of this.links) if (l.streams.size < this.perSocket) return l; const l = new Link(this); this.links.add(l); return l; }
  open(proto, host, port, h) { const s = new Stream(this.link(), proto, host, port, h); return s; }
  ask(type, payload, ms) { return new Promise((res) => { const l = this.link(); l.whenUp((ok) => { if (!ok) return res('net'); const id = l.askId++; const t = setTimeout(() => { l.asked.delete(id); res(null); }, ms); l.asked.set(id, (b) => { clearTimeout(t); l.asked.delete(id); res(b); }); l.send(type, id, payload); }); }); }
  // 0: it answered; 'net': no relay; anything else: no answer
  async ping(name, ip) { const b = enc.encode(name), p = new Uint8Array(3 + b.length); p[0] = 0xff; p[1] = 4000 & 255; p[2] = 4000 >> 8; p.set(b, 3); const r = await this.ask(T.PING, p, 6000); return r === 'net' ? r : r ? r[0] : null; }
  // an address, null: the name does not exist, 'net': no relay, undefined: the relay did not answer
  async resolve(name) { const r = await this.ask(T.RESOLVE, enc.encode(name), this.resolves ? 5000 : 1500); if (r === 'net') return r; if (!r) return undefined; this.resolves = true; return r[0] | r[1] | r[2] | r[3] ? r.subarray(0, 4).join('.') : null; }
}

class Link {
  constructor(w) {
    this.w = w; this.streams = new Map(); this.asked = new Map(); this.busy = new Set(); this.nextId = 1; this.askId = 1; this.credit = 0; this.up = false; this.waiting = []; this.timer = null;
    this.confirms = false; this.fins = false; this.idle = null; let ws;
    const gone = () => { if (this.dead) return; this.dead = true; w.links.delete(this); clearTimeout(this.limit); clearTimeout(this.timer); clearTimeout(this.idle); const was = this.up; this.up = false;
      for (const f of this.waiting.splice(0)) f(false); for (const f of [...this.asked.values()]) f('net'); for (const s of [...this.streams.values()]) s.lost(was ? 'reset' : 'net'); };
    this.limit = setTimeout(() => { gone(); try { ws?.close(); } catch {} }, w.openTimeout);
    try { ws = this.ws = new WebSocket(w.relay); } catch { queueMicrotask(gone); return; }
    ws.binaryType = 'arraybuffer'; ws.onclose = gone; ws.onerror = () => {}; ws.onmessage = (e) => { if (!this.dead) this.got(new Uint8Array(e.data)); };
  }
  whenUp(f) { if (this.up) f(true); else if (this.dead) f(false); else this.waiting.push(f); }
  send(type, id, payload = none) { const b = new Uint8Array(5 + payload.length); b[0] = type; b[1] = id; b[2] = id >> 8; b[3] = id >> 16; b[4] = id >>> 24; b.set(payload, 5); try { this.ws.send(b); } catch {} }
  got(b) {
    if (b.length < 5) return; const type = b[0], id = (b[1] | (b[2] << 8) | (b[3] << 16) | (b[4] << 24)) >>> 0, p = b.subarray(5);
    if (type === T.PONG || type === T.RESOLVE) return this.asked.get(id)?.(p);
    if (type === T.INFO) { for (let i = 2; i + 5 <= p.length; i += 5 + (p[i + 1] | (p[i + 2] << 8))) { if (p[i] === 5) this.confirms = true; if (p[i] === T.FIN) this.fins = true; } if (this.fins) this.send(T.INFO, 0, Uint8Array.of(2, 0, T.FIN, 0, 0, 0, 0)); return; }
    if (type === T.CONTINUE && id === 0) { this.credit = p[0] | (p[1] << 8) | (p[2] << 16) | (p[3] << 24); clearTimeout(this.limit); return this.start(); }
    const s = this.streams.get(id); if (!s) return;
    if (type === T.DATA) s.gotData(p); else if (type === T.CLOSE) s.gotClose(p[0]); else if (type === T.FIN) s.gotFin();
    else if (type === T.CONTINUE) { s.credit = p[0] | (p[1] << 8) | (p[2] << 16) | (p[3] << 24); s.opened(); this.kick(s); }
  }
  start() { if (this.up || this.dead) return; this.up = true; for (const f of this.waiting.splice(0)) f(true); this.rest(); }
  remove(s) { this.streams.delete(s.id); this.busy.delete(s); this.rest(); }
  // the first WebSocket stays, further ones go when they have been unused for a while
  rest() { clearTimeout(this.idle); if (!this.streams.size && this.w.links.size > 1) this.idle = setTimeout(() => { if (!this.streams.size && !this.asked.size && this.w.links.size > 1) this.ws.close(); else this.rest(); }, 30e3); }
  kick(s) { if (s && s.q.length) this.busy.add(s); this.push(); }
  push() {
    if (!this.up || this.timer) return;
    while (this.busy.size) for (const s of this.busy) {
      if (this.ws.bufferedAmount > BUFFERED) { this.timer = setTimeout(() => { this.timer = null; this.push(); }, 2); return; }
      if (!s.one()) this.busy.delete(s); }
  }
}

class Stream {
  constructor(link, proto, host, port, h) {
    Object.assign(this, { link, h, udp: proto === 'udp', to: host + ':' + port }); this.q = []; this.off = 0; this.queued = 0; this.isOpen = false; this.closed = false; this.ending = false; this.finSent = false; this.heard = false; this.timer = null; this.id = link.nextId++; link.streams.set(this.id, this); clearTimeout(link.idle);
    const b = enc.encode(host), p = new Uint8Array(3 + b.length); p[0] = this.udp ? 2 : proto === 'tls' ? 3 : 1; p[1] = port; p[2] = port >> 8; p.set(b, 3);
    link.whenUp((ok) => { if (!ok || this.closed) return; this.credit = this.udp ? Infinity : link.credit; link.send(T.CONNECT, this.id, p); if (this.udp) this.opened(); else if (!link.confirms) { const g = link.w.good.get(this.to); if (g > Date.now() - link.w.trust) queueMicrotask(() => this.opened()); else this.timer = setTimeout(() => this.opened(), link.w.grace); } });
  }
  opened() { if (this.isOpen || this.closed) return; this.isOpen = true; clearTimeout(this.timer); this.h.open(); this.link.kick(this); }
  write(b) { if (this.closed) return; this.q.push(b); this.queued += b.length; this.link.kick(this); }
  // one packet; false when nothing (more) may be sent now
  one() {
    if (this.closed || !this.isOpen || !this.q.length || this.credit <= 0) return false; const b = this.q[0];
    if (this.udp) { this.q.shift(); this.queued -= b.length; this.link.send(T.DATA, this.id, b); return this.q.length > 0; }
    const n = Math.min(PIECE, b.length - this.off); this.link.send(T.DATA, this.id, b.subarray(this.off, this.off + n)); this.credit--; this.queued -= n; this.off += n; if (this.off === b.length) { this.q.shift(); this.off = 0; }
    if (!this.q.length && this.ending) this.finish(); this.h.drain(); return this.q.length > 0;
  }
  end() { if (this.closed || this.ending) return; this.ending = true; if (!this.q.length) this.finish(); }
  finish() { if (this.finSent) return; this.finSent = true; if (this.link.fins) this.link.send(T.FIN, this.id); else this.wait(); }
  wait() { clearTimeout(this.timer); this.timer = setTimeout(() => { this.shut(2); this.h.end(); }, this.link.w.linger); }
  shut(reason) { if (this.closed) return; this.closed = true; clearTimeout(this.timer); if (this.link.up) this.link.send(T.CLOSE, this.id, Uint8Array.of(reason)); this.q = []; this.queued = 0; this.link.remove(this); }
  abort() { this.shut(3); }
  done() { this.shut(2); }
  pause() { if (!this.closed) this.link.send(T.PAUSE, this.id, Uint8Array.of(1)); }
  resume() { if (!this.closed) this.link.send(T.PAUSE, this.id, Uint8Array.of(0)); }
  gotData(b) { this.opened(); if (!this.heard) { this.heard = true; if (!this.udp) this.link.w.works(this.to); } if (this.finSent && !this.link.fins && !this.udp) this.wait(); this.h.data(b); }
  gotFin() { this.opened(); this.h.end(); }
  gotClose(r) {
    if (this.closed) return; const open = this.isOpen; this.closed = true; clearTimeout(this.timer); this.q = []; this.queued = 0; this.link.remove(this); if (!this.heard && r !== 2) this.link.w.good.delete(this.to);
    if (this.udp) { if (r === 0x41 && !this.heard) this.link.w.noUdp = true; this.h[r === 2 ? 'end' : 'refuse'](why(r)); }
    else if (!open) this.h.refuse(why(r)); else if (r === 2 || r === 1) this.h.end(); else this.h.reset();
  }
  lost(how) { if (this.closed) return; const open = this.isOpen; this.closed = true; clearTimeout(this.timer); this.q = []; this.queued = 0; this.link.remove(this); if (open && !this.udp) this.h.reset(); else this.h.refuse('net'); }
}

// Names. A records come from the relay. A relay that knows no RESOLVE packet gets the name itself when a program connects: the program is
// given an address of 198.18.0.0/15 (set aside for tests, never used on the internet) that stands for it.
// doh: the address of a DNS over HTTPS server, for the other record types.
export class Dns {
  constructor(wisp, { doh = null, hosts = {}, byName = true } = {}) { Object.assign(this, { wisp, doh, hosts, byName }); this.cache = new Map(); this.names = new Map(); this.made = 0; }
  // what to ask the relay for: the name a program looked up, if it did (relays may allow hosts by name), else the address
  nameOf(ip) { const s = [ip >>> 24, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255].join('.'), n = this.names.get(s); return n && (this.byName || n.made) ? n.name : s; }
  lookup(name) {
    if (Object.hasOwn(this.hosts, name)) return Promise.resolve(this.hosts[name]); if (name === 'localhost' || name.endsWith('.localhost')) return Promise.resolve('127.0.0.1');
    const c = this.cache.get(name); if (c && c.until > Date.now()) return c.ip; if (this.cache.size > 2000) this.cache.clear();
    const e = { until: Infinity }; this.cache.set(name, e);
    e.ip = this.wisp.resolve(name).then((ip) => { let made = false; if (ip === undefined && !this.wisp.resolves) { const n = (++this.made % 131070) + 1; ip = '198.' + (18 + (n >> 16)) + '.' + ((n >> 8) & 255) + '.' + (n & 255); made = true; }
      e.until = made ? Infinity : typeof ip === 'string' && ip !== 'net' ? Date.now() + 60e3 : 0; if (ip && ip !== 'net') { this.names.set(ip, { name, made }); if (this.names.size > 20000) this.names.delete(this.names.keys().next().value); } return ip; });
    return e.ip;
  }
  async answer(q) {
    if (q.length < 17 || q[2] & 0x80) return null; let o = 12; const l = []; while (q[o]) { if (q[o] > 63 || o + q[o] >= q.length) return null; l.push(String.fromCharCode(...q.subarray(o + 1, o + 1 + q[o]))); o += 1 + q[o]; }
    const end = o + 5, type = (q[o + 1] << 8) | q[o + 2], name = l.join('.').toLowerCase(); if (end > q.length) return null;
    let code = 0, ip = null;
    if (type === 1) { const r = await this.lookup(name); if (r === null) code = 3; else if (r === undefined || r === 'net') code = 2; else ip = r; }
    else if (this.doh) { const r = await this.ask(q); if (r) return r; code = 2; }
    else if (type === 28) { if ((await this.lookup(name)) === null) code = 3; }     // IPv6 (this Linux has none): the name exists, it has no such address
    else code = type === 12 ? 3 : 4;
    const r = new Uint8Array(end + (ip ? 16 : 0)); r.set(q.subarray(0, end)); r[2] = 0x80 | (q[2] & 0x79); r[3] = 0x80 | code; r.fill(0, 6, 12); r[4] = 0; r[5] = 1;
    if (ip) { r[7] = 1; r.set([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...ip.split('.').map(Number)], end); } return r;
  }
  async ask(q) { const b = q.slice(); b[0] = b[1] = 0; try { const r = await fetch(this.doh + '?dns=' + btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), { headers: { accept: 'application/dns-message' }, credentials: 'omit' }); if (!r.ok) return null; const a = new Uint8Array(await r.arrayBuffer()); a[0] = q[0]; a[1] = q[1]; return a; } catch { return null; } }
}
