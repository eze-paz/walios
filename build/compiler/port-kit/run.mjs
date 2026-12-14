// port test rig (port-test.yml): `port <pkg>` inside the real walios kernel, in headless
// Chromium, with everything it needs mounted the way `apk add` would (no network here: the
// package's source release and its pure-Python build requirements are passed in as files,
// through PORT_SDIST_DIR and PORT_PIP_ARGS). No host either, so `port` builds and
// installs but cannot keep the result; keeping it is the host's job.
//
//   node build/compiler/port-kit/run.mjs --rt <dir> --kernel <dir> --work <dir> [--case coolprop] [--minutes 120]
//
// <work>: port-kit.tar.gz, cmake.pkg.tar.gz, samurai.wasm, cython.mod.tar.gz, sdist/, wheels/
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const RT = path.resolve(arg('rt')), KERNEL = path.resolve(arg('kernel')), WORK = path.resolve(arg('work'));
const CASE = arg('case', 'coolprop'), MINUTES = +arg('minutes', '120');
const BIN = path.join(HERE, '../../../kernel/bin');
const LINKS = fs.readFileSync(path.join(RT, 'busybox.links'), 'utf8').split(/\s+/).filter((l) => l.startsWith('/'));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.gz': 'application/gzip' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const file = u === '/' || u === '/harness.html' ? path.join(HERE, '../../../tests/farm/harness.html')
    : u.startsWith('/rt/') ? path.join(RT, u.slice(4)) : u.startsWith('/w/') ? path.join(WORK, u.slice(3)) : path.join(KERNEL, u.slice(1));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' });
  fs.createReadStream(file).pipe(res);
});
// --net: real network for the guest through the repo's WISP relay (network/wisp.js, which reads
// its settings from the environment): `port` then downloads from PyPI and the build's own fetches (cmake
// FetchContent, git) go out as they do in the app. Without it the rig is offline.
const NET = process.argv.includes('--net');
if (NET) {
  Object.assign(process.env, { WISP_ENABLED: '1', WISP_ALLOW_HOSTS: '*', WISP_ALLOW_PORTS: '*' });
  createRequire(import.meta.url)('../../../network/wisp.js').attachWisp(server, { log() {}, warn: console.warn, error: console.error });
}
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const NL = '\n', enc = (s) => Buffer.from(s);
const blobs = {};
for (const n of ['cc', 'ar', 'ranlib', 'ld', 'nm', 'strip', 'objdump', 'pip', 'port']) blobs['/usr/bin/' + n] = fs.readFileSync(path.join(BIN, n));
blobs['/usr/bin/pip3'] = blobs['/usr/bin/pip'];
// git and TLS trust as hosts seed them (walios-backend.js tlsEnv + /etc/gitconfig)
blobs['/etc/ssl/certs/ca-certificates.crt'] = fs.readFileSync(path.join(WORK, 'ca-certificates.crt'));
blobs['/etc/gitconfig'] = enc(`[safe]
	directory = *
[http]
	sslCAInfo = /etc/ssl/certs/ca-certificates.crt
	extraHeader = Connection: close
[core]
	pager = cat
	editor = true
[user]
	name = walios
	email = walios@walios.invalid
[init]
	defaultBranch = main
	templateDir = /usr/share/git-core/templates
[advice]
	detachedHead = false
`);
blobs['/usr/share/git-core/templates/.keep'] = enc('');
// the files the rig gives `port` instead of the network
const ls = (d) => fs.existsSync(path.join(WORK, d)) ? fs.readdirSync(path.join(WORK, d)) : [];
for (const d of ['sdist', 'wheels']) for (const f of ls(d)) blobs[`/w/${d}/${f}`] = fs.readFileSync(path.join(WORK, d, f));
blobs['/h/cptest.py'] = enc(`import time
t = time.time()
import CoolProp.CoolProp as CP
print("__import %.2f s" % (time.time() - t), CP.__file__)
t = time.time()
r = [CP.PropsSI('D', 'T', 300, 'P', 101325, 'Water'), CP.PropsSI('H', 'T', 300, 'Q', 1, 'R134a'), CP.PropsSI('S', 'T', 250, 'P', 2e6, 'CO2')]
print("__results", ["%.6g" % x for x in r], "%.2f s" % (time.time() - t))
`);
const CASES = {
  probe: 'cmake --version | head -1; samu --version; python3 -c "import Cython; print(\'cython\', Cython.__version__)"; ls /opt/port/kit/bin; echo __ok',
  hello: [
    'mkdir -p /h/hello && cd /h/hello',
    'printf "#include <Python.h>\\nstatic PyObject *hi(PyObject *s, PyObject *a) { return PyLong_FromLong(42); }\\nstatic PyMethodDef M[] = {{\\"hi\\", hi, METH_NOARGS, \\"\\"}, {0}};\\nstatic struct PyModuleDef D = {PyModuleDef_HEAD_INIT, \\"hello\\", 0, -1, M};\\nPyMODINIT_FUNC PyInit_hello(void) { return PyModule_Create(&D); }\\n" > hello.c',
    'SUF=$(python3 -c "import sysconfig; print(sysconfig.get_config_var(\'EXT_SUFFIX\'))")',
    'WALI_SIDE=/opt/port/kit/python-exports.txt /opt/port/kit/bin/wali-cc -O2 -I/opt/port/kit/sysroot/include/python3.14 -shared hello.c -o hello$SUF',
    'PYTHONPATH=/h/hello:$PYTHONPATH python3 -c "import hello; print(\'__ok\', hello.hi())"'].join(' && '),
  coolprop: 'port coolprop && cd /tmp && python3 /h/cptest.py && echo __ok',
};
const ENV = { HOME: '/root', PATH: '/usr/local/bin:/bin:/usr/bin:/py/bin', TERM: 'dumb', LC_ALL: 'C.UTF-8', NO_COLOR: '1',
  PYTHONHOME: '/py', PYTHONPATH: '/site-packages/_shims:/py/Lib:/ext:/site-packages', PYTHONDONTWRITEBYTECODE: '1',
  SSL_CERT_FILE: '/etc/ssl/certs/ca-certificates.crt', CURL_CA_BUNDLE: '/etc/ssl/certs/ca-certificates.crt',
  GIT_CONFIG_GLOBAL: '/etc/gitconfig', GIT_TERMINAL_PROMPT: '0', GIT_EXEC_PATH: '/usr/libexec/git-core',
  PORT_NOHOST: '1', // the rig has no host: an unanswered hostcall read blocks
  ...(NET ? {} : { PORT_SDIST_DIR: '/w/sdist', PORT_PIP_ARGS: '--no-index --find-links /w/wheels' }) };
