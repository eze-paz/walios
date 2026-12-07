// Soak: a walios daemon (rclone rcd, autostarted) kept up for SOAK_MIN minutes in one engine,
// under load, with faults injected. Headless Chromium (lib-kernel-rig.mjs); nothing on screen.
//
//   every second      CONC concurrent page->guest loopback requests (rc/noop), each timed
//   every 15 s        a network listing through the WISP relay (rclone's http backend against
//                     a local fixture) and a local listing of /tmp
//   every DROP_MIN    the relay WebSocket is cut during a recursive network listing: that
//                     request must end (ok or error) instead of hanging, and the next one work
//   every REAP_MIN    the kernel is killed (as sandpie's reaper / a sick kernel does) while a
//                     slow request is in flight: the client must learn at once, and a fresh
//                     kernel must serve again (apk add + autostart) -- the restart time is kept
//   every minute      kstats: kernel memory, processes, WISP calls and blocked time
//
//   node tests/walios/soak-daemon.mjs [coi|nocoi] [--phone]
//   SOAK_MIN=30 CONC=16 DROP_MIN=4 REAP_MIN=9 KERNEL_DIR=... LOCAL_PKGS='{"rclone":"..."}'
//   --phone: an Android-like page (mobile viewport/UA, CPU throttled 4x); use with nocoi
// Prints one line per minute and a JSON summary; exit 1 when a pass condition fails:
//   no hung request (every request ends before its own timeout), no noop failure outside the
//   fault windows, noop p99 < P99_MS (default 5000), the client of a killed kernel told
//   within 5 s, every restart serving again, kernel memory at the end < 2x after warm-up.
import http from 'node:http';
import fs from 'node:fs';
import { startRig } from './lib-kernel-rig.mjs';

const ENGINE = process.argv[2] === 'nocoi' ? 'nocoi' : 'coi';
const PHONE = process.argv.includes('--phone');
const SOAK_MIN = +(process.env.SOAK_MIN || 30), CONC = +(process.env.CONC || 16);
const DROP_MIN = +(process.env.DROP_MIN || 4), REAP_MIN = +(process.env.REAP_MIN || 9);
const P99_MS = +(process.env.P99_MS || 5000);
const OUT = process.env.SOAK_OUT || '';
const RCPORT = 5572;
const req = (path, obj) => { const b = JSON.stringify(obj || {}); return 'POST /' + path + ' HTTP/1.0\r\nContent-Type: application/json\r\nContent-Length: ' + Buffer.byteLength(b) + '\r\n\r\n' + b; };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// fixture: an HTTP directory tree (rclone's http backend), /slow/ answers after 30 s
const fx = http.createServer((q, s) => {
  const p = decodeURIComponent(q.url.split('?')[0]);
  const depth = p.split('/').filter(Boolean).length - 1;
  let html = '<html><body>';
  if (depth < 3) for (let i = 0; i < 5; i++) html += `<a href="d${i}/">d${i}/</a>\n`;
  for (let i = 0; i < 30; i++) html += `<a href="f${i}.txt">f${i}.txt</a>\n`;
  html += '</body></html>';
  setTimeout(() => { if (!s.destroyed) { s.writeHead(200, { 'content-type': 'text/html' }); s.end(html); } }, p.startsWith('/slow') ? 30000 : 30);
});
fx.keepAliveTimeout = 600000;
await new Promise((r) => fx.listen(0, '127.0.0.1', r));
const FS = `:http,url='http://tree.test:${fx.address().port}/tree/',no_head=true:`;
const SLOWFS = `:http,url='http://tree.test:${fx.address().port}/slow/',no_head=true:`;

const rig = await startRig({ nocoi: ENGINE === 'nocoi', phone: PHONE, wisp: true, wispLoopback: true, wispPorts: '*', wispHosts: { 'tree.test': '10.99.0.3' }, wispNat: { '10.99.0.3': '127.0.0.1' } });
const S = { engine: ENGINE, phone: PHONE, minutes: SOAK_MIN, conc: CONC, noop: { n: 0, fail: 0, failOutsideFault: 0, hung: 0, ms: [] }, list: { n: 0, fail: 0, ms: [] },
  drops: [], reaps: [], restarts: [], mem: [], wisp: [], errors: [] };
let gen = 0, kid = 'k0', fault = false, stop = false;

