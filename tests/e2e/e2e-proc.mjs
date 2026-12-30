#!/usr/bin/env node
// What process viewers read, in the real kernel (headless Chromium): tests/c/src/28-caps.c built by
// the tab's own cc, openat from a /proc directory, /proc/<pid>/task, CPU times, /sys's CPU list.
//   node tests/e2e/e2e-proc.mjs
import fs from 'node:fs';
import path from 'node:path';
import { startRig, repoRoot } from '../lib/lib-kernel-rig.mjs';

const rig = await startRig({}), p = rig.page;
await p.evaluate(() => RIG.boot('k', {}));
const run = (sh, ms = 45000) => p.evaluate(([s, t]) => RIG.run('k', s, t), [sh, ms]);
let bad = 0;
const check = async (name, sh, re) => { const r = await run(sh), ok = r.code === 0 && re.test(r.out); if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n  code ${r.code}\n  ${r.out.trim()}\n  ${r.err.trim()}`}`); };

await check('CPU time and state', `(while :; do :; done) & P=$!; sleep 1; cat /proc/$P/stat; kill $P;
  set -- $(cat /proc/$$/stat); [ $# = 52 ] && echo fields; head -1 /proc/stat`, /\) R (\S+ ){10}[1-9]\d+ [\s\S]*fields\ncpu  [1-9]\d* 0 \d+ [1-9]/);
await check('/sys CPUs match nproc', '[ $(ls -d /sys/devices/system/cpu/cpu[0-9]* | wc -l) = $(nproc) ] && ls / | grep -x sys && cat /sys/devices/system/cpu/online && ! ls /sys/nope 2>/dev/null', /^sys\n0/);
await check('capabilities in status', 'grep Cap /proc/self/status', /CapInh:\t0{16}\nCapPrm:\t000001ffffffffff\nCapEff:\t000001ffffffffff\nCapBnd:\t000001ffffffffff/);
await check('openat from /proc, threads', `python3 -c '
import os, threading, time
d = os.open("/proc", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW); me = str(os.getpid())
q = os.open(me, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=d)
assert os.fstat(q).st_uid == 0
rd = lambda f: os.read(os.open(f, os.O_RDONLY, dir_fd=q), 4096).decode()
assert rd("stat").startswith(me + " (")
ev = threading.Event(); t = threading.Thread(target=ev.wait); t.start(); time.sleep(0.5)
ids = os.listdir("/proc/self/task"); print(ids)
assert len(ids) == 2 and me in ids and str(t.native_id) in ids, t.native_id
for i in ids: assert rd("task/%s/stat" % i).split()[0] == i and "Tgid:\\t" + me in rd("task/%s/status" % i)
assert rd("stat").split()[19] == "2", rd("stat")
assert "Thread-1" in rd("task/%d/comm" % t.native_id) and rd("comm") == "python3\\n", rd("comm")
ev.set(); t.join(); time.sleep(0.5); assert os.listdir("/proc/self/task") == [me]
print("OK")'`, /^OK$/m);
const src = fs.readFileSync(path.join(repoRoot, 'tests/c/src/28-caps.c'), 'utf8');
await check('capget/capset (28-caps.c)', `cat > /tmp/caps.c <<'EOC'\n${src}\nEOC\ncc /tmp/caps.c -o /tmp/caps && /tmp/caps`, /^PASS$/m);
await rig.close();
console.log(bad ? 'FAIL' : 'PASS'); process.exit(bad ? 1 : 0);
