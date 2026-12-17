// node -r ./pw-159.cjs t-fs-caps.mjs: what storage the test browser (BROWSER=) offers, over http and localhost
import './queue.mjs'; import http from 'node:http'; import { createRequire } from 'node:module';
const s = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }); r.end('<!doctype html>'); }); await new Promise((r) => s.listen(0, '127.0.0.1', r));
const b = await createRequire(import.meta.url)('playwright')[process.env.BROWSER || 'chromium'].launch({ headless: true }), p = await b.newPage();
for (const h of ['127.0.0.1', 'localhost']) { await p.goto('http://' + h + ':' + s.address().port); console.log(h, b.version(), JSON.stringify(await p.evaluate(() => ({ secure: isSecureContext, isolated: crossOriginIsolated, storage: typeof navigator.storage, fileHandle: typeof FileSystemFileHandle, syncHandle: typeof FileSystemSyncAccessHandle, locks: typeof navigator.locks, indexedDB: typeof indexedDB, agent: navigator.userAgent })))); }
await b.close(); process.exit(0);
