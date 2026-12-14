// walios speed bench: the same script on several configurations (a kernel dir + a python build)
// in headless Chromium, rounds alternating between configurations, a fresh page per run. Prints
// the minimum and the median of each measurement per configuration. Meant for CI runners (a
// quiet machine): a loaded desktop swings 2-5x between runs.
//
//   node farm/e2e/bench.mjs --rt <dir> --config name=<kernel dir>[@<python wasm>] [--config ...]
//        [--rounds 5] [--only shell,py] [--out bench.json]
//
// --rt holds busybox.wasm busybox.links rootfs.tar.gz, and for python pylib.tar.gz (the stdlib)
// and python_cxx.wasm (the default python of a configuration without @).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const args = (k) => argv.flatMap((a, i) => (a === '--' + k ? [argv[i + 1]] : []));
const RT = path.resolve(arg('rt', 'dl/rt')), ROUNDS = +arg('rounds', '5'), OUT = arg('out', 'bench.json');
const ONLY = new Set((arg('only', 'shell,py') || '').split(',').filter(Boolean));
const CONFIGS = args('config').map((s) => {
  const m = /^([\w.-]+)=([^@]+)(?:@(.+))?$/.exec(s); if (!m) throw new Error('--config name=<kernel dir>[@<python wasm>]: ' + s);
  return { name: m[1], kernel: path.resolve(m[2]), py: m[3] ? path.resolve(m[3]) : path.join(RT, 'python_cxx.wasm') };
});
if (!CONFIGS.length) { console.error('no --config'); process.exit(2); }
const LINKS = fs.readFileSync(path.join(RT, 'busybox.links'), 'utf8').split(/\s+/).filter((l) => l.startsWith('/'));

// /k/<config>/... = that config's kernel (the harness page is served there, so its workers load
// that kernel), /py/<config>.wasm = its python, /rt/ = the shared runtimes
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.gz': 'application/gzip' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  let file = null, m;
  if ((m = /^\/k\/([\w.-]+)\/(.*)$/.exec(u))) { const c = CONFIGS.find((x) => x.name === m[1]); if (c) file = m[2] === 'harness.html' ? path.join(HERE, 'harness.html') : path.join(c.kernel, m[2]); }
  else if ((m = /^\/py\/([\w.-]+)\.wasm$/.exec(u))) { const c = CONFIGS.find((x) => x.name === m[1]); if (c) file = c.py; }
  else if (u.startsWith('/rt/')) file = path.join(RT, u.slice(4));
  if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'max-age=3600',
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' });
  fs.createReadStream(file).pipe(res);
});

// Each measurement prints "B <name> <ms>" (t(): on stderr, so a command redirected to /dev/null
// does not take it along). /proc/uptime ticks in 10 ms, so loops run long enough.
const SHELL = String.raw`
T() { cut -d' ' -f1 /proc/uptime; }
t() { name=$1 n=$2; shift 2; a=$(T); i=0; while [ $i -lt $n ]; do "$@"; i=$((i+1)); done; b=$(T); echo "B $name $(echo "$a $b $n" | awk '{printf "%.3f", ($2-$1)*1000/$3}')" >&2; }
cd /tmp
t exec 400 /bin/true
t cat 300 cat /etc/passwd >/dev/null
t pipe 300 sh -c 'echo x | cat >/dev/null'
t backq 2000 eval 'x=$(echo y)'
a=$(T); dd if=/dev/zero of=/dev/null bs=1 count=100000 2>/dev/null; b=$(T); echo "B syscall_us $(echo "$a $b" | awk '{printf "%.3f", ($2-$1)*1000000/200000}')"
mkfiles() { mkdir -p d && i=0; while [ $i -lt 300 ]; do echo $i > d/f$i; i=$((i+1)); done; }
a=$(T); mkfiles; b=$(T); echo "B write300 $(echo "$a $b" | awk '{printf "%.3f", ($2-$1)*1000}')"
t ls300 50 ls -l d >/dev/null
t find 50 find /etc /usr -name '*.conf' >/dev/null
t sed 100 sed -n '$p' /etc/passwd >/dev/null
rm -rf d
`;
const PY = String.raw`
T() { cut -d' ' -f1 /proc/uptime; }
t() { name=$1 n=$2; shift 2; a=$(T); i=0; while [ $i -lt $n ]; do "$@"; i=$((i+1)); done; b=$(T); echo "B $name $(echo "$a $b $n" | awk '{printf "%.3f", ($2-$1)*1000/$3}')" >&2; }
cd /tmp
python3 -c pass
t py_start 10 python3 -c pass
t py_import 5 python3 -c 'import json, re, subprocess, pathlib, collections'
python3 - <<'EOF'
import time, json
def m(name, f, n=3):
    best = 1e9
    for _ in range(n):
        t = time.perf_counter(); f(); best = min(best, time.perf_counter() - t)
    print("B py_%s %.3f" % (name, best * 1000))
def loop():
    s = 0
    for i in range(300000): s += i
def fib(n=20): return n if n < 2 else fib(n - 1) + fib(n - 2)
def strs():
    x = []
    for i in range(30000): x.append(("k%d" % i).upper().replace("K", "q"))
    "".join(x)
def dicts():
    d = {}
    for i in range(100000): d[i] = i * 2
    sum(d.values())
def srt():
    import random; random.seed(1); a = [random.random() for _ in range(100000)]; a.sort()
def js():
    o = [{"a": i, "b": [1, 2, 3], "c": "x" * 20} for i in range(5000)]
    json.loads(json.dumps(o))
def alloc():
    x = [bytearray(1 << 16) for _ in range(1000)]
for n, f in [("loop", loop), ("fib", fib), ("strs", strs), ("dicts", dicts), ("sort", srt), ("json", js), ("alloc", alloc)]: m(n, f)
EOF
`;

