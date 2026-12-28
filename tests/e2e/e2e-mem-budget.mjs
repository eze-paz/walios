// The tab's memory budget (wali-worker.js "THE TAB'S MEMORY BUDGET"): on iOS it is 1536 MB; here a
// smaller one is forced with footprintBudgetMB, so any browser can run this.
//   node tests/e2e/e2e-mem-budget.mjs            BROWSER=webkit for Safari's engine; ONLY=file,disk
// Each case has a browser of its own; they run at the same time (JOBS=n, default 3).
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const boot = (rig, id) => rig.call('boot', id, { wisp: false, opfs: false });
const run = (rig, id, sh, mb, ms = +process.env.RUN_MS || 40000) => rig.call('run', id, sh, ms, { footprintBudgetMB: mb });
// n files of 200 KB: too small for the disk, so they stay in RAM
const SMALL = (dir, n) => `mkdir -p ${dir}; i=0; c=0; while [ $i -lt ${n} ]; do i=$((i+1)); head -c 200000 /dev/zero > ${dir}/$i || { c=1; break; }; done; echo "code $c"`;
const S = (r) => JSON.stringify(r).slice(0, 700);

const CASES = {
  // a program past its own 128 MB (iOS) gets MemoryError, and the next commands still start
  async ownmax(rig, t) {
    await boot(rig, 'k');
    const r = await rig.call('run', 'k', `python3 -c "
try: bytearray(400 << 20); print('allocated')
except MemoryError: print('MemoryError')"; echo next | cat`, 60000);
    t.check('ownmax: MemoryError, then a pipeline starts', r.code === 0 && /MemoryError\s+next/.test(r.out), S(r));
  },
  // small files stay in RAM: ENOSPC past the budget, the kernel lives, and removing them gives the room back
  async file(rig, t) {
    await boot(rig, 'k');
    const r = await run(rig, 'k', SMALL('/tmp/s', 2000), 300);
    t.check('file: ENOSPC past the budget', /No space left|I\/O error/.test(r.out + r.err) && /code 1/.test(r.out), S(r));
    const q = await run(rig, 'k', 'n=$(ls /tmp/s | wc -l); [ $n -gt 200 ] && [ $n -lt 1500 ] && echo sane; rm -r /tmp/s; ' + SMALL('/tmp/s', 400), 300);
    t.check('file: removing them makes room again', /sane\s+code 0/.test(q.out), S(q));
  },
  // a big scratch file goes to the disk: twice the budget fits, and every way to change it works
  async disk(rig, t) {
    await boot(rig, 'k');
    const r = await run(rig, 'k', `dd if=/dev/zero bs=1M count=600 2>/dev/null | tr '\\0' x > /tmp/a; echo "code $?"; stat -c %s /tmp/a; md5sum < /tmp/a; dd if=/dev/zero bs=1M count=600 2>/dev/null | tr '\\0' x | md5sum; grep '^held\\|^budget' /proc/walios-mem`, 300);
    const l = r.out.split('\n'), files = +(/ files ([\d.]+)/.exec(r.out) || [])[1];
    t.check('disk: 600 MB with a 300 MB budget reads back the same', l[0] === 'code 0' && l[1] === '629145600' && l[2] && l[2] === l[3], S(r));
    t.check('disk: at most 64 MB of it is in RAM', files > 0 && files < 80 && / refused 0/.test(r.out), S(r));
    const w = await rig.call('run', 'k', `cat > /tmp/t.py <<'E'
import os, random, hashlib
random.seed(7); N = 100 << 20
f = open('/tmp/b', 'w+b'); blk = random.randbytes(1 << 20); want = {}
for i in range(100): f.write(bytes([i]) + blk[1:])
def at(o, n):   # what those bytes were when written
    out = bytearray()
    while n: i, k = o >> 20, o & 0xfffff; m = min(n, (1 << 20) - k); out += (bytes([i]) + blk[1:])[k:k + m]; o += m; n -= m
    return bytes(out)
bad = 0; taken = []
for _ in range(300):
    n = random.randrange(1, 200000); o = random.randrange(0, N - n)
    if any(a < o + n and o < b for a, b in taken): continue
    d = random.randbytes(n); f.seek(o); f.write(d); taken.append((o, o + n)); want[o] = d
f.flush()
for o, d in want.items(): f.seek(o); bad += f.read(len(d)) != d
for _ in range(300):
    o = random.randrange(0, N - 5000)
    if any(a < o + 5000 and o < b for a, b in taken): continue
    f.seek(o); bad += f.read(5000) != at(o, 5000)
print('bad', bad, 'writes', len(want))
f.truncate(1500000); f.truncate(3000000); f.seek(1500000); print('zeros', f.read() == bytes(1500000))
f.seek(200 << 20); f.write(b'end'); f.flush(); f.seek(150 << 20); print('hole', f.read(9) == bytes(9), os.path.getsize('/tmp/b') == (200 << 20) + 3)
g = os.open('/tmp/b', os.O_RDONLY); os.unlink('/tmp/b'); print('unlinked', os.pread(g, 3, 200 << 20))
E
python3 /tmp/t.py`, 60000, { footprintBudgetMB: 400 });
    t.check('disk: random writes, truncate, holes, an unlinked open file', /bad 0 writes \d\d/.test(w.out) && /zeros True\s+hole True True\s+unlinked b'end'/.test(w.out), S(w));
    const m = await run(rig, 'k', `head -c 150000000 /tmp/a > /tmp/0; cp /tmp/0 /tmp/c && cmp /tmp/0 /tmp/c && mv /tmp/c /tmp/d && echo y >> /tmp/d && tail -c 3 /tmp/d; rm /tmp/d; cp /bin/busybox /tmp/x 2>/dev/null; : > /tmp/a; stat -c %s /tmp/a; i=0; while [ $i -lt 5 ]; do i=$((i+1)); dd if=/dev/zero of=/tmp/e bs=1M count=200 2>/dev/null || echo bad; rm /tmp/e; done; sleep 1; grep ^budget /proc/walios-mem`, 400);
    t.check('disk: copy, append, empty, and 5 x 200 MB made and removed', /^xy\n0\nbudget/.test(m.out), S(m));
    console.log('       ' + (/swap .*/.exec(m.out) || [''])[0] + ' MB in the disk file at the end');
  },
  // the browser gives no more disk: ENOSPC as before, and what is on the disk already stays good (Chromium only: quota by CDP)
  async full(rig, t) {
    if ((process.env.BROWSER || 'chromium') !== 'chromium') return;
    const c = await rig.page.context().newCDPSession(rig.page);
    await c.send('Storage.overrideQuotaForOrigin', { origin: new URL(rig.page.url()).origin, quotaSize: 150e6 });
    await boot(rig, 'k'); await run(rig, 'k', 'sleep 1', 300);
    const r = await run(rig, 'k', `dd if=/dev/zero bs=1M count=600 2>/dev/null | tr '\\0' x > /tmp/a; echo "code $?"; n=$(stat -c %s /tmp/a); echo $n; md5sum < /tmp/a; dd if=/dev/zero bs=1M count=600 2>/dev/null | tr '\\0' x | head -c $n | md5sum; rm /tmp/a; echo ok | cat`, 300);
    const l = r.out.split('\n');
    t.check('full: ENOSPC when the disk is full too, nothing lost', l[0] === 'code 1' && +l[1] > 150e6 && +l[1] < 500e6 && l[2] === l[3] && l[4] === 'ok', S(r));
  },
  // the disk file of a kernel that is gone is removed by the next one
  async clean(rig, t) {
    const list = () => rig.page.evaluate(async () => { const o = []; try { for await (const n of (await (await navigator.storage.getDirectory()).getDirectoryHandle('walios-pkgtar')).keys()) if (n.startsWith('swap-')) o.push(n); } catch (_) {} return o; });
    for (const k of ['a', 'b']) { await boot(rig, k); await run(rig, k, 'dd if=/dev/zero of=/tmp/a bs=1M count=100 2>/dev/null; sleep 1', 400); }
    const two = await list(); await rig.call('terminate', 'a'); await sleep(1500);
    await boot(rig, 'c'); await run(rig, 'c', 'sleep 1', 400); const after = await list();
    const b = await run(rig, 'b', 'md5sum < /tmp/a; dd if=/dev/zero bs=1M count=100 2>/dev/null | md5sum', 400), l = b.out.split('\n');
    t.check('clean: one disk file per living kernel', two.length === 2 && after.length === 2 && two.filter((n) => after.includes(n)).length === 1, S([two, after]));
    t.check('clean: the other kernel keeps its own', l[0] && l[0] === l[1], S(b));
  },
  // what can be made again goes before anything is refused
  async caches(rig, t) {
    await boot(rig, 'k');
    await run(rig, 'k', 'python3 -c 1; cd /tmp; git init -q r', 2000, 90000);
    await sleep(3500);   // a program started in the last 3 s is kept
    const r = await run(rig, 'k', SMALL('/tmp/s', 550) + '; grep ^budget /proc/walios-mem; rm -r /tmp/s; python3 -c "print(6*7)"', 400, 60000);
    const freed = +(/relieved ([\d.]+)/.exec(r.out) || [])[1];
    t.check('caches: dropped, nothing refused', /code 0/.test(r.out) && freed > 0 && / refused 0/.test(r.out), S(r));
    t.check('caches: python runs again after its code was dropped', /\b42\b/.test(r.out), S(r));
  },
  // two kernels share it; a terminated one gives its share back
  async tab(rig, t) {
    await boot(rig, 'a'); await boot(rig, 'b');
    const a = await run(rig, 'a', SMALL('/tmp/s', 1000) + '; cat /proc/walios-mem > /dev/null', 500);
    t.check('tab: the first kernel fills 200 of 500 MB', /code 0/.test(a.out), S(a));
    const b = await run(rig, 'b', SMALL('/tmp/s', 1000), 500);
    t.check('tab: the second one is refused the same', /code 1/.test(b.out), S(b));
    await rig.call('terminate', 'a'); await sleep(6500);
    const c = await run(rig, 'b', 'rm -r /tmp/s; ' + SMALL('/tmp/s', 1000), 500);
    t.check('tab: once the first is gone, it is not', /code 0/.test(c.out), S(c));
  },
  // a pipe's writer waits for its reader
  async pipe(rig, t) {
    await boot(rig, 'k');
    const r = await run(rig, 'k', `head -c 30000000 /dev/urandom > /tmp/x; md5sum < /tmp/x; cat /tmp/x | (sleep 1; cat) | md5sum
yes | head -n 3 | tr '\\n' ' '; echo
timeout 1 sh -c 'cat /tmp/x | sleep 30' ; echo "timeout $?"
(cat /tmp/x; echo done >&2) 2>/tmp/e | head -c 5 > /dev/null; echo "closed reader ok"
mkfifo /tmp/f; (sleep 1; cat /tmp/f | wc -c) & cat /tmp/x > /tmp/f; wait
v=$(cat /tmp/x | tr -dc a | wc -c); [ $v -gt 0 ] && echo "subst ok"`, 600, 40000);
    const l = r.out.split('\n');
    t.check('pipe: 30 MB to a slow reader arrives whole', l[0] && l[0] === l[1], S(r));
    t.check('pipe: yes | head ends', /y y y/.test(r.out), S(r));
    t.check('pipe: a waiting writer can be killed', /timeout (124|143)/.test(r.out), S(r));
    t.check('pipe: a reader that leaves frees the writer', /closed reader ok/.test(r.out), S(r));
    t.check('pipe: a named pipe', /\b30000000\b/.test(r.out) && /subst ok/.test(r.out), S(r));
  },
};

const t = checker(), only = process.env.ONLY ? process.env.ONLY.split(',') : Object.keys(CASES);
const todo = only.slice(), t0 = Date.now();
await Promise.all(Array.from({ length: +(process.env.JOBS || 3) }, async () => {
  for (let c; (c = todo.shift());) {
    const rig = await startRig({ kernelDir: process.env.KERNEL_DIR, userAgent: IPHONE, persist: true });
    try { await Promise.race([CASES[c](rig, t), sleep(100000).then(() => { throw new Error('no answer in 100 s; ' + rig.logs.slice(-5).join(' | ')); })]); }
    catch (e) { t.check(c + ': ran', false, e && e.message); }
    await rig.close();
  }
}));
console.log(`${t.passed} passed, ${t.failed} failed in ${Math.round((Date.now() - t0) / 1000)} s`);
process.exit(t.failed ? 1 : 0);
