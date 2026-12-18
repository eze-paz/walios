// node desktop-live.mjs [port]: walios's XFCE desktop on Penguin, live in a page you can use (http://127.0.0.1:8790/).
// The packages are those of desktop.sh (fetched first with `sh desktop.sh` or fetch-bin.mjs). The page boots Linux, starts the
// desktop the way t-desktop.sh does, then connects to Xvfb on port 6000 inside Linux and shows it with walios's walios-x11.js
// (read from ../walios-layout, not copied). Not a test: it runs on this PC, in whatever browser opens the page.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
process.chdir(path.dirname(fileURLToPath(import.meta.url)));
process.env.BLOCKS ||= '4095';
const { WALIOS } = await import('./walios-dir.mjs'), WAL = path.resolve(WALIOS);
const SKIP = /^(atril|ristretto|xfce4-taskmanager|netsurf|mousepad|xfce4-terminal)$/, idx = JSON.parse(fs.readFileSync(WAL + '/package-index.json', 'utf8'));
const tars = idx.desktop.tars.filter((x) => !SKIP.test(x.name)).map((x) => x.file), demo = Object.keys(idx.files).filter((k) => k.endsWith('desktop-demo.tar.gz'));
const F = [...tars, ...demo].map((f) => 'bin/' + f.split('/').pop() + '=.').concat(Object.values(idx.desktop.programs).map((f) => { const b = 'bin/' + f.split('/').pop(); let n = b.split('/').pop().replace(/\.wasm$/, ''); if (n === 'xorg-server') n = 'Xvfb'; return b + '=usr/bin/' + n; }));
const miss = F.map((s) => s.slice(0, s.lastIndexOf('='))).filter((f) => !fs.existsSync(f)); if (miss.length) { console.log('missing (run sh desktop.sh once): ' + miss.join(' ')); process.exit(1); }
process.env.FILES = F.join(',');
const W = +(process.env.W || 1280), H = +(process.env.H || 720);
// t-desktop.sh without the dump: the session stays up until the page is closed
const script = fs.readFileSync('t-desktop.sh', 'utf8').split('\nsleep 45')[0].replace(/768x480x24/, `${W}x${H}x24`).replace(/ -fbdir \/tmp/, '') + '\necho "@t $(cut -d\' \' -f1 /proc/uptime) desktop started"\nwhile :; do sleep 3600; done\n';
const { rootfs } = await import('./rootfs.mjs'); console.log('building the initramfs...'); const init = rootfs('cd /root\n' + script, [{ path: 'etc/hosts', data: '127.0.0.1\tlocalhost\n' }]); console.log('initramfs ' + Math.round(init.length / 1e6) + ' MB');
const HD = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store' }, T = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const page = `<!doctype html><meta charset=utf-8><title>Penguin desktop</title>
<style>body{margin:0;background:#111;color:#ccc;font:13px system-ui}#c{display:block;margin:0 auto;outline:none;max-width:100vw;max-height:calc(100vh - 22px)}#s{height:22px;line-height:22px;padding:0 8px;white-space:nowrap;overflow:hidden}</style>
<div id=s>starting Linux...</div><canvas id=c tabindex=0 width=${W} height=${H}></canvas>
<script src=/walios/kernel/walios-x11.js></script>
<script type=module>
const st = document.getElementById('s'), say = (t) => { st.textContent = t; console.log(t); }, t0 = performance.now(), sec = () => ((performance.now() - t0) / 1000).toFixed(1) + ' s';
const { bootMachine, consoleDevice, entropyDevice } = await import('/host/dist/index.js');
globalThis.WORKER_POOL = 8; await (await import('/host/dist/platform.js')).preparePool();
const P = await import('/host/dist/pool.js'), pool = P.createPool(Math.min(65535, ${+process.env.BLOCKS} * 16));
const sw = new Worker('/host/dist/swap-worker.js', { type: 'module' }); sw.postMessage({ ...pool, file: false }); await new Promise((r) => { sw.onmessage = r; });
const net = await (await import('/host/dist/net-host.js')).createNetwork({ relay: 'ws://127.0.0.1:1/wisp' });
let log = ''; const d = new TextDecoder(); window.__log = () => log;
const con = new WritableStream({ write(b) { const s = d.decode(b); log += s; const m = s.match(/@t ([\\d.]+) (.*)/); if (m) say('Linux: ' + m[2] + ' (' + sec() + ')'); } });
const init = new Uint8Array(await (await fetch('/init.cpio')).arrayBuffer());
const m = await bootMachine({ pool, cpus: 4, args: [...net.args, 'rdinit=/init', 'quiet'], initcpio: init, plugins: [consoleDevice(null, con), entropyDevice(), net.device] });
m.closed.then(() => say('Linux stopped (' + sec() + ')'), (e) => say('Linux stopped: ' + e.message));
// a MessagePort-like object over Penguin's connection, the transport walios-x11.js speaks
async function xport() { for (;;) { try { const c = await net.connect(6000), w = c.writable.getWriter(), r = c.readable.getReader(); const p = { onmessage: null,
  postMessage(msg) { if (msg.t === 'data') w.write(new Uint8Array(msg.b)).catch(() => {}); else if (msg.t === 'close') c.close(); } };
  (async () => { for (;;) { const { value, done } = await r.read().catch(() => ({ done: true })); if (done) { p.onmessage?.({ data: { t: 'eof' } }); return; } const b = value.slice().buffer; p.onmessage?.({ data: { t: 'data', b } }); } })();
  return p; } catch { await new Promise((r) => setTimeout(r, 500)); } } }
const canvas = document.getElementById('c');
say('waiting for the X server...'); const s = WaliosX11.attach(await xport(), canvas, { log: (t) => console.log('[x11] ' + t) });
s.onclose = (e) => say('X connection closed: ' + (e?.message || ''));
const info = await s.ready; say('connected to ' + info.vendor + ' ' + info.width + 'x' + info.height + ' (' + sec() + '); the desktop draws in about 30 s more. Click the screen to type into it.'); canvas.focus();
window.__x11 = s;
</script>`;
const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
  if (p === '/') { r.writeHead(200, { ...HD, 'Content-Type': 'text/html' }); return r.end(page); }
  if (p === '/init.cpio') { r.writeHead(200, HD); return r.end(init); }
  const f = p.startsWith('/host/') ? path.resolve('host' + p.slice(5)) : p.startsWith('/walios/') ? path.join(WAL, p.slice(8)) : '';
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { ...HD, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
const port = +(process.argv[2] || 8790); srv.listen(port, '127.0.0.1', () => console.log('open http://127.0.0.1:' + port + '/'));
