// The router's own worker: the network card, the router and the relay connection. Started by net-host.js.
import { serveDevice } from './virtio/remote.js'; import { netDevice } from './net-nic.js'; import { Router, parseIp } from './net-router.js'; import { Dns, Wisp } from './net-wisp.js'; import { WispSab } from './net-wispsab.js';
const me = globalThis.process?.getBuiltinModule ? process.getBuiltinModule('node:worker_threads').parentPort : self;
const listen = (p, f) => { if (p.on) p.on('message', f); else p.addEventListener('message', (e) => f(e.data)); p.start?.(); };
let router = null, cfg = null;
listen(me, (m) => {
  if (m.t === 'start') { cfg = m.cfg;
    const wisp = m.cfg.wisp === 'sab' ? new WispSab(m.cfg) : new Wisp(m.cfg), dns = new Dns(wisp, m.cfg), { nic, handle } = netDevice(m.cfg.mac); nic.router = router = new Router(nic, wisp, dns, m.cfg); nic.wisp = wisp;
    const close = router.close.bind(router); router.close = () => { close(); wisp.close(); }; serveDevice(m.port, handle);
  } else if (m.t === 'wisp-sab') router?.carrier.attach?.(m.sab, m.sid ?? '');   // walios's network worker's buffer, given later than 'start'; one per conversation
  else if (m.t === 'wisp-drop') router?.carrier.drop?.(m.sid ?? '');
  else if (m.t === 'dial') dial(m.port, m.to, m.ips);
  else if (m.t === 'tcp-open') tcpOpen(m.mp, m.dport, m.ips || ['127.0.0.1', cfg.ip], m.auto || null);

  else if (m.t === 'stats') me.postMessage({ t: 'stats', id: m.id, stats: { ...router.stats(), frames: router.nic.frames, ...(router.carrier.links ? { sockets: router.carrier.links.size, streams: [...router.carrier.links].reduce((n, l) => n + l.streams.size, 0) } : { wisp: router.carrier.stats() }) } });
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

// walios's page connection to a server inside Linux (wali-worker.js 'tcp-open'): the same messages on the same kind of port, so walios's page code
// (walios-backend.js tcpRelay, walios-x11.js) works unchanged. Page -> Linux: {t:'data', b: ArrayBuffer}, {t:'close'}. Linux -> page: {t:'open', dport},
// {t:'data', b}, {t:'eof'}, {t:'refused', why}, {t:'starting', dport}. auto: {wait} when a server for this port is started on its first client: the page
// asks for it ({t:'kick'} to net-host.js, which calls the machine's autostart), says 'starting' and tries again every 100 ms for `wait` ms.
// walios's protocol has no flow control: what the page sends waits in the router until Linux takes it.
// What the page sends before the connection is open (walios-x11.js sends its first request at once) waits in `early`, as it waits in the port on walios.
function tcpOpen(mp, dport, ips, auto, t0 = 0, early = []) {
  const say = (m, t) => { try { mp.postMessage(m, t); } catch {} }, gone = (m) => { say(m); try { mp.close(); } catch {} me.postMessage({ t: 'tcp-closed', dport }); };
  let over = false;
  const up = { queued: 0, closed: false,
    write(b) { const own = b.slice(); say({ t: 'data', b: own.buffer }, [own.buffer]); },
    end() { if (over) return; over = true; c.end(); gone({ t: 'eof' }); },
    abort() { if (over) return; over = true; gone({ t: 'eof' }); },
    done() { over = true; }, pause() {}, resume() {}, acked() {} };
  const c = router.dial(dport, up, parseIp(ips[0]));
  let opened = false;
  c.onopen = () => { opened = true; say({ t: 'open', dport }); for (const b of early.splice(0)) c.data(b); if (closing) { over = up.closed = true; c.end(); end(); } };
  c.onrefused = () => {
    mp.onmessage = null; if (over) return; if (closing) return end();
    if (ips.length > 1) return tcpOpen(mp, dport, ips.slice(1), auto, t0, early);
    if (!auto) return gone({ t: 'refused', why: 'nothing is listening on 127.0.0.1:' + dport });
    const wait = auto.wait || 30000;
    if (!t0) { t0 = Date.now(); say({ t: 'starting', dport }); me.postMessage({ t: 'kick', dport }); }
    if (Date.now() - t0 < wait) return setTimeout(() => tcpOpen(mp, dport, ['127.0.0.1', cfg.ip], auto, t0, early), 100);
    gone({ t: 'refused', why: 'nothing is listening on 127.0.0.1:' + dport + ' (its server did not start within ' + Math.round(wait / 1000) + ' s)' });
  };
  let closing = false; const end = () => { try { mp.close(); } catch {} me.postMessage({ t: 'tcp-closed', dport }); };
  mp.onmessage = (e) => { const d = e.data; if (!d || over) return;
    if (d.t === 'data' && d.b) { if (opened) c.data(new Uint8Array(d.b)); else early.push(new Uint8Array(d.b)); }
    else if (d.t === 'close') { if (!opened) { closing = true; return; } over = up.closed = true; c.end(); end(); } };
  mp.start?.();
}
