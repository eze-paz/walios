// Starvation bench: while rclone rcd (Go on walios, autostarted) serves ONE heavy request -- a
// recursive operations/list of a synthetic HTTP directory tree, fetched through the WISP relay --
// how long do the other rc requests wait? A request loop times rc/noop every ~0.5 s and samples
// the kernel's WISP counters ('kstats'). Prints one SUMMARY line (heavy request ms, noop
// p50/p90/max). A/B tool, not pass/fail (single runs vary a lot: compare repeated runs).
//
//   node tests/walios/bench-rc-starvation.mjs
//   env: NOCOI=1 (in-process engine)  KERNEL_DIR=<walios>/kernel  LOCAL_PKGS='{"rclone":"<rclone.wasm>"}'
//        FAN/DEPTH/FILES (tree shape: default 6/3/20; the 2026-11-30 A/B used 10/2/2000 = 222k entries)
//        DELAY (ms per listing), CHECKERS (rcd --checkers), SHWRAP=1 (argv through sh -c, for
//        kernels before vfs31), SHWRAP_OLD=1 (a kernel without 'kstats'), LABEL
import http from 'node:http';
import { startRig } from './lib-kernel-rig.mjs';
const FAN = +(process.env.FAN || 6), DEPTH = +(process.env.DEPTH || 3), FILES = +(process.env.FILES || 20), DELAY = +(process.env.DELAY || 80);
let hits = 0;
const fx = http.createServer((req, res) => {
  hits++;
  const p = decodeURIComponent(req.url.split('?')[0]);
  const depth = p.split('/').filter(Boolean).length - 1;
  let html = '<html><body>';
  if (depth < DEPTH) for (let i = 0; i < FAN; i++) html += `<a href="d${i}/">d${i}/</a>\n`;
  for (let i = 0; i < FILES; i++) html += `<a href="f${i}.txt">f${i}.txt</a>\n`;
  html += '</body></html>';
  setTimeout(() => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); }, DELAY);
});
fx.keepAliveTimeout = 600000; await new Promise((r) => fx.listen(0, '127.0.0.1', r));
const FX = fx.address().port;
const rig = await startRig({ nocoi: !!process.env.NOCOI, wisp: true, wispLoopback: true, wispPorts: '*', wispHosts: { 'tree.test': '10.99.0.1' }, wispNat: { '10.99.0.1': '127.0.0.1' } });
const req = (path, obj) => { const b = JSON.stringify(obj || {}); return 'POST /' + path + ' HTTP/1.0\r\nContent-Type: application/json\r\nContent-Length: ' + Buffer.byteLength(b) + '\r\n\r\n' + b; };
const FS = `:http,url='http://tree.test:${FX}/tree/',no_head=true:`;
try {
  await rig.call('boot', 'a', { wisp: true });
  let r = await rig.call('run', 'a', `apk add rclone >/dev/null; rclone lsf "${FS}" --max-depth 1 | head -3`, 300000); console.log('lsf', r.code, JSON.stringify(r.out), r.err.slice(-300));
  await rig.call('autostart', 'a', [{ ports: [5572], need: 'rclone', argv: process.env.SHWRAP ? ['sh', '-c', 'exec rclone rcd --rc-addr 127.0.0.1:5572 --rc-no-auth --checkers ' + (process.env.CHECKERS || '8')] : ['rclone', 'rcd', '--rc-addr', '127.0.0.1:5572', '--rc-no-auth', '--checkers', process.env.CHECKERS || '8'], env: { HOME: '/tmp' }, wait: 60000 }]);
  console.log('noop0', JSON.stringify(await rig.call('http', 'a', 5572, req('rc/noop'), 90000)).slice(0, 100));
  const t0 = Date.now(); hits = 0;
  const heavy = rig.call('http', 'a', 5572, req('operations/list', { fs: FS, remote: '', opt: { recurse: true } }), 900000).then((x) => ({ ms: x.ms, status: x.status, bytes: x.bytes, why: x.why, body: x.status !== 200 ? x.body.slice(0, 300) : '' }));
  let done = false; heavy.then(() => { done = true; });
  const lat = [];
  while (!done && Date.now() - t0 < 900000) {
    const x = await rig.call('http', 'a', 5572, req('rc/noop', { i: lat.length }), 120000);
    const ks = await rig.call('kstats', 'a', process.env.SHWRAP_OLD ? 50 : 30000); lat.push([Math.round((Date.now() - t0) / 1000), x.ms, x.status || x.why, hits, ks.wisp ? ks.wisp.calls : 'to', ks.wisp ? Math.round(ks.wisp.ms) : 0, ks.wisp && ks.wisp.op[5] ? ks.wisp.op[5].n : 0]);
    await new Promise((r) => setTimeout(r, 500));
  }
  console.log('heavy', await heavy, 'fixture hits', hits);
  const ms = lat.map((x) => x[1]).sort((a, b) => a - b); const last = lat[lat.length - 1] || [];
  console.log('SUMMARY ' + JSON.stringify({ label: process.env.LABEL, heavyMs: (await heavy).ms, noops: ms.length, p50: ms[Math.floor(ms.length / 2)], p90: ms[Math.floor(ms.length * 0.9)], max: ms[ms.length - 1], wispCalls: last[4], wispBlockedMs: last[5] }));
} finally { await rig.close(); fx.close(); }
