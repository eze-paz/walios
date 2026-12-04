// /root in a shared disk image (KIMG): /root/sandpie on the OPFS bridge (scope 'sandpie'), the
// rest of /root in the image, shared by every kernel of the page.
//   node img-test.mjs <kernel dir> [phases: s,m,f,x,c,b] [trials]      NOCOI=1: in-process engine
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const { startRig, checker } = await import(pathToFileURL(process.env.RIG_LIB || 'C:/w/sp-shb/tests/walios/_rig-dsk.mjs').href);
const PROD = process.env.PROD || 'C:/w/bench-ri/prod';
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const PH = (process.argv[3] || 's,m,f,x,c,b').split(',');
const C = checker();
const rig = await startRig({ kernels: { K: process.argv[2] }, route, nocoi: !!process.env.NOCOI });
const IMG = { disk: '/root', opfs: '/root/sandpie' };
let kn = 0;
const boot = async () => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope: 'sandpie', base: '/k/K/' }); return id; };
const run = (id, c, ms) => rig.call('run', id, c, ms || 300000, IMG);
const fsop = (id, m) => rig.call('fsop', id, Object.assign({ disk: '/root', opfs: '/root/sandpie' }, m));
const clean = (s) => String(s || '').replace(/\[host\] (OPFS lazily|loaded|engine)[^\n]*\n/g, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const disk = async (id) => (await run(id, 'cat /proc/walios-disk')).out;
const field = (t, k) => { const m = new RegExp('^' + k + ' (.*)$', 'm').exec(t); return m ? m[1] : null; };
const SNAP = (d) => `cd ${d} && find . -path ./sandpie -prune -o -print | LC_ALL=C sort | while read f; do stat -c '%n %a %s %Y %F' "$f"; done; find . -path ./sandpie -prune -o -type f -print | LC_ALL=C sort | xargs md5sum`;
function diff(a, b) { const x = a.split('\n'), y = b.split('\n'); const out = []; for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) out.push('- ' + x[i] + '\n+ ' + y[i]); return out.slice(0, 12).join('\n'); }
try {
  if (PH.includes('s')) {
    console.log('== s: one kernel; /root in the image, /root/sandpie on OPFS');
    const a = await boot();
    let r = await run(a, String.raw`set -e; cd /root; mkdir -p proj/src; echo hello > proj/src/a.txt; ln -s src/a.txt proj/l; chmod 600 proj/src/a.txt; git init -q repo && cd repo && echo 1 > f && git add f && git -c user.email=a@b -c user.name=a commit -qm one; mkdir -p /root/sandpie/notes; echo app > /root/sandpie/notes/n.txt; grep -E ' /root' /proc/mounts`);
    C.check('setup; /root is the disk image, /root/sandpie the OPFS bridge', r.code === 0 && /\/root ext4/.test(r.out) && /\/root\/sandpie opfs/.test(r.out), r.out + clean(r.err));
    const ls = await rig.call('opfsList', 'sandpie/notes').catch((e) => String(e));
    C.check('a file in /root/sandpie is a plain OPFS file (sandpie/notes/n.txt)', JSON.stringify(ls) === '["n.txt"]', JSON.stringify(ls));
    const top = await rig.call('opfsList', '');
    C.check('/root/proj is NOT an OPFS file (it is in the image)', !top.includes('proj') && top.includes('.walios-image'), JSON.stringify(top));
    const A = (await run(a, SNAP('/root'))).out; await rig.call('terminate', a);
    const b = await boot(); await run(b, 'true');
    const B = (await run(b, SNAP('/root'))).out;
    C.check('a new kernel sees the same /root', A === B && /proj\/src\/a.txt/.test(B), diff(A, B));
    r = await run(b, 'cat /root/sandpie/notes/n.txt; cd /root/repo && git log --oneline | wc -l');
    C.check('/root/sandpie and the repo are there', r.out === 'app\n1\n', r.out + clean(r.err));
    await rig.call('terminate', b);
  }
  if (PH.includes('m')) {
    console.log('== m: two kernels at once (two conversations)');
    const a = await boot(), b = await boot();
    await run(a, 'rm -rf /root/shared; mkdir -p /root/shared; echo from-a > /root/shared/x');
    let r = await run(b, 'cat /root/shared/x');
    C.check('b sees what a wrote (catch-up at the start of its run)', r.out === 'from-a\n', r.out + clean(r.err));
    await run(b, 'echo from-b >> /root/shared/x; mkdir /root/shared/bdir; echo y > /root/shared/bdir/y');
    r = await run(a, 'cat /root/shared/x; cat /root/shared/bdir/y');
    C.check('a sees what b changed', r.out === 'from-a\nfrom-b\ny\n', r.out + clean(r.err));
    // both write at the same time, different files, for ~5 s
    const loop = (tag) => `cd /root/shared; i=0; while [ $i -lt 300 ]; do echo ${tag}$i > ${tag}$i; i=$((i+1)); done; echo done`;
    const [ra, rb] = await Promise.all([run(a, loop('a')), run(b, loop('b'))]);
    C.check('concurrent writers both finish', ra.out === 'done\n' && rb.out === 'done\n', ra.out + rb.out + clean(ra.err) + clean(rb.err));
    r = await run(a, 'cd /root/shared; ls | grep -c ^a[0-9]; ls | grep -c ^b[0-9]');
    const r2 = await run(b, 'cd /root/shared; ls | grep -c ^a[0-9]; ls | grep -c ^b[0-9]');
    C.check('after concurrent writes each kernel sees all 600 files', r.out === '300\n300\n' && r2.out === '300\n300\n', r.out + '|' + r2.out);
    // git in a, then git in b
    await run(a, 'cd /root && rm -rf g && git init -q g && cd g && echo 1 > f && git add f && git -c user.email=a@b -c user.name=a commit -qm one');
    r = await run(b, 'cd /root/g && echo 2 >> f && git -c user.email=a@b -c user.name=a commit -qam two && git log --oneline | wc -l');
    const r3 = await run(a, 'cd /root/g && git log --oneline | wc -l && git status --short | wc -l && git fsck --no-progress 2>&1 | head -2');
    C.check('a git repo committed to from two kernels in turn stays consistent', r.out === '2\n' && r3.out === '2\n0\n', r.out + '|' + r3.out + clean(r3.err));
    const A = (await run(a, SNAP('/root'))).out, B = (await run(b, SNAP('/root'))).out;
    await rig.call('terminate', a); await rig.call('terminate', b);
    const c = await boot(); await run(c, 'true'); const Cc = (await run(c, SNAP('/root'))).out;
    C.check('a, b and a fresh kernel all agree on /root', A === B && B === Cc, diff(A, B) + '\n' + diff(B, Cc));
    await rig.call('terminate', c);
  }
  if (PH.includes('f')) {
    console.log('== f: host file operations (the app\'s read_file / write_file)');
    const a = await boot(); await run(a, 'mkdir -p /root/hf; echo inside > /root/hf/k');
    const b = await boot();   // never ran a command: fsop mounts the image itself
    let r = await fsop(b, { op: 'read', path: '/root/hf/k' });
    C.check('read through fsop on a kernel that has not run anything', r.ok && r.text === 'inside\n', JSON.stringify(r));
    r = await fsop(b, { op: 'write', path: '/root/hf/new/w.txt', text: 'written by the app\n' });
    const ra = await run(a, 'cat /root/hf/new/w.txt');
    C.check('write through fsop; another kernel sees it', r.ok && ra.out === 'written by the app\n', JSON.stringify(r) + ra.out + clean(ra.err));
    r = await fsop(b, { op: 'list', path: '/root/hf' });
    C.check('list through fsop', r.ok && r.entries.map((e) => e.name + ':' + e.type).sort().join(',') === 'k:file,new:dir', JSON.stringify(r));
    r = await fsop(b, { op: 'read', path: '/root/sandpie/notes/n.txt' });
    C.check('fsop refuses /root/sandpie (that is plain OPFS)', !r.ok && /EXDEV/.test(r.error), JSON.stringify(r));
    await rig.call('terminate', a); await rig.call('terminate', b);
  }
  if (PH.includes('x')) {
    console.log('== x: a kernel killed mid-write');
    const a = await boot();
    await run(a, 'rm -rf /root/crash; mkdir -p /root/crash; echo base > /root/crash/base');
    const pr = run(a, 'cd /root/crash; i=0; while true; do echo "file $i" > f$i; i=$((i+1)); done', 60000);
    await sleep(3500); await rig.call('terminate', a); pr.catch(() => {});
    const b = await boot(); await run(b, 'true');
    const r = await run(b, `cd /root/crash && cat base && echo n=$(ls | grep -c "^f") && echo empty=$(find . -name 'f*' -size 0 | tr '\\n' ' ') && find . -name 'f*' -size +0 | xargs awk 'FNR==1 && $0 != "file " substr(FILENAME, 4) { print "BAD " FILENAME }' && ls | grep '^f' | sed 's/^f//' | sort -n | awk 'NR-1 != $1 { print "GAP at " NR-1; exit }'`, 600000);
    const n = +((/n=(\d+)/.exec(r.out) || [])[1] || -1), empt = ((/empty=(.*)/.exec(r.out) || [])[1] || '').trim().split(/\s+/).filter(Boolean);
    C.check('after a kill: image loads, saved files correct, no gaps, at most the last one empty', /^base\n/.test(r.out) && !/BAD|GAP/.test(r.out) && n > 0 && (empt.length === 0 || (empt.length === 1 && empt[0] === './f' + (n - 1))), r.out.slice(0, 500) + clean(r.err));
    console.log(`   saved before the kill: ${n}`);
    await run(b, 'rm -rf /root/crash'); await rig.call('terminate', b);
  }
  if (PH.includes('c')) {
    console.log('== c: compaction by one kernel while another has unsynced changes');
    const a = await boot(), b = await boot();
    await run(a, 'rm -rf /root/cp; mkdir -p /root/cp; echo keep > /root/cp/keep'); await run(b, 'true');
    // b leaves a background writer that changes a file after its run ends (unsynced until its next pass)
    for (let i = 0; i < 7; i++) await run(a, `head -c 3000000 /dev/urandom > /root/cp/big; echo ${i} > /root/cp/n`);
    const sa = await disk(a); console.log('   ' + field(sa, 'file') + ', compactions ' + field(sa, 'compactions') + ' (' + field(sa, 'compact_ms') + ' ms)');
    let r = await run(b, 'echo from-b > /root/cp/b; cat /root/cp/n; md5sum /root/cp/big | cut -c1-8');
    const ra = await run(a, 'cat /root/cp/b; cat /root/cp/n; md5sum /root/cp/big | cut -c1-8');
    C.check('compaction ran; the other kernel reloads and both agree', +field(sa, 'compactions') >= 1 && r.out.split('\n')[0] === '6' && ra.out === 'from-b\n' + r.out, r.out + '|' + ra.out + clean(r.err));
    await run(a, 'rm -rf /root/cp'); await rig.call('terminate', a); await rig.call('terminate', b);
  }
  if (PH.includes('b')) {
    console.log('== b: speed, /root (image) vs /root/sandpie (OPFS bridge) vs /tmp');
    const k = await boot();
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
    const DS = ['/root/bb', '/root/sandpie/bb', '/tmp/bb'], t = {};
    const TR = +(process.argv[4] || 3);
    for (let i = 0; i < TR; i++) for (const [n, f] of W) for (const D of (i % 2 ? [...DS].reverse() : DS)) {
      const r = await run(k, `mkdir -p ${D}; ${f(D)}`); ((t[n] ??= {})[D] ??= []).push(r.code === 0 ? r.ms : 'E' + r.code + ':' + clean(r.err).slice(-100)); }
    const med = (a) => { const s = a.filter((x) => typeof x === 'number').sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
    const tot = [0, 0, 0];
    console.log('   ' + 'workload'.padEnd(26) + ['image', 'bridge', 'tmp'].map((d) => d.padStart(10)).join(''));
    for (const [n] of W) { const m = DS.map((d) => med(t[n][d])); m.forEach((x, j) => tot[j] += x); console.log('   ' + n.padEnd(26) + m.map((x) => String(x).padStart(10)).join('') + '   ' + JSON.stringify(DS.map((d) => t[n][d].filter((x) => typeof x !== 'number')).flat())); }
    console.log('   ' + 'TOTAL'.padEnd(26) + tot.map((x) => String(x).padStart(10)).join('') + `   image = ${(tot[0] / tot[2]).toFixed(2)}x tmp, bridge = ${(tot[1] / tot[2]).toFixed(2)}x tmp`);
    const s = await disk(k); console.log('   passes ' + field(s, 'passes') + ', open ' + field(s, 'open_ms') + ' scan ' + field(s, 'scan_ms') + ' read ' + field(s, 'read_ms') + ' write ' + field(s, 'write_ms') + ' ms');
    await run(k, 'rm -rf /root/bb /root/sandpie/bb');
  }
} finally { await rig.close(); }
console.log(`\n${C.passed} passed, ${C.failed} failed`);
process.exit(C.failed ? 1 : 0);
