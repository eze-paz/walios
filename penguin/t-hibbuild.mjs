// node t-hibbuild.mjs [in] [out]: builds the hibernation kernel on the Mac (hib/build.sh needs Binaryen, which is there) through the queue.
// PULL=<out> brings it back: PULL=vmlinux-hib.wasm node t-hibbuild.mjs host/vmlinux.wasm vmlinux-hib.wasm, then move it to bin/.
import './queue.mjs';
import { execFileSync } from 'node:child_process'; import fs from 'node:fs';
const [inp = 'host/vmlinux.wasm', out = 'vmlinux-hib.wasm'] = process.argv.slice(2);
execFileSync('bash', ['hib/build.sh', inp, out, 'hib/funcs.txt'], { stdio: 'inherit' }); console.log('built ' + out + ' ' + fs.statSync(out).size + ' bytes'); process.exit(0);
