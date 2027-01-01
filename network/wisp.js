// WISP v1 relay — TCP over WebSocket, for browser VMs that need real sockets.
//
// A browser cannot open a TCP connection, so an emulated guest's network stack
// terminates TCP client-side and forwards the payload here. This end opens the
// real socket. That is the whole trick behind `apk` working inside an in-browser
// Linux VM.
//
// Protocol (WISP v1, little-endian, [type:u8][stream:u32][payload]):
//   0x01 CONNECT   c→s  [type:u8 (1=TCP)][port:u16][hostname:utf8]
//   0x02 DATA      both [bytes]
//   0x03 CONTINUE  s→c  [buffer_remaining:u32]   flow control
//   0x04 CLOSE     both [reason:u8]
// The server opens the window with a CONTINUE on stream 0; until that arrives
// the reference client (v86's wisp_network.js) buffers everything and sends
// nothing, which looks exactly like a hung relay. We never send PROTOEXT (0x05)
// — that is the v2 upgrade, and v1 clients ignore it.
//
// ── Who may use this, and to reach what ────────────────────────────────────
// The defaults are narrow because an UNAUTHENTICATED relay that connects
// anywhere on request will be found and abused. This one is not
// unauthenticated: `attachWisp` is handed a session verifier, browsers are held
// to same-origin on the handshake, and without a valid SSO session (or
// WISP_TOKEN) the upgrade is refused. Anonymous /guest visitors get no session
// cookie, so they cannot open a stream at all.
//
// So the destination allowlists are defence-in-depth against a compromised or
// careless signed-in account, not a defence against the internet. They can be
// opened deliberately:
//   * off unless WISP_ENABLED=1;
//   * destination host must match WISP_ALLOW_HOSTS (default: Alpine mirrors),
//     where a bare "*" means any host;
//   * destination port must be in WISP_ALLOW_PORTS (default: 80,443), where a
//     bare "*" means any port.
// Opening both makes this a general outbound TCP proxy for signed-in users —
// which is the point when the guest VM needs ssh, git or a mail port, and is a
// deliberate choice rather than an oversight. What it costs: connections egress
// from this host's IP, so misuse lands in someone else's abuse log as us.
//
// What does NOT relax with the allowlists, and is not env-configurable:
// `resolvePublicHost` from netguard.js resolves the name, refuses
// private/loopback/link-local addresses, and connects to the resolved IP so a
// name cannot pass the check and then re-resolve inward (DNS rebinding). The
// internal network stays unreachable however wide the allowlists are set.

// ── ICMP echo (private extension, types 0xF1/0xF2) ─────────────────────────
// A browser cannot emit ICMP, so a guest's ping has nowhere to go and the old
// answer was to fake a reply locally — which reported success for addresses
// that do not exist. Since every other packet already crosses this relay, the
// meaningful question is whether *this host* can reach the address, and that is
// the only thing these frames ask:
//   0xF1 PING  c→s  id in the stream field, payload [dst:4 bytes][timeout:u16]
//   0xF2 PONG  s→c  id in the stream field, payload [status:u8], 0 = replied
// The client owns the reply packet; we return one byte. Same gates as TCP: the
// address goes through isBlockedIp, so this cannot become an internal-network
// scanner, and concurrency is capped so it cannot become a flooder.
//
// A browser guest has no DNS of its own, so it cannot produce those four bytes
// in the first place — walios hands us the NAME and we resolve it here, exactly
// as CONNECT does. Hence a second PING payload shape, told apart by a leading
// 0xFF (never a valid first octet of a pingable address):
//   0xF1 PING  c→s  payload [0xff][timeout:u16][host:utf8]
// Without this branch the old parser read 0xff and the first bytes of the name
// as the address and pinged nonsense — `ping google.com` went to 255.160.15.103
// and every guest ping reported 100% loss.

