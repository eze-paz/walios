// node -r ./pw-159.cjs t-core.mjs: Penguin's core (kernel/) driven the way a walios host drives walios's kernel workers.
// A page starts a classic worker (the host), which loads walios's kernel/walios-backend.js and kernel/tab.js, calls PenguinTab.patch(), then
// makes one `new Worker('/walios/kernel/wali-worker.js?v=..')` per conversation and sends what such a host sends: host-cfg, opfs-sab,
// wisp-sab, the run message from WALIOS_BACKEND.runMessage(), stdin-eof on boot, stdin, killall, stopall/contall, terminate().
// BROWSER=chromium|firefox|webkit. ONLY=regex runs some checks. Prints ok/FAIL lines and the numbers.
import './queue.mjs';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'; import { WALIOS } from './walios-dir.mjs';
const TMO = +(process.env.TMO || 100) * 1000, WAL = path.resolve(WALIOS), HERE = path.resolve('.');
setTimeout(() => { console.log('[stuck: stopped a minute after the time limit]'); process.exit(2); }, TMO + 60000).unref();
await import('./kernel/build.mjs');
// walios's own file worker and network worker serve the conversations (as sandpie starts them); the network's relay and test servers run here
const { startServers } = await import('./net-testservers.mjs'), { startRelay } = await import('./net-relay.mjs');
const SRV = await startServers(), RELAY = await startRelay({ ...SRV, streams: 32 });   // kernel/dist/init.cpio (programs converted for the shared memory)

// the package index with this folder's bin/ as the first mirror: no download for what is here
const idx = JSON.parse(fs.readFileSync(WAL + '/package-index.json', 'utf8'));
for (const [n, f] of Object.entries(idx.files || {})) if (fs.existsSync('bin/' + path.basename(n))) f.local = '/pbin/' + path.basename(n);
const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' }, T = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.json': 'application/json' };

