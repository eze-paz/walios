// Compile every .py in the walios Python bundles to CHECKED-HASH .pyc with walios's OWN CPython
// (python_cxx 3.14.7 -- guarantees the bytecode format), inside the real kernel in headless
// Chromium (tests/lib/lib-kernel-rig.mjs: this repo's kernel/ and boot library, no host app).
// Writes one tar of <py|sp>/<path>/__pycache__/<mod>.cpython-314.pyc entries; then run
// build/programs/pyc/merge_pyc.py to put them into the bundle tarballs (it verifies every pyc's
// embedded source hash against the bundle's own .py).
//
// Why: walios sets PYTHONDONTWRITEBYTECODE and its tar mounts do not keep mtimes, so a
// timestamp .pyc never matched and every import compiled from source (2026-11-07).
// WALIOS_ASSETS: the Python bundles the box serves at /walios/ (python_cxx.wasm, pylib.tar.gz,
// walios-ext.tar.gz, walios-extras.tar.gz) -- MUST be the served ones (md5 them first).
//
//   PYC_OUT=/path/pyc-build.tar WALIOS_ASSETS=<dir> node build/programs/pyc/build-pyc.mjs
//   PYC_LIMIT=20   smoke test: compile only the first 20 files of each bundle
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const A = process.env.WALIOS_ASSETS ? path.resolve(process.env.WALIOS_ASSETS) : '';
const NEED = ['python_cxx.wasm', 'pylib.tar.gz', 'walios-ext.tar.gz', 'walios-extras.tar.gz'];
const missing = A ? NEED.filter((f) => !fs.existsSync(path.join(A, f))) : NEED;
if (missing.length) { console.log('SKIP: WALIOS_ASSETS has no ' + missing.join(', ')); process.exit(0); }
if (!process.env.PYC_OUT) { console.log('PYC_OUT=<file.tar> is required'); process.exit(2); }
const { startRig } = await import(pathToFileURL(path.join(here, '..', '..', '..', 'tests', 'lib', 'lib-kernel-rig.mjs')).href);

const script = `python3 - <<'PYEOF'
import os, sys, py_compile, tarfile, importlib.util, time
t0 = time.time()
for m in ('openpyxl', 'docx', 'numpy', 'matplotlib'):
    try: __import__(m)
    except Exception as e: print('mount fail', m, repr(e)[:120])
print('mounted', round(time.time() - t0, 1), 's', flush=True)
out = tarfile.open('/root/.pyc-build.tar', 'w')
n = bad = 0
LIMIT = ${+process.env.PYC_LIMIT || 0}
for base, tag in (('/py', 'py'), ('/site-packages', 'sp')):
    for dp, dn, fn in os.walk(base):
        if '__pycache__' in dp: continue
        for f in fn:
            if not f.endswith('.py'): continue
            if LIMIT and n >= LIMIT: break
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
const rig = await startRig({});
try {
  await rig.call('boot', 'pyc', { opfs: true });
  const r = await rig.call('run', 'pyc', script, 1800000);
  console.log(r.ms + ' ms, exit ' + r.code + '\n' + String(r.out).slice(-900) + String(r.err).slice(-600));
  const b64 = await rig.page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const fh = await root.getFileHandle('.pyc-build.tar');
    const buf = new Uint8Array(await (await fh.getFile()).arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const tar = Buffer.from(b64, 'base64');
  fs.writeFileSync(process.env.PYC_OUT, tar);
  console.log('wrote', process.env.PYC_OUT, tar.length);
} finally { await rig.close(); }
