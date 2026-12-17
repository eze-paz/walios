// node trace-py.mjs trace.json: what each worker did, from a TRACE=file run: time in Linux, reading and compiling programs, making instances, and the program's own wasm.
import fs from 'node:fs'; import { CODES } from './patch-trace.mjs';
const a = JSON.parse(fs.readFileSync(process.argv[2])), ev = []; for (let i = 0; i + 3 < a.length; i += 4) if (a[i + 2]) ev.push({ t: a[i], w: a[i + 1], c: CODES[a[i + 2]], v: a[i + 3] });
ev.sort((x, y) => x.t - y.t); const T0 = ev[0].t, by = new Map(); for (const e of ev) { if (!by.has(e.w)) by.set(e.w, []); by.get(e.w).push(e); }
const min = +(process.argv[3] || 100);
for (const [w, l] of by) { let run = null; const runs = []; for (const e of l) { if (e.c === 'compile>') runs.push(run = { w, t: e.t, own: 0, sys: 0, n: 0, per: {}, read: 0, comp: 0, inst: 0, last: e }); if (!run) continue; const d = e.t - run.last.t, p = run.last.c;
    if (p === 'sys<' || p === 'call' || p === 'enter') run.own += d; else if (p === 'sys>') { if (e.c === 'sys<') { run.sys += d; run.n++; const q = run.per[e.v] ||= [0, 0]; q[0]++; q[1] += d; } }
    else if (p === 'grow>') { run.grow = (run.grow || 0) + d; run.ng = (run.ng || 0) + 1; } else if (p === 'grow<') run.own += d; else if (p === 'end>') run.comp += d; else if (p === 'compile>' || p === 'write>' || p === 'write<') run.read += d; else if (p === 'end<' || p === 'prepare>' || p === 'prepare<' || p === 'handoff>') run.inst += d;
    run.last = e; if (e.c === 'halt') { run.end = e.t; run = null; } }
  for (const r of runs) { const tot = (r.end || r.last.t) - r.t; if (tot < min) continue; const f = (x) => x.toFixed(0); console.log(`at ${f(r.t - T0)} total ${f(tot)} ms: read file ${f(r.read)}, compile ${f(r.comp)}, instance ${f(r.inst)}, ${r.n} system calls ${f(r.sys)}, own code ${f(r.own)}, ${r.ng || 0} grows ${f(r.grow || 0)} | ` + Object.entries(r.per).sort((x, y) => y[1][1] - x[1][1]).slice(0, 6).map(([k, v]) => k + ' x' + v[0] + ' ' + v[1].toFixed(0)).join(', ')); } }
