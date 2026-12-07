// Compile every .py in the walios Python bundles to CHECKED-HASH .pyc with walios's OWN CPython
// (python_cxx 3.14.7 -- guarantees the bytecode format), inside the real kernel in Playwright.
// Writes one tar of <py|sp>/<path>/__pycache__/<mod>.cpython-314.pyc entries; then run
// runtimes/pyc/merge_pyc.py to put them into the bundle tarballs (it verifies every pyc's
// embedded source hash against the bundle's own .py).
//
// Why: walios sets PYTHONDONTWRITEBYTECODE and its tar mounts do not keep mtimes, so a
// timestamp .pyc never matched and every import compiled from source (2026-11-07).
// It drives the sandpie app: SANDPIE_DIR (default ../sandpie next to this repo) is served,
// and its walios/ bundles MUST be the ones the box serves (md5 them first).
//
//   PYC_OUT=/path/pyc-build.tar SANDPIE_DIR=../sandpie node runtimes/pyc/build-pyc.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(process.env.SANDPIE_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'sandpie'));
const srvA = path.resolve(repoRoot, '..', 'sandpie-server'), srvB = path.resolve(repoRoot, '..', '..', '..', '..', 'sandpie-server');
const srv = fs.existsSync(path.join(srvA, 'wisp.js')) ? srvA : srvB;
const ASSETS = ['wali-worker.js', 'wali-proc-worker.js', 'opfs-worker.js', 'wisp-worker.js', 'busybox.wasm', 'rootfs.tar.gz',
  'python_cxx.wasm', 'pylib.tar.gz', 'walios-ext.tar.gz', 'walios-extras.tar.gz'];
const missing = ASSETS.filter(a => !fs.existsSync(path.join(repoRoot, 'walios', a)));
if (missing.length) { console.log('SKIP: walios assets missing - ' + missing.join(', ')); process.exit(0); }
if (!fs.existsSync(path.join(srv, 'wisp.js'))) { console.log('SKIP: sandpie-server/wisp.js not found'); process.exit(0); }
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch (_) { console.log('SKIP: playwright not installed'); process.exit(0); }

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css',
  '.wasm': 'application/wasm', '.gz': 'application/gzip', '.pem': 'text/plain', '.py': 'text/x-python' };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'sandpie.html';
  const file = path.join(repoRoot, rel);
  if (!file.startsWith(repoRoot) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream',
    'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp',
    'cross-origin-resource-policy': 'cross-origin', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
process.env.WISP_ENABLED = '1';
require(path.join(srv, 'wisp.js')).attachWisp(server, { log() {}, warn() {}, error() {} });

let passed = 0, failed = 0;
const check = (name, cond, detail) => {
  if (cond) { passed++; console.log('  ok  ' + name); }
  else { failed++; console.log('  FAIL ' + name + (detail ? '\n        ' + String(detail).replace(/\n/g, '\n        ').slice(0, 1500) : '')); }
};

let browser;
try {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('  PAGEERROR ' + e.message.slice(0, 200)));
  await page.goto('http://127.0.0.1:' + server.address().port + '/sandpie.html');
  await page.waitForFunction(() => !!window._sandpieWorker, null, { timeout: 30000 });
  await page.evaluate(() => { window._sandpieWorker.postMessage({ type: 'agent', id: 'e2e-flag', config: { pythonBackend: 'walios', messages: [], tools: [] } }); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { window._sandpieWorker.postMessage({ type: 'abort', id: 'e2e-flag' }); });

  const tool = (name, args, agentId) => page.evaluate(async ({ name, args, agentId }) => {
    const id = 'e2e' + Math.random().toString(36).slice(2), t0 = performance.now();
    return await new Promise((resolve) => {
      const t = setTimeout(() => resolve({ ms: -1, out: 'TIMED OUT (driver)' }), 400000);
      const h = (e) => { const d = e.data; if (d && d.type === 'tool_result' && d.id === id) { clearTimeout(t); window._sandpieWorker.removeEventListener('message', h); resolve({ ms: Math.round(performance.now() - t0), out: String(d.result) }); } };
      window._sandpieWorker.addEventListener('message', h);
      window._sandpieWorker.postMessage({ type: 'tool', id, name, args, agentId });
    });
  }, { name, args, agentId });
  const sh = (script, agentId, timeout = 60) => tool('run_walios', { script, timeout }, agentId);
  const py = (code, agentId, timeout = 60) => tool('run_python', { code, timeout }, agentId);
  const stall = (rel, budgetMs = 6000) => page.evaluate(({ rel, budgetMs }) => window._sandpieWorker.postMessage({ type: 'walios-debug-stall', rel, budgetMs }), { rel, budgetMs });
  const show = (tag, r) => console.log('  [' + tag + '] ' + r.ms + ' ms  ' + r.out.replace(/\s+/g, ' ').slice(0, 220));

  const script = `python3 - <<'PYEOF'
import os, sys, py_compile, tarfile, importlib.util, time
t0 = time.time()
for m in ('openpyxl', 'docx', 'numpy', 'matplotlib'):
    try: __import__(m)
    except Exception as e: print('mount fail', m, repr(e)[:120])
print('mounted', round(time.time() - t0, 1), 's', flush=True)
out = tarfile.open('/root/.pyc-build.tar', 'w')
n = bad = 0
for base, tag in (('/py', 'py'), ('/site-packages', 'sp')):
    for dp, dn, fn in os.walk(base):
        if '__pycache__' in dp: continue
        for f in fn:
            if not f.endswith('.py'): continue
            src = os.path.join(dp, f)
            dst = '/tmp/pycout/' + tag + importlib.util.cache_from_source(src)[len(base):]
            try:
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                py_compile.compile(src, cfile=dst, doraise=True, invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH)
                out.add(dst, arcname=dst[len('/tmp/pycout/'):])
                n += 1
            except Exception as e:
                bad += 1
                if bad < 8: print('fail', src, repr(e)[:100])
out.close()
print('compiled', n, 'failed', bad, 'in', round(time.time() - t0, 1), 's', os.path.getsize('/root/.pyc-build.tar'))
PYEOF`;
  let r = await sh(script, 'pycbuild', 300);
  console.log(r.ms + 'ms', r.out.slice(-900));
  while (/SUSPENDED/.test(r.out)) { r = await tool('run_walios', { resume: true, timeout: 300 }, 'pycbuild'); console.log('resume', r.ms + 'ms', r.out.slice(-600)); }
  const b64 = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const fh = await root.getFileHandle('.pyc-build.tar');
    const buf = new Uint8Array(await (await fh.getFile()).arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  fs.writeFileSync(process.env.PYC_OUT, Buffer.from(b64, 'base64'));
  console.log('wrote', process.env.PYC_OUT, Buffer.from(b64, 'base64').length);
} catch (e) { console.log('ERR', e); } finally { try { await browser.close(); } catch (_) {} server.close(); }
