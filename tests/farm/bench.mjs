// walios speed bench: the same script on several configurations (a kernel dir + a python build)
// in headless Chromium, rounds alternating between configurations, a fresh page per run. Prints
// the minimum and the median of each measurement per configuration. Meant for CI runners (a
// quiet machine): a loaded desktop swings 2-5x between runs.
//
//   node tests/farm/bench.mjs --rt <dir> --config name=<kernel dir>[@<python wasm>] [--config ...]
//        [--rounds 5] [--only shell,py,node] [--native] [--out bench.json]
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
const ONLY = new Set((arg('only', 'shell,py,node') || '').split(',').filter(Boolean));
const CONFIGS = args('config').map((s) => {
  const m = /^([\w.-]+)=([^@]+)(?:@(.+))?$/.exec(s); if (!m) throw new Error('--config name=<kernel dir>[@<python wasm>]: ' + s);
  return { name: m[1], kernel: path.resolve(m[2]), py: m[3] ? path.resolve(m[3]) : path.join(RT, 'python_cxx.wasm') };
});
// --native: the same scripts on this machine itself (sh, python3, node), as a "native" column
const NATIVE = argv.includes('--native');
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
t find 50 find /etc -name '*.conf' >/dev/null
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

// node: the kernel dir's walios-node-poc/ (node runs on the page's own V8, see node-proc-worker.js)
const NODE = String.raw`
T() { cut -d' ' -f1 /proc/uptime; }
t() { name=$1 n=$2; shift 2; a=$(T); i=0; while [ $i -lt $n ]; do "$@"; i=$((i+1)); done; b=$(T); echo "B $name $(echo "$a $b $n" | awk '{printf "%.3f", ($2-$1)*1000/$3}')" >&2; }
cd /tmp
node -e 1
t node_start 8 node -e 1
t node_require 4 node -e 'require("http"); require("crypto"); require("stream"); require("child_process")'
node -e '
const fs = require("fs"); fs.writeFileSync("/tmp/nf", "x");
function m(name, n, f) { for (let i = 0; i < 50; i++) f(i); const t = process.hrtime.bigint(); for (let i = 0; i < n; i++) f(i); console.log("B node_" + name + "_us", (Number(process.hrtime.bigint() - t) / n / 1000).toFixed(3)); }
m("stat", 3000, () => fs.statSync("/tmp/nf"));
m("openclose", 2000, () => fs.closeSync(fs.openSync("/tmp/nf", "r")));
const fd = fs.openSync("/tmp/nf", "r+"); const b = Buffer.from("x");
m("write", 3000, () => fs.writeSync(fd, b, 0, 1, 0));
m("readfile", 1000, () => fs.readFileSync("/tmp/nf"));
m("readdir", 500, () => fs.readdirSync("/etc"));
let t = Date.now(), s = 0; for (let i = 0; i < 3e7; i++) s += i; console.log("B node_loop", Date.now() - t);
'
`;

const runMsg = (c, script) => ({
  t: 'run', wasm: '/rt/busybox.wasm',
  manifest: { busybox: '/rt/busybox.wasm', sh: '/rt/busybox.wasm', hush: '/rt/busybox.wasm', python3: `/py/${c.name}.wasm`, python: `/py/${c.name}.wasm`, node: `/k/${c.name}/walios-node-poc/node-stub.wasm` },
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
const COLS = [...CONFIGS, ...(NATIVE ? [{ name: 'native' }] : [])];
const scripts = [...(ONLY.has('shell') ? [['shell', SHELL]] : []), ...(ONLY.has('py') ? [['py', PY]] : []), ...(ONLY.has('node') ? [['node', NODE]] : [])];
for (let r = 0; r < ROUNDS; r++) {
  // alternate the order each round, so neither configuration always runs first
  const order = r % 2 ? [...CONFIGS].reverse() : CONFIGS;
  if (NATIVE) for (const [sname, script] of scripts) {
    let out = '';   // (t() prints on stderr, hence the 2>&1 around the whole script)
    try { out = execSync('{\n' + script + '\n} 2>&1', { shell: '/bin/sh', cwd: '/tmp', encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000 }); }
    catch (e) { out = String(e.stdout || '') + String(e.stderr || ''); }
    let n = 0;
    for (const l of out.split('\n')) { const m = /^B (\S+) ([\d.]+)$/.exec(l); if (m) { ((res.native ??= {})[m[1]] ??= []).push(+m[2]); n++; } }
    console.log(`round ${r} native ${sname}: ${n} measurements`);
  }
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
console.log(''.padEnd(w) + COLS.map((c) => c.name.padStart(22)).join(''));
for (const n of names) console.log(n.padEnd(w) + COLS.map((c) => { const a = res[c.name]?.[n]; return (a ? `${Math.min(...a).toFixed(3)} (${med(a).toFixed(3)})` : '-').padStart(22); }).join(''));
fs.writeFileSync(OUT, JSON.stringify(res, null, 1));
await browser.close(); server.close();
