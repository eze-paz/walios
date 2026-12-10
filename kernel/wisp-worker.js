// Browser WISP bridge worker: owns a WebSocket to the WISP relay and gives the
// (synchronous) OS worker blocking TCP via a SharedArrayBuffer + Atomics.
// TCP -> WISP frames over the WebSocket; DNS -> DoH fetch. Mirrors the node
// sock-bridge op protocol so wali-worker.js uses the same call shape.
'use strict';
const OP = { CONNECT: 1, SEND: 2, RECV: 3, CLOSE: 4, POLL: 5, UDP: 6, SENDTO: 7, RECVFROM: 8, PING: 9, LISTEN: 10, ACCEPT: 11, PINGPOLL: 12,
  SERIALCFG: 13, SIGNALS: 14, SERIALLIST: 15 };
// Desktop app only (the relay on this PC, see FALLBACK below): real UDP datagrams (WISP stream
// type 0x02, one stream per destination) and serial ports (sandpie extension 0x80 / 0xF7-0xF9,
// desktop/wisp/udp-serial.js). Elsewhere UDP stays DNS-only and serial ports do not exist.
const serialLists = new Map();    // request id -> {text, done} (0xf9 reply)
let nextSerialList = 1;
const listenReqs = new Map();     // listen stream id -> {status, port} (0xf5 reply)
const listeners = new Map();      // listener id -> bound relay port
const acceptQs = new Map();       // relay port -> [{sid, ip, port}] pending inbound conns
const EAGAIN = -11, ECONNREFUSED = -111, EPIPE = -32, EBADF = -9, EINVAL = -22, ENETUNREACH = -101;
// WISP v1 + the riscv-vm's ICMP extension (see riscv-vm/web/wisp-egress.js)
const F = { CONNECT: 0x01, DATA: 0x02, CONTINUE: 0x03, CLOSE: 0x04, PING: 0xf1, PONG: 0xf2 };

let ctl, data, ws, wsReady = false, wsErr = false, RELAY;
// Relay health, so a dead relay fails fast instead of every connect() and DNS lookup waiting
// out its own timer (a kernel created before the desktop relay's url was known kept a dead
// relay for good: HTTPS hung, DNS answered made-up 10.x addresses). 'connecting' until the
// first open/close, 'up', or 'down' (the last attempt failed). The host can repoint a live
// worker at another relay with {t:'relay', url, fallback}.
let relayState = 'connecting', relayFails = 0, relayDownSaid = false, wsGen = 0;
// Readiness table (worker engine): the tail of the SAB, when the host made it big enough,
// holds one slot per socket -- [id, state] with state 1 readable/closed, 0 not, -1 unknown --
// so the kernel's poll() reads memory instead of a blocking round trip to this worker (each
// one used to stop the whole kernel thread; Go's netpoller polls every armed socket every
// 10 ms). Header: magic, slot count. Absent on an old host's 64 KB SAB: the kernel then polls
// as before.
const RMAGIC = 0x57524459, RSLOTS = 512, RBYTES = 8 + RSLOTS * 8;
let ready = null;
function rset(id, v) { if (!ready || id <= 0) return; const i = 2 + (id % RSLOTS) * 2; if (Atomics.load(ready, i) !== id) { Atomics.store(ready, i + 1, -1); Atomics.store(ready, i, id); } Atomics.store(ready, i + 1, v); }
function rclear(id) { if (!ready || id <= 0) return; const i = 2 + (id % RSLOTS) * 2; if (Atomics.load(ready, i) === id) { Atomics.store(ready, i + 1, -1); Atomics.store(ready, i, 0); } }
const rsync = (id, s) => rset(id, s.rxq.length || s.closed ? 1 : 0);
const streams = new Map();        // wisp stream id -> {rxq:RxQ, closed, via, rx, tx, spec}
// Received bytes wait in reused fixed-size chunks, not in one fresh copy per frame. A copy per
// frame sat in the queue long enough to be moved to the old generation, and once read it stayed
// allocated until the next full GC: a fast download left that garbage piling up in the tab.
// Now the only per-frame allocation is the WebSocket's own message, which dies young. Chunks go
// back to a free list (at most RX_POOL_MAX bytes, dropped RX_POOL_IDLE_MS after the last use).
const RX_CHUNK = 65536, RX_POOL_MAX = 24 << 20, RX_POOL_IDLE_MS = 5000;
const rxFree = []; let rxTrim = 0, rxUsedAt = 0;
const rxGet = () => { rxUsedAt = Date.now(); return rxFree.pop() || new Uint8Array(RX_CHUNK); };
const rxPut = (c) => { rxUsedAt = Date.now(); if (rxFree.length * RX_CHUNK < RX_POOL_MAX) rxFree.push(c);
  if (!rxTrim) rxTrim = setInterval(() => { if (Date.now() - rxUsedAt < RX_POOL_IDLE_MS) return; rxFree.length = 0; clearInterval(rxTrim); rxTrim = 0; }, RX_POOL_IDLE_MS); };
