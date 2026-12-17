// The network for a Penguin machine, page side (browser or Node):
//   const net = await createNetwork({ relay: 'wss://host/wisp' });
//   bootMachine({ args: [...net.args], plugins: [net.device], initcpio: <with net.files in it> });
//   const c = await net.connect(8000);   // a program listening inside Linux: { readable, writable, close() }
//   const r = await net.fetch(8000, '/index.html');
// Linux sees an ordinary network card, eth0, with the addresses QEMU's user network has: itself 10.0.2.15, gateway 10.0.2.2, names 10.0.2.3.
// Linux sets the card up itself while starting (ip=), keeps the name server in /proc/net/pnp, and takes page connections to 127.0.0.1.
import { workerDevice } from './virtio/remote.js';
const node = globalThis.process?.getBuiltinModule;
const DEFAULTS = { ip: '10.0.2.15', gateway: '10.0.2.2', dns: '10.0.2.3', mask: '255.255.255.0', hostname: 'penguin', mac: [0x52, 0x54, 0, 0x12, 0x34, 0x56], routerMac: [0x52, 0x55, 10, 0, 2, 2] };

export async function createNetwork(options) {
  const cfg = { ...DEFAULTS, ...options }, W = node ? process.getBuiltinModule('node:worker_threads').Worker : Worker, w = new W(new URL('./net-worker.js', import.meta.url), { type: 'module' });
  const dev = new MessageChannel(), asked = new Map(), gone = new Set(); let n = 0, over = false;
  const got = (m) => { if (m.t === 'stats') { asked.get(m.id)?.(m.stats); asked.delete(m.id); } };
  if (node) w.on('message', got); else w.onmessage = (e) => got(e.data);
  w.postMessage({ t: 'start', cfg, port: dev.port2 }, [dev.port2]);
  const failed = new Promise((_, no) => { if (node) w.on('error', no); else w.onerror = (e) => no(new Error('network worker: ' + (e.message || 'failed to load'))); }); failed.catch((e) => console.error('[network] ' + (e.stack || e)));
  const device = await Promise.race([workerDevice(dev.port1), failed]); device.closed.catch(() => {}).then(() => { over = true; dev.port1.close(); w.terminate(); for (const f of [...gone]) f(); for (const f of asked.values()) f(null); asked.clear(); });
  const net = {
    device, args: [`ip=${cfg.ip}::${cfg.gateway}:${cfg.mask}:${cfg.hostname}:eth0:off:${cfg.dns}`, 'sysctl.net.ipv4.conf.all.route_localnet=1'],
    files: [{ path: 'etc/resolv.conf', link: '/proc/net/pnp' }, { path: 'etc/hosts', data: '127.0.0.1\tlocalhost\n' }],
    stats: () => new Promise((r) => { if (over) return r(null); asked.set(++n, r); w.postMessage({ t: 'stats', id: n }); }),
    connect(port, { ip } = {}) { if (over) return Promise.reject(new Error('the machine has stopped')); const c = new MessageChannel(); w.postMessage({ t: 'dial', to: port, ips: ip ? [ip] : ['127.0.0.1', cfg.ip], port: c.port2 }, [c.port2]); return connection(c.port1, port, gone); },
    fetch: (port, path = '/', init = {}) => httpFetch(net, port, path, init),
  };
  return net;
}

