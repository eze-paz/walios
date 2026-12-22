// node -r ./pw-159.cjs t-bench.mjs: real-world timings of Penguin against walios's own JS kernel, through the path a walios host uses
// (t-bench-host.js: walios-backend.js runMessage, one `new Worker('wali-worker.js')` per conversation, walios's opfs-worker.js and
// wisp-worker.js). Each engine gets a fresh browser of its own, one after the other, in one run.
//   PART=cmds   bench-commands.sh: every command once (cold, the first time in the tab), then WARM more times. Its project: a git repo
//               of this folder's text files, three copies (made here with the system's git, sent as /tmp/proj.tar).
//   PART=net    bench-net.py SIZES (default 1000000 50000000) WARM times, and curl of BIG bytes, against the test server web.test.
//   PART=git    bench-git.sh with REPO=http://git.test/repo.git: a smart HTTP server (the system's `git http-backend`) for the bare
//               repository bin/bench/repo.git (put it there yourself; git ignores bin/). REPO=https://...: a real server.
// IDLE=ms: the page waits that long before its first command (a user opening a terminal after the page loaded).
// ONLY=regex: only the sections (commands, git) whose name matches. ENGINE_TMO: seconds per engine (default half of TMO).
// ENGINES=penguin,walios (order), BROWSER=, WARM=4, CMDTMO=60 (s per command). Prints "R engine name pass ms code | output" lines and a
// summary: cold = pass 0, warm = median of the other passes.
import './queue.mjs';
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawn, execFileSync } from 'node:child_process'; import { createRequire } from 'node:module'; import { WALIOS } from './walios-dir.mjs';
// walios's files: bin/walios/ when it is there (a copy of this branch's kernel/, settings.json and package-index.json: cp -r ../kernel ../settings.json ../package-index.json bin/walios/), else $WALIOS
const TMO = +(process.env.TMO || 105) * 1000, WAL = path.resolve(fs.existsSync('bin/walios/kernel') && !process.env.LAYOUT ? 'bin/walios' : WALIOS), HERE = path.resolve('.'), PART = process.env.PART || 'cmds', WARM = +(process.env.WARM || (PART === 'cmds' ? 4 : 3));
setTimeout(() => { console.log('[stuck: stopped a minute after the time limit]'); process.exit(2); }, TMO + 60000).unref();
await import('./kernel/build.mjs');
const { startServers } = await import('./net-testservers.mjs'), { startRelay } = await import('./net-relay.mjs');
const SRV = await startServers();
// ---- git smart HTTP: the system's git http-backend as a CGI ----
let gitSrv = null;
if (PART === 'git') {
  const root = path.resolve(process.env.GITROOT || 'bin/bench'), stat = { requests: 0, bytes: 0 };
  gitSrv = http.createServer((q, r) => { const u = new URL(q.url, 'http://x'); stat.requests++;
    const env = { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: decodeURIComponent(u.pathname), QUERY_STRING: u.search.slice(1), REQUEST_METHOD: q.method,
      CONTENT_TYPE: q.headers['content-type'] || '', REMOTE_ADDR: '127.0.0.1', HTTP_CONTENT_ENCODING: q.headers['content-encoding'] || '', HTTP_GIT_PROTOCOL: q.headers['git-protocol'] || '' };
    if (q.headers['content-length']) env.CONTENT_LENGTH = q.headers['content-length'];
    const c = spawn('git', ['http-backend'], { env }); q.pipe(c.stdin); let head = Buffer.alloc(0), started = false;
    c.stdout.on('data', (b) => { if (started) { stat.bytes += b.length; return r.write(b); } head = Buffer.concat([head, b]); let i = head.indexOf('\r\n\r\n'), n = 4; if (i < 0) { i = head.indexOf('\n\n'); n = 2; } if (i < 0) return;
      started = true; let code = 200; const h = {}; for (const l of head.subarray(0, i).toString().split(/\r?\n/)) { const j = l.indexOf(':'); if (j < 0) continue; const k = l.slice(0, j).trim(), v = l.slice(j + 1).trim(); if (/^status$/i.test(k)) code = parseInt(v); else h[k] = v; }
      r.writeHead(code, h); const rest = head.subarray(i + n); stat.bytes += rest.length; r.write(rest); });
    c.stdout.on('end', () => r.end()); c.stderr.on('data', (b) => console.log('[git http-backend] ' + b.toString().trim())); c.on('error', (e) => { console.log('[git] ' + e.message); r.destroy(); }); });
  await new Promise((r) => gitSrv.listen(0, '127.0.0.1', r)); gitSrv.stat = stat;
  SRV.services['git.test:80'] = gitSrv.address().port; SRV.ips['git.test'] = '192.0.2.20';
  try { console.log('[git] served: ' + execFileSync('git', ['-C', root + '/repo.git', 'count-objects', '-vH'], { encoding: 'utf8' }).split('\n').filter((l) => /in-pack|size-pack/.test(l)).join(', ') + ', commits ' + execFileSync('git', ['-C', root + '/repo.git', 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim()); } catch (e) { console.log('[git] no repository at ' + root + '/repo.git: ' + e.message.split('\n')[0]); }
}
// REPO=https://host/x.git: that real server instead (through a plain TCP pass-on, so the TLS is the program's own)
if (process.env.REPO) { const net = await import('node:net'), { hostname, port, protocol } = new URL(process.env.REPO), to = +port || (protocol === 'https:' ? 443 : 80);
  const fwd = net.createServer((c) => { const s = net.connect(to, hostname); c.pipe(s); s.pipe(c); c.on('error', () => s.destroy()); s.on('error', () => c.destroy()); }); await new Promise((r) => fwd.listen(0, '127.0.0.1', r)); fwd.unref();
  SRV.services[hostname + ':' + to] = fwd.address().port; SRV.ips[hostname] = '192.0.2.30'; }
const RELAY = await startRelay({ ...SRV, streams: 32 });
// ---- the project for PART=cmds: this folder's text files, three copies, a git repo with two commits ----
let projTar = null;
if (PART === 'cmds') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'penguin-bench-')), src = [];
  const walk = (p) => { for (const e of fs.readdirSync(p || '.', { withFileTypes: true })) { const f = p ? p + '/' + e.name : e.name;
    if (e.isDirectory()) { if (!/^(bin|host|host-.*|vendor|tools|node_modules|\..*)$/.test(e.name)) walk(f); continue; }
    if (/\.(mjs|js|cjs|sh|py|md|c|json|txt)$/.test(e.name) && !/^\.|\.mac-/.test(e.name) && fs.statSync(f).size < 300000) src.push(f); } };
  walk('');
  for (const c of ['a', 'b', 'c']) for (const f of src) { const t = path.join(d, 'src', c, f); fs.mkdirSync(path.dirname(t), { recursive: true }); fs.copyFileSync(f, t); }
  const g = (...a) => execFileSync('git', ['-c', 'user.name=bench', '-c', 'user.email=bench@example.invalid', '-c', 'init.defaultBranch=main', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...a], { cwd: d, stdio: 'pipe' });
  g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'first'); fs.appendFileSync(path.join(d, 'src/b/README.md'), '\nA second line.\n'); g('commit', '-qam', 'second');
  projTar = execFileSync('tar', ['--format', 'ustar', '-cf', '-', '-C', d, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' }, maxBuffer: 1 << 30 });
  fs.rmSync(d, { recursive: true, force: true });
  console.log('[project] ' + src.length * 3 + ' files, tar ' + (projTar.length / 1e6).toFixed(1) + ' MB');
}
// ---- the package index with this folder's bin/ as the only mirror (files fetched from Dropbox by fetch-bin.mjs) ----
const idx = JSON.parse(fs.readFileSync(WAL + '/package-index.json', 'utf8')), local = new Map(), pk = fs.existsSync('bin/pkg') ? fs.readdirSync('bin/pkg').map((d) => 'pkg/' + d) : [];
for (const [n, f] of Object.entries(idx.files || {})) for (const dir of ['', ...pk]) { const p = path.join('bin', dir, path.basename(n)); if (fs.existsSync(p) && fs.statSync(p).size === f.size) { f.local = '/pbin/' + path.posix.join(dir, path.basename(n)); local.set(f.local, p); break; } }
const sha = (f) => { try { return crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex').slice(0, 10); } catch { return 'missing'; } };
console.log('[walios] ' + WAL + ': wali-worker.js ' + sha(WAL + '/kernel/wali-worker.js') + ', walios-backend.js ' + sha(WAL + '/kernel/walios-backend.js') + ' ' + ((fs.readFileSync(WAL + '/kernel/walios-backend.js', 'utf8').match(/WORKER_V = '(\w+)'/) || [])[1]));
const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' }, T = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.json': 'application/json' };
const page = `<!doctype html><meta charset=utf-8><script>
window.__r = []; window.__log = ''; const w = new Worker('/host.js' + location.search);
w.onmessage = (e) => { const d = e.data; if (d.t === 'r') window.__r.push(d); else if (d.t === 'log') window.__log += d.s + '\\n'; else if (d.t === 'done') window.__done = true; };
w.onerror = (e) => { window.__log += 'host worker error: ' + e.message + '\\n'; window.__done = true; };
</script>`;
const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
  const send = (body, type) => { r.writeHead(200, { ...H, 'Content-Type': type }); r.end(body); };
  if (p === '/') return send(page, 'text/html');
  if (p === '/host.js') return send(fs.readFileSync('t-bench-host.js'), 'text/javascript');
  if (p === '/local-index.json') return send(JSON.stringify(idx), 'application/json');
  if (p === '/bench/proj.tar') return send(projTar, 'application/octet-stream');
  const f = local.get(p) || (p.startsWith('/bench/') ? path.join(HERE, path.basename(p)) : p.startsWith('/walios/penguin/') ? path.join(HERE, p.slice(16)) : p.startsWith('/walios/') ? path.join(WAL, p.slice(8)) : '');
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { if (process.env.VERBOSE) console.log('[404] ' + p); r.writeHead(404, H); return r.end(); }
  r.writeHead(200, { ...H, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const O = 'http://127.0.0.1:' + srv.address().port;
const pw = createRequire(import.meta.url)('playwright'), kind = pw[process.env.BROWSER || 'chromium'], all = [], t0 = Date.now();
const qs = new URLSearchParams({ part: PART, warm: WARM, cmdtmo: process.env.CMDTMO || 60, relay: RELAY.url, sizes: process.env.SIZES || '1000000 50000000', big: process.env.BIG || '50000000', cmdfile: process.env.CMDFILE || 'bench-commands.sh', idle: process.env.IDLE || 0, only: process.env.ONLY || '.', repo: process.env.REPO || 'http://git.test/repo.git', dir: process.env.DIR || '/root' });
for (const engine of (process.env.ENGINES || 'penguin,walios').split(',')) {
  const prof = process.env.BROWSER === 'webkit' && process.platform === 'darwin' && fs.mkdtempSync('/tmp/penguin-webkit-'), b = prof ? await kind.launchPersistentContext(prof, { headless: true }) : await kind.launch({ headless: true }), pg = await b.newPage();
  pg.on('crash', () => console.log('[' + engine + ' page crashed]')); pg.on('pageerror', (e) => console.log('[page error] ' + e.message));
  if (process.env.VERBOSE) pg.on('console', (m) => console.log('[console] ' + m.text().slice(0, 300)));
  const te = Date.now(), end = te + +(process.env.ENGINE_TMO || (TMO / 1000 / 2)) * 1000; let seen = 0;
  try { await pg.goto(O + '/?engine=' + engine + '&' + qs);
    while (Date.now() < end) { const rs = await pg.evaluate(() => window.__r); for (const x of rs.slice(seen)) { all.push(x); console.log(['R', x.engine, x.name, x.pass, x.ms, x.code].join(' ') + (x.pass === 0 || process.env.OUTALL ? ' | ' + String(x.out).replace(/\s+/g, ' ').slice(0, 700) : '')); } seen = rs.length; if (await pg.evaluate(() => window.__done)) break; await new Promise((r) => setTimeout(r, 300)); }
    const lg = await pg.evaluate(() => window.__log); if (lg) console.log(lg.trim());
    if (!(await pg.evaluate(() => window.__done))) console.log('FAIL ' + engine + ': not done in ' + Math.round((end - te) / 1000) + ' s');
  } catch (e) { console.log('FAIL ' + engine + ' ' + e.message.split('\n')[0]); }
  console.log('[' + engine + ' ' + Math.round((Date.now() - te) / 1000) + ' s]'); await b.close(); if (prof) fs.rmSync(prof, { recursive: true, force: true });
}
// summary: cold (pass 0) and the median of the other passes, per engine
const med = (a) => { a = a.slice().sort((x, y) => x - y); return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : null; };
const names = [...new Set(all.map((x) => x.name))], engines = [...new Set(all.map((x) => x.engine))];
console.log('SUMMARY ' + (process.env.BROWSER || 'chromium') + ' ' + PART + ' (ms; cold / warm median)\n' + names.map((n) => n.padEnd(22) + engines.map((e) => { const xs = all.filter((x) => x.name === n && x.engine === e), c = xs.find((x) => x.pass === 0), w = xs.filter((x) => x.pass > 0 && x.code === 0).map((x) => x.ms);
  return e + ' ' + (c ? c.ms + (c.code !== 0 ? '(' + c.code + ')' : '') : '-') + ' / ' + (w.length ? med(w) : '-'); }).join('   ')).join('\n'));
if (gitSrv) console.log('[git] requests ' + gitSrv.stat.requests + ', bytes sent ' + gitSrv.stat.bytes);
console.log('[' + (process.env.BROWSER || 'chromium') + ', ' + Math.round((Date.now() - t0) / 1000) + ' s]'); srv.close(); SRV.close(); RELAY.close?.(); gitSrv?.close(); process.exit(0);
