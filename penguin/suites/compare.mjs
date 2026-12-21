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
// node's test/parallel (suites/node-run.mjs): node-<engine>.txt, the NT| lines of every shard
const NT = {}; for (const e of ['walios', 'penguin']) { const t = fs.existsSync(path.join(dir, `node-${e}.txt`)) ? fs.readFileSync(path.join(dir, `node-${e}.txt`), 'utf8') : null;
  if (t === null) continue; const m = new Map(); for (const l of t.split('\n')) { const f = l.split('|'); if (f[0] === 'NT' && f.length >= 4) m.set(f[1], { st: f[2], why: (f[6] || '').slice(0, 200) }); } NT[e] = m; }
if (Object.keys(NT).length) {
  out.push("## node's test/parallel (v22.23.2, 3856 tests)", '', '| engine | pass | skip | fail | timeout | ran |', '|---|---|---|---|---|---|');
  for (const [e, m] of Object.entries(NT)) { const c = (s) => [...m.values()].filter((x) => x.st === s).length; out.push(`| ${e} | ${c('pass')} | ${c('skip')} | ${c('fail')} | ${c('timeout')} | ${m.size} |`); }
  if (NT.walios && NT.penguin) {
    const ok = (m, k) => ['pass', 'skip'].includes(m.get(k)?.st), keys = [...new Set([...NT.walios.keys(), ...NT.penguin.keys()])].sort();
    const w = keys.filter((k) => ok(NT.walios, k) && !ok(NT.penguin, k)), p = keys.filter((k) => ok(NT.penguin, k) && !ok(NT.walios, k));
    out.push('', `### Pass in walios, not in Penguin: ${w.length}`, '', ...w.map((k) => `- \`${k.replace('test/parallel/', '')}\` penguin ${NT.penguin.get(k)?.st || 'not run'}: ${(NT.penguin.get(k)?.why || '').replace(/\|/g, '/')}`));
    out.push('', `### Pass in Penguin, not in walios: ${p.length}`, '', ...p.map((k) => `- \`${k.replace('test/parallel/', '')}\` walios ${NT.walios.get(k)?.st || 'not run'}: ${(NT.walios.get(k)?.why || '').replace(/\|/g, '/')}`));
  }
  out.push('');
}
console.log(out.join('\n'));
