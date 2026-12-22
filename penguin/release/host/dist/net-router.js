// The other end of Linux's network cable: a router in JavaScript. Frames from Linux come in through input(); answers go out through
// nic.send(). It ends every TCP connection and UDP flow itself and hands the bytes to a carrier (net-wisp.js: the relay; or the page).
// The cable is memory, so nothing is lost or damaged on it: checksums of the payload are neither made nor looked at, and data is sent
// again only for the rare case that Linux had no room for a packet it had asked for.
//
// Carrier: open(proto, host, port, handler) -> { write(bytes), queued, end(), abort(), pause(), resume() }
// handler: open(), refuse(why), data(bytes), end(), reset(), drain()      why: 'refused' | 'host' | 'net' | 'blocked' | 'nosupport'
export const VHDR = 12;                          // struct virtio_net_hdr_mrg_rxbuf, in front of every frame
const ETH = 14, IPH = 20, TCPH = 20, MSS = 1460, SEG = 44 * MSS, WSCALE = 8;
// TOS of a connection whose TLS the relay does (walios's setsockopt level 0x5457; wali-adapter.js sets it): the carrier opens it as TLS
const TLS_TOS = 0x54;
const FIN = 1, SYN = 2, RST = 4, PSH = 8, ACK = 16;
const RCVBUF = 1 << 20;                          // bytes Linux may have under way to the relay, per connection
const HIGH = 2 << 20, LOW = 1 << 20;             // bytes waiting for a slow program: above HIGH the relay is asked to pause, below LOW to go on
const RTO = 300, UDP_IDLE = 120e3, UDP_FLOWS = 512, UDP_QUEUE = 1 << 20, BUSY = 64;
export const parseIp = (s) => s.split('.').reduce((a, x) => ((a << 8) | +x) >>> 0, 0), showIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
const LOCALHOST = parseIp('127.0.0.1');

function checksum(b, from, to, sum = 0) {
  for (let i = from; i < to - 1; i += 2) sum += (b[i] << 8) | b[i + 1];
  if ((to - from) & 1) sum += b[to - 1] << 8;
  while (sum > 0xffff) sum = (sum & 0xffff) + Math.floor(sum / 65536); return ~sum & 0xffff;
}

export class Router {
  constructor(nic, carrier, dns, cfg) {
    Object.assign(this, { nic, carrier, dns, cfg }); this.ip = parseIp(cfg.gateway); this.dnsIp = parseIp(cfg.dns); this.guest = parseIp(cfg.ip);
    this.net = parseIp(cfg.mask); this.conns = new Map(); this.flows = new Map(); this.frags = new Map(); this.dirty = new Set(); this.ready = new Set(); this.ipId = 1; this.port = 40000; this.timer = null;
    this.count = { tcp: 0, dialed: 0, resent: 0, udp: 0, maxQueued: 0 };
    nic.onroom = () => this.pumpAll();
  }
  close() { clearInterval(this.timer); for (const c of this.conns.values()) c.up?.abort(); for (const f of this.flows.values()) f.up.abort(); this.conns.clear(); this.flows.clear(); }
  stats() { let queued = 0, up = 0; for (const c of this.conns.values()) { queued += c.qBytes; up += c.up?.queued || 0; } return { ...this.count, open: this.conns.size, flows: this.flows.size, queued, up }; }

