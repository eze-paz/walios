// The desktop page paints only what changed: a still screen costs no frames, and the canvas never keeps
// pixels the X server has replaced (menus, windows, the mouse pointer, which the server moves without reporting damage).
//   node tests/e2e/e2e-desktop-paint.mjs            (headless, about a minute; boots demos/desktop.html, packages from the network)
//   BROWSER=firefox   PLAYWRIGHT=<playwright-core dir>   CHROME=<executable>
import { createRequire } from 'node:module'; import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { checker } from '../lib/lib-kernel-rig.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), PW = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
const srv = http.createServer((q, r) => { const h = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'cross-origin' }, p = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]));
  fs.readFile(p, (e, d) => { r.writeHead(e ? 404 : 200, { ...h, 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' }); r.end(e ? '' : d); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const c = checker(), b = await PW[process.env.BROWSER || 'chromium'].launch({ headless: true, executablePath: process.env.CHROME || undefined });
try {
  const pg = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage(), wait = (ms) => pg.waitForTimeout(ms);
  // a first start downloads all it needs in one go: nothing more from the package host between then and the desktop
  const IDX = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-index.json'))), soon = IDX.desktop.soon.map((p) => IDX.desktop.programs[p].split('/').pop()), late = []; let booting = false;
  pg.context().on('request', (q) => { const u = new URL(q.url()), f = u.pathname.split('/').pop(); if (booting && u.hostname !== '127.0.0.1' && !soon.some((s) => f.endsWith(s))) late.push(f); });
  await pg.goto('http://127.0.0.1:' + srv.address().port + '/demos/desktop.html?wisp=off&noreadme'); await pg.click('#go');
  await pg.waitForFunction(() => /^(Booting|Unpacking)/.test(document.getElementById('stage').textContent), null, { timeout: 90000, polling: 20 }); booting = true;
  await pg.waitForFunction(() => { if (!self.__desktop) return false; const x = document.getElementById('x'), d = new Uint32Array(x.getContext('2d').getImageData(0, 0, x.width, 28).data.buffer); return new Set(d).size > 40; }, null, { timeout: 120000, polling: 100 });
  booting = false; c.check('nothing is downloaded one by one while it starts', !late.length, late.join(' '));
  // the page has 1.2 s to catch up; after that any difference is one it will never repair
  const same = async (what) => { let r; for (let i = 0; i < 12; i++) { await wait(100); r = await pg.evaluate(() => self.__desktop.stale()); if (r && !r.n) break; } c.check('the canvas is the screen: ' + what, !!r && !r.n, JSON.stringify(r)); };
  await wait(8000); await same('at rest');
  const frames = () => pg.evaluate(() => self.__desktop.stats.frames), f0 = await frames(); await wait(5000); const f = await frames() - f0; c.check('a still screen is not painted', f < 20, f + ' frames in 5 s');
  const bx = await pg.locator('#x').boundingBox(), at = (x, y) => [bx.x + x, bx.y + y];
  for (const [x, y] of [[300, 300], [305, 300], [900, 200], [60, 180]]) { await pg.mouse.move(...at(x, y)); await same('pointer at ' + x + ',' + y); }
  await pg.mouse.move(...at(900, 600), { steps: 25 }); await same('pointer moved quickly');
  for (let i = 0; i < 3; i++) { await pg.mouse.click(...at(60, 13)); await wait(400); await same('menu open'); await pg.keyboard.press('Escape'); await wait(300); await same('menu closed'); }
  await pg.mouse.dblclick(...at(60, 180)); await wait(4000); await same('a window opened');
  await pg.mouse.move(...at(320, 42)); await pg.mouse.down(); await pg.mouse.move(...at(700, 300), { steps: 40 }); await pg.mouse.up(); await same('a window dragged');
} finally { await b.close(); srv.close(); }
console.log(`\n${c.passed} passed, ${c.failed} failed`);
process.exit(c.failed ? 1 : 0);
