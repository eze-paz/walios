// NOFORK busybox correctness: the same scripts on base and NOFORK busybox (same kernel),
// stdout + stderr + exit code must match. Error paths matter most: a NOFORK applet that
// dies (xfunc_die) must return to the shell, not kill it; fds/env/cwd must not leak.
//   node nofork-check.mjs <kernel> <busybox-base.wasm> <busybox-nofork.wasm> [prodDir]
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL, fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const rigLib = fs.existsSync(path.join(here, 'lib-kernel-rig.mjs')) ? path.join(here, 'lib-kernel-rig.mjs') : 'C:/w/sp-main/tests/walios/lib-kernel-rig.mjs';
const { startRig } = await import(pathToFileURL(rigLib).href);
const BB = { A: process.argv[3], B: process.argv[4] }, PROD = process.argv[5] || '';
const route = (rel, req, res, h) => { let f = null;
  const km = /^k\/([A-Za-z0-9_-]+)\/(.+)$/.exec(rel);
  if (km && /^busybox\.wasm/.test(km[2]) && BB[km[1]]) f = BB[km[1]];
  else if (PROD && rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  else if (PROD && km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[2])) f = path.join(PROD, km[2]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const rig = await startRig({ kernels: { A: process.argv[2], B: process.argv[2] }, route });
const CASES = [
  'basename /a/b/c.txt .txt; dirname /a/b/c; basename; echo rc=$?',
  'mkdir /tmp/m1 && mkdir /tmp/m1; echo rc=$?; mkdir -p /tmp/m1/x/y; echo rc=$?; rmdir /tmp/m1/x/y /tmp/m1/x /tmp/m1; echo rc=$?; rmdir /tmp/nope; echo rc=$?',
  'rm /tmp/nope; echo rc=$?; touch /tmp/t1; rm /tmp/t1; echo rc=$?; rm -f /tmp/nope; echo rc=$?',
  'printf "%s-%d\\n" a 5; printf "%d\\n" notanumber; echo rc=$?; printf; echo rc=$?',
  'test 1 -eq 1; echo $?; test 1 -eq; echo $?; [ -d /tmp ] && echo dir; [ a = ]; echo $?',
  'echo -n x; echo; echo -e "a\\tb"; true; echo $?; false; echo $?',
  'cd /tmp && pwd; (cd / && pwd); pwd; env | grep -c ^PATH=',
  'x=1; export Y=2; basename /q >/dev/null; echo $x $Y; ls /proc/self/fd | wc -l; basename /q; ls /proc/self/fd | wc -l',
  'for i in 1 2 3; do mkdir /tmp/l$i; done; ls -d /tmp/l*; rmdir /tmp/l*; ls -d /tmp/l* 2>&1; echo rc=$?',
  'set -e; mkdir /tmp/se; mkdir /tmp/se; echo not-reached',
  'chmod 600 /tmp; echo rc=$?; chmod 1777 /tmp; ln -s /x /tmp/lnk && readlink /tmp/lnk; rm /tmp/lnk; echo rc=$?',
  'which sh; usleep 1000; echo rc=$?; sleep 0; echo rc=$?; seq 1 3; yes | head -2',
  'basename /a/b >&-; echo rc=$?; mkdir /tmp/fdc 2>&-; echo rc=$?; rmdir /tmp/fdc',
  'kill -0 $$; echo rc=$?; kill -0 99999; echo rc=$?; umask; umask 022; umask',
  'i=0; while [ $i -lt 200 ]; do basename /a/$i >/dev/null; mkdir /tmp/z$i; rmdir /tmp/z$i; i=$((i+1)); done; echo done $i; cat /proc/self/status | grep -i vmrss | wc -l',
];
let diff = 0;
try {
  for (const id of ['A', 'B']) await rig.call('boot', id, { opfs: true, base: `/k/${id}/` });
  for (const c of CASES) {
    const r = {}; for (const id of ['A', 'B']) r[id] = await rig.call('run', id, c, 60000);
    const clean = (s) => String(s || '').replace(/\[host\] OPFS lazily mounted at \/root\n/g, '');
    const same = r.A.code === r.B.code && r.A.out === r.B.out && clean(r.A.err) === clean(r.B.err);
    if (!same) { diff++; console.log('DIFF', JSON.stringify(c), '\n  base  ', r.A.code, JSON.stringify(r.A.out), JSON.stringify(clean(r.A.err)), '\n  nofork', r.B.code, JSON.stringify(r.B.out), JSON.stringify(clean(r.B.err))); }
    else console.log('same', r.A.code, JSON.stringify(c.slice(0, 70)));
  }
  console.log(`RESULT ${CASES.length - diff}/${CASES.length} same`);
} finally { await rig.close(); }
