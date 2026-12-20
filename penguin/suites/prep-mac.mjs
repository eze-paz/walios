// node suites/prep-mac.mjs (in penguin/, on the PC): what t-suites.mjs needs on the Mac, under bin/t/ (remote.mjs syncs bin/):
// walios's tests/farm drivers (bin/t/wt/), the runtimes of tests/farm/request.json (bin/t/rt/), the farm index (bin/t/farm/), and
// Penguin's kernel folder (bin/t/pkernel/, suites/setup.mjs). Farm files themselves are fetched on the Mac by run.mjs --fetch.
import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
const R = JSON.parse(fs.readFileSync('../tests/farm/request.json', 'utf8')), GH = 'https://github.com/eze-paz/walios/releases/download/';
for (const d of ['bin/t/wt', 'bin/t/rt', 'bin/t/farm', 'bin/t/fuse']) fs.mkdirSync(d, { recursive: true });
for (const f of ['run.mjs', 'harness.html', 'pjdfstest.mjs']) fs.copyFileSync('../tests/farm/' + f, 'bin/t/wt/' + f);
fs.copyFileSync('../kernel/node/node-suite/run-full.sh', 'bin/t/wt/run-full.sh');   // t-suites.mjs node
const get = async (url, to) => { if (fs.existsSync(to)) return; const r = await fetch(url); if (!r.ok) throw new Error(url + ': HTTP ' + r.status); fs.writeFileSync(to, Buffer.from(await r.arrayBuffer())); console.log('got ' + to); };
const idx = JSON.parse(fs.readFileSync('../package-index.json', 'utf8')), cdn = (n) => { const e = idx.files[n]; return e.dropbox || e.cloudflare; };
await get(GH + R.tag + '/index.json', 'bin/t/farm/index.json');
for (const [k, fl] of [['busybox', ['busybox.wasm', 'busybox.links']], ['python', ['python_cxx.wasm', 'python-ext.tar.gz', '_sysconfigdata__linux_x86_64-linux-gnu.py']], ['perl', ['perl.wasm', 'perllib.tar.gz']], ['lua', ['lua.wasm']]])
  for (const f of fl) await get(GH + R[k] + '/' + f, 'bin/t/rt/' + f);
await get(cdn('rootfs.tar.gz'), 'bin/t/rt/rootfs.tar.gz'); await get(cdn('pylib.tar.gz'), 'bin/t/rt/pylib.tar.gz');
for (const f of ['pjdfstest.wasm', 'fuse-passthrough.wasm', 'pjdfstest-tests.tar.gz']) await get(GH + 'fuse-walios-8/' + f, 'bin/t/fuse/' + f);
fs.copyFileSync('../package-index.json', 'bin/t/package-index.json');
execFileSync(process.execPath, ['suites/setup.mjs', 'bin/t/pkernel'], { stdio: 'inherit' });
