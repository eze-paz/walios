// node -r ./pw-159.cjs t-asyncify-xfce.mjs normal|async: one cold visit of x11-live.mjs's XFCE desktop (PY=1), with the normal programs or with
// asyncify-xfce.mjs's set (every program through `wasm-opt --asyncify -O2`, kept in ~/penguin/asyncify-xfce/out on the Mac). BROWSER=chromium|firefox|webkit.
// Prints one line '@ax <browser> <way>: ...' (ms):
//   drawn   from the page's navigation start to the first frame of the drawn desktop (t-launch.mjs's rule)
//   menu    from the click on Applications to the menu on the screen (the page's picture under the panel changed)
//   term    from starting xfce4-terminal to its shell running its start file, just before the first prompt (Linux's clock, 10 ms steps)
//   ls      `ls -l /usr/bin` typed into the terminal, from its start to its end (Linux's clock)
//   py      `python3 bench.py 3` typed into the terminal, start to end (Linux's clock); bench: the sum of its 7 medians as bench.py prints it
// SHOT=1 also writes ax-<browser>-<way>.png (PULL=ax-chromium-async.png brings it back).
import './queue.mjs';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process'; import { createRequire } from 'node:module';
const way = process.argv[2], B = process.env.BROWSER || 'chromium', TMO = +(process.env.TMO || 100) * 1000, t00 = Date.now();
if (!/^(normal|async)$/.test(way || '')) { console.log('normal|async'); process.exit(1); }
setTimeout(() => { console.log('[ax] time limit'); process.exit(2); }, TMO + 10000).unref();
const ASYNC = os.homedir() + '/penguin/asyncify-xfce/out';
if (way === 'async' && !fs.existsSync(ASYNC + '/sizes.json')) { console.log('no asyncified set in ' + ASYNC + ' (node asyncify-xfce.mjs build)'); process.exit(1); }
// the desktop's server, with python3 and bench.py in the image; GZ=0: nothing to gain on 127.0.0.1, and gzipping 800 MB of programs would eat the run's time
const env = { ...process.env, PY: '1', GZ: '0' }; delete env.ASYNC; if (way === 'async') env.ASYNC = ASYNC;
let stop = () => {};
const url = await new Promise((ok, no) => { const c = spawn(process.execPath, ['x11-live.mjs', '0'], { stdio: ['ignore', 'pipe', 'inherit'], env }); let out = '';
  c.stdout.on('data', (b) => { out += b; const m = /open (http:\S+)/.exec(out); if (m) { console.log('[server] ' + out.trim().split('\n').join(' | ') + ' (' + ((Date.now() - t00) / 1000).toFixed(1) + ' s)'); ok(m[1]); } });
  c.on('exit', (code) => no(new Error('x11-live.mjs exited ' + code + ': ' + out))); stop = () => { try { c.kill('SIGKILL'); } catch {} }; process.on('exit', stop); });
const pw = createRequire(import.meta.url)('playwright'), prof = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-ax-')); process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
const ctx = await pw[B].launchPersistentContext(prof, { headless: true, viewport: { width: 1280, height: 800 } }), pg = ctx.pages()[0] || await ctx.newPage();
pg.on('crash', () => console.log('[page crashed]'));
const left = () => Math.max(1000, TMO - 20000 - (Date.now() - t00)), res = []; let ok = true;
const sh = (c) => pg.evaluate((c) => Promise.race([window.__sh(c), new Promise((r) => setTimeout(r, 10000, '(no answer)'))]), c);
// a file Linux writes, read through the console's shell until it is there
// (the console echoes the command: only a line of times counts)
const times = (s) => s.replace(/\r/g, '').split('\n').filter((l) => /^\d+\.\d+( \d+\.\d+)?$/.test(l.trim())).pop()?.trim();
const waitFile = async (f, ms) => { const end = Date.now() + ms; for (;;) { const s = times(await sh('cat ' + f + ' 2>/dev/null')); if (s) return s; if (Date.now() > end) throw new Error('no ' + f); await pg.waitForTimeout(250); } };
const drawn = () => { const c = document.getElementById('c'); if (!c || !c.width) return false; const W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data;
  const col = (y0, y1) => { const s = new Set(); for (let y = y0; y < y1; y += 2) for (let x = 0; x < W; x += 2) { const k = (y * W + x) * 4; s.add((d[k] >> 3) << 10 | (d[k + 1] >> 3) << 5 | d[k + 2] >> 3); } return s.size; };
  return col(0, H) > 300 && (col(0, 28) > 12 || col(H - 28, H) > 12); };
