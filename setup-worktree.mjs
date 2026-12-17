// node setup-worktree.mjs: copies what git ignores (kernel package, programs, esbuild) from the main folder into this worktree and builds host/.
import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const main = path.dirname(path.resolve(execFileSync('git', ['rev-parse', '--git-common-dir']).toString().trim()));
if (path.resolve('.') === main) console.log('this is the main folder'); else for (const d of ['vendor/low', 'bin', 'tools/node_modules']) { fs.mkdirSync(path.dirname(d), { recursive: true }); fs.cpSync(path.join(main, d), d, { recursive: true }); console.log('copied ' + d); }
execFileSync('node', ['to-block.mjs', 'bin/busybox.wasm', 'bin/busybox.blk.wasm'], { stdio: 'inherit' });
execFileSync('node', ['patch-host.mjs'], { stdio: 'inherit' });
