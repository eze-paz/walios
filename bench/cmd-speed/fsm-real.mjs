// A REAL fsmonitor for /root: the kernel journals every path it changes under the OPFS mount
// (KFSM, mk-kfsm.py: /proc/walios-changes) and a git hook (v2 protocol) reads it.
// Checks correctness (modify / create / delete are reported) and times git status:
// default vs this hook vs the fake "nothing changed" hook.
//   NF=2000 node fsm-real.mjs <kernel dir> [prodDir]
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL, fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const rigLib = fs.existsSync(path.join(here, 'lib-kernel-rig.mjs')) ? path.join(here, 'lib-kernel-rig.mjs') : 'C:/w/sp-main/tests/walios/lib-kernel-rig.mjs';
const { startRig } = await import(pathToFileURL(rigLib).href);
const PROD = process.argv[3] || '';
const route = PROD ? (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; } : undefined;
const rig = await startRig({ kernels: { K: process.argv[2] }, route });
const run = async (c, quiet) => { const r = await rig.call('run', 'K', c, 280000); if (r.code !== 0 && !quiet) console.log('  !! exit', r.code, c.slice(0, 80), (r.err || '').replace(/\[host\] OPFS lazily mounted at \/root\n/, '').slice(0, 300)); return r; };
const NF = +(process.env.NF || 2000);
const DIR = '/root/gs';
const mk = `rm -rf ${DIR}; mkdir -p ${DIR} && cd ${DIR} && for j in 0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19; do mkdir d$j; done && i=0; while [ $i -lt ${NF} ]; do echo "line $i" > d$((i%20))/f$i.txt; i=$((i+1)); done`;
const G = 'git -c user.name=a -c user.email=a@b';
// the real hook: token "<boot>:<seq>"; a token from another kernel life, or older than the journal keeps, answers "/" (everything)
const REAL = String.raw`#!/bin/sh
exec awk -F'\t' -v tok="$2" 'BEGIN { pre = ENVIRON["PWD"]; sub(/^\/root\//, "", pre); pre = pre "/"; n = length(pre) }
NR == 1 { split($0, h, " "); split(tok, t, ":"); if (t[1] != h[1] || t[2] + 1 < h[3]) { printf "%s:%s%c/%c", h[1], h[2], 0, 0; exit } printf "%s:%s%c", h[1], h[2], 0; next }
$1 + 0 > t[2] + 0 && substr($2, 1, n) == pre { p = substr($2, n + 1); if (p !~ /^\.git\//) printf "%s%c", p, 0 }' /proc/walios-changes
`;
const FAKE = String.raw`#!/bin/sh
printf "tok\0"
`;
const CAT = '#!/bin/sh' + String.fromCharCode(10) + 'exec cat /proc/walios-fsmonitor/"$2"' + String.fromCharCode(10);
const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
async function st(label, extra) { const t = []; for (let i = 0; i < 4; i++) t.push((await run(`cd ${DIR} && git ${extra || ''} status --porcelain >/dev/null`)).ms); t.shift(); console.log('  ' + label.padEnd(44), String(med(t)).padStart(6), 'ms   (runs ' + t.join(' ') + ')'); return med(t); }
const b64 = (s) => Buffer.from(s).toString('base64');
try {
  await rig.call('boot', 'K', { opfs: true, base: '/k/K/' });
  await run('git --version >/dev/null');
  await run(`echo ${b64(REAL)} | base64 -d > /tmp/fsm-real && echo ${b64(FAKE)} | base64 -d > /tmp/fsm-fake && echo ${b64(CAT)} | base64 -d > /tmp/fsm-cat && chmod +x /tmp/fsm-real /tmp/fsm-fake /tmp/fsm-cat`);
  let t = performance.now(); await run(mk); const tmk = performance.now() - t;
  t = performance.now(); await run(`cd ${DIR} && git init -q . && ${G} add -A && ${G} commit -qm init`); const tadd = performance.now() - t;
  console.log(`== ${DIR}: ${NF} files; create ${tmk.toFixed(0)} ms, git init+add+commit ${tadd.toFixed(0)} ms`);
  const j = await run('head -1 /proc/walios-changes; wc -l < /proc/walios-changes', true); console.log('  journal:', j.out.replace(/\n/g, ' | '));
  const base = await st('status (default)');
  await run(`cd ${DIR} && git config core.untrackedCache true && git update-index --untracked-cache && git status >/dev/null`);
  const uc = await st('untrackedCache only');
  await run(`cd ${DIR} && git config core.untrackedCache false && git update-index --no-untracked-cache`);
  await run(`cd ${DIR} && git config core.untrackedCache true && git update-index --untracked-cache && git status >/dev/null; git config core.fsmonitor /tmp/fsm-fake && git config core.fsmonitorHookVersion 2 && git status >/dev/null; git status >/dev/null`);
  const fake = await st('fake hook ("nothing changed", upper bound)');
  await run(`cd ${DIR} && git config core.fsmonitor /tmp/fsm-real && git status >/dev/null; git status >/dev/null`);
  const real = await st('real hook, awk over the journal');
  await run(`cd ${DIR} && git config core.fsmonitor /tmp/fsm-cat && git status >/dev/null; git status >/dev/null`);
  const kq = await st('real hook, kernel answers (exec cat)');
  if (process.env.DBG) { const d = await run(`cd ${DIR} && GIT_TRACE_FSMONITOR=1 GIT_TRACE_PERFORMANCE=1 git status --porcelain 2>&1 | cut -c1-150 | head -40`, true); console.log(d.out); }
  const h = await run(`cd ${DIR} && /tmp/fsm-cat 2 x:0 | od -c | head -2`, true); console.log('  hook with a stale token answers:', JSON.stringify(h.out.slice(0, 60)));
  // correctness: the real hook must report what changed
  await run(`cd ${DIR} && echo changed >> d3/f3.txt && echo new > d4/untracked.txt && rm d5/f5.txt && mkdir -p d6/sub && echo n > d6/sub/n.txt`);
  const s1 = (await run(`cd ${DIR} && git status --porcelain`)).out.trim().split('\n').sort();
  await run(`cd ${DIR} && git config --unset core.fsmonitor`);
  const s2 = (await run(`cd ${DIR} && git status --porcelain`)).out.trim().split('\n').sort();
  const same = JSON.stringify(s1) === JSON.stringify(s2);
  console.log('  correctness: with hook', JSON.stringify(s1), '| without', JSON.stringify(s2), same ? 'SAME' : 'DIFFERENT');
  // and after a commit of those changes, clean again with the hook
  await run(`cd ${DIR} && git config core.fsmonitor /tmp/fsm-cat && ${G} add -A && ${G} commit -qm c2`);
  const s3 = (await run(`cd ${DIR} && git status --porcelain`)).out.trim();
  console.log('  after commit, with hook:', JSON.stringify(s3), s3 === '' ? 'CLEAN' : 'NOT CLEAN');
  console.log(`RESULT default ${base} untrackedCache ${uc} fake ${fake} real ${real} kernelQuery ${kq} correct ${same && s3 === ''}`);
} finally { await rig.close(); }
