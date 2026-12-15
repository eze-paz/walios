// The disk image's contents on demand (wali-worker.js "contents on demand"): with shared handles a
// kernel keeps no file bytes in RAM and reads them by range from the image. Checks what that path
// changes: replay in windows (a file bigger than the window), appends and truncations of files
// whose bytes are not in RAM, the resident budget (eviction), compaction streamed from the old
// image file, and a file held open across two compactions.
//   node tests/e2e/e2e-image-lazy.mjs <walios kernel dir> [assets dir]
import fs from 'node:fs'; import path from 'node:path';
import { startRig, checker, repoRoot } from '../lib/_rig-img.mjs';

const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const PROD = path.resolve(process.argv[3] || process.env.WALIOS_ASSETS || 'C:/w/bench-ri/prod-img');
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
const boot = async () => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope: 'app', base: '/k/K/' }); return id; };
// NOSHARE=1: no shared handles even on Chromium -- blob reads, with Chromium's File invalidation (as WebKit's)
const IMG = (o) => Object.assign({ disk: '/root', opfs: '/root/app' }, process.env.NOSHARE === '1' ? { diskShare: false } : {}, o || {});
// A process that could not start for want of memory (this browser holds ~15 kernels by the end)
// is the test rig's ceiling, not the image's: the command runs again, and every retry is logged.
let retries = 0;
const run = async (id, c, o) => { for (let i = 0; ; i++) { const r = await rig.call('run', id, c, 180000, IMG(o));
  if (i >= 3 || !/failed to start: WebAssembly\.Memory|could not allocate memory/.test(String(r.err || ''))) return r;
  retries++; console.log('  (retry: a process of ' + id + ' could not start for want of memory)'); await new Promise((res) => setTimeout(res, 2000)); } };
