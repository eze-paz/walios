// Disk image spike (KDI): correctness across kernel restarts, crash recovery, second tab,
// load time, and speed vs /root (OPFS bridge) and /tmp (RAM).
//   node dsk-test.mjs <kernel dir> [phases: c,x,t,l,b] [trials]
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const { startRig, checker } = await import(pathToFileURL((process.env.RIG_LIB || 'C:/w/sp-main/tests/walios/lib-kernel-rig.mjs')).href);
const PROD = process.env.PROD || 'C:/w/bench-ri/prod';
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const PH = (process.argv[3] || 'c,x,t,l,b').split(',');
const C = checker();
const rig = await startRig({ kernels: { K: process.argv[2] }, route, nocoi: !!process.env.NOCOI });
const DISK = { disk: '/data' };
let kn = 0;
const boot = async (opfs) => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: !!opfs, base: '/k/K/' }); return id; };
const run = (id, c, ms) => rig.call('run', id, c, ms || 300000, DISK);
const clean = (s) => String(s || '').replace(/\[host\] (OPFS lazily|loaded|engine)[^\n]*\n/g, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const disk = async (id) => (await run(id, 'cat /proc/walios-disk')).out;
const field = (t, k) => { const m = new RegExp('^' + k + ' (.*)$', 'm').exec(t); return m ? m[1] : null; };
const SNAP = `cd /data && find . | LC_ALL=C sort | while read f; do stat -c '%n %a %s %Y %F %u %g' "$f"; done; find . -type f | LC_ALL=C sort | xargs md5sum; find . -type l | LC_ALL=C sort | while read l; do echo "$l -> $(readlink "$l")"; done`;
try {
  if (PH.includes('c')) {
    console.log('== c: contents survive a new kernel');
    const a = await boot();
    let r = await run(a, 'true'); C.check('mount message', /disk image mounted at \/data/.test(r.err), r.err);
    r = await run(a, String.raw`set -e; cd /data; mkdir -p d1/d2 empty; echo hello > d1/a.txt; printf 'x\000y' > d1/d2/bin; head -c 3000000 /dev/urandom > big; ln -s d1/a.txt link; chmod 600 d1/a.txt; chmod 711 d1/d2; touch -d '2020-01-02 03:04:05' d1/d2/bin;
      echo one > mv-src; mv mv-src mv-dst; mkdir gone; echo z > gone/z; rm -rf gone; echo keep > rep; rm rep; mkdir rep; echo in > rep/x;
      dd if=/dev/zero of=sparse bs=1 count=1 seek=2000000 2>/dev/null; truncate -s 100 d1/a.txt;
      git init -q repo && cd repo && for i in 1 2 3 4 5; do echo $i > f$i; done && git add -A && git -c user.email=a@b -c user.name=a commit -qm one && git mv f1 g1 && echo 9 >> f2 && git -c user.email=a@b -c user.name=a commit -qam two && git status --short | wc -l`);
    C.check('setup ran', r.code === 0 && r.out.trim() === '0', clean(r.err) + r.out);
    const A = (await run(a, SNAP)).out;
    const sa = await disk(a); console.log('   ' + field(sa, 'last'));
    await rig.call('terminate', a);
    const b = await boot();
    r = await run(b, 'true'); console.log('   ' + (r.err.match(/disk image[^\n]*/) || [''])[0]);
    const B = (await run(b, SNAP)).out;
    C.check('same tree, modes, sizes, mtimes, contents and links after a new kernel', A === B && A.length > 200, diff(A, B));
    r = await run(b, 'cd /data/repo && git fsck --no-progress 2>&1 | head -3; git log --oneline | wc -l; git status --short | wc -l');
    C.check('git repo intact (fsck clean, 2 commits, clean status)', r.out.trim() === '2\n0', r.out + clean(r.err));
    // more changes in b, then a third kernel
    r = await run(b, 'cd /data && rm -rf d1 && mv repo repo2 && echo new > d0 && chmod 4755 d0 && cd repo2 && echo 7 > f7 && git add f7 && git -c user.email=a@b -c user.name=a commit -qm three && echo ok');
    const B2 = (await run(b, SNAP)).out; await rig.call('terminate', b);
    const c = await boot(); await run(c, 'true');
    const C2 = (await run(c, SNAP)).out;
    C.check('second round of changes (rm -rf, dir rename, setuid, commit) survives too', B2 === C2 && !/^\.\/d1[ /]/m.test(C2), diff(B2, C2));
    r = await run(c, 'cd /data/repo2 && git fsck --no-progress 2>&1 | head -3; git log --oneline | wc -l');
    C.check('renamed repo intact (3 commits)', r.out.trim() === '3', r.out);
    const sc = await disk(c); console.log('   image: ' + field(sc, 'bytes') + ' bytes, ' + field(sc, 'records') + ' records, load ' + field(sc, 'load_ms') + ' ms');
    await rig.call('terminate', c);
  }
  if (PH.includes('x')) {
    console.log('== x: crash in the middle of writing');
    const a = await boot();
    await run(a, 'rm -rf /data/crash; mkdir -p /data/crash; echo base > /data/crash/base');
    // writes for ~6 s (3 ticks), each file's content names itself; the kernel is killed at 3.5 s
    const pr = run(a, 'cd /data/crash; i=0; while true; do echo "file $i" > f$i; i=$((i+1)); done', 60000);
    await sleep(3500); await rig.call('terminate', a); pr.catch(() => {});
    const b = await boot(); let r = await run(b, 'true'); console.log('   ' + (r.err.match(/disk image[^\n]*/) || [''])[0]);
    // every saved file must hold its own name; at most one (the one being written at the last
    // sync) may be empty, as after a crash on Linux; and the numbers must have no gaps
    r = await run(b, `cd /data/crash && cat base && echo n=$(ls | grep -c "^f") && echo empty=$(find . -name 'f*' -size 0 | tr '\\n' ' ') && find . -name 'f*' -size +0 | xargs awk 'FNR==1 && $0 != "file " substr(FILENAME, 4) { print "BAD " FILENAME ": " $0 }' && ls | grep '^f' | sed 's/^f//' | sort -n | awk 'NR-1 != $1 { print "GAP at " NR-1; exit }'`, 600000);
    const n = +((/n=(\d+)/.exec(r.out) || [])[1] || -1), empt = ((/empty=(.*)/.exec(r.out) || [])[1] || '').trim().split(/\s+/).filter(Boolean);
    const okEmpty = empt.length === 0 || (empt.length === 1 && empt[0] === './f' + (n - 1));
    C.check('after a kill mid-write: the image loads, earlier data intact, every saved file correct, no gaps (at most the last one empty)', /^base\n/.test(r.out) && !/BAD|GAP/.test(r.out) && okEmpty && n > 0, r.out.slice(0, 600) + clean(r.err));
    console.log(`   files saved before the kill: ${n} (lost at most the last ${2} s of writes)`);
    await rig.call('terminate', b);
  }
  if (PH.includes('t')) {
    console.log('== t: a second kernel while the first holds the image');
    const a = await boot(); await run(a, 'echo first > /data/tab');
    const b = await boot(); const r = await run(b, 'cat /data/tab 2>&1; echo rc=$?');
    C.check('the second kernel does not corrupt the image (it reports the image busy)', /unavailable/.test(r.err), r.out + clean(r.err));
    console.log('   second kernel saw: ' + JSON.stringify(r.out.trim()));
    await rig.call('terminate', b);
    const r2 = await run(a, 'cat /data/tab'); C.check('the first kernel still has it', r2.out === 'first\n', r2.out);
    await rig.call('terminate', a);
  }
  if (PH.includes('l')) {
    console.log('== l: load time of a big image (3000 files, ~30 MB)');
    const a = await boot();
    let r = await run(a, 'rm -rf /data/big; mkdir -p /data/big; cd /data/big; head -c 10000 /dev/urandom > s; for d in 0 1 2 3 4 5 6 7 8 9; do mkdir $d; i=0; while [ $i -lt 300 ]; do cp ../big/s $d/f$i 2>/dev/null || cp s $d/f$i; i=$((i+1)); done; done; find . -type f | wc -l; du -sk . | cut -f1', 600000);
    console.log('   wrote ' + r.out.replace(/\n/g, ' ') + ' (' + r.ms + ' ms)');
    let s = await disk(a); console.log('   ' + field(s, 'last'));
    await rig.call('terminate', a);
    for (let i = 0; i < 3; i++) {
      const b = await boot(); const t0 = Date.now(); r = await run(b, 'true'); const ms = Date.now() - t0;
      s = await disk(b); console.log(`   boot+mount+true ${ms} ms; load ${field(s, 'load_ms')} (read ${field(s, 'read_ms')}, replay ${field(s, 'replay_ms')}) ms, ${field(s, 'bytes')} bytes, ${field(s, 'entries')} entries`);
      r = await run(b, 'echo x > /data/big/touch'); s = await disk(b); console.log('   one small write in that tree: ' + field(s, 'last'));
      await rig.call('terminate', b);
    }
    const c = await boot(); await run(c, 'rm -rf /data/big'); await rig.call('terminate', c);
  }
  if (PH.includes('p')) {
    console.log('== p: compaction (log > 8 MB and > 3x the live data)');
    const a = await boot();
    await run(a, 'rm -rf /data/cp; mkdir -p /data/cp; echo keep > /data/cp/keep');
    let s0 = await disk(a);
    for (let i = 0; i < 6; i++) await run(a, `head -c 3000000 /dev/urandom > /data/cp/big; echo ${i} > /data/cp/n`);
    const s1 = await disk(a); console.log(`   gen ${field(s0, 'file')} -> ${field(s1, 'file')}, compactions ${field(s1, 'compactions')} (${field(s1, 'compact_ms')} ms), image ${field(s1, 'bytes')} bytes`);
    const A = (await run(a, 'cd /data/cp && md5sum big keep n')).out; await rig.call('terminate', a);
    const b = await boot(); await run(b, 'true'); const B = (await run(b, 'cd /data/cp && md5sum big keep n')).out; const s2 = await disk(b);
    C.check('compaction ran, and the compacted image loads with the latest contents', +field(s1, 'compactions') >= 1 && A === B && /keep/.test(B), A + '\n' + B + '\n' + s2);
    console.log(`   after reload: ${field(s2, 'file')}, ${field(s2, 'bytes')} bytes`);
    await run(b, 'rm -rf /data/cp'); await rig.call('terminate', b);
  }
  if (PH.includes('b')) {
    console.log('== b: speed, /data vs /root vs /tmp (interleaved, median)');
    const k = await boot(true);
    const loop = (n, b) => `i=0; while test $i -lt ${n}; do ${b}; i=$((i+1)); done`;
    const W = [
      ['write 200 small files', (D) => `rm -rf ${D}/w; mkdir -p ${D}/w; ${loop(200, `echo $i > ${D}/w/f$i`)}`],
      ['cat 200 files', (D) => `cat ${D}/w/* >/dev/null`],
      ['grep -r 200 files', (D) => `grep -r 99 ${D}/w >/dev/null; true`],
      ['rm -rf 200 files', (D) => `rm -rf ${D}/w`],
      ['git init+add+commit 100', (D) => `rm -rf ${D}/g; mkdir -p ${D}/g; cd ${D}/g && ${loop(100, 'echo $i > f$i')} && git init -q && git add -A && git -c user.email=a@b -c user.name=a commit -qm x`],
      ['git status x5', (D) => `cd ${D}/g && ${loop(5, 'git status --short >/dev/null')}`],
      ['write 1 MB x 20', (D) => `mkdir -p ${D}/b; ${loop(20, `head -c 1000000 /dev/zero > ${D}/b/x$i`)}; rm -rf ${D}/b`],
    ];
    const DS = ['/data/bb', '/root/bb', '/tmp/bb'], t = {};
    const TR = +(process.argv[4] || 3);
    for (let i = 0; i < TR; i++) for (const [n, f] of W) for (const D of (i % 2 ? [...DS].reverse() : DS)) {
      const r = await run(k, `mkdir -p ${D}; ${f(D)}`); ((t[n] ??= {})[D] ??= []).push(r.code === 0 ? r.ms : 'E' + r.code + ':' + clean(r.err).slice(-100)); }
    const med = (a) => { const s = a.filter((x) => typeof x === 'number').sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
    const tot = [0, 0, 0];
    console.log('   ' + 'workload'.padEnd(26) + DS.map((d) => d.padStart(10)).join(''));
    for (const [n] of W) { const m = DS.map((d) => med(t[n][d])); m.forEach((x, j) => tot[j] += x); console.log('   ' + n.padEnd(26) + m.map((x) => String(x).padStart(10)).join('') + '   ' + JSON.stringify(DS.map((d) => t[n][d].filter((x) => typeof x !== 'number')).flat())); }
    console.log('   ' + 'TOTAL'.padEnd(26) + tot.map((x) => String(x).padStart(10)).join('') + `   /data = ${(tot[0] / tot[2]).toFixed(2)}x /tmp, /root = ${(tot[1] / tot[2]).toFixed(2)}x /tmp`);
    const s = await disk(k); console.log('   syncs ' + field(s, 'syncs') + ', scan ' + field(s, 'scan_ms') + ' ms, encode ' + field(s, 'enc_ms') + ' ms, io ' + field(s, 'io_ms') + ' ms, compactions ' + field(s, 'compactions') + ' (' + field(s, 'compact_ms') + ' ms), image ' + field(s, 'bytes') + ' bytes');
  }
} finally { await rig.close(); }
function diff(a, b) { const x = a.split('\n'), y = b.split('\n'); const out = []; for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) out.push('- ' + x[i] + '\n+ ' + y[i]); return out.slice(0, 12).join('\n'); }
console.log(`\n${C.passed} passed, ${C.failed} failed`);
process.exit(C.failed ? 1 : 0);