  // ---- from Linux. f: one frame without the virtio header; it stays ours.
  input(f) {
    const dv = new DataView(f.buffer, f.byteOffset, f.byteLength), type = dv.getUint16(12);
    if (type === 0x0806) return this.arp(f, dv);
    if (type !== 0x0800 || f.length < ETH + IPH || f[ETH] >> 4 !== 4) return;
    const ihl = (f[ETH] & 15) * 4, len = Math.min(dv.getUint16(ETH + 2), f.length - ETH), fr = dv.getUint16(ETH + 6);
    let p = { tos: f[ETH + 1], proto: f[ETH + 9], src: dv.getUint32(ETH + 12), dst: dv.getUint32(ETH + 16), head: f.subarray(ETH, ETH + ihl + 8), ihl, body: f.subarray(ETH + ihl, ETH + len) };
    if (fr & 0x3fff) { p = this.join(p, dv.getUint16(ETH + 4), (fr & 0x1fff) * 8, !!(fr & 0x2000)); if (!p) return; }
    if (p.body.length < 8) return; p.dv = new DataView(p.body.buffer, p.body.byteOffset, p.body.length);
    if (p.proto === 6) this.tcp(p); else if (p.proto === 17) this.udp(p); else if (p.proto === 1) this.icmp(p);
  }
  // after a batch of input(): one acknowledgement per connection
  flush() { for (const c of this.dirty) if (c.ackDue) c.sendAck(); this.dirty.clear(); }

  arp(f, dv) {
    const want = dv.getUint32(ETH + 24); if (dv.getUint16(ETH + 6) !== 1 || (want !== this.ip && want !== this.dnsIp)) return;
    const { b, v } = this.frame(28, 0x0806), o = VHDR + ETH; v.setUint16(o, 1); v.setUint16(o + 2, 0x0800); v.setUint16(o + 4, 0x0604); v.setUint16(o + 6, 2);
    b.set(this.cfg.routerMac, o + 8); v.setUint32(o + 14, want); b.set(f.subarray(ETH + 8, ETH + 18), o + 18); this.nic.send(b);
  }
  // pieces of a datagram bigger than a packet arrive in order on this cable
  join(p, id, off, more) {
    const k = id + '/' + p.src + '/' + p.dst + '/' + p.proto; let e = this.frags.get(k);
    if (off === 0) { e = { p, parts: [], len: 0 }; this.frags.set(k, e); if (this.frags.size > 64) this.frags.delete(this.frags.keys().next().value); }
    if (!e || e.len !== off || off + p.body.length > 65535) { this.frags.delete(k); return null; }
    e.parts.push(p.body); e.len += p.body.length; if (more) return null;
    this.frags.delete(k); const body = new Uint8Array(e.len); let o = 0; for (const x of e.parts) { body.set(x, o); o += x.length; } return { ...e.p, body };
  }

  // ---- to Linux
  frame(len, type = 0x0800) { const b = new Uint8Array(VHDR + ETH + len), v = new DataView(b.buffer); b[0] = 2 /* checksum known good */; b[10] = 1; b.set(this.cfg.mac, VHDR); b.set(this.cfg.routerMac, VHDR + 6); v.setUint16(VHDR + 12, type); return { b, v }; }
  ipHead(b, v, proto, src, dst, len, frag = 0, id = (this.ipId = (this.ipId + 1) & 0xffff)) { const o = VHDR + ETH; b[o] = 0x45; v.setUint16(o + 2, IPH + len); v.setUint16(o + 4, id); v.setUint16(o + 6, frag); b[o + 8] = 64; b[o + 9] = proto; v.setUint32(o + 12, src); v.setUint32(o + 16, dst); v.setUint16(o + 10, checksum(b, o, o + IPH)); }
  // one datagram, in pieces when it is bigger than a packet
  sendIp(proto, src, dst, body) {
    const id = (this.ipId = (this.ipId + 1) & 0xffff);
    for (let o = 0; o === 0 || o < body.length; o += 1480) { const part = body.subarray(o, o + 1480), { b, v } = this.frame(IPH + part.length); if (body.length > 1480) b[0] = 0;
      this.ipHead(b, v, proto, src, dst, part.length, (o >> 3) | (o + 1480 < body.length ? 0x2000 : 0), id); b.set(part, VHDR + ETH + IPH); this.nic.send(b); }
  }
  sendUdp(src, sport, dst, dport, data) {
    const b = new Uint8Array(8 + data.length), v = new DataView(b.buffer); v.setUint16(0, sport); v.setUint16(2, dport); v.setUint16(4, b.length); b.set(data, 8);   // checksum 0: none
    this.sendIp(17, src, dst, b);
  }
  // "cannot be reached": 0 network, 1 host, 3 port, 13 forbidden. Linux turns it into ENETUNREACH, EHOSTUNREACH, ECONNREFUSED.
  unreachable(code, head, from, to) { const b = new Uint8Array(8 + head.length), v = new DataView(b.buffer); b[0] = 3; b[1] = code; b.set(head, 8); v.setUint16(2, checksum(b, 0, b.length)); this.sendIp(1, from, to, b); }
  tcpOut(c, flags, seq, data, opts) {
    const n = data ? data.len : 0, ol = opts ? opts.length : 0, { b, v } = this.frame(IPH + TCPH + ol + n), o = VHDR + ETH + IPH;
    this.ipHead(b, v, 6, c.ip, c.gip, TCPH + ol + n); v.setUint16(o, c.rport); v.setUint16(o + 2, c.gport); v.setUint32(o + 4, seq >>> 0); if (flags & ACK) v.setUint32(o + 8, c.rcvNxt >>> 0);
    b[o + 12] = ((TCPH + ol) >> 2) << 4; b[o + 13] = flags; v.setUint16(o + 14, flags & SYN ? 65535 : c.window() >>> WSCALE); if (ol) b.set(opts, o + TCPH);
    if (n) { data.copy(b, o + TCPH); if (n > MSS) { b[1] = 1 /* TCP over IPv4, to be seen as packets of MSS bytes */; v.setUint16(2, ETH + IPH + TCPH, true); v.setUint16(4, MSS, true); } }
    this.nic.send(b);
  }

