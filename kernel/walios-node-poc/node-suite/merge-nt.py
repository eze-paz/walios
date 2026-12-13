# Merge the shards' NT| lines (node-suite.yml) into one table and a ranked gap list.
# Usage: python -I merge-nt.py <node-vX.tar.gz> <dir with nt-*.txt> <out dir>
# Writes results.tsv (one row per test: file, status, rc, secs, reason), summary.md.
# A test with no NT| line is "not-run" (its shard's page hung or timed out before it).
import sys, os, re, tarfile, collections
src, d, out = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(out, exist_ok=True)
with tarfile.open(src, 'r:gz') as t:
    names = t.getnames()
root = names[0].split('/')[0] + '/'
allt = sorted(n[len(root):] for n in names if n.startswith(root + 'test/parallel/test-') and n.endswith(('.js', '.mjs')) and n.count('/') == 3)
res, notes = {}, []
for f in sorted(os.listdir(d)):
    if not f.startswith('nt-'): continue
    for line in open(os.path.join(d, f), encoding='utf-8', errors='replace'):
        line = line.rstrip('\n')
        if line.startswith('NT|'):
            p = line.split('|', 6)
            if len(p) >= 7: res[p[1]] = (p[2], p[3], p[4], p[6])
        elif line.startswith(('NT-HUNG', 'NT-TIMEOUT', 'NT-FATAL', 'PAGEERRORS')):
            notes.append(f + ': ' + line[:200])
rows = []
for tname in allt:
    st, rc, secs, why = res.get(tname, ('not-run', '', '', ''))
    rows.append((tname, st, rc, secs, why))
with open(os.path.join(out, 'results.tsv'), 'w', encoding='utf-8') as o:
    for r in rows: o.write('\t'.join(r) + '\n')
c = collections.Counter(r[1] for r in rows)
def mod(n):
    m = re.match(r'test/parallel/test-([a-z0-9]+)', n)
    return m.group(1) if m else '?'
bym = collections.defaultdict(collections.Counter)
for r in rows: bym[mod(r[0])][r[1]] += 1
def norm(why):
    w = re.sub(r'/[\w./-]+', '<path>', why)
    w = re.sub(r'\d+', 'N', w)
    return w[:110]
reasons = collections.Counter(norm(r[4]) for r in rows if r[1] == 'fail')
skips = collections.Counter(norm(r[4]) for r in rows if r[1] == 'skip')
L = []
total = len(rows); run = total - c['not-run']
L.append(f"# node v22 test/parallel in walios\n")
L.append(f"**pass {c['pass']} / {total}** (skip {c['skip']}, fail {c['fail']}, timeout {c['timeout']}, not-run {c['not-run']})  \n")
L.append(f"pass of tests that ran: {c['pass']} / {run}; pass + skip: {c['pass'] + c['skip']} / {total}\n")
L.append("\n## Modules by failures (fail + timeout), worst first\n\n| module | tests | pass | skip | fail | timeout | not-run |\n|---|---|---|---|---|---|---|\n")
for m, k in sorted(bym.items(), key=lambda kv: -(kv[1]['fail'] + kv[1]['timeout']))[:60]:
    L.append(f"| {m} | {sum(k.values())} | {k['pass']} | {k['skip']} | {k['fail']} | {k['timeout']} | {k['not-run']} |\n")
L.append("\n## Top failure reasons (first error line, paths and numbers folded)\n\n")
for w, n in reasons.most_common(60): L.append(f"- {n} x `{w}`\n")
L.append("\n## Skip reasons\n\n")
for w, n in skips.most_common(25): L.append(f"- {n} x `{w}`\n")
if notes:
    L.append("\n## Shard notes\n\n")
    for n in notes[:80]: L.append(f"- {n}\n")
open(os.path.join(out, 'summary.md'), 'w', encoding='utf-8').write(''.join(L))
print(''.join(L[:3]))
