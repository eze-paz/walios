// scratch: idle memory with a lazy rootfs (SMALL initramfs + packages on demand)
import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
process.env.HOOK = './t-mem-fs.mjs'; process.env.SMALL = '1'; process.env.STATS = '1'; process.env.TMO = '160'; process.env.OUT = '2500';
process.env.FILES = 'bin/python_cxx.wasm=usr/bin/python3';
process.env.FS = JSON.stringify([{ kind: 'packages', tag: 'packages', base: '/bin/', convert: true, list: { pylib: 'pylib.tar.gz', 'walios-extras': 'walios-extras.tar.gz', 'walios-numpy': 'walios-numpy.tar.gz' } }, { kind: 'disk', file: 'penguin.disk' }]);
execFileSync(process.execPath, ['-r', './pw-159.cjs', 'run-chrome.mjs', 'linux', fs.readFileSync('t-idle-lazy.sh', 'utf8'), '4'], { stdio: 'inherit' });