class RxQ {                       // a byte queue; .length is 1 while there is something to read (as the array it replaces)
  constructor() { this.q = []; this.r = 0; this.w = RX_CHUNK; this.bytes = 0; }
  get length() { return this.bytes ? 1 : 0; }
  push(b) { let o = 0; const n = b.length; this.bytes += n;
    while (o < n) { if (this.w === RX_CHUNK) { this.q.push(rxGet()); this.w = 0; }
      const k = Math.min(n - o, RX_CHUNK - this.w); this.q[this.q.length - 1].set(b.subarray(o, o + k), this.w); this.w += k; o += k; } }
  read(dst, max) { let o = 0; const n = Math.min(max, this.bytes);   // -> bytes copied to dst[0..]
    while (o < n) { const last = this.q.length === 1, end = last ? this.w : RX_CHUNK, k = Math.min(n - o, end - this.r);
      dst.set(this.q[0].subarray(this.r, this.r + k), o); this.r += k; o += k;
      if (this.r === end && (!last || end === RX_CHUNK)) { rxPut(this.q.shift()); this.r = 0; } }
    this.bytes -= n;
    if (!this.bytes && this.q.length) { rxPut(this.q.shift()); this.r = 0; this.w = RX_CHUNK; }   // drained: an idle stream holds no chunk
    return n; }
  free() { for (const c of this.q) rxPut(c); this.q = []; this.r = 0; this.w = RX_CHUNK; this.bytes = 0; }
}
// Per-connection fallback (desktop app): RELAY is the relay on this PC and FALLBACK this
// origin's /wisp. A TCP connection the local relay could not open (CLOSE 0x42 before any
// byte came back: behind a proxy that wants a login or decrypts HTTPS, say) is opened again
// through FALLBACK, whose WebSocket Chromium carries through the proxy. The bytes the guest
// sent meanwhile are kept (up to TX_KEEP) and replayed. After FB_AFTER local failures with
// no local success, new connections go straight to FALLBACK.
let FALLBACK = null, fb = null, localFails = 0, localOk = 0;
const TX_KEEP = 1 << 20, FB_AFTER = 3;
const udpSocks = new Map();       // our udp id -> {rxq:[Uint8Array]}
const pings = new Map();          // ping id -> {status|null}
const resolves = new Map();       // resolve id -> {ip|null, done} (0xf6 reply)
let nextStream = 1, nextUdp = 1, nextPing = 1, nextResolve = 1;
// default to the SAME relay the riscv-vm uses (this origin's /wisp); dev override
// via the 'sab' message's url (e.g. the local wisp-relay.js on :8790).
function defaultRelay() { return `${self.location.protocol === 'https:' ? 'wss' : 'ws'}://${self.location.host}/wisp`; }

