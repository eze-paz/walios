// Self-port test: a user building a native module INSIDE walios, with the in-tab clang
// (clang.wasm, the one the terminal and run_walios use), in the real kernel in headless
// Chromium (per-process engine, as sandpie serves it). See selfport.yml.
//
//   node farm/selfport/run.mjs --rt <dir> --kernel <dir> --bin <browser/bin> --work <host-build out> [--steps a,b]
//
// Steps: probe (tools + headers there), hello-c / hello-cpp (a C and a C++ Python extension
// compiled, linked as a side module and imported), cp-host (the farm-built CoolProp imported:
// the control), cp-tab (CoolProp's own compile commands replayed with the in-tab clang, then
// imported and checked against the farm-built one).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const RT = path.resolve(arg('rt')), KERNEL = path.resolve(arg('kernel')), BIN = path.resolve(arg('bin')), WORK = path.resolve(arg('work'));
const STEPS = arg('steps', 'probe,hello-c,hello-cpp,cp-host,cp-tab').split(',');
const LINKS = fs.readFileSync(path.join(RT, 'busybox.links'), 'utf8').split(/\s+/).filter((l) => l.startsWith('/'));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.gz': 'application/gzip' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const file = u === '/' || u === '/harness.html' ? path.join(HERE, '../e2e/harness.html')
    : u.startsWith('/rt/') ? path.join(RT, u.slice(4)) : u.startsWith('/w/') ? path.join(WORK, u.slice(3)) : path.join(KERNEL, u.slice(1));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const enc = (s) => Buffer.from(s);
const NL = String.fromCharCode(10);
const blobs = {};
for (const n of ['cc', 'ar', 'ranlib', 'ld', 'nm']) blobs['/usr/bin/' + n] = fs.readFileSync(path.join(BIN, n));
const wcc = fs.readFileSync(path.join(HERE, 'wcc'));
blobs['/k/bin/wcc'] = wcc; blobs['/k/bin/wc++'] = wcc;
// cmake -E as the build steps use it (ninja chains `cmake -E rm -f lib.a && ar ...`)
blobs['/usr/local/bin/cmake'] = enc('#!/bin/sh' + NL + '[ "$1" = -E ] || exit 0' + NL + 'c=$2; shift 2' + NL + 'case $c in rm) rm "$@";; touch) touch "$@";; copy) cp "$@";; make_directory) mkdir -p "$@";; esac' + NL);
blobs['/k/bin/war'] = enc('#!/bin/sh\nexec ar "$@"\n');
blobs['/k/bin/wranlib'] = enc('#!/bin/sh\nexec ranlib "$@"\n');
blobs['/h/hello.c'] = enc(`#define PY_SSIZE_T_CLEAN
#include <Python.h>
static PyObject *hi(PyObject *s, PyObject *a) { return PyUnicode_FromFormat("hello from C, %d", 6 * 7); }
static PyMethodDef M[] = { {"hi", hi, METH_NOARGS, ""}, {0} };
static struct PyModuleDef D = { PyModuleDef_HEAD_INIT, "hello", 0, -1, M };
PyMODINIT_FUNC PyInit_hello(void) { return PyModule_Create(&D); }
`);
blobs['/h/hellocpp.cpp'] = enc(`#define PY_SSIZE_T_CLEAN
#include <Python.h>
#include <string>
#include <vector>
#include <map>
#include <stdexcept>
#include <algorithm>
static std::map<std::string, int> table = {{"a", 1}, {"b", 2}};   // a static initializer
static PyObject *hi(PyObject *s, PyObject *a) {
  std::vector<std::string> v = {"walios", "C++", "hello"}; std::sort(v.begin(), v.end());
  std::string r; for (auto &x : v) r += x + " ";
  try { throw std::runtime_error("caught"); } catch (const std::exception &e) { r += e.what(); }
  r += " " + std::to_string(table["b"]);
  return PyUnicode_FromString(r.c_str());
}
static PyMethodDef M[] = { {"hi", hi, METH_NOARGS, ""}, {0} };
static struct PyModuleDef D = { PyModuleDef_HEAD_INIT, "hellocpp", 0, -1, M };
PyMODINIT_FUNC PyInit_hellocpp(void) { return PyModule_Create(&D); }
`);
blobs['/h/cptest.py'] = enc(`import sys, time
t = time.time()
import CoolProp.CoolProp as CP
print("__import %.2f s" % (time.time() - t), CP.__file__)
t = time.time()
r = [CP.PropsSI('D', 'T', 300, 'P', 101325, 'Water'), CP.PropsSI('H', 'T', 300, 'Q', 1, 'R134a'), CP.PropsSI('S', 'T', 250, 'P', 2e6, 'CO2')]
print("__results", ["%.6g" % x for x in r], "%.2f s" % (time.time() - t))
`);
// the tab's replay script: each command of replay.txt in the build dir, timed
blobs['/h/replay.sh'] = enc(`cd /w/cp/build || exit 1
n=$(grep -c . /h/replay.txt); i=0; T0=$(date +%s); fail=0
while IFS= read -r line; do
  i=$((i+1)); t0=$(date +%s)
  sh -c "$line" > /tmp/o 2>&1; rc=$?
  t1=$(date +%s); out=$(echo "$line" | grep -o ' -o [^ ]*' | head -1)
  echo "__step $i/$n rc=$rc $((t1-t0))s$out"
  [ $rc = 0 ] || { head -c 1500 /tmp/o; fail=$((fail+1)); }
done < /h/replay.txt
echo "__replay done in $(( $(date +%s) - T0 )) s, $fail failed"
`);
blobs['/h/replay.txt'] = fs.existsSync(path.join(WORK, 'replay.txt')) ? fs.readFileSync(path.join(WORK, 'replay.txt')) : enc('');

