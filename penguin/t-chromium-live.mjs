// node -r ./pw-159.cjs t-chromium-live.mjs <page> [shot.png]: x11-live.mjs with CHROMIUM=1 in a headless browser (BROWSER=chromium|firefox|webkit,
// on the Mac through the queue): the desktop starts, Chromium's root loads, then Chromium is started and the time to its first page is measured.
// page: menu (clicks at AT, then a screenshot), click (a click on Chromium's launcher in the panel; it opens the simple page), simple, heavy (started as the launcher does, with that
// page), blank (about:blank). Times are from the page's clock: the click (or the command), to the first screen that shows the page:
// for simple and heavy their band (rgb(222, 0, 111), drawn when the page's script has finished), for about:blank a white page area under Chromium's tab strip.
// BLINKENV='NAME=value ...': Blink settings for this start (e.g. BLINK_WASMJIT_HOT=500). shot.png: the page's screen when the page is shown (PULL=shot.png brings it back). LOG=1 prints Chromium's log at the end.
import './queue.mjs';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn, spawnSync } from 'node:child_process'; import { createRequire } from 'node:module';
const [which = 'simple', shot] = process.argv.slice(2), B = process.env.BROWSER || 'chromium', TMO = +(process.env.TMO || 110) * 1000, t00 = Date.now();
const el = () => ((Date.now() - t00) / 1000).toFixed(1) + ' s';
setTimeout(() => { console.log('[chromium-live] time limit at ' + el()); process.exit(2); }, TMO).unref();
const f = spawnSync(process.execPath, ['browser/fetch.mjs'], { encoding: 'utf8' }); console.log('[fetch] ' + (f.stdout + f.stderr).trim().split('\n').join(' | '));
let stop = () => {};
const url = await new Promise((ok, no) => { const c = spawn(process.execPath, ['x11-live.mjs', '0'], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, CHROMIUM: '1' } }); let out = '';
  c.stdout.on('data', (b) => { out += b; const m = /open (http:\S+)/.exec(out); if (m) { console.log('[server] ' + out.trim().split('\n').join(' | ') + ' (' + el() + ')'); ok(m[1]); } });
  c.on('exit', (code) => no(new Error('x11-live.mjs exited ' + code + ': ' + out))); stop = () => { try { c.kill('SIGKILL'); } catch {} }; process.on('exit', stop); });
