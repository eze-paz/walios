// node -r ./pw-159.cjs t-pyrw.mjs [names]   Python's folders served by the packages device (pkg-lazy.js) can be written as any folder:
// a file written, an existing module edited, a file removed, pip bootstrapped and a wheel installed; a conversation (guest/session.sh) sees
// the base's files and writes its own, which the base does not see; a prefix placed or placed again after it started reaches it too.
// Through walios's own backend as t-pkg-walios.mjs (HOOK=./t-pkg-hook.mjs). BROWSER= as for run-chrome.mjs. Prints ok / WRONG per check.
import fs from 'node:fs'; import { spawn } from 'node:child_process';
fs.mkdirSync('bin/t', { recursive: true });
fs.writeFileSync('bin/t/mkwhl.py', `import zipfile, base64, hashlib
files = {'pghello/__init__.py': 'def hi(): return "pip ok"\\n', 'pghello-1.0.dist-info/METADATA': 'Metadata-Version: 2.1\\nName: pghello\\nVersion: 1.0\\n',
  'pghello-1.0.dist-info/WHEEL': 'Wheel-Version: 1.0\\nGenerator: t\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n'}
rec = []; z = zipfile.ZipFile('/tmp/pghello-1.0-py3-none-any.whl', 'w')
for n, d in files.items():
    b = d.encode(); z.writestr(n, b); rec.append('%s,sha256=%s,%d' % (n, base64.urlsafe_b64encode(hashlib.sha256(b).digest()).rstrip(b'=').decode(), len(b)))
rec.append('pghello-1.0.dist-info/RECORD,,'); z.writestr('pghello-1.0.dist-info/RECORD', '\\n'.join(rec) + '\\n'); z.close()
`);
const C = 'p=$(sh /usr/lib/penguin/session.sh c1 ""); nsenter -m -t $p chroot /run/pg/s/c1/m /bin/sh -c';
const checks = {
  state: ['python3 -c pass; stat -f -c %T /run/pg/lz; cat /run/pg/lz/base/list; ls -la / | grep -E " py| site"; dmesg | grep -i overlay | tail -5', /./],
  mounts: ['awk \'$1=="pglz" { print $2 }\' /proc/mounts | sort | tr "\\n" " "', /\/py /],
  write: ['echo hi > /py/Lib/pg_rw.txt && cat /py/Lib/pg_rw.txt', /^hi$/m],
  edit: ['echo "PG_EDIT = 7" >> /py/Lib/colorsys.py && python3 -c "import colorsys; print(colorsys.PG_EDIT, colorsys.rgb_to_hsv(1, 0, 0))"', /^7 \(0\.0, 1\.0, 1\)$/m],
  remove: ['rm /py/Lib/pg_rw.txt && ls /py/Lib/pg_rw.txt 2>&1; ls /py/Lib | grep -c "^json$"', /No such file[\s\S]*^1$/m],
  // not by default (name them): need xattrs and whiteout renames on the upper folder, which this kernel's tmpfs (ramfs) lacks; the same in every conversation
  'dir-again': ['rm -rf /py/Lib/tomllib && mkdir /py/Lib/tomllib && echo "V = 9" > /py/Lib/tomllib/__init__.py && ls /py/Lib/tomllib | tr "\\n" " "; python3 -c "import tomllib; print(tomllib.V)"', /^__init__\.py \n9$/m],
  rename: ['echo "R = 4" > /tmp/r.py && mv /tmp/r.py /py/Lib/this.py && python3 -c "import this; print(this.R)"; mv /py/Lib/antigravity.py /py/Lib/antigrav2.py && python3 -c "import sys; sys.modules[\"webbrowser\"] = 0; import antigrav2; print(antigrav2.geohash is not None)"; ls /py/Lib/antigravity.py 2>&1 | grep -c "No such"', /^4\nTrue\n1$/m],
  'site-new': ['echo "X = 3" > /site-packages/pg_mod.py && python3 -c "import pg_mod; print(pg_mod.X)"', /^3$/m],
  'site-edit': ['f=$(python3 -c "import certifi; print(certifi.__file__)"); echo "PGE = 5" >> $f && python3 -c "import certifi; print(certifi.PGE, certifi.where()[-4:])"; echo $f', /^5 \.pem$/m],
  pip: ['python3 /root/mkwhl.py && pip install --no-index --no-deps /tmp/pghello-1.0-py3-none-any.whl 2>&1 | tail -1; python3 -c "import pghello; print(pghello.hi(), pghello.__file__)"', /^pip ok \/py\//m],
  'conv-sees': [`echo base > /py/Lib/pg_base.txt; ${C} 'cat /py/Lib/pg_base.txt; python3 -c "import pghello, colorsys; print(pghello.hi(), colorsys.PG_EDIT)"'`, /^base\npip ok 7$/m],
  'conv-own': [`${C} 'echo conv > /py/Lib/pg_conv.txt; cat /py/Lib/pg_conv.txt'; cat /py/Lib/pg_conv.txt 2>&1 | grep -c "No such"`, /^conv\n1$/m],
  'conv-later': [`sh /run/pg/lz/mnt.sh add "" /pglater /.walios/lib/-/py; sh /run/pg/lz/mnt.sh add "" /py /.walios/lib/-/py; echo again > /py/Lib/pg_base.txt; ${C} 'ls /pglater/Lib | grep -c "^json$"; cat /py/Lib/pg_conv.txt /py/Lib/pg_base.txt; python3 -c "import json; print(json.dumps([1]))"'`, /^1\nconv\nagain\n\[1\]$/m],
  'py-miss': ['python3 -c "import numpy; print(numpy.__version__, numpy.arange(4).sum())"', /^2\.\d+\.\d+ 6/m],
  df: ['du -sk /run/pg/lz 2>/dev/null | cut -f1; free -m | head -2 | tail -1', /\d/],
};
const names = process.argv[2] ? process.argv[2].split(',') : Object.keys(checks).filter((n) => !['dir-again', 'rename'].includes(n));
const script = 'mkdir -p /run/pg/s /run/pg/base; grep -q " /run/pg/s " /proc/mounts || mount -t tmpfs pgs /run/pg/s; grep -q " /run/pg/base " /proc/mounts || mount --bind / /run/pg/base\n' + names.map((n) => `echo "=== ${n}"; ( ${checks[n][0]} ) 2>&1 | head -c 1500; echo "=== end"`).join('\n');
const env = { ...process.env, HOOK: './t-pkg-hook.mjs', TMO: process.env.TMO || '110', OUT: '60000', PKGFILES: 'bin/t/mkwhl.py=/root/mkwhl.py,kernel/guest/session.sh=/usr/lib/penguin/session.sh' };
let out = ''; const t0 = Date.now();
await new Promise((ok) => { const c = spawn(process.execPath, ['-r', './pw-159.cjs', 'run-chrome.mjs', 'linux', script, '4'], { env }); c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; }); c.on('close', ok); });
fs.writeFileSync('bin/t/pyrw.log', out); out = out.replaceAll('\r', '');
let good = 0;
for (const n of names) { const m = new RegExp(`=== ${n}\\n([\\s\\S]*?)=== end`).exec(out), o = m ? m[1] : null, ok = o !== null && checks[n][1].test(o); if (ok) good++;
  console.log((ok ? 'ok    ' : 'WRONG ') + n + (ok && n !== 'df' ? '' : ': ' + JSON.stringify((o ?? '(did not run)').slice(0, 400)))); }
console.log(`${good} of ${names.length} (${process.env.BROWSER || 'chromium'}, ${Math.round((Date.now() - t0) / 1000)} s)`);
