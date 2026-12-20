// ENGINE=penguin|walios BROWSER=chromium|firefox|webkit node -r ./pw-159.cjs t-keylat.mjs: how long a key typed into xfce4-terminal takes to
// show on the screen, in Penguin's XFCE page (x11-live.mjs) and in walios's own demos/desktop.html (its kernel, wali-worker.js), at 1280x800.
// Keys go in as the page sends them (walios-x11.js XTEST, session.fake); a worker reads Xvfb's framebuffer in place (fbuf-open) and notes
// when the terminal's area first changes (keylat-probe.js). THROTTLE=4: a 4 times slower CPU (Chromium). N=30 single keys (300 ms of quiet and GAP=100 ms between them; IDLE=ms: the desktop rests that long before the first), a 200-key paste, `seq 1 2000`.
// Both start the same terminal: xfce4-terminal --disable-server, 80x24 at +200+150, busybox sh, no cursor blink.
import './queue.mjs';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { WALIOS } from './walios-dir.mjs';
const ENGINE = process.env.ENGINE || 'penguin', B = process.env.BROWSER || 'chromium', TMO = +(process.env.TMO || 105) * 1000, N = +(process.env.N || 30), t00 = Date.now();
const WAL = path.resolve(WALIOS), HERE = path.resolve('.');
setTimeout(() => { console.log('[keylat] time limit'); process.exit(2); }, TMO + 10000).unref();
const el = () => ((Date.now() - t00) / 1000).toFixed(1) + ' s';
// the terminal, started the same way in both: walios's deskenv (desktop.html), then xfce4-terminal once the panel runs
let TERM = String.raw`deskenv() { export XDG_RUNTIME_DIR=/run/user/0 XDG_CURRENT_DESKTOP=XFCE XDG_MENU_PREFIX=xfce- DBUS_SESSION_BUS_ADDRESS="$(head -1 /run/user/0/dbus-addr 2>/dev/null)"; s=$(ls -d /usr/share/walios-schemas/*/ 2>/dev/null | tr "\\n" :); export GSETTINGS_SCHEMA_DIR="${"$"}{s%:}"; }; ( until pidof xfce4-panel >/dev/null; do sleep 0.5; done; sleep 2; deskenv; export DISPLAY=:0 HOME=/root PS1='$ '; mkdir -p /root/.config/xfce4/terminal; printf '[Configuration]\nMiscCursorBlinks=FALSE\nColorUseTheme=FALSE\nColorBackground=#102030\nColorForeground=#f0f0f0\nScrollingBar=TERMINAL_SCROLLBAR_NONE\nMiscMenubarDefault=FALSE\nMiscToolbarDefault=FALSE\n' >/root/.config/xfce4/terminal/terminalrc; xfce4-terminal --disable-server --geometry=80x24+200+150 -x sh >/tmp/term.log 2>&1 ) >/dev/null 2>&1 &`;
function stats(a) { const v = a.filter((x) => x != null).sort((x, y) => x - y); if (!v.length) return 'none'; const q = (p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  return 'median ' + q(0.5).toFixed(1) + ', min ' + v[0].toFixed(1) + ', p10 ' + q(0.1).toFixed(1) + ', p90 ' + q(0.9).toFixed(1) + ', max ' + v[v.length - 1].toFixed(1) + ' (' + v.length + ' of ' + a.length + ')'; }
// LOAD=n: n busy loops (busybox sh, no system calls) run in Linux beside the desktop, as a CPU-heavy program would
const LOADN = +(process.env.LOAD || 0); if (LOADN) TERM = 'for i in ' + Array.from({ length: LOADN }, (_, i) => i).join(' ') + '; do ( while :; do :; done ) >/dev/null 2>&1 & done; ' + TERM;
let url, stop = () => {}, srvPid = 0;
// CPU seconds used so far by the browser's processes (this process's children, the page server's left out), from ps
const cpu = () => { try { const { execFileSync } = require('node:child_process'), kids = new Map(), t = new Map();
  for (const l of execFileSync('ps', ['-A', '-o', 'pid=,ppid=,time=']).toString().trim().split('\n')) { const [p, pp, tm] = l.trim().split(/\s+/); (kids.get(+pp) || kids.set(+pp, []).get(+pp)).push(+p); t.set(+p, tm.split(':').reduce((a, x) => a * 60 + +x, 0)); }
  let n = 0; const walk = (p) => { for (const k of kids.get(p) || []) if (k !== srvPid) { n += t.get(k); walk(k); } }; walk(process.pid); return n; } catch { return NaN; } };
const require = createRequire(import.meta.url); let idle0 = null, idleCpu = null;
if (ENGINE === 'penguin') {
  url = await new Promise((ok, no) => { const c = spawn(process.execPath, ['x11-live.mjs', '0'], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env }); let out = '';
    c.stdout.on('data', (b) => { out += b; const m = /open (http:\S+)/.exec(out); if (m) { console.log('[server] ready (' + el() + ')'); ok(m[1]); } });
    c.on('exit', (code) => no(new Error('x11-live.mjs exited ' + code + ': ' + out))); srvPid = c.pid; stop = () => { try { c.kill('SIGKILL'); } catch {} }; process.on('exit', stop); });
} else {
  // walios's site as GitHub Pages serves it, with COOP/COEP, the packages from bin/ (the 'local' mirror, as core-page.mjs) and the terminal
  // in place of the README window
  const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store' };
  const T = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.wasm': 'application/wasm', '.css': 'text/css' };
  const idx = JSON.parse(fs.readFileSync(WAL + '/package-index.json', 'utf8'));
  for (const [n, f] of Object.entries(idx.files || {})) if (fs.existsSync('bin/' + path.basename(n))) f.local = '/pbin/' + path.basename(n);
  let desk = fs.readFileSync(WAL + '/demos/desktop.html', 'utf8');
  const readme = `'( sleep 30; deskenv; mousepad /root/Desktop/README.txt >/tmp/mousepad.log 2>&1; echo "__mousepad exited $?"; tail -c 1500 /tmp/mousepad.log ) &'`;
  if (!desk.includes(readme)) throw new Error('demos/desktop.html changed: no README line'); desk = desk.replace(readme, () => JSON.stringify(TERM.replace(/^deskenv\(\) \{.*?\}; /, '')));
  desk = desk.replace('<script src="../kernel/walios-backend.js', () => `<script>self.WALIOS_CONFIG = { packageIndex: '/local-index.json', mirrors: ['local', 'dropbox', 'cloudflare'] };</script>\n<script src="../kernel/walios-backend.js`);
  const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
    const send = (body, type) => { r.writeHead(200, { ...H, 'Content-Type': type }); r.end(body); };
    if (p === '/demos/desktop.html') return send(desk, 'text/html');
    if (p === '/local-index.json') return send(JSON.stringify(idx), 'application/json');
    if (p === '/keylat-probe.js') return send(fs.readFileSync('keylat-probe.js'), 'text/javascript');
    const f = p.startsWith('/pbin/') ? path.join(HERE, 'bin', path.basename(p)) : path.join(WAL, p);
    if (!f.startsWith(WAL) && !f.startsWith(HERE) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404, H); return r.end(); }
    r.writeHead(200, { ...H, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); url = 'http://127.0.0.1:' + srv.address().port + '/demos/desktop.html?autostart&wisp=off&noisolation';
  stop = () => srv.close();
}
const pw = createRequire(import.meta.url)('playwright'), kind = pw[B], mac = process.platform === 'darwin';
const prof = B === 'webkit' && mac && fs.mkdtempSync('/tmp/penguin-webkit-'), ctxo = { headless: true, viewport: { width: 1280, height: 800 } };
const b = prof ? await kind.launchPersistentContext(prof, ctxo) : await kind.launch({ headless: true }), pg = prof ? await b.newPage() : await (await b.newContext({ viewport: ctxo.viewport })).newPage();
if (prof) process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
// THROTTLE=n (Chromium): the page's CPU n times slower (CDP Emulation.setCPUThrottlingRate), as on a slower computer
if (+process.env.THROTTLE && B === 'chromium') await (await pg.context().newCDPSession(pg)).send('Emulation.setCPUThrottlingRate', { rate: +process.env.THROTTLE });
// HOSTLOAD=n: n workers in the page that only spin, as a computer with n fewer free cores (the Mac has 12)
if (+process.env.HOSTLOAD) await pg.addInitScript((n) => { if (location.pathname.endsWith('.js')) return; const u = URL.createObjectURL(new Blob(['for (;;) {}'], { type: 'text/javascript' })); for (let i = 0; i < n; i++) new Worker(u); }, +process.env.HOSTLOAD);
// what the page fetches once the terminal is up: typing should fetch nothing (a program's first run fetches it: pkg-host.js lazy)
let typing = false; const fetched = []; pg.on('request', (q) => { if (typing) fetched.push(q.url().replace(/^https?:\/\/[^/]+/, '')); });
if (process.env.NOBELL) await pg.addInitScript(() => { globalThis.PENGUIN_NOBELL = true; });   // Penguin without the interrupt bell (irq-bell.js)
pg.on('crash', () => console.log('[page crashed]')); pg.on('pageerror', (e) => console.log('[page error] ' + e.message));
pg.on('console', (m) => { const t = m.text(); if (process.env.VERBOSE || /^\[keylat\]/.test(t)) console.log('[console] ' + t.slice(0, 300));
  if (/terminal up/.test(t)) typing = true; if (/idle for/.test(t)) idle0 = [Date.now(), cpu()]; if (/idle done/.test(t) && idle0) { const s = (Date.now() - idle0[0]) / 1000; idleCpu = 'CPU seconds of the browser while the desktop rested ' + s.toFixed(1) + ' s: ' + (cpu() - idle0[1]).toFixed(2); } });