// ── Name resolution (private extension, type 0xF6) ──────────────────────
// Same reason: the guest has no resolver and DoH is COEP-blocked in the page, so
// it asks us for the A record and falls back to a synthetic 10.x address when we
// do not answer. Every name therefore displayed as 10.0.0.x, which is a lie the
// moment anyone reads it back.
//   0xF6 RESOLVE  c→s  id in the stream field, payload [host:utf8]
//   0xF6 RESOLVE  s→c  id in the stream field, payload [a:4 bytes], all-zero = no answer
// It resolves through the same `resolvePublicHost`, so a name that resolves
// inward is refused here too and simply reports no answer.

const crypto = require('crypto');
const net = require('net');
const tls = require('tls');   // relay-side TLS termination for conntype 0x03
const { execFile } = require('child_process');
const { resolvePublicHost, isBlockedIp } = require('./netguard');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// Per-stream credit, in DATA packets. The client decrements on send and stalls
// at zero until we replenish; we top it back up as we drain writes.
const WINDOW = 128;
const MAX_STREAMS = 32;
const MAX_FRAME = 1 << 20;
// Bytes held for a side that reads slowly: above HELD the other side waits; a client that ignores
// its window (at most WINDOW packets are out otherwise) loses the stream at HELD_MAX.
const HELD = 1 << 18, HELD_MAX = 16 << 20;

// Echoes in flight per connection. Each one is a process, so this is a much
// harder limit than the stream cap: a client that pings faster than replies
// arrive gets refusals, not an unbounded fork bomb.
const MAX_PINGS = 4;
const PING_TIMEOUT_MAX_MS = 5000;

const envList = (v, dflt) =>
  (v || dflt).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

const envNum = (k) => Math.max(0, Number(process.env[k]) || 0);

function config() {
  return {
    enabled: process.env.WISP_ENABLED === '1',
    // Suffix match, so "alpinelinux.org" covers dl-cdn.alpinelinux.org.
    // A bare "*" in either list means "anything" — see hostAllowed/portAllowed.
    hosts: envList(process.env.WISP_ALLOW_HOSTS, 'alpinelinux.org'),
    ports: envList(process.env.WISP_ALLOW_PORTS, '80,443'),
    origins: envList(process.env.WISP_ALLOW_ORIGINS, ''),
    token: process.env.WISP_TOKEN || '',
    deny: envList(process.env.WISP_DENY_HOSTS, ''),   // never reached, even with hosts "*" (names or addresses: this machine's own public one)
    // Limits for a relay that strangers can reach. 0 or unset = none. An Origin check only holds back
    // browsers (any other program can send the header), so these are what bounds the damage.
    maxConns: envNum('WISP_MAX_CONNS'), maxConnsPerIp: envNum('WISP_MAX_CONNS_PER_IP'),
    dayBytes: envNum('WISP_MAX_MB_PER_DAY') * 1e6, dayBytesPerIp: envNum('WISP_MAX_MB_PER_DAY_PER_IP') * 1e6,
    slowBytes: envNum('WISP_SLOW_MBIT') * 125000,   // set: an address over its day is slowed to this, not cut off
    perMinute: envNum('WISP_MAX_REQUESTS_PER_MIN_PER_IP'),   // connects, lookups and pings
  };
}

// Who is asking. Behind a reverse proxy on this machine (WISP_TRUST_PROXY=1) that is the X-Real-IP it
// sets; IPv6 counts per /64, which is what one subscriber gets.
function clientKey(req) {
  const ip = String((process.env.WISP_TRUST_PROXY === '1' && req.headers['x-real-ip']) || req.socket.remoteAddress || '').toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  if (net.isIP(ip) !== 6) return ip;
  const [a, b] = ip.split('%')[0].split('::'), h = a ? a.split(':') : [], t = b ? b.split(':') : [];
  return [...h, ...Array(b === undefined ? 0 : Math.max(0, 8 - h.length - t.length)).fill('0'), ...t].slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':') + '::/64';
}

