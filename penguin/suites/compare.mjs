// node suites/compare.mjs <results dir> [title]: report.md (stdout) of a penguin-suites run: the farm e2e of both engines
// (farm-walios.json, farm-penguin.json from tests/farm/merge.mjs) and pjdfstest (pjd-<engine>-<place>.json from tests/farm/pjdfstest.mjs).
import fs from 'node:fs'; import path from 'node:path';
const [dir, title = ''] = process.argv.slice(2), J = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } };
const out = [`# walios suites: Penguin and walios ${title}`, ''];
const F = { walios: J('farm-walios.json'), penguin: J('farm-penguin.json') };
if (F.walios || F.penguin) {
  out.push('## Farm e2e (tests/farm/run.mjs, every package)', '', '| engine | works / catalog | built | ran | outcomes |', '|---|---|---|---|---|');
  for (const [e, f] of Object.entries(F)) { if (!f) { out.push(`| ${e} | not run | | | |`); continue; } const s = f.summary;
    out.push(`| ${e} | ${s.works} / ${s.catalog} | ${s.built} | ${Object.keys(f.results).length} | ${Object.entries(s.outcome.coi || {}).map(([k, v]) => k + ' ' + v).join(', ')} |`); }
  if (F.walios && F.penguin) {
    const st = (f, k) => f.results[k]?.coi?.[0] ?? 'none', why = (f, k) => String(f.results[k]?.coi?.[1] ?? '').replace(/\|/g, '/').slice(0, 220);
    const keys = [...new Set([...Object.keys(F.walios.results), ...Object.keys(F.penguin.results)])].sort();
    const ponly = keys.filter((k) => st(F.penguin, k) === 'pass' && st(F.walios, k) !== 'pass'), wonly = keys.filter((k) => st(F.walios, k) === 'pass' && st(F.penguin, k) !== 'pass');
    out.push('', `### Pass in walios, not in Penguin: ${wonly.length}`, '');
    for (const k of wonly) out.push(`- \`${k}\` (${F.penguin.results[k]?.kind || ''}) penguin ${st(F.penguin, k)}: ${why(F.penguin, k)}`);
    out.push('', `### Pass in Penguin, not in walios: ${ponly.length}`, '');
    for (const k of ponly) out.push(`- \`${k}\` (${F.walios.results[k]?.kind || ''}) walios ${st(F.walios, k)}: ${why(F.walios, k)}`);
    const both = keys.filter((k) => !['pass', 'skip'].includes(st(F.walios, k)) && !['pass', 'skip'].includes(st(F.penguin, k)));
    out.push('', `### Fail in both: ${both.length}`, '', both.map((k) => '`' + k + '`').join(' '));
  }
  out.push('');
}
const pj = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^pjd-.*\.json$/.test(f)).sort() : [];
if (pj.length) {
  out.push('## pjdfstest (tests/farm/pjdfstest.mjs)', '', '| engine / place | ok | not ok | files | did not finish |', '|---|---|---|---|---|');
  for (const f of pj) { const j = J(f) || {}; for (const [k, r] of Object.entries(j)) { const v = Object.values(r);
    out.push(`| ${f.replace(/^pjd-|\.json$/g, '')} (${k}) | ${v.reduce((s, x) => s + x.ok, 0)} | ${v.reduce((s, x) => s + Math.max(0, x.nok), 0)} | ${v.length} | ${v.filter((x) => x.nok < 0).length} |`); } }
  out.push('', 'Failures Linux does not have, per run: the `pjd-*.txt` files beside this report.', '');
}
console.log(out.join('\n'));
