// node kernel/build.mjs: the machine's start files in kernel/dist/ -- init.cpio (busybox, pengd, the guest scripts, /init) and pengd.wasm.
// Programs are converted for the shared memory (rootfs.mjs convert(), BLOCKS). PLUGS=a.mjs,b.mjs: modules whose `guest` export
// ({ files: [{path, data|link|dir}], init: 'shell lines' }) goes into the image too.
import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
process.env.BLOCKS ||= '4095';
const here = new URL('.', import.meta.url), at = (p) => new URL(p, here);
const { rootfs, convert } = await import('../rootfs.mjs');
fs.mkdirSync(at('dist'), { recursive: true });
const src = at('pengd.c'), wasm = at('dist/pengd.wasm');
if (!fs.existsSync(wasm) || process.env.PENGD)   // PENGD=1: compile pengd.c again (needs bin/clang.wasm and the sysroots: t-sys-cc.mjs)
  execFileSync(process.execPath, ['--no-warnings', new URL('../t-sys-cc.mjs', here).pathname.replace(/^\/(\w:)/, '$1'), 'kernel/pengd.c', 'kernel/dist/pengd.wasm'], { cwd: new URL('..', here), stdio: 'inherit' });
const plugs = []; for (const p of (process.env.PLUGS || '').split(',').filter(Boolean)) plugs.push((await import(new URL(p, 'file:///' + process.cwd().replace(/\\/g, '/') + '/'))).guest || {});
export const INIT = [
  'mkdir -p /run && mount -t tmpfs run /run && mkdir -p /run/pg/base /run/pg/s && mount --bind / /run/pg/base',
  'echo 1 > /proc/sys/kernel/printk 2>/dev/null',
  ...plugs.map((g) => g.init || ''),
  'exec /sbin/pengd /dev/hvc1',
].join('\n');
const img = rootfs(INIT, [
  { path: 'sbin/pengd', data: convert(fs.readFileSync(wasm)) },
  { path: 'usr/lib/penguin', dir: true },
  { path: 'usr/lib/penguin/session.sh', data: fs.readFileSync(at('guest/session.sh')) },
  ...plugs.flatMap((g) => g.files || []),
]);
fs.writeFileSync(at('dist/init.cpio'), img); console.log('kernel/dist/init.cpio', img.length);
