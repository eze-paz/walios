// node t-pkg-walios.mjs [names]   walios's package features in Penguin, through walios's own walios-backend.js (t-pkg-hook.mjs):
// stubs and lazy programs, apk add (the pkg host call) of a program, a module and a package, Python's import miss (the mount host call),
// companion tars, an x86-64 program through blink, cc, node. BROWSER= as for run-chrome.mjs. Prints ok / WRONG per check.
import './t-pkg-hook.mjs';   // copies this checkout's walios files to bin/t/walios (the page loads them from there)
import fs from 'node:fs'; import { spawn } from 'node:child_process';
// a static x86-64 Linux program: write(1, "hi\n", 3); exit(0)
const code = [0xb8, 1, 0, 0, 0, 0xbf, 1, 0, 0, 0, 0x48, 0x8d, 0x35, 0x10, 0, 0, 0, 0xba, 3, 0, 0, 0, 0x0f, 0x05, 0xb8, 60, 0, 0, 0, 0x31, 0xff, 0x0f, 0x05, 0x68, 0x69, 0x0a];
function elf() { const b = Buffer.alloc(120 + code.length), v = (o, n, s) => (s === 8 ? b.writeBigUInt64LE(BigInt(n), o) : s === 4 ? b.writeUInt32LE(n, o) : b.writeUInt16LE(n, o));
  b.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]); v(16, 2, 2); v(18, 62, 2); v(20, 1, 4); v(24, 0x400078, 8); v(32, 64, 8); v(52, 64, 2); v(54, 56, 2); v(56, 1, 2);
  v(64, 1, 4); v(68, 5, 4); v(72, 0, 8); v(80, 0x400000, 8); v(88, 0x400000, 8); v(96, b.length, 8); v(104, b.length, 8); v(112, 0x1000, 8); b.set(code, 120); return b; }
fs.mkdirSync('bin/t', { recursive: true });
// walios's cc wrapper from this checkout (the Mac serves its own walios copy): kernel/bin/cc of this branch knows Linux's plan lines
fs.copyFileSync('../kernel/bin/cc', 'bin/t/cc');
const checks = {
  stub: ['ls -l /bin/git | cut -c1-10,30-50', /-rwxr-xr-x.* 16 /],
  git: ['git --version', /^git version 2\.\d+/],
  python: ['python3 -c "import json, sys; print(json.dumps(sys.version_info[:2]))"', /^\[3, 1\d\]/],
  'apk-exe': ['apk add tree >/dev/null 2>&1; tree --version', /tree v2\.3/],
  'apk-exe2': ['apk add jq 2>&1 | tail -1; echo \'{"a":[1,2]}\' | jq -c .a', /\[1,2\]/],
  'apk-py': ['apk add py3-six 2>&1 | tail -1; python3 -c "import six; print(six.__version__)"', /1\.17\.0/],
  'py-miss': ['python3 -c "import numpy; print(numpy.__version__, numpy.arange(4).sum())"', /^2\.\d+\.\d+ 6/m],
  'apk-perl': ['apk add perl-json 2>&1 | tail -1; perl -MJSON -e \'print encode_json([1,{"b"=>2}]), "\\n"\'', /\[1,\{"b":2\}\]/],
  'apk-pkg': ['apk add poppler-utils 2>&1 | tail -1; pdfinfo -v 2>&1 | head -1', /pdfinfo version 25/],
  lua: ['lua -e \'print(_VERSION)\'', /Lua 5\.4/],
  'xkbcomp-stub': ['apk add xorg-server 2>&1 | tail -1; ls /bin/xkbcomp /bin/Xvfb', /\/bin\/xkbcomp/],
  hostcall: ['exec 4<>/dev/hostcall; printf \'{"t":"call","id":7,"op":"nop","plain":1,"args":{}}\\n\' >&4; IFS= read -r l <&4; echo "$l"', /"id":7.*unknown host op/],
  x86: [`echo ${elf().toString('base64')} | base64 -d > /tmp/x86hi && chmod +x /tmp/x86hi && /tmp/x86hi`, /^hi$/m],
  cc: ['printf \'#include <stdio.h>\\nint main(){puts("cc ok");return 0;}\\n\' > /tmp/a.c && cc /tmp/a.c -o /tmp/a 2>&1 | tail -3; /tmp/a', /cc ok/],
  node: ['node -e "console.log(6*7)" 2>&1 | head -3', /^42$/m],
};
const names = process.argv[2] ? process.argv[2].split(',') : Object.keys(checks);
const script = names.map((n) => `echo "=== ${n}"; ( ${checks[n][0]} ) 2>&1 | head -c 1500; echo "=== end"`).join('\n');
const env = { ...process.env, HOOK: './t-pkg-hook.mjs', TMO: process.env.TMO || '110', OUT: '60000', PKGFILES: 'bin/t/cc=/usr/bin/cc' };
let out = ''; const t0 = Date.now();
await new Promise((ok) => { const c = spawn(process.execPath, ['-r', './pw-159.cjs', 'run-chrome.mjs', 'linux', script, '4'], { env }); c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; }); c.on('close', ok); });
fs.writeFileSync('bin/t/pkg-walios.log', out); out = out.replaceAll('\r', '');
let good = 0;
for (const n of names) { const m = new RegExp(`=== ${n}\\n([\\s\\S]*?)=== end`).exec(out), o = m ? m[1] : null, ok = o !== null && checks[n][1].test(o); if (ok) good++;
  console.log((ok ? 'ok    ' : 'WRONG ') + n + (ok ? '' : ': ' + JSON.stringify((o ?? '(did not run)').slice(0, 400)))); }
console.log(`${good} of ${names.length} (${process.env.BROWSER || 'chromium'}, ${Math.round((Date.now() - t0) / 1000)} s)`); const r = /packages ready in \d+ ms/.exec(out); if (r) console.log(r[0]);
