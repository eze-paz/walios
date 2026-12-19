// node -r ./pw-159.cjs t-trap.mjs: which form of the limit check to-block.js picks inside a worker of each browser (WebKit: pick, others: if).
import './queue.mjs'; import http from 'node:http'; import fs from 'node:fs'; import { createRequire } from 'node:module';
const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
const srv = http.createServer((q, r) => { if (q.url === '/') { r.writeHead(200, { ...H, 'Content-Type': 'text/html' }); return r.end('<!doctype html>'); }
  if (q.url === '/w.js') { r.writeHead(200, { ...H, 'Content-Type': 'text/javascript' }); return r.end(`import { toBlock } from '/to-block.js'; postMessage(String(toBlock).length && (${'globalThis.__trap'} || ''));`); }
  r.writeHead(200, { ...H, 'Content-Type': 'text/javascript' }); r.end(fs.readFileSync('to-block.js', 'utf8').replace('export function toBlock', 'globalThis.__trap = TRAP;\nexport function toBlock')); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const pw = createRequire(import.meta.url)('playwright'); let bad = 0;
for (const name of ['chromium', 'firefox', 'webkit']) { const b = await pw[name].launch({ headless: true }), pg = await b.newPage(); await pg.goto('http://127.0.0.1:' + srv.address().port + '/');
  const t = await pg.evaluate(() => new Promise((r) => { const w = new Worker('/w.js', { type: 'module' }); w.onmessage = (e) => r(e.data); w.onerror = (e) => r('error ' + e.message); }));
  const want = name === 'webkit' ? 'pick' : 'if'; if (t !== want) bad++; console.log((t === want ? 'ok   ' : 'FAIL ') + name + ': ' + t); await b.close(); }
srv.close(); process.exit(bad ? 1 : 0);
