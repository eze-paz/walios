// Many short commands in one tab: does memory level off? SAB is walios's only engine, so every
// command is a Web Worker plus a shared wasm memory; a leak per process adds up over a long
// session. Each round runs ROUND_CMDS short processes (sh -c, pipelines, python3 -c, git
// --version); after each round the test reads the browser's memory, and at the end it compares
// the late rounds with the early ones.
//
//   node tests/e2e/e2e-soak-churn.mjs        (headless; KERNEL_DIR / WALIOS_ASSETS as lib-kernel-rig)
//   ROUNDS=20  rounds (default 20, about 700 processes)
//   SLOPE_KB=50  pass if memory grows by less than this many KB per process from the warm rounds on
//
// Memory = the OS's private bytes of this test's own browser processes (its tree only: other
// browsers on the PC are not counted), plus the kernel's own /proc/walios-mem "procs" line.
// Playwright/DevTools itself adds some growth per command (2026-12-09: ~0.5 MB per command in a
// Playwright-driven page): the slope here is an upper bound for walios.
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';
import { execFileSync } from 'node:child_process';

const ROUNDS = +(process.env.ROUNDS || 20), SLOPE_KB = +(process.env.SLOPE_KB || 50);
const t = checker();

// private bytes (MB) of this test's browser (Windows): the process launched with TAG on its command
// line and every process under it (renderer, GPU, utility). PrivatePageCount is in bytes.
const TAG = '--walios-soak-' + process.pid;
function treeMB() {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process -Filter \"name='chrome-headless-shell.exe' or name='chrome.exe'\" | Select-Object ProcessId,ParentProcessId,PrivatePageCount,CommandLine | ConvertTo-Json -Compress"],
      { encoding: 'utf8', windowsHide: true });
    let list = JSON.parse(out || '[]'); if (!Array.isArray(list)) list = [list];
    const root = list.find((p) => (p.CommandLine || '').includes(TAG)); if (!root) return -1;
    const set = new Set([root.ProcessId]); let grew = true;
    while (grew) { grew = false; for (const p of list) if (set.has(p.ParentProcessId) && !set.has(p.ProcessId)) { set.add(p.ProcessId); grew = true; } }
    let b = 0, n = 0; for (const p of list) if (set.has(p.ProcessId)) { b += +p.PrivatePageCount || 0; n++; }
    treeMB.n = n; return Math.round(b / 1048576);
  } catch (_) { return -1; }
}

const ROUND = [
  'i=0; while [ $i -lt 20 ]; do sh -c true; i=$((i+1)); done',
  'for i in 1 2 3 4 5 6; do echo a$i | grep a | wc -c > /dev/null; done',
  'python3 -c "print(1)" > /dev/null; python3 -c "import json; json.dumps([1])" > /dev/null',
  'git --version > /dev/null 2>&1 || true',
  'echo round-ok',
].join('; ');
const ROUND_CMDS = 20 + 6 * 3 + 2 + 1;

const rig = await startRig({ kernelDir: process.env.KERNEL_DIR, args: [TAG] });
try {
  await rig.call('boot', 'k', { wisp: false, opfs: false });
  const rows = [];
  for (let r = 1; r <= ROUNDS; r++) {
    const t0 = Date.now();
    const x = await rig.call('run', 'k', ROUND, 120000);
    if (x.code !== 0 || !/round-ok/.test(x.out || '')) { t.check(`round ${r} ran`, false, JSON.stringify(x).slice(0, 300)); break; }
    const ms = Date.now() - t0;
    await new Promise((res) => setTimeout(res, 1500));   // let exited workers settle
    const k = await rig.call('run', 'k', 'grep -E "^(procs|spares|recycled) " /proc/walios-mem | tr "\\n" " "', 30000);
    const mb = treeMB();
    rows.push({ r, n: r * ROUND_CMDS, mb, ms, k: (k.out || '').trim() });
    console.log(`round ${String(r).padStart(2)}: ${String(r * ROUND_CMDS).padStart(4)} processes, ${ms} ms, browser private ${mb} MB (${treeMB.n} processes) | ${(k.out || '').trim()}`);
  }
  if (rows.length === ROUNDS) {
    t.check('every round ran', true);
    // slope from the warm rounds on (round 4: caches, pools and the first python are in)
    const warm = rows.slice(3), early = warm.slice(0, 3), late = warm.slice(-3);
    const avg = (a) => a.reduce((s, x) => s + x.mb, 0) / a.length;
    const kbPer = ((avg(late) - avg(early)) * 1024) / ((late[1].n - early[1].n) || 1);
    const peak = Math.max(...rows.map((x) => x.mb));
    console.log(`early ${avg(early).toFixed(0)} MB, late ${avg(late).toFixed(0)} MB, peak ${peak} MB; growth ${kbPer.toFixed(1)} KB per process; at that rate 10,000 processes add ${(kbPer * 10000 / 1024).toFixed(0)} MB`);
    t.check(`memory levels off (growth ${kbPer.toFixed(1)} KB per process < ${SLOPE_KB})`, kbPer < SLOPE_KB);
  }
} finally { await rig.close(); }
console.log(`${t.passed} passed, ${t.failed} failed`);
process.exit(t.failed ? 1 : 0);
