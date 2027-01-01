// The relay's limits (network/wisp.js), each against a running relay: who may connect, how many
// connections, bytes a day, requests a minute, hosts never reached, and slow readers on both sides.
//   node tests/checks/check-wisp-limits.mjs
import http from 'node:http'; import net from 'node:net'; import crypto from 'node:crypto'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), guard = require('../../network/netguard.js'), real = guard.resolvePublicHost;
guard.resolvePublicHost = async (h) => (h.endsWith('.test') ? '127.0.0.1' : real(h));   // the relay itself refuses this machine
const { attachWisp, encodeFrame, decodeFrames } = require('../../network/wisp.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), sha = (b) => crypto.createHash('sha1').update(b).digest('hex');
let bad = 0; const ok = (what, v) => { console.log((v ? '  ok   ' : (process.env.GITHUB_ACTIONS ? '::error::' : '  FAIL ')) + what); if (!v) bad++; };
process.on('uncaughtException', (e) => { ok('crashed: ' + String(e.stack).replace(/\n\s*/g, ' | '), false); process.exit(1); });
const SITE = 'https://site.example', BIG = crypto.randomBytes(24e6), got = [];
// the far end: port A sends BIG, port B reads slowly and keeps what it got, port C echoes
const listen = (f) => new Promise((r) => { const s = net.createServer((c) => { c.on('error', () => {}); f(c); }).listen(0, '127.0.0.1', () => r(s)); });
const A = await listen((c) => c.end(BIG)), C = await listen((c) => c.pipe(c));
const B = await listen((c) => c.on('data', (d) => { got.push(d); if (got.length % 20 === 0) { c.pause(); setTimeout(() => c.resume(), 5); } }));
const relays = []; let limits = null, ws = null;   // the relay's own end of the newest connection
async function relay(env) {
  for (const k of Object.keys(process.env)) if (k.startsWith('WISP_')) delete process.env[k];
  Object.assign(process.env, { WISP_ENABLED: '1', WISP_ALLOW_HOSTS: '*', WISP_ALLOW_PORTS: '*', WISP_ALLOW_ORIGINS: SITE }, env);
  const s = http.createServer(); limits = attachWisp(s, {}, null, (sock) => { ws = sock; }).limitsReached; await new Promise((r) => s.listen(0, '127.0.0.1', r)); relays.push(s); return s.address().port;
}
// a client on a bare socket, so it can read slowly and send any header
const open = (port, headers = {}) => new Promise((res) => {
  const c = net.connect(port, '127.0.0.1'), o = { c, f: [], closed: false, credit: 0, status: 0 }; let buf = Buffer.alloc(0);
  c.on('error', () => {}); c.on('close', () => { o.closed = true; res(o); });
  c.write('GET /wisp HTTP/1.1\r\nHost: r\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: eA==\r\n' + Object.entries({ Origin: SITE, ...headers }).map(([k, v]) => `${k}: ${v}\r\n`).join('') + '\r\n');
  c.on('data', (d) => { buf = Buffer.concat([buf, d]);
    if (!o.status) { const i = buf.indexOf('\r\n\r\n'); if (i < 0) return; o.status = +buf.toString('latin1', 9, 12); buf = buf.subarray(i + 4); res(o); }
    const [fr, rest] = decodeFrames(buf); buf = Buffer.from(rest); for (const { payload: p } of fr) { const m = { t: p[0], id: p.readUInt32LE(1), d: p.subarray(5) }; if (m.t === 3) o.credit += m.d.readUInt32LE(0); o.f.push(m); } });
  o.send = (t, id, d = Buffer.alloc(0)) => { const h = Buffer.alloc(5); h[0] = t; h.writeUInt32LE(id, 1); return c.write(encodeFrame(Buffer.concat([h, d]))); };
  o.connect = (id, host, p) => { const h = Buffer.alloc(3); h[0] = 1; h.writeUInt16LE(p, 1); o.send(1, id, Buffer.concat([h, Buffer.from(host)])); };
  o.data = (id) => Buffer.concat(o.f.filter((m) => m.t === 2 && m.id === id).map((m) => m.d));
  o.end = (id) => o.f.find((m) => m.t === 4 && m.id === id)?.d[0];
});
const until = async (f, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms;) { if (f()) return true; await sleep(10); } return false; };
const P = (s) => s.address().port;

let port = await relay({});
ok('another site is refused', (await open(port, { Origin: 'https://other.example' })).status === 403);
for (let i = 0; i < 50; i++) await new Promise((r) => { const q = net.connect(port, '127.0.0.1', () => q.write('GET /wisp HTTP/1.1\r\nHost: r\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: https://other.example\r\n\r\n', () => setTimeout(() => { q.resetAndDestroy(); r(); }, i % 5))); q.on('error', () => {}); });
await sleep(100); ok('a refused client that drops the line does not stop the relay', (await open(port, { Origin: 'https://other.example' })).status === 403);
let c = await open(port); ok('the site itself is let in', c.status === 101);
c.connect(1, '169.254.169.254', 80); c.connect(2, '10.0.0.1', 80); await until(() => c.end(1) && c.end(2));
ok('cloud metadata and private addresses are refused', c.end(1) === 0x48 && c.end(2) === 0x48);
c.connect(3, 'a.test', P(A)); await until(() => c.end(3)); ok('24 MB down arrive whole', sha(c.data(3)) === sha(BIG));
c.connect(4, 'b.test', P(B)); c.credit = 128;
for (let i = 0; i < BIG.length; i += 16384) { await until(() => c.credit > 0); c.credit--; c.send(2, 4, BIG.subarray(i, i + 16384)); }
await until(() => got.reduce((n, d) => n + d.length, 0) >= BIG.length); ok('24 MB up arrive whole at a slow host', sha(Buffer.concat(got)) === sha(BIG));
// a browser that stops reading: the relay stops taking the download in, then goes on
c = await open(port); c.connect(1, 'a.test', P(A)); await until(() => c.f.length > 5); c.c.pause(); let held = 0; for (let i = 0; i < 70; i++) { await sleep(10); held = Math.max(held, ws.writableLength); }
c.c.resume(); await until(() => c.end(1)); ok('a stalled browser: little is held, nothing is lost', held < 2e6 && sha(c.data(1)) === sha(BIG));