let _reDelay = 500, _reTimer = null;
function _scheduleReconnect() {   // relay dropped (e.g. server restart): reconnect with backoff
  wsReady = false;
  if (_reTimer) return;           // one attempt in flight at a time
  _reTimer = setTimeout(() => { _reTimer = null; connectWS(); }, _reDelay);
  _reDelay = Math.min(_reDelay * 2, 10000);
}
function connectWS() {
  const gen = ++wsGen;
  let w;
  try { w = ws = new WebSocket(RELAY); } catch (_) { relayDown(); _scheduleReconnect(); return; }
  w.binaryType = 'arraybuffer';
  w.onopen = () => { if (gen !== wsGen) return; wsReady = true; wsErr = false; _reDelay = 500; relayState = 'up'; relayFails = 0; relayDownSaid = false; };
  w.onerror = () => {};                       // onclose fires next → reconnect there
  // The relay went away (restart, proxy timeout): every stream is at EOF. Keep the entries,
  // marked closed, until the kernel closes each fd -- they used to be cleared here, and the
  // kernel's next RECV on a vanished id threw inside handle(), which ended the serve loop:
  // no reply ever again, the kernel parked in Atomics.wait for good.
  w.onclose = () => {
    if (gen !== wsGen) return;                // a relay we switched away from (see switchRelay)
    wsReady = false; relayDown();
    for (const [id, s] of streams) if (s.via !== 'f' && s.via !== 'o') { s.closed = true; rsync(id, s); }
    _scheduleReconnect();
  };
  w.onmessage = (ev) => { onFrame(ev, 'p'); rxDone(ev); };
}
function relayDown() {
  relayFails++; relayState = 'down';
  if (!relayDownSaid && relayFails >= 2) { relayDownSaid = true; try { self.postMessage({ t: 'relay-down', url: RELAY }); } catch (_) {} }
}
// Wait for the relay: as long as an attempt can still succeed, but once two attempts in a row
// have failed it gets a short grace (~one reconnect), then the caller fails fast.
// A caller that needs the relay while it is down does not wait out the reconnect back-off
// (up to 10 s): one attempt now (at most one a second), so a relay that came back is used at once.
let lastKick = 0;
async function relayWait(ms) {
  const t0 = Date.now();
  if (!wsReady && relayState === 'down' && _reTimer && t0 - lastKick > 1000) {
    lastKick = t0; clearTimeout(_reTimer); _reTimer = null; connectWS();
  }
  while (!wsReady && Date.now() - t0 < ms) {
    if (relayState === 'down' && relayFails >= 2 && Date.now() - t0 > Math.min(ms, 1500)) break;
    await sleep(2);
  }
  return wsReady;
}
// Repoint at another relay (the host learned the right one after this worker started).
// Connections already open on a working relay stay there until they close; new ones use the
// new relay. Streams of a relay that was down are closed (they were dead anyway).
let oldWs = null;
function switchRelay(url, fallback) {
  if (!url || url === RELAY) { if (fallback !== undefined) FALLBACK = fallback && fallback !== RELAY ? fallback : null; return; }
  const prev = ws, prevReady = wsReady;
  let live = 0;
  for (const s of streams.values()) if ((s.via || 'p') === 'p') { if (prevReady && !s.closed) { s.via = 'o'; live++; } else s.closed = true; }
  for (const [id, s] of streams) rsync(id, s);
  if (oldWs) { try { oldWs.onclose = null; oldWs.close(); } catch (_) {} for (const [id, s] of streams) if (s.via === 'o' && !live) { s.closed = true; rsync(id, s); } }
  oldWs = live ? prev : null;
  if (oldWs) { oldWs.onclose = () => { for (const [id, s] of streams) if (s.via === 'o') { s.closed = true; rsync(id, s); } oldWs = null; }; oldWs.onmessage = (ev) => { onFrame(ev, 'o'); rxDone(ev); }; }
  else if (prev) { try { prev.onclose = null; prev.close(); } catch (_) {} }
  RELAY = url; FALLBACK = fallback && fallback !== url ? fallback : null;
  wsReady = false; relayState = 'connecting'; relayFails = 0; relayDownSaid = false; _reDelay = 500;
  if (_reTimer) { clearTimeout(_reTimer); _reTimer = null; }
  if (fb) { try { fb.ws.onclose = null; fb.ws.close(); } catch (_) {} for (const [id, s] of streams) if (s.via === 'f') { s.closed = true; rsync(id, s); } }
  fb = null; localFails = 0; localOk = 0;
  connectWS();
}
// A handled message gives its buffer back at once (every byte kept was copied out of it): left
// to the GC, dead WebSocket messages piled up in the tab during a fast download (measured
// 2026-12-10, git clone: buffer memory at the peak 147 -> 122 MB, and back down 15 s sooner).
const rxDone = (ev) => { try { ev.data.transfer(0); } catch (_) {} };
function onFrame(ev, via) {
  {
    const b = new Uint8Array(ev.data); if (b.length < 5) return;
    const type = b[0], id = new DataView(b.buffer, b.byteOffset).getUint32(1, true), payload = b.subarray(5);
    if (type === F.PONG) { const p = pings.get(id); if (p) p.status = payload[0]; return; } // ICMP reply
    if (type === 0xf6) { const r = resolves.get(id); if (r) { r.ip = (payload.length >= 4 && (payload[0] || payload[1] || payload[2] || payload[3])) ? `${payload[0]}.${payload[1]}.${payload[2]}.${payload[3]}` : null; r.done = true; } return; } // RESOLVE reply
    if (type === 0xf5) { const r = listenReqs.get(id); if (r) { r.status = payload[0]; r.port = payload[1] | (payload[2] << 8); } return; } // LISTEN reply
    if (type === 0xf4) { // relay-pushed inbound connection: [lport:u16][ip:4][pport:u16]
      const lport = payload[0] | (payload[1] << 8);
      streams.set(id, { rxq: new RxQ(), closed: false });
      let q = acceptQs.get(lport); if (!q) { q = []; acceptQs.set(lport, q); }
      q.push({ sid: id, ip: `${payload[2]}.${payload[3]}.${payload[4]}.${payload[5]}`, port: payload[6] | (payload[7] << 8) });
      return; }
    const s = streams.get(id);
    if (s && (s.via || 'p') !== via) return;                             // a frame for the other relay's id
    if (type === 0xf9) { const r = serialLists.get(id); if (r) { r.text = new TextDecoder().decode(payload); r.done = true; } return; } // SERIALLIST reply
    if (type === F.DATA) {                                               // DATA
      if (!s) return;
      if (s.udp) { const u = udpSocks.get(s.udp); if (u) { u.rxq.push(payload.slice()); rset(s.udp, 1); } return; }   // one datagram
      if (!s.rx && via === 'p' && s.spec) localOk++;
      s.rx = true; s.tx = null; s.rxq.push(payload); rset(id, 1);
      s.rxBytes = (s.rxBytes || 0) + payload.length;
      if (!s.rxPaused && s.rxBytes > RX_HIGH) { s.rxPaused = true; rxCtl(id, s, RX_PAUSE); }
    } else if (type === F.CLOSE) {                                       // CLOSE
      if (!s) return;
      if (via === 'p' && s.spec && !s.rx && payload[0] === 0x42 && FALLBACK && s.tx) { localFails++; reroute(id, s); }
      else { s.closed = true; rset(id, 1); }
    }
    // CONTINUE (flow control) — ignored (relay buffer is generous)
  }
}
// DATA in pieces of at most DATA_MAX bytes. Chromium sends a large WebSocket message as several
// frames (a first frame plus continuations), and the relays (sandpie-server wisp.js, the desktop
// app's) took each FRAME as one WISP message: the continuations were misread and dropped, so any
// single write() above ~64 KB lost bytes silently (a 300 KB POST arrived 300 bytes short on the
// worker engine and 170 KB short on the in-process one, whose bridge sends a whole write at once).
const DATA_MAX = 16384;
// Receive flow control (0xfa, a walios extension the relays understand; older relays ignore
// it). WISP has no flow control from relay to client, so a download faster than the guest
// reads (git clone over a fast link) piled up here: up to ~100 MB per stream in the tab
// (measured 2026-12-09, iPhone mode). Above RX_HIGH queued bytes the relay is asked to stop
// reading that stream's socket, below RX_LOW to read again; TCP holds the sender back
// meanwhile. RX_LOW stays well above what a fast link brings in one round trip, so the queue
// never runs dry while the resume travels: same speed, a bounded queue.
const RX_HIGH = 16 << 20, RX_LOW = 8 << 20;
const RX_PAUSE = Uint8Array.of(1), RX_RESUME = Uint8Array.of(0);
const rxCtl = (id, s, p) => { try { wispSend(0xfa, id, p, s.via); } catch (_) {} };   // throws only while the WebSocket is still connecting; its streams start over
function wispSendData(id, b, via) { for (let o = 0; o < b.length; o += DATA_MAX) wispSend(0x02, id, b.subarray(o, Math.min(b.length, o + DATA_MAX)), via); }
// One reused frame buffer: WebSocket.send() copies the bytes it is given before it returns.
let txFrame = new Uint8Array(5 + DATA_MAX), txView = new DataView(txFrame.buffer);
function wispSend(type, id, payload, via) {
  const n = 5 + (payload ? payload.length : 0);
  if (n > txFrame.length) { txFrame = new Uint8Array(n); txView = new DataView(txFrame.buffer); }
  txFrame[0] = type; txView.setUint32(1, id >>> 0, true); if (payload) txFrame.set(payload, 5);
  (via === 'f' ? fb.ws : via === 'o' ? oldWs : ws).send(txFrame.subarray(0, n));
}
// The fallback relay's WebSocket, opened on first need; reconnects like the primary.
function fbOpen() {
  if (fb) return fb;
  fb = { ws: null, ready: false, delay: 500, timer: null };
  const go = () => {
    try { fb.ws = new WebSocket(FALLBACK); } catch (_) { return again(); }
    fb.ws.binaryType = 'arraybuffer';
    fb.ws.onopen = () => { fb.ready = true; fb.delay = 500; };
    fb.ws.onerror = () => {};
    fb.ws.onclose = () => { fb.ready = false; for (const [id, s] of streams) if (s.via === 'f') { s.closed = true; rsync(id, s); } again(); };
    fb.ws.onmessage = (ev) => { onFrame(ev, 'f'); rxDone(ev); };
  };
  const again = () => { if (fb.timer) return; fb.timer = setTimeout(() => { fb.timer = null; go(); }, fb.delay); fb.delay = Math.min(fb.delay * 2, 10000); };
  go();
  return fb;
}
async function fbReady() { fbOpen(); for (let i = 0; i < 4000 && !fb.ready; i++) await sleep(2); return fb.ready; }
// Open stream id again on the fallback relay, then replay what the guest has sent so far.
async function reroute(id, s) {
  s.via = 'f'; s.replaying = true;
  try { self.postMessage({ t: 'wisp-fallback', host: s.host }); } catch (_) {}
  if (!(await fbReady())) { s.replaying = false; s.closed = true; rset(id, 1); return; }
  wispSend(F.CONNECT, id, s.spec, 'f');
  const kept = s.tx || []; s.tx = null; s.replaying = false;
  for (const b of kept) wispSendData(id, b, 'f');
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// DNS: ask the RELAY to resolve the name (browsers can't: DoH is COEP-blocked here)
// and hand back the REAL A record so `ping`/tools display the true IP. We still keep
// a name<->ip map so CONNECT/PING hand the HOSTNAME to the relay (lets it re-resolve
// / do SNI). If the relay can't resolve (offline/slow), fall back to a synthetic 10.x
// so name resolution still "works" the way it used to.
const nameToIp = new Map(), ipToName = new Map(); let synth = (10 << 24) | 1;
function synthIp(name) {
  if (nameToIp.has(name)) return nameToIp.get(name);
  const n = synth++; const ip = `${(n>>>24)&255}.${(n>>>16)&255}.${(n>>>8)&255}.${n&255}`;
  nameToIp.set(name, ip); ipToName.set(ip, name); return ip;
}
async function resolveViaRelay(name) {   // -> real dotted-quad; null if the relay can't; undefined if there is no relay
  if (!(await relayWait(500))) return relayState === 'down' ? undefined : null;   // ride out a reconnect (~500ms)
  const id = nextResolve++; const rec = { ip: null, done: false }; resolves.set(id, rec);
  wispSend(0xf6, id, new TextEncoder().encode(name));
  for (let i = 0; i < 200 && !rec.done; i++) await sleep(2);   // ~400ms budget
  resolves.delete(id); return rec.done ? rec.ip : null;
}
async function ipForName(name) {         // real IP if the relay resolves it, else synthetic
  if (nameToIp.has(name)) return nameToIp.get(name);
  if (HOSTED.test(name)) return synthIp(name);   // answered by the host (see "Host services" below)
  const real = await resolveViaRelay(name);
  if (real) { nameToIp.set(name, real); ipToName.set(real, name); return real; }
  if (real === undefined) return null;   // the relay is down: SERVFAIL, not a made-up address whose connect then fails anyway
  return synthIp(name);
}
async function answerDns(query) {  // -> DNS response carrying a synthetic A record
  const parseQ = (buf, off) => { const l = []; while (buf[off]) { const n = buf[off]; l.push(String.fromCharCode(...buf.subarray(off + 1, off + 1 + n))); off += 1 + n; } return { name: l.join('.'), end: off + 1 }; };
  const id = query.subarray(0, 2);
  const { name, end } = parseQ(query, 12);
  const qtype = (query[end] << 8) | query[end + 1];
  const question = query.subarray(12, end + 4);
  // only answer A (IPv4); AAAA -> empty so glibc/musl falls back to A
  const ip4 = qtype === 1 ? await ipForName(name) : '';
  const ips = ip4 ? [ip4] : [];
  const hdr = new Uint8Array(12); hdr.set(id, 0); const dv = new DataView(hdr.buffer);
  dv.setUint16(2, ip4 === null ? 0x8182 : 0x8180); dv.setUint16(4, 1); dv.setUint16(6, ips.length);   // 0x8182 = SERVFAIL (no relay)
  const ans = ips.map(ip => { const v6 = ip.includes(':');
    const rd = v6 ? Uint8Array.from(ip.split(':').flatMap(h => { const n = parseInt(h || '0', 16); return [n >> 8, n & 255]; })) : Uint8Array.from(ip.split('.').map(Number));
    const a = new Uint8Array(12 + rd.length); const d = new DataView(a.buffer);
    d.setUint16(0, 0xC00C); d.setUint16(2, v6 ? 28 : 1); d.setUint16(4, 1); d.setUint32(6, 60); d.setUint16(10, rd.length); a.set(rd, 12); return a; });
  const total = 12 + question.length + ans.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total); let o = 0; out.set(hdr, o); o += 12; out.set(question, o); o += question.length;
  for (const a of ans) { out.set(a, o); o += a.length; }
  return out;
}

