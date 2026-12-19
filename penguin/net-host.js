// The network for a Penguin machine, page side (browser or Node):
//   const net = await createNetwork({ relay: 'wss://host/wisp' });
//   bootMachine({ args: [...net.args], plugins: [net.device], initcpio: <with net.files in it> });
//   const c = await net.connect(8000);   // a program listening inside Linux: { readable, writable, close() }
//   const r = await net.fetch(8000, '/index.html');
// Linux sees an ordinary network card, eth0, with the addresses QEMU's user network has: itself 10.0.2.15, gateway 10.0.2.2, names 10.0.2.3.
// Linux sets the card up itself while starting (ip=), keeps the name server in /proc/net/pnp, and takes page connections to 127.0.0.1.
// Through walios's own network worker (kernel/wisp-worker.js, unchanged) instead of a WebSocket of Penguin's: { wisp: 'sab', wispSab: <its buffer> },
// or the buffer later with net.setWispSab(sab) (connections wait for it up to 10 s). Names then go to 1.1.1.1, which that worker answers, as on walios.
// For tests, { wisp: 'sab', wispWorker: <url of wisp-worker.js>, relay } starts that worker here.
import { workerDevice } from './virtio/remote.js';
const node = globalThis.process?.getBuiltinModule;
const DEFAULTS = { ip: '10.0.2.15', gateway: '10.0.2.2', dns: '10.0.2.3', mask: '255.255.255.0', hostname: 'penguin', mac: [0x52, 0x54, 0, 0x12, 0x34, 0x56], routerMac: [0x52, 0x55, 10, 0, 2, 2] };

export async function createNetwork(options) {
  const cfg = { ...DEFAULTS, ...options }; if (cfg.wispWorker && !cfg.wispSab) cfg.wispSab = await startWispWorker(cfg.wispWorker, cfg.relay); delete cfg.wispWorker;
  const W = node ? process.getBuiltinModule('node:worker_threads').Worker : Worker, w = new W(new URL('./net-worker.js', import.meta.url), { type: 'module' });
  const dev = new MessageChannel(), asked = new Map(), gone = new Set(); let n = 0, over = false;
  let auto = [];   // servers started on their first client, walios's format: [{ ports, paths, need, argv, env, wait }]
  const got = (m) => { if (m.t === 'stats') { asked.get(m.id)?.(m.stats); asked.delete(m.id); } else if (m.t === 'tcp-closed') (net.onTcpClosed || options.onTcpClosed)?.(m.dport);
    else if (m.t === 'kick') { const A = auto.find((a) => (a.ports || []).includes(m.dport)); if (A) (net.onAutostart || options.onAutostart)?.(A, m.dport); } };
  if (node) w.on('message', got); else w.onmessage = (e) => got(e.data);
  w.postMessage({ t: 'start', cfg, port: dev.port2 }, [dev.port2]);
  const failed = new Promise((_, no) => { if (node) w.on('error', no); else w.onerror = (e) => no(new Error('network worker: ' + (e.message || 'failed to load'))); }); failed.catch((e) => console.error('[network] ' + (e.stack || e)));
  const device = await Promise.race([workerDevice(dev.port1), failed]); device.closed.catch(() => {}).then(() => { over = true; dev.port1.close(); w.terminate(); for (const f of [...gone]) f(); for (const f of asked.values()) f(null); asked.clear(); });
  const net = {
    device, args: [`ip=${cfg.ip}::${cfg.gateway}:${cfg.mask}:${cfg.hostname}:eth0:off:${cfg.dns}`, 'sysctl.net.ipv4.conf.all.route_localnet=1'],
    files: [cfg.wisp === 'sab' ? { path: 'etc/resolv.conf', data: 'nameserver 1.1.1.1\n' } : { path: 'etc/resolv.conf', link: '/proc/net/pnp' }, { path: 'etc/hosts', data: '127.0.0.1\tlocalhost\n' }],
    setWispSab(sab) { w.postMessage({ t: 'wisp-sab', sab, sid: '' }); },
    // One buffer per conversation (sid): the network uses one of them; dropping it (its worker ends) resets that buffer's connections and goes on
    // with another. With none left, connections fail at once as unreachable (ENETUNREACH) until one is added. The buffer of createNetwork's
    // wispSab, and setWispSab's, has the sid ''.
    addWispSab(sid, sab) { w.postMessage({ t: 'wisp-sab', sab, sid: String(sid) }); },
    dropWispSab(sid) { w.postMessage({ t: 'wisp-drop', sid: String(sid) }); },
    // walios's 'tcp-open': mp becomes a connection to 127.0.0.1:dport (then 10.0.2.15) inside Linux, with walios's messages on it ({t:'data', b} ...).
    // A port of an autostart entry is not refused at once: onAutostart(entry, dport) is called, the page hears {t:'starting'}, and it is tried again.
    tcpOpen(dport, mp) { if (over) { try { mp.postMessage({ t: 'refused', why: 'the machine has stopped' }); mp.close(); } catch {} return; }
      const A = auto.find((a) => (a.ports || []).includes(dport | 0)); w.postMessage({ t: 'tcp-open', dport: dport | 0, mp, auto: A ? { wait: A.wait || 30000 } : null }, [mp]); },
    setAutostart(list) { auto = Array.isArray(list) ? list : []; },
    stats: () => new Promise((r) => { if (over) return r(null); asked.set(++n, r); w.postMessage({ t: 'stats', id: n }); }),
    connect(port, { ip } = {}) { if (over) return Promise.reject(new Error('the machine has stopped')); const c = new MessageChannel(); w.postMessage({ t: 'dial', to: port, ips: ip ? [ip] : ['127.0.0.1', cfg.ip], port: c.port2 }, [c.port2]); return connection(c.port1, port, gone); },
    fetch: (port, path = '/', init = {}) => httpFetch(net, port, path, init),
  };
  return net;
}

// walios's network worker as walios's page starts it: its buffer is 32 bytes of control, 64 KB of data and the readiness table (8 + 512 * 8).
export async function startWispWorker(url, relay) {
  const sab = new SharedArrayBuffer(32 + 65536 + 8 + 512 * 8), w = new Worker(url);
  await new Promise((ok, no) => { w.onmessage = (e) => { if (e.data?.ready) ok(); }; w.onerror = (e) => no(new Error('wisp worker: ' + (e.message || 'failed to load'))); w.postMessage({ t: 'sab', sab, url: relay }); });
  return sab;
}

// walios's 'listening' answer from Linux's own tables: the text of /proc/net/tcp (and tcp6) -> the ports something listens on,
// on 127.0.0.1, 10.0.2.15 or any address (the page reaches those). Linux keeps no such list where JavaScript could read it, so the caller reads the file.
export function listeningPorts(...texts) {
  const ports = new Set();
  for (const t of texts) for (const l of String(t || '').split('\n').slice(1)) { const f = l.trim().split(/\s+/); if (f.length < 4 || f[3] !== '0A') continue;
    const [a, p] = f[1].split(':'), port = parseInt(p, 16), ip = a.length === 8 ? a : a.slice(-8);
    if (['00000000', '0100007F', '0F02000A'].includes(ip.toUpperCase()) || /^0+$/.test(a)) ports.add(port); }
  return [...ports].sort((x, y) => x - y);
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
