// Many kernels in one tab (a host gives each chat its own), in the room a phone's tab has: about 60 shared memories, against 125 in
// a desktop Chrome. Five chats at work on a phone refused each other every fork: "can't fork", then a shell that ended with 2 in
// 10 ms whatever it was asked (2026-12-31). Every command of every chat must end well; near the limit they wait for each other.
//   node tests/e2e/e2e-many-chats.mjs      (headless, about a minute; KERNEL_DIR=<an older kernel/> shows the failure)
//   CHATS=5 ROOM=60 SECS=20                only that case
import os from 'node:os';
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';
const c = checker(), E = process.env;
const cases = E.CHATS ? [[+E.CHATS, +(E.ROOM || 60), +(E.SECS || 20)]] : [[5, 60, 15], [12, 60, 15], [5, 25, 15]];
// what a host may run before each command: a fork whose error nobody sees (this is what made the failure silent)
const PRE = 'for f in /etc/k/*; do chmod 600 "$f"; done 2>/dev/null; ';
const JOBS = ['for i in 1 2 3 4 5 6; do echo "line $i" | sed s/line/x/ | tr x y | wc -c; done; echo ok',
  'mkdir -p /tmp/r && cd /tmp/r && git init -q . 2>&1; date +%N > f; git add f && git -c user.name=a -c user.email=a@b commit -qm x 2>&1 | tail -1; git log --oneline | head -3; echo ok',
  'python3 -c "import subprocess;print(subprocess.run([\'ls\',\'/\'],capture_output=True).returncode)" | cat; echo ok',
  'for i in 1 2 3 4; do (sleep 1; echo s$i) & done; wait; echo ok'];
const well = (r) => r.code === 0 && /ok\s*$/.test(r.out) && !/can't fork|OUT OF MEMORY/.test(r.err);
async function open(room) {
  const rig = await startRig();
  const n = await rig.page.evaluate((keep) => { const a = []; try { while (a.length < 2000) a.push(new WebAssembly.Memory({ initial: 1, maximum: 16384, shared: true })); } catch (_) {}
    const n = a.length; self.ballast = a.slice(0, Math.max(0, n - keep)); a.length = 0; for (let i = 0; i < 6; i++) new ArrayBuffer(64 << 20); return n; }, room);
  await rig.page.waitForTimeout(1500);
  return { rig, n };
}
for (const [chats, room, secs] of cases) {
  const { rig, n } = await open(room), low = setInterval(() => { if (os.freemem() < 1.2 * 2 ** 30) { console.log('PC GUARD: too little free memory, stopped'); rig.close().then(() => process.exit(3)); } }, 500);
  try {
    const ids = [...Array(chats).keys()].map((i) => 'c' + i), bad = [], ms = []; let total = 0;
    for (const id of ids) await rig.call('boot', id, {});
    await Promise.all(ids.map((id) => rig.call('run', id, 'mkdir -p /etc/k; echo a > /etc/k/1; echo b > /etc/k/2', 100000)));
    const t0 = Date.now();
    await Promise.all(ids.map(async (id, i) => { for (let j = i; Date.now() - t0 < secs * 1000 || j === i; j++) {
      const r = await rig.call('run', id, PRE + JOBS[j % JOBS.length], 100000); total++; ms.push(r.ms); if (!well(r)) bad.push(id + ' job ' + j % JOBS.length + ' ' + JSON.stringify(r).slice(0, 300)); } }));
    ms.sort((a, b) => a - b);
    console.log(`  ${chats} chats, room for ${Math.min(n, room)}: ${total} commands, ${bad.length} failed, median ${ms[ms.length >> 1]} ms, longest ${ms[ms.length - 1]} ms`);
    c.check(`${chats} chats in a tab with room for ${room}: every command ends well`, !bad.length, bad.slice(0, 4).join('\n'));
  } finally { clearInterval(low); await rig.close(); }
}
if (!E.CHATS) {   // one chat takes all there is, in programs that stay: the others still work, and its own end is clean
  const { rig } = await open(40);
  try {
    for (const id of ['hog', 'a', 'b']) await rig.call('boot', id, {});
    await rig.call('run', 'a', 'echo ok', 60000);
    const hog = rig.call('run', 'hog', 'for i in $(seq 1 200); do sleep 20 & done; wait; echo ok', 45000); await rig.page.waitForTimeout(6000);
    const r = await Promise.all(['a', 'b'].map((id) => rig.call('run', id, 'echo x | cat | wc -l; echo ok', 60000)));
    c.check('a chat that starts 200 programs at once leaves room for the others', r.every(well), JSON.stringify(r).slice(0, 900));
    const h = await hog; await rig.page.waitForTimeout(500);
    const after = await rig.call('run', 'hog', 'echo ok', 60000);
    c.check('ended by its host, that chat takes commands again', well(after), JSON.stringify([h.code, after]).slice(0, 900));
  } finally { await rig.close(); }
}
console.log(`\n${c.passed} passed, ${c.failed} failed`);
process.exit(c.failed ? 1 : 0);
