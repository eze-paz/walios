// The servers the network tests talk to, on 127.0.0.1, with the names the test relay gives them.
import http from 'node:http'; import https from 'node:https'; import net from 'node:net'; import dgram from 'node:dgram'; import crypto from 'node:crypto'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const block = Buffer.alloc(1 << 20); for (let i = 0, x = 1; i < block.length; i += 4) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; block.writeUInt32LE(x, i); }
// byte i of the test data: a 1 MB pattern with the number of the megabyte added in its first 4 bytes, so no two megabytes are alike
export const piece = (at, n) => { const b = Buffer.allocUnsafe(n); let o = 0; while (o < n) { const m = Math.floor((at + o) / block.length), i = (at + o) % block.length, k = Math.min(n - o, block.length - i); block.copy(b, o, i, i + k); for (let j = i; j < Math.min(4, i + k); j++) b[o + j - i] ^= (m + 1) >>> (8 * j); o += k; } return b; };
export const sumOf = (n) => { const h = crypto.createHash('sha256'); for (let o = 0; o < n; o += 1 << 20) h.update(piece(o, Math.min(1 << 20, n - o))); return h.digest('hex'); };
export function certificate() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'penguin-cert-')), run = (...a) => execFileSync('openssl', a, { cwd: d, stdio: 'pipe', env: { ...process.env, MSYS2_ARG_CONV_EXCL: '*' } });
  fs.writeFileSync(d + '/v3', 'subjectAltName=DNS:web.test\nbasicConstraints=CA:FALSE\nauthorityKeyIdentifier=keyid\n'); run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3', '-subj', '/CN=Penguin test CA', '-keyout', 'ca.key', '-out', 'ca.pem', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-addext', 'subjectKeyIdentifier=hash');
  run('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=web.test', '-keyout', 'k.pem', '-out', 'r.pem'); run('x509', '-req', '-in', 'r.pem', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-extfile', 'v3', '-out', 'c.pem');
  const r = { key: fs.readFileSync(d + '/k.pem'), cert: fs.readFileSync(d + '/c.pem'), ca: fs.readFileSync(d + '/ca.pem') }; fs.rmSync(d, { recursive: true }); return r; }
export async function startServers() {
  const stat = { slowSent: 0, slowMax: 0, resets: 0 }, all = [], at = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => { all.push(s); r(s.address().port); }));
  const site = (q, r) => { const u = new URL(q.url, 'http://x'), n = +(u.searchParams.get('n') || 0);
    if (u.pathname === '/down') { r.writeHead(200, { 'content-length': n }); let o = 0; const go = () => { while (o < n) { const k = Math.min(65536, n - o), ok = r.write(piece(o, k)); o += k; if (u.searchParams.has('slow')) stat.slowSent = o; if (!ok) return r.once('drain', go); } r.end(); }; return go(); }
    if (u.pathname === '/sum') return r.end(sumOf(n) + '\n');
    if (u.pathname === '/sent') return r.end(stat.slowSent + '\n');
    if (u.pathname === '/up') { const h = crypto.createHash('sha256'); let k = 0; q.on('data', (b) => { h.update(b); k += b.length; }); q.on('end', () => r.end(k + ' ' + h.digest('hex') + '\n')); return; }
    if (u.pathname === '/cut') { r.writeHead(200, { 'content-length': 1000000 }); r.write(piece(0, 1000)); return setTimeout(() => q.socket.resetAndDestroy(), 100); }
    r.end(u.pathname === '/wait' ? '' : 'hello ' + u.pathname + (u.search || '') + '\n'); };
  const cert = certificate(), gate = []; let open = 0;
  const echo = net.createServer((s) => { s.on('error', () => {}); s.pipe(s); });
  // answers only once the program has said it is finished sending (nc, shutdown(SHUT_WR))
  const half = net.createServer({ allowHalfOpen: true }, (s) => { const h = crypto.createHash('sha256'); let n = 0; s.on('data', (b) => { h.update(b); n += b.length; }); s.on('error', () => {}); s.on('end', () => s.end(n + ' ' + h.digest('hex') + '\n')); });
  // lets everybody wait until 100 are connected at once
  const crowd = net.createServer({ allowHalfOpen: true }, (s) => { open++; s.on('error', () => {}); s.on('close', () => open--); s.once('data', (b) => { gate.push([s, b]); if (gate.length === 100) for (const [t, c] of gate.splice(0)) t.end(Buffer.concat([c, Buffer.from(' of ' + open + '\n'), piece(0, 100000)])); }); });
  const source = net.createServer((s) => { s.on('error', () => {}); s.end('bye\n', () => setTimeout(() => s.destroy(), 50)); }), reset = net.createServer((s) => { s.on('error', () => {}); s.once('data', () => s.resetAndDestroy()); }), seesReset = net.createServer((s) => { s.on('error', (e) => { if (e.code === 'ECONNRESET') stat.resets++; }); s.write('x'); s.on('data', () => {}); });
  const udp = dgram.createSocket('udp4'); udp.on('message', (b, from) => udp.send(b.toString() === 'twice' ? [b, b] : b, from.port, from.address)); await new Promise((r) => udp.bind(0, '127.0.0.1', r));
  const services = { 'web.test:80': await at(http.createServer(site)), 'web.test:443': await at(https.createServer(cert, site)), 'web.test:7': await at(echo), 'web.test:9': await at(half), 'web.test:10': await at(crowd), 'web.test:11': await at(source), 'web.test:12': await at(reset), 'web.test:13': await at(seesReset), 'dead.test:80': 'dead', 'no.test:80': 'blocked' };
  services['web.test:14'] = await at(http.createServer((q, r) => r.end(stat.resets + '\n'))); services['udp.test:7'] = udp.address().port;
  return { services, ips: { 'web.test': '192.0.2.10', 'udp.test': '192.0.2.11', 'dead.test': '192.0.2.12', 'no.test': '192.0.2.13' }, ca: cert.ca, stat, close() { udp.close(); for (const s of all) { s.close(); s.closeAllConnections?.(); } } };
}