// the picture under the panel at the left, where the Applications menu opens
const region = () => Array.from(document.getElementById('c').getContext('2d').getImageData(0, 30, 400, 450).data.filter((_, i) => i % 16 === 0));
try {
  await pg.goto(url, { waitUntil: 'commit' });
  await pg.waitForFunction(drawn, null, { timeout: left(), polling: 50 }); res.push('drawn ' + Math.round(await pg.evaluate(() => performance.now())));
  await pg.waitForTimeout(3000);   // the panel and the desktop's icons settle
  // the menu
  const before = await pg.evaluate(region); const c0 = Date.now(); await pg.mouse.click(30, 12);
  await pg.waitForFunction((b) => { const d = Array.from(document.getElementById('c').getContext('2d').getImageData(0, 30, 400, 450).data.filter((_, i) => i % 16 === 0)); let n = 0; for (let i = 0; i < d.length; i++) if (d[i] !== b[i]) n++; return n > 3000; }, before, { timeout: Math.min(20000, left()), polling: 20 });
  res.push('menu ' + (Date.now() - c0)); await pg.waitForTimeout(1000); if (process.env.SHOT) await pg.screenshot({ path: 'ax-' + B + '-' + way + '-menu.png' });
  await pg.keyboard.press('Escape'); await pg.waitForTimeout(800);
  // the terminal: its shell (busybox sh) reads $ENV first, which stamps the time and defines t (times a command) and pyb (bench.py, its output kept)
  await sh(`printf '%s\\n' 'cut -d" " -f1 /proc/uptime >/tmp/ax.prompt' 'export PYTHONHOME=/py PYTHONPATH=/py/Lib PYTHONDONTWRITEBYTECODE=1' 't() { n=$1; a=$(cut -d" " -f1 /proc/uptime); "$@"; echo "$a $(cut -d" " -f1 /proc/uptime)" >/tmp/ax.$n; }' 'pyb() { python3 /root/bench.py 3 | tee /tmp/ax.bench; }' >/root/ax.rc; rm -f /tmp/ax.*`);
  const t0 = times(await sh('cut -d" " -f1 /proc/uptime; ENV=/root/ax.rc xfce4-terminal >/tmp/ax-term.log 2>&1 &'));
  const tp = await waitFile('/tmp/ax.prompt', Math.min(40000, left())); res.push('term ' + Math.round((+tp - +t0) * 1000));
  await pg.waitForTimeout(1500); await pg.locator('#c').focus();
  const typed = async (cmd, f, ms) => { await pg.keyboard.type(cmd, { delay: 15 }); await pg.keyboard.press('Enter'); const [a, b] = (await waitFile(f, ms)).split(' '); return Math.round((+b - +a) * 1000); };
  res.push('ls ' + await typed('t ls -l /usr/bin', '/tmp/ax.ls', Math.min(20000, left())));
  res.push('py ' + await typed('t pyb', '/tmp/ax.pyb', Math.min(60000, left())));
  const bench = (await sh('cat /tmp/ax.bench')).split('\n').filter((l) => /^BENCH [a-z]/.test(l)).reduce((n, l) => n + +l.split(/\s+/)[2], 0); res.push('bench ' + bench.toFixed(1));
  await pg.waitForTimeout(1000); if (process.env.SHOT) await pg.screenshot({ path: 'ax-' + B + '-' + way + '.png' });
} catch (e) { ok = false; res.push('FAIL ' + e.message.split('\n')[0].slice(0, 160));
  await pg.screenshot({ path: 'ax-' + B + '-' + way + '-fail.png' }).catch(() => {});
  console.log(await pg.evaluate(async () => (window.__log?.() || '').slice(-1500) + ' | ' + (document.getElementById('s')?.textContent || '')).catch((e) => e.message));
  console.log(await sh('ps; dmesg | tail -20; tail -c 1500 /tmp/xvfb.log; tail -c 600 /tmp/ax-term.log; ls /tmp').catch(() => '')); }
console.log('@ax ' + B + ' ' + way + ': ' + res.join(', '));
await ctx.close(); stop(); process.exit(ok ? 0 : 1);
