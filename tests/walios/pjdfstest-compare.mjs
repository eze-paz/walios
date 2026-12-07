// Compare a walios pjdfstest run (tests/walios/e2e-pjdfstest.mjs results JSON) with the run of
// the same test scripts on real Linux (eze-paz/walios release pjdfstest-linux-N:
// linux-ram.txt = tmpfs, linux-fuse.txt = libfuse passthrough over tmpfs; both as root).
// A failing check is "as Linux" when Linux fails the same check of the same file the same way
// (same "got"), "Linux fails differently" when Linux fails it too with another answer, and
// "walios only" otherwise -- the ones that are walios' to fix.
//
//   node tests/walios/pjdfstest-compare.mjs <walios results.json> <dir with linux-*.txt> [--list]
import fs from 'node:fs';
import path from 'node:path';

const [resFile, linDir] = process.argv.slice(2);
const list = process.argv.includes('--list');
const res = JSON.parse(fs.readFileSync(resFile, 'utf8'));
// (as e2e-pjdfstest.mjs shortens walios' lines: names -> N, long hex runs -> H; numbers of 4+
// digits -- inodes, times -- differ between runs)
const norm = (l) => l.replace(/pjdfstest_[0-9a-f]{32}/g, 'N').replace(/[0-9a-f]{40,}/g, 'H').replace(/(H\/)+H?/g, 'H').replace(/\b\d{4,}\b/g, '#').trim();
function readLinux(place) {
  const f = path.join(linDir, `linux-${place}.txt`); if (!fs.existsSync(f)) return null;
  const out = {};
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    let m = /^F (\S+) (\d+) (\d+)/.exec(l); if (m) { out[m[1]] = { ok: +m[2], nok: +m[3], fails: new Map() }; continue; }
    m = /^N (\S+) (not ok (\d+).*)$/.exec(l); if (m && out[m[1]] && !/# TODO/.test(m[2])) out[m[1]].fails.set(m[3], norm(m[2]));
  }
  return out;
}
let walOnly = 0;
for (const [k, r] of Object.entries(res)) {
  const place = k.split('/')[1], lin = readLinux(place);
  if (!lin) { console.log(`${k}: no linux-${place}.txt`); continue; }
  const by = {}, only = [], same = [], diff = [];
  for (const [f, x] of Object.entries(r)) {
    const s = f.split('/')[0]; by[s] ??= { wOk: 0, wN: 0, lOk: 0, lN: 0 };
    by[s].wOk += x.ok; by[s].wN += x.ok + Math.max(0, x.nok) + (x.todo || 0);
    const L = lin[f]; if (L) { by[s].lOk += L.ok; by[s].lN += L.ok + L.nok; }
    for (const l of x.fails) {
      const n = /^not ok (\d+)/.exec(l)?.[1];
      const lf = n && L ? L.fails.get(n) : undefined;
      if (lf === undefined) only.push(`${f} ${l}`); else if (lf === norm(l)) same.push(`${f} ${l}`); else diff.push(`${f} ${l}   [Linux: ${lf}]`);
    }
  }
  walOnly += only.length;
  console.log(`\n== ${k}: walios-only ${only.length}, as Linux ${same.length}, Linux fails differently ${diff.length}`);
  console.log('   suite        walios ok/all      Linux ok/all');
  for (const [s, v] of Object.entries(by)) console.log(`   ${s.padEnd(16)} ${String(v.wOk + '/' + v.wN).padEnd(18)} ${v.lOk}/${v.lN}`);
  if (list) {
    for (const [t, a] of [['walios only', only], ['Linux fails differently', diff], ['as Linux', same]]) if (a.length) console.log(`  -- ${t}:\n` + a.map((x) => '   ' + x.replace(/pjdfstest_[0-9a-f]{32}/g, 'N').slice(0, 220)).join('\n'));
  }
}
process.exit(walOnly ? 1 : 0);
