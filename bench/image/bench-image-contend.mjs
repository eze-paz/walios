// Reads while another kernel keeps writing: kernel B reads 5,000 files (cat, grep) alone, then while
// kernel A appends to a file every 0.2 s (A's passes take the image's lock, so B reads by blob
// reads when it has no shared handles). Headless, on-disk profile.
//   node bench/image/bench-image-contend.mjs <walios kernel dir> [assets dir]   env: N (5000), NOSHARE=1, RIG_BROWSER
import fs from 'node:fs'; import path from 'node:path';
import { startRig, repoRoot } from '../../tests/lib/_rig-img.mjs';

const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const PROD = path.resolve(process.argv[3] || process.env.WALIOS_ASSETS || 'C:/w/bench-ri/prod-img');
const N = +(process.env.N || 5000);
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const rig = await startRig({ kernels: { K: KDIR }, route, disk: true });
let kn = 0;
const boot = async () => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope: 'app', base: '/k/K/' }); return id; };
const IMG = { disk: '/root', opfs: '/root/app', ...(process.env.NOSHARE === '1' ? { diskShare: false } : {}) };
const time = async (id, sh) => { const t = Date.now(); const r = await rig.call('run', id, sh, 20 * 60000, IMG); return { s: (Date.now() - t) / 1000, out: r.out.trim().slice(0, 60) }; };
const stat = async (id) => { const r = await rig.call('run', id, 'cat /proc/walios-disk', 60000, IMG); const m = {}; for (const l of r.out.split('\n')) { const i = l.indexOf(' '); if (i > 0) m[l.slice(0, i)] = l.slice(i + 1); } return m; };
try {
  const A = await boot(), B = await boot();
  await time(A, `mkdir -p /root/cp && cd /root/cp && for d in $(seq 0 $((${N} / 100 - 1))); do mkdir -p m$d; for i in $(seq 0 99); do head -c 4096 /dev/zero | tr '\\0' a > m$d/f$i; done; done; echo ok`);
  await time(B, 'true'); await time(B, 'cat /root/cp/m0/f0 > /dev/null');
  const OPS = [['cat all', 'find /root/cp -type f -exec cat {} + | wc -c'], ['grep -r', 'grep -rl zzz /root/cp | wc -l'], ['cat all again', 'find /root/cp -type f -exec cat {} + | wc -c']];
  const s0 = await stat(B);
  console.log(`${N} files x 4 KB; shared ${s0.shared} blob ${s0.blob}`);
  console.log('op'.padEnd(20) + 'B alone'.padStart(10) + 'A writing'.padStart(12));
  const res = [];
  for (const [name, sh] of OPS) res.push([name, await time(B, sh)]);
  let stop = false;
  const writer = (async () => { while (!stop) await time(A, 'for i in $(seq 10); do echo x >> /root/cp/log; sleep 0.2; done'); })();
  await new Promise((r) => setTimeout(r, 1500));
  const before = await stat(B);
  for (let i = 0; i < OPS.length; i++) { const b = await time(B, OPS[i][1]); console.log(OPS[i][0].padEnd(20) + (res[i][1].s.toFixed(2) + ' s').padStart(10) + (b.s.toFixed(2) + ' s').padStart(12) + (b.out !== res[i][1].out ? `  (outputs differ: ${res[i][1].out} | ${b.out})` : '')); }
  const after = await stat(B);
  stop = true; await writer;
  console.log(`B while A wrote: blob_reads ${+after.blob_reads - +before.blob_reads}, blob_help ${+after.blob_help - +before.blob_help}, blob_hits ${+after.blob_hits - +before.blob_hits}, lazy_reads ${+after.lazy_reads - +before.lazy_reads}, handoffs ${+after.handoffs - +before.handoffs}; resident ${after.resident}`);
} finally { await rig.close(); }
