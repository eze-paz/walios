// The router's own worker: the network card, the router and the relay connection. Started by net-host.js.
import { serveDevice } from './virtio/remote.js'; import { netDevice } from './net-nic.js'; import { Router, parseIp } from './net-router.js'; import { Dns, Wisp } from './net-wisp.js';
const me = globalThis.process?.getBuiltinModule ? process.getBuiltinModule('node:worker_threads').parentPort : self;
const listen = (p, f) => { if (p.on) p.on('message', f); else p.addEventListener('message', (e) => f(e.data)); p.start?.(); };
let router = null;
listen(me, (m) => {
  if (m.t === 'start') {
    const wisp = new Wisp(m.cfg), dns = new Dns(wisp, m.cfg), { nic, handle } = netDevice(m.cfg.mac); nic.router = router = new Router(nic, wisp, dns, m.cfg); nic.wisp = wisp;
    const close = router.close.bind(router); router.close = () => { close(); wisp.close(); }; serveDevice(m.port, handle);
  } else if (m.t === 'dial') dial(m.port, m.to, m.ips);
  else if (m.t === 'stats') me.postMessage({ t: 'stats', id: m.id, stats: { ...router.stats(), frames: router.nic.frames, sockets: router.carrier.links.size, streams: [...router.carrier.links].reduce((n, l) => n + l.streams.size, 0) } });
});

// The page's side of a connection to a program inside Linux. Messages on the port, both ways: bytes, {end}, {reset}, {ack: n} = n bytes were taken.
// The addresses are tried in turn: a server may listen on 127.0.0.1 only, or on the network card only.
function dial(port, to, ips) {
  const ip = ips[0]; let over = false, c = null; const say = (m, t) => port.postMessage(m, t);
  const up = { queued: 0, closed: false, sent: [],
    write(b) { this.queued += b.length; const own = b.slice(); say(own, [own.buffer]); }, end() { say({ end: true }); }, abort() { if (!over) { over = true; say({ reset: true }); } }, done() { over = true; }, pause() {}, resume() {},
    acked(n) { while (n > 0 && this.sent.length) { const k = Math.min(n, this.sent[0]); n -= k; this.sent[0] -= k; say({ ack: k }); if (!this.sent[0]) this.sent.shift(); } } };
  c = router.dial(to, up, parseIp(ip)); c.onopen = () => say({ open: true });
  c.onrefused = () => { if (ips.length > 1) { port.off?.('message', got); port.onmessage = null; dial(port, to, ips.slice(1)); } else say({ refused: true }); };
  const got = (m) => { if (m instanceof Uint8Array) { up.sent.push(m.length); c.data(m); } else if (m.end) c.end(); else if (m.reset) { up.closed = over = true; c.reset(); } else if (m.ack) { up.queued -= m.ack; c.drain(); } };
  if (port.on) { port.on('message', got); } else port.onmessage = (e) => got(e.data);
}
