// node merge.mjs <dir of real-*.json> -> a table per Blink build, and what each failure said
import fs from 'node:fs';
import list from './list.mjs';
const dir = process.argv[2], by = {};
for (const f of fs.readdirSync(dir)) {
  const m = /^real-(.+)-\d+\.json$/.exec(f); if (!m) continue;
  Object.assign(by[m[1]] = by[m[1]] || {}, JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8')));
}
const tags = Object.keys(by).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
const cell = (r) => !r ? 'not run' : `${r.coi[0]} ${(r.coi[2] / 1000).toFixed(0)}s`;
for (const t of tags) console.log(`${t}: ${list.filter((c) => by[t][c.id]?.coi[0] === 'pass').length} of ${list.length} pass`);
console.log('\n' + 'program'.padEnd(20) + tags.map((t) => t.padEnd(20)).join(''));
for (const c of list) console.log(c.id.padEnd(20) + tags.map((t) => cell(by[t][c.id]).padEnd(20)).join(''));
for (const t of tags) { console.log(`\n== ${t}: failures`); for (const c of list) { const r = by[t][c.id]; if (r && r.coi[0] !== 'pass') console.log(`${c.id}: ${r.coi[1]}`); } }