/** Use per client and in total: open connections, bytes this UTC day, requests this minute. */
function usage() {
  const ips = new Map(), all = { conns: 0, bytes: 0 };
  let day = '', minute = 0;
  const roll = () => {
    const d = new Date().toISOString().slice(0, 10), m = Math.floor(Date.now() / 60000);
    if (m !== minute) { minute = m; for (const u of ips.values()) u.reqs = 0; }
    if (d !== day) { day = d; all.bytes = 0; for (const [k, u] of ips) { u.bytes = 0; if (!u.conns) ips.delete(k); } }
  };
  // Which limits were reached, first time per UTC day (today and yesterday): a host can report them.
  const reached = new Map();
  const hit = (limit) => {
    const at = new Date().toISOString(), key = at.slice(0, 10) + ' ' + limit;
    if (reached.has(key)) return;
    const old = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    for (const k of reached.keys()) if (k.slice(0, 10) < old) reached.delete(k);
    reached.set(key, { limit, value: envNum(limit), at });
  };
  return { all, hit, reached: () => [...reached.values()], get(k) { roll(); let u = ips.get(k); if (!u) ips.set(k, u = { conns: 0, bytes: 0, reqs: 0, slowed: 0 }); return u; } };
}

function hostAllowed(host, allow) {
  if (allow.includes('*')) return true;
  const h = String(host).toLowerCase().replace(/\.$/, '');
  return allow.some(a => h === a || h.endsWith('.' + a));
}

// Ports stay as strings rather than being parsed up front, so that '*' can mean
// the same thing here as it does for hosts. Number() would have turned it into
// NaN and silently allowed nothing.
function portAllowed(port, allow) {
  return allow.includes('*') || allow.includes(String(port));
}

// ── Minimal RFC 6455 server framing ────────────────────────────────────────
// Hand-rolled rather than pulling in `ws`: this repo has no build step and
// deploys by copying files, so a new runtime dependency is a deploy hazard for
// one endpoint. Binary frames only, which is all WISP uses.

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
}

// The header only: the payload is written after it, not copied behind it (a relay with many
// downloads spent most of its memory on such copies).
function frameHeader(len, opcode = 0x2) {
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode; // FIN
  return header;
}

const encodeFrame = (payload, opcode) => Buffer.concat([frameHeader(payload.length, opcode), payload]);

