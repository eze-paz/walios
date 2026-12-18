// node setup-worktree.mjs (in penguin/): copies what git ignores (kernel package, programs, esbuild) from $PENGUIN_ASSETS, by default the
// old spike folder AI_Projects/walios-linux-spike, into this folder and builds host/. Later the kernel comes from walios's package server.
import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const main = path.resolve(process.env.PENGUIN_ASSETS || path.join(path.dirname(path.resolve(execFileSync('git', ['rev-parse', '--git-common-dir']).toString().trim())), '..', 'walios-linux-spike'));
if (path.resolve('.') === main) console.log('this is the main folder'); else for (const d of ['vendor/low', 'bin', 'tools/node_modules']) { fs.mkdirSync(path.dirname(d), { recursive: true }); fs.cpSync(path.join(main, d), d, { recursive: true }); console.log('copied ' + d); }
execFileSync('node', ['to-block.mjs', 'bin/busybox.wasm', 'bin/busybox.blk.wasm'], { stdio: 'inherit' });
execFileSync('node', ['patch-host.mjs'], { stdio: 'inherit' });
