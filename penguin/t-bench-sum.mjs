// node t-bench-sum.mjs <browser>=<file>,<file>... ...: t-bench.mjs outputs -> a markdown table, one column per browser and engine,
// "cold / warm" in ms: cold = median of the runs' pass 0, warm = median of every later pass that exited 0. A failed run shows its exit code.
// ONLY=name1,name2 keeps some rows; COLD=1 shows only the cold number (single-pass parts such as git).
import fs from 'node:fs';
const med = (a) => { a = a.slice().sort((x, y) => x - y); return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : null; };
const fmt = (v) => v == null ? '-' : v >= 100 ? Math.round(v).toLocaleString('en-US') : String(Math.round(v * 10) / 10);
const cols = [], rows = new Map();
for (const arg of process.argv.slice(2)) { const [browser, files] = arg.split('=');
  for (const engine of ['walios', 'penguin']) { const col = browser + ' ' + engine; cols.push(col);
    for (const f of files.split(',')) for (const l of fs.readFileSync(f, 'utf8').split('\n')) { const m = /^R (\S+) (\S+) (\d+) ([\d.]+) (\S+)/.exec(l); if (!m || m[1] !== engine) continue;
      const [, , name, pass, ms, code] = m; if (!rows.has(name)) rows.set(name, {}); const c = (rows.get(name)[col] ||= { cold: [], warm: [], bad: [] });
      if (code !== '0') c.bad.push(+pass === 0 ? code : 'w' + code); else if (+pass === 0) c.cold.push(+ms); else c.warm.push(+ms); } } }
const only = process.env.ONLY && process.env.ONLY.split(',');
const names = only || [...rows.keys()];
const cap = (s) => s[0].toUpperCase() + s.slice(1).replace('penguin', 'Penguin');
console.log('| | ' + cols.map((c) => c.split(' ').map(cap).join(' ')).join(' | ') + ' |\n|---|' + cols.map(() => '---:').join('|') + '|');
for (const n of names) { const r = rows.get(n) || {};
  console.log('| ' + n + ' | ' + cols.map((c) => { const x = r[c]; if (!x) return '-'; const bad = x.bad.length ? ' (fail: ' + [...new Set(x.bad)].join(',') + ' x' + x.bad.length + ')' : '';
    return (process.env.COLD ? fmt(med(x.cold)) : fmt(med(x.cold)) + ' / ' + fmt(med(x.warm))) + bad; }).join(' | ') + ' |'); }
