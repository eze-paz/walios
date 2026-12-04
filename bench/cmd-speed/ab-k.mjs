// Command-speed A/B of kernels in ONE page, interleaved (order rotates every trial).
//   KERNELS="A=dir,B=dir,..." TRIALS=7 node bench/cmd-speed/ab-k.mjs
// Each dir holds wali-worker.js etc. (mk-ktr.py / mk-krc.py / mk-krc2.py build the variants).
// Prints ms per command (median over trials) and, per kernel, the probe totals (kstats.tp).
import path from 'node:path'; import { pathToFileURL, fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const { startRig } = await import(pathToFileURL(path.join(here, 'lib-kernel-rig.mjs')).href);
const kernels = Object.fromEntries((process.env.KERNELS || '').split(',').map((kv) => kv.split('=')));
const ids = Object.keys(kernels);
// BUSYBOX="ID=/path/busybox.wasm,...": that kernel id gets this busybox
const BUSYBOX = Object.fromEntries((process.env.BUSYBOX || '').split(',').filter(Boolean).map((kv) => kv.split('=')));
const fs = await import('node:fs');
const route = (rel, req, res, h) => { const km = /^k\/([A-Za-z0-9_-]+)\/busybox\.wasm/.exec(rel); if (!km || !BUSYBOX[km[1]]) return false;
  res.writeHead(200, { ...h, 'content-type': 'application/wasm' }); fs.createReadStream(BUSYBOX[km[1]]).pipe(res); return true; };
const rig = await startRig({ kernels, route });
const run = async (id, c) => { const r = await rig.call('run', id, c, 280000); if (r.code !== 0) console.log('  !!', id, r.code, c.slice(0, 60), (r.err || '').slice(-200)); return r; };
const loop = (n, b) => `i=0; while [ $i -lt ${n} ]; do ${b}; i=$((i+1)); done`;
const W = [['( : )', loop(30, '( : )'), 30], ['/bin/true', loop(30, '/bin/true'), 30], ['basename /a/b', loop(30, 'basename /a/b >/dev/null'), 30],
  ['x=$(basename /a/b)', loop(30, 'x=$(basename /a/b)'), 30], ['cat /dev/null', loop(30, 'cat /dev/null'), 30], ['echo x | cat', loop(30, 'echo x | cat >/dev/null'), 30],
  ['ls /tmp', loop(30, 'ls /tmp >/dev/null'), 30], ['expr 1 + 1', loop(30, 'expr 1 + 1 >/dev/null'), 30], ['mkdir+rmdir', loop(30, 'mkdir /tmp/q; rmdir /tmp/q'), 30],
  ['git --version', loop(20, 'git --version >/dev/null'), 20],
  ['git add+commit+status (tmp)', 'cd /tmp && rm -rf gr && git init -q gr && cd gr && for f in a b c d e; do echo $f > $f; done && git add -A && git -c user.name=a -c user.email=a@b commit -qm x && git status >/dev/null && git log --oneline >/dev/null', 1],
  ['agent script (find/wc/grep/sed)', 'cd /etc && for f in *; do [ -f "$f" ] && wc -l "$f"; done >/dev/null; grep -r root /etc >/dev/null; sed -n 1p /etc/passwd >/dev/null; find /etc -type f | head -5 >/dev/null; dirname /a/b/c >/dev/null', 1]];
const T = +(process.env.TRIALS || 7);
try {
  for (const id of ids) { await rig.call('boot', id, { opfs: true, base: `/k/${id}/` }); await run(id, 'true'); await run(id, 'git --version >/dev/null'); }
  // CHECK=1: the same shell cases on every kernel; output and exit code must match the first's
  if (process.env.CHECK) {
    const CASES = ["trap 'echo chld' CHLD; sleep 0 & wait; echo rc=$?", '(exit 3); echo $?; false | true; echo $?; x=$(sh -c "exit 5"); echo $?',
      'for i in 1 2 3; do (exit $i) & done; wait; echo all; (exit 7) & wait $!; echo $?', 'sh -c "kill -TERM \\$\\$"; echo $?; timeout 1 sleep 5; echo $?',
      "trap 'n=$((n+1))' CHLD; n=0; for i in 1 2 3 4 5; do /bin/true; done; sleep 0; echo ok", 'sleep 1 & p=$!; kill $p; wait $p; echo $?; jobs; echo end',
      'i=0; while [ $i -lt 50 ]; do ( : ); /bin/true; x=$(echo y); i=$((i+1)); done; echo $i $x', 'echo a | cat | cat | wc -c; seq 3 | while read l; do echo L$l; done'];
    let bad = 0;
    for (const c of CASES) { const r = {}; for (const id of ids) r[id] = await rig.call('run', id, c, 60000);
      for (const id of ids.slice(1)) if (r[id].code !== r[ids[0]].code || r[id].out !== r[ids[0]].out) { bad++; console.log('CHECK DIFF', id, JSON.stringify(c), '\n  ' + ids[0], r[ids[0]].code, JSON.stringify(r[ids[0]].out), '\n  ' + id, r[id].code, JSON.stringify(r[id].out)); }
      console.log('check', JSON.stringify(c.slice(0, 60)), ids.map((id) => r[id].code + ':' + JSON.stringify(r[id].out.slice(0, 40))).join(' | ')); }
    console.log('CHECK ' + (bad ? bad + ' differences' : 'all same'));
  }
  const res = {};
  for (let t = 0; t < T; t++) for (const [n, c, k] of W) {
    const order = ids.slice(t % ids.length).concat(ids.slice(0, t % ids.length));
    for (const id of order) { const r = await run(id, c); ((res[n] = res[n] || {})[id] = res[n][id] || []).push(r.ms / k); }
  }
  const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
  console.log('\nms per command, median of ' + T + ' (ratio vs ' + ids[0] + ')');
  console.log('workload'.padEnd(34) + ids.map((id) => id.padStart(16)).join(''));
  for (const [n] of W) { const a = med(res[n][ids[0]]); console.log(n.padEnd(34) + ids.map((id) => { const v = med(res[n][id]); return (v.toFixed(2) + (id === ids[0] ? '' : ' ' + (v / a).toFixed(2) + 'x')).padStart(16); }).join('')); }
  for (const id of ids) {
    const s = await rig.call('kstats', id); const tp = (s && s.tp) || {};
    console.log('\n' + id + ' probes (count, total ms, ms each):');
    for (const k of Object.keys(tp).sort()) console.log('  ' + k.padEnd(28) + String(tp[k].n).padStart(7) + tp[k].ms.toFixed(0).padStart(9) + (tp[k].n ? (tp[k].ms / tp[k].n).toFixed(2) : '').padStart(9));
  }
} finally { await rig.close(); }