function finish(res) { Atomics.store(ctl, 6, res | 0); Atomics.store(ctl, 1, Atomics.load(ctl, 0)); Atomics.notify(ctl, 1); }

// Host policy (sandpie secrets): while a run that uses a secret is going, the host sets
// the hosts that secret may be sent to, {t:'policy', allow:[...]}; every other outbound
// connection and ping is refused. allow:null lifts it. "*.x.com" = any subdomain of x.com.
// DNS still answers (so the refusal is a clean ECONNREFUSED, not a lookup failure).
let POLICY = null;
self.addEventListener('message', (ev) => { const d = ev.data;
  if (d && d.t === 'policy') POLICY = Array.isArray(d.allow) && d.allow.length ? d.allow.map((h) => String(h).toLowerCase()) : null;
  if (d && d.t === 'relay' && RELAY) switchRelay(String(d.url || ''), d.fallback ? String(d.fallback) : null); });
function allowedHost(host) {
  if (!POLICY) return true;
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  const ok = POLICY.some((p) => (p.startsWith('*.') ? h.endsWith(p.slice(1)) : h === p));
  if (!ok) { try { self.postMessage({ t: 'refused', host: h }); } catch (_) {} }   // the host says why in the tool result
  return ok;
}

// ---- Host services ----
// A name under .sandpie (dropbox.sandpie, ...) is a service the HOST answers, as plain HTTP/1.1
// on port 80: the guest's connection never reaches the relay. The host lists the names it
// serves ({t:'svc', hosts:[...]}); each request goes up whole as {t:'svc-req', rid, host,
// method, path, headers:[[k,v]], body} and the answer comes back as {t:'svc-res', rid, status,
// headers}, {t:'svc-data', rid, b} ..., {t:'svc-end', rid, err}. The response is re-framed
// chunked (or with no body for HEAD/1xx/204/304). Used for Dropbox: the host adds the token,
// so the guest (rclone) only ever holds a placeholder.
const HOSTED = /\.sandpie\.?$/i;
const hostSvc = new Set();
const svcReqs = new Map();        // rid -> conn
let nextRid = 1;
self.addEventListener('message', (ev) => { const d = ev.data; if (!d || typeof d.t !== 'string' || d.t.slice(0, 3) !== 'svc') return;
  if (d.t === 'svc') { hostSvc.clear(); for (const h of d.hosts || []) hostSvc.add(String(h).toLowerCase()); return; }
  const c = svcReqs.get(d.rid); if (c) c.reply(d); });
