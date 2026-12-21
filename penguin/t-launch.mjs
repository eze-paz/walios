// node -r ./pw-159.cjs t-launch.mjs <target> [visits]: how long a page takes from opening to a shell prompt or to a drawn desktop, cold (empty
// profile) and then warm (the same profile, browser restarted). BROWSER=chromium|firefox|webkit. Runs on the Mac through the queue.
// Targets: pg-shell (Penguin's busybox shell, served here), pg-desktop (x11-live.mjs's page), uk-shell, uk-desktop (unkernel.dev).
// Every time is from the page's navigation start (performance.now()), read when a probe first passes; probes poll every 50 ms.
// 'dl' is when the last byte of the boot's downloads arrived (Resource Timing), 'MB' what crossed the network (0 when it came from a cache).
import './queue.mjs';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process'; import { createRequire } from 'node:module';
const [target, visits = '2'] = process.argv.slice(2), B = process.env.BROWSER || 'chromium', TMO = +(process.env.TMO || 100) * 1000, t00 = Date.now();
setTimeout(() => { console.log('[launch] time limit'); process.exit(2); }, TMO + 15000).unref();
let url, stop = () => {};
// a server started here (the Mac's 127.0.0.1): a script that prints 'open http://...'
const serve = (file, args = []) => new Promise((ok, no) => { const c = spawn(process.execPath, [file, ...args], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env }); let out = '';
  c.stdout.on('data', (b) => { out += b; const m = /open (http:\S+)/.exec(out); if (m && !url) { console.log('[server] ' + out.trim().split('\n').join(' | ') + ' (' + ((Date.now() - t00) / 1000).toFixed(1) + ' s)'); ok(m[1]); } });
  c.on('exit', (code) => no(new Error(file + ' exited ' + code + ': ' + out))); stop = () => { try { c.kill('SIGKILL'); } catch {} }; process.on('exit', stop); });