const WINDOW = 1 << 20;        // bytes written by the page that Linux has not taken yet
function connection(p, port, gone) {
  return new Promise((yes, no) => {
    const stop = () => { const e = new Error('the machine has stopped'); no(e); fail(e); }; gone.add(stop);
    let rc, wc, under = 0, room = null, over = false, ended = false, finished = false; const fail = (e) => { if (over) return; over = true; gone.delete(stop); try { rc.error(e); } catch {} try { wc.error(e); } catch {} room?.(); p.close(); };
    const maybe = () => { if (ended && finished && !over) { over = true; gone.delete(stop); setTimeout(() => p.close(), 1000); } };
    const readable = new ReadableStream({ start(c) { rc = c; }, pull() { const n = wait; wait = 0; if (n) p.postMessage({ ack: n }); }, cancel() { if (!over) { p.postMessage({ reset: true }); fail(new Error('closed')); } } }, { highWaterMark: 1 << 20, size: (b) => b.length }); let wait = 0;
    const writable = new WritableStream({ start(c) { wc = c; },
      async write(b) { b = typeof b === 'string' ? new TextEncoder().encode(b) : new Uint8Array(b.buffer ?? b, b.byteOffset ?? 0, b.byteLength).slice(); for (let o = 0; o < b.length; o += 65536) { while (under >= WINDOW && !over) await new Promise((r) => { room = r; }); if (over) throw new Error('connection reset'); const part = b.slice(o, o + 65536); under += part.length; p.postMessage(part, [part.buffer]); } },
      close() { finished = true; p.postMessage({ end: true }); maybe(); }, abort() { if (!over) { p.postMessage({ reset: true }); fail(new Error('aborted')); } } });
    p.onmessage = ({ data: m }) => {
      if (m instanceof Uint8Array) { if (over) return; rc.enqueue(m); if (rc.desiredSize > 0) p.postMessage({ ack: m.length }); else wait += m.length; }
      else if (m.open) yes({ readable, writable, close: () => { if (!over) { p.postMessage({ reset: true }); fail(new Error('closed')); } } });
      else if (m.refused) { over = true; gone.delete(stop); p.close(); no(Object.assign(new Error('nothing listens on port ' + port + ' in Linux'), { code: 'ECONNREFUSED' })); }
      else if (m.end) { ended = true; try { rc.close(); } catch {} maybe(); } else if (m.reset) fail(new Error('connection reset')); else if (m.ack) { under -= m.ack; const r = room; room = null; r?.(); } };
  });
}

// One HTTP/1.1 request on a connection of its own -> a Response whose body is read as it comes.
async function httpFetch(net, port, path, { method = 'GET', headers = {}, body = null } = {}) {
  const c = await net.connect(port), w = c.writable.getWriter(), r = c.readable.getReader(), h = new Headers(headers), data = body === null ? null : typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
  if (!h.has('host')) h.set('host', 'localhost:' + port); h.set('connection', 'close'); if (data) h.set('content-length', data.length);
  let buf = new Uint8Array(0); const more = async () => { const x = await r.read(); if (x.done) return false; const b = new Uint8Array(buf.length + x.value.length); b.set(buf); b.set(x.value, buf.length); buf = b; return true; };
  const sent = (async () => { await w.write(`${method} ${path} HTTP/1.1\r\n${[...h].map(([k, v]) => k + ': ' + v + '\r\n').join('')}\r\n`); if (data) await w.write(data); })(); sent.catch(() => {});
  const line = async () => { for (let i = 0; ; i++) { while (i >= buf.length) if (!(await more())) throw new Error('the server closed the connection'); if (buf[i] === 10) { const s = new TextDecoder('latin1').decode(buf.subarray(0, i)).replace(/\r$/, ''); buf = buf.subarray(i + 1); return s; } } };
  let status, text, out; do { const m = /^HTTP\/1\.\d (\d+) ?(.*)/.exec(await line()); if (!m) { c.close(); throw new Error('not an HTTP answer'); } status = +m[1]; text = m[2]; out = new Headers(); for (let l; (l = await line());) { const i = l.indexOf(':'); if (i > 0) try { out.append(l.slice(0, i), l.slice(i + 1).trim()); } catch {} } } while (status < 200);
  const chunked = /chunked/i.test(out.get('transfer-encoding') || ''), end = (ctl) => { ctl.close(); c.close(); }; let left = chunked ? 0 : out.has('content-length') ? +out.get('content-length') : Infinity, first = true;
  if (method === 'HEAD' || status === 204 || status === 304) { c.close(); return new Response(null, { status, statusText: text, headers: out }); }
  return new Response(new ReadableStream({ async pull(ctl) { try {
    if (chunked && !left) { if (!first) await line(); first = false; left = parseInt(await line(), 16); if (!(left > 0)) return end(ctl); }
    if (!left) return end(ctl); if (!buf.length && !(await more())) { if (left !== Infinity) throw new Error('the answer stopped early'); return end(ctl); }
    const k = Math.min(left, buf.length); left -= k; ctl.enqueue(buf.slice(0, k)); buf = buf.subarray(k); if (!left && !chunked) end(ctl); } catch (e) { ctl.error(e); c.close(); } }, cancel() { c.close(); } }), { status, statusText: text, headers: out });
}
