// A WISP relay on 127.0.0.1 for the tests, and only for them: it opens nothing but the services it is given, all on this PC.
//   startRelay({ services: { 'web.test:80': port }, ips: { 'web.test': '192.0.2.10' } }) -> { url, close(), seen }
// 'host:port' may also be 'dead' (unreachable) or 'blocked'. It says in an INFO packet that it confirms connections (05) and ends
// directions one at a time (fb), see net-wisp.js. real: walios's own relay (network/wisp.js, unchanged) with the same names.
import http from 'node:http'; import net from 'node:net'; import dgram from 'node:dgram'; import path from 'node:path'; import crypto from 'node:crypto'; import { createRequire } from 'node:module'; import { WALIOS } from './walios-dir.mjs';
const CREDIT = 128, RESUME = 1 << 20;
export async function startRelay({ services, ips, real = false, streams = 32 }) {
  const nameOf = Object.fromEntries(Object.entries(ips).map(([n, i]) => [i, n])), find = (host, port) => services[(nameOf[host] || host) + ':' + port], seen = { sockets: 0, streams: 0, max: 0, paused: 0, buffered: 0 };
  const srv = http.createServer((q, r) => r.end('relay'));
  if (real) {
    const req = createRequire(import.meta.url), dir = path.resolve(WALIOS, 'network'), guard = req.resolve(dir + '/netguard.js'), known = (h) => { const ip = nameOf[h] ? h : ips[h]; if (!ip) throw new Error('no such host ' + h); return ip; };
    req.cache[guard] = { id: guard, filename: guard, loaded: true, exports: { isBlockedIp: () => false, resolvePublicHost: async (h) => known(h) } };   // it must not look up names on the internet
    const cp = req('node:child_process'), execFile = cp.execFile; cp.execFile = (f, a, o, cb) => (f === 'ping' ? setImmediate(cb, find(a.at(-1), 80) > 0 ? null : new Error('no reply')) : execFile(f, a, o, cb));   // no real pings
    const connect = net.connect; net.connect = function (o, ...a) { let to = o && o.host && nameOf[o.host] ? find(o.host, o.port) : null; if (typeof to === 'string') to = 1;   /* walios's relay says 'refused' for unreachable hosts too */ const c = connect.call(this, to ? { host: '127.0.0.1', port: to } : o && o.servername && !to ? { host: '127.0.0.1', port: 1 } : o, ...a); if (process.env.NETLOG) c.on('error', (e) => console.log('[connect] ' + o.port + ' -> ' + to + ' ' + e.code)); return c; };
    Object.assign(process.env, { WISP_ENABLED: '1', WISP_ALLOW_HOSTS: '*', WISP_ALLOW_PORTS: '*' }); srv.prependListener('upgrade', (q) => { delete q.headers.origin; }); req(dir + '/wisp.js').attachWisp(srv, process.env.NETLOG ? console : {});
  } else srv.on('upgrade', (q, sock) => {
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n'); sock.setNoDelay(true); seen.sockets++;
    const live = new Map(), full = new Set(); let fins = false;   // the client knows fb
    const send = (type, id, p = Buffer.alloc(0)) => { const n = 5 + p.length, h = n < 126 ? 2 : n < 65536 ? 4 : 10, b = Buffer.allocUnsafe(h + 5); b[0] = 0x82; if (h === 2) b[1] = n; else if (h === 4) { b[1] = 126; b.writeUInt16BE(n, 2); } else { b[1] = 127; b.writeBigUInt64BE(BigInt(n), 2); } b[h] = type; b.writeUInt32LE(id, h + 1); if (!sock.writable) return true; sock.cork(); sock.write(b); const r = sock.write(p); process.nextTick(() => sock.uncork()); seen.buffered = Math.max(seen.buffered, sock.writableLength); return r; };
    const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }, shut = (id, why) => { if (live.delete(id)) { seen.streams--; send(4, id, Buffer.of(why)); } };
    send(5, 0, Buffer.of(2, 0, 5, 0, 0, 0, 0, 0xfb, 0, 0, 0, 0)); send(3, 0, u32(CREDIT));
    sock.on('drain', () => { for (const e of full) if (!e.paused) e.s.resume(); full.clear(); });
    const open = (id, p) => { const udp = p[0] === 2, port = p.readUInt16LE(1), to = find(p.toString('utf8', 3), port); live.set(id, {}); seen.streams++; seen.max = Math.max(seen.max, seen.streams);
      if (live.size > streams) return shut(id, 0x49); if (to === 'dead') return shut(id, 0x42); if (to === 'blocked') return shut(id, 0x48); if (udp && !to) return shut(id, 0x44);
      const e = live.get(id); e.got = 0; e.early = []; if (udp) { e.s = dgram.createSocket('udp4'); e.s.connect(to || 1, '127.0.0.1', () => { for (const b of e.early) e.s.send(b); e.early = null; }); e.s.on('message', (b) => send(2, id, b)); e.s.on('error', () => { shut(id, 0x44); e.s.close(); }); return; }
      const s = e.s = net.connect({ host: '127.0.0.1', port: to || 1, allowHalfOpen: true }); s.setNoDelay(true); s.on('connect', () => { e.on = true; send(3, id, u32(CREDIT)); });
      s.on('data', (d) => { if (!send(2, id, d) && sock.writableLength > RESUME) { full.add(e); s.pause(); } }); s.on('end', () => { if (fins) send(0xfb, id); else { shut(id, 2); s.end(); } }); s.on('error', (x) => shut(id, !e.on ? 0x44 : 3)); s.on('close', () => shut(id, 2)); };
    const got = (b) => { const type = b[0], id = b.readUInt32LE(1), p = b.subarray(5), e = live.get(id);
      if (type === 5) { for (let i = 2; i + 5 <= p.length; i += 5 + p.readUInt16LE(i + 1)) if (p[i] === 0xfb) fins = true; return; }
      if (type === 1) open(id, p); else if (type === 2 && e) { if (!e.s.write) { if (e.early) e.early.push(Buffer.from(p)); else e.s.send(p); return; } const ok = e.s.write(p), give = () => { e.got = 0; send(3, id, u32(CREDIT)); }; if (++e.got >= CREDIT / 2) { if (ok) give(); else if (!e.wait) { e.wait = true; e.s.once('drain', () => { e.wait = false; give(); }); } } }
      else if (type === 4 && e) { live.delete(id); seen.streams--; if (!e.s) return; if (!e.s.write) e.s.close(); else if (p[0] === 3) e.s.resetAndDestroy(); else { e.s.end(); e.s.resume(); e.s.removeAllListeners('data'); } }
      else if (type === 0xfb && e) e.s.end?.(); else if (type === 0xfa && e?.s?.pause) { e.paused = p[0] === 1; if (e.paused) { seen.paused++; e.s.pause(); } else e.s.resume(); }
      else if (type === 0xf6) { const ip = ips[p.toString()]; send(0xf6, id, Buffer.from(ip ? ip.split('.').map(Number) : [0, 0, 0, 0])); } else if (type === 0xf1) send(0xf2, id, Buffer.of(Object.keys(services).some((k) => k.startsWith(p.toString('utf8', 3) + ':') && services[k] !== 'dead') ? 0 : 1)); };
    let rest = Buffer.alloc(0), frag = []; sock.on('data', (d) => { let b = rest.length ? Buffer.concat([rest, d]) : d, o = 0;
      for (;;) { if (b.length - o < 6) break; let n = b[o + 1] & 127, h = 2; if (n === 126) { if (b.length - o < 8) break; n = b.readUInt16BE(o + 2); h = 4; } else if (n === 127) { if (b.length - o < 14) break; n = Number(b.readBigUInt64BE(o + 2)); h = 10; } if (b.length - o < h + 4 + n) break;
        const m = b.subarray(o + h, o + h + 4), p = Buffer.allocUnsafe(n), at = o + h + 4; for (let i = 0; i < n; i++) p[i] = b[at + i] ^ m[i & 3]; const op = b[o] & 15; o += h + 4 + n;
        if (op === 8) { sock.end(); return; } if (op > 2) continue; frag.push(p); if (b[o - h - 4 - n] & 128) { const whole = frag.length > 1 ? Buffer.concat(frag) : p; frag = []; got(whole); } }
      rest = b.subarray(o); });
    sock.on('error', () => {}); sock.on('close', () => { for (const e of live.values()) { seen.streams--; if (e.s?.destroy) e.s.destroy(); else e.s?.close(); } live.clear(); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); return { url: 'ws://127.0.0.1:' + srv.address().port + '/wisp', seen, close: () => { srv.close(); srv.closeAllConnections(); } };
}