const enc = new TextEncoder(), dec = new TextDecoder();
function httpConn(id, s, host) {
  let buf = new Uint8Array(0), busy = false, closeAfter = false, dead = false, cur = 0;
  const push = (b) => { if (dead || !b.length) return; s.rxq.push(b); rset(id, 1); };
  const end = () => { s.closed = true; rset(id, 1); };
  const cat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a, 0); o.set(b, a.length); return o; };
  const find = (b, pat, from) => { outer: for (let i = from || 0; i <= b.length - pat.length; i++) { for (let j = 0; j < pat.length; j++) if (b[i + j] !== pat[j]) continue outer; return i; } return -1; };
  const CRLF = [13, 10], HEND = [13, 10, 13, 10];
  // -> {req, used} once a whole request is in buf, null while more is needed, {bad} on garbage
  function parse() {
    const he = find(buf, HEND); if (he < 0) return buf.length > 65536 ? { bad: 431 } : null;
    const lines = dec.decode(buf.subarray(0, he)).split('\r\n');
    const [method, path, ver] = lines[0].split(' ');
    if (!method || !path || !/^HTTP\/1\.[01]$/.test(ver || '')) return { bad: 400 };
    const headers = []; let len = 0, chunked = false, conn = '';
    for (const l of lines.slice(1)) { const i = l.indexOf(':'); if (i <= 0) continue;
      const k = l.slice(0, i).trim(), v = l.slice(i + 1).trim(), kl = k.toLowerCase();
      if (kl === 'content-length') len = +v || 0;
      else if (kl === 'transfer-encoding') chunked = /chunked/i.test(v);
      else if (kl === 'connection') conn = v.toLowerCase();
      else headers.push([k, v]); }
    let p = he + 4, body;
    if (chunked) {
      const parts = [];
      for (;;) { const le = find(buf, CRLF, p); if (le < 0) return null;
        const n = parseInt(dec.decode(buf.subarray(p, le)).split(';')[0], 16); if (!(n >= 0)) return { bad: 400 };
        if (n === 0) { const te = find(buf, HEND, le); if (te < 0) return null; p = te + 4; break; }   // (no trailers expected)
        if (buf.length < le + 2 + n + 2) return null;
        parts.push(buf.subarray(le + 2, le + 2 + n)); p = le + 2 + n + 2; }
      body = new Uint8Array(parts.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of parts) { body.set(x, o); o += x.length; }
    } else { if (buf.length < p + len) return null; body = buf.slice(p, p + len); p += len; }
    return { req: { method, path, headers, body, close: conn === 'close' || ver === 'HTTP/1.0' }, used: p };
  }
  function fail(status, text) {
    push(enc.encode(`HTTP/1.1 ${status} ${text}\r\nContent-Type: text/plain\r\nContent-Length: ${text.length}\r\nConnection: close\r\n\r\n${text}`)); end(); dead = true;
  }
  function next() {
    if (busy || dead) return;
    const r = parse(); if (!r) return;
    if (r.bad) return fail(r.bad, r.bad === 431 ? 'Request Header Fields Too Large' : 'Bad Request');
    buf = buf.slice(r.used); busy = true; closeAfter = r.req.close;
    const rid = cur = nextRid++, q = r.req, noBody = q.method === 'HEAD';
    let started = false, chunkedOut = false;
    svcReqs.set(rid, { reply(d) {
      if (d.t === 'svc-res') {
        started = true; chunkedOut = !noBody && !(d.status < 200 || d.status === 204 || d.status === 304);
        let h = `HTTP/1.1 ${d.status} ${d.statusText || 'OK'}\r\n`;
        for (const [k, v] of d.headers || []) if (!/^(content-length|transfer-encoding|connection|content-encoding|keep-alive)$/i.test(k)) h += `${k}: ${String(v).replace(/[\r\n]/g, ' ')}\r\n`;
        if (chunkedOut) h += 'Transfer-Encoding: chunked\r\n';
        h += (closeAfter ? 'Connection: close\r\n' : '') + '\r\n';
        push(enc.encode(h));
      } else if (d.t === 'svc-data') {
        const b = new Uint8Array(d.b); if (!chunkedOut || !b.length) return;
        push(cat(enc.encode(b.length.toString(16) + '\r\n'), cat(b, enc.encode('\r\n'))));
      } else if (d.t === 'svc-end') {
        svcReqs.delete(rid); cur = 0;
        if (!started) return fail(502, 'Bad Gateway: ' + (d.err || 'no answer'));
        if (d.err) { end(); dead = true; return; }   // cut mid-body: the client sees a short read
        if (chunkedOut) push(enc.encode('0\r\n\r\n'));
        busy = false;
        if (closeAfter) { end(); dead = true; } else next();
      } } });
    const body = q.body.buffer.slice(q.body.byteOffset, q.body.byteOffset + q.body.length);
    try { self.postMessage({ t: 'svc-req', rid, host: host.toLowerCase().replace(/\.$/, ''), method: q.method, path: q.path, headers: q.headers, body }, [body]); }
    catch (e) { svcReqs.get(rid).reply({ t: 'svc-end', err: String(e && e.message || e) }); }
  }
  return {
    feed(b) { buf = cat(buf, b); next(); },
    close() { dead = true; if (cur) { svcReqs.delete(cur); try { self.postMessage({ t: 'svc-abort', rid: cur }); } catch (_) {} cur = 0; } },   // the guest hung up: stop the host's fetch
  };
}

