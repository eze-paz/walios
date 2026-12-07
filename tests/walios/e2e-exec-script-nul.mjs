// execve of scripts and binaries, both engines:
//  - a file that starts with '#!' runs its interpreter, whatever bytes follow. walios used to
//    reject any file with a NUL in its first 256 bytes BEFORE looking for '#!', so a git
//    fsmonitor hook whose body holds a NUL failed with "hook: applet not found" (exit 127).
//  - a file that is neither a script nor wasm (an ELF, random bytes) is ENOEXEC (8), as on Linux.
//    It used to be handed to busybox ("bin: applet not found"). busybox ash, like on Linux,
//    then runs it as a shell script (its own ENOEXEC fallback); python raises OSError(8).
//  - unchanged: an executable text file without '#!' still runs through sh; a file without
//    an execute bit is still EACCES (126 from the shell).
// Headless (lib-kernel-rig). KERNEL_DIR=<walios kernel/> tests that kernel.
// WALIOS_ASSETS=<dir>: serve walios/ from there instead of this checkout's walios/.
// Run: node tests/walios/e2e-exec-script-nul.mjs
import fs from 'node:fs'; import path from 'node:path';
import { startRig, checker } from './lib-kernel-rig.mjs';

const C = checker();
const A = process.env.WALIOS_ASSETS;
const route = A ? (rel, req, res, h) => {
  if (!rel.startsWith('walios/')) return false;
  const name = rel.slice(7);
  if (process.env.KERNEL_DIR && /^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(name)) return false;
  const f = path.join(A, name);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true;
} : undefined;
const clean = (s) => String(s || '').replace(/\[host\][^\n]*\n/g, '');

const SETUP = String.raw`printf '#!/bin/sh\necho script-ran\n#\000\n' > /tmp/nul.sh
printf 'echo plain-ran\n' > /tmp/plain
printf 'x\000\001garbage' > /tmp/bin
printf '\177ELF\002\001\001\000\000\000' > /tmp/elf
printf 'echo no\n' > /tmp/noexec
chmod +x /tmp/nul.sh /tmp/plain /tmp/bin /tmp/elf; echo ready`;
const PY = `python3 -c "
import subprocess
for p in ['/tmp/bin', '/tmp/elf', '/tmp/nul.sh', '/tmp/nope']:
    try: subprocess.run([p], capture_output=True); print(p, 'ran')
    except OSError as e: print(p, 'errno', e.errno)
"`;

for (const nocoi of [false, true]) {
  const tag = nocoi ? '[in-process]' : '[worker]';
  const rig = await startRig({ nocoi, route });
  const run = (c) => rig.call('run', 'k', c, 120000);
  try {
    await rig.call('boot', 'k', {});
    let r = await run(SETUP);
    C.check(`${tag} setup`, r.out.includes('ready'), r.out + r.err);
    r = await run('/tmp/nul.sh');
    C.check(`${tag} a '#!' script with a NUL byte in its body runs`, r.code === 0 && r.out === 'script-ran\n', JSON.stringify(r));
    r = await run('/tmp/plain');
    C.check(`${tag} an executable text file without '#!' still runs through sh`, r.code === 0 && r.out === 'plain-ran\n', JSON.stringify(r));
    r = await run(PY);
    C.check(`${tag} execve of a binary is ENOEXEC (8); the script runs; a missing file is ENOENT (2)`,
      r.out === '/tmp/bin errno 8\n/tmp/elf errno 8\n/tmp/nul.sh ran\n/tmp/nope errno 2\n', JSON.stringify(r));
    r = await run('/tmp/bin; echo rc=$?');
    C.check(`${tag} the shell is not handed "applet not found" for a binary`, !/applet not found/.test(clean(r.err)), JSON.stringify(r));
    r = await run('/tmp/noexec; echo rc=$?');
    C.check(`${tag} a file without an execute bit is still EACCES (126)`, /rc=126/.test(r.out), JSON.stringify(r));
  } finally { await rig.close(); }
}
console.log(`\n${C.passed} passed, ${C.failed} failed`);
process.exit(C.failed ? 1 : 0);