/** Pull complete frames out of `buf`. Returns [frames, rest]. */
function decodeFrames(buf) {
  const out = [];
  let off = 0;
  for (;;) {
    if (buf.length - off < 2) break;
    const b0 = buf[off], b1 = buf[off + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let p = off + 2;
    if (len === 126) {
      if (buf.length - p < 2) break;
      len = buf.readUInt16BE(p);
      p += 2;
    } else if (len === 127) {
      if (buf.length - p < 8) break;
      const big = buf.readBigUInt64BE(p);
      if (big > BigInt(MAX_FRAME)) return [out, null]; // absurd: kill the socket
      len = Number(big);
      p += 8;
    }
    if (len > MAX_FRAME) return [out, null];
    let mask = null;
    if (masked) {
      if (buf.length - p < 4) break;
      mask = buf.subarray(p, p + 4);
      p += 4;
    }
    if (buf.length - p < len) break;
    const payload = Buffer.from(buf.subarray(p, p + len));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    out.push({ opcode, payload, fin: (b0 & 0x80) !== 0 });
    off = p + len;
  }
  return [out, buf.subarray(off)];
}

// ── Connect results (walios extension 0xfb) ────────────────────────────────
// WISP v1 has no "connected" message: a client learns a CONNECT failed only from a
// CLOSE that comes some time later. walios's connect() returned 0 at once, so every
// port of every host looked open (nmap -sT: all open), and a refused connection read
// as one the server hung up on. Now:
//   0xfb on stream 0, sent once at open: this relay reports connect results.
//   0xfb on stream N, empty: stream N is connected (TCP up, or TLS handshake done).
//   CLOSE before that 0xfb: why it failed (connectFailReason), so connect() can fail the
//   way Linux's does. Clients that do not know 0xfb ignore it.
// The reasons are WISP v2's: 0x42 unreachable, 0x43 no answer, 0x44 refused.
function connectFailReason(e) {
  const c = e && e.code;
  if (c === 'ECONNREFUSED' || c === 'ECONNRESET') return 0x44;   // ECONNREFUSED in the guest
  if (c === 'ETIMEDOUT') return 0x43;                            // ETIMEDOUT
  return 0x42;                                                   // EHOSTUNREACH
}

// ── The relay ──────────────────────────────────────────────────────────────

/**
 * @param server        the http.Server to hook `upgrade` on
 * @param log           console-like
 * @param verifySession optional `(req) => user|null`. When supplied, a valid
 *                      signed-in session is sufficient authorisation, which is
 *                      how a host app runs it: a WebSocket upgrade is an
 *                      ordinary HTTP request and carries the session cookie,
 *                      so the relay inherits SSO instead of needing a second,
 *                      separately-managed shared secret.
 * @param onOpen        optional `(socket, user) => void`, called once per accepted
 *                      connection (a host can meter its bytes).
 * @returns {{ limitsReached: () => { limit: string, value: number, at: string }[] }}
 *                      the WISP_MAX_* limits reached today and yesterday (UTC).
 */
function attachWisp(server, log = console, verifySession = null, onOpen = null) {
  const used = usage();
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/wisp') return; // not ours; another handler may take it
    socket.on('error', () => {});   // a client that drops the line while it is being refused must not stop the relay

    const cfg = config();
    const deny = reason => {
      log.warn?.(`[wisp] refused: ${reason}`);
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    };
    if (!cfg.enabled) return deny('WISP_ENABLED is not 1');

    // Cross-site WebSocket hijacking. Browsers attach cookies to cross-origin
    // WebSocket handshakes and there is no preflight, so authenticating by
    // session makes the Origin check MORE important, not less: without it any
    // page on the internet could open a relay stream carrying a signed-in
    // user's cookie. Hence the default below is same-origin, not "anything".
    const origin = (req.headers.origin || '').toLowerCase();
    if (cfg.origins.length) {
      if (!cfg.origins.includes(origin)) {
        return deny(`origin ${origin || '(none)'} not in WISP_ALLOW_ORIGINS`);
      }
    } else if (origin) {
      // No explicit allowlist: require the request to come from a page served
      // by this same host. An absent Origin is a non-browser client (curl, the
      // self-test) and falls through to the auth check below.
      let host;
      try { host = new URL(origin).host.toLowerCase(); } catch { host = null; }
      if (host !== (req.headers.host || '').toLowerCase()) {
        return deny(`cross-origin ${origin} (set WISP_ALLOW_ORIGINS to permit)`);
      }
    }

    // Authorisation. A valid SSO session is enough — the relay is for
    // signed-in users of this app, and reusing the session means there is no
    // second secret to distribute, rotate, or leak into a URL. WISP_TOKEN
    // stays as the escape hatch for clients that have no cookie (a VM page on
    // another origin, local development, the self-test).
    const user = verifySession ? verifySession(req) : null;
    const tokenOk = cfg.token && url.searchParams.get('token') === cfg.token;
    if (verifySession && !user && !tokenOk) {
      return deny(cfg.token ? 'no valid session and bad token' : 'no valid session');
    }
    if (!verifySession && cfg.token && !tokenOk) {
      return deny('bad or missing token');
    }
    if (user) log.log?.(`[wisp] session ${user.email || user.sub || '?'}`);
    const key = req.headers['sec-websocket-key'];
    if ((req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key) {
      return socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    }

    const who = clientKey(req), mine = used.get(who);
    const hit = (limit, why) => { used.hit(limit); return why; };
    const overOwn = () => cfg.dayBytesPerIp > 0 && mine.bytes >= cfg.dayBytesPerIp && !!hit('WISP_MAX_MB_PER_DAY_PER_IP', 'used up');
    const over = () => (cfg.dayBytes && used.all.bytes >= cfg.dayBytes ? hit('WISP_MAX_MB_PER_DAY', 'daily total used up')
      : !cfg.slowBytes && overOwn() ? `${who} used up its day` : '');
    const full = over() || (cfg.maxConns && used.all.conns >= cfg.maxConns ? hit('WISP_MAX_CONNS', 'too many connections')
      : cfg.maxConnsPerIp && mine.conns >= cfg.maxConnsPerIp ? hit('WISP_MAX_CONNS_PER_IP', `too many connections from ${who}`) : '');
    if (full) { log.warn?.(`[wisp] refused: ${full}`); return socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n'); }
    used.all.conns++; mine.conns++;
    socket.once('close', () => { used.all.conns--; mine.conns--; });
    socket.setKeepAlive(true, 60000);   // a client that vanished gives its place back

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
    socket.setNoDelay(true);
    if (onOpen) { try { onOpen(socket, user); } catch (_) {} }

    const streams = new Map();
    let rx = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    let frag = null, fragLen = 0;   // a message arriving in several frames (see the data handler)
    let closed = false;

    const send = (opcode, ...parts) => {
      if (closed || !socket.writable) return;
      socket.cork();
      socket.write(frameHeader(parts.reduce((n, p) => n + p.length, 0), opcode));
      for (const p of parts) if (p.length) socket.write(p);
      socket.uncork();
    };
    const wisp = (type, stream, payload = Buffer.alloc(0)) => {
      const b = Buffer.alloc(5);
      b[0] = type;
      b.writeUInt32LE(stream >>> 0, 1);
      send(0x2, b, payload);
    };
    const close = (stream, reason) => wisp(0x04, stream, Buffer.from([reason]));

    const shutdown = () => {
      if (closed) return;
      closed = true;
      for (const s of streams.values()) s.sock?.destroy();
      streams.clear();
      socket.destroy();
    };

    // A stream's socket is read only while nothing asks it to wait.
    const flow = (e) => { if (e.sock) { if (e.rxPaused || e.held || e.slow) e.sock.pause(); else e.sock.resume(); } };
    const unslow = (e) => { if (e.slow) { clearTimeout(e.slow); e.slow = null; mine.slowed--; } };
    // Over its day, an address gets WISP_SLOW_MBIT: after n bytes the stream waits as long as they
    // take at its share, one part for each of the address's waiting streams.
    const slow = (stream, e, n) => {
      if (e.slow) clearTimeout(e.slow); else { mine.slowed++; e.until = 0; }
      e.until = Math.max(e.until, Date.now()) + n * 1000 * mine.slowed / cfg.slowBytes;
      e.slow = setTimeout(() => { unslow(e); flow(e); if (streams.get(stream) === e) refill(stream, e); }, e.until - Date.now());
      flow(e);
    };
    // Every relayed byte counts, both ways; whoever goes over is slowed or cut off.
    const count = (stream, e, n) => {
      used.get(who); mine.bytes += n; used.all.bytes += n;
      const why = over(); if (why && !closed) { log.warn?.(`[wisp] cut off: ${why}`); shutdown(); }
      else if (cfg.slowBytes && overOwn()) slow(stream, e, n);
    };
    const tooFast = () => { used.get(who); return ++mine.reqs > cfg.perMinute && cfg.perMinute > 0 && !!hit('WISP_MAX_REQUESTS_PER_MIN_PER_IP', 'throttled'); };
    // The browser reads slowly: its streams' sockets wait, instead of the bytes piling up here.
    socket.on('drain', () => { for (const e of streams.values()) if (e.held) { e.held = false; flow(e); } });

    // Open the window. Without this the client never transmits.
    wisp(0x03, 0, (() => { const b = Buffer.alloc(4); b.writeUInt32LE(WINDOW, 0); return b; })());
    wisp(0xfb, 0, Buffer.from([1]));   // connect results are reported (see connectFailReason)

    const denied = (h) => cfg.deny.length > 0 && hostAllowed(h, cfg.deny);

    async function onConnect(stream, payload) {
      if (streams.size >= MAX_STREAMS || streams.has(stream) || payload.length < 4) return close(stream, 0x03);
      if (tooFast()) return close(stream, 0x49);   // WISP v2's "throttled"
      const kind = payload[0];
      const port = payload.readUInt16LE(1);
      const host = payload.subarray(3).toString('utf8');
      if (kind !== 0x01 && kind !== 0x03) return close(stream, 0x41); // 0x01=TCP 0x03=TLS; UDP unsupported
      if (!hostAllowed(host, cfg.hosts) || denied(host)) {
        log.warn?.(`[wisp] blocked host ${host}`);
        return close(stream, 0x48); // host blocked by policy
      }
      if (!portAllowed(port, cfg.ports)) {
        log.warn?.(`[wisp] blocked port ${port}`);
        return close(stream, 0x48);
      }

      // Register the stream NOW, before the DNS lookup below. A client sends
      // CONNECT and then its first DATA one round trip later, while resolving
      // the name takes however long it takes — so DATA routinely arrives while
      // this function is still awaiting, and the handler dropped it silently
      // because the stream was not in the map yet. The request was gone: the
      // guest waited out its timeout and the relay reported a connection that
      // carried nothing.
      //
      // It hid well. On a loopback relay the lookup is cached and effectively
      // instant, so the window never opens and everything works; over a real
      // network it loses every time.
      const entry = { sock: null, credit: WINDOW, rx: 0, tx: 0, pending: [], pendingBytes: 0, held: false };
      streams.set(stream, entry);

      let ip;
      try {
        ip = await resolvePublicHost(host);
      } catch (e) {
        log.warn?.(`[wisp] ${host}: ${e.message}`);
        streams.delete(stream);
        return close(stream, e.blocked ? 0x48 : 0x42); // 0x42: unreachable
      }
      if (denied(ip)) { streams.delete(stream); return close(stream, 0x48); }
      // Either side may have given up during the lookup.
      if (closed || !streams.has(stream)) return;

      const sock = kind === 0x03
        ? tls.connect({ host: ip, port, servername: host })   // SNI + system-CA validation, native speed
        : net.connect({ host: ip, port, servername: host });
      sock.setNoDelay(true);
      entry.sock = sock;
      if (entry.rxPaused || entry.slow) sock.pause();   // asked to wait before the socket existed
      // Anything that arrived while we were resolving. node buffers writes on
      // a socket that has not finished connecting, so this needs no further
      // sequencing.
      for (const chunk of entry.pending) sock.write(chunk);
      entry.pending = []; entry.pendingBytes = 0;
      refill(stream, entry);

      // Byte counters, because "connected" and "working" are different claims:
      // a stream can open cleanly and then carry nothing in either direction,
      // and from the guest that is indistinguishable from a dead network.
      // Logged on close so one failed request says which half stalled.
      sock.on('connect', () => log.log?.(`[wisp] ${stream} → ${host}:${port} (${ip})`));
      // Connected: tell the client (0xfb), so its connect() returns only now. An error before
      // this is a failed connect (connectFailReason), after it a broken connection (0x03).
      let up = false;
      sock.once(kind === 0x03 ? 'secureConnect' : 'connect', () => {
        up = true;
        if (streams.has(stream)) wisp(0xfb, stream, Buffer.alloc(0));
      });
      sock.on('data', d => {
        entry.rx += d.length;
        wisp(0x02, stream, d);
        if (socket.writableLength > HELD) { entry.held = true; flow(entry); }
        count(stream, entry, d.length);
      });
      sock.on('drain', () => refill(stream, entry));
      sock.on('error', e => {
        if (streams.delete(stream)) close(stream, up ? 0x03 : connectFailReason(e));
      });
      sock.on('close', () => {
        unslow(entry);
        log.log?.(`[wisp] ${stream} closed: ${entry.tx} B to host, ${entry.rx} B back`);
        if (streams.delete(stream)) close(stream, 0x02);
      });
    }

    // Give the client its window back once what it sent has mostly left for the host.
    const refill = (stream, e) => {
      if (e.slow || e.credit > WINDOW / 2 || (e.sock ? e.sock.writableLength : e.pendingBytes) > HELD) return;
      const b = Buffer.alloc(4);
      b.writeUInt32LE(WINDOW - e.credit, 0);
      wisp(0x03, stream, b);
      e.credit = WINDOW;
    };

    // Echo requests currently out. Bounded by MAX_PINGS.
    let pingsInFlight = 0;

    async function onPing(id, payload) {
      const pong = status => wisp(0xf2, id, Buffer.from([status]));
      if (payload.length < 4) return pong(2);
      if (pingsInFlight >= MAX_PINGS || tooFast()) return pong(2);

      // Two payload shapes, and BOTH hand execFile a dotted quad by construction
      // — never a hostname, never anything that could be read as an option:
      //   legacy   [dst:4 bytes][timeout:u16]             (v86 / riscv-vm)
      //   hostname [0xff][timeout:u16][host:utf8]         (walios — no DNS in the
      //            browser, so the name is resolved HERE, like CONNECT, and only
      //            the resolved IP ever reaches ping)
      // (execFile takes an argv, so there is no shell either; belt and braces,
      // because this one is worth being sure about.)
      let ip, ms;
      if (payload[0] === 0xff) {
        ms = Math.min(payload.readUInt16LE(1) || 1000, PING_TIMEOUT_MAX_MS);
        const host = payload.subarray(3).toString('utf8');
        if (!host) return pong(2);
        try { ip = await resolvePublicHost(host); }
        catch (e) { log.warn?.(`[wisp] ping ${host}: ${e.message}`); return pong(2); }
      } else {
        if (payload.length < 6) return pong(2);
        ip = `${payload[0]}.${payload[1]}.${payload[2]}.${payload[3]}`;
        ms = Math.min(payload.readUInt16LE(4) || 1000, PING_TIMEOUT_MAX_MS);
      }
      if (isBlockedIp(ip) || denied(ip)) {
        log.warn?.(`[wisp] blocked ping ${ip}`);
        return pong(2);
      }

      const secs = Math.max(1, Math.round(ms / 1000));

      pingsInFlight++;
      let done = false;
      execFile('ping', ['-n', '-c', '1', '-W', String(secs), ip],
        { timeout: ms + 1000 }, err => {
          if (done) return;          // guard: callback fires once, but cheap
          done = true;
          pingsInFlight--;
          // A non-zero exit is "no reply" and is a perfectly normal answer —
          // most of the internet does not respond to ping. But a missing or
          // unusable binary looks identical from here and would silently turn
          // every ping into a timeout, so say so out loud.
          if (err && (err.code === 'ENOENT' || err.code === 'EACCES')) {
            log.warn?.(`[wisp] ping unavailable (${err.code}); ICMP will always fail`);
          }
          pong(err ? 1 : 0);
        });
    }

    // Answer the guest's A-record lookup (0xF6). Same resolver, same gate as
    // CONNECT: a name that points inward throws and we answer 0.0.0.0, which the
    // client reads as "no answer" and falls back to its synthetic address.
    async function onResolve(id, payload) {
      const reply = ip => wisp(0xf6, id, ip ? Buffer.from(ip.split('.').map(Number)) : Buffer.alloc(4));
      const host = payload.toString('utf8');
      if (!host || tooFast()) return reply(null);
      try {
        const ip = await resolvePublicHost(host);
        // IPv6 has no place in a 4-byte A record; the client asks for A only.
        return reply(/^\d+\.\d+\.\d+\.\d+$/.test(ip) ? ip : null);
      } catch (e) {
        log.warn?.(`[wisp] resolve ${host}: ${e.message}`);
        return reply(null);
      }
    }

    function onWisp(frame) {
      const type = frame[0];
      const stream = frame.readUInt32LE(1);
      const payload = frame.subarray(5);
      switch (type) {
        case 0x01:
          onConnect(stream, payload).catch(() => close(stream, 0x03));
          break;
        case 0x02: {
          const e = streams.get(stream);
          if (!e) break;
          e.tx += payload.length;
          // The socket may not exist yet: CONNECT starts a DNS lookup and the
          // client's first DATA can beat it. Hold the bytes rather than
          // dropping them, which is what silently lost every request.
          if (e.sock) e.sock.write(payload);
          else { e.pending.push(Buffer.from(payload)); e.pendingBytes += payload.length; }
          if ((e.sock ? e.sock.writableLength : e.pendingBytes) > HELD_MAX) { streams.delete(stream); e.sock?.destroy(); close(stream, 0x03); break; }
          e.credit--;
          count(stream, e, payload.length);
          refill(stream, e);
          break;
        }
        case 0x04: {
          const e = streams.get(stream);
          // sock is null while the name is still resolving; deleting the entry
          // is what stops that lookup from going on to open a socket nobody
          // wants (see the `streams.has` check in onConnect).
          if (e) { streams.delete(stream); e.sock?.destroy(); }
          break;
        }
        case 0xf1:
          onPing(stream, payload).catch(() => {});
          break;
        // 0xfa (walios extension): receive flow control. WISP has none from relay to client,
        // so a download faster than the guest reads piled up in the browser tab's memory (up to
        // ~100 MB per stream, measured 2026-12-09). payload[0] 1 = stop reading this stream's
        // socket, 0 = read again; TCP then holds the sender back. Older relays ignore the frame.
        case 0xfa: {
          const e = streams.get(stream);
          if (e) { e.rxPaused = payload[0] === 1; flow(e); }
          break;
        }
        case 0xf6:
          onResolve(stream, payload).catch(() => {});
          break;
        default:
          break; // CONTINUE/PROTOEXT from a client: not ours to act on
      }
    }

    socket.on('data', chunk => {
      rx = rx.length ? Buffer.concat([rx, chunk]) : chunk;
      const [frames, rest] = decodeFrames(rx);
      if (rest === null) return shutdown(); // oversized frame
      rx = rest;
      for (const f of frames) {
        if (f.opcode === 0x8) return shutdown();          // close
        if (f.opcode === 0x9) { send(0xA, f.payload); continue; } // ping
        // One WISP message = one WebSocket MESSAGE, which a browser may send as several frames
        // (a first frame with FIN clear, then continuations): Chromium does for large ones. Taking
        // each frame as a whole message misreads a continuation and drops it -- a guest write()
        // above ~64 KB arrived short. Reassemble first (bounded by MAX_FRAME).
        if (f.opcode === 0x2) {
          if (f.fin) { frag = null; if (f.payload.length >= 5) onWisp(f.payload); }
          else { frag = [f.payload]; fragLen = f.payload.length; }
          continue;
        }
        if (f.opcode !== 0x0 || !frag) continue;           // binary + continuation only
        frag.push(f.payload); fragLen += f.payload.length;
        if (fragLen > MAX_FRAME) return shutdown();
        if (f.fin) { const m = Buffer.concat(frag); frag = null; if (m.length >= 5) onWisp(m); }
      }
    });
    socket.on('error', shutdown);
    socket.on('close', shutdown);
    socket.on('end', shutdown);   // http's sockets may stay half open: without this a dropped client is kept for good
  });
  return { limitsReached: used.reached };
}

module.exports = { attachWisp, decodeFrames, encodeFrame, acceptKey, hostAllowed, clientKey };
