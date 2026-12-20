// node -r ./pw-159.cjs t-workermem.mjs: what one idle worker costs, as the Mac counts the browser's memory (footprint, all its processes).
// N workers (default 40) of each kind, measured after each step: an empty module worker; one that loaded the host's worker bundle; one that also
// made an instance of the kernel (vmlinux.wasm) on a shared memory, as Penguin's kernel threads do. BROWSER= as usual.
import './queue.mjs';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process';
const N = +(process.env.N || 40), mac = process.platform === 'darwin', NAMES = /webkit|webcontent|playwright|minibrowser|firefox|plugin-container|chrom|gpu|networking/i;
const list = () => execFileSync('ps', ['-axo', 'pid=,comm=']).toString().trim().split('\n').map((l) => { const m = l.trim().match(/^(\d+)\s+(.*)/); return { id: +m[1], name: m[2] }; }).filter((p) => NAMES.test(p.name));
const print = (id) => { try { const m = execFileSync('footprint', ['-p', String(id)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().match(/Footprint: ([\d.]+) (\w)B/); return m[1] * { K: 1024, M: 1048576, G: 2 ** 30 }[m[2]]; } catch { return 0; } };
let old; const used = () => Math.round(list().filter((p) => !old.has(p.id)).reduce((s, p) => s + (mac ? print(p.id) : 0), 0) / 1048576);
const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
const worker = `self.onmessage = async (e) => { const d = e.data;
  if (d.bundle) await import(d.bundle).catch((x) => { self.__err = String(x); });   // the host's worker code (it waits for a setup message, as in Penguin)
  if (d.module) { const imp = {}; for (const i of WebAssembly.Module.imports(d.module)) { imp[i.module] ??= {}; imp[i.module][i.name] = i.kind === 'memory' ? d.memory : i.kind === 'function' ? () => 0 : undefined; }
    self.__inst = new WebAssembly.Instance(d.module, imp); }
  postMessage(self.__err || 'ok'); };`;
const page = `<!doctype html><script type=module>
const mod = await WebAssembly.compileStreaming(fetch('/vmlinux.wasm')), memory = new WebAssembly.Memory({ initial: 256, maximum: 65535, shared: true });
const make = (n, msg) => Promise.all(Array.from({ length: n }, () => new Promise((r) => { const w = new Worker('/w.js', { type: 'module' }); w.onmessage = (e) => r(e.data); w.postMessage(msg); (window.__ws ||= []).push(w); })));
window.step = async (k) => { const msg = k === 'empty' ? {} : k === 'bundle' ? { bundle: '/host/dist/worker.bundle.js' } : { bundle: '/host/dist/worker.bundle.js', module: mod, memory };
  const r = await make(${N}, msg); return r.filter((x) => x !== 'ok').slice(0, 2).join(' | ') || 'ok'; };
window.clear = () => { for (const w of window.__ws || []) w.terminate(); window.__ws = []; };
window.__ready = true;
</script>`;
const T = { '.js': 'text/javascript', '.wasm': 'application/wasm' };
const srv = http.createServer((q, r) => { const p = q.url.split('?')[0];
  if (p === '/') { r.writeHead(200, { ...H, 'Content-Type': 'text/html' }); return r.end(page); }
  if (p === '/w.js') { r.writeHead(200, { ...H, 'Content-Type': 'text/javascript' }); return r.end(worker); }
  const f = p === '/vmlinux.wasm' ? 'host/vmlinux.wasm' : p.startsWith('/host/') ? '.' + p : '';
  if (!f || !fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { ...H, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const pw = createRequire(import.meta.url)('playwright'), kind = pw[process.env.BROWSER || 'chromium'];
old = new Set(list().map((p) => p.id));
const prof = process.env.BROWSER === 'webkit' && mac && fs.mkdtempSync('/tmp/penguin-webkit-'), b = prof ? await kind.launchPersistentContext(prof, { headless: true }) : await kind.launch({ headless: true }), pg = await b.newPage();
if (prof) process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await pg.goto('http://127.0.0.1:' + srv.address().port + '/'); await pg.waitForFunction(() => window.__ready, null, { timeout: 30000 }); await wait(2000);
const base = used(); console.log(`page with the kernel compiled: ${base} MB`);
for (const k of ['empty', 'bundle', 'kernel']) { const r = await pg.evaluate((k) => window.step(k), k); await wait(3000); const u = used(); console.log(`${N} workers, ${k}: ${u} MB, ${((u - base) / N).toFixed(2)} MB each (${r})`); await pg.evaluate(() => window.clear()); await wait(3000); console.log(`  after ending them: ${used()} MB`); }
await b.close(); srv.close(); process.exit(0);
