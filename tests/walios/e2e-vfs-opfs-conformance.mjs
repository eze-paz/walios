// walios-vfs conformance against the REAL OPFS bridge, headless.
// Serves this repo on a throwaway localhost port, opens tests/vfs/opfs-conformance.html in
// Playwright Chromium and prints the suite. Served cross-origin isolated: the adapter talks to
// the bridge over a SharedArrayBuffer, as the kernel does. Exit 1 on any failure.
// Run: node tests/walios/e2e-vfs-opfs-conformance.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');   // the repo: tests/vfs/ + kernel/opfs-worker.js
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript' };

// BROWSER=chromium|firefox|webkit; BROWSER_PATH=<exe> to use an installed build that does not
// match the Playwright version (e.g. %LOCALAPPDATA%/ms-playwright/firefox-1532/firefox/firefox.exe).
let pw;
try { pw = await import('playwright'); }
catch (_) { pw = createRequire(import.meta.url)(path.join(execSync('npm root -g').toString().trim(), 'playwright')); }
const engine = process.env.BROWSER || 'chromium';

const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store',
    'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://localhost:${server.address().port}/tests/vfs/opfs-conformance.html`;

// A persistent (on-disk) profile: the default incognito-like context's OPFS quota stops near
// 1 GiB, and the large-offset test writes at 5 GiB (~5 GB of real disk, removed with the profile).
import os from 'node:os';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'vfs-conf-'));
const ctx = await pw[engine].launchPersistentContext(profile, Object.assign({ headless: true }, process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}));
const browser = { newPage: () => ctx.newPage(), close: async () => { await ctx.close(); try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) {} } };
console.log('engine: ' + engine + ' ' + (ctx.browser() ? ctx.browser().version() : '(persistent)'));
let code = 1;
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('[pageerror] ' + e.message));
  await page.goto(url);
  try { await page.waitForFunction(() => window.__vfsResult, null, { timeout: 120000 }); }
  catch (e) {   // a hung provider: show how far the suite got
    console.log((await page.textContent('#out').catch(() => '')) + '\nTIMEOUT: suite did not finish in 120 s');
    throw e;
  }
  const r = await page.evaluate(() => window.__vfsResult);
  console.log(r.lines.join('\n'));
  code = r.crashed || r.fail ? 1 : 0;
} finally {
  await browser.close();
  server.close();
}
process.exit(code);
