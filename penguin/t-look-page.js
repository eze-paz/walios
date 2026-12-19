// NETPAGE file of t-look.sh: attaches to X as t-x11-desktop-page.js does, waits for the desktop, and
// prints three full-size JPEG pictures (@jpg1: the desktop, @jpg2: the Applications menu open, @jpg3: Thunar and a terminal), 250 characters a line.
const o = { push(s) { console.log('[out] ' + s); } }, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), T0 = performance.now(), at = () => ((performance.now() - T0) / 1000).toFixed(1) + ' s';
try {
await new Promise((r, no) => { const s = document.createElement('script'); s.src = '/walios/kernel/walios-x11.js'; s.onload = r; s.onerror = no; document.head.append(s); });
const { fbufOpen } = await import('/host/dist/x11-fbuf.js');
const within = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(what + ': nothing in ' + ms + ' ms'); })]);
const line = async (port) => { const c = await within(net.connect(port), 5000, 'connect'), r = c.readable.getReader(); let s = ''; while (!s.includes('\n')) { const x = await within(r.read(), 5000, 'read'); if (x.done) break; s += new TextDecoder().decode(x.value); } c.close(); return s.trim(); };
let x = ''; for (let i = 0; i < 400 && !x; i++) { try { x = await line(6097); } catch { await sleep(200); } }
const W = window.LOOK_W || 1280, H = window.LOOK_H || 720, K = window.LOOK_K || 1, canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; document.body.append(canvas);
const ch = new MessageChannel(), fb = new MessageChannel(); net.tcpOpen(6000, ch.port2); fbufOpen(fb.port2, pool);
const s = WaliosX11.attach(ch.port1, canvas, { fbufPort: fb.port1, log: (m) => o.push('     x11: ' + m) }); await s.ready; o.push('     page: attached at ' + at());
const g = () => canvas.getContext('2d').getImageData(0, 0, W, H).data;
const colours = (d, y0, y1) => { const c = new Set(); for (let y = y0; y < y1; y += 2) for (let x = 0; x < W; x += 2) { const k = (y * W + x) * 4; c.add((d[k] >> 3) << 10 | (d[k + 1] >> 3) << 5 | d[k + 2] >> 3); } return c.size; };
for (let i = 0; i < 280; i++) { const d = g(); if (colours(d, 0, H) > 120 && (colours(d, 0, 34 * K) > 12 || colours(d, H - 40 * K, H) > 12)) break; await sleep(250); }
o.push('     desktop drawn at ' + at()); await sleep(+(window.LOOK_SETTLE || 14000));
const shot = (tag) => { const u = canvas.toDataURL('image/jpeg', 0.92).split(',')[1]; for (let i = 0; i * 250 < u.length; i++) o.push('@' + tag + ' ' + u.slice(i * 250, i * 250 + 250)); o.push('     ' + tag + ' at ' + at() + ', ' + u.length + ' chars'); };
shot('jpg1');
const click = (x, y) => { const r = canvas.getBoundingClientRect(), e = { clientX: r.left + x * r.width / W, clientY: r.top + y * r.height / H, button: 0, bubbles: true }; canvas.dispatchEvent(new MouseEvent('mousemove', e)); canvas.dispatchEvent(new MouseEvent('mousedown', e)); canvas.dispatchEvent(new MouseEvent('mouseup', e)); };
const mx = +(window.LOOK_MENU_X || 40) * K, my = +(window.LOOK_MENU_Y || 14) * K;
click(mx, my); await sleep(5000); shot('jpg2'); click(W * 0.62, H * 0.45); await sleep(1500);   // a click outside closes the menu
// the guest opens Thunar and a terminal when port 6098 is connected
try { (await net.connect(6098)).close(); } catch (e) { o.push('     no window trigger: ' + e.message); }
await sleep(+(window.LOOK_WINDOWS || 26000)); shot('jpg3');
// DRAG: the terminal's title bar is dragged 300x150 px in 30 steps of 33 ms (as a hand would, about 1 s); a 160x90 copy of the screen is
// compared every 4 ms. Reported: screen updates a second while dragging, the first update after the first move, and how long after the
// last move the screen still changed (the window catching up).
if (window.LOOK_DRAG) {
  const tiny = document.createElement('canvas'); tiny.width = 160; tiny.height = 90; const tc = tiny.getContext('2d', { willReadFrequently: true });
  let last = 0, changes = []; const hash = () => { tc.drawImage(canvas, 0, 0, 160, 90); const d = tc.getImageData(0, 0, 160, 90).data; let h = 0; for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) >>> 0; return h; };
  last = hash(); const iv = setInterval(() => { const h = hash(); if (h !== last) { last = h; changes.push(performance.now()); } }, 4);
  const ev = (type, x, y) => { const r = canvas.getBoundingClientRect(); canvas.dispatchEvent(new MouseEvent(type, { clientX: r.left + x * r.width / W, clientY: r.top + y * r.height / H, button: 0, buttons: type === 'mouseup' ? 0 : 1, bubbles: true })); };
  const x0 = (window.LOOK_TX + 250) * K, y0 = (window.LOOK_TY + 14) * K;
  await sleep(500); changes = []; ev('mousemove', x0, y0); await sleep(100); ev('mousedown', x0, y0); const t0 = performance.now();
  for (let i = 1; i <= 30; i++) { await sleep(33); ev('mousemove', x0 + i * 10 * K, y0 + i * 5 * K); }
  const t1 = performance.now(); ev('mouseup', x0 + 300 * K, y0 + 150 * K); await sleep(3000); clearInterval(iv);
  const during = changes.filter((t) => t >= t0 && t <= t1).length, first = changes.find((t) => t > t0), end = changes.filter((t) => t > t1).pop();
  o.push('@drag ' + JSON.stringify({ updatesPerSecond: Math.round(during / ((t1 - t0) / 1000) * 10) / 10, firstUpdateMs: first ? Math.round(first - t0) : null, catchUpMs: end ? Math.round(end - t1) : 0, dragMs: Math.round(t1 - t0), changes: changes.length }));
  shot('jpg4');
}
o.push('     ' + JSON.stringify(s.stats)); s.close();
let c; for (let i = 0; i < 100 && !c; i++) try { c = await net.connect(8099); } catch { await sleep(200); } await c.writable.getWriter().close(); return 'finished';
} catch (e) { o.push('FAIL the page stopped: ' + (e.stack || e)); throw e; }
