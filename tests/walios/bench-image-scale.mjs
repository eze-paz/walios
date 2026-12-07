// The disk image at scale: a large plain-OPFS workspace moves into the image (wali-worker.js
// dskMigrate) and back out (dskExport). Measures the migration's time, storage while both
// copies exist (navigator.storage.estimate), a second kernel's load time, the renderer's memory
// with kernels holding the image, and the export's time. Headless Chromium, a fresh profile.
//   node tests/walios/bench-image-scale.mjs <walios kernel dir> [assets dir]
//   env: SMALL (files, default 20000), SMALL_KB (default 4), BIG (files, default 40), BIG_MB (default 8)
import fs from 'node:fs'; import path from 'node:path'; import { execSync, execFileSync } from 'node:child_process';
import { startRig, repoRoot } from './_rig-img.mjs';

const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const PROD = path.resolve(process.argv[3] || process.env.WALIOS_ASSETS || 'C:/w/bench-ri/prod');
const SMALL = +(process.env.SMALL || 20000), SMALL_KB = +(process.env.SMALL_KB || 4), BIG = +(process.env.BIG || 40), BIG_MB = +(process.env.BIG_MB || 8);
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
// the private memory of this test's headless browser processes (Windows), MB
const browserMB = () => { try {   // (execFileSync: no cmd.exe quoting in between)
  const out = execFileSync('powershell', ['-NoProfile', '-Command', "(Get-Process | Where-Object { $_.Path -like '*ms-playwright*' } | Measure-Object -Property PrivateMemorySize64 -Sum).Sum"]).toString().trim();
  return Math.round(+out / 1048576); } catch (_) { return -1; } };
// JS memory of the page and its workers (kernels), MB: measureUserAgentSpecificMemory (cross-origin isolated pages)
const jsMB = () => rig.page.evaluate(async () => { if (!self.crossOriginIsolated || !performance.measureUserAgentSpecificMemory) return -1; const m = await performance.measureUserAgentSpecificMemory(); return Math.round(m.bytes / 1048576); }).catch(() => -1);
const MB = (b) => (b / 1048576).toFixed(0) + ' MB';
const rig = await startRig({ kernels: { K: KDIR }, route, disk: true });
let kn = 0;
const boot = async () => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope: 'sandpie', base: '/k/K/' }); return id; };
const MIG = { disk: '/root', opfs: '/root/sandpie', diskMigrate: { skip: ['.sandpie-cloudcache', 'sandpie_config.json'] } };
const est = () => rig.page.evaluate(async () => { const e = await navigator.storage.estimate(); return { usage: e.usage, quota: e.quota }; });
try {
  console.log(`seeding ${SMALL} x ${SMALL_KB} KB + ${BIG} x ${BIG_MB} MB = ${MB(SMALL * SMALL_KB * 1024 + BIG * BIG_MB * 1048576)}`);
  let t = Date.now();
  await rig.page.evaluate(async ({ SMALL, SMALL_KB, BIG, BIG_MB }) => {
    const root = await navigator.storage.getDirectory();
    const small = new Uint8Array(SMALL_KB * 1024).fill(97), big = new Uint8Array(BIG_MB * 1048576).fill(98);
    const put = async (d, n, b) => { const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(b); await w.close(); };
    const proj = await root.getDirectoryHandle('proj', { create: true });
    for (let i = 0; i < SMALL; i += 200) {
      const d = await (await proj.getDirectoryHandle('m' + (i / 200 | 0), { create: true })).getDirectoryHandle('src', { create: true });
      await Promise.all(Array.from({ length: Math.min(200, SMALL - i) }, (_, j) => put(d, 'f' + j + '.txt', small)));
    }
    const bd = await root.getDirectoryHandle('data', { create: true });
    for (let i = 0; i < BIG; i++) await put(bd, 'blob' + i + '.bin', big);
  }, { SMALL, SMALL_KB, BIG, BIG_MB });
  const e0 = await est();
  console.log(`seeded in ${((Date.now() - t) / 1000).toFixed(1)} s; storage ${MB(e0.usage)} of ${MB(e0.quota)}; browser ${browserMB()} MB`);
  const A = await boot();
  t = Date.now();
  let r = await rig.call('run', A, 'cat /proc/walios-disk | grep -E "^(bytes|entries|load_ms)"', 30 * 60000, MIG);
  const tm = (Date.now() - t) / 1000;
  const e1 = await est();
  console.log(`migration + first run: ${tm.toFixed(1)} s  (${(r.err.match(/moved into the disk image[^\n]*/) || r.err.match(/too large[^\n]*/) || [r.err.slice(0, 200)])[0]})`);
  console.log('  ' + r.out.trim().split('\n').join(', '));
  console.log(`  storage after: ${MB(e1.usage)} (+${MB(e1.usage - e0.usage)}: the originals stay)  browser ${browserMB()} MB with 1 kernel`);
  const B = await boot();
  t = Date.now();
  r = await rig.call('run', B, 'grep load_ms /proc/walios-disk; find /root -type f | wc -l; du -sm /root/proj | cut -f1', 10 * 60000, MIG);
  console.log(`second kernel: first run ${((Date.now() - t) / 1000).toFixed(1)} s; ${r.out.trim().split('\n').join(', ')}; browser ${browserMB()} MB with 2 kernels`);
  t = Date.now();
  r = await rig.call('run', B, 'grep -rl zzz /root/proj | wc -l', 10 * 60000, MIG);
  console.log(`grep -r over proj/: ${((Date.now() - t) / 1000).toFixed(1)} s`);
  await rig.call('terminate', B);
  // the baseline: a kernel with no image (the OPFS bridge for /root) doing the same walk
  const m0 = browserMB(), P = await boot();
  r = await rig.call('run', P, 'find /root/proj -type f | wc -l', 10 * 60000, { opfs: '/root' });
  console.log(`a kernel without the image (bridge): ${r.out.trim()} files; browser +${browserMB() - m0} MB`);
  await rig.call('terminate', P);
  t = Date.now();
  const x = await rig.call('fsop', A, { op: 'export', skip: MIG.diskMigrate.skip, disk: '/root', opfs: '/root/sandpie' }, 30 * 60000);
  const e2 = await est();
  console.log(`export (rollback): ${((Date.now() - t) / 1000).toFixed(1)} s ${JSON.stringify(x)}; storage after ${MB(e2.usage)}`);
} finally { await rig.close(); }
