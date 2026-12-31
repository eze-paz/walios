// A program that exits inside a signal handler ends, every time.
//   BROWSER=chromium|webkit|firefox  node tests/e2e/e2e-exit-in-handler.mjs      (headless)
// ping without an answer prints its statistics and exits in its SIGALRM handler. When the guest had finished
// before the kernel looked, the kernel took the handler for returned and restarted the recvfrom: about 1 ping in
// 5 never ended (2026-12-31). The relay here is a dead one, so no ping is ever answered.
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';

const c = checker(), rig = await startRig({}), N = 15;
try {
  await Promise.all([0, 1, 2, 3].map(async (k) => {
    await rig.call('boot', 'k' + k, { wisp: 'ws://127.0.0.1:9/wisp' });
    const r = await rig.call('run', 'k' + k, `i=0; while [ $i -lt ${N} ]; do ping -c 1 -W 1 192.0.2.1 >/tmp/o; [ $? = 1 ] && grep -q '100% packet loss' /tmp/o && i=$((i+1)) || break; echo "n$i"; done`, 60000);
    c.check(`kernel ${k}: ${N} pings end with their statistics`, r.out.includes(`n${N}\n`), JSON.stringify({ code: r.code, out: r.out.slice(-60), err: (r.err || '').slice(-200) }));
  }));
} finally { await rig.close(); }
console.log(`\n${c.passed} passed, ${c.failed} failed`);
process.exit(c.failed ? 1 : 0);
