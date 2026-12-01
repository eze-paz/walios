'use strict';
// TLS milestone harness: crypto-binding.js's SecureContext + tls-wrap.js's TLSWrap over crypto.wasm,
// talking to the runner's REAL node tls (OpenSSL) over real TCP, and to itself in memory.
//   node tls-test.cjs <crypto.wasm>
const fs = require('fs'), path = require('path'), net = require('net'), tls = require('tls'), nc = require('crypto');
const { makeCryptoBinding } = require('./crypto-binding.js');
const { makeTlsWrap } = require('./tls-wrap.js');
const wasmPath = process.argv[2] || path.join(__dirname, 'crypto.wasm');
const realm = { Buffer, loadWasm: () => fs.readFileSync(wasmPath), pending: { n: 0 }, process };
const b = makeCryptoBinding(realm);
const SBS = new Int32Array(8);
const owner_symbol = Symbol('owner_symbol'), onpskexchange = Symbol('onpskexchange');
const tw = makeTlsWrap(realm, b, { streamBaseState: SBS, kReadBytesOrError: 0, kArrayBufferOffset: 1, kBytesWritten: 2, kLastWriteWasAsync: 3, symbols: { owner_symbol, onpskexchange } });
const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'm2-fixtures.json'), 'utf8'));

let ok = 0, bad = 0;
function pass(name, cond, extra) { if (cond) { ok++; console.log('OK  ', name); } else { bad++; console.log('BAD ', name, extra === undefined ? '' : extra); } }
const UV_EOF = -4095;

// a stream handle over a real net.Socket (the contract tcp-wrap.js gives)
class SockHandle {
  constructor(sock) {
    this.sock = sock; this.onread = null; this.reading = false; this.q = []; this._closed = false;
    sock.on('data', (d) => { this.q.push(d); this._flush(); });
    sock.on('end', () => { this.q.push(null); this._flush(); });
    sock.on('error', () => {});
  }
  _flush() {
    while (this.reading && this.q.length) {
      const d = this.q.shift();
      if (d === null) { SBS[0] = UV_EOF; this.onread(undefined); continue; }
      SBS[0] = d.length; SBS[1] = 0;
      this.onread(d.buffer.slice(d.byteOffset, d.byteOffset + d.length));
    }
  }
  readStart() { this.reading = true; setImmediate(() => this._flush()); return 0; }
  readStop() { this.reading = false; return 0; }
  writeBuffer(req, buf) { this.sock.write(Buffer.from(buf)); SBS[2] = buf.length; SBS[3] = 0; return 0; }
  shutdown(req) { this.sock.end(); setImmediate(() => req.oncomplete(0)); return 0; }
  close(cb) { this._closed = true; this.sock.destroy(); if (cb) setImmediate(cb); }
}
// an in-memory pair
class MemHandle {
  constructor() { this.peer = null; this.onread = null; this.reading = false; this.q = []; }
  _recv(d) { this.q.push(d); this._flush(); }
  _flush() {
    while (this.reading && this.q.length) {
      const d = this.q.shift();
      if (d === null) { SBS[0] = UV_EOF; this.onread(undefined); continue; }
      SBS[0] = d.length; SBS[1] = 0;
      this.onread(d.buffer.slice(d.byteOffset, d.byteOffset + d.length));
    }
  }
  readStart() { this.reading = true; setImmediate(() => this._flush()); return 0; }
  readStop() { this.reading = false; return 0; }
  writeBuffer(req, buf) { const c = Buffer.from(buf); setImmediate(() => this.peer._recv(c)); SBS[2] = buf.length; SBS[3] = 0; return 0; }
  shutdown(req) { setImmediate(() => { this.peer._recv(null); req.oncomplete(0); }); return 0; }
}
function pair() { const a = new MemHandle(), c = new MemHandle(); a.peer = c; c.peer = a; return [a, c]; }

