// Memory of a kernel that mounts the disk image, as on the Android app (no cross-origin
// isolation: no SharedArrayBuffer, so no blob reads). A workspace moves into the image once
// (shared handles), then one kernel at a time mounts it:
//   shared   -- the normal Chromium path: contents read on demand from shared handles
//   fallback -- shared handles never tried (diskShare:false) -> the no-shared-handles path
//   held     -- another worker holds an EXCLUSIVE handle on the image for HOLD ms (default 1500)
//               while the kernel mounts, as a kernel that is still on exclusive handles (or one
//               still closing after a reload) does: the shared open is refused
// and the browser's private memory is read before and after each mount. Headless Chromium.
//   node tests/walios/bench-image-fallback.mjs [kernel dir]
//   env: SMALL (files, default 3000), SMALL_KB (default 16), BIG (files, default 6), BIG_MB (default 8)
import path from 'node:path'; import { execFileSync } from 'node:child_process';
import { startRig, repoRoot } from './_rig-img.mjs';

const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const SMALL = +(process.env.SMALL || 3000), SMALL_KB = +(process.env.SMALL_KB || 16), BIG = +(process.env.BIG || 6), BIG_MB = +(process.env.BIG_MB || 8);
const browserMB = () => { try {
  const out = execFileSync('powershell', ['-NoProfile', '-Command', "(Get-Process | Where-Object { $_.Path -like '*ms-playwright*' } | Measure-Object -Property PrivateMemorySize64 -Sum).Sum"]).toString().trim();
  return Math.round(+out / 1048576); } catch (_) { return -1; } };
const settle = () => new Promise((r) => setTimeout(r, 1500));
const rig = await startRig({ kernels: { K: KDIR }, disk: true, nocoi: true, args: ['--js-flags=--experimental-wasm-jspi', '--enable-features=WebAssemblyJSPI'] });
let kn = 0;
const boot = async () => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope: 'sandpie', base: '/k/K/' }); return id; };
const MIG = { disk: '/root', opfs: '/root/sandpie', diskMigrate: { skip: ['.sandpie-cloudcache', 'sandpie_config.json'] } };
const total = SMALL * SMALL_KB * 1024 + BIG * BIG_MB * 1048576;
try {
  console.log(`workspace: ${SMALL} x ${SMALL_KB} KB + ${BIG} x ${BIG_MB} MB = ${(total / 1048576).toFixed(0)} MB, ${SMALL + BIG} files; coi=${await rig.page.evaluate(() => self.crossOriginIsolated)}`);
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
  const A = await boot();
  let t = Date.now();
  let r = await rig.call('run', A, 'grep -E "^(entries|bytes)" /proc/walios-disk', 10 * 60000, MIG);
  console.log(`migration: ${((Date.now() - t) / 1000).toFixed(1)} s; ${r.out.trim().split('\n').join(', ')} ${(r.err.match(/too large[^\n]*|RAM[^\n]*/) || [''])[0]}`);
  await rig.call('terminate', A); await settle();
  const HOLD = +(process.env.HOLD || 1500), ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
  for (const [name, extra] of [['shared', {}], ['fallback', { diskShare: false }], ['held', {}]]) {
    if (ONLY && !ONLY.includes(name)) continue;
    const m0 = browserMB();
    if (name === 'held') await rig.page.evaluate((HOLD) => new Promise((ok, fail) => {
      const src = `(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('.walios-image');
        const names = []; for (const n of ['a.img', 'b.img']) { try { if ((await (await d.getFileHandle(n)).getFile()).size) names.push(n); } catch (_) {} }
        const hs = []; for (const n of names) hs.push(await (await d.getFileHandle(n)).createSyncAccessHandle());
        postMessage('held ' + names.join(',')); setTimeout(() => { for (const h of hs) h.close(); postMessage('released'); }, ${HOLD}); })().catch((e) => postMessage('ERR ' + e));`;
      const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      w.onmessage = (e) => { if (String(e.data).startsWith('ERR')) fail(new Error(e.data)); else if (String(e.data).startsWith('held')) ok(e.data); };
    }), HOLD).then((m) => console.log('  ' + m + ' for ' + HOLD + ' ms'));
    const K = await boot();
    t = Date.now();
    r = await rig.call('run', K, 'grep -E "^(shared|resident|load_ms)" /proc/walios-disk; cat /root/proj/m0/src/f0.txt | wc -c', 10 * 60000, { ...MIG, ...extra });
    await settle();
    const m1 = browserMB();
    console.log(`${name}: mount + run ${((Date.now() - t) / 1000).toFixed(1)} s, browser ${m0} -> ${m1} MB (+${m1 - m0} MB); code ${r.code}; ${r.out.trim().split('\n').join(', ')} ${r.err.trim().split('\n').filter((l) => /disk|EAGAIN/.test(l)).slice(0, 3).join(' | ')}`);
    await rig.call('terminate', K); await settle();
  }
} finally { await rig.close(); }
