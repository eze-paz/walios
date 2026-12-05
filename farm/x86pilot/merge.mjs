// x86 pilot: merge the shards' results -> x86pilot.json + the summary (stdout)
//   node farm/x86pilot/merge.mjs <dir of x86-*.json> <targets.txt> <out.json>
import fs from 'node:fs';
import path from 'node:path';
const [dir, targetsFile, out] = process.argv.slice(2);
const R = {};
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) Object.assign(R, JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
// the groups targets.txt lists them under ("# unbuilt ...", "# built but not passing ...")
const group = {}; let g = '';
for (const l of fs.readFileSync(targetsFile, 'utf8').split('\n')) { if (l.startsWith('#')) g = /unbuilt/.test(l) ? 'unbuilt' : 'failing'; else if (l.trim()) group[l.trim()] = g; }
const E = ['coi', 'nocoi'];
const st0 = (r, e) => (r[e] || ['none'])[0];
// 'same' (printed what a native run printed, which did not work either) counts as farm e2e counts it
// 'empty' (Alpine ships the package with no files: it installs, nothing to run) counts too, apart
const st = (r, e) => ['same', 'empty'].includes(st0(r, e)) ? 'pass' : st0(r, e);
const lines = [];
for (const grp of ['unbuilt', 'failing']) {
  const ks = Object.keys(group).filter((k) => group[k] === grp);
  const both = ks.filter((k) => R[k] && E.every((e) => st(R[k], e) === 'pass'));
  const tally = {}; for (const k of ks) for (const e of E) { const s = R[k] ? st0(R[k], e) : 'not-run'; tally[e + ':' + s] = (tally[e + ':' + s] || 0) + 1; }
  const kinds = {}; for (const k of both) kinds[R[k].kind] = (kinds[R[k].kind] || 0) + 1;
  lines.push(`${grp}: works under x86 (both engines) ${both.length}/${ks.length}  by case ${JSON.stringify(kinds)}`, '  ' + JSON.stringify(tally));
}
const all = Object.keys(group);
const works = all.filter((k) => R[k] && E.every((e) => st(R[k], e) === 'pass'));
const coiOnly = all.filter((k) => R[k] && st(R[k], 'coi') === 'pass' && st(R[k], 'nocoi') !== 'pass');
const sameN = works.filter((k) => E.some((e) => st0(R[k], e) === 'same')).length;
const emptyN = works.filter((k) => st0(R[k], 'coi') === 'empty').length;
lines.push(`total: ${works.length}/${all.length} work under x86 on both engines (${sameN} of them by printing what a failing native run printed, ${emptyN} empty packages), ${coiOnly.length} more on coi only`, `with farm e2e's 1305: ${1305 + works.length}/1669 (${1305 + works.length - sameN} without those)`, '');
lines.push('not working (coi | nocoi):');
for (const k of all.filter((k) => !works.includes(k)).sort((a, b) => st(R[a] || {}, 'coi').localeCompare(st(R[b] || {}, 'coi')) || a.localeCompare(b))) {
  const r = R[k] || {};
  lines.push(`  ${k} [${group[k]}, ${r.kind || '?'}${r.mb ? ' ' + r.mb + ' MB' : ''}] ${E.map((e) => r[e] ? r[e][0] + ' ' + String(r[e][1] || '').slice(0, 140) : 'not-run').join(' | ')}`);
}
fs.writeFileSync(out, JSON.stringify({ group, results: R }, null, 1));
console.log(lines.join('\n'));
