// node suites/setup.mjs <out dir>   (in penguin/, on a GitHub runner or any machine without the spike folder)
// Penguin's kernel/ as walios's tests serve walios's kernel/: one folder whose root holds wali-worker.js (Penguin's swap-in),
// machine.js and its neighbours, dist/init.cpio, host/ (the kernel package, patched), Penguin's top-level modules the plugs import,
// and walios's opfs-worker.js and wisp-worker.js. Paths like '../host/dist/x.js' from the root resolve to the root, so the layout
// works unchanged. Then `node tests/farm/run.mjs --kernel <out dir>` (or pjdfstest.mjs) runs walios's suite on Penguin.
// Steps: the kernel package from kernel-build/kernel.json (Dropbox), busybox from walios's index, host/ (patch-host.mjs),
// kernel/dist/init.cpio (kernel/build.mjs, which compiles pengd.c when kernel/dist/pengd.wasm is missing).
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { fetchOne } from '../fetch-bin.mjs'; import { untar } from '../tar.mjs';
const OUT = path.resolve(process.argv[2] || 'bin/t/pkernel'), run = (...a) => execFileSync(process.execPath, a, { stdio: 'inherit' });
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
// KERNEL_URL=<a penguin-kernel-penguin.tar.gz, e.g. a penguin-kernel release asset>: that kernel instead of kernel.json's (a kernel not on Dropbox yet)
const KURL = process.env.KERNEL_URL || undefined, KTAR = 'bin/kernel-url.tar.gz';
if (KURL) { const r = await fetch(KURL); if (!r.ok) throw new Error(KURL + ': HTTP ' + r.status); fs.mkdirSync('bin', { recursive: true }); fs.writeFileSync(KTAR, Buffer.from(await r.arrayBuffer())); }
if (!fs.existsSync('host/dist/index.js') || process.env.FRESH || KURL) {
  const k = KURL ? new URL(KTAR, 'file:///' + process.cwd().replace(/\\/g, '/') + '/') : await fetchOne('kernel' + (process.env.KERNEL ? ':' + process.env.KERNEL : '')); if (!k) throw new Error('kernel-build/kernel.json has no kernel');
  fs.rmSync('vendor/low/static', { recursive: true, force: true });
  for (const e of untar(fileURLToPath(k), 'vendor/low/')) if (e.dir) fs.mkdirSync(e.path, { recursive: true }); else { fs.mkdirSync(path.dirname(e.path), { recursive: true }); fs.writeFileSync(e.path, e.data); }
  await fetchOne('busybox.wasm'); run('to-block.mjs', 'bin/busybox.wasm', 'bin/busybox.blk.wasm');
  // BINARYEN=<its bin folder>: the hibernation kernel, made from this kernel (without it hibernation is off)
  if (process.env.BINARYEN) execFileSync('bash', ['hib/build.sh', 'vendor/low/static/' + fs.readdirSync('vendor/low/static')[0] + '/vmlinux.wasm', 'bin/vmlinux-hib.wasm', 'hib/funcs.txt'], { stdio: 'inherit', env: { ...process.env, BIN: process.env.BINARYEN, NODE: process.execPath } });
  run('patch-host.mjs');
}
// pengd.wasm is built here from kernel/pengd.c with walios's clang.wasm and sysroot (t-sys-cc.mjs), all from walios's index
if (!fs.existsSync('kernel/dist/pengd.wasm')) for (const n of ['clang.wasm', 'llvm-resources.tar.gz', 'wali-sysroot.tar.gz', 'wali32-sysroot.tar.gz']) await fetchOne(n);
run('kernel/build.mjs');
console.log('pengd.wasm sha256 ' + sha('kernel/dist/pengd.wasm'));
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync('.')) if (/\.(m?js)$/.test(f) && !/^t-/.test(f)) fs.copyFileSync(f, path.join(OUT, f));
for (const f of fs.readdirSync('kernel')) if (/\.js$/.test(f)) fs.copyFileSync('kernel/' + f, path.join(OUT, f));
fs.cpSync('kernel/dist', path.join(OUT, 'dist'), { recursive: true }); fs.cpSync('host', path.join(OUT, 'host'), { recursive: true });
for (const f of ['opfs-worker.js', 'wisp-worker.js']) fs.copyFileSync('../kernel/' + f, path.join(OUT, f));
// walios's node (./node/node-stub.wasm in walios's manifest, relative to the kernel worker's url) and its JavaScript
fs.cpSync('../kernel/node', path.join(OUT, 'node'), { recursive: true, filter: (f) => !/[\\/]node-suite$/.test(f) });
// a page module named .mjs: walios's test servers (and many others) know only .js as JavaScript, and a module worker refuses any other
// type, so the copy is X.js and the imports name it so (pkg-worker.js imports to-passive.mjs)
for (const f of fs.readdirSync(OUT)) if (/\.m?js$/.test(f)) { const p = path.join(OUT, f), s = fs.readFileSync(p, 'utf8');
  const t = s.replace(/(['"]\.\/[\w.-]+)\.mjs(['"])/g, (m, a, b) => fs.existsSync(path.join(OUT, a.slice(3) + '.mjs')) ? a + '.js' + b : m);
  if (t !== s) fs.writeFileSync(p, t); }
for (const f of fs.readdirSync(OUT)) if (/\.mjs$/.test(f) && !fs.existsSync(path.join(OUT, f.replace(/\.mjs$/, '.js')))) fs.copyFileSync(path.join(OUT, f), path.join(OUT, f.replace(/\.mjs$/, '.js')));
console.log('Penguin kernel folder: ' + OUT + ' (' + fs.readdirSync(OUT).length + ' entries, kernel ' + fs.readdirSync('vendor/low/static')[0] + ')');