async function handle(op) {
  const a0 = ctl[3], a1 = ctl[4], a2 = ctl[5];
  if (op === OP.CONNECT) {
    { // a host service (a name under .sandpie): no relay involved, so no waiting for one
      const [ip, portStr] = new TextDecoder().decode(data.slice(0, a0)).split('|'), host = ipToName.get(ip) || ip;
      if (HOSTED.test(host)) {   // a host service: plain HTTP served by the host, never the relay
        if (+portStr !== 80 || !hostSvc.has(host)) return finish(ECONNREFUSED);
        const id = nextStream++;
        const s = { rxq: new RxQ(), closed: false, via: 'l', rx: true, host, spec: null, tx: null, txBytes: 0 };
        s.http = httpConn(id, s, host);
        streams.set(id, s); rset(id, 0);
        return finish(id);
      }
    }
    // Straight to the fallback once the local relay has only failed (FB_AFTER times).
    let via = FALLBACK && localFails >= FB_AFTER && !localOk ? 'f' : 'p';
    if (via === 'p') {
      if (!(await relayWait(8000))) { if (!FALLBACK) return finish(ENETUNREACH); via = 'f'; }   // ~8s cap; a relay known down: ~1.5s
    }
    if (via === 'f' && !(await fbReady())) return finish(ECONNREFUSED);
    const spec = new TextDecoder().decode(data.slice(0, a0));   // "ip|port" or "ip|port|T" (T=TLS) or "COM3|0|S"
    const [ip, portStr, flag] = spec.split('|');
    if (flag === 'S') {   // serial port: the local relay only, never a fallback
      if (!FALLBACK || via !== 'p') return finish(-2);   // ENOENT
      const id = nextStream++;
      const hb = new TextEncoder().encode(ip);
      const payload = new Uint8Array(3 + hb.length); payload[0] = 0x80; payload.set(hb, 3);
      streams.set(id, { rxq: new RxQ(), closed: false, via: 'p', rx: false, host: ip, spec: null, tx: null, txBytes: 0 });
      wispSend(0x01, id, payload, 'p');
      return finish(id);
    }
    const host = ipToName.get(ip) || ip;  // hand the hostname to the relay (it resolves)
    if (!allowedHost(host)) return finish(ECONNREFUSED);
    const id = nextStream++;
    const hb = new TextEncoder().encode(host);
    const payload = new Uint8Array(3 + hb.length); payload[0] = flag === 'T' ? 3 : 1; new DataView(payload.buffer).setUint16(1, +portStr, true); payload.set(hb, 3);
    // spec/tx only where a fallback could still take it (a local connection, a fallback relay set)
    const local = via === 'p' && !!FALLBACK;
    streams.set(id, { rxq: new RxQ(), closed: false, via, rx: false, host, spec: local ? payload : null, tx: local ? [] : null, txBytes: 0 });
    rset(id, 0);
    wispSend(0x01, id, payload, via);
    return finish(id);
  }
  if (op === OP.PING) { // ICMP kickoff: data = "ip[|port]" spec. Swap the synthetic IP
    // back to the hostname (like CONNECT) so the relay resolves + pings it. Returns a
    // ping id immediately; the OS worker polls PINGPOLL, so nothing blocks the worker.
    for (let i = 0; i < 250 && !wsReady; i++) await sleep(2);
    const spec = new TextDecoder().decode(data.slice(0, a0)).split('|')[0];
    const host = ipToName.get(spec) || spec;
    const id = nextPing++; const rec = { status: null }; pings.set(id, rec);
    if (!allowedHost(host)) rec.status = 1;   // host policy: unreachable
    else if (wsReady) {
      const hb = new TextEncoder().encode(host);
      const p = new Uint8Array(3 + hb.length); p[0] = 0xff; new DataView(p.buffer).setUint16(1, 4000, true); p.set(hb, 3);
      wispSend(F.PING, id, p);
      setTimeout(() => { if (rec.status === null) rec.status = 1; }, 6000); // no PONG -> unreachable
    } else rec.status = 1;
    return finish(id);
  }
  if (op === OP.PINGPOLL) { const rec = pings.get(a0); if (!rec) return finish(EBADF);
    if (rec.status === null) return finish(EAGAIN);         // still in flight
    const st = rec.status; pings.delete(a0); return finish(st === 0 ? 0 : 1); } // 0 = replied
  if (op === OP.LISTEN) { // a0 = wanted port -> res = listener id, ctl[7] = actual relay port
    for (let i = 0; i < 4000 && !wsReady; i++) await sleep(2);   // wait for (re)connect, ~8s cap
    if (!wsReady) return finish(ECONNREFUSED);
    const id = nextStream++;
    const req = { status: -1, port: 0 }; listenReqs.set(id, req);
    const pl = new Uint8Array(2); pl[0] = a0 & 0xff; pl[1] = (a0 >> 8) & 0xff;
    wispSend(0xf3, id, pl);
    for (let i = 0; i < 1500 && req.status === -1; i++) await sleep(2);
    listenReqs.delete(id);
    if (req.status !== 0) return finish(-98); // EADDRINUSE
    listeners.set(id, req.port);
    if (!acceptQs.has(req.port)) acceptQs.set(req.port, []);
    ctl[7] = req.port;
    return finish(id);
  }
  if (op === OP.ACCEPT) { // a0 = listener id, a1 = probe
    const lp = listeners.get(a0); if (lp === undefined) return finish(EINVAL);
    await sleep(0); // pump inbound-connection frames
    const q = acceptQs.get(lp);
    while (!q.length) { if (a1) return finish(EAGAIN); await sleep(5); }
    const c = q.shift();
    const peer = new TextEncoder().encode(`${c.ip}|${c.port}`);
    data.set(peer, 0); ctl[7] = peer.length;
    return finish(c.sid);
  }
  // UDP socket ids come from the stream counter: CLOSE takes one id for both kinds, and a UDP
  // id equal to a TCP stream's closed that stream.
  if (op === OP.UDP) { const id = nextStream++; udpSocks.set(id, { rxq: [], dests: new Map() }); rset(id, 0); return finish(id); }
  if (op === OP.SENDTO) { // a1=payloadlen a2=addrlen. Port 53: answered here (the name map
    // CONNECT relies on). Desktop app: anything else goes out as a real datagram, one WISP UDP
    // stream per destination. Elsewhere it is dropped, as before.
    const addr = new TextDecoder().decode(data.slice(a1, a1 + a2)); const [dip, portStr] = addr.split('|');
    const st = udpSocks.get(a0); if (!st) return finish(EBADF);
    if (+portStr === 53) { try { const resp = await answerDns(data.slice(0, a1)); st.rxq.push(resp); rset(a0, 1); } catch {} }
    else if (FALLBACK && !/^127\./.test(dip)) {   // 127.x is the guest's own loopback, never the PC's
      const host = ipToName.get(dip) || dip;
      if (!allowedHost(host)) return finish(ECONNREFUSED);
      for (let i = 0; i < 4000 && !wsReady; i++) await sleep(2);
      if (!wsReady) return finish(-101);   // ENETUNREACH
      let sid = st.dests.get(addr);
      if (!sid || !streams.has(sid) || streams.get(sid).closed) {
        sid = nextStream++; st.dests.set(addr, sid);
        streams.set(sid, { rxq: new RxQ(), closed: false, via: 'p', rx: false, host, spec: null, tx: null, txBytes: 0, udp: a0 });
        const hb = new TextEncoder().encode(host);
        const c = new Uint8Array(3 + hb.length); c[0] = 2; new DataView(c.buffer).setUint16(1, +portStr, true); c.set(hb, 3);
        wispSend(0x01, sid, c, 'p');
      }
      st.real = true;
      wispSend(0x02, sid, data.slice(0, a1), 'p');   // one datagram, never split
    }
    return finish(a1);
  }
  if (op === OP.RECVFROM) { const st = udpSocks.get(a0); if (!st) return finish(EBADF);
    // A real datagram socket blocks until one arrives, as on Linux (callers that want a timeout
    // poll first); the DNS-only one gives up after ~5 s, as before.
    let n = 0; while (!st.rxq.length) { await sleep(2); if (!st.real && ++n > 2500) return finish(0); }
    const msg = st.rxq.shift(); rset(a0, st.rxq.length ? 1 : 0); const k = Math.min(msg.length, a1, data.length); data.set(msg.subarray(0, k), 0); return finish(k); }
  const s = streams.get(a0);
  if (op === OP.SEND) {
    if (!s || s.closed) return finish(EPIPE);
    if (s.via === 'o' && (!oldWs || oldWs.readyState !== 1)) { s.closed = true; rsync(a0, s); return finish(EPIPE); }
    let b = data.subarray(0, Math.min(a1, data.length));     // copied only where it is kept
    if (s.http) { s.http.feed(b.slice()); return finish(b.length); }
    if (s.tx) { s.txBytes += b.length; if (s.txBytes > TX_KEEP && !s.replaying) s.tx = null; else { b = b.slice(); s.tx.push(b); } }   // kept for a replay
    if (!s.replaying) wispSendData(a0, b, s.via);
    return finish(b.length);
  }
  if (op === OP.RECV) {
    if (!s) return finish(EBADF);
    while (!s.rxq.length && !s.closed) await sleep(1);
    if (!s.rxq.length) return finish(0);  // closed = EOF
    const k = s.rxq.read(data, Math.min(a1, data.length));   // never past the SAB window
    s.rxBytes = Math.max(0, (s.rxBytes || 0) - k);
    if (s.rxPaused && s.rxBytes < RX_LOW && !s.closed) { s.rxPaused = false; rxCtl(a0, s, RX_RESUME); }
    rsync(a0, s);
    return finish(k);
  }
  if (op === OP.POLL) { await sleep(0); const lp = listeners.get(a0); // pump WS events (worker blocks in Atomics.wait between ops)
    if (lp !== undefined) { const q = acceptQs.get(lp); return finish(q && q.length ? 1 : 0); }
    if (s) return finish(s.rxq.length || s.closed ? 1 : 0); const u = udpSocks.get(a0); if (u) return finish(u.rxq.length ? 1 : 0);
    return finish(1); }   // unknown id: report readable so the read fails with EBADF instead of polling for ever
  if (op === OP.SERIALCFG || op === OP.SIGNALS) {   // a0 = serial stream id, data = 0xF7 / 0xF8 payload
    if (!s || s.closed) return finish(EBADF);
    try { wispSend(op === OP.SERIALCFG ? 0xf7 : 0xf8, a0, data.slice(0, op === OP.SERIALCFG ? 8 : 3), 'p'); } catch (_) { return finish(-5); }
    return finish(0);
  }
  if (op === OP.SERIALLIST) {   // -> utf8 "COM3\tmaker\n..." in data, length in res and ctl[7]
    if (!FALLBACK) { ctl[7] = 0; return finish(0); }
    for (let i = 0; i < 1000 && !wsReady; i++) await sleep(2);
    if (!wsReady) { ctl[7] = 0; return finish(0); }
    const id = nextSerialList++; const rec = { text: '', done: false }; serialLists.set(id, rec);
    wispSend(0xf9, id, new Uint8Array(0), 'p');
    for (let i = 0; i < 1500 && !rec.done; i++) await sleep(2);
    serialLists.delete(id);
    const b = new TextEncoder().encode(rec.text).subarray(0, data.length);
    data.set(b, 0); ctl[7] = b.length; return finish(b.length);
  }
  if (op === OP.CLOSE) {
    if (s && s.rxq.free) s.rxq.free();
    if (s && s.http) { s.http.close(); streams.delete(a0); rclear(a0); }
    else if (s) { try { if (s.via !== 'f' || (fb && fb.ready)) wispSend(0x04, a0, new Uint8Array([0]), s.via); } catch (_) {} streams.delete(a0); rclear(a0);
      if (s.via === 'o' && oldWs && ![...streams.values()].some((x) => x.via === 'o')) { try { oldWs.onclose = null; oldWs.close(); } catch (_) {} oldWs = null; } }
    const u = udpSocks.get(a0);
    if (u) { for (const sid of u.dests.values()) { if (streams.delete(sid)) { try { wispSend(0x04, sid, new Uint8Array([0]), 'p'); } catch (_) {} } } udpSocks.delete(a0); rclear(a0); }
    return finish(0);
  }
  finish(EINVAL);
}

