// Memory vs speed of one walios kernel on typical agent commands, run in rounds with
// think-time gaps between them (packages reused across rounds). One fresh headless browser per
// run; prints per-command times per round and the browser's private memory after each round.
//
//   node tests/bench/mem-diet/ab.mjs <kernel dir> <label> [rounds=3] [gapMs=15000]
//   env RIG = path to tests/lib/_rig-img.mjs (default: this repo's)
import { execFileSync } from 'node:child_process'; import { pathToFileURL, fileURLToPath } from 'node:url'; import fs from 'node:fs'; import path from 'node:path';
const RIG = process.env.RIG || fileURLToPath(new URL('../../lib/_rig-img.mjs', import.meta.url));
const { startRig } = await import(pathToFileURL(RIG).href);
const [KDIR, LABEL = 'K', ROUNDS = '3', GAP = '15000'] = process.argv.slice(2);
const sl = (ms) => new Promise((r) => setTimeout(r, ms));

const CMDS = [
  ['ls', 'ls -l /etc | awk \'{print $1, $NF}\' | head -20'],
  ['grep -rn', 'grep -rn "def " /usr/lib/python3*/json 2>/dev/null | wc -l'],
  ['find', 'find /usr -name "*.py" 2>/dev/null | wc -l'],
  ['python json', 'python3 -c "import json,os;print(json.dumps(sorted(os.listdir(\'/\'))[:3]))"'],
  ['python csv', 'python3 -c "import csv,io;w=io.StringIO();csv.writer(w).writerows([[i,i*i] for i in range(500)]);print(len(w.getvalue()))"'],
  ['git', 'rm -rf /tmp/r && mkdir /tmp/r && cd /tmp/r && git init -q && echo hi > a && git add a && git -c user.name=x -c user.email=x@y commit -qm m && git log --oneline | wc -l && git status --short | wc -l'],
  ['awk|sort', 'cat /etc/passwd | awk -F: \'{print $1}\' | sort | head -3'],
  ['sed', 'printf "a\\nb\\nc\\n" | sed -n "2p"'],
  ['jq', 'echo \'{"a":[1,2,3]}\' | jq ".a|length"'],
  ['perl', 'perl -e "print 6*7, qq(\\n)"'],
];

// private memory of THIS run's browser processes (Windows): ms-playwright processes started after launch
// private memory of THIS run's browser only (Windows): the process tree under this node process
// (other headless browsers on the PC, e.g. another session's tests, are not counted)
const memMB = () => { try { const all = JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,PrivatePageCount | ConvertTo-Json -Compress'], { maxBuffer: 1 << 26 }).toString());
  const ids = new Set([process.pid]); let grew = true; while (grew) { grew = false; for (const p of all) if (!ids.has(p.ProcessId) && ids.has(p.ParentProcessId)) { ids.add(p.ProcessId); grew = true; } }
  return Math.round(all.filter((p) => ids.has(p.ProcessId) && p.ProcessId !== process.pid).reduce((a, p) => a + p.PrivatePageCount, 0) / 1048576); } catch (_) { return -1; } };

