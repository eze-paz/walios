// node trace.mjs trace.json: the median timeline of one `(true)` and one `/bin/true`, from a TRACE=file run of t-trace.sh.
import fs from 'node:fs'; import { CODES } from './patch-trace.mjs';
const a = JSON.parse(fs.readFileSync(process.argv[2])), ev = []; for (let i = 0; i + 3 < a.length; i += 4) if (a[i + 2]) ev.push({ t: a[i], w: a[i + 1], c: CODES[a[i + 2]], v: a[i + 3] });
ev.sort((x, y) => x.t - y.t);
const n = {}, first = (e) => e.c === 'sys>' && e.v === 220; for (const e of ev) if (first(e)) n[e.w] = (n[e.w] || 0) + 1; const shell = +Object.entries(n).sort((x, y) => y[1] - x[1])[0][0];
const NAME = { 220: 'clone', 260: 'wait4', 221: 'execve', 94: 'exit_group', 245: 'get_args' }, med = (l) => l.sort((x, y) => x - y)[l.length >> 1];
const its = []; let cur = null; for (const e of ev) { if (e.w === shell && first(e)) its.push(cur = []); if (cur) cur.push(e); }
for (const kind of ['fork', 'fork+exec']) { const g = {}, tot = []; let used = 0;
  for (const it of its.slice(3, -3)) { const exec = it.some((e) => e.c === 'sys>' && e.v === 221); if (exec !== (kind === 'fork+exec')) continue;
    const end = it.find((e) => e.w === shell && e.c === 'sys<' && e.v === 260); if (!end) continue; used++; tot.push(end.t - it[0].t);
    const roles = new Map([[shell, 'shell']]), seen = {}; let page = null;
    for (const e of it) { if (e.t > end.t + 5) break; if (e.c === 'page') { page = e.w; } if (e.w !== page && !roles.has(e.w) && e.c !== 'halt') roles.set(e.w, 'child' + roles.size); const r = e.w === page ? 'page' : roles.get(e.w) || '?';
      const k = r + ' ' + e.c + (/^sys/.test(e.c) ? (NAME[e.v] || '#' + e.v) : ''), j = k + ((seen[k] = (seen[k] || 0) + 1) > 1 ? ' ' + seen[k] : ''); (g[j] ||= []).push(e.t - it[0].t); } }
  console.log(`\n${kind}: ${used} starts, median total ${med(tot).toFixed(2)} ms, best ${Math.min(...tot).toFixed(2)}`); let last = 0;
  for (const [k, l] of Object.entries(g).filter(([, l]) => l.length > used * 0.6).map(([k, l]) => [k, med(l)]).sort((x, y) => x[1] - y[1])) { console.log(l.toFixed(2).padStart(8), ('+' + (l - last).toFixed(2)).padStart(7), k); last = l; } }