function ctx(opts = {}) {
  const sc = new b.SecureContext();
  sc.init(opts.method, opts.min || 0x0303, opts.max || 0x0304);
  if (opts.key) sc.setKey(opts.key);
  if (opts.cert) sc.setCert(opts.cert);
  if (opts.ca) sc.addCACert(opts.ca);
  if (opts.ciphers) sc.setCiphers(opts.ciphers);
  return sc;
}
// drive one TLSWrap: resolves with what happened
function drive(w, { write, end } = {}) {
  return new Promise((resolve) => {
    const got = [];
    const r = { got, done: false, err: null, eof: false };
    w.onerror = (e) => { r.err = e; resolve(r); };
    w.onhandshakedone = () => {
      r.done = true;
      r.protocol = w.getProtocol(); r.cipher = w.getCipher(); r.alpn = w.getALPNNegotiatedProtocol();
      r.peer = w.getPeerCertificate(); r.peerFull = w.getPeerCertificate(true); r.verify = w.verifyError();
      r.servername = w.getServername(); r.finished = w.getFinished(); r.peerFinished = w.getPeerFinished();
      r.ephemeral = w.getEphemeralKeyInfo(); r.sigalgs = w.getSharedSigalgs(); r.x509 = w.getPeerX509Certificate();
      if (write) {
        const req = { oncomplete: (st) => { r.writeStatus = st; } };
        w.writeBuffer(req, Buffer.from(write));
      }
    };
    w.onread = (ab) => {
      const n = SBS[0];
      if (n === UV_EOF) { r.eof = true; r.session = w.getSession(); r.reused = w.isSessionReused(); resolve(r); return; }
      if (n > 0) got.push(Buffer.from(ab, SBS[1], n));
      if (end && Buffer.concat(got).toString().includes(end)) { r.session = w.getSession(); r.reused = w.isSessionReused(); resolve(r); }
    };
    w.readStart();
  });
}

