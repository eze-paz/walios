import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const { startRig } = await import(pathToFileURL('C:/w/sp-shb/tests/walios/_rig-dsk.mjs').href);
const PROD = 'C:/w/bench-ri/prod';
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7)); if (rel === 'x/cq.tar.gz') f = 'C:/w/dl/cq/lua-cqueues.mod.tar.gz';
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const rig = await startRig({ kernels: { K: process.argv[2] }, route });
try {
  await rig.call('boot', 'k', { opfs: false, base: '/k/K/' });
  for (const c of process.argv.slice(3)) {
    const r = await rig.call("run", "k", c, +(process.env.RUNMS || 20000), process.env.TARS ? { tars: [['/x/cq.tar.gz', '/']] } : {}).catch((e) => ({ out: '', err: String(e) }));
    console.log('$ ' + c + '  [' + r.ms + ' ms] ' + String(r.out).trim().slice(0, 80));
    for (const l of String(r.err).split('\n')) if (l.includes('[hyb]') || (process.env.ERR && l.trim())) console.log('   ' + l);
  }
} finally { await rig.close(); }
