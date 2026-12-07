// A kernel killed while it writes the disk image (a tab closed, the reaper, a crash): the next
// pass of any kernel drops the torn tail, and every file is either as it was or as written --
// never cut, never mixed. Rounds kill a writer at random moments, some during compactions (big
// files churned), while another kernel keeps reading and writing.
//   node tests/walios/e2e-image-crash.mjs <walios kernel dir> [assets dir]   env: ROUNDS (8)
import fs from 'node:fs'; import path from 'node:path';
import { startRig, checker, repoRoot } from './_rig-img.mjs';

const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const PROD = path.resolve(process.argv[3] || process.env.WALIOS_ASSETS || 'C:/w/bench-ri/prod-img');
const ROUNDS = +(process.env.ROUNDS || 8);
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const C = checker();
const rig = await startRig({ kernels: { K: KDIR }, route, disk: true });
let kn = 0;
const boot = async () => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope: 'sandpie', base: '/k/K/' }); return id; };
const IMG = { disk: '/root', opfs: '/root/sandpie', ...(process.env.NOSHARE === '1' ? { diskShare: false } : {}) };   // NOSHARE=1: blob reads on Chromium
const run = async (id, c, ms = 180000) => rig.call('run', id, c, ms, IMG);
const show = (r) => JSON.stringify(r.out).slice(0, 400) + ' ' + String(r.err || '').slice(0, 300);
const stat = async (id) => { const r = await run(id, 'cat /proc/walios-disk'); const m = {}; for (const l of r.out.split('\n')) { const i = l.indexOf(' '); if (i > 0) m[l.slice(0, i)] = l.slice(i + 1); } return m; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// every file in /root/cr names its own content: w<round>-<i>-<size> holds <size> bytes 'x' (or
// is a rewrite of the same name, the same bytes); big files likewise. A file cut or mixed fails.
// (Writers write a dot-file, then mv it: a pass may save a file mid-write, as Linux shows it.)
// An empty count is a process that failed to start (host-side start OOM with many kernels in
// one page), not the file: counted again once.
const VERIFY = `cd /root/cr 2>/dev/null || { echo NODIR; exit 0; }; bad=0; n=0; for f in *; do [ -f "$f" ] || continue; n=$((n+1)); want=\${f##*-}; got=$(wc -c < "$f"); other=$(tr -d x < "$f" | wc -c); [ -z "$other" ] && other=$(tr -d x < "$f" | wc -c); [ -z "$got" ] && got=$(wc -c < "$f"); if [ "$got" != "$want" ] || [ "$other" != 0 ]; then bad=$((bad+1)); echo "BAD $f $got/$want other=$other"; fi; done; echo "files $n bad $bad"`;
try {
  const R = await boot();
  let r = await run(R, 'mkdir -p /root/cr /root/cr2 && echo base > /root/cr2/keep && echo ok');
  C.check('setup', r.out.trim() === 'ok', show(r));
  let kills = 0, maxComp = 0, torn = 0;
  const gen0 = +((await stat(R)).file || '').split(' gen ')[1] || 0;
  for (let round = 1; round <= ROUNDS; round++) {
    const W = await boot();
    await run(W, 'true');
    // the writer: small files, appends-free rewrites, and big files that force compactions
    const big = round % 2 === 0;
    const sh = `cd /root/cr; i=0; while true; do i=$((i+1)); s=$(( (i * 7919 % 20000) + 1 )); head -c $s /dev/zero | tr '\\0' x > .t && mv .t w${round}-$i-$s; ` +
      (big ? `head -c 6000000 /dev/zero | tr '\\0' x > .b && mv .b big${round}-$((i % 3))-6000000; ` : '') + `[ $((i % 25)) = 0 ] && sleep 0.3; done`;
    rig.call('run', W, sh, 600000, IMG).catch(() => {});
    // meanwhile another kernel writes and reads too
    const side = run(R, `for j in $(seq 30); do head -c $((j * 100)) /dev/zero | tr '\\0' x > /root/cr/r${round}-$j-$((j * 100)); done; echo ok`);
    await sleep((big ? 2000 : 800) + Math.floor(Math.random() * 4000));
    await rig.call('terminate', W); kills++;
    await side;
    // a fresh kernel and the survivor: every file whole, the image usable
    const F = await boot();
    const vf = await run(F, VERIFY);
    const vr = await run(R, VERIFY);
    const ok = /files \d+ bad 0\n$/.test(vf.out) && /files \d+ bad 0\n$/.test(vr.out) && vf.out.split('\n').slice(-2)[0] === vr.out.split('\n').slice(-2)[0];
    C.check(`round ${round}${big ? ' (compactions)' : ''}: after the kill every file is whole, both kernels agree`, ok, vf.out.slice(-300) + ' ' + String(vf.err || '').slice(0, 400) + ' | ' + vr.out.slice(-300) + ' ' + String(vr.err || '').slice(0, 400));
    r = await run(F, `echo after${round} > /root/cr2/a${round} && cat /root/cr2/a${round}`);
    r = await run(R, `cat /root/cr2/a${round}; cat /root/cr2/keep`);
    C.check(`round ${round}: the image takes writes after the kill, seen by the other kernel`, r.out === `after${round}\nbase\n`, show(r));
    const s = await stat(F);
    maxComp = Math.max(maxComp, +s.compactions || 0); torn += +s.torn || 0;
    if (+s.errors) C.check(`round ${round}: no image errors`, false, JSON.stringify(s));
    await rig.call('terminate', F);
    // clean up the round's files so compactions keep the image small
    await run(R, `rm -f /root/cr/w${round}-* /root/cr/big${round}-* /root/cr/r${round}-*`);
  }
  let s = await stat(R);
  let gens = (+String(s.file).split(' gen ')[1] || 0) - gen0;
  const roundGens = gens;
  for (let k = 0; gens < 1 && k < 12; k++) {
    await run(R, 'cd /root/cr && for j in 1 2 3; do head -c 6000000 /dev/zero | tr ' + "'\\0'" + ' x > .b && mv .b churn-$j-6000000; done');
    await run(R, 'rm -f /root/cr/churn-*');
    s = await stat(R); gens = (+String(s.file).split(' gen ')[1] || 0) - gen0;
  }
  console.log(`  compactions in the killed rounds: ${roundGens}${roundGens ? '' : ' (then forced by churn: ' + gens + ')'}`);
  console.log(`  kills ${kills}; image generations (compactions) ${gens}; torn bytes dropped (fresh kernels) ${torn}; survivor: torn ${s.torn} errors ${s.errors} conflicts ${s.conflicts}`);
  C.check('compactions happened during the rounds', gens >= 1, String(s.file));
  C.check('the survivor saw no image errors', s.errors === '0', JSON.stringify(s));
  const G = await boot();
  const v1 = await run(G, VERIFY + '; cd /root/cr && find . -type f | sort | xargs md5sum | md5sum'), v2 = await run(R, VERIFY + '; cd /root/cr && find . -type f | sort | xargs md5sum | md5sum');
  C.check('at the end a fresh kernel and the survivor have the same bytes', v1.out === v2.out && /bad 0/.test(v1.out), v1.out.slice(-200) + ' | ' + v2.out.slice(-200));
} catch (e) { C.check('no exception', false, e && e.stack || e); }
finally { await rig.close(); }
console.log(`\n${C.passed} passed, ${C.failed} failed`);
process.exit(C.failed ? 1 : 0);