(async () => {
  const rsaKey = fx.rsaKey, rsaCert = fx.rsaCert;
  const EC = { key: fx.ecKey, cert: fx.ecCert };
  // ---- SecureContext basics ----
  const ciphers = b.getSSLCiphers();
  pass('getSSLCiphers', ciphers.includes('tls_aes_256_gcm_sha384') && ciphers.length > 20, ciphers.length);
  const nodeTlsCiphers = tls.getCiphers();
  pass('tls.getCiphers same set', nodeTlsCiphers.every((c) => ciphers.map((x) => x.toLowerCase()).includes(c)), nodeTlsCiphers.filter((c) => !ciphers.map((x) => x.toLowerCase()).includes(c)).slice(0, 5));
  const roots = b.getBundledRootCertificates();
  pass('bundled roots = tls.rootCertificates', roots.length === tls.rootCertificates.length && roots[0] === tls.rootCertificates[0], roots.length + ' vs ' + tls.rootCertificates.length);
  try { new b.SecureContext().init('SSLv3_method', 0, 0); pass('SSLv3 rejected', false); } catch (e) { pass('SSLv3 rejected', e.code === 'ERR_TLS_INVALID_PROTOCOL_METHOD' && e.message === 'SSLv3 methods disabled', e.message); }
  try { new b.SecureContext().init('Foo_method', 0, 0); pass('unknown method', false); } catch (e) { pass('unknown method', e.message === 'Unknown method: Foo_method', e.message); }
  try { ctx().setCiphers('no-such-cipher'); pass('bad ciphers', false); } catch (e) {
    let nodeErr; try { tls.createSecureContext({ ciphers: 'no-such-cipher' }); } catch (x) { nodeErr = x; }
    pass('bad ciphers = node', e.message === nodeErr.message && e.code === nodeErr.code, [e.message, e.code, nodeErr.message, nodeErr.code]);
  }
  try { ctx().setKey('not a key'); pass('bad key', false); } catch (e) {
    let nodeErr; try { tls.createSecureContext({ key: 'not a key' }); } catch (x) { nodeErr = x; }
    pass('bad key = node', e.message === nodeErr.message && e.code === nodeErr.code, [e.message, e.code, nodeErr && nodeErr.message, nodeErr && nodeErr.code]);
  }
  {
    const sc = ctx({ key: rsaKey, cert: rsaCert });
    pass('getCertificate DER', sc.getCertificate().equals(new nc.X509Certificate(rsaCert).raw));
    const tk = sc.getTicketKeys();
    pass('ticket keys 48', tk.length === 48 && sc.setTicketKeys(Buffer.alloc(48, 7)) === true && sc.getTicketKeys().equals(Buffer.alloc(48, 7)));
    pass('min/max proto', sc.getMinProto() === 0x0303 && sc.getMaxProto() === 0x0304);
    pass('setDHParam auto', sc.setDHParam(true) === undefined);
  }

  // ---- mine (client) <-> node tls server ----
  {
    const server = tls.createServer({ key: rsaKey, cert: rsaCert, ALPNProtocols: ['h2', 'http/1.1'] }, (s) => {
      s.on('data', (d) => s.write('echo:' + d));
      s.on('error', () => {});
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const sock = net.connect(server.address().port, '127.0.0.1');
    await new Promise((r) => sock.on('connect', r));
    const w = tw.wrap(new SockHandle(sock), ctx({ ca: rsaCert }), false, false);
    w.setServername('walios.test');
    w.setALPNProtocols(Buffer.from([8, ...Buffer.from('http/1.1'), 2, ...Buffer.from('h2')]));
    w.start();
    const r = await drive(w, { write: 'hello', end: 'echo:hello' });
    pass('client: handshake with node server', r.done && !r.err, r.err && r.err.message);
    pass('client: TLSv1.3', r.protocol === 'TLSv1.3', r.protocol);
    pass('client: cipher', r.cipher && r.cipher.name === 'TLS_AES_256_GCM_SHA384' && r.cipher.version === 'TLSv1.3', JSON.stringify(r.cipher));
    pass('client: ALPN h2', r.alpn === 'h2', r.alpn);
    pass('client: peer cert CN', r.peer && r.peer.subject && r.peer.subject.CN === 'walios.test', r.peer && JSON.stringify(r.peer.subject));
    pass('client: verify ok with CA', r.verify === null, r.verify && r.verify.code);
    pass('client: echo', Buffer.concat(r.got).toString() === 'echo:hello', Buffer.concat(r.got).toString());
    pass('client: finished', r.finished && r.finished.length > 0 && r.peerFinished && r.peerFinished.length > 0);
    pass('client: ephemeral', r.ephemeral && r.ephemeral.type === 'ECDH' && r.ephemeral.name === 'X25519', JSON.stringify(r.ephemeral));
    pass('client: x509', r.x509 && r.x509.subject().includes('walios.test'));
    pass('client: chain self-issued loop', r.peerFull && r.peerFull.issuerCertificate === r.peerFull);
    w.destroySSL(); sock.destroy();
    // no CA: verify error
    const sock2 = net.connect(server.address().port, '127.0.0.1');
    await new Promise((r2) => sock2.on('connect', r2));
    const w2 = tw.wrap(new SockHandle(sock2), ctx(), false, false);
    w2.start();
    const r2 = await drive(w2, { write: 'x', end: 'echo:x' });
    pass('client: verifyError without CA', r2.verify && r2.verify.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' && r2.verify.message === 'self-signed certificate', r2.verify && [r2.verify.code, r2.verify.message]);
    w2.destroySSL(); sock2.destroy();
    // TLS 1.2 + session resumption against node
    let sess = null;
    for (let i = 0; i < 2; i++) {
      const s3 = net.connect(server.address().port, '127.0.0.1');
      await new Promise((r3) => s3.on('connect', r3));
      const w3 = tw.wrap(new SockHandle(s3), ctx({ max: 0x0303 }), false, false);
      if (sess) w3.setSession(sess);
      w3.start();
      const r3 = await drive(w3, { write: 'r' + i, end: 'echo:r' + i });
      if (i === 0) { sess = r3.session; pass('client: TLSv1.2 session', r3.protocol === 'TLSv1.2' && sess && sess.length > 0, r3.protocol); }
      else pass('client: TLSv1.2 resumed', r3.reused === true, r3.reused);
      w3.destroySSL(); s3.destroy();
    }
    server.close();
  }

  // ---- mine (server) <-> node tls client ----
  {
    const srv = net.createServer();
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const accepted = new Promise((r) => srv.once('connection', r));
    const client = tls.connect({ port: srv.address().port, host: '127.0.0.1', rejectUnauthorized: false, servername: 'walios.test', ALPNProtocols: ['h2'] });
    client.on('error', (e) => console.log('node client error', e.message));
    const sock = await accepted;
    const w = tw.wrap(new SockHandle(sock), ctx({ key: rsaKey, cert: rsaCert }), true, false);
    w.setALPNProtocols(Buffer.from([2, ...Buffer.from('h2')]));
    w.setVerifyMode(false, false);
    const rp = drive(w, { end: 'ping' });
    const secure = await new Promise((r) => client.on('secureConnect', () => r(true)));
    pass('server: node client secureConnect', secure);
    pass('server: node sees ALPN h2', client.alpnProtocol === 'h2', client.alpnProtocol);
    pass('server: node sees our cert', client.getPeerCertificate().subject.CN === 'walios.test');
    client.write('ping');
    const r = await rp;
    pass('server: got ping', Buffer.concat(r.got).toString() === 'ping', Buffer.concat(r.got).toString());
    pass('server: servername', r.servername === 'walios.test', r.servername);
    const echoed = new Promise((res) => client.on('data', (d) => res(String(d))));
    w.writeBuffer({ oncomplete() {} }, Buffer.from('pong'));
    pass('server: node got pong', await echoed === 'pong');
    client.destroy(); w.destroySSL(); sock.destroy(); srv.close();
  }

  // ---- mine <-> mine, in memory: EC cert, sessions callback, keylog, SNI via cert cb ----
  {
    const [hc, hs] = pair();
    const ecKey = EC ? EC.key : rsaKey, ecCert = EC ? EC.cert : rsaCert;
    const ws = tw.wrap(hs, ctx({ key: ecKey, cert: ecCert }), true, false);
    const wc = tw.wrap(hc, ctx({ ca: ecCert }), false, false);
    const keylog = [];
    wc.enableKeylogCallback(); wc.onkeylog = (l) => keylog.push(String(l));
    let certcb = null;
    ws.enableCertCb();
    ws.oncertcb = (info) => { certcb = info; ws.sni_context = ctx({ key: rsaKey, cert: rsaCert }); ws.certCbDone(); };
    wc.setServername('walios.test');
    const ps = drive(ws, { end: 'hi' });
    const pc = drive(wc, { write: 'hi' });
    wc.start();
    const rc = await new Promise((r) => { const t = setInterval(() => { if (wc._established) { clearInterval(t); r(); } }, 5); setTimeout(() => { clearInterval(t); r(); }, 3000); }).then(() => pc.constructor === Promise ? Promise.race([pc, new Promise((r) => setTimeout(() => r({}), 50))]) : pc);
    const rs = await ps;
    pass('mem: handshake + data', Buffer.concat(rs.got).toString() === 'hi', rs.err && rs.err.message);
    pass('mem: oncertcb servername', certcb && certcb.servername === 'walios.test' && certcb.OCSPRequest === false, JSON.stringify(certcb));
    pass('mem: SNI context swapped in (RSA cert served)', wc.getPeerCertificate() && wc.getPeerCertificate().bits === 2048, wc.getPeerCertificate() && wc.getPeerCertificate().bits);
    pass('mem: keylog lines', keylog.length >= 5 && keylog.every((l) => l.endsWith('\n')), keylog.length);
    void rc;
  }
  console.log(bad ? 'TLS FAIL' : 'TLS PASS', ok, 'ok', bad, 'bad');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('TLS CRASH', e && e.stack); process.exit(1); });
