// first command of each fresh kernel in one page. node stall.mjs <dir> [N]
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
try {
  for (let k = 1; k <= +(process.argv[3] || 4); k++) {
    await rig.call('boot', 'k' + k, { opfs: false, base: '/k/K/' });
    for (const c of ['echo hi | grep -c hi', 'python3 -c "print(1)"', 'python3 -c "print(1)"', 'python3 -c "print(1)"']) {
      const r = await rig.call('run', 'k' + k, c, 20000);
      console.log('k' + k, r.ms, 'ms', c, JSON.stringify(String(r.out).trim()), String(r.err).split('\n').filter((l) => l && !/OPFS requested/.test(l)).join(' | ').slice(0, 300));
    }
  }
} finally { await rig.close(); }
