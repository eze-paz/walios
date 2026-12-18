// NETPAGE file of t-x11.sh: the page's side, as walios's page does it (walios-x11.js unchanged, loaded from walios).
const o = { push(s) { console.log('[out] ' + s); } }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t = async (n, f) => { const a = performance.now(); try { const r = await f(); o.push((r === true ? 'ok   ' : 'FAIL ') + n + ' ' + (r === true ? Math.round(performance.now() - a) + ' ms' : JSON.stringify(r))); } catch (e) { o.push('FAIL ' + n + ' ' + e.message); } };
try {
const step = (m) => { if (globalThis.X11DEBUG ?? true) o.push('     . ' + m); }; step('page starts');
await new Promise((r, no) => { const s = document.createElement('script'); s.src = '/walios/kernel/walios-x11.js'; s.onload = r; s.onerror = no; document.head.append(s); });
const { X11_AUTOSTART } = await import('/host/dist/x11-session.js'), { fbufOpen } = await import('/host/dist/x11-fbuf.js');
step('modules loaded; net has: ' + Object.keys(net).join()); net.setAutostart(X11_AUTOSTART); let kicked = 0; net.onAutostart = () => { kicked++; net.connect(6099).then((c) => c.close(), () => {}); };
// one line from Linux (nc does not end the connection before the page does)
const within = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(what + ': nothing in ' + ms + ' ms'); })]);
const line = async (port) => { const c = await within(net.connect(port), 5000, 'connect'), r = c.readable.getReader(); let s = ''; while (!s.includes('\n')) { const x = await within(r.read(), 5000, 'read'); if (x.done) break; s += new TextDecoder().decode(x.value); } c.close(); return s.trim(); };
let first = ''; for (let i = 0; i < 600 && !first; i++) { try { first = await line(6097); } catch (e) { if (i % 25 === 0) step('6097: ' + e.message); await sleep(200); } }
step('first: ' + first); const canvas = document.createElement('canvas'); document.body.append(canvas);
const ch = new MessageChannel(), fb = new MessageChannel(); let fbOk = null, said = [];
ch.port1.addEventListener('message', (e) => { if (e.data.t !== 'data') said.push(e.data.t); });
net.tcpOpen(6000, ch.port2); fbufOpen(fb.port2, pool);
step('attach'); const s = WaliosX11.attach(ch.port1, canvas, { fbufPort: fb.port1, onfbuf: (ok, why) => { fbOk = ok || why; }, log: (m) => o.push('     x11: ' + m) });
await t('X11: the page sees the display (' + first + ' started it)', async () => { const info = await s.ready; const want = first === 'page' ? 1 : 0; return (info.width === 1280 && info.height === 800 && kicked === want && (first === 'page') === said.includes('starting')) || { info, kicked, said }; });
await t('fbuf: Xvfb\'s screen read in place', async () => { for (let i = 0; i < 100 && fbOk === null; i++) await sleep(100); return (fbOk === true && s.stats.fbuf) || { fbOk, stats: s.stats }; });
const px = (x, y) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data.slice(0, 3)].map((v) => v.toString(16).padStart(2, '0')).join('');
await t('picture: the root colour xsetroot set', async () => { let p; for (let i = 0; i < 50; i++) { p = px(5, 5); if (p === '24323a') return true; await sleep(100); } return p; });
const root = [...canvas.getContext('2d').getImageData(100, 100, 1, 1).data.slice(0, 3)]; step('root there: ' + root);
(await net.connect(6098)).close();
await t('picture: xeyes appears', async () => { let n = 0; for (let i = 0; i < 100; i++) { const d = canvas.getContext('2d').getImageData(100, 100, 200, 150).data; n = 0; for (let k = 0; k < d.length; k += 4) if (d[k] !== root[0] || d[k + 1] !== root[1] || d[k + 2] !== root[2]) n++; if (n > 1000) return true; await sleep(100); } return n; });
o.push('     ' + JSON.stringify(s.stats)); s.close(); let c; for (let i = 0; i < 100 && !c; i++) try { c = await net.connect(8099); } catch { await sleep(200); } await c.writable.getWriter().close(); return 'finished';
} catch (e) { o.push('FAIL the page stopped: ' + (e.stack || e)); throw e; }