// Message bridge (kernel without SharedArrayBuffer, see opfs-worker.js servePort):
// {t:'call', id, op, a0, a1, a2, bytes} -> {t:'reply', id, res, aux, data}, one at a time.
function servePort(port) {
  const CTL = new Int32Array(8);
  let chain = Promise.resolve(), pdata = null;
  port.onmessage = (ev) => {
    const m = ev.data; if (!m || m.t !== 'call') return;
    chain = chain.then(async () => {
      const inb = m.bytes ? new Uint8Array(m.bytes) : null;
      ctl = CTL; ctl.fill(0);
      const need = Math.max(1 << 20, inb ? inb.length : 0, (m.op === OP.RECV || m.op === OP.RECVFROM) ? (m.a1 | 0) : 0);
      if (!pdata || pdata.length < need) pdata = new Uint8Array(need);   // reused: only the reply's bytes are copied out
      data = pdata;
      if (inb) data.set(inb, 0);
      ctl[2] = m.op; ctl[3] = m.a0 | 0; ctl[4] = m.a1 | 0; ctl[5] = m.a2 | 0;
      try { await handle(m.op); } catch (e) { try { finish(-5); } catch (_) {} }   // -5 = EIO
      let n = 0;
      if ((m.op === OP.RECV || m.op === OP.RECVFROM) && ctl[6] > 0) n = Math.min(ctl[6], data.length);
      else if ((m.op === OP.ACCEPT || m.op === OP.SERIALLIST) && ctl[7] > 0) n = Math.min(ctl[7], data.length);
      const out = data.slice(0, n);
      port.postMessage({ t: 'reply', id: m.id, res: ctl[6], aux: ctl[7], data: out.buffer }, [out.buffer]);
    });
  };
}

