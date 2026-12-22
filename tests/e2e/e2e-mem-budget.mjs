// The tab's memory budget (wali-worker.js "THE TAB'S MEMORY BUDGET"): on iOS it is 1536 MB; here a
// smaller one is forced with footprintBudgetMB, so any browser can run this.
//   node tests/e2e/e2e-mem-budget.mjs            BROWSER=webkit for Safari's engine; ONLY=file,tab
// Each case has a browser of its own; they run at the same time (JOBS=n, default 3).
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const boot = (rig, id) => rig.call('boot', id, { wisp: false, opfs: false });
const run = (rig, id, sh, mb, ms = 40000) => rig.call('run', id, sh, ms, { footprintBudgetMB: mb });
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
  // a file in RAM past the budget: ENOSPC, the kernel lives, and removing it gives the room back
  async file(rig, t) {
    await boot(rig, 'k');
    const r = await run(rig, 'k', 'dd if=/dev/zero of=/tmp/a bs=1M count=600; echo "code $?"', 300);
    t.check('file: ENOSPC past the budget', /No space left/.test(r.out + r.err) && /code 1/.test(r.out), S(r));
    const q = await run(rig, 'k', 'n=$(stat -c %s /tmp/a); [ $n -gt 50000000 ] && [ $n -lt 300000000 ] && echo sane; rm /tmp/a; dd if=/dev/zero of=/tmp/b bs=1M count=100 2>/dev/null; stat -c %s /tmp/b', 300);
    t.check('file: removing it makes room again', /sane\s+104857600/.test(q.out), S(q));
    const g = await run(rig, 'k', 'rm /tmp/b; i=0; while [ $i -lt 200 ]; do i=$((i+1)); head -c 100000 /dev/urandom; done > /tmp/c; md5sum < /tmp/c; cat /tmp/c | md5sum; dd if=/tmp/c bs=777 2>/dev/null | md5sum; stat -c %s /tmp/c', 300);
    const l = g.out.trim().split(/\s*\n/);
    t.check('file: 20 MB through the paged store reads back the same', l.length === 4 && l[0] === l[1] && l[1] === l[2] && l[3] === '20000000', S(g));
  },
  // what can be made again goes before anything is refused
  async caches(rig, t) {
    await boot(rig, 'k');
    await run(rig, 'k', 'python3 -c 1; cd /tmp; git init -q r', 2000, 90000);
    await sleep(3500);   // a program started in the last 3 s is kept
    const r = await run(rig, 'k', 'dd if=/dev/zero of=/tmp/a bs=1M count=150 2>/dev/null; echo "code $?"; grep ^budget /proc/walios-mem; rm /tmp/a; python3 -c "print(6*7)"', 400, 60000);
    const freed = +(/relieved ([\d.]+)/.exec(r.out) || [])[1];
    t.check('caches: dropped, nothing refused', /code 0/.test(r.out) && freed > 0 && / refused 0/.test(r.out), S(r));
    t.check('caches: python runs again after its code was dropped', /\b42\b/.test(r.out), S(r));
  },
  // two kernels share it; a terminated one gives its share back
  async tab(rig, t) {
    await boot(rig, 'a'); await boot(rig, 'b');
    const a = await run(rig, 'a', 'dd if=/dev/zero of=/tmp/a bs=1M count=200 2>/dev/null; echo "code $?"; cat /proc/walios-mem > /dev/null', 500);
    t.check('tab: the first kernel fills 200 of 500 MB', /code 0/.test(a.out), S(a));
    const b = await run(rig, 'b', 'dd if=/dev/zero of=/tmp/b bs=1M count=200; echo "code $?"', 500);
    t.check('tab: the second one is refused the same', /code 1/.test(b.out), S(b));
    await rig.call('terminate', 'a'); await sleep(6500);
    const c = await run(rig, 'b', 'rm -f /tmp/b; dd if=/dev/zero of=/tmp/b bs=1M count=200 2>/dev/null; echo "code $?"', 500);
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
    const rig = await startRig({ kernelDir: process.env.KERNEL_DIR, userAgent: IPHONE });
    try { await Promise.race([CASES[c](rig, t), sleep(100000).then(() => { throw new Error('no answer in 100 s; ' + rig.logs.slice(-5).join(' | ')); })]); }
    catch (e) { t.check(c + ': ran', false, e && e.message); }
    await rig.close();
  }
}));
console.log(`${t.passed} passed, ${t.failed} failed in ${Math.round((Date.now() - t0) / 1000)} s`);
process.exit(t.failed ? 1 : 0);
