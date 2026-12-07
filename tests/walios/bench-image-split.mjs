// Where does the disk image's speed come from: metadata (stat/readdir/lookups) or contents?
// The same workspace on the OPFS bridge (main's /root) and in the disk image, op by op.
// Headless Chromium, a fresh profile.
//   node tests/walios/bench-image-split.mjs <walios kernel dir> [assets dir]   env: N (files, 5000), KB (4)
import fs from 'node:fs'; import path from 'node:path';
import { startRig, repoRoot } from './_rig-img.mjs';

const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const PROD = path.resolve(process.argv[3] || process.env.WALIOS_ASSETS || 'C:/w/bench-ri/prod');
const N = +(process.env.N || 5000), KB = +(process.env.KB || 4);
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const rig = await startRig({ kernels: { K: KDIR }, route, disk: true });
let kn = 0;
const boot = async (scope) => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope, base: '/k/K/' }); return id; };
const time = async (id, sh, o) => { const t = Date.now(); const r = await rig.call('run', id, sh, 20 * 60000, o); return { s: (Date.now() - t) / 1000, out: r.out.trim().slice(0, 60), code: r.code }; };
try {
  await rig.page.evaluate(async ({ N, KB }) => {
    const root = await navigator.storage.getDirectory(), b = new Uint8Array(KB * 1024).fill(97);
    const put = async (d, n) => { const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(b); await w.close(); };
    const proj = await root.getDirectoryHandle('proj', { create: true });
    for (let i = 0; i < N; i += 100) { const d = await (await proj.getDirectoryHandle('m' + (i / 100 | 0), { create: true })).getDirectoryHandle('src', { create: true }); await Promise.all(Array.from({ length: Math.min(100, N - i) }, (_, j) => put(d, 'f' + j + '.c'))); }
  }, { N, KB });
  const OPS = [
    ['find (metadata walk)', 'find /root/proj | wc -l'],
    ['ls -lR (stat every file)', 'ls -lR /root/proj | wc -l'],
    ['cat all, 1st time (cold contents)', 'find /root/proj -type f -exec cat {} + | wc -c'],
    ['cat all, again (warm)', 'find /root/proj -type f -exec cat {} + | wc -c'],
    ['grep -r (contents)', 'grep -rl zzz /root/proj | wc -l'],
    ['cp -r proj, then rm -rf (writes)', 'cp -r /root/proj /root/cpt && rm -rf /root/cpt && echo ok'],
    ['write 1000 new files, keep them', 'mkdir -p /root/wr && cd /root/wr && for i in $(seq 1000); do echo $i > n$i; done; ls | wc -l'],
  ];
  const bridge = await boot('');
  const plain = { opfs: '/root' };
  await time(bridge, 'true', plain);
  const img = await boot('sandpie');
  const IMG = { disk: '/root', opfs: '/root/sandpie', diskMigrate: { skip: ['.sandpie-cloudcache', 'sandpie_config.json'] }, ...(process.env.NOSHARE === '1' ? { diskShare: false } : {}) };   // NOSHARE=1: blob reads on Chromium
  const mig = await time(img, 'true', IMG);
  console.log(`${N} files x ${KB} KB; migration ${mig.s.toFixed(1)} s`);
  console.log('op'.padEnd(36) + 'bridge (main)'.padStart(14) + 'image'.padStart(10) + '   x');
  for (const [name, sh] of OPS) {
    const a = await time(bridge, sh, plain), b = await time(img, sh, IMG);
    console.log(name.padEnd(36) + (a.s.toFixed(2) + ' s').padStart(14) + (b.s.toFixed(2) + ' s').padStart(10) + '   ' + (a.s / Math.max(b.s, 0.001)).toFixed(1) + (a.out !== b.out ? `   (outputs differ: ${a.out} | ${b.out})` : ''));
  }
  const st = await rig.call('run', img, 'cat /proc/walios-disk', 60000, IMG);
  console.log('image stats: ' + st.out.split('\n').filter((l) => /^(shared|blob|blob_reads|blob_help|blob_hits|lazy_reads|lazy_bytes|resident|evicted|load_ms|entries|bytes) /.test(l)).join('; '));
} finally { await rig.close(); }