async function bootKernel() {
  const t0 = Date.now();
  kid = 'k' + (++gen);
  await rig.call('boot', kid, { wisp: true });
  const r = await rig.call('run', kid, 'apk add rclone >/dev/null && rclone version | head -1', 300000);
  if (r.code !== 0) throw new Error('apk add rclone failed: ' + r.out + r.err);
  await rig.call('autostart', kid, [{ ports: [RCPORT], need: 'rclone', argv: ['rclone', 'rcd', '--rc-addr', '127.0.0.1:' + RCPORT, '--rc-no-auth', '--timeout', '60s'], env: { HOME: '/tmp' }, wait: 120000 }]);
  const x = await rig.call('http', kid, RCPORT, req('rc/noop'), 150000);
  if (x.status !== 200) throw new Error('rcd did not come up: ' + JSON.stringify(x).slice(0, 300));
  return Date.now() - t0;
}
const pct = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };

async function noops() {
  const k = kid;
  const rs = await Promise.all(Array.from({ length: CONC }, (_, i) => rig.call('http', k, RCPORT, req('rc/noop', { i }), 30000)));
  for (const x of rs) {
    S.noop.n++;
    if (x.status === 200) S.noop.ms.push(x.ms);
    else { S.noop.fail++; if (x.why === 'timeout') S.noop.hung++; if (!fault) { S.noop.failOutsideFault++; if (S.errors.length < 50) S.errors.push({ at: Date.now(), what: 'noop', x: JSON.stringify(x).slice(0, 200) }); } }
  }
}
async function lists() {
  const k = kid;
  for (const body of [{ fs: FS, remote: 'd1' }, { fs: '/tmp', remote: '' }]) {
    const x = await rig.call('http', k, RCPORT, req('operations/list', body), 90000);
    S.list.n++;
    if (x.status === 200) S.list.ms.push(x.ms); else { S.list.fail++; if (!fault && S.errors.length < 50) S.errors.push({ at: Date.now(), what: 'list', x: JSON.stringify(x).slice(0, 300) }); }
  }
}
async function drop() {
  fault = true;
  const k = kid, t0 = Date.now();
  const p = rig.call('http', k, RCPORT, req('operations/list', { fs: FS, remote: '', opt: { recurse: true } }), 120000);
  await new Promise((r) => setTimeout(r, 1500));
  const cut = rig.dropRelay();
  const x = await p;
  const ended = Date.now() - t0;
  await new Promise((r) => setTimeout(r, 1500));
  const after = await rig.call('http', k, RCPORT, req('operations/list', { fs: FS, remote: 'd2' }), 90000);
  S.drops.push({ cut, endedMs: ended, status: x.status, why: x.why || '', hung: x.why === 'timeout', afterOk: after.status === 200, afterMs: after.ms });
  fault = false;
}
async function reap() {
  fault = true;
  const k = kid;
  // a slow request in flight (the fixture answers /slow after 30 s)
  const p = rig.call('http', k, RCPORT, req('operations/list', { fs: SLOWFS, remote: '' }), 120000);
  await new Promise((r) => setTimeout(r, 2000));
  const t0 = Date.now();
  await rig.call('terminate', k);
  const x = await p;
  const told = Date.now() - t0;
  let restartMs = -1, err = '';
  try { restartMs = await bootKernel(); } catch (e) { err = String(e.message || e).slice(0, 300); }
  S.reaps.push({ toldMs: told, why: x.why || '', status: x.status, hung: x.why === 'timeout' });
  S.restarts.push({ ms: restartMs, err });
  fault = false;
}
async function sample() {
  const ks = await rig.call('kstats', kid, 15000);
  if (ks && !ks.timeout) { S.mem.push({ at: Date.now(), mem: ks.mem, procs: ks.procs, threads: ks.threads }); if (ks.wisp) S.wisp.push({ calls: ks.wisp.calls, ms: Math.round(ks.wisp.ms), fast: ks.wisp.fast || 0 }); }
  else S.mem.push({ at: Date.now(), timeout: true });
}

