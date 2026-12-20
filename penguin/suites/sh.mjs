// node -r ./pw-159.cjs t-suites.mjs sh '<script>' [ms]: one run message the way tests/farm/run.mjs builds it (runtimes, lazy tars,
// applet links), on the kernel folder; prints everything the run printed. EXTRA_MANIFEST='{"prog":"/f/x.wasm"}' adds programs.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const [script, ms = '60000'] = process.argv.slice(2), K = path.resolve(process.env.KERNEL_DIR || 'bin/t/pkernel'), RT = path.resolve('bin/t/rt'), FARM = path.resolve('bin/t/farm'), WT = path.resolve('bin/t/wt');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.json': 'application/json' };
const server = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split('?')[0]);
  const file = u === '/' || u === '/harness.html' ? path.join(WT, 'harness.html') : u.startsWith('/rt/') ? path.join(RT, u.slice(4)) : u.startsWith('/f/') ? path.join(FARM, u.slice(3)) : path.join(K, u.slice(1));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { console.log('[sh] 404 ' + u); res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' });
  fs.createReadStream(file).pipe(res); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const LINKS = fs.readFileSync(path.join(RT, 'busybox.links'), 'utf8').split(/\s+/).filter((l) => l.startsWith('/'));
const SYSCFG = '_sysconfigdata__linux_x86_64-linux-gnu.py';
const msg = { t: 'run', wasm: '/rt/busybox.wasm',
  manifest: { busybox: '/rt/busybox.wasm', sh: '/rt/busybox.wasm', hush: '/rt/busybox.wasm', python3: '/rt/python_cxx.wasm', python: '/rt/python_cxx.wasm', perl: '/rt/perl.wasm', lua: '/rt/lua.wasm', ...JSON.parse(process.env.EXTRA_MANIFEST || '{}') },
  tars: [['/rt/rootfs.tar.gz', '/'], ...JSON.parse(process.env.EXTRA_TARS || '[]')],
  lazyTars: { '/rt/python_cxx.wasm': [['/rt/pylib.tar.gz', '/py'], ['/rt/python-ext.tar.gz', '/ext']], '/rt/perl.wasm': [['/rt/perllib.tar.gz', '/usr/lib/perl5']] },
  env: { HOME: '/root', PATH: '/bin:/usr/bin', TERM: 'dumb', LC_ALL: 'C.UTF-8', NO_COLOR: '1', PYTHONHOME: '/py', PYTHONPATH: '/py/Lib:/ext:/site-packages', PYTHONDONTWRITEBYTECODE: '1',
    PERL5LIB: '/usr/share/perl5/vendor_perl:/usr/share/perl5:/usr/lib/perl5/vendor_perl', LUA_PATH: '/usr/share/lua/5.4/?.lua;/usr/share/lua/5.4/?/init.lua;/usr/share/lua/common/?.lua;/usr/share/lua/common/?/init.lua;;' },
  cwd: '/', argv: ['busybox', 'hush', '-c', script], appletLinks: LINKS, blobUrls: { ['/py/Lib/' + SYSCFG]: '/rt/' + SYSCFG } };
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ headless: true }), page = await browser.newPage();
page.on('console', (m) => { if (process.env.CONSOLE) console.log('[console] ' + m.text()); });
await page.goto(`http://127.0.0.1:${server.address().port}/harness.html`);
const r = await page.evaluate(([m, t]) => window.walRun(m, t), [msg, +ms]);
console.log(r.out + '\n[exit ' + r.code + (r.timeout ? ', timeout' : '') + ']');
await browser.close(); server.close();
