#!/usr/bin/env node
// Is the site cross-origin isolated in every browser engine? Without it there is no SharedArrayBuffer and walios
// does not start. GitHub Pages sends no COOP/COEP, so coi-sw.js adds them, and the engines differ: WebKit (Safari)
// ignores COEP credentialless. From 2026-12-22 to 12-23 every engine got credentialless, and Safari got no walios.
//
//   node tests/checks/isolation.mjs [chromium firefox webkit]     (default: all three; .github/workflows/browsers.yml)
//
// Per engine, on terminal.html served without the headers, as Pages does:
//   isolated      a first visit ends up cross-origin isolated, with SharedArrayBuffer
//   returning     so does a visitor whose browser still has the service worker that sent credentialless to everyone
//   no-CORP image chromium, firefox: another site's image without CORP still loads (what credentialless is for)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const pw = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const engines = process.argv.length > 2 ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
// the service worker of 2026-12-22, for the returning visitor
const OLD_SW = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => { e.respondWith(fetch(e.request).then((res) => {
  if (res.status === 0) return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Embedder-Policy', 'credentialless'); h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
})); });`;
const listen = (f) => new Promise((r) => { const s = http.createServer(f); s.listen(0, '127.0.0.1', () => r(s)); });

async function check(engine) {
  const out = [], ok = (name, pass, detail = '') => out.push({ name, pass, detail });
  let old = false;
  const site = await listen((req, res) => {
    const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/walios\//, ''));
    if (old && path.basename(p) === 'coi-sw.js') { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }); return res.end(OLD_SW); }
    if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(p).pipe(res);
  });
  const other = await listen((req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(PNG); });   // another origin, no CORP
  const url = `http://127.0.0.1:${site.address().port}/walios/demos/terminal.html`;
  const browser = await pw[engine].launch({ headless: true });
  // a new tab: the page's one-reload mark is per tab
  const visit = async (ctx) => {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {});   // the shim may reload it meanwhile
    let s = null;
    for (const end = Date.now() + 15000; Date.now() < end; await page.waitForTimeout(200)) {
      s = await page.evaluate(() => ({ iso: self.crossOriginIsolated, sab: typeof SharedArrayBuffer, sw: !!navigator.serviceWorker.controller })).catch(() => null);
      if (s && s.iso) break;
    }
    return { page, s, good: !!s && s.iso && s.sab === 'function' };
  };
  try {
    const first = await browser.newContext(), a = await visit(first);
    ok('isolated', a.good, JSON.stringify(a.s));
    if (engine !== 'webkit') {
      const loads = await a.page.evaluate((u) => new Promise((r) => { const i = new Image(); i.onload = () => r(true); i.onerror = () => r(false); i.src = u; }), `http://127.0.0.1:${other.address().port}/x.png`);
      ok('no-CORP image', loads);
    }
    await first.close();
    const back = await browser.newContext();
    old = true; const b = await visit(back); await b.page.close();
    old = false; const c = await visit(back);
    ok('returning', !!(b.s && b.s.sw) && c.good, `with the old service worker ${JSON.stringify(b.s)}, now ${JSON.stringify(c.s)}`);
  } catch (e) { ok('no exception', false, e.message); }
  await browser.close(); site.closeAllConnections(); site.close(); other.closeAllConnections(); other.close();
  return out;
}

let failed = 0;
const all = await Promise.all(engines.map(check));
engines.forEach((e, i) => { for (const r of all[i]) { if (!r.pass) failed++; console.log(`${r.pass ? 'ok  ' : 'FAIL'} ${e.padEnd(8)} ${r.name}${r.pass ? '' : '  ' + r.detail}`); } });
process.exit(failed ? 1 : 0);