const T0 = Date.now(), END = T0 + SOAK_MIN * 60000;
try {
  log(`soak ${ENGINE}${PHONE ? ' (phone)' : ''}: ${SOAK_MIN} min, ${CONC} concurrent clients`);
  const first = await bootKernel();
  log('kernel up, rcd answering, first boot ' + first + ' ms');
  let lastList = 0, lastDrop = Date.now(), lastReap = Date.now(), lastSample = 0, lastLog = Date.now();
  while (Date.now() < END) {
    const t = Date.now();
    if (t - lastSample >= 60000) { lastSample = t; await sample(); }
    if (t - lastReap >= REAP_MIN * 60000) { lastReap = t; log('fault: kill the kernel with a request in flight'); await reap(); log('  ->', JSON.stringify(S.reaps[S.reaps.length - 1]), JSON.stringify(S.restarts[S.restarts.length - 1])); continue; }
    if (t - lastDrop >= DROP_MIN * 60000) { lastDrop = t; log('fault: cut the relay mid-listing'); await drop(); log('  ->', JSON.stringify(S.drops[S.drops.length - 1])); continue; }
    if (t - lastList >= 15000) { lastList = t; lists().catch((e) => S.errors.push({ what: 'lists', e: String(e) })); }
    await noops();
    if (Date.now() - lastLog >= 60000) {
      lastLog = Date.now(); const m = S.mem[S.mem.length - 1] || {};
      log(`noop n=${S.noop.n} fail=${S.noop.fail} (outside faults ${S.noop.failOutsideFault}) p50=${pct(S.noop.ms, 0.5)} p99=${pct(S.noop.ms, 0.99)} max=${pct(S.noop.ms, 1)} | list n=${S.list.n} fail=${S.list.fail} | mem=${Math.round((m.mem || 0) / 1048576)}MB procs=${m.procs}`);
    }
    const left = 1000 - (Date.now() - t); if (left > 0) await new Promise((r) => setTimeout(r, left));
  }
  await sample();
} catch (e) {
  S.errors.push({ what: 'harness', e: String((e && e.stack) || e) });
} finally {
  await rig.close(); fx.close();
}

const memWarm = S.mem.filter((m) => m.mem).slice(1, 3).map((m) => m.mem), memEnd = S.mem.filter((m) => m.mem).slice(-1).map((m) => m.mem);
const sum = {
  engine: ENGINE, phone: PHONE, minutes: SOAK_MIN, conc: CONC, wallMin: +((Date.now() - T0) / 60000).toFixed(1),
  noop: { n: S.noop.n, fail: S.noop.fail, failOutsideFault: S.noop.failOutsideFault, hung: S.noop.hung, p50: pct(S.noop.ms, 0.5), p90: pct(S.noop.ms, 0.9), p99: pct(S.noop.ms, 0.99), max: pct(S.noop.ms, 1) },
  list: { n: S.list.n, fail: S.list.fail, p50: pct(S.list.ms, 0.5), max: pct(S.list.ms, 1) },
  drops: S.drops, reaps: S.reaps, restarts: S.restarts,
  memMB: { warm: memWarm.map((x) => Math.round(x / 1048576)), end: memEnd.map((x) => Math.round(x / 1048576)) },
  wispLast: S.wisp[S.wisp.length - 1] || null, errors: S.errors.slice(0, 20),
};
const fails = [];
if (S.errors.some((e) => e.what === 'harness')) fails.push('harness error');
if (S.noop.hung) fails.push(S.noop.hung + ' noop(s) hung to their timeout');
if (S.noop.failOutsideFault) fails.push(S.noop.failOutsideFault + ' noop failure(s) outside a fault window');
if (sum.noop.p99 > P99_MS) fails.push('noop p99 ' + sum.noop.p99 + ' ms > ' + P99_MS);
if (S.drops.some((d) => d.hung || !d.afterOk)) fails.push('a relay drop hung a request or the next one failed');
if (S.reaps.some((r) => r.toldMs > 5000)) fails.push('the client of a killed kernel was not told within 5 s');
if (S.restarts.some((r) => r.ms < 0)) fails.push('a kernel restart did not serve again');
if (memWarm.length && memEnd.length && memEnd[0] > 2 * Math.max(...memWarm)) fails.push('kernel memory grew past 2x its warm level');
sum.pass = !fails.length; sum.fails = fails;
console.log('SOAK ' + JSON.stringify(sum));
if (OUT) fs.writeFileSync(OUT, JSON.stringify(sum, null, 1));
process.exit(fails.length ? 1 : 0);
