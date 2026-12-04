// Does a page with many kernels slow the hybrid? Boot kernels one by one (each runs python + git
// once, then stays idle); after each boot, time python/echo warm in kernel 1. node pile.mjs <dir> <N>
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const { startRig } = await import(pathToFileURL('C:/w/sp-shb/tests/walios/_rig-dsk.mjs').href);
const PROD = 'C:/w/bench-ri/prod';
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const rig = await startRig({ kernels: { K: process.argv[2] }, route });
const N = +(process.argv[3] || 6);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
try {
  for (let k = 1; k <= N; k++) {
    await rig.call('boot', 'k' + k, { opfs: false, base: '/k/K/' });
    for (const c of ['python3 -c "print(1)"', 'git --version', 'true']) await rig.call('run', 'k' + k, c, 20000);
    const row = [];
    for (const c of ['python3 -c "print(1)"', 'echo hi | grep -c hi', 'git --version']) {
      const ms = []; let bad = '';
      for (let i = 0; i < 5; i++) { const r = await rig.call('run', 'k1', c, 20000); ms.push(r.ms); if (/OOM|could not allocate|137/.test(String(r.err) + r.code)) bad = ' OOM'; }
      row.push(c.split(' ')[0] + ' ' + med(ms) + bad);
    }
    const mem = await rig.page.evaluate(() => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) + 'MB js' : '')).catch(() => '');
    console.log(`kernels=${k}  ` + row.join('  ') + '  ' + mem);
  }
} finally { await rig.close(); }
