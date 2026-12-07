// Where a kernel's memory goes: the browser's private memory (Windows) and the JS memory per
// worker (performance.measureUserAgentSpecificMemory) after each step -- an idle kernel, the
// disk image loaded, a second kernel, a grep over every file, and a bridge kernel for comparison.
// Headless Chromium, a fresh on-disk profile.
//   node tests/walios/bench-image-mem.mjs <walios kernel dir> [assets dir]
//   env: SMALL (files, default 20000), SMALL_KB (default 1)
import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
import { startRig, repoRoot } from './_rig-img.mjs';

const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const PROD = path.resolve(process.argv[3] || process.env.WALIOS_ASSETS || 'C:/w/bench-ri/prod');
const SMALL = +(process.env.SMALL || 20000), SMALL_KB = +(process.env.SMALL_KB || 1);
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
// private memory of THIS run's browser processes only (Windows): every ms-playwright process
// that did not exist before launch (other headless runs on the PC are left out), MB
const pwProcs = () => { try { const out = execFileSync('powershell', ['-NoProfile', '-Command', "Get-Process | Where-Object { $_.Path -like '*ms-playwright*' } | ForEach-Object { \"$($_.Id) $($_.PrivateMemorySize64)\" }"]).toString();
  return out.trim().split(/\s*\n/).filter(Boolean).map((l) => l.trim().split(' ').map(Number)); } catch (_) { return []; } };
const before = new Set(pwProcs().map(([id]) => id));
const browserMB = () => Math.round(pwProcs().filter(([id]) => !before.has(id)).reduce((a, [, b]) => a + b, 0) / 1048576);
const rig = await startRig({ kernels: { K: KDIR }, route, disk: true });
// JS memory by worker script (kernel, process workers, page, shared), MB
const jsBy = () => rig.page.evaluate(async () => {
  if (!self.crossOriginIsolated || !performance.measureUserAgentSpecificMemory) return { note: 'no measureUserAgentSpecificMemory' };
  const m = await performance.measureUserAgentSpecificMemory(); const by = {};
  for (const b of m.breakdown) {
    const a = (b.attribution && b.attribution[0]) || {}; const u = a.url ? a.url.replace(/^.*\//, '').replace(/\?.*$/, '') : '(shared)';
    const key = u + (a.scope ? ' ' + a.scope.replace('GlobalScope', '') : '') + ' ' + (b.types || []).join('+');
    by[key] = (by[key] || 0) + b.bytes; }
  const out = { total: Math.round(m.bytes / 1048576) };
  for (const [k, v] of Object.entries(by)) if (v > 512 * 1024) out[k] = +(v / 1048576).toFixed(1);
  return out; }).catch((e) => ({ err: String(e).slice(0, 200) }));
let kn = 0, prev = 0;
const boot = async () => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope: 'sandpie', base: '/k/K/' }); return id; };
const MIG = { disk: '/root', opfs: '/root/sandpie', diskMigrate: { skip: ['.sandpie-cloudcache', 'sandpie_config.json'] } };
const step = async (name) => { await new Promise((r) => setTimeout(r, 1500)); const b = browserMB(), j = await jsBy();
  console.log(`${name.padEnd(34)} browser ${String(b).padStart(5)} MB (+${b - prev})  js ${JSON.stringify(j)}`); prev = b; };
try {
  await rig.page.evaluate(async ({ SMALL, SMALL_KB }) => {
    const root = await navigator.storage.getDirectory(); const small = new Uint8Array(SMALL_KB * 1024).fill(97);
    const put = async (d, n, b) => { const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(b); await w.close(); };
    const proj = await root.getDirectoryHandle('proj', { create: true });
    for (let i = 0; i < SMALL; i += 200) {
      const d = await (await proj.getDirectoryHandle('m' + (i / 200 | 0), { create: true })).getDirectoryHandle('src', { create: true });
      await Promise.all(Array.from({ length: Math.min(200, SMALL - i) }, (_, j) => put(d, 'f' + j + '.txt', small))); }
  }, { SMALL, SMALL_KB });
  await step(`page, ${SMALL} files seeded`);
  const A = await boot(); await rig.call('run', A, 'true', 60000, {}); await step('kernel A idle (ran true, no image)');
  let r = await rig.call('run', A, 'grep entries /proc/walios-disk', 30 * 60000, MIG); await step('A: image migrated + loaded (' + r.out.trim() + ')');
  const B = await boot(); await rig.call('run', B, 'true', 60000, {}); await step('kernel B idle');
  await rig.call('run', B, 'true', 10 * 60000, MIG); await step('B: image loaded');
  await rig.call('run', B, 'grep -rl zzz /root/proj | wc -l', 10 * 60000, MIG); await step('B: grep -r over every file');
  await rig.call('run', B, 'true', 60000, MIG); await step('B: idle again');
  await new Promise((r) => setTimeout(r, 22000)); await step('A + B after 22 s idle');
  r = await rig.call('run', B, 'grep pool_ /proc/walios-disk', 60000, MIG); console.log('  B ' + r.out.trim().split('\n').join(', '));
  let t0 = Date.now(); await rig.call('run', B, 'true', 60000, MIG); console.log('  B next command after the trim: ' + (Date.now() - t0) + ' ms');
  t0 = Date.now(); await rig.call('run', B, 'true', 60000, MIG); console.log('  B the one after: ' + (Date.now() - t0) + ' ms');
  const C = await boot(); await rig.call('run', C, 'find /root/proj -type f | wc -l', 10 * 60000, { opfs: '/root' }); await step('kernel C: bridge find (no image)');
  await rig.call('run', C, 'grep -rl zzz /root/proj | wc -l', 10 * 60000, { opfs: '/root' }); await step('C: bridge grep -r');
} finally { await rig.close(); }