// walios assets (busybox, python, perl, git, rootfs...) from a local copy of the server's /walios
const PROD = process.env.WALIOS_ASSETS || 'C:/w/bench-ri/prod';
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7).split('?')[0]);
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel.split('?')[0]);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const DP = 9300 + Math.floor(Math.random() * 600);
const rig = await startRig({ kernels: { K: KDIR }, route, args: [`--remote-debugging-port=${DP}`] });
// force a full GC in the page and every worker (raw CDP, flattened sessions), so memory readings
// compare live memory rather than whenever V8 last collected
let cdp = null, cid = 0; const cpend = new Map();
async function gcAll() {
  if (!cdp) {
    const v = await (await fetch(`http://127.0.0.1:${DP}/json/version`)).json();
    cdp = new WebSocket(v.webSocketDebuggerUrl); await new Promise((r) => cdp.onopen = r);
    cdp.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && cpend.has(d.id)) { cpend.get(d.id)(d); cpend.delete(d.id); } };
  }
  const send = (method, params = {}, sessionId) => new Promise((r) => { const id = ++cid; cpend.set(id, r); cdp.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); setTimeout(() => { if (cpend.has(id)) { cpend.delete(id); r({}); } }, 10000); });
  const { result } = await send('Target.getTargets');
  for (const t of (result && result.targetInfos) || []) {
    if (t.type !== 'page' && t.type !== 'worker') continue;
    const a = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
    const sid = a.result && a.result.sessionId; if (!sid) continue;
    await send('HeapProfiler.collectGarbage', {}, sid);
    if (process.env.HEAPS) { const u = await send('Runtime.getHeapUsage', {}, sid); const k = t.url.split('/').pop().split('?')[0]; heaps[k] = heaps[k] || [0, 0, 0]; heaps[k][0]++; if (u.result) { heaps[k][1] += u.result.totalSize >> 20; heaps[k][2] += (u.result.backingStorageSize || 0) >> 20; } }
    await send('Target.detachFromTarget', { sessionId: sid });
  }
  await sl(1000);
}
let heaps = {};
const heapText = () => { const s = Object.entries(heaps).map(([k, [n, h, b]]) => `${k} x${n} heap ${h} buf ${b}`).join('; '); heaps = {}; return s; };
const memGC = async () => { await gcAll(); await gcAll(); const m = memMB(); if (process.env.HEAPS) console.log("    heaps: " + heapText()); return m; };
const out = { label: LABEL, rounds: [] }; const first = {}; let bad = 0;
const kstat = async () => (await rig.call('run', 'k', 'cat /proc/walios-mem', 20000)).out.trim().split('\n').join(', ');
try {
  const t0 = Date.now();
  await rig.call('boot', 'k', { opfs: false, base: '/k/K/' });
  console.log(`${LABEL} boot ${Date.now() - t0} ms, ${memMB()} MB`);
  for (let r = 1; r <= +ROUNDS; r++) {
    const times = [];
    for (const [name, sh] of CMDS) {
      const res = await rig.call('run', 'k', sh, 60000);
      times.push(res.ms);
      if (r === 1 && (res.code !== 0)) console.log(`  ! ${name} code ${res.code}: ${(res.err || res.out || '').slice(0, 160).replace(/\n/g, ' | ')}`);
      if (r === 1) first[name] = [res.code, res.out];
      else if (first[name][0] !== res.code || first[name][1] !== res.out) { bad++; console.log(`  !! ${name} round ${r} differs from round 1: code ${res.code}, out ${JSON.stringify((res.out || '').slice(0, 120))} err ${JSON.stringify((res.err || '').slice(0, 160))}`); }
    }
    await sl(1500);
    const m = await memGC();
    const ms = await kstat();
    out.rounds.push({ times, mem: m, ms });
    console.log(`${LABEL} round ${r}: total ${times.reduce((a, b) => a + b, 0)} ms, ${m} MB | ${CMDS.map(([n], i) => `${n} ${times[i]}`).join(', ')}`);
    console.log(`    kernel: ${ms}`);
    if (r < +ROUNDS) { await sl(+GAP); const m2 = await memGC(); console.log(`${LABEL} after ${+GAP / 1000} s idle: ${m2} MB | ${await kstat()}`); out.rounds[out.rounds.length - 1].idleMem = m2; }
  }
  if (process.env.STATS) {
    const du = await rig.call('run', 'k', 'du -sk /usr /lib /opt /tmp /root /etc /bin 2>/dev/null; du -sk / 2>/dev/null | tail -1', 60000);
    console.log('du KB:', du.out.replace(/\s+/g, ' '));
    const bs = await rig.browser.newBrowserCDPSession();
    const { targetInfos } = await bs.send('Target.getTargets');
    const by = {}; for (const t of targetInfos) { const k = t.type + ' ' + t.url.split('/').pop().split('?')[0]; by[k] = (by[k] || 0) + 1; }
    console.log('targets:', JSON.stringify(by));
  }
} finally { await rig.close(); }
out.bad = bad; console.log(`${LABEL} outputs differing from round 1: ${bad}`); console.log('JSON ' + JSON.stringify(out));
