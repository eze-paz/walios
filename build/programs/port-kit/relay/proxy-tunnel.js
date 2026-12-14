'use strict';
// DESKTOP ONLY. Opens a TCP stream to host:port through the proxy the app's own connections
// use (Electron session.resolveProxy → a Chromium proxy list such as
// "PROXY corp:8080; DIRECT"). The relay's sockets are raw Node sockets, which ignore the
// Windows proxy settings; on a PC whose only way out is a proxy, the host app itself worked
// (Chromium) while every walios connection failed.
//
// Entries are tried in order: DIRECT, PROXY/HTTPS (HTTP CONNECT, plain or over TLS),
// SOCKS/SOCKS4 (SOCKS4a) and SOCKS5. Proxy authentication (407) is not handled: Chromium
// does that for the page with the user's Windows credentials, Node cannot.
const net = require('net');
const tls = require('tls');

const TIMEOUT_MS = 15000;

// "PROXY a:1; SOCKS5 b:2; DIRECT" → [{ type, host, port }]
function parseProxyList(s) {
  return String(s || 'DIRECT').split(';').map((x) => x.trim()).filter(Boolean).map((e) => {
    const [kw, hp] = e.split(/\s+/);
    const type = kw.toUpperCase();
    if (type === 'DIRECT' || !hp) return { type: 'DIRECT' };
    const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(hp);
    if (!m) return null;
    return { type, host: m[1], port: Number(m[2]) };
  }).filter(Boolean);
}

// Reads from sock until test(buf) returns a length (bytes consumed) or throws; leftover bytes
// are pushed back so the caller's first 'data' sees them.
function readUntil(sock, test) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const done = (err, v) => { sock.removeListener('data', onData); sock.removeListener('error', onErr); sock.removeListener('close', onClose); clearTimeout(t); err ? reject(err) : resolve(v); };
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      let n;
      try { n = test(buf); } catch (e) { return done(e); }
      if (n == null) return;
      sock.pause();
      if (buf.length > n) sock.unshift(buf.subarray(n));
      done(null, buf.subarray(0, n));
    };
    const onErr = (e) => done(e);
    const onClose = () => done(new Error('proxy closed the connection'));
    const t = setTimeout(() => done(new Error('proxy did not answer')), TIMEOUT_MS);
    sock.on('data', onData); sock.once('error', onErr); sock.once('close', onClose);
  });
}

function connected(sock) {
  return new Promise((resolve, reject) => {
    const ev = sock instanceof tls.TLSSocket ? 'secureConnect' : 'connect';
    const t = setTimeout(() => { sock.destroy(); reject(new Error('unreachable (timeout)')); }, TIMEOUT_MS);
    const onErr = (e) => { clearTimeout(t); reject(e); };
    sock.once('error', onErr);
    sock.once(ev, () => { clearTimeout(t); sock.removeListener('error', onErr); resolve(sock); });
  });
}

async function viaConnect(p, host, port) {
  const sock = await connected(p.type === 'HTTPS' ? tls.connect({ host: p.host, port: p.port, servername: p.host }) : net.connect(p.port, p.host));
  const target = (host.includes(':') ? `[${host}]` : host) + ':' + port;
  sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
  const head = (await readUntil(sock, (b) => { const i = b.indexOf('\r\n\r\n'); if (i < 0) { if (b.length > 16384) throw new Error('proxy reply too long'); return null; } return i + 4; })).toString('latin1');
  const status = Number((/^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(head) || [])[1]);
  if (status !== 200) { sock.destroy(); throw new Error(status === 407 ? 'proxy requires authentication' : `proxy refused CONNECT (${status || head.split('\r\n')[0]})`); }
  return sock;
}

async function viaSocks5(p, host, port) {
  const sock = await connected(net.connect(p.port, p.host));
  sock.write(Buffer.from([5, 1, 0]));
  const g = await readUntil(sock, (b) => (b.length >= 2 ? 2 : null));
  if (g[0] !== 5 || g[1] !== 0) { sock.destroy(); throw new Error('SOCKS5 proxy wants authentication'); }
  const h = Buffer.from(host, 'utf8');
  sock.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([port >> 8, port & 255])]));
  await readUntil(sock, (b) => {
    if (b.length < 5) return null;
    if (b[1] !== 0) throw new Error('SOCKS5 connect failed (code ' + b[1] + ')');
    const len = b[3] === 1 ? 4 : b[3] === 4 ? 16 : b[3] === 3 ? 1 + b[4] : -1;
    if (len < 0) throw new Error('bad SOCKS5 reply');
    return b.length >= 4 + len + 2 ? 4 + len + 2 : null;
  });
  return sock;
}

async function viaSocks4a(p, host, port) {
  const sock = await connected(net.connect(p.port, p.host));
  sock.write(Buffer.concat([Buffer.from([4, 1, port >> 8, port & 255, 0, 0, 0, 1, 0]), Buffer.from(host, 'utf8'), Buffer.from([0])]));
  await readUntil(sock, (b) => { if (b.length < 8) return null; if (b[1] !== 0x5a) throw new Error('SOCKS4 connect refused'); return 8; });
  return sock;
}

// → { sock: a connected raw TCP socket to host:port, via }; the caller wraps it in TLS when
// needed. direct() opens the connection the relay makes without a proxy.
async function dial(list, host, port, direct) {
  let last = null;
  for (const p of list) {
    try {
      if (p.type === 'DIRECT') return { sock: await connected(direct()), via: 'direct' };
      const via = p.type + ' ' + p.host + ':' + p.port;
      if (p.type === 'PROXY' || p.type === 'HTTPS') return { sock: await viaConnect(p, host, port), via };
      if (p.type === 'SOCKS5') return { sock: await viaSocks5(p, host, port), via };
      if (p.type === 'SOCKS' || p.type === 'SOCKS4') return { sock: await viaSocks4a(p, host, port), via };
    } catch (e) { last = e; }
  }
  throw last || new Error('no usable proxy entry');
}

module.exports = { parseProxyList, dial };
