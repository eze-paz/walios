// Many small files read from the disk image by a kernel that did not write them (a new chat):
// grep -r / cat over N files, three times, with the image's read counters.
//   node tests/bench/image/bench-image-grep.mjs <walios kernel dir> [assets dir]   env: N (20000), KB (4)
import fs from 'node:fs'; import path from 'node:path';
import { startRig, repoRoot } from '../../lib/_rig-img.mjs';
const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const PROD = path.resolve(process.argv[3] || process.env.WALIOS_ASSETS || 'C:/w/bench-ri/prod-img');
const N = +(process.env.N || 20000), KB = +(process.env.KB || 4);
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const rig = await startRig({ kernels: { K: KDIR }, route, disk: true });
const IMG = { disk: '/root', opfs: '/root/app' };
const run = (id, c) => rig.call('run', id, c, 20 * 60000, IMG);
const time = async (id, c) => { const t = Date.now(); const r = await run(id, c); return ((Date.now() - t) / 1000).toFixed(2) + ' s ' + r.out.trim().slice(0, 40); };
try {
  await rig.call('boot', 'w', { opfs: true, scope: 'app', base: '/k/K/' });
  let t = Date.now();
  await run('w', `mkdir -p /root/g; cd /root/g; head -c ${KB * 1024} /dev/zero | tr '\\0' a > /tmp/one; for d in $(seq 0 ${Math.ceil(N / 500) - 1}); do mkdir $d; for i in $(seq 500); do cp /tmp/one $d/$i; done; done; find . -type f | wc -l`);
  console.log(`${N} x ${KB} KB written in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  await rig.call('boot', 'r', { opfs: true, scope: 'app', base: '/k/K/' });
  console.log('mount + true      ' + await time('r', 'true'));
  for (let i = 1; i <= 3; i++) console.log(`grep -rl zzz #${i}   ` + await time('r', 'grep -rl zzz /root/g | wc -l'));
  for (let i = 1; i <= 2; i++) console.log(`cat all #${i}       ` + await time('r', 'find /root/g -type f -exec cat {} + | wc -c'));
  const st = (await run('r', 'cat /proc/walios-disk')).out;
  console.log(st.split('\n').filter((l) => /^(shared|lazy_[a-z]+|resident|load_ms) /.test(l)).join('; '));
} finally { await rig.close(); }
