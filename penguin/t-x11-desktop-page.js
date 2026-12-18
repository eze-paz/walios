// NETPAGE file of t-x11-desktop.sh: what demos/desktop.html's page does once X is up (connect()): walios-x11.js over 'tcp-open', 'fbuf-open'.
const o = { push(s) { console.log('[out] ' + s); } }, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), T0 = performance.now(), at = () => ((performance.now() - T0) / 1000).toFixed(1) + ' s';
const t = async (n, f) => { const a = performance.now(); try { const r = await f(); o.push((r === true ? 'ok   ' : 'FAIL ') + n + ' ' + (r === true ? Math.round(performance.now() - a) + ' ms' : JSON.stringify(r))); } catch (e) { o.push('FAIL ' + n + ' ' + e.message); } };
try {
await new Promise((r, no) => { const s = document.createElement('script'); s.src = '/walios/kernel/walios-x11.js'; s.onload = r; s.onerror = no; document.head.append(s); });
const { fbufOpen } = await import('/host/dist/x11-fbuf.js');
const within = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(what + ': nothing in ' + ms + ' ms'); })]);
const line = async (port) => { const c = await within(net.connect(port), 5000, 'connect'), r = c.readable.getReader(); let s = ''; while (!s.includes('\n')) { const x = await within(r.read(), 5000, 'read'); if (x.done) break; s += new TextDecoder().decode(x.value); } c.close(); return s.trim(); };
let x = ''; for (let i = 0; i < 400 && !x; i++) { try { x = await line(6097); } catch { await sleep(200); } }
o.push('     page: X is up, attaching at ' + at());
const canvas = document.createElement('canvas'); canvas.width = 1280; canvas.height = 720; document.body.append(canvas);
const ch = new MessageChannel(), fb = new MessageChannel(); let fbOk = null;
net.tcpOpen(6000, ch.port2); fbufOpen(fb.port2, pool);
const s = WaliosX11.attach(ch.port1, canvas, { fbufPort: fb.port1, onfbuf: (ok, why) => { fbOk = ok || why; }, log: (m) => o.push('     x11: ' + m) });
await t('the page sees the display', async () => { const info = await s.ready; return (info.width === 1280 && info.height === 720) || info; });
await t('fbuf: Xvfb\'s screen read in place', async () => { for (let i = 0; i < 100 && fbOk === null; i++) await sleep(100); return (fbOk === true && s.stats.fbuf) || { fbOk, stats: s.stats }; });
const g = () => canvas.getContext('2d').getImageData(0, 0, 1280, 720).data;
// the desktop is drawn when the screen has many colours (wallpaper, icons) and so has the panel's strip (top or bottom 28 rows); at first it is
// one colour (black: Xvfb resets when xsetroot, its first client, leaves)
const colours = (d, y0, y1) => { const c = new Set(); for (let y = y0; y < y1; y += 2) for (let x = 0; x < 1280; x += 2) { const k = (y * 1280 + x) * 4; c.add((d[k] >> 3) << 10 | (d[k + 1] >> 3) << 5 | d[k + 2] >> 3); } return c.size; };
let first = 0, last = '';
await t('XFCE: wallpaper and panel are drawn', async () => { for (let i = 0; i < 300; i++) { const d = g(), all = colours(d, 0, 720), top = colours(d, 0, 28), bot = colours(d, 692, 720); last = { all, top, bot }; if (i === 0) o.push('     at first: ' + JSON.stringify(last)); if (all > 300 && (top > 12 || bot > 12)) { first = at(); return true; } await sleep(250); } return last; });
o.push('     desktop drawn at ' + first + ' after the page began (' + JSON.stringify(last) + ')');
await sleep(10000);   // the rest of the session (desktop icons, panel plugins)
// input as a person gives it: a click on "Applications" (top left of the panel) opens its menu below it, a second click closes it
const box = (x, y, w, h) => { const d = canvas.getContext('2d').getImageData(x, y, w, h).data; let n = 0; for (let k = 0; k < d.length; k += 16) n = (n * 31 + d[k] + d[k + 1] * 7 + d[k + 2] * 13) >>> 0; return n; };
const click = (x, y) => { const r = canvas.getBoundingClientRect(), o = { clientX: r.left + x * r.width / 1280, clientY: r.top + y * r.height / 720, button: 0, bubbles: true }; canvas.dispatchEvent(new MouseEvent('mousemove', o)); canvas.dispatchEvent(new MouseEvent('mousedown', o)); canvas.dispatchEvent(new MouseEvent('mouseup', o)); };
await t('input: a click on Applications opens its menu', async () => { const before = box(0, 40, 260, 300); click(30, 12); for (let i = 0; i < 60; i++) { await sleep(250); if (box(0, 40, 260, 300) !== before) { const k = s.stats.inputs; click(30, 12); return k > 0 || { inputs: k }; } } return { inputs: s.stats.inputs }; });
await sleep(1500);
o.push('     ' + JSON.stringify(s.stats));
const small = document.createElement('canvas'); small.width = 640; small.height = 360; small.getContext('2d').drawImage(canvas, 0, 0, 640, 360);
const png = small.toDataURL('image/png').split(',')[1]; for (let i = 0; i * 250 < png.length; i++) o.push('@png ' + png.slice(i * 250, i * 250 + 250));   // run-chrome keeps 300 characters of a line
s.close(); let c; for (let i = 0; i < 100 && !c; i++) try { c = await net.connect(8099); } catch { await sleep(200); } await c.writable.getWriter().close(); return 'finished';
} catch (e) { o.push('FAIL the page stopped: ' + (e.stack || e)); throw e; }