const show = (r) => JSON.stringify(r.out).slice(0, 300) + ' ' + String(r.err || '').slice(0, 300);
const stat = async (id, o) => { let r = await run(id, 'cat /proc/walios-disk', o); if (!/^compactions /m.test(r.out)) { console.log('  (stat of ' + id + ' had no compactions line: ' + show(r) + '; read again)'); r = await run(id, 'cat /proc/walios-disk', o); } const m = {}; for (const l of r.out.split('\n')) { const i = l.indexOf(' '); if (i > 0) m[l.slice(0, i)] = l.slice(i + 1); } return m; };
const SUMS = 'cd /root/lz && find . -type f | sort | xargs md5sum | md5sum';
try {
  const A = await boot(), B = await boot();
  let r = await run(A, 'set -e; mkdir -p /root/lz/s; echo one > /root/lz/f1; head -c 6000000 /dev/urandom > /root/lz/big; for i in $(seq 40); do head -c 3000 /dev/urandom > /root/lz/s/$i; done; echo held-bytes > /root/lz/hold.txt; ' + SUMS);
  const sum0 = r.out; C.check('setup', r.code === 0 && sum0.length > 30, show(r));
  const sa = await stat(A);
  // without shared handles or blob reads contents stay in RAM: the checks of the on-demand path are
  // skipped then, every other check runs
  const SH = sa.shared === '1' || sa.blob === '1', onlySh = (name, ok, info) => SH ? C.check(name, ok, info) : console.log('  skip ' + name + ' (no shared handles)');
  if (/chromium/.test(process.env.RIG_BROWSER || 'chromium') && process.env.NOSHARE !== '1') C.check('shared handles in use (Chromium)', sa.shared === '1', JSON.stringify(sa));
  else C.check('contents on demand by blob reads (no shared handles)', sa.blob === '1', JSON.stringify(sa));
  r = await run(B, SUMS);
  C.check('another kernel reads the same bytes (from the image, by range)', r.out === sum0, show(r));
  const sb = await stat(B);
  onlySh('... with none of them in its RAM', sb.resident === '0' && +sb.lazy_reads > 40, JSON.stringify(sb));
  const F = await boot();
  r = await run(F, SUMS);
  C.check('a fresh kernel replays a record bigger than the replay window (6 MB file)', r.out === sum0, show(r));

  // appends to a file whose bytes are not in RAM, both ways
  r = await run(B, 'echo two >> /root/lz/f1');
  r = await run(A, 'echo three >> /root/lz/f1; cat /root/lz/f1');
  C.check('appends from two kernels keep both', r.out === 'one\ntwo\nthree\n', show(r));
  r = await run(B, 'cat /root/lz/f1');
  C.check('... seen by the other kernel', r.out === 'one\ntwo\nthree\n', show(r));
  // truncation of a file not in RAM
  r = await run(A, ': > /root/lz/f1; cat /root/lz/f1 | wc -c; truncate -s 5 /root/lz/hold.txt 2>/dev/null || dd if=/dev/null of=/root/lz/hold.txt bs=1 seek=5 2>/dev/null; cat /root/lz/hold.txt');
  C.check('truncations of image files', r.out === '0\nheld-', show(r));
  r = await run(B, 'wc -c < /root/lz/f1; cat /root/lz/hold.txt; echo; echo back > /root/lz/f1; echo held-bytes > /root/lz/hold.txt');
  C.check('... seen by the other kernel', r.out === '0\nheld-\n', show(r));

  // appends to a big file not in RAM wait as a tail: the file is never read in
  r = await run(F, 'for i in $(seq 200); do echo line$i >> /root/lz/big; done; tail -n 1 /root/lz/big; wc -c < /root/lz/big; md5sum < /root/lz/big');
  const bigOut = r.out;
  C.check('200 appends to a 6 MB file', /^line200\n(\d+)\n/.test(r.out) && +r.out.split('\n')[1] === 6000000 + [...Array(200)].reduce((a, _, i) => a + 5 + String(i + 1).length, 0), show(r));   // 'line<i>\n'
  const sf = await stat(F);
  onlySh('... without reading it into RAM', sf.resident === '0', JSON.stringify(sf));
  r = await run(B, 'tail -n 1 /root/lz/big; wc -c < /root/lz/big; md5sum < /root/lz/big');
  C.check('... the other kernel has the same file', r.out === bigOut, show(r));

  // a program and a script stored in the image, run by a kernel that has neither in RAM: the exec
  // checks read a header by range, the binary is read once (not once per check)
  // (GNU sed: programs on PATH are small stubs, so its wasm comes in through OPFS)
  await rig.page.evaluate(async () => {
    const b = await (await fetch('/cdn/pkgs/sed.wasm')).arrayBuffer();
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('app', { create: true });
    const w = await (await d.getFileHandle('prog.wasm', { create: true })).createWritable();
    await w.write(b); await w.close();
  });
  r = await run(A, 'cp /root/app/prog.wasm /root/lz/prog && chmod +x /root/lz/prog && printf "#!/bin/sh\\necho script-ok\\n" > /root/lz/s.sh && chmod +x /root/lz/s.sh && wc -c < /root/lz/prog');
  const progSize = +r.out.trim();
  const E = await boot();
  const e0 = await stat(E);
  r = await run(E, 'echo ho | /root/lz/prog s/o/i/; /root/lz/s.sh');
  const e1 = await stat(E);
  const readB = +e1.lazy_bytes - +e0.lazy_bytes;
  C.check('a binary and a script run from the image', r.out === 'hi\nscript-ok\n', show(r));
  onlySh('... the binary read about once', progSize > 10000 && readB < 1.6 * progSize, `size ${progSize}, read ${readB}`);

  // the resident budget: files this kernel wrote stay in RAM up to m.diskCache, then only in the image
  const D = await boot(), SMALL = { diskCache: 65536 };
  r = await run(D, 'set -e; mkdir -p /root/lz/ev; for i in $(seq 30); do head -c 8192 /dev/urandom > /root/lz/ev/$i; done; cat /root/lz/ev/* | md5sum', SMALL);
  const evSum = r.out;
  const sd = await stat(D, SMALL);
  onlySh('over the budget, saved files leave RAM', +sd.evicted > 0 && +sd.resident <= 65536, JSON.stringify(sd));
  r = await run(D, 'cat /root/lz/ev/* | md5sum', SMALL);
  C.check('... and read back the same', r.out === evSum && evSum.length > 30, show(r));
  r = await run(D, 'echo x >> /root/lz/ev/1; tail -c 2 /root/lz/ev/1', SMALL);
  C.check('an evicted file can be written again', r.out === 'x\n', show(r));

  // two kernels rewrite one file between their passes: neither version is lost
  await run(A, 'echo base > /root/lz/c.txt');
  await run(B, 'cat /root/lz/c.txt');   // B has it
  await Promise.all([
    run(B, 'sleep 1; echo from-b > /root/lz/c.txt; sleep 5'),   // B's tick passes run while it sleeps
    new Promise((res) => setTimeout(res, 300)).then(() => run(A, 'echo from-a > /root/lz/c.txt')),
  ]);
  r = await run(A, 'cat /root/lz/c.txt; cat /root/lz/c.txt.conflict-*');
  C.check('a file both rewrote: one version in place, the other beside it', r.out === 'from-b\nfrom-a\n', show(r));
  r = await run(A, 'rm -f /root/lz/c.txt*');

  // a file held open across two compactions (the old image file is emptied by the second)
  const sumH = (await run(A, 'cat /root/lz/hold.txt')).out;
  r = await run(A, 'rm -f /root/lz/held-out.txt; (exec 3</root/lz/hold.txt; sleep 30; cat <&3 > /root/lz/held-out.txt) > /dev/null 2>&1 &');
  const churn = async (id) => { for (let i = 0; i < 4; i++) await run(id, 'head -c 6000000 /dev/urandom > /root/lz/churn'); await run(id, 'rm -f /root/lz/churn'); };
  await churn(B);
  for (let i = 1; i <= kn; i++) await run('k' + i, 'true').catch(() => {});   // every kernel sees the compacted image (A rebuilds its tree); none is left on the old file, so the next compaction may empty it
  await churn(B);             // the second compaction empties the file A's held file pointed into
  const sB = await stat(B);
  C.check('two compactions happened', +sB.compactions >= 2, JSON.stringify(sB));
  r = await run(A, 'for i in $(seq 60); do test -s /root/lz/held-out.txt && break; sleep 1; done; cat /root/lz/held-out.txt');
  C.check('the held file still reads its bytes', r.out === sumH && sumH === 'held-bytes\n', show(r) + ' want ' + JSON.stringify(sumH));
  r = await run(A, 'rm -f /root/lz/held-out.txt; ' + SUMS); const sumA = r.out;
  r = await run(B, SUMS); const sumB2 = r.out;
  const G = await boot();
  r = await run(G, SUMS);
  C.check('after compactions every kernel (and a fresh one) has the same bytes', sumA === sumB2 && sumB2 === r.out && sumA.length > 30, [sumA, sumB2, r.out].join(' | '));
  const sg = await stat(G);
  onlySh('... the fresh kernel still keeps no contents in RAM', sg.resident === '0', JSON.stringify(sg));

  // a kernel that writes nothing runs no pass: across two compactions by another kernel its reads
  // must stay right (the second compaction would empty the file its extents point into)
  const Dn = await boot();
  r = await run(Dn, 'true');   // D has the index, no contents in RAM
  const want = (await run(G, SUMS)).out;
  const c0 = +(await stat(B)).compactions;
  const longD = run(Dn, 'sleep 45; ' + SUMS);   // reads only after the churn below, with no pass of its own
  await new Promise((res) => setTimeout(res, 2000));
  await churn(B); await run(B, 'cd /root/lz && for f in $(find . -type f); do echo changed-by-b >> $f; done'); await churn(B);   // every file changed: a rewritten image file has other bytes at the old places
  const c1 = +(await stat(B)).compactions;
  r = await longD;
  C.check('a kernel with no pass across two compaction rounds by another reads the right bytes', r.out === want && want.length > 30, show(r) + ' want ' + want + ' compactions ' + c0 + '->' + c1);
  C.check('... and the image file it reads from was not emptied under it (at most one compaction)', c1 - c0 <= 1, c0 + '->' + c1);
  r = await run(Dn, SUMS); const wantNew = (await run(G, SUMS)).out;
  C.check('... and after its next pass it has the new bytes, as every kernel', r.out === wantNew && wantNew !== want, show(r));

  // a file written through a descriptor held open across a reload (another kernel compacted):
  // every write after the reload must still reach the image
  const Wk = await boot();
  r = await run(Wk, 'rm -f /root/lz/w.txt /root/lz/w-done; (exec 3>/root/lz/w.txt; echo one >&3; sleep 20; echo two >&3; exec 3>&-; touch /root/lz/w-done) > /dev/null 2>&1 &');
  await new Promise((res) => setTimeout(res, 2500));
  const gn = async () => +((await stat(B)).file || '').split(' gen ')[1]; const wc0 = await gn();   // the image's generation (any kernel's compaction moves it)
  for (let i = 1; i <= kn; i++) if ('k' + i !== Wk) await run('k' + i, 'true').catch(() => {});
  for (let i = 0; i < 5 && (await gn()) <= wc0; i++) { await churn(B); await run(B, 'true'); }
  const wc1 = await gn();
  C.check('... (the image was compacted while the descriptor was open)', wc1 > wc0, 'gen ' + wc0 + '->' + wc1);
  r = await run(Wk, 'for i in $(seq 40); do test -e /root/lz/w-done && break; sleep 1; done; cat /root/lz/w.txt');
  C.check('a descriptor held open across a reload: the process sees its writes', r.out === 'one\ntwo\n', show(r));
  const Gw = await boot();
  r = await run(Gw, 'cat /root/lz/w.txt');
  C.check('... and the image has every write made after the reload (a fresh kernel reads them)', r.out === 'one\ntwo\n', show(r));
  // the same for files the image does not list yet when the reload comes: a writer that keeps
  // creating files (tar, a clone) -- the pass that sees the compaction finds one just created and
  // not saved yet, or renamed since its last save; only this kernel's own records put it back
  const Wq = await boot();
  r = await run(Wq, 'rm -rf /root/lz/q /root/lz/q-done; mkdir -p /root/lz/q; (cd /root/lz/q; for i in $(seq 250); do exec 3>$i.tmp; echo a >&3; sleep 0.1; mv $i.tmp $i; sleep 0.1; echo b >&3; exec 3>&-; done; touch /root/lz/q-done) > /dev/null 2>&1 &');
  const gq0 = await gn();
  for (let i = 1; i <= kn; i++) if ('k' + i !== Wq) await run('k' + i, 'true').catch(() => {});
  for (let i = 0; i < 5 && (await gn()) <= gq0; i++) { await churn(B); await run(B, 'true'); }
  const gq1 = await gn();
  const QCHK = 'cd /root/lz/q; ls | wc -l; for f in *; do test "$(cat $f)" = "$(printf "a\\nb")" || echo BAD $f; done | head -5';
  r = await run(Wq, 'for i in $(seq 120); do test -e /root/lz/q-done && break; sleep 1; done; test -e /root/lz/q-done && echo done; ' + QCHK);
  C.check('... (the image was compacted while that writer ran)', gq1 > gq0 && /^done\n/.test(r.out), 'gen ' + gq0 + '->' + gq1 + ' ' + show(r));
  C.check('a writer creating and renaming files across a compaction: every write kept (process)', r.out === 'done\n250\n', show(r));
  const Gq = await boot();
  r = await run(Gq, QCHK);
  C.check('... and in the image (a fresh kernel)', r.out === '250\n', show(r));
  await run(Gq, 'rm -rf /root/lz/q /root/lz/q-done');

  // a reload that fails midway (a read error) must not save the half-built tree: the next pass
  // would otherwise delete from the image every file not rebuilt yet
  const Fk = await boot();
  await run(Fk, 'true');
  const gf0 = await gn();
  for (let i = 1; i <= kn; i++) if ('k' + i !== Fk) await run('k' + i, 'true').catch(() => {});
  for (let i = 0; i < 5 && (await gn()) <= gf0; i++) { await churn(B); await run(B, 'true'); }
  const wantF = (await run(B, SUMS)).out;
  r = await run(Fk, 'echo f-local > /root/lz/f-local.txt', { diskFailReload: 5 });   // the run's first pass reloads and fails after 5 records
  C.check('... (the reload failed midway)', /reload failed midway/.test(r.err || ''), show(r));
  r = await run(Fk, 'sleep 3; ' + SUMS + '; ls /root/lz/s | wc -l; cat /root/lz/f-local.txt');
  const wantF2 = (await run(B, SUMS + '; ls /root/lz/s | wc -l')).out;   // the image now, with f-local.txt
  const Gf = await boot();
  const rg = await run(Gf, SUMS + '; ls /root/lz/s | wc -l; cat /root/lz/f-local.txt');
  await run(Gf, 'rm -f /root/lz/f-local.txt');
  C.check('after a reload failed midway, the image keeps every file (a fresh kernel)', wantF.length > 30 && /\n40\n$/.test(wantF2) && rg.out === wantF2 + 'f-local\n', show(rg) + ' want ' + JSON.stringify(wantF2));
  C.check('... and the kernel that failed has them all too, with its own new file', r.out === wantF2 + 'f-local\n', show(r));

  // a file moved out of /root (same RAM filesystem: a rename keeps its on-demand extents) across
  // this kernel's own two compactions, then moved back: its bytes must stay its own
  await run(B, 'head -c 300000 /dev/urandom > /root/lz/mvx.bin; mkdir -p /root/lz/mvd; head -c 200000 /dev/urandom > /root/lz/mvd/y.bin');
  const M = await boot();
  r = await run(M, 'true');   // M has the index only: the files are on demand
  const mvSum = (await run(M, 'cat /root/lz/mvx.bin /root/lz/mvd/y.bin | md5sum')).out;
  const Mk = await boot();
  r = await run(Mk, 'true');
  r = await run(Mk, 'mv /root/lz/mvx.bin /tmp/mvx.bin && mv /root/lz/mvd /tmp/mvd && echo moved');
  const m0 = +(await stat(Mk)).compactions;
  // first through a reload (other kernels compact), then through Mk's own compactions (the others gone)
  const others = async () => { for (let i = 1; i <= kn; i++) if ('k' + i !== Mk) await run('k' + i, 'true').catch(() => {}); };
  for (let k = 0; k < 2; k++) { await others(); for (let i = 0; i < 4; i++) await run(Mk, 'head -c 6000000 /dev/urandom > /root/lz/churn'); await run(Mk, 'rm -f /root/lz/churn'); }
  r = await run(Mk, 'cat /tmp/mvx.bin /tmp/mvd/y.bin | md5sum');
  C.check('files moved out of /root keep their bytes across other kernels compactions', r.out === mvSum, show(r) + ' want ' + mvSum);
  for (let i = 1; i <= kn; i++) if ('k' + i !== Mk) await rig.call('terminate', 'k' + i).catch(() => {});
  await new Promise((res) => setTimeout(res, 1000));
  for (let k = 0; k < 2; k++) { for (let i = 0; i < 4; i++) await run(Mk, 'head -c 6000000 /dev/urandom > /root/lz/churn'); await run(Mk, 'rm -f /root/lz/churn'); }
  console.log('  (Mk compactions ' + m0 + ' -> ' + (+(await stat(Mk)).compactions) + ')');
  const m1 = +(await stat(Mk)).compactions;
  r = await run(Mk, 'cat /tmp/mvx.bin /tmp/mvd/y.bin | md5sum');
  C.check('files moved out of /root keep their bytes across the kernel own compactions too', r.out === mvSum && mvSum.length > 30, show(r) + ' want ' + mvSum + ' compactions ' + m0 + '->' + m1);
  r = await run(Mk, 'mv /tmp/mvx.bin /root/lz/mvx.bin && mv /tmp/mvd /root/lz/mvd && echo back');
  const Gm = await boot();
  r = await run(Gm, 'cat /root/lz/mvx.bin /root/lz/mvd/y.bin | md5sum');
  C.check('... and moved back, the image has them right (a fresh kernel reads them)', r.out === mvSum, show(r) + ' want ' + mvSum);
  C.check('... (Mk compacted the image itself at least twice)', m1 - m0 >= 2, m0 + '->' + m1);
} catch (e) { C.check('no exception', false, e.stack); }
finally { await rig.close(); }
console.log(`\n${C.passed} passed, ${C.failed} failed`);
process.exit(C.failed ? 1 : 0);
