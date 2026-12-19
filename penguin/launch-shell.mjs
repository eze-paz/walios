// node launch-shell.mjs [port]: Penguin's plain shell in a page: Linux boots and the console runs busybox's sh (prompt '# '). Open http://127.0.0.1:8792/.
// What t-launch.mjs pg-shell measures; the page loads the way x11-live.mjs's does (same host files, same pool), without X, network or packages.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
process.chdir(path.dirname(fileURLToPath(import.meta.url)));
process.env.BLOCKS ||= '4095';
const { rootfs } = await import('./rootfs.mjs');
const init = rootfs('cd /root\nexport PS1="# "\nwhile :; do sh -i; done\n');
const { sent, sendBytes, sendFile, typeOf, version } = await import('./launch-serve.mjs'), INITV = version(init);   // gzip, versions, ETags (launch-serve.mjs)
const HD = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
const page = `<!doctype html><meta charset=utf-8><title>Penguin shell</title><style>body{margin:0;background:#000;color:#ccc;font:13px monospace}pre{margin:4px;white-space:pre-wrap}</style><pre id=o></pre>
<script type=module>
const o = document.getElementById('o'); window.__out = ''; const d = new TextDecoder();
// the image and the kernel are fetched at once, before the rest of the setup (the kernel's own fetch in bootMachine then finds it in the cache)
const initP = fetch('/init.cpio?v=${INITV}').then((r) => r.arrayBuffer()); fetch('/host/vmlinux.wasm').then((r) => r.arrayBuffer()).catch(() => {});
const { bootMachine, consoleDevice, entropyDevice } = await import('/host/dist/index.js');
globalThis.WORKER_POOL = 8; await (await import('/host/dist/platform.js')).preparePool();
const P = await import('/host/dist/pool.js'), pool = P.createPool(Math.min(65535, ${+process.env.BLOCKS} * 16));
const sw = new Worker('/host/dist/swap-worker.js', { type: 'module' }); sw.postMessage({ ...pool, file: false }); await new Promise((r) => { sw.onmessage = r; });
const con = new WritableStream({ write(b) { const s = d.decode(b); window.__out += s; o.textContent += s; } });
let cinc; const cin = new ReadableStream({ start(c) { cinc = c; } }); window.__in = (s) => cinc.enqueue(new TextEncoder().encode(s));
const init = new Uint8Array(await initP);
await bootMachine({ pool, cpus: 4, args: ['rdinit=/init', 'quiet'], initcpio: init, plugins: [consoleDevice(cin, con), entropyDevice()] });
</script>`;
const pageBytes = Buffer.from(page);
const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
  if (p === '/__sent') { r.writeHead(200, { 'Content-Type': 'application/json' }); return r.end(JSON.stringify(sent)); }
  if (p === '/') return sendBytes(q, r, pageBytes, HD, { type: 'text/html', immutable: false });
  if (p === '/init.cpio') return sendBytes(q, r, init, HD);
  const f = p.startsWith('/host/') ? path.resolve('host' + p.slice(5)) : '';
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  sendFile(q, r, f, HD, typeOf(f)); });
srv.listen(+(process.argv[2] ?? 8792), '127.0.0.1', () => console.log('initramfs ' + (init.length / 1e6).toFixed(1) + ' MB; open http://127.0.0.1:' + srv.address().port + '/'));