  icmp(p) {
    if (p.body[0] !== 8 || p.body[1] !== 0) return;          // echo requests only
    const answer = () => { const b = p.body.slice(); b[0] = 0; b[2] = b[3] = 0; const s = checksum(b, 0, b.length); b[2] = s >> 8; b[3] = s & 255; this.sendIp(1, p.dst, p.src, b); };
    if (p.dst === this.ip || p.dst === this.dnsIp) return answer();
    if (((p.dst ^ this.ip) & this.net) === 0) return;        // nobody else lives on this network
    const head = p.head.slice(); this.carrier.ping(this.dns.nameOf(p.dst), showIp(p.dst)).then((r) => { if (r === 0) answer(); else if (r === 'net') this.unreachable(0, head, this.ip, p.src); });
  }

  udp(p) {
    const sport = p.dv.getUint16(0), dport = p.dv.getUint16(2), data = p.body.slice(8, Math.max(8, p.dv.getUint16(4)));
    if (dport === 53 && (p.dst === this.dnsIp || p.dst === this.ip || this.carrier.noUdp)) { this.dns.answer(data).then((r) => r && this.sendUdp(p.dst, 53, p.src, sport, r)); return; }
    if (((p.dst ^ this.ip) & this.net) === 0 || p.dst >= 0xe0000000) { if (p.dst === this.ip || p.dst === this.dnsIp) this.unreachable(3, p.head.slice(), p.dst, p.src); return; }
    const k = sport + '/' + p.dst + '/' + dport + '/' + p.src; let f = this.flows.get(k);
    if (!f) {
      f = { head: p.head.slice(), used: 0 }; const gone = (why) => { if (this.flows.get(k) !== f) return; this.flows.delete(k); if (why) this.unreachable(why === 'net' ? 0 : why === 'host' ? 1 : 3, f.head, why === 'net' || why === 'host' ? this.ip : p.dst, p.src); };
      if (this.flows.size >= UDP_FLOWS) { const [ok, old] = this.flows.entries().next().value; this.flows.delete(ok); old.up.abort(); }
      this.flows.set(k, f); this.count.udp++;
      f.up = this.carrier.open('udp', this.dns.nameOf(p.dst), dport, { open() {}, drain() {}, refuse: gone, end: () => gone(), reset: () => gone('refused'), data: (b) => { f.used = Date.now(); if (this.nic.waiting < 4 * BUSY) this.sendUdp(p.dst, dport, p.src, sport, b); } });
    } else { this.flows.delete(k); this.flows.set(k, f); }   // the least used flow comes first
    f.used = Date.now(); f.head = p.head.slice(); if (f.up.queued < UDP_QUEUE) f.up.write(data); this.tick();
  }

