// node memloop-sum.mjs <label> [label2 ...]: the numbers of memloop-run.sh's logs, per browser: every run's value, the median and the spread (max - min)
import fs from 'node:fs';
const L = process.env.LOGS || 'memloop-logs', med = (a) => { a = a.slice().sort((x, y) => x - y); return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : NaN; };
const R = (t, name) => [...t.matchAll(new RegExp('^R penguin ' + name + ' (\\d+) ([\\d.]+) (\\S+)(.*)$', 'gm'))].map((m) => ({ pass: +m[1], ms: +m[2], code: m[3], out: m[4] }));
const get = {
  idle: (t) => ({ 'idle MB': +(t.match(/^MEM idle (\d+)/m) || [])[1], 'workers (fleet) idle': +(t.match(/^MEM idle [^\n]*\n[^\n]*"fleet":(\d+)/m) || [])[1], 'pool MB idle': +(t.match(/^MEM idle [^\n]*\n\s*pool touched=(\d+)/m) || [])[1],
    'after 300 MB Python, exited, MB': +(t.match(/^MEM busy\+15s (\d+)/m) || [])[1], 'python first run ms': +(t.match(/first: python3.*"(\d+) ms/) || [])[1], 'idle checks ok': +(t.match(/^oks (\d+), fails 0/m) || [])[1] }),
  bench: (t) => { const w = (n) => med(R(t, n).filter((x) => x.pass > 0 && x.code === '0').map((x) => x.ms)), c = (n) => (R(t, n).find((x) => x.pass === 0 && x.code === '0') || {}).ms;
    const sums = R(t, 'bench-py').map((x) => +(x.out.match(/BENCHSUM ([\d.]+)/) || [])[1]).filter((x) => x);
    return { 'bench.py sum ms (best of 3)': Math.min(...sums), 'boot (first command) ms': c('first-run'), 'git first run ms': c('git-status'), 'loop 200 commands ms': med(R(t, 'loop200').filter((x) => x.code === '0').map((x) => x.ms)), 'unpack 633 files ms': med(R(t, 'unpack').filter((x) => x.code === '0').map((x) => x.ms)) }; },
  git: (t) => ({ 'clone --depth 1 ms': (R(t, 'clone-depth1')[0] || {}).ms, 'clone full ms': (R(t, 'clone-full')[0] || {}).ms }),
  desk: (t) => ({ 'desktop first frame ms': +(t.match(/@launch .*?drawn (\d+)/) || [])[1], 'desktop idle MB': +(t.match(/@deskmem .*?: (\d+) MB/) || [])[1] }),
  keylat: (t) => ({ 'key to framebuffer ms': +(t.match(/key first change, ms: median ([\d.]+)/) || [])[1], 'key to canvas ms': +(t.match(/canvas \(paint done\), ms: median ([\d.]+)/) || [])[1] }),
};
const out = {};
for (const f of fs.readdirSync(L)) { const m = f.match(/^(.+)-(idle|bench|git|desk|keylat)-(chromium|firefox|webkit)-(\d+)\.log$/); if (!m || !process.argv.slice(2).includes(m[1])) continue;
  const v = get[m[2]](fs.readFileSync(L + '/' + f, 'utf8')); for (const [k, x] of Object.entries(v)) ((out[m[1]] ??= {})[k] ??= {})[m[3]] ??= [], out[m[1]][k][m[3]].push([+m[4], x]); }
for (const [lab, ks] of Object.entries(out)) { console.log('## ' + lab + '\n| | Chromium | Firefox | WebKit |\n|---|---|---|---|');
  for (const [k, bs] of Object.entries(ks)) console.log('| ' + k + ' | ' + ['chromium', 'firefox', 'webkit'].map((b) => { const a = (bs[b] || []).sort((x, y) => x[0] - y[0]).map((x) => x[1]), ok = a.filter((x) => Number.isFinite(x));
    return ok.length ? '**' + med(ok) + '** (' + a.map((x) => (Number.isFinite(x) ? x : '-')).join(', ') + '; spread ' + Math.round((Math.max(...ok) - Math.min(...ok)) * 10) / 10 + ')' : '-'; }).join(' | ') + ' |'); }