port = await relay({ WISP_MAX_CONNS_PER_IP: '2', WISP_MAX_CONNS: '3', WISP_TRUST_PROXY: '1' });
const ip = (a) => ({ 'X-Real-IP': a }), x = [await open(port, ip('1.1.1.1')), await open(port, ip('1.1.1.1'))];
ok('a third connection from one address is refused', x[1].status === 101 && (await open(port, ip('1.1.1.1'))).status === 429);
x.push(await open(port, ip('2.2.2.2'))); ok('one more than the total is refused', x[2].status === 101 && (await open(port, ip('3.3.3.3'))).status === 429);
x[0].c.destroy(); let again; for (let i = 0; i < 40 && again !== 101; i++) { await sleep(50); again = (await open(port, ip('1.1.1.1'))).status; } ok('a closed one gives its place back', again === 101);
const named = () => limits().map((l) => l.limit.slice(9) + '=' + l.value).sort().join(); ok('reached connection limits are listed, once each', named() === 'CONNS=3,CONNS_PER_IP=2');

port = await relay({ WISP_MAX_MB_PER_DAY_PER_IP: '5', WISP_MAX_MB_PER_DAY: '8', WISP_TRUST_PROXY: '1' });
c = await open(port, ip('1.1.1.1')); c.connect(1, 'a.test', P(A)); await until(() => c.closed);
ok('over its daily bytes: cut off, and refused after', c.closed && c.data(1).length <= 5.2e6 && (await open(port, ip('1.1.1.1'))).status === 429);
c = await open(port, ip('2.2.2.2')); c.connect(1, 'a.test', P(A)); await until(() => c.closed);
ok('over the daily total: everyone is refused', c.closed && c.data(1).length <= 3.5e6 && (await open(port, ip('3.3.3.3'))).status === 429);
ok('reached daily limits are listed', named() === 'MB_PER_DAY=8,MB_PER_DAY_PER_IP=5');

// slowed, not cut off: 80 Mbit/s is 10 MB/s, shared by both tabs of one address
port = await relay({ WISP_MAX_MB_PER_DAY_PER_IP: '1', WISP_SLOW_MBIT: '80', WISP_TRUST_PROXY: '1' });
c = await open(port, ip('1.1.1.1')); const c2 = await open(port, ip('1.1.1.1')), other = await open(port, ip('2.2.2.2')), t0 = Date.now(); let took = 0, small = 0, echoed = 0;
c.connect(1, 'a.test', P(A)); c2.connect(1, 'a.test', P(A)); Promise.all([c, c2].map((o) => until(() => o.end(1), 20000))).then(() => { took = Date.now() - t0; });
await sleep(1000); c.connect(2, 'c.test', P(C)); small = Date.now(); c.send(2, 2, Buffer.from('hello')); await until(() => c.data(2).length === 5); echoed = Date.now() - small;
for (c.credit = 128; c.credit > 0; c.credit--) c.send(2, 2, BIG.subarray(0, 4096)); ok('slowed: a small request answers soon, an upload gets its window back', echoed < 1000 && await until(() => c.credit > 0) && await until(() => c.data(2).length === 5 + 128 * 4096));
await until(() => took, 20000); ok(`slowed: two downloads share the speed and arrive whole (${took} ms)`, took > 4000 && took < 9000 && [c, c2].every((o) => !o.closed && sha(o.data(1)) === sha(BIG)));
ok('slowed: another visitor is not, and the limit is listed', other.status === 101 && named() === 'MB_PER_DAY_PER_IP=1');

port = await relay({ WISP_MAX_REQUESTS_PER_MIN_PER_IP: '10', WISP_DENY_HOSTS: 'secret.example,127.0.0.1', WISP_ALLOW_PORTS: '80' });
c = await open(port); c.connect(1, 'www.secret.example', 80); c.connect(2, 'a.test', 80); c.connect(3, 'a.test', 22); await until(() => c.end(1) && c.end(2) && c.end(3));
ok('denied by name, by address and by port', [1, 2, 3].every((i) => c.end(i) === 0x48));
for (let i = 10; i < 30; i++) c.connect(i, 'a.test', 80); await until(() => c.end(29)); ok('more than 10 requests in a minute are throttled', c.end(10) === 0x48 && c.end(29) === 0x49 && named() === 'REQUESTS_PER_MIN_PER_IP=10');

console.log(bad ? `${bad} FAILED` : 'relay limits ok'); process.exit(bad ? 1 : 0);