// pip itself: the rig's python has no network for ensurepip's extras, so pip runs from its wheel
const PIPWHL = ls('wheels').find((x) => /^pip-.*.whl$/.test(x));
if (PIPWHL) ENV.PYTHONPATH += ':/w/wheels/' + PIPWHL;
const CL = '/rt/clang.wasm';
const blobUrls = () => {
  const d = path.join(WORK, 'blobs'); fs.mkdirSync(d, { recursive: true }); const o = {};
  for (const [k, v] of Object.entries(blobs)) { const f = k.replace(/\//g, '__'); fs.writeFileSync(path.join(d, f), v); o[k] = '/w/blobs/' + f + '?' + Date.now(); }
  return o;
};
const msg = (cmd) => (blobs['/h/case.sh'] = enc(cmd + NL), {
  t: 'run', wasm: '/rt/busybox.wasm',
  manifest: { busybox: '/rt/busybox.wasm', sh: '/rt/busybox.wasm', hush: '/rt/busybox.wasm',
    python3: '/rt/python_cxx.wasm', python: '/rt/python_cxx.wasm', samu: '/w/samurai.wasm', bash: '/w/bash.wasm', git: '/w/git.wasm', perl: '/rt/perl.wasm', 'perl5.44.0': '/rt/perl.wasm',
    'clang-22': CL, 'wasm-ld': CL, 'llvm-ar': CL, 'llvm-ranlib': CL, 'llvm-nm': CL, 'llvm-objdump': CL, 'llvm-strip': CL },
  tars: [['/rt/rootfs.tar.gz', '/'], ['/rt/llvm-resources.tar.gz', '/usr'], ['/rt/wali-sysroot.tar.gz', '/sysroot'],
    ['/w/port-kit.tar.gz', '/'], ['/w/git-core.tar.gz', '/'], ['/w/git-extras.tar.gz', '/'], ['/w/cmake.pkg.tar.gz', '/'], ['/w/cython.mod.tar.gz', '/']],
  lazyTars: { '/rt/perl.wasm': [['/rt/perllib.tar.gz', '/usr/lib/perl5']], '/rt/python_cxx.wasm': [['/rt/pylib.tar.gz', '/py'], ['/rt/walios-ext.tar.gz', '/ext'],
    ['/rt/walios-extras.tar.gz', '/site-packages'], ['/rt/walios-numpy.tar.gz', '/site-packages']] },
  env: ENV, cwd: '/', argv: ['busybox', 'sh', '/h/case.sh'], appletLinks: LINKS, blobUrls: blobUrls(),
});

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(path.join(execSync('npm root -g').toString().trim(), 'playwright'))); }
const summary = {};
for (const name of CASE.split(',')) {
  const browser = await chromium.launch({ headless: true }); const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/harness.html`);
  if (NET) await page.evaluate((u) => { window.walWispUrl = u; }, `ws://127.0.0.1:${server.address().port}/wisp`);
  if (await page.evaluate(() => window.walEngine) !== 'coi') throw new Error('harness is not cross-origin isolated');
  console.log(`\n===== ${name}`);
  const t = Date.now(); let shown = 0;
  const tick = setInterval(async () => {
    try { const s = await page.evaluate(() => window.walOutText || ''); if (s.length > shown) { process.stdout.write(s.slice(shown)); shown = s.length; } } catch {}
  }, 15000);
  const r = await page.evaluate(([m, ms]) => window.walRun(m, ms), [msg(CASES[name]), MINUTES * 60000]);
  clearInterval(tick);
  process.stdout.write(r.out.slice(shown));
  const ok = /__ok/.test(r.out) && !r.timeout;
  summary[name] = { ok, s: Math.round((Date.now() - t) / 1000), timeout: !!r.timeout, code: r.code };
  console.log(`\n===== ${name}: ${ok ? 'OK' : 'FAIL'} in ${summary[name].s} s${r.timeout ? ' (timeout)' : ''}`);
  await browser.close();
}
console.log('\nSUMMARY ' + JSON.stringify(summary));
fs.writeFileSync(path.join(WORK, 'port-test.json'), JSON.stringify(summary, null, 1));
server.close();
process.exit(Object.values(summary).every((s) => s.ok) ? 0 : 1);
