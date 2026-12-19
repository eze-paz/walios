// node x11-live.mjs [port]: walios's XFCE desktop on Penguin, live in a page you can use: open http://127.0.0.1:8791/ (Chromium, Firefox or Safari).
// The page boots Linux in the browser, starts the desktop as walios's demos/desktop.html does, and shows it the way walios does: walios's own
// kernel/walios-x11.js over 'tcp-open' (net.tcpOpen) for X and input, and Xvfb's screen read in place over 'fbuf-open' (x11-fbuf.js).
// Mouse and keys go to X through XTEST (click the screen first to type). The screen is the window's size when the page opens.
// The packages are those of t-x11-desktop.sh (`sh t-x11-desktop.sh chromium` once fetches them). Builds on the spike's desktop-live.mjs (0dacf88).
// Not a test: it runs in whatever browser opens the page. From the page's console: __sh('ps') runs a command in Linux, __x11.stats.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
process.chdir(path.dirname(fileURLToPath(import.meta.url)));
process.env.BLOCKS ||= '4095';
const { WALIOS } = await import('./walios-dir.mjs'), WAL = path.resolve(WALIOS);
const SKIP = /^(atril|ristretto|xfce4-taskmanager|netsurf|mousepad)$/, idx = JSON.parse(fs.readFileSync(WAL + '/package-index.json', 'utf8'));
const tars = idx.desktop.tars.filter((x) => !SKIP.test(x.name)).map((x) => x.file), demo = Object.keys(idx.files).filter((k) => k.endsWith('desktop-demo.tar.gz'));
const F = [...tars, ...demo].map((f) => 'bin/' + f.split('/').pop() + '=.').concat(Object.values(idx.desktop.programs).map((f) => { const b = 'bin/' + f.split('/').pop(); let n = b.split('/').pop().replace(/\.wasm$/, ''); if (n === 'xorg-server') n = 'Xvfb'; return b + '=usr/bin/' + n; }));
const miss = F.map((s) => s.slice(0, s.lastIndexOf('='))).filter((f) => !fs.existsSync(f)); if (miss.length) { console.log('missing (run sh t-x11-desktop.sh chromium once): ' + miss.join(' ')); process.exit(1); }
// LAZY (default; LAZY=0 for the old way): the image holds only stubs (#!wali-manifest) for the programs; each is fetched and converted in the
// browser the first time it runs (pkg-host.js, walios's way), and kept in Cache Storage after that. Everything else (data, icons, themes) is in the image.
const LAZY = process.env.LAZY !== '0', manifest = {}, progs = new Map();
const isWasm = (d) => d && typeof d !== 'string' && d.length > 8 && d[0] === 0 && d[1] === 0x61 && d[2] === 0x73 && d[3] === 0x6d;
const isSide = (d) => d.subarray(8, 40).includes(Buffer.from('dylink'));
const vOf = (d) => (d.length.toString(36) + require('node:crypto').createHash('sha1').update(d.subarray(0, 1 << 16)).digest('hex').slice(0, 8));
import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
let lazyExtra = [];
if (LAZY) {
  const { untarAll, convert } = await import('./rootfs.mjs');
  const stub = (e, name, data) => { const url = '/prog/' + e.path + '?v=' + vOf(data); manifest[name] = url; progs.set(url.split('?')[0], data); return { path: e.path, data: '#!wali-manifest\n', mode: 0o755 }; };
  for (const f of F) { const i = f.lastIndexOf('='), h = f.slice(0, i), g = f.slice(i + 1);
    const ents = /\.tar\.gz$/.test(h) ? untarAll(h, g) : [{ path: g.replace(/^\//, ''), data: fs.readFileSync(h), mode: 0o755 }];
    for (const e of ents) { const name = e.path.split('/').pop();
      if (isWasm(e.data) && !isSide(e.data) && !manifest[name] && /(^|\/)(s?bin|libexec)\//.test(e.path)) lazyExtra.push(stub(e, name, e.data));
      else lazyExtra.push(e.data && typeof e.data !== 'string' ? { ...e, data: convert(e.data) } : e); } }
  console.log('lazy: ' + Object.keys(manifest).length + ' programs fetched on first run, ' + Math.round([...progs.values()].reduce((n, d) => n + d.length, 0) / 1e6) + ' MB of them');
} else process.env.FILES = F.join(',');
// t-x11-desktop-guest.sh up to the start of XFCE, at the window's size (penguin.screen= on the kernel's command line), Xvfb with -noreset
// (x11-session.js says why); then the console runs the lines the page sends (__sh), and Linux stays up until the page is closed.
const guest = fs.readFileSync('t-x11-desktop-guest.sh', 'utf8');
const script = guest.slice(0, guest.indexOf('nc -l -p 8099')).split('\n').filter((l) => !/nc -l -p 6097/.test(l)).join('\n')
  .replace('1280x720x24', '$S').replace('-nolock -fbdir', '-nolock -noreset -fbdir')
  .replace('ln -sf', 'S=$(sed -n "s/.*penguin.screen=\\([0-9x]*\\).*/\\1x24/p" /proc/cmdline); S=${S:-1280x800x24}\nln -sf')
  + '\necho "@x $(now) s: desktop started"\nwhile read -r l; do sh -c "$l" 2>&1; echo @@done; done\nwhile :; do sleep 3600; done\n';
// Penguin's look (look/, notes/look.md): themes, icons, fonts, wallpaper and the desktop's settings; LOOK=0 leaves walios's own look.
// LOOK_TAR=<file> takes a local look pack instead of the published one.
// LOOK_VARIANT=mint|xubuntu|yaru (process.env.LOOK_VARIANT, read by look/look.mjs): a distribution look of the comparison, from a local pack.
if (process.env.LOOK !== '0') { const L = await import('./look/look.mjs'); if (process.env.LOOK_TAR) console.log('look pack: ' + process.env.LOOK_TAR);
  try { await L.fetchLook(); lazyExtra.push(...L.lookEntries()); } catch (e) { console.log('look: ' + e.message + '; the desktop keeps walios\'s look'); } }
const { rootfs } = await import('./rootfs.mjs'); console.log('building the initramfs...');
// with LAZY the packages device comes first (/.walios, its helper); the desktop starts once the page has given it the program list
const pkgLines = LAZY ? (await import('./pkg-host.js')).initLines + 'mkdir -p /run; while [ ! -e /run/pkg-ready ]; do sleep 0.1; done\n' : '';
const init = rootfs(pkgLines + 'cd /root\n' + script, [{ path: 'etc/hosts', data: '127.0.0.1\tlocalhost\n' }, ...lazyExtra]); console.log('initramfs ' + Math.round(init.length / 1e6) + ' MB');
const HD = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store' }, T = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const page = `<!doctype html><meta charset=utf-8><title>Penguin desktop</title>
<style>body{margin:0;background:#000;color:#ccc;font:13px system-ui;overflow:hidden}#c{position:fixed;inset:0;margin:auto;outline:none;max-width:100%;max-height:100%}#s{position:fixed;left:0;bottom:0;padding:2px 8px;background:#000a;z-index:1;white-space:nowrap}</style>
<div id=s>loading Linux...</div><canvas id=c tabindex=0></canvas>
<script src=/walios/kernel/walios-x11.js></script>
<script type=module>
// the screen is the window's size, as walios's demos/desktop.html picks it
// ?scale=2 (or ?scale=auto: the screen's devicePixelRatio): X is that many times larger and GTK draws at that scale, so text is sharp on HiDPI
// screens (4 times the pixels for Xvfb to draw); ?compositor=1: xfwm4's compositor, shadows under windows and menus (look/guest.sh)
const Q = new URLSearchParams(location.search), K = Q.get('scale') === 'auto' ? Math.max(1, Math.min(2, Math.round(devicePixelRatio))) : Math.max(1, Math.min(2, +Q.get('scale') || 1));
const CW = Math.max(800, Math.min(1920, Math.floor(innerWidth / 8) * 8)), CH = Math.max(600, Math.min(1200, Math.floor(innerHeight / 2) * 2)), SW = CW * K, SH = CH * K;
const st = document.getElementById('s'), say = (t) => { st.textContent = t; console.log(t); }, t0 = performance.now(), sec = () => ((performance.now() - t0) / 1000).toFixed(1) + ' s';
const { bootMachine, consoleDevice, entropyDevice } = await import('/host/dist/index.js');
globalThis.WORKER_POOL = 8; await (await import('/host/dist/platform.js')).preparePool();
const P = await import('/host/dist/pool.js'), pool = P.createPool(Math.min(65535, ${+process.env.BLOCKS} * 16));
const sw = new Worker('/host/dist/swap-worker.js', { type: 'module' }); sw.postMessage({ ...pool, file: false }); await new Promise((r) => { sw.onmessage = r; });
const net = await (await import('/host/dist/net-host.js')).createNetwork({ relay: 'ws://127.0.0.1:1/wisp' });
const { fbufOpen } = await import('/host/dist/x11-fbuf.js');
let log = ''; const d = new TextDecoder(); window.__log = () => log;
const con = new WritableStream({ write(b) { const s = d.decode(b); log += s; const m = s.match(/@x ([\\d.]+ s): (.*)/); if (m) say('Linux: ' + m[2] + ' (' + m[1] + ' after boot, ' + sec() + ' in the page)'); } });
let cinc; const cin = new ReadableStream({ start(c) { cinc = c; } });
// __sh('ps'): runs a command in Linux (the console's shell after the desktop started) and gives back what it printed
let shq = Promise.resolve(); window.__sh = (cmd) => (shq = shq.then(async () => { const from = log.length; cinc.enqueue(new TextEncoder().encode(cmd + '\\n'));
  while (!/@@done/.test(log.slice(from))) await new Promise((r) => setTimeout(r, 100)); return log.slice(from).replace(/\\r/g, '').replace(/@@done[\\s\\S]*/, ''); }));
say('loading Linux and the desktop files...');
const MANIFEST = ${JSON.stringify(manifest)}, LAZY = ${LAZY};
let pkg = null; if (LAZY) { const { startPkg } = await import('/pkg-host.js');
  pkg = await startPkg({ post: (m) => { if (m.t === 'hostcall') pkg.hostcallReply({ id: m.id, reply: { ok_call: false, error: 'no host here' } }); }, base: location.href, remote: await import('/host/dist/virtio/remote.js'), log: (t) => console.log(t.trimEnd()) }); window.__pkg = pkg; }
const init = new Uint8Array(await (await fetch('/init.cpio')).arrayBuffer());
say('starting Linux...');
const m = await bootMachine({ pool, cpus: 4, args: [...net.args, 'rdinit=/init', 'quiet', 'penguin.screen=' + SW + 'x' + SH, 'penguin.scale=' + K, ...(Q.get('compositor') === '1' ? ['penguin.compositor=1'] : [])], initcpio: init, plugins: [consoleDevice(cin, con), entropyDevice(), net.device, ...(pkg ? [pkg.device] : [])] });
if (pkg) pkg.run({ manifest: MANIFEST }).then(() => pkg.writeFiles({ '/run/pkg-ready': '1' })).then(() => say('Linux up; programs load the first time they run (' + sec() + ')'), (e) => say('packages: ' + e.message));
m.closed.then(() => say('Linux stopped (' + sec() + ')'), (e) => say('Linux stopped: ' + e.message));
// wait for X (a connection that opens), then attach as walios's page does: tcp-open for the X connection, fbuf-open for the screen
for (;;) { try { (await net.connect(6000)).close(); break; } catch { await new Promise((r) => setTimeout(r, 300)); } }
const canvas = document.getElementById('c'); canvas.width = SW; canvas.height = SH; if (K > 1) { canvas.style.width = CW + 'px'; canvas.style.height = CH + 'px'; }
const ch = new MessageChannel(), fb = new MessageChannel(); net.tcpOpen(6000, ch.port2); fbufOpen(fb.port2, pool);
const s = WaliosX11.attach(ch.port1, canvas, { fbufPort: fb.port1, log: (t) => console.log('[x11] ' + t) });
s.onclose = (e) => say('X connection closed: ' + (e?.message || ''));
const info = await s.ready; say('connected to ' + info.vendor + ' ' + info.width + 'x' + info.height + (s.stats.fbuf ? ', screen read in place' : '') + ' (' + sec() + '); the desktop draws in about 10 s more. Click the screen to type into it.');
canvas.focus(); setTimeout(() => { st.style.display = 'none'; }, 30000);
window.__x11 = s; window.__net = net;
</script>`;
const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
  if (p === '/') { r.writeHead(200, { ...HD, 'Content-Type': 'text/html' }); return r.end(page); }
  if (p === '/init.cpio') { r.writeHead(200, HD); return r.end(init); }
  if (progs.has(p)) { r.writeHead(200, { ...HD, 'Content-Type': 'application/wasm' }); return r.end(progs.get(p)); }
  if (/^\/[\w.-]+\.m?js$/.test(p) && fs.existsSync('.' + p)) { r.writeHead(200, { ...HD, 'Content-Type': 'text/javascript' }); return fs.createReadStream('.' + p).pipe(r); }   // pkg-host.js and the modules of its worker
  const f = p.startsWith('/host/') ? path.resolve('host' + p.slice(5)) : p.startsWith('/walios/') ? path.join(WAL, p.slice(8)) : '';
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { ...HD, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
const port = +(process.argv[2] || 8791); srv.listen(port, '127.0.0.1', () => console.log('open http://127.0.0.1:' + port + '/'));
