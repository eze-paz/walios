// node t-net-router.mjs: the router against itself, without Linux: one end plays the program inside Linux. Quick check of data, windows, loss and resets.
import fs from 'node:fs'; const src = fs.readFileSync('net-router.js', 'utf8'), { Router } = await import('data:text/javascript,' + encodeURIComponent(src));
const cfg = { ip: '10.0.2.15', gateway: '10.0.2.2', dns: '10.0.2.3', mask: '255.255.255.0', mac: [2, 0, 0, 0, 0, 1], routerMac: [2, 0, 0, 0, 0, 2] }, dns = { nameOf: (n) => String(n) };
const t = (n, ok) => console.log((ok === true ? 'ok   ' : 'FAIL ') + n + (ok === true ? '' : ' ' + JSON.stringify(ok))), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function pair({ lose = 0, accept }) {
  const ends = [0, 1].map(() => ({ waiting: 0, q: [] })), R = ends.map((nic, i) => new Router(nic, i ? { open: accept, noUdp: false } : {}, dns, cfg));
  R[1].ip = 0; ends.forEach((nic, i) => { let busy = false; nic.send = (b) => { nic.q.push(b); nic.waiting++; if (busy) return; busy = true; setImmediate(() => { busy = false; for (const f of nic.q.splice(0)) { nic.waiting--; if (Math.random() >= lose) R[1 - i].input(f.slice(12)); } R[1 - i].flush(); nic.onroom(); }); }; });
  return R;
}
const sink = (o = {}) => ({ queued: 0, closed: false, got: 0, ended: false, aborted: false, write(b) { this.got += b.length; let h = this.h || 0; for (const x of b) h = (Math.imul(h, 31) + x) | 0; this.h = h; }, end() { this.ended = true; }, abort() { this.aborted = true; }, pause() {}, resume() {}, ...o });
const data = new Uint8Array(3000000).map((_, i) => (i * 7 + (i >> 9)) & 255), hash = (() => { let h = 0; for (const x of data) h = (Math.imul(h, 31) + x) | 0; return h; })();
const until = async (f, ms = 20000) => { const e = Date.now() + ms; while (!f() && Date.now() < e) await sleep(5); return f(); };
for (const lose of [0, 0.05]) {
  const there = sink(); let h; const [a] = pair({ lose, accept: (_p, _h, _port, x) => { h = x; queueMicrotask(() => x.open()); return there; } }), here = sink(); let open = false, c = a.dial(80, here); c.onopen = () => { open = true; };
  t(`dial, ${lose * 100} of 100 packets lost`, await until(() => open)); for (let o = 0; o < data.length; o += 70001) { c.data(data.slice(o, o + 70001)); h.data(data.slice(o, o + 70001)); } c.end(); h.end();
  await until(() => here.ended && there.ended); t('  both directions', (here.h === hash && there.h === hash) || [here.got, there.got]); await until(() => a.conns.size === 0, 3000); t('  nothing left over', a.conns.size === 0 || a.stats());
}
{ const [a] = pair({ accept: (_p, _h, _port, x) => { queueMicrotask(() => x.refuse('refused')); return sink(); } }); let no = false; const c = a.dial(81, sink()); c.onrefused = () => { no = true; }; t('refused', await until(() => no, 3000)); }
{ let h; const there = sink(), [a] = pair({ accept: (_p, _h, _port, x) => { h = x; queueMicrotask(() => x.open()); return there; } }), here = sink(), c = a.dial(82, here); await until(() => h && c.state === 'open'); c.reset(); t('reset', await until(() => there.aborted, 3000)); }
{ const there = sink({ queued: 1 << 20 }); let h; const [a] = pair({ accept: (_p, _h, _port, x) => { h = x; queueMicrotask(() => x.open()); return there; } }), c = a.dial(83, sink()); await until(() => c.state === 'open'); c.data(data.slice()); await sleep(300); const before = there.got; there.queued = 0; h.drain(); t('a full receiver holds data back', before <= 65535 || before); t('  and gets it later', await until(() => there.got === data.length, 5000) || there.got); }
process.exit(0);