let code = 1;
try {
  await pg.goto(url);
  // the X session as each page keeps it: Penguin's window.__x11, walios's self.__desktop
  const sel = ENGINE === 'penguin' ? 'window.__x11' : 'self.__desktop';
  await pg.waitForFunction(sel + ' && ' + sel + '.info', null, { timeout: 90000, polling: 250 }); console.log('[keylat] X connected (' + el() + ')');
  if (ENGINE === 'penguin') await pg.evaluate((c) => window.__sh(c), TERM);
  const res = await pg.evaluate(async ({ engine, N, gap, idle, rtts }) => {
    const m = await import('/keylat-probe.js'), session = engine === 'penguin' ? window.__x11 : self.__desktop;
    const openFbuf = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = (e) => { if (e.data.t === 'fbuf') r(e.data); };
      if (engine === 'penguin') import('/host/dist/x11-fbuf.js').then((f) => f.fbufOpen(c.port2, window.__pool)); else self.__desktopWorker.postMessage({ t: 'fbuf-open', mp: c.port2 }, [c.port2]); });
    const openX = () => { const c = new MessageChannel(); if (engine === 'penguin') window.__net.tcpOpen(6000, c.port2); else self.__desktopWorker.postMessage({ t: 'tcp-open', dport: 6000, mp: c.port2 }, [c.port2]); return c.port1; };
    return m.run({ session, openFbuf, openX, rtts, N, gap, idle, log: (t) => console.log('[keylat] ' + t) });
  }, { engine: ENGINE, N, gap: +(process.env.GAP || 100), idle: +(process.env.IDLE || 0), rtts: +(process.env.RTTS || 0) });
  console.log('[keylat] ' + ENGINE + ' ' + B + ' (' + el() + ')');
  console.log('RESULT ' + ENGINE + ' ' + B + ' key first change, ms: ' + stats(res.keys.map((k) => k.first)));
  console.log('RESULT ' + ENGINE + ' ' + B + ' key last change, ms: ' + stats(res.keys.map((k) => k.first == null ? null : k.last)));
  console.log('RESULT ' + ENGINE + ' ' + B + ' key on the canvas (paint done), ms: ' + stats(res.keys.map((k) => k.paint)));
  console.log('RESULT ' + ENGINE + ' ' + B + ' page paints, ms between starts: ' + stats(res.gaps) + '; ms each: ' + stats(res.cost));
  console.log('RESULT ' + ENGINE + ' ' + B + ' keys, first: ' + res.keys.map((k) => k.first).join(' '));
  console.log('RESULT ' + ENGINE + ' ' + B + ' paste 200: first ' + res.paste.first + ', last ' + res.paste.last + ', canvas ' + res.paste.paint + ' ms');
  console.log('RESULT ' + ENGINE + ' ' + B + ' seq 1 2000: first ' + res.seq.first + ', last ' + res.seq.last + ' ms');
  if (res.rtt) console.log('RESULT ' + ENGINE + ' ' + B + ' page<->Xvfb round trip, ms: back to back ' + stats(res.rtt.hot) + (res.rtt.spaced.length ? '; spaced ' + stats(res.rtt.spaced) : '') + ' [replies ' + res.rtt.lens.join(' ') + ']');
  console.log('RESULT ' + ENGINE + ' ' + B + ' fetched while typing: ' + (fetched.length ? fetched.length + ': ' + fetched.slice(0, 8).join(' ') : 'nothing'));
  if (idleCpu) console.log('RESULT ' + ENGINE + ' ' + B + ' ' + idleCpu);
  code = 0;
} catch (e) { console.log('FAIL ' + (e.stack || e.message).split('\n').slice(0, 3).join(' | ')); try { if (ENGINE === 'penguin') console.log(await pg.evaluate(() => window.__sh('ps; tail -5 /tmp/term.log'))); } catch {} }
await b.close(); stop(); process.exit(code);