  tcp(p) {
    const d = p.dv, gport = d.getUint16(0), rport = d.getUint16(2), seq = d.getUint32(4), ack = d.getUint32(8), flags = p.body[13], k = gport + '/' + p.dst + '/' + rport + '/' + p.src;
    let c = this.conns.get(k);
    if (c && c.dead && flags & SYN) c = null;
    if (!c) {
      if (flags & RST) return;
      if ((flags & (SYN | ACK)) !== SYN) return this.tcpOut({ ip: p.dst, rport, gip: p.src, gport, rcvNxt: 0, window: () => 0 }, RST, ack);
      c = new Conn(this, k, p.src, gport, p.dst, rport); c.rcvNxt = (seq + 1) | 0; c.options(p.body); c.wnd = d.getUint16(14); c.head = p.head.slice();
      this.conns.set(k, c); this.count.tcp++;
      if (((p.dst ^ this.ip) & this.net) === 0) return c.refuse('refused');        // the router itself offers no TCP services
      c.up = this.carrier.open((p.tos & 0xfc) === TLS_TOS ? 'tls' : 'tcp', this.dns.nameOf(p.dst), rport, c); return;
    }
    c.input(seq, ack, flags, d.getUint16(14), p.body);
  }

  // A connection from the page to a program that listens inside Linux. up: the page's side of it, with the same shape as a carrier's stream.
  dial(port, up, ip = LOCALHOST) {
    let k; do { this.port = this.port >= 60000 ? 40000 : this.port + 1; k = port + '/' + this.ip + '/' + this.port + '/' + ip; } while (this.conns.has(k));
    const c = new Conn(this, k, ip, port, this.ip, this.port); c.up = up; c.dialed = true; c.synAt = Date.now(); this.conns.set(k, c); this.count.dialed++;
    this.tcpOut(c, SYN, c.iss, null, SYN_OPTS); this.tick(); return c;
  }

  // Send what waits, taking turns, while the card takes it.
  pumpAll() { if (this.pumping) return; this.pumping = true; try { this.pumpSome(); } finally { this.pumping = false; } }
  pumpSome() { while (this.ready.size && this.nic.waiting < BUSY) for (const c of this.ready) { if (this.nic.waiting >= BUSY) break; if (!c.pumpOne()) this.ready.delete(c); } }
  // Runs only while there is something to wait for.
  tick() {
    if (this.timer !== null) return;
    this.timer = setInterval(() => { let need = false; const now = Date.now();
      for (const c of this.conns.values()) if (c.check(now)) need = true;
      for (const [k, f] of this.flows) { if (now - f.used > UDP_IDLE) { this.flows.delete(k); f.up.abort(); } else need = true; }
      if (!need) { clearInterval(this.timer); this.timer = null; } }, 100);
  }
}

const SYN_OPTS = Uint8Array.of(2, 4, MSS >> 8, MSS & 255, 1, 3, 3, WSCALE);
class Conn {
  constructor(r, key, gip, gport, ip, rport) {
    Object.assign(this, { r, key, gip, gport, ip, rport }); this.up = null; this.state = 'opening'; this.dialed = false; this.dead = false;
    this.iss = (Math.random() * 2 ** 32) | 0; this.una = this.nxt = this.max = (this.iss + 1) | 0; this.rcvNxt = 0; this.wnd = 0; this.scale = 0; this.mss = 536; this.adv = 0; this.ackDue = false;
    this.q = []; this.off = 0; this.qBytes = 0; this.ci = 0; this.co = 0;      // data not yet acknowledged: q from byte `off`; the next byte to send is q[ci][co]
    this.paused = false; this.ended = false; this.resetAfter = false; this.finSent = false; this.finAcked = false; this.gotFin = false; this.sentAt = 0; this.rto = RTO; this.synAt = 0; this.syns = 0; this.head = null;
  }
  options(b) { const end = (b[12] >> 4) * 4; for (let i = TCPH; i < end;) { const t = b[i]; if (t === 0) break; if (t === 1) { i++; continue; } if (t === 2) this.mss = (b[i + 2] << 8) | b[i + 3]; if (t === 3) this.scale = b[i + 2]; i += b[i + 1] || 1; } }
  window() { return this.up ? Math.max(0, RCVBUF - this.up.queued) : 0; }
  sendAck() { this.ackDue = false; this.adv = this.window(); this.r.tcpOut(this, ACK, this.nxt); }
  drop() { this.dead = true; this.state = 'closed'; this.r.ready.delete(this); this.r.dirty.delete(this); if (this.r.conns.get(this.key) === this) this.r.conns.delete(this.key); this.q = []; this.qBytes = 0; }

