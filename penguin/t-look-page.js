// NETPAGE file of t-look.sh: attaches to X as t-x11-desktop-page.js does, waits for the desktop, and
// prints three full-size JPEG pictures (@jpg1: the desktop, @jpg2: the Applications menu open, @jpg3: Thunar and a terminal), 250 characters a line.
const o = { push(s) { console.log('[out] ' + s); } }, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), T0 = performance.now(), at = () => ((performance.now() - T0) / 1000).toFixed(1) + ' s';
try {
await new Promise((r, no) => { const s = document.createElement('script'); s.src = '/walios/kernel/walios-x11.js'; s.onload = r; s.onerror = no; document.head.append(s); });
const { fbufOpen } = await import('/host/dist/x11-fbuf.js');
const within = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(what + ': nothing in ' + ms + ' ms'); })]);
const line = async (port) => { const c = await within(net.connect(port), 5000, 'connect'), r = c.readable.getReader(); let s = ''; while (!s.includes('\n')) { const x = await within(r.read(), 5000, 'read'); if (x.done) break; s += new TextDecoder().decode(x.value); } c.close(); return s.trim(); };
let x = ''; for (let i = 0; i < 400 && !x; i++) { try { x = await line(6097); } catch { await sleep(200); } }
const W = 1280, H = 720, canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; document.body.append(canvas);
const ch = new MessageChannel(), fb = new MessageChannel(); net.tcpOpen(6000, ch.port2); fbufOpen(fb.port2, pool);
const s = WaliosX11.attach(ch.port1, canvas, { fbufPort: fb.port1, log: (m) => o.push('     x11: ' + m) }); await s.ready; o.push('     page: attached at ' + at());
const g = () => canvas.getContext('2d').getImageData(0, 0, W, H).data;
const colours = (d, y0, y1) => { const c = new Set(); for (let y = y0; y < y1; y += 2) for (let x = 0; x < W; x += 2) { const k = (y * W + x) * 4; c.add((d[k] >> 3) << 10 | (d[k + 1] >> 3) << 5 | d[k + 2] >> 3); } return c.size; };
for (let i = 0; i < 280; i++) { const d = g(); if (colours(d, 0, H) > 120 && (colours(d, 0, 34) > 12 || colours(d, H - 40, H) > 12)) break; await sleep(250); }
o.push('     desktop drawn at ' + at()); await sleep(+(window.LOOK_SETTLE || 14000));
const shot = (tag) => { const u = canvas.toDataURL('image/jpeg', 0.92).split(',')[1]; for (let i = 0; i * 250 < u.length; i++) o.push('@' + tag + ' ' + u.slice(i * 250, i * 250 + 250)); o.push('     ' + tag + ' at ' + at() + ', ' + u.length + ' chars'); };
shot('jpg1');
const click = (x, y) => { const r = canvas.getBoundingClientRect(), e = { clientX: r.left + x * r.width / W, clientY: r.top + y * r.height / H, button: 0, bubbles: true }; canvas.dispatchEvent(new MouseEvent('mousemove', e)); canvas.dispatchEvent(new MouseEvent('mousedown', e)); canvas.dispatchEvent(new MouseEvent('mouseup', e)); };
const mx = +(window.LOOK_MENU_X || 40), my = +(window.LOOK_MENU_Y || 14);
click(mx, my); await sleep(5000); shot('jpg2'); click(mx, my); await sleep(1500);
// the guest opens Thunar and a terminal when port 6098 is connected
try { (await net.connect(6098)).close(); } catch (e) { o.push('     no window trigger: ' + e.message); }
await sleep(+(window.LOOK_WINDOWS || 26000)); shot('jpg3');
o.push('     ' + JSON.stringify(s.stats)); s.close();
let c; for (let i = 0; i < 100 && !c; i++) try { c = await net.connect(8099); } catch { await sleep(200); } await c.writable.getWriter().close(); return 'finished';
} catch (e) { o.push('FAIL the page stopped: ' + (e.stack || e)); throw e; }
