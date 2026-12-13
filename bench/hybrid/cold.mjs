// Cold vs warm, main vs hybrid, alternating fresh kernels. node cold.mjs <dirA> <dirB> [reps]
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
const rig = await startRig({ kernels: { A: process.argv[2], B: process.argv[3] }, route });
const REPS = +(process.argv[4] || 4);
const C = [['echo|grep', 'echo hi | grep -c hi'], ['python print', 'python3 -c "print(1)"'], ['git version', 'git --version'], ['ls|wc', 'ls / | wc -l'], ['sed', "echo a | sed s/a/b/"]];
const res = { A: {}, B: {} }; let n = 0;
const add = (k, name, v) => ((res[k][name] ||= []).push(v));
try {
  for (let r = 0; r < REPS; r++) for (const K of (r % 2 ? ['B', 'A'] : ['A', 'B'])) {
    const id = K + (++n);
    const t0 = Date.now(); await rig.call('boot', id, { opfs: false, base: '/k/' + K + '/' }); add(K, 'boot', Date.now() - t0);
    for (const [name, c] of C) {
      const a = await rig.call('run', id, c, 20000); add(K, name + ' cold', a.ms); if (process.env.SHOW) console.log(K, id, name, a.code, JSON.stringify(String(a.out).slice(0,40)), String(a.err).split('\n').join(' | ').slice(0,300));
      const b = await rig.call('run', id, c, 20000); add(K, name + ' 2nd', b.ms);
      const w = []; for (let i = 0; i < 3; i++) w.push((await rig.call('run', id, c, 20000)).ms);
      add(K, name + ' warm', w.sort((x, y) => x - y)[1]);
    }
  }
} finally { await rig.close(); }
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
console.log('test'.padEnd(22), 'main(A)'.padStart(8), 'hybrid(B)'.padStart(10), '  (medians over', REPS, 'fresh kernels each)');
for (const k of Object.keys(res.A)) console.log(k.padEnd(22), String(med(res.A[k])).padStart(8), String(med(res.B[k])).padStart(10), '   A', res.A[k].join(','), ' B', res.B[k].join(','));