  // ---- what the carrier tells us
  open() { if (this.state !== 'opening' || this.dialed) return; this.state = 'open'; this.synAck(); }
  synAck() { this.synAt = Date.now(); this.adv = 65535; this.r.tcpOut(this, SYN | ACK, this.iss, null, SYN_OPTS); this.r.tick(); }
  refuse(why) {
    if (this.dead) return; if (this.state !== 'opening') return this.reset();
    if (why === 'refused') this.r.tcpOut(this, RST | ACK, 0); else this.r.unreachable(why === 'net' ? 0 : why === 'blocked' ? 13 : 1, this.head, this.r.ip, this.gip);
    this.drop();
  }
  data(b) { if (this.dead || this.ended || !b.length) return; this.q.push(b); this.qBytes += b.length; if (this.qBytes > this.r.count.maxQueued) this.r.count.maxQueued = this.qBytes;
    if (!this.paused && this.qBytes > HIGH) { this.paused = true; this.up.pause(); } this.pump(); }
  end() { if (this.dead || this.ended) return; this.ended = true; this.pump(); }
  reset() { if (this.dead) return; if (this.state === 'opening') { if (this.dialed) { this.r.tcpOut(this, RST, this.nxt); return this.drop(); } return this.refuse('refused'); } this.ended = this.resetAfter = true; this.pump(); }
  drain() { if (this.dead || this.gotFin || this.state === 'opening') return; const w = this.window(); if (this.adv < RCVBUF / 2 && w - this.adv >= RCVBUF / 4) this.sendAck(); }

  // ---- sending
  pump() { if (this.state !== 'open' || this.dead) return; this.r.ready.add(this); this.r.pumpAll(); }
  // one segment; false when there is nothing (more) that may be sent now
  pumpOne() {
    if (this.state !== 'open' || this.dead) return false; const under = (this.nxt - this.una) | 0, left = this.qBytes - under, room = this.wnd - under;
    if (left > 0) { const n = Math.min(left, room, SEG); if (n <= 0 || (n < left && n < MSS && under > 0)) { this.r.tick(); return false; }
      if (under === 0) this.sentAt = Date.now(); this.ackDue = false; this.adv = this.window();
      this.r.tcpOut(this, n === left ? ACK | PSH : ACK, this.nxt, { len: n, copy: (b, o) => this.take(b, o, n) }); this.advance(n); this.r.tick(); return true; }
    if (this.ended && this.resetAfter) { this.r.tcpOut(this, RST | ACK, this.nxt); this.drop(); return false; }
    if (!this.ended || this.finSent) return false;
    this.finSent = true; if (under === 0) this.sentAt = Date.now(); this.r.tcpOut(this, FIN | ACK, this.nxt); this.advance(1); this.r.tick(); return false;
  }
  advance(n) { this.nxt = (this.nxt + n) | 0; if (((this.nxt - this.max) | 0) > 0) this.max = this.nxt; }
  take(b, o, n) { while (n > 0) { const c = this.q[this.ci], k = Math.min(n, c.length - this.co); b.set(this.co || k < c.length ? c.subarray(this.co, this.co + k) : c, o); o += k; n -= k; this.co += k; if (this.co === c.length) { this.ci++; this.co = 0; } } }
  rewind() { this.nxt = this.una; this.ci = 0; this.co = this.off; this.finSent = false; }
  acked(ack) {
    const d = (ack - this.una) | 0; if (d <= 0 || d > ((this.max - this.una) | 0)) return; const back = ((this.nxt - ack) | 0) < 0;
    let n = Math.min(d, this.qBytes); if (d > this.qBytes) this.finAcked = true; this.qBytes -= n;
    let k = 0, o = this.off; while (n > 0) { const c = this.q[k], m = Math.min(n, c.length - o); n -= m; o += m; if (o === c.length) { k++; o = 0; } } if (k) this.q.splice(0, k); this.off = o; this.ci -= k;
    this.una = ack | 0; this.rto = RTO; this.sentAt = Date.now(); if (back) { this.nxt = this.una; this.ci = 0; this.co = this.off; if (this.finAcked) this.finSent = true; }
    if (this.paused && this.qBytes < LOW) { this.paused = false; this.up.resume(); } this.up.acked?.(d);
  }