const CL = '/rt/clang.wasm';
const ENV = { HOME: '/root', PATH: '/k/bin:/bin:/usr/bin', TERM: 'dumb', LC_ALL: 'C.UTF-8', NO_COLOR: '1',
  PYTHONHOME: '/py', PYTHONPATH: '/site-packages/_shims:/py/Lib:/ext:/site-packages', PYTHONDONTWRITEBYTECODE: '1' };
// each case is a script run by ash (hush can't parse $(( $(...) )))
const msg = (cmd, tars = []) => (blobs['/h/case.sh'] = enc(cmd + String.fromCharCode(10)), {
  t: 'run', wasm: '/rt/busybox.wasm',
  manifest: { busybox: '/rt/busybox.wasm', sh: '/rt/busybox.wasm', hush: '/rt/busybox.wasm',
    python3: '/rt/python_cxx.wasm', python: '/rt/python_cxx.wasm',
    'clang-22': CL, 'wasm-ld': CL, 'llvm-ar': CL, 'llvm-ranlib': CL, 'llvm-nm': CL },
  tars: [['/rt/rootfs.tar.gz', '/'], ['/rt/llvm-resources.tar.gz', '/usr'], ['/w/kit.tar.gz', '/k'], ...tars],
  lazyTars: { '/rt/python_cxx.wasm': [['/rt/pylib.tar.gz', '/py'], ['/rt/walios-ext.tar.gz', '/ext'],
    ['/rt/walios-extras.tar.gz', '/site-packages'], ['/rt/walios-numpy.tar.gz', '/site-packages']] },
  env: ENV, cwd: '/', argv: ['busybox', 'sh', '/h/case.sh'], appletLinks: LINKS,
  blobUrls: blobUrls(),
});
// seeded files go through the harness's blobUrls (served from <work>/blobs/)
const blobUrls = () => {
  const d = path.join(WORK, 'blobs'); fs.mkdirSync(d, { recursive: true }); const o = {};
  for (const [k, v] of Object.entries(blobs)) { const f = k.replace(/\//g, '__'); fs.writeFileSync(path.join(d, f), v); o[k] = '/w/blobs/' + f + '?' + Date.now(); }
  return o;
};
const SUF = '.cpython-314-x86_64-linux-gnu.so';   // the probe step prints sysconfig's EXT_SUFFIX
const time = (c) => `t0=$(date +%s); ${c}; echo "__rc=$? $(( $(date +%s) - t0 )) s"`;
const ext = (src, mod, drv) => [
  `cd /h && SUF=${SUF} && echo "suffix $SUF"`,
  time(`${drv} -O2 -I/k/sysroot/include/python3.14 -c ${src} -o ${mod}.o && ${drv} -shared ${mod}.o -o ${mod}$SUF && ls -la ${mod}$SUF`),
  `PYTHONPATH=/h:$PYTHONPATH python3 -c "import ${mod}; print('__ok', ${mod}.hi())"`].join(' && ');
const CASES = {
  probe: [`clang-22 --version | head -2; ls -la /k/sysroot/include/python3.14/Python.h /k/sysroot/include/c++/v1/vector; python3 -c "import sys, sysconfig, importlib.machinery as m; print(sys.version); print(sysconfig.get_config_var('EXT_SUFFIX'), m.EXTENSION_SUFFIXES)"; echo __ok`, [], 10],
  'hello-c': [ext('hello.c', 'hello', 'wcc'), [], 15],
  'hello-cpp': [ext('hellocpp.cpp', 'hellocpp', 'wc++'), [], 20],
  'cp-host': [`mkdir -p /cph && cd /cph && python3 /h/cptest.py && echo __ok`, [['/w/cp-host.tar.gz', '/cph']], 20],
  'cp-tab': [`sh /h/replay.sh && mkdir -p /cpt && cd /cpt && while read -r b rel; do cp /w/cp/$b /cpt/$rel || echo "MISSING $b"; done < /h/pkgmap.txt && python3 /h/cptest.py && echo __ok`,
    [['/w/cp-src.tar.gz', '/'], ['/w/cp-pkg.tar.gz', '/cpt']], 300],
};
if (fs.existsSync(path.join(WORK, 'pkgmap.txt'))) blobs['/h/pkgmap.txt'] = fs.readFileSync(path.join(WORK, 'pkgmap.txt'));
// cp-host imports from its cwd (/cph holds CoolProp/): python puts '' first only with -c, so the script dir; cptest.py lives in /h
CASES['cp-host'][0] = `cd /cph && PYTHONPATH=/cph:$PYTHONPATH python3 /h/cptest.py && echo __ok`;
CASES['cp-tab'][0] = CASES['cp-tab'][0].replace('python3 /h/cptest.py', 'PYTHONPATH=/cpt:$PYTHONPATH python3 /h/cptest.py');

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(path.join(execSync('npm root -g').toString().trim(), 'playwright'))); }
const summary = {};
for (const name of STEPS) {
  const [cmd, tars, minutes] = CASES[name];
  const browser = await chromium.launch({ headless: true }); const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/harness.html`);
  if (await page.evaluate(() => window.walEngine) !== 'coi') throw new Error('harness is not cross-origin isolated');
  console.log(`\n===== ${name}`);
  const t = Date.now(); let shown = 0;
  // live output for the long steps (the job log shows progress)
  const tick = setInterval(async () => {
    try { const s = await page.evaluate(() => window.walOutText || ''); if (s.length > shown) { process.stdout.write(s.slice(shown)); shown = s.length; } } catch {}
  }, 20000);
  const r = await page.evaluate(([m, ms]) => window.walRun(m, ms), [msg(cmd, tars), minutes * 60000]);
  clearInterval(tick);
  process.stdout.write(r.out.slice(shown));
  const ok = /__ok/.test(r.out) && !r.timeout;
  summary[name] = { ok, s: Math.round((Date.now() - t) / 1000), timeout: !!r.timeout, code: r.code };
  console.log(`\n===== ${name}: ${ok ? 'OK' : 'FAIL'} in ${summary[name].s} s${r.timeout ? ' (timeout)' : ''}`);
  await browser.close();
}
console.log('\nSUMMARY ' + JSON.stringify(summary));
fs.writeFileSync(path.join(WORK, 'selfport.json'), JSON.stringify(summary, null, 1));
server.close();
