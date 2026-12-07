// Where does the disk image's speed come from: metadata (stat/readdir/lookups) or contents?
// The same workspace on the OPFS bridge (main's /root) and in the disk image, op by op.
// Headless Chromium, a fresh profile.
//   node tests/walios/bench-image-floor.mjs <walios kernel dir> [assets dir]   env: N (files, 5000), KB (4)
import fs from 'node:fs'; import path from 'node:path';
import { startRig, repoRoot } from './_rig-img.mjs';

const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const PROD = path.resolve(process.argv[3] || process.env.WALIOS_ASSETS || 'C:/w/bench-ri/prod');
const N = +(process.env.N || 2000), KB = +(process.env.KB || 4);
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
    ['git init + add -A', 'cd /root/proj && rm -rf .git && git -c user.name=b -c user.email=b@b -c core.fsmonitor=false init -q && git -c user.name=b -c user.email=b@b -c core.fsmonitor=false add -A && git -c user.name=b -c user.email=b@b -c core.fsmonitor=false ls-files | wc -l'],
    ['git commit', 'cd /root/proj && git -c user.name=b -c user.email=b@b -c core.fsmonitor=false commit -qm one && git -c user.name=b -c user.email=b@b -c core.fsmonitor=false rev-list --count HEAD'],
    ['git status (clean)', 'cd /root/proj && git -c user.name=b -c user.email=b@b -c core.fsmonitor=false status --porcelain | wc -l'],
    ['git status (clean, again)', 'cd /root/proj && git -c user.name=b -c user.email=b@b -c core.fsmonitor=false status --porcelain | wc -l'],
    ['edit 20 files + git status', 'cd /root/proj && for i in $(seq 0 19); do echo x >> m$i/src/f0; done; git -c user.name=b -c user.email=b@b -c core.fsmonitor=false status --porcelain | wc -l'],
    ['git commit -am', 'cd /root/proj && git -c user.name=b -c user.email=b@b -c core.fsmonitor=false commit -qam two && git -c user.name=b -c user.email=b@b -c core.fsmonitor=false rev-list --count HEAD'],
    ['git diff HEAD~1 --stat', 'cd /root/proj && git -c user.name=b -c user.email=b@b -c core.fsmonitor=false diff HEAD~1 --stat | tail -1'],
    ['git log -p | wc', 'cd /root/proj && git -c user.name=b -c user.email=b@b -c core.fsmonitor=false log -p | wc -l'],
    ['git grep', 'cd /root/proj && git -c user.name=b -c user.email=b@b -c core.fsmonitor=false grep -l zzz | wc -l'],
  ];

  const img = await boot('sandpie');
  const IMG = { disk: '/root', opfs: '/root/sandpie', diskMigrate: { skip: ['.sandpie-cloudcache', 'sandpie_config.json'] }, ...(process.env.NOSHARE === '1' ? { diskShare: false } : {}) };   // NOSHARE=1: blob reads on Chromium
  await time(img, 'rm -rf /tmp/proj && cp -r /root/proj /tmp/proj', IMG);
  console.log('op'.padEnd(36) + '/tmp (RAM)'.padStart(14) + 'image'.padStart(10) + '   image/tmp');
  for (const [name, sh] of OPS) {
    const a = await time(img, sh.replace(/\/root\/proj/g, '/tmp/proj'), IMG), b = await time(img, sh, IMG);
    console.log(name.padEnd(36) + (a.s.toFixed(2) + ' s').padStart(14) + (b.s.toFixed(2) + ' s').padStart(10) + '   ' + (b.s / Math.max(a.s, 0.001)).toFixed(2) + (a.out !== b.out ? `   (outputs differ: ${a.out} | ${b.out})` : ''));
  }
  const st = await rig.call('run', img, 'cat /proc/walios-disk', 60000, IMG);
  console.log('image stats: ' + st.out.split('\n').filter((l) => /^(shared|blob|blob_reads|blob_help|blob_hits|lazy_reads|lazy_bytes|resident|evicted|load_ms|entries|bytes) /.test(l)).join('; '));
} finally { await rig.close(); }