const runMsg = (c, script) => ({
  t: 'run', wasm: '/rt/busybox.wasm',
  manifest: { busybox: '/rt/busybox.wasm', sh: '/rt/busybox.wasm', hush: '/rt/busybox.wasm', python3: `/py/${c.name}.wasm`, python: `/py/${c.name}.wasm` },
  tars: [['/rt/rootfs.tar.gz', '/']],
  lazyTars: { [`/py/${c.name}.wasm`]: [['/rt/pylib.tar.gz', '/py']] },
  env: { HOME: '/root', PATH: '/bin:/usr/bin', TERM: 'dumb', LC_ALL: 'C.UTF-8', PYTHONHOME: '/py', PYTHONPATH: '/py/Lib', PYTHONDONTWRITEBYTECODE: '1' },
  cwd: '/', argv: ['busybox', 'sh', '-c', script], appletLinks: LINKS,
});

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(path.join(execSync('npm root -g').toString().trim(), 'playwright'))); }
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_EXE ? { executablePath: process.env.BROWSER_EXE } : {}) });

const res = {};   // config -> name -> [ms...]
const scripts = [...(ONLY.has('shell') ? [['shell', SHELL]] : []), ...(ONLY.has('py') ? [['py', PY]] : [])];
for (let r = 0; r < ROUNDS; r++) {
  // alternate the order each round, so neither configuration always runs first
  const order = r % 2 ? [...CONFIGS].reverse() : CONFIGS;
  for (const [sname, script] of scripts) for (const c of order) {
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    await page.goto(`${base}/k/${c.name}/harness.html`);
    const out = await page.evaluate(([m]) => window.walRun(m, 300000), [runMsg(c, script)]).catch((e) => ({ out: '', code: -3, err: String(e) }));
    await ctx.close().catch(() => {});
    let n = 0;
    for (const l of String(out.out || '').split('\n')) { const m = /^B (\S+) ([\d.]+)$/.exec(l); if (m) { ((res[c.name] ??= {})[m[1]] ??= []).push(+m[2]); n++; } }
    if (!n || out.code) console.log(`round ${r} ${c.name} ${sname}: exit ${out.code}${out.timeout ? ' (timeout)' : ''} ${String(out.out || out.err || '').slice(-400)}`);
    else console.log(`round ${r} ${c.name} ${sname}: ${n} measurements`);
  }
}
const names = [...new Set(Object.values(res).flatMap((x) => Object.keys(x)))];
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const w = Math.max(...names.map((n) => n.length), 4);
console.log('\nmin (median) per configuration, ms unless _us; ' + ROUNDS + ' rounds');
console.log(''.padEnd(w) + CONFIGS.map((c) => c.name.padStart(22)).join(''));
for (const n of names) console.log(n.padEnd(w) + CONFIGS.map((c) => { const a = res[c.name]?.[n]; return (a ? `${Math.min(...a).toFixed(3)} (${med(a).toFixed(3)})` : '-').padStart(22); }).join(''));
fs.writeFileSync(OUT, JSON.stringify(res, null, 1));
await browser.close(); server.close();
