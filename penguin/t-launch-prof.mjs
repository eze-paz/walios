// node -r ./pw-159.cjs t-launch-prof.mjs [seconds]: where the CPU goes while x11-live.mjs's desktop starts (Chromium only). A Chrome trace with V8's
// sampling profiler on every thread (the page, the kernel's and the programs' workers), for the first <seconds> after the page opens; prints the
// functions with the most samples (self time), summed over all threads, and per thread kind. EXP= and the other settings of x11-live.mjs apply.
import './queue.mjs';
import fs from 'node:fs'; import { spawn } from 'node:child_process'; import { createRequire } from 'node:module';
const secs = +(process.argv[2] || 9);
const url = await new Promise((ok, no) => { const c = spawn(process.execPath, ['x11-live.mjs', '0'], { stdio: ['ignore', 'pipe', 'inherit'] }); let o = ''; process.on('exit', () => c.kill('SIGKILL'));
  c.stdout.on('data', (b) => { o += b; const m = /open (http:\S+)/.exec(o); if (m) ok(m[1]); }); c.on('exit', (x) => no(new Error('server exited ' + x))); });
const b = await createRequire(import.meta.url)('playwright').chromium.launch({ headless: true }), pg = await b.newPage({ viewport: { width: 1280, height: 800 } });
await b.startTracing(pg, { path: 'prof-trace.json', categories: ['disabled-by-default-v8.cpu_profiler', 'v8.execute', '__metadata'] });
await pg.goto(url, { waitUntil: 'commit' }); await new Promise((r) => setTimeout(r, secs * 1000)); await b.stopTracing(); await b.close();
const ev = JSON.parse(fs.readFileSync('prof-trace.json', 'utf8')), E = ev.traceEvents || ev, tname = {};
for (const e of E) if (e.name === 'thread_name') tname[e.pid + ':' + e.tid] = e.args.name;
// ProfileChunk: nodes (id, callFrame, parent) and samples (node ids) per profile id; self time = samples on a node
const nodes = {}, self = {}, byThread = {}; let total = 0;
for (const e of E) { if (e.name !== 'ProfileChunk') continue; const id = e.pid + ':' + e.id, d = e.args.data, th = tname[e.pid + ':' + e.tid] || 'thread ' + e.tid;
  for (const n of d.cpuProfile?.nodes || []) (nodes[id] ||= {})[n.id] = n.callFrame;
  for (const s of d.cpuProfile?.samples || []) { const f = nodes[id]?.[s]; const k = f ? (f.functionName || '(anon)') + (f.url ? ' ' + f.url.split('/').pop().slice(0, 30) : '') : '?'; self[k] = (self[k] || 0) + 1; total++;
    const kind = /Worker|worker/i.test(th) ? 'worker' : th; (byThread[kind] ||= {})[k] = (byThread[kind][k] || 0) + 1; } }
const top = (m, n) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => String(v).padStart(7) + '  ' + k).join('\n');
console.log('samples ' + total + ' in ' + secs + ' s (all threads)\n' + top(self, 45));
for (const [k, m] of Object.entries(byThread)) console.log('== ' + k + ' (' + Object.values(m).reduce((a, b) => a + b, 0) + ')\n' + top(m, 8));
fs.rmSync('prof-trace.json', { force: true }); process.exit(0);