self.onmessage = async (ev) => {
  if (!ev.data || ev.data.t !== 'sab' || RELAY) return;
  RELAY = ev.data.url || defaultRelay();
  FALLBACK = ev.data.fallback && ev.data.fallback !== RELAY ? ev.data.fallback : null;
  connectWS();
  self.postMessage({ ready: true });
  if (ev.data.port) { servePort(ev.data.port); return; }
  ctl = new Int32Array(ev.data.sab, 0, 8);
  const sb = ev.data.sab.byteLength;
  if (sb >= 32 + 65536 + RBYTES) {   // a host that sized the SAB for the readiness table (32 + 64 KB + RBYTES)
    data = new Uint8Array(ev.data.sab, 32, sb - 32 - RBYTES);
    ready = new Int32Array(ev.data.sab, sb - RBYTES, RBYTES / 4);
    Atomics.store(ready, 1, RSLOTS); Atomics.store(ready, 0, RMAGIC);
  } else data = new Uint8Array(ev.data.sab, 32);
  let last = 0;
  while (true) {
    // waitAsync (not the blocking Atomics.wait) so this worker's event loop stays
    // live to deliver ws.onmessage — otherwise a blocked thread never processes
    // relay->browser frames (PONG/DATA) that arrive while we're parked, which broke
    // ping (the ICMP PONG was never delivered). One op is ever in flight (the OS
    // worker blocks on the reply), so this stays a clean request/response loop.
    const r = Atomics.waitAsync(ctl, 0, last);
    if (r.async) await r.value;
    const seq = Atomics.load(ctl, 0); if (seq === last) continue; last = seq;
    if (ctl[2] === 0) break;
    // A throw inside handle() must still answer, or the kernel waits for this reply for ever.
    try { await handle(ctl[2]); } catch (e) { try { finish(-5); } catch (_) {} }   // -5 = EIO
  }
};
