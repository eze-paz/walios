// node's own test/parallel in one engine (walios's kernel folder or Penguin's, suites/setup.mjs), one shard: walios's
// kernel/node/node-suite/run-full.sh, unchanged but for where the shard comes from (a tar the run message unpacks at /nt), in one
// run of tests/farm/harness.html. Prints the NT| lines as they come:  NT|<file>|<pass|skip|fail|timeout>|<code>|<s>|<flags>|<why>
//   node suites/node-run.mjs --kernel K --rt RT --nt nt.tar.gz --harness DIR [--secs 900] [--lanes 4] [--per 30]
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const K = path.resolve(arg('kernel')), RT = path.resolve(arg('rt')), NT = path.resolve(arg('nt')), H = path.resolve(arg('harness')), SECS = +arg('secs', 900);
const here = path.dirname(fileURLToPath(import.meta.url));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.json': 'application/json' };
const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split('?')[0]);
  const file = u === '/' || u === '/harness.html' ? path.join(H, 'harness.html') : u.startsWith('/rt/') ? path.join(RT, u.slice(4)) : u === '/nt.tar.gz' ? NT : path.join(K, u.slice(1));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' });
  fs.createReadStream(file).pipe(res); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const LINKS = fs.readFileSync(path.join(RT, 'busybox.links'), 'utf8').split(/\s+/).filter((l) => l.startsWith('/'));
const runner = fs.readFileSync(arg('runner', path.join(here, '../../kernel/node/node-suite/run-full.sh')), 'utf8')
  .replace(/^mkdir -p \/nt && cd \/nt && tar xzf \/nt\.tar\.gz.*$/m, 'cd /nt || { echo "NT-FATAL no /nt"; exit 1; }');
if (!runner.includes('cd /nt ||')) throw new Error('run-full.sh changed: its untar line was not found');
const script = `J=${arg('lanes', 4)} T=${arg('per', 30)}\n` + runner.replace(/^J=.*$/m, '');
const msg = { t: 'run', wasm: '/rt/busybox.wasm',
  manifest: { busybox: '/rt/busybox.wasm', sh: '/rt/busybox.wasm', hush: '/rt/busybox.wasm', node: '/node/node-stub.wasm?v=i64' },
  tars: [['/rt/rootfs.tar.gz', '/'], ['/nt.tar.gz', '/nt']],
  env: { HOME: '/root', PATH: '/bin:/usr/bin', TERM: 'dumb', LC_ALL: 'C.UTF-8', NO_COLOR: '1' },
  cwd: '/', argv: ['busybox', 'sh', '-c', script], appletLinks: LINKS };
let pw; try { pw = createRequire(import.meta.url)('playwright'); } catch { pw = createRequire(path.join(here, '../../tests/farm/x.js'))('playwright'); }
const { chromium } = pw;
const browser = await chromium.launch({ headless: true }), page = await browser.newPage();
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(`http://127.0.0.1:${server.address().port}/harness.html`);
let done = null; page.evaluate(([m, t]) => window.walRun(m, t), [msg, SECS * 1000]).then((r) => { done = r; }, (e) => { done = { out: '', code: -3, err: String(e) }; });
let printed = 0; const t0 = Date.now();
const flush = (txt) => { const l = txt.split('\n').filter((x) => /^NT/.test(x)); if (!done) l.pop(); for (; printed < l.length; printed++) console.log(l[printed]); };
const read = () => Promise.race([page.evaluate(() => window.walOutText || ''), new Promise((r) => setTimeout(() => r(null), 10000))]);
while (!done && Date.now() - t0 < (SECS + 60) * 1000) { await new Promise((r) => setTimeout(r, 3000)); const t = await read(); if (t === null) { console.log('NT-HUNG page did not answer'); break; } flush(t); }
if (done) { flush(done.out); if (!/NT-END/.test(done.out)) console.log('NT-TIMEOUT code ' + done.code + (done.err ? ' ' + done.err : '') + '; tail:\n' + done.out.slice(-1500)); }
else console.log('NT-TIMEOUT page still running after ' + SECS + ' s');
if (errs.length) console.log('PAGEERRORS ' + errs.join(' | '));
await browser.close(); server.close(); process.exit(0);