// probes: page functions that return a truthy value once the step is reached
const P = {
  // Penguin: the status line and the canvas of x11-live.mjs; the desktop is drawn by t-x11-desktop-page.js's rule (many colours, and the panel's strip)
  xup: () => !!window.__x11,   // set by the page once its X connection is ready (the status line can be overwritten within 50 ms)
  panel: () => { const c = document.getElementById('c'); if (!c || !c.width) return false; const W = c.width, H = c.height, g = c.getContext('2d', { willReadFrequently: true }), n = (y) => { const d = g.getImageData(0, y, W, 28).data, s = new Set(); for (let k = 0; k < d.length; k += 8) s.add(d[k] << 16 | d[k + 1] << 8 | d[k + 2]); return s.size; }; return n(0) > 12 || n(H - 28) > 12; },
  drawn: () => { const c = document.getElementById('c'); if (!c || !c.width) return false; const W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data;
    const col = (y0, y1) => { const s = new Set(); for (let y = y0; y < y1; y += 2) for (let x = 0; x < W; x += 2) { const k = (y * W + x) * 4; s.add((d[k] >> 3) << 10 | (d[k + 1] >> 3) << 5 | d[k + 2] >> 3); } return s.size; };
    return col(0, H) > 300 && (col(0, 28) > 12 || col(H - 28, H) > 12); },
  prompt: () => /[#$] $/.test((window.__out || '').replace(/\r/g, '')),
  win: () => window.__win === true,
  // unkernel.dev (their web/test/lib.mjs): the app's state, the prompt ('~ ⇒ ') in KW.screenText(), and a page window (section#win-<id>)
  ukrun: () => document.getElementById('app')?.dataset.state === 'running',
  ukprompt: () => { try { return /(:~[#$]|\u21d2)\s*$/m.test(window.KW?.screenText?.() || ''); } catch { return false; } },
  ukwin: () => !!document.querySelector('section[id^="win-"]'),
  // their Xfce (?showcase=xfce): the guest display canvas #fb has many colours
  ukfb: () => { const c = document.getElementById('fb'); if (!c || !c.width) return false; const x = document.createElement('canvas'); x.width = 320; x.height = 200; const g = x.getContext('2d'); g.drawImage(c, 0, 0, 320, 200); const d = g.getImageData(0, 0, 320, 200).data, s = new Set(); for (let k = 0; k < d.length; k += 4) s.add((d[k] >> 3) << 10 | (d[k + 1] >> 3) << 5 | d[k + 2] >> 3); return s.size > 300; },
};
const UK = process.env.UK || 'https://unkernel.dev/';
const T = {
  'pg-shell': { start: () => serve('launch-shell.mjs', ['0']), steps: [['prompt', P.prompt]] },
  'uk-shell': { start: async () => UK + (process.env.UKQ || ''), steps: [['win', P.ukwin], ['running', P.ukrun], ['prompt', P.ukprompt]] },
  'uk-xfce': { start: async () => UK + '?showcase=xfce', steps: [['win', P.ukwin], ['running', P.ukrun], ['xfce', P.ukfb]] },
  'pg-desktop': { start: () => serve('x11-live.mjs', [process.env.OLD ? '8791' : '0']), steps: [['xup', P.xup], ['panel', P.panel], ...(process.env.EXP && !/xfdesktop/.test(process.env.EXP) ? [] : [['drawn', P.drawn]])] },
};
const t = T[target]; if (!t) { console.log('targets: ' + Object.keys(T).join(' ')); process.exit(1); }
url = null; url = await t.start(); console.log('[launch] ' + B + ' ' + target + ' ' + url);
// unkernel's mirror (mirror.unkernel.dev, on Cloudflare) does not answer from this network; it serves GitHub's release files with CORS, so the
// page's requests go to the same files on GitHub (Range passed on). What came is kept for the warm visit, as their immutable files would be.
const kept = new Map(); let ukBytes = 0;
async function mirror(route) { const q = route.request(), u = new URL(q.url()), range = q.headers().range || '', k = q.method() + ' ' + u.pathname + ' ' + range;
  let r = kept.get(k); if (!r) { const g = await fetch('https://github.com' + u.pathname.replace(/^\/github/, ''), { method: q.method(), headers: range ? { range } : {} });
    const h = {}; for (const n of ['content-type', 'content-range', 'etag', 'accept-ranges', 'last-modified']) if (g.headers.get(n)) h[n] = g.headers.get(n);
    r = { status: g.status, headers: { ...h, 'access-control-allow-origin': '*', 'access-control-expose-headers': '*', 'cross-origin-resource-policy': 'cross-origin', 'cache-control': 'public, max-age=31536000, immutable' }, body: Buffer.from(await g.arrayBuffer()) }; ukBytes += r.body.length; kept.set(k, r); }
  await route.fulfill(r); }
const memf = +process.env.DESKMEM ? await import('./memfoot.mjs') : null, oldp = memf && memf.before();   // DESKMEM=<s>: memory of the browser that long after the last step
const pw = createRequire(import.meta.url)('playwright'), kind = pw[B], prof = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-launch-'));
process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
// SEQ: the visits, in order: cold (a new profile), warm (the profile of the visit before), prime (a new profile; for unkernel it fetches their
// files from GitHub, so that the next cold visit gets them from here, as Penguin's pages get theirs)
const seq = (process.env.SEQ || (+visits > 1 ? 'cold,warm' : 'cold')).split(','); let profN = 0, prof2 = prof;
for (let v = 0; v < seq.length; v++) { const kind2 = seq[v]; if (kind2 !== 'warm' && v > 0) { prof2 = prof + '-' + ++profN; fs.mkdirSync(prof2); process.on('exit', ((d) => () => fs.rmSync(d, { recursive: true, force: true }))(prof2)); }
  const w0 = Date.now(); const ctx = await kind.launchPersistentContext(prof2, { headless: true, viewport: { width: 1280, height: 800 } }), pg = ctx.pages()[0] || await ctx.newPage();
  if (target.startsWith('uk-')) await ctx.route('https://mirror.unkernel.dev/**', mirror);
  pg.on('crash', () => console.log('[page crashed]')); if (process.env.REQS) { pg.on('requestfailed', (q) => console.log('[failed ' + (Date.now() - w0) + '] ' + q.url().slice(0, 150) + ' ' + q.failure()?.errorText)); pg.on('request', (q) => { if (!/unkernel\.dev\/assets/.test(q.url())) console.log('[req ' + (Date.now() - w0) + '] ' + q.method() + ' ' + q.url().slice(0, 150)); }); } if (process.env.VERBOSE) pg.on('console', (m) => console.log('[console ' + (Date.now() - w0) + '] ' + m.text().slice(0, 200)));
  let ok = true; const res = []; const sent0 = url.startsWith('http://127.') ? await fetch(new URL('/__sent', url)).then((x) => (x.ok ? x.json() : null)).catch(() => null) : null;
  try { await pg.goto(url, { waitUntil: 'commit' });
    for (const [n, f] of t.steps) { const left = TMO / seq.length - (Date.now() - w0); if (left < 1000) { res.push(n + ' -'); ok = false; break; }
      try { await pg.waitForFunction(f, null, { timeout: left, polling: 50 }); res.push(n + ' ' + Math.round(await pg.evaluate(() => performance.now()))); } catch (e) { res.push(n + ' FAIL(' + e.message.split('\n')[0].slice(0, 80) + ')'); ok = false; break; } }
    const r = await pg.evaluate(() => { const e = performance.getEntriesByType('resource'), big = e.filter((x) => (x.encodedBodySize || x.transferSize) > 1e5 && !/\/prog\//.test(x.name)), lazy = e.filter((x) => /\/prog\//.test(x.name));
      return { dl: Math.round(Math.max(0, ...big.map((x) => x.responseEnd))), mb: (e.reduce((n, x) => n + (x.transferSize || 0), 0) / 1e6).toFixed(1), files: big.map((x) => x.name.split('/').pop().split('?')[0] + ':' + (x.encodedBodySize / 1e6).toFixed(1) + 'MB@' + Math.round(x.responseEnd)).join(' '), lazy: lazy.length + ' progs ' + (lazy.reduce((n, x) => n + (x.transferSize || 0), 0) / 1e6).toFixed(1) + 'MB' }; });
    const sent1 = sent0 && await fetch(new URL('/__sent', url)).then((x) => (x.ok ? x.json() : null)).catch(() => null); if (sent1) r.mb = ((sent1.bytes - sent0.bytes) / 1e6).toFixed(1) + ' (' + (sent1.files - sent0.files) + ' files)';
    console.log('@launch ' + B + ' ' + target + ' ' + kind2 + ': ' + res.join(', ') + ' | dl ' + r.dl + ' net ' + r.mb + 'MB | ' + r.files + ' | lazy ' + r.lazy + (target.startsWith('uk-') ? ' | from GitHub so far ' + (ukBytes / 1e6).toFixed(1) + 'MB' : ''));
    if (memf && ok) { await pg.waitForTimeout(+process.env.DESKMEM * 1000); const u = memf.used(oldp); console.log('@deskmem ' + B + ' ' + target + ' ' + kind2 + ': ' + u.own + ' MB (ram ' + u.ram + ', ' + u.n + ' processes) ' + process.env.DESKMEM + ' s after the last step'); }
    if (process.env.FBS) console.log('[fb] ' + await pg.evaluate(() => { const p = window.__pool, c = new Int32Array(p.ctl), o = []; for (let i = 0; i < c[20]; i++) { const b = 64 + 16 * i; if (c[b + 11]) o.push('block ' + i + ' used ' + c[b] + ' state ' + c[b + 1] + ' base ' + c[b + 2] + ' fb ' + c[b + 11] + ' len ' + c[b + 12]); } return o.join('; ') + ' | display ' + JSON.stringify(window.__x11?.stats?.fbuf); }).catch((e) => e.message));
    if (process.env.DUMP) console.log(await pg.evaluate((c) => Promise.race([window.__sh(c), new Promise((r) => setTimeout(r, 8000, '(no answer)'))]), process.env.DUMP));
    if (process.env.SHOT) await pg.screenshot({ path: B + '-' + target + '-' + v + '.png' });
    // CLICK: after the desktop is drawn, a click on Applications (top left) and a picture 2 s later: the menu must be there (the screen's last change reached the page)
    if (process.env.REATTACH) { await pg.evaluate(() => window.__reattach()); await pg.waitForTimeout(1500); console.log('[reattach] ' + await pg.evaluate(() => JSON.stringify(window.__x11.stats))); }
    if (process.env.CLICK) { await pg.mouse.click(30, 12); await pg.waitForTimeout(2000); await pg.screenshot({ path: B + '-' + target + '-' + v + '-menu.png' }); }
  } catch (e) { console.log('@launch ' + B + ' ' + target + ' ' + kind2 + ': FAIL ' + e.message.split('\n')[0]); ok = false; }
  if (!ok) { if (process.env.SHOT !== '0') await pg.screenshot({ path: 'fail-' + B + '-' + target + '-' + v + '.png' }).catch(() => {});
    console.log(await pg.evaluate(async () => (window.__out || window.__log?.() || '').slice(-2500) + ' ' + (document.getElementById('s')?.textContent || '') + ' | stage: ' + window.__xstage + ' | moves ' + JSON.stringify(window.__moves || []) + ' | x11 ' + JSON.stringify(window.__x11?.stats || null) + '\n' + (window.__sh ? await Promise.race([window.__sh('ps; for f in /tmp/*.log; do echo == $f; tail -c 600 $f; done'), new Promise((r) => setTimeout(r, 8000, '(no answer)'))]) : '')).catch((e) => e.message)); }
  await ctx.close();
}
stop(); process.exit(0);