  // ---- a segment from Linux
  input(seq, ack, flags, win, body) {
    const r = this.r;
    if (flags & RST) { const up = this.up, was = this.state; this.drop(); if (was === 'opening' && this.dialed) this.onrefused?.(); else up?.abort(); return; }
    if (this.state === 'opening') {
      if (!this.dialed) return;                                   // Linux repeats its SYN while the relay is still connecting
      if ((flags & (SYN | ACK)) === (SYN | ACK)) { this.rcvNxt = (seq + 1) | 0; this.options(body); this.wnd = win; this.state = 'open'; this.synAt = 0; this.sendAck(); this.onopen?.(); this.pump(); } return; }
    if (flags & SYN) { if (this.dialed) this.sendAck(); else this.synAck(); return; }
    if (flags & ACK) { this.synAt = 0; this.acked(ack); this.wnd = win << this.scale; }
    const at = (body[12] >> 4) * 4; let n = body.length - at, skip = (this.rcvNxt - seq) | 0;
    if (n > 0 || flags & FIN) {
      this.ackDue = true; r.dirty.add(this);
      if (skip >= 0 && !this.gotFin) { if (skip < n) { const b = body.subarray(at + skip); this.rcvNxt = (this.rcvNxt + b.length) | 0;
          if (this.up.closed) { r.tcpOut(this, RST | ACK, this.nxt); this.drop(); return; }      // the other side is gone, as when a real server answers with a reset
          this.up.write(b); skip = n; }
        if (flags & FIN && skip === n) { this.rcvNxt = (this.rcvNxt + 1) | 0; this.gotFin = true; this.up.end(); } }
    } else if (skip !== 0) { this.ackDue = true; r.dirty.add(this); }   // keepalive or window probe
    if (this.gotFin && this.finAcked) { if (this.ackDue) this.sendAck(); this.up.done?.(); this.drop(); return; }
    this.pump();
  }
  // every 100 ms while something is under way; false: nothing to wait for
  check(now) {
    if (this.synAt) { if (now - this.synAt > 1000) { if (++this.syns > 5) { this.drop(); if (this.dialed) this.onrefused?.(); else this.up?.abort(); return false; } if (this.dialed) { this.synAt = now; this.r.tcpOut(this, SYN, this.iss, null, SYN_OPTS); } else this.synAck(); } return true; }
    if (this.state !== 'open') return false; const under = (this.nxt - this.una) | 0; if (!under && !this.qBytes) return false;
    if (now - this.sentAt > this.rto && this.r.nic.waiting === 0) { this.sentAt = now; this.rto = Math.min(this.rto * 2, 10000);
      if (under && (this.wnd > 0 || this.finSent)) { this.r.count.resent++; this.rewind(); this.pump(); } else this.r.tcpOut(this, ACK, (this.una - 1) | 0); }   // window closed: ask whether it has opened
    return true;
  }
}
