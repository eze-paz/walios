// node desktop-live.mjs [port]: walios's XFCE desktop on Penguin, live in a page you can use (http://127.0.0.1:8790/). The screen is the window's size when the page opens.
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
// t-desktop.sh without the dump: the session stays up until the page is closed
const script = fs.readFileSync('t-desktop.sh', 'utf8').split('\nsleep 45')[0].replace(/768x480x24/, '$S').replace('ln -sf', 'S=$(sed -n "s/.*penguin.screen=\\([0-9x]*\\).*/\\1x24/p" /proc/cmdline); S=${S:-1280x800x24}\nln -sf').replace(/ -fbdir \/tmp/, '') + '\necho "@t $(cut -d\' \' -f1 /proc/uptime) desktop started"\nwhile read -r l; do sh -c "$l" 2>&1; echo @@done; done\nwhile :; do sleep 3600; done\n';
const { rootfs } = await import('./rootfs.mjs'); console.log('building the initramfs...'); const init = rootfs('cd /root\n' + script, [{ path: 'etc/hosts', data: '127.0.0.1\tlocalhost\n' }]); console.log('initramfs ' + Math.round(init.length / 1e6) + ' MB');
const HD = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store' }, T = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const page = `<!doctype html><meta charset=utf-8><title>Penguin desktop</title>
<style>body{margin:0;background:#000;color:#ccc;font:13px system-ui;overflow:hidden}#c{position:fixed;inset:0;margin:auto;outline:none;max-width:100%;max-height:100%}#s{position:fixed;left:0;bottom:0;padding:2px 8px;background:#000a;z-index:1;white-space:nowrap}#bb{position:fixed;top:10px;right:10px;z-index:3;font:600 13px system-ui;padding:8px 14px;border-radius:9px;border:1px solid #34e5a0;background:#06281a;color:#34e5a0;cursor:pointer}
#bb:hover{background:#0a3b28}
#bx{position:fixed;inset:0;z-index:2;background:#000;display:flex;flex-direction:column}
#bxbar{display:flex;gap:6px;padding:6px;background:#0b1014;border-bottom:1px solid #24323a;box-sizing:border-box}
#bxbar input{flex:1;font:13px system-ui;padding:7px 10px;border-radius:7px;border:1px solid #24323a;background:#121a20;color:#d6e1e8;outline:none}
#bxbar button{font:600 13px system-ui;padding:7px 12px;border-radius:7px;border:1px solid #24323a;background:#121a20;color:#d6e1e8;cursor:pointer}
#bxbar button:hover{border-color:#34e5a0}
#bf{flex:1;border:0;background:#fff}</style>
<div id=s>starting Linux...</div><canvas id=c tabindex=0></canvas>
<button id=bb title="AnuraOS-style browser: pages render in the page itself through the /px/ proxy">🌐 Web browser</button>
<div id=bx hidden><div id=bxbar><button id=bback title="back">←</button><input id=bu placeholder="https://example.com" spellcheck="false" autocomplete="off"><button id=bgo>Go</button><button id=bx2 title="close, back to the desktop">✕</button></div><iframe id=bf></iframe></div>
<script>
// the AnuraOS-style browser: an iframe over the /px/ proxy, next to the Linux desktop
const bid = (i) => document.getElementById(i);
const bshow = (v) => { bid('bx').hidden = !v; bid('bb').style.display = v ? 'none' : 'block'; if (v) bid('bu').focus(); };
bid('bb').onclick = () => bshow(true);
bid('bx2').onclick = () => bshow(false);
let bhist = [];
const bnav = (u, push = true) => { if (!/^https?:/i.test(u)) u = 'https://' + u; if (push && bid('bf').src) bhist.push(bid('bf').src); bid('bf').src = '/px/' + encodeURI(u); bid('bu').value = u; };
bid('bgo').onclick = () => bnav(bid('bu').value.trim());
bid('bu').onkeydown = (e) => { if (e.key === 'Enter') bnav(bid('bu').value.trim()); };
bid('bback').onclick = () => { const h = bhist.pop(); if (h) bid('bf').src = h; };
setInterval(() => { try { const h = bid('bf').contentWindow.location.href; if (h.startsWith(location.origin + '/px/')) { const u = decodeURIComponent(h.slice(location.origin.length + 4)); if (u && u !== bid('bu').value) bid('bu').value = u; } } catch {} }, 500);
</script>
<script src=/walios/kernel/walios-x11.js></script>
<script type=module>
// the screen is the window's size, as walios's demos/desktop.html picks it
const SW = Math.max(800, Math.min(1920, Math.floor(innerWidth / 8) * 8)), SH = Math.max(600, Math.min(1200, Math.floor(innerHeight / 2) * 2));
const st = document.getElementById('s'), say = (t) => { st.textContent = t; console.log(t); }, t0 = performance.now(), sec = () => ((performance.now() - t0) / 1000).toFixed(1) + ' s';
const { bootMachine, consoleDevice, entropyDevice } = await import('/host/dist/index.js');
globalThis.WORKER_POOL = 8; await (await import('/host/dist/platform.js')).preparePool();
const P = await import('/host/dist/pool.js'), pool = P.createPool(Math.min(65535, ${+process.env.BLOCKS} * 16));
const sw = new Worker('/host/dist/swap-worker.js', { type: 'module' }); sw.postMessage({ ...pool, file: false }); await new Promise((r) => { sw.onmessage = r; });
const net = await (await import('/host/dist/net-host.js')).createNetwork({ relay: 'ws://127.0.0.1:1/wisp' });
let log = ''; const d = new TextDecoder(); window.__log = () => log;
const con = new WritableStream({ write(b) { const s = d.decode(b); log += s; const m = s.match(/@t ([\\d.]+) (.*)/); if (m) say('Linux: ' + m[2] + ' (' + sec() + ')'); } });
let cinc; const cin = new ReadableStream({ start(c) { cinc = c; } });
// __sh('ps'): runs a command in Linux (the console's shell after the desktop started) and gives back what it printed
let shq = Promise.resolve(); window.__sh = (cmd) => (shq = shq.then(async () => { const from = log.length; cinc.enqueue(new TextEncoder().encode(cmd + '\\n'));
  while (!/@@done/.test(log.slice(from))) await new Promise((r) => setTimeout(r, 100)); return log.slice(from).replace(/\\r/g, '').replace(/@@done[\\s\\S]*/, ''); }));
const init = new Uint8Array(await (await fetch('/init.cpio')).arrayBuffer());
const m = await bootMachine({ pool, cpus: 4, args: [...net.args, 'rdinit=/init', 'quiet', 'penguin.screen=' + SW + 'x' + SH], initcpio: init, plugins: [consoleDevice(cin, con), entropyDevice(), net.device] });
m.closed.then(() => say('Linux stopped (' + sec() + ')'), (e) => say('Linux stopped: ' + e.message));
// a MessagePort-like object over Penguin's connection, the transport walios-x11.js speaks.
// With refresh: X does not report every change through DAMAGE here (Xvfb redraws parts of the screen, e.g. when the panel settles or a window
// opens, and no DamageNotify covers them; cause not found). walios's demo reads Xvfb's -fbdir memory instead, which Penguin cannot hand the page
// yet. So the shim adds a DamageNotify for the whole screen 0.5 s and 2 s after X's last one, and every 5 s: walios-x11.js then reads it all.
async function xport(refresh) { for (;;) { try { const c = await net.connect(6000), w = c.writable.getWriter(), r = c.readable.getReader(); const p = { onmessage: null,
  postMessage(msg) { if (msg.t === 'data') { const u = new Uint8Array(msg.b); if (refresh) up(u); w.write(u).catch(() => {}); } else if (msg.t === 'close') { c.close(); clearInterval(tick); } } };
  // requests going up: find QueryExtension("DAMAGE") and its sequence number; replies coming down: its first event code, the screen size
  let ubuf = new Uint8Array(0), useq = 0, ufirst = true, askSeq = -1, ev = -1, dbuf = new Uint8Array(0), dset = false, W = 0, H = 0, root = 0, last = 0, t1, t2;
  const cat = (a, b) => { const n = new Uint8Array(a.length + b.length); n.set(a); n.set(b, a.length); return n; };
  function up(u) { ubuf = cat(ubuf, u); for (;;) { if (ufirst) { if (ubuf.length < 12) return; const n = 12 + ((ubuf[6] | ubuf[7] << 8) + 3 & ~3) + ((ubuf[8] | ubuf[9] << 8) + 3 & ~3); if (ubuf.length < n) return; ubuf = ubuf.subarray(n); ufirst = false; continue; }
    if (ubuf.length < 4) return; const n = (ubuf[2] | ubuf[3] << 8) * 4; if (!n || ubuf.length < n) return; useq = (useq + 1) & 0xffff;
    if (ubuf[0] === 98 && new TextDecoder().decode(ubuf.subarray(8, 8 + (ubuf[4] | ubuf[5] << 8))) === 'DAMAGE') askSeq = useq; ubuf = ubuf.subarray(n); } }
  const whole = () => { if (ev < 0 || !W || dbuf.length) return false; const e = new Uint8Array(32), v = new DataView(e.buffer); e[0] = ev; v.setUint32(8, root, true); v.setUint16(20, W, true); v.setUint16(22, H, true); v.setUint16(28, W, true); v.setUint16(30, H, true); p.onmessage?.({ data: { t: 'data', b: e.buffer } }); return true; };
  const tick = refresh ? setInterval(() => { if (performance.now() - last > 4000) whole(); }, 5000) : 0;
  function down(u) { dbuf = cat(dbuf, u); for (;;) { if (!dset) { if (dbuf.length < 8) return; const n = 8 + (dbuf[6] | dbuf[7] << 8) * 4; if (dbuf.length < n) return; const dv = new DataView(dbuf.buffer, dbuf.byteOffset);
      const vl = dv.getUint16(24, true), nf = dbuf[29]; let o = 40 + (vl + 3 & ~3) + nf * 8; root = dv.getUint32(o, true); W = dv.getUint16(o + 20, true); H = dv.getUint16(o + 22, true); dbuf = dbuf.subarray(n); dset = true; continue; }
    if (dbuf.length < 32) return; const n = dbuf[0] === 1 ? 32 + new DataView(dbuf.buffer, dbuf.byteOffset).getUint32(4, true) * 4 : 32; if (dbuf.length < n) return;
    if (dbuf[0] === 1 && (dbuf[2] | dbuf[3] << 8) === askSeq && dbuf[8]) ev = dbuf[10];
    else if (ev >= 0 && (dbuf[0] & 0x7f) === ev) { last = performance.now(); clearTimeout(t1); clearTimeout(t2); t1 = setTimeout(whole, 500); t2 = setTimeout(whole, 2000); }
    dbuf = dbuf.subarray(n); } }
  (async () => { for (;;) { const { value, done } = await r.read().catch(() => ({ done: true })); if (done) { clearInterval(tick); p.onmessage?.({ data: { t: 'eof' } }); return; } const b = value.slice().buffer; p.onmessage?.({ data: { t: 'data', b } }); if (refresh) down(new Uint8Array(b)); } })();
  return p; } catch { await new Promise((r) => setTimeout(r, 500)); } } }
const canvas = document.getElementById('c'); canvas.width = SW; canvas.height = SH;
say('waiting for the X server...'); const s = WaliosX11.attach(await xport(true), canvas, { log: (t) => console.log('[x11] ' + t) });
s.onclose = (e) => say('X connection closed: ' + (e?.message || ''));
const info = await s.ready; say('connected to ' + info.vendor + ' ' + info.width + 'x' + info.height + ' (' + sec() + '); the desktop draws in about 30 s more. Click the screen to type into it.'); canvas.focus(); setTimeout(() => { st.style.display = 'none'; }, 40000);
window.__x11 = s; window.__net = net;
// __check(): the whole screen read fresh over a second connection, against what the page shows -> pixels that differ and where
window.__check = async () => { const c2 = document.createElement('canvas'); c2.width = canvas.width; c2.height = canvas.height; let first; const got = new Promise((r) => { first = r; });
  const s2 = WaliosX11.attach(await xport(), c2, { onframe: () => first() }); await s2.ready; await got;
  const a = canvas.getContext('2d').getImageData(0, 0, c2.width, c2.height).data, b = c2.getContext('2d').getImageData(0, 0, c2.width, c2.height).data; s2.close();
  let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1; for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) { n++; const p = i / 4, x = p % c2.width, y = (p / c2.width) | 0; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  window.__fresh = c2; return { differ: n, box: n ? [x0, y0, x1, y1] : null }; };
</script>`;
const srv = http.createServer(async (q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
  if (p === '/') { r.writeHead(200, { ...HD, 'Content-Type': 'text/html' }); return r.end(page); }
  if (p === '/init.cpio') { r.writeHead(200, HD); return r.end(init); }
  if (p.startsWith('/px/')) {
    let u = decodeURIComponent(q.url.slice(4));
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    try {
      const fr = await fetch(u, { redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', 'accept-language': 'en' } });
      const ct = fr.headers.get('content-type') || '';
      const fin = fr.url;
      const org = new URL(fin).origin;
      let body = Buffer.from(await fr.arrayBuffer());
      if (ct.includes('text/html')) {
        let html = body.toString('utf8').replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, '');
        html = html.replace(/(\s(?:href|src|action|poster|formaction)\s*=\s*)(["'])((?:https?:)?\/\/[^"']+|\/(?!px\/)[^"']*)\2/gi, (m, a, q2, u2) => a + q2 + '/px/' + (u2.startsWith('//') ? 'https:' + u2 : u2.startsWith('/') ? org + u2 : u2) + q2);
        const base = '<base href="/px/' + fin + '">';
        if (/<head[^>]*>/i.test(html)) html = html.replace(/<head([^>]*)>/i, (m, a) => '<head' + a + '>' + base);
        else html = base + html;
        body = Buffer.from(html, 'utf8');
      } else if (ct.includes('text/css')) {
        const css = body.toString('utf8').replace(/url\(\s*(["']?)((?:https?:)?\/\/[^"')]+|\/(?!px\/)[^"')]+)\1\s*\)/gi, (m, q2, u2) => 'url(' + q2 + '/px/' + (u2.startsWith('//') ? 'https:' + u2 : u2.startsWith('/') ? org + u2 : u2) + q2 + ')');
        body = Buffer.from(css, 'utf8');
      }
      r.writeHead(200, { ...HD, 'Content-Type': ct || 'application/octet-stream' });
      return r.end(body);
    } catch (e) { r.writeHead(502, { ...HD, 'Content-Type': 'text/plain' }); return r.end('proxy error: ' + e.message); }
  }
  const f = p.startsWith('/host/') ? path.resolve('host' + p.slice(5)) : p.startsWith('/walios/') ? path.join(WAL, p.slice(8)) : '';
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { ...HD, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
const port = +(process.argv[2] || 8790); srv.listen(port, '127.0.0.1', () => console.log('open http://127.0.0.1:' + port + '/'));