const pw = createRequire(import.meta.url)('playwright'), prof = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-chr-')); process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
const ctx = await pw[B].launchPersistentContext(prof, { headless: true, viewport: { width: 1280, height: 800 } }), pg = ctx.pages()[0] || await ctx.newPage();
const said = []; pg.on('console', (m) => { const t = m.text(); if (/walijit|Chromium's files|\[adapter\]|\[pkg\]/.test(t)) said.push(el() + ' ' + t.slice(0, 200)); });
pg.on('crash', () => console.log('[page crashed]'));
// probes on the page's canvas, every 100 ms
const drawn = () => { const c = document.getElementById('c'); if (!c || !c.width) return false; const W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data;
  const col = (y0, y1) => { const s = new Set(); for (let y = y0; y < y1; y += 2) for (let x = 0; x < W; x += 2) { const k = (y * W + x) * 4; s.add((d[k] >> 3) << 10 | (d[k + 1] >> 3) << 5 | d[k + 2] >> 3); } return s.size; };
  return col(0, H) > 300 && (col(0, 28) > 12 || col(H - 28, H) > 12); };
const shown = (kind) => { const c = document.getElementById('c'), W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data; let n = 0;
  let strip = 0; for (let k = 0; k < d.length; k += 16) { if (kind === 'blank' ? d[k] === 255 && d[k + 1] === 255 && d[k + 2] === 255 : d[k] === 222 && d[k + 1] === 0 && d[k + 2] === 111) n++;
    if (d[k] === 211 && d[k + 1] === 227 && d[k + 2] === 253) strip++; }
  // about:blank: a white page area under Chromium's tab strip (its colour, rgb(211, 227, 253)); the window alone is white before Chromium draws
  return kind === 'blank' ? n > W * H / 16 && strip > 1000 : n > 500; };
const until = async (fn, arg, ms) => { const end = Date.now() + ms; for (;;) { if (await pg.evaluate(fn, arg).catch(() => false)) return true; if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 100)); } };
const now = () => pg.evaluate(() => performance.now());
let ok = true; const res = [];
try {
  await pg.goto(url, { waitUntil: 'commit' });
  if (!(await until(drawn, null, TMO - 20000 - (Date.now() - t00)))) throw new Error('desktop not drawn');
  res.push('desktop drawn ' + ((await now()) / 1000).toFixed(1) + ' s');
  await pg.waitForFunction(() => window.__chromiumMs !== undefined, null, { timeout: Math.max(1000, TMO - 15000 - (Date.now() - t00)), polling: 200 });
  res.push("Chromium's files ready " + ((await now()) / 1000).toFixed(1) + ' s (loading took ' + ((await pg.evaluate(() => window.__chromiumMs)) / 1000).toFixed(1) + ' s)');
  const kind = which === 'blank' ? 'blank' : 'band', page = { blank: 'about:blank', simple: 'file:///usr/share/walios/chromium/simple.html', heavy: 'file:///usr/share/walios/chromium/heavy.html' }[which];
  let t0;
  // menu: clicks at AT (several: x,y;x,y), a second apart, then only the screenshot (to see the menu entry)
  if (which === 'menu') { for (const a of (process.env.AT || '50,12').split(';')) { const [x, y] = a.split(',').map(Number); await pg.mouse.move(x, y); await new Promise((r) => setTimeout(r, 300)); await pg.mouse.click(x, y); await new Promise((r) => setTimeout(r, 1500)); } throw new Error('menu shown (no timing)'); }
  if (which === 'click') { const [x, y] = (process.env.AT || '').split(',').map(Number); if (!(x >= 0)) throw new Error('AT=x,y: where the launcher is');
    t0 = await now(); await pg.mouse.click(x, y); }
  else { t0 = await now(); pg.evaluate((u) => window.__sh(u + ' </dev/null >/dev/null 2>&1 &'), (process.env.BLINKENV ? 'env ' + process.env.BLINKENV + ' ' : '') + 'chromium ' + page).catch(() => {}); }
  const got = await until(shown, kind, Math.max(1000, TMO - 8000 - (Date.now() - t00)));
  const t1 = await now(); res.push((got ? 'first page ' : 'no page by ') + ((t1 - t0) / 1000).toFixed(1) + ' s after the ' + (which === 'click' ? 'click' : 'command')); ok = got;
} catch (e) { ok = false; res.push('ERROR ' + (e.message || e).split('\n')[0]); }
if (shot) { try { await pg.locator('#c').screenshot({ path: shot }); res.push('screenshot ' + shot); } catch (e) { res.push('no screenshot: ' + e.message.split('\n')[0]); } }
const log = await pg.evaluate(() => (window.__log ? window.__log() : '')).catch(() => '');
console.log('[chromium-live] ' + B + ' ' + which + ': ' + res.join('; '));
for (const l of log.split('\n').filter((l) => /^@x .*(chromium|desktop started)/.test(l))) console.log('  ' + l.trim());
for (const l of said) console.log('  ' + l);
if (process.env.SH) console.log(await Promise.race([pg.evaluate((c) => window.__sh(c), process.env.SH), new Promise((r) => setTimeout(() => r('(no answer)'), 15000))]).catch((e) => String(e)));   // SH='cmd': its output at the end
if (process.env.LOG) { const t = await Promise.race([pg.evaluate(() => window.__sh('ps -o pid,stat,time,args | tail -25; grep -av \"^[0-9a-f]\\{12\\}-\" /tmp/chromium.log | grep -av \"dbus\" | cut -c1-200 | tail -40; free -m')), new Promise((r) => setTimeout(() => r('(no answer)'), 8000))]).catch((e) => String(e)); console.log(t); }
await ctx.close().catch(() => {}); stop(); process.exit(ok ? 0 : 1);
