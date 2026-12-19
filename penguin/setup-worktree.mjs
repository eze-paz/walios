// node setup-worktree.mjs (in penguin/): gets what git ignores and builds host/.
// The kernel package (vmlinux.wasm and its host library, built by kernel-build/ on GitHub Actions) comes from walios's
// Dropbox through kernel-build/kernel.json into vendor/low/static/: KERNEL=penguin (default, with inotify and System V IPC)
// or KERNEL=stock (low.land's kernel rebuilt). Programs and esbuild (bin/, tools/node_modules) are copied from $PENGUIN_ASSETS,
// by default the old spike folder AI_Projects/walios-linux-spike.
import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { fetchOne } from './fetch-bin.mjs'; import { untar } from './tar.mjs';
const main = path.resolve(process.env.PENGUIN_ASSETS || path.join(path.dirname(path.resolve(execFileSync('git', ['rev-parse', '--git-common-dir']).toString().trim())), '..', 'walios-linux-spike'));
if (path.resolve('.') === main) console.log('this is the main folder'); else for (const d of ['bin', 'tools/node_modules']) { fs.mkdirSync(path.dirname(d), { recursive: true }); fs.cpSync(path.join(main, d), d, { recursive: true }); console.log('copied ' + d); }
const k = await fetchOne('kernel' + (process.env.KERNEL ? ':' + process.env.KERNEL : ''));
fs.rmSync('vendor/low/static', { recursive: true, force: true });
if (k) for (const e of untar(fileURLToPath(k), 'vendor/low/')) if (e.dir) fs.mkdirSync(e.path, { recursive: true }); else { fs.mkdirSync(path.dirname(e.path), { recursive: true }); fs.writeFileSync(e.path, e.data); }
else { console.log('kernel-build/kernel.json has no kernel ' + (process.env.KERNEL || 'penguin') + ' yet: using the low.land copy in ' + main); fs.cpSync(path.join(main, 'vendor/low/static'), 'vendor/low/static', { recursive: true }); }
console.log('kernel ' + fs.readdirSync('vendor/low/static')[0]);
execFileSync('node', ['to-block.mjs', 'bin/busybox.wasm', 'bin/busybox.blk.wasm'], { stdio: 'inherit' });
execFileSync('node', ['patch-host.mjs'], { stdio: 'inherit' });