const host = String.raw`
self.WALIOS_CONFIG = { packageIndex: '/local-index.json', mirrors: ['local', 'dropbox', 'cloudflare'] };
importScripts('/walios/kernel/walios-backend.js'); const WB = self.WALIOS_BACKEND;
importScripts('/walios/penguin/kernel/tab.js'); PenguinTab.patch();
const BASE = '/walios/kernel/', CFG = { t: 'host-cfg', appDir: 'app', sharedDir: 'app-shared', cacheDir: '.app-cache', privateDirs: ['/root/app/secrets'] };
const ONLY = new RegExp(${JSON.stringify(process.env.ONLY || '.')});
const log = (s) => postMessage({ t: 'log', s }); let fails = 0, oks = 0;
const ok = (c, what, extra) => { if (c) oks++; else fails++; log((c ? 'ok   ' : 'FAIL ') + what + (extra !== undefined ? '   ' + JSON.stringify(extra).slice(0, 400) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => performance.now();
const OW = new Worker(BASE + 'opfs-worker.js'); OW.postMessage(CFG); let owN = 0;   // walios's file worker, one channel per conversation
function ensure() {   // what a host does for a conversation's kernel (sandpie-worker.js _waliosEnsure)
  const w = new Worker(BASE + 'wali-worker.js?v=' + (WB.WORKER_V || 'x')); w.postMessage(CFG);
  const ch = owN++, scope = 'conv' + ch, sab = new SharedArrayBuffer(32 + (1 << 20));
  OW.postMessage(ch ? { t: 'sab', ch, sab, scope } : { t: 'sab', sab, scope }); w.postMessage({ t: 'opfs-sab', sab, scope });
  const ww = new Worker(BASE + 'wisp-worker.js'), wsab = new SharedArrayBuffer(32 + 65536 + 4104); ww.postMessage({ t: 'sab', sab: wsab, url: ${JSON.stringify(RELAY.url)} }); w.postMessage({ t: 'wisp-sab', sab: wsab });
  const t = w.terminate.bind(w); w.terminate = () => { t(); ww.terminate(); };
  return { w, scope };
}
const want = (k, t) => new Promise((r) => { const f = (ev) => { if (ev.data && ev.data.t === t) { k.w.removeEventListener('message', f); r(ev.data); } }; k.w.addEventListener('message', f); });
async function run(k, script, o = {}) {
  const runMsg = await WB.runMessage({ kind: 'tool', base: BASE, busybox: WB.BUSYBOX, pkgs: null, manifest: {}, blobs: o.blobs || {}, argv: ['busybox', 'sh', '-c', script], pty: !!o.pty, cols: o.cols || 120, rows: o.rows || 40, cwd: o.cwd, env: o.env });
  return new Promise((resolve) => { const t0 = now(); let out = '', err = '', bootMs = null; const ts = [];
    k.w.onmessage = (ev) => { const m = ev.data; ts.push(m.t);
      if (m.t === 'out') { if (m.fd === 1) out += m.s; else err += m.s; o.onOut && o.onOut(m, out); }
      else if (m.t === 'boot') { bootMs = m.ms; if (!o.keepStdin) k.w.postMessage({ t: 'stdin-eof' }); o.onBoot && o.onBoot(); }
      else if (m.t === 'exit') resolve({ code: m.code, out, err, ms: m.ms, total: now() - t0, bootMs, procs: m.procs, syscalls: m.syscalls, ts }); };
    k.w.onerror = (e) => resolve({ code: -1, out, err: err + ' [worker error: ' + e.message + ']', total: now() - t0, ts });
    k.w.postMessage(runMsg); });
}
const mb = (pages) => Math.round(pages * 64 / 1024 * 10) / 10;   // pool units are 64 KB
async function memory(label, k) {
  const m = await PenguinTab.mem(), r = k ? await run(k, 'grep -E "MemTotal|MemFree" /proc/meminfo | tr -s " " | tr "\\n" " "; ps | wc -l') : null;
  log('[mem] ' + label + ': shared memory touched ' + mb(m.pool ? m.pool.touched : 0) + ' MB, peak ' + mb(m.pool ? m.pool.peak : 0) + ' MB, conversations ' + m.sessions + (r ? ', Linux: ' + r.out.trim().replace(/\s+/g, ' ') + ' (last: processes+1)' : ''));
  return m;
}
async function main() {
  const T = (name) => ONLY.test(name);
  // 1. first conversation: Linux boots, first command
  const A = ensure(); let r = await run(A, 'echo hello; echo oops >&2; exit 3');
  ok(r.code === 3 && r.out === 'hello\n' && r.err === 'oops\n', 'first command: stdout, stderr, exit code apart', { code: r.code, out: r.out, err: r.err });
  ok(r.ts[0] === 'boot' && r.ts[r.ts.length - 1] === 'exit', 'boot first, exit last', r.ts);
  ok(r.procs >= 1 && r.ms > 0 && r.syscalls === 0, 'exit fields: procs, ms, syscalls', { procs: r.procs, ms: r.ms, syscalls: r.syscalls });
  if (r.code !== 3) { const d = await PenguinTab.ctl(['/bin/sh', '-c', 'for d in /run/pg/s/*; do echo $d; cat $d/pid $d/log; ls -la /bin/sh; find $d/up | head -30; h=$(cat $d/pid); /usr/bin/nsenter -t $h -m -r /bin/busybox ls -la /bin/sh /bin/busybox; h=$(cat $d/pid); ls -la /proc/$h/root/ | head; grep -c . /proc/$h/mounts; tail -5 /proc/$h/mounts; done; ls /run/pg/base | head']); log('[diag] ' + d.out + d.err);
    const h = (await PenguinTab.ctl(['/bin/sh', '-c', 'cat /run/pg/s/*/pid'])).out.trim();
    for (const a of [['/usr/bin/nsenter', '-t', h, '-m', '-r', '-w', '/bin/sh', '-c', 'echo hi'], ['/usr/bin/nsenter', '-t', h, '-m', '-r', '/bin/busybox', 'echo', 'hi2'], ['/bin/sh', '-c', 'nsenter -t ' + h + ' -m -r -w /bin/sh -c "echo hi3"'], ['/usr/bin/nsenter', '-t', h, '-m', '/bin/busybox', 'echo', 'hi4']]) { const x = await PenguinTab.ctl(a); log('[diag] ' + a.join(' ') + ' -> ' + x.code + ' ' + x.out + x.err); } }
  const mem1 = await PenguinTab.mem();
  log('[time] Linux boot (machine start to pengd ready) ' + Math.round(mem1.bootMs) + ' ms; first command in the tab, run message to exit ' + Math.round(r.total) + ' ms (boot message ' + Math.round(r.bootMs) + ' ms)');
  const firstA = r;
  r = await run(A, 'true'); log('[time] next command in the same conversation ' + Math.round(r.total) + ' ms (boot ' + Math.round(r.bootMs) + ')');
  r = await run(A, 'echo $HOME $LC_ALL; pwd'); ok(r.out === '/root C.UTF-8\n/root\n', 'env and cwd from the run message', r.out);
  r = await run(A, 'pwd', { cwd: '/tmp' }); ok(r.out === '/tmp\n', 'cwd /tmp', r.out);
  r = await run(A, 'ls /files/ >/dev/null && readlink /files && test -f /etc/ssl/certs/ca-certificates.crt -o -f /etc/ssl/cert.pem -o -n "$SSL_CERT_FILE" && echo seeded', {}); ok(/\/root/.test(r.out) && /seeded/.test(r.out), 'run links and blobs are in place', r.out + r.err);
  // walios's parts through the core: files (opfs-worker.js), network (wisp-worker.js), host calls
  r = await run(A, 'grep -E " /root " /proc/mounts | cut -d" " -f3 | head -1; echo bridged > /root/bridged; cat /root/bridged');
  ok(/virtiofs|fuse/.test(r.out) && /bridged\n$/.test(r.out), 'files: /root is walios\'s file worker', r.out + r.err);
  r = await run(A, 'wget -T 20 -qO- "http://192.0.2.10/?n=5"');
  ok(r.code === 0 && r.out === 'hello /?n=5\n', 'network: through walios\'s network worker', { code: r.code, out: r.out, err: r.err.slice(-300) });
  { const hc = []; const f = (ev) => { if (ev.data && ev.data.t === 'hostcall') { hc.push(ev.data); A.w.postMessage({ t: 'hostcall-reply', id: ev.data.id, reply: { ok_call: true, value: 42 } }); } }; A.w.addEventListener('message', f);
    r = await run(A, 'exec 3<>/dev/hostcall; echo \'{"t":"call","id":"h1","op":"ping","plain":1,"args":{}}\' >&3; for i in 1 2 3 4 5; do read -r l <&3 && { echo "$l"; break; }; done');
    A.w.removeEventListener('message', f); ok(hc.length === 1 && /42/.test(r.out), 'host call: /dev/hostcall to the host and back', { calls: hc.length, out: r.out, err: r.err.slice(-300) }); }
  await memory('1 conversation', A);
  // 2. a second conversation on the same Linux: its own /root and /tmp
  const B = ensure(); r = await run(B, 'true'); log('[time] first command of a new conversation (Linux already up) ' + Math.round(r.total) + ' ms (boot ' + Math.round(r.bootMs) + ')');
  r = await run(B, 'true'); log('[time] its next command ' + Math.round(r.total) + ' ms');
  await run(A, 'echo A > /root/who; echo A > /tmp/t');
  r = await run(B, 'cat /root/who /tmp/t 2>&1; echo B > /root/who; cat /root/who'); ok(/No such file/.test(r.out) && /B\n$/.test(r.out) && !/^A$/m.test(r.out), 'second conversation does not see the first one\'s /root and /tmp', r.out);
  r = await run(A, 'cat /root/who /tmp/t'); ok(r.out === 'A\nA\n', 'first conversation keeps its own', r.out);
  r = await run(A, 'uname -r; cat /proc/1/comm'); ok(/^\d+\.\d+/.test(r.out), 'the real Linux kernel', r.out.trim());
  // 3. both at once, then one terminated while the other runs
  const loop = 'i=0; while [ $i -lt 20 ]; do i=$((i+1)); echo A$i; sleep 0.1; done';
  const ra = run(A, loop);
  B.w.onmessage = null; const bl = []; let bstarted = false;
  const rb = WB.runMessage({ kind: 'tool', base: BASE, busybox: WB.BUSYBOX, manifest: {}, blobs: { '/tmp/bloop.sh': new TextEncoder().encode('while :; do echo B; sleep 0.1; done\n').buffer }, argv: ['busybox', 'sh', '-c', 'sh /tmp/bloop.sh'], pty: false, cols: 120, rows: 40 });
  B.w.onmessage = (ev) => { if (ev.data.t === 'out') { bl.push(ev.data.s); bstarted = true; } else if (ev.data.t === 'boot') B.w.postMessage({ t: 'stdin-eof' }); };
  B.w.postMessage(await rb);
  await sleep(800); ok(bstarted, 'second conversation runs at the same time', bl.length);
  B.w.terminate(); const tEnd = now();
  r = await ra; ok(r.code === 0 && (r.out.match(/^A\d+$/gm) || []).length === 20 && !/B/.test(r.out), 'first conversation finishes while the second is terminated', { code: r.code, lines: (r.out.match(/^A\d+$/gm) || []).length });
  await sleep(500);
  r = await run(A, 'ps -o pid,args | grep -c "[b]loop"'); ok(r.out.trim() === '0', 'terminate() ended the second conversation\'s processes', r.out.trim());
  // 4. stdin
  r = await run(A, 'cat; echo done', { keepStdin: true, onBoot: () => { A.w.postMessage({ t: 'stdin', data: 'abc\n' }); A.w.postMessage({ t: 'stdin-eof' }); } });
  ok(r.out === 'abc\ndone\n', 'stdin, then stdin-eof', r.out);
  // 5. pty
  r = await run(A, 'tty; stty size; [ -t 1 ] && echo isatty', { pty: true, cols: 100, rows: 30 });
  ok(/\/dev\/pts\/\d+/.test(r.out) && /30 100/.test(r.out) && /isatty/.test(r.out), 'pty with the run\'s size', r.out);
  // 6. killall: the run ends with 137, the kernel stays
  let t0 = now(); r = await run(A, 'echo start; sleep 100; echo never', { onOut: (m, all) => { if (/start/.test(all) && !A.k) { A.k = 1; A.w.postMessage({ t: 'killall' }); } } }); A.k = 0;
  ok(r.code === 137 && !/never/.test(r.out) && r.ts.includes('killed-all'), 'killall: exit 137', { code: r.code, out: r.out, ms: Math.round(now() - t0) });
  r = await run(A, 'cat /root/who'); ok(r.out === 'A\n', 'after killall the conversation\'s files are still there', r.out);
  // 7. stopall / contall
  let st = null, ct = null, linesAtStop = 0, linesAfter = 0;
  const rs = run(A, 'i=0; while [ $i -lt 30 ]; do i=$((i+1)); echo $i; sleep 0.05; done; echo end');
  await sleep(600); A.w.addEventListener('message', (ev) => { if (ev.data.t === 'stopped-all') st = ev.data; if (ev.data.t === 'contd-all') ct = ev.data; });
  A.w.postMessage({ t: 'stopall' }); for (let i = 0; i < 40 && !st; i++) await sleep(50);
  ok(st && st.parked >= 1 && st.live >= st.parked, 'stopall: stopped-all with parked, live, computing', st);
  A.w.postMessage({ t: 'contall' }); for (let i = 0; i < 40 && !ct; i++) await sleep(50);
  ok(ct && ct.parked === 0, 'contall: contd-all', ct);
  r = await rs; ok(r.code === 0 && /30\nend\n$/.test(r.out), 'the stopped run goes on and ends', { code: r.code, tail: r.out.slice(-12) });
  // 8. stats while running
  const stats = []; A.w.addEventListener('message', (ev) => { if (ev.data.t === 'stats') stats.push(ev.data); });
  r = await run(A, 'sleep 1.3'); await sleep(300); ok(stats.length >= 1 && stats.some((s) => s.done) && stats.some((s) => !s.done && s.procs >= 1), 'stats each second and at the end', stats.map((s) => ({ procs: s.procs, mem: s.mem, done: !!s.done })));
  // 9. stubs answer
  const lp = want(A, 'listening'); A.w.postMessage({ t: 'listening', id: 7 }); const l = await lp; ok(l.id === 7 && Array.isArray(l.ports), 'listening stub', l);
  const vp = want(A, 'vm-snapshot'); A.w.postMessage({ t: 'vm-snapshot', id: 8 }); const v = await vp; ok(v.id === 8, 'vm-snapshot stub', v);
  const ds = want(A, 'disk-synced'); A.w.postMessage({ t: 'disk-sync', id: 9 }); ok((await ds).id === 9, 'disk-sync stub');
  // 10. five conversations
  const more = [ensure(), ensure(), ensure(), ensure()]; const tf = now();
  const rr = await Promise.all(more.map((k, i) => run(k, 'echo c' + i + ' > /root/who; cat /root/who')));
  ok(rr.every((x, i) => x.out === 'c' + i + '\n'), 'four more conversations at once, each its own /root', rr.map((x) => x.out.trim()));
  log('[time] four new conversations, first command each, all at once: ' + Math.round(now() - tf) + ' ms');
  await memory('5 conversations', A);
  for (const k of more) k.w.terminate(); await sleep(1500);
  await memory('after terminating 4', A);
  if (${!!process.env.STANDALONE}) {   // penguin's wali-worker.js as a real per-conversation worker: a Linux of its own
    const S = { w: new PenguinTab.RealWorker('/walios/penguin/kernel/wali-worker.js') }; S.w.postMessage(CFG);
    r = await run(S, 'echo alone; uname -r; cat /root/who 2>&1'); ok(r.code === 1 && /^alone\n7\./.test(r.out) && /No such file/.test(r.out), 'standalone wali-worker.js: its own Linux', { code: r.code, out: r.out, ms: Math.round(r.total) });
    S.w.terminate();
  }
  postMessage({ t: 'done', oks, fails });
}
main().catch((e) => { log('FAIL harness: ' + (e.stack || e)); postMessage({ t: 'done', oks, fails: fails + 1 }); });
`;
const page = `<!doctype html><meta charset=utf-8><script>
window.__out = ''; const w = new Worker('/host.js');
w.onmessage = (e) => { const d = e.data; if (d.t === 'log') { window.__out += d.s + '\\n'; console.log('[h] ' + d.s); } else if (d.t === 'done') { window.__out += 'oks ' + d.oks + ', fails ' + d.fails + '\\n'; window.__done = true; } };
w.onerror = (e) => { window.__out += 'host worker error: ' + e.message + '\\n'; window.__done = true; };
</script>`;
const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
  const send = (body, type) => { r.writeHead(200, { ...H, 'Content-Type': type }); r.end(body); };
  if (p === '/' || p === '/index.html') return send(page, 'text/html');
  if (p === '/host.js') return send(host, 'text/javascript');
  if (p === '/local-index.json') return send(JSON.stringify(idx), 'application/json');
  const f = p.startsWith('/pbin/') ? path.join(HERE, 'bin', path.basename(p)) : p.startsWith('/walios/penguin/') ? path.join(HERE, p.slice(16)) : p.startsWith('/walios/') ? path.join(WAL, p.slice(8)) : '';
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404, H); return r.end(); }
  r.writeHead(200, { ...H, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const O = 'http://127.0.0.1:' + srv.address().port;
const pw = createRequire(import.meta.url)('playwright'), kind = pw[process.env.BROWSER || 'chromium'];
const prof = process.env.BROWSER === 'webkit' && process.platform === 'darwin' && fs.mkdtempSync('/tmp/penguin-webkit-'), b = prof ? await kind.launchPersistentContext(prof, { headless: true }) : await kind.launch({ headless: true }), pg = await b.newPage();
if (prof) process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
pg.on('console', (m) => { if (process.env.VERBOSE) console.log('[console] ' + m.text().slice(0, 300)); }); pg.on('crash', () => console.log('[page crashed]'));
pg.on('pageerror', (e) => console.log('[page error] ' + e.message));
const t0 = Date.now(); let last = '';
try { await pg.goto(O + '/'); const end = Date.now() + TMO;
  while (Date.now() < end) { const o = await pg.evaluate(() => window.__out); if (o.length > last.length) { process.stdout.write(o.slice(last.length)); last = o; } if (await pg.evaluate(() => window.__done)) break; await new Promise((r) => setTimeout(r, 300)); }
  if (!(await pg.evaluate(() => window.__done))) console.log('FAIL: not done in ' + TMO / 1000 + ' s');
} catch (e) { console.log('FAIL ' + e.message.split('\n')[0]); }
console.log('[' + (process.env.BROWSER || 'chromium') + ', ' + Math.round((Date.now() - t0) / 1000) + ' s]'); await b.close(); srv.close(); SRV.close(); RELAY.close?.(); process.exit(0);
