// Typical agent tool commands, warm kernel, median of 7. node agentcmds.mjs <dir> <label>
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const { startRig } = await import(pathToFileURL('C:/w/sp-shb/tests/walios/_rig-dsk.mjs').href);
const PROD = 'C:/w/bench-ri/prod';
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const rig = await startRig({ kernels: { K: process.argv[2] }, route });
const C = [
  'ls -la / | head -5',
  'cat /etc/passwd | sort | uniq | wc -l',
  'cd /tmp && echo x > f && cat f',
  'find /usr -name "*.py" 2>/dev/null | head -3',
  'grep -rn root /etc 2>/dev/null | wc -l',
  'x=$(date +%s); echo $x',
  'for f in a b c; do echo $f; done | tr a-z A-Z',
  'python3 -c "import json;print(json.dumps({1:2}))"',
  'python3 -c "print(1)" | wc -l',
  'git --version && git config --global user.name x',
];
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
try {
  await rig.call('boot', 'k', { opfs: false, base: '/k/K/' });
  for (const c of C) await rig.call('run', 'k', c, 20000);
  let tot = 0;
  for (const c of C) { const ms = []; for (let i = 0; i < 7; i++) ms.push((await rig.call('run', 'k', c, 20000)).ms); tot += med(ms); console.log(process.argv[3].padEnd(7), String(med(ms)).padStart(5), ' ', c); }
  console.log(process.argv[3].padEnd(7), String(tot).padStart(5), '  TOTAL');
} finally { await rig.close(); }
