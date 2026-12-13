// Concurrent conversations: old engine (/root on the OPFS bridge) vs new engine (/root in the disk image).
//   node conc-test.mjs <kernel dir> [old|new] [N list, e.g. 1,2,4]      NOCOI=1: in-process engine
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const { startRig } = await import(pathToFileURL(process.env.RIG_LIB || 'C:/w/sp-shb/tests/walios/_rig-dsk.mjs').href);
const PROD = process.env.PROD || 'C:/w/bench-ri/prod';
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const MODE = process.argv[3] || 'new', NS = (process.argv[4] || '1,2,4').split(',').map(Number);
const rig = await startRig({ kernels: { K: process.argv[2] }, route, nocoi: !!process.env.NOCOI });
const NEW = MODE === 'new';
const EXTRA = NEW ? { disk: '/root', opfs: '/root/sandpie' } : { opfs: '/root' };
let kn = 0;
const boot = async () => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope: NEW ? 'sandpie' : '', base: '/k/K/' }); return id; };
const run = (id, c, ms) => rig.call('run', id, c, ms || 240000, EXTRA);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const errs = [];
const ck = (r, what) => { if (r.code) errs.push(what + ': exit ' + r.code + ' ' + String(r.err || '').slice(-160)); return r; };
// one conversation's turn: write, git, edit, search (what an agent does in its own folder)
const work = (d) => `set -e; rm -rf ${d}; mkdir -p ${d}; cd ${d}; i=0; while [ $i -lt 60 ]; do printf 'line %s TODO\\n' $i > f$i.txt; i=$((i+1)); done;
git init -q; git add -A; git -c user.email=a@b -c user.name=a commit -qm one; sed -i s/TODO/DONE/ f1*.txt; git -c user.email=a@b -c user.name=a commit -qam two;
grep -l DONE *.txt | wc -l > /dev/null; cat *.txt > /dev/null; git log --oneline | wc -l`;
try {
  console.log(`== ${MODE} engine (${NEW ? '/root = disk image' : '/root = OPFS bridge'}), ${process.env.NOCOI ? 'in-process' : 'worker'} engine`);
  for (const N of NS) {
    const ks = []; for (let i = 0; i < N; i++) ks.push(await boot());
    await Promise.all(ks.map((k) => run(k, 'true')));   // mount/load
    // 1. N conversations each doing a turn of work at the same time (2 rounds, keep the 2nd)
    let wall = 0, per = [];
    for (let round = 0; round < 2; round++) {
      const t0 = Date.now();
      const rs = await Promise.all(ks.map((k, i) => run(k, work(`/root/c${N}_${i}`))));
      wall = Date.now() - t0; per = rs.map((r, i) => (ck(r, `work c${i}`), r.ms));
      rs.forEach((r, i) => { if (r.out.trim() !== '2') errs.push(`N=${N} c${i} git log ${JSON.stringify(r.out)}`); });
    }
    // 2. a quick command in conversation 0 while the others work (interactive latency)
    let lat = [];
    if (N > 1) {
      await run(ks[0], `mkdir -p /root/q; echo hi > /root/q/x`);
      const bg = Promise.all(ks.slice(1).map((k, i) => run(k, work(`/root/c${N}_${i + 1}`))));
      const until = Date.now() + 4000;
      while (Date.now() < until) { const r = ck(await run(ks[0], 'cat /root/q/x'), 'quick'); lat.push(r.ms); }
      await bg;
    } else { for (let i = 0; i < 10; i++) lat.push((await run(ks[0], 'cat /root/c1_0/f1.txt')).ms); }
    // 3. every conversation sees every other's files
    const seen = await Promise.all(ks.map((k) => run(k, `n=0; for d in /root/c${N}_*; do n=$((n + $(ls $d | grep -c '^f'))); done; echo $n`)));
    const want = 60 * N, see = seen.map((r) => +r.out.trim());
    if (see.some((x) => x !== want)) errs.push(`N=${N} visibility: want ${want}, got ${see.join(',')}`);
    // 4. the same file appended to by every conversation at once (N x 40 lines)
    let lines = '-';
    if (N > 1) {
      await run(ks[0], `rm -f /root/shared.log; touch /root/shared.log`);
      await Promise.all(ks.map((k) => run(k, 'true')));
      await Promise.all(ks.map((k, i) => run(k, `i=0; while [ $i -lt 40 ]; do echo c${i}-$i >> /root/shared.log; i=$((i+1)); done`)));
      const c = await Promise.all(ks.map((k) => run(k, 'wc -l < /root/shared.log')));
      lines = c.map((r) => r.out.trim()).join(',') + ` (want ${40 * N})`;
    }
    console.log(`   N=${N}: wall ${wall} ms, per-conv ${per.join('/')} ms; quick cmd med ${med(lat)} max ${Math.max(...lat)} ms (n=${lat.length}); visible ${see.join(',')}/${want}; same-file appends ${lines}`);
    if (NEW) { const s = (await run(ks[0], 'cat /proc/walios-disk')).out; const g = (k) => (new RegExp('^' + k + ' (.*)$', 'm').exec(s) || [])[1];
      console.log(`         image: passes ${g('passes')} opens ${g('opens')} handoffs ${g('handoffs')} scan ${g('scan_ms')} read ${g('read_ms')} write ${g('write_ms')} errors ${g('errors')}`); }
    for (const k of ks) await rig.call('terminate', k);
    await (async () => { const k = await boot(); await run(k, 'rm -rf /root/c* /root/q /root/shared.log'); await rig.call('terminate', k); })();
  }
} finally { await rig.close(); }
console.log(errs.length ? 'ERRORS:\n  ' + errs.slice(0, 20).join('\n  ') : 'no errors');
