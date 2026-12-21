// node -r pre.cjs run-chrome.mjs <linux|walios> '<script>' [cpus]: the same shell script in headless Chromium on either kernel.
import './queue.mjs';
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'; import { rootfs, convert } from './rootfs.mjs'; import { untar } from './tar.mjs'; import { WALIOS } from './walios-dir.mjs'; import { convertModules, way, OPT } from './to-block.mjs';
const blkSo = (l) => (process.env.BLOCKS && !process.env.RAWSO ? convertModules(l) : l);
// MULTI=sep,old,new: several versions of Python side by side, as /usr/bin/py-<name>, with MULTINP=1 also numpy in /site-<name> (t-cost.sh; the names are in to-block.mjs)
function multi() { const np = process.env.MULTINP ? untar('bin/walios-numpy.tar.gz', '').map((e) => ({ ...e, path: e.path.replace(/^\.\//, '') })).filter((e) => !/\/(tests|__pycache__)(\/|$)|\.pyi$/.test(e.path) && /^(numpy|_shims|[^/]+$)/.test(e.path) && !/(^|\/)\.?$/.test(e.path)) : [];
  return (process.env.MULTI || '').split(',').filter(Boolean).flatMap((v) => [{ path: 'site-' + v, dir: true }, { path: 'usr/bin/py-' + v, data: way(v, 'python', fs.readFileSync('bin/python_cxx.wasm')) }, ...np.map((e) => ({ ...e, path: `site-${v}/${e.path}`, data: /\.so$/.test(e.path) && e.data?.length ? way(v, e.path.split('/').pop(), e.data) : e.data }))]); }
const [which, script, cpus = '4'] = process.argv.slice(2), TMO = +(process.env.TMO || 100) * 1000, WAL = path.resolve(WALIOS);
setTimeout(() => { console.log('[stuck: stopped a minute after the time limit]'); process.exit(2); }, TMO + 60000).unref();   // a frozen page never answers evaluate(), and would hold the queue
const bench = fs.readFileSync(WAL + '/tests/bench/python/bench.py'), micro = fs.readFileSync('micro.py');
const NET = process.env.NET && await (await import('./net-hook.mjs')).netHook();
const hook = process.env.HOOK ? await import(new URL(process.env.HOOK, import.meta.url)) : {};   // optional, see fs-hook.mjs: init(script), page, serve(), launch(), after()
const init = which === 'linux' && (hook.init?.(script) || rootfs((process.env.MINIMAL ? '' : 'export PYTHONHOME=/py PYTHONPATH=/site-packages/_shims:/py/Lib:/site-packages PYTHONDONTWRITEBYTECODE=1\n') + 'cd /root\n' + script, [...(process.env.MINIMAL ? [] : [{ path: 'py', dir: true }, ...untar('bin/pylib.tar.gz', 'py/'), { path: 'site-packages', dir: true }, ...(process.env.PKGS || '').split(',').filter(Boolean).flatMap((p) => blkSo(untar('bin/' + p + '.tar.gz', 'site-packages/'))).filter((e) => !/\/(tests|__pycache__)(\/|$)|\.pyi$/.test(e.path)).map((e) => ({ ...e, path: e.path.replace('/./', '/') })).filter((e) => !/\/\.?$/.test(e.path) && new RegExp(process.env.ONLY || '.').test(e.path)), { path: 'root/mods.py', data: fs.readFileSync('t-mods.py') }, { path: 'root/spawn.py', data: fs.readFileSync('t-spawn.py') }, ...multi(), { path: 'root/loopcost.py', data: fs.readFileSync('t-loopcost.py') }, { path: 'root/stop.sh', data: fs.readFileSync('t-stop.sh') }, { path: 'root/ctrlc.py', data: fs.readFileSync('t-ctrlc.py') }, { path: 'root/npbench.py', data: fs.readFileSync('t-npbench.py') }]), ...(process.env.MINIMAL ? [] : [{ path: 'usr/bin/python3', data: process.env.BLOCKS && process.env.PYBLK ? fs.readFileSync(process.env.PYBLK) : convert(fs.readFileSync(process.env.PYBIN || 'bin/python_cxx.wasm')) }]), { path: 'root/bench.py', data: bench }, { path: 'root/micro.py', data: micro }, ...(hook.files || []), ...(NET?.files || [])]));
const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }, T = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' };
const page = `<!doctype html><meta charset=utf-8><script type=module>
${hook.page || ''}
globalThis.WORKER_POOL = ${+(process.env.POOL ?? 2)}; ${process.env.HOLD ? 'globalThis.SPARE_MEMORIES = ' + +process.env.HOLD + ';' : ''}
const { bootMachine, consoleDevice, entropyDevice, traceBuf } = await import('/host/dist/index.js'); window.__traceBuf = traceBuf;
if (${+(process.env.POOL ?? 2)}) { globalThis.WORKER_POOL = ${+(process.env.POOL ?? 2)}; await (await import('/host/dist/platform.js')).preparePool(); }
let pool; if (${+(process.env.BLOCKS || 0)}) { const P = await import('/host/dist/pool.js'); pool = P.createPool(Math.min(65535, ${+(process.env.BLOCKS || 0)} * 16));
  const sw = new Worker('/host/dist/swap-worker.js', { type: 'module' }); sw.postMessage({ ...pool, file: ${!!process.env.SWAPFILE} }); await new Promise((r) => { sw.onmessage = r; });
  const c = new Int32Array(pool.ctl); window.__stats = () => Object.entries(P.STATS).map(([k, i]) => k + '=' + c[i]).join(' '); }
window.__out = ''; const d = new TextDecoder(), t0 = performance.now();
const con = new WritableStream({ write(b) { const s = d.decode(b); if (!window.__boot) window.__boot = performance.now() - t0; window.__out += s; if (${!!process.env.MIRROR}) console.log('[out] ' + s); } });
try { const init = new Uint8Array(await (await fetch('/init.cpio')).arrayBuffer());
  const net = ${!!NET} && await (await import('/host/dist/net-host.js')).createNetwork(${JSON.stringify(NET?.cfg || {})});
  const m = await bootMachine({ pool, cpus: ${+cpus}, args: [...(net ? net.args : []), ...${JSON.stringify(process.env.KARG ? process.env.KARG.trim().split(/\s+/) : [])}, 'rdinit=/init', 'quiet'], initcpio: init, plugins: [consoleDevice(null, con), entropyDevice(), ...(net ? [net.device] : []), ...(await window.__plugins?.() || [])] });
  const np = ${!!NET?.page} && (async (net, machine) => {${NET?.page || ''}
})(net, m).then((r) => '[page] ' + r + '\\n', (e) => '[page] FAIL ' + e.stack + '\\n');
  await m.closed; if (np) window.__out += await Promise.race([np, new Promise((r) => setTimeout(r, 5000, '[page] did NOT finish'))]); } catch (e) { window.__out += '[machine] ' + e.message; } if (window.__traceBuf) { const c = new Int32Array(window.__traceBuf, 0, 1)[0]; window.__tr = Array.from(new Float64Array(window.__traceBuf, 16, Math.min(c, 2000000) * 4)); } window.__done = true;
</script>`;
const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
  if (hook.serve?.(q, r, p, H)) return;
  if (p === '/linux.html') { r.writeHead(200, { ...H, 'Content-Type': 'text/html' }); return r.end(page); }
  if (p === '/init.cpio') { r.writeHead(200, H); return r.end(init); }
  let f = p.startsWith('/host/') ? path.resolve('./' + (process.env.HOSTDIR || 'host') + p.slice(5)) : p.startsWith('/walios/') ? path.join(WAL, p.slice(8)) : ''; if (f && p.endsWith('/')) f = path.join(f, 'index.html');
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); } r.writeHead(200, { ...H, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const O = 'http://127.0.0.1:' + srv.address().port;
const pw = createRequire(import.meta.url)('playwright'), kind = pw[process.env.BROWSER || 'chromium'],
  // WebKit gives file storage only to a window with a profile on disk; a HOOK with launch() brings its own profile
  prof = !hook.launch && process.env.BROWSER === 'webkit' && process.platform === 'darwin' && fs.mkdtempSync('/tmp/penguin-webkit-'), b = await (hook.launch ? hook.launch(kind) : prof ? kind.launchPersistentContext(prof, { headless: true }) : kind.launch({ headless: true })), pg = await b.newPage();
if (prof) process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
pg.on('console', (m) => { if (process.env.VERBOSE || /adapter|^.out/.test(m.text())) console.log('[console] ' + m.text().slice(0, 300)); }); pg.on('crash', () => console.log('[page crashed]'));
try {
  if (which === 'linux') { await pg.goto(O + '/linux.html'); await pg.waitForFunction(() => window.__done, null, { timeout: TMO, polling: 250 }); if (process.env.TRACE) fs.writeFileSync(process.env.TRACE, JSON.stringify(await pg.evaluate(() => window.__tr)));
    await hook.after?.({ pg, O, TMO });
    console.log('boot to first output: ' + Math.round(await pg.evaluate(() => window.__boot)) + ' ms'); }
  else { const scr = `(() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\\n'); })()`; const t0 = Date.now();
    await pg.goto(O + '/walios/'); await pg.waitForFunction(`typeof term !== 'undefined' && term.buffer && /walios:\\S*\\$\\s*$/.test(${scr})`, null, { timeout: 60000 }); console.log('page to prompt: ' + (Date.now() - t0) + ' ms');
    await pg.evaluate(async (fs) => { const d = await navigator.storage.getDirectory(); for (const [n, s] of fs) { const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(s); await w.close(); } }, [['bench.py', bench.toString()], ['micro.py', micro.toString()], ['s.sh', 'cd /root\n' + script + '\necho __DONE__\n']]);
    await pg.evaluate(() => term.paste('sh /root/s.sh\n')); await pg.waitForFunction(`/^__DONE__/m.test(${scr})`, null, { timeout: TMO, polling: 500 }); await pg.evaluate((s) => { window.__out = eval(s); }, scr); }
} catch (e) { console.log('FAIL ' + e.message.split('\n')[0]); await pg.evaluate(() => { if (!window.__out && window.term) { const b = term.buffer.active; let o = ''; for (let i = 0; i < b.length; i++) o += b.getLine(i).translateToString(true) + '\n'; window.__out = o; } }).catch(() => {}); }
console.log((await pg.evaluate(() => window.__out || '').catch(() => '(page gone)')).replace(/\n\s*\n+/g, '\n').slice(-(process.env.OUT || 3500))); const ps = await pg.evaluate(() => window.__stats?.()).catch(() => ''); if (ps) console.log('[pool] ' + ps); await b.close(); if (NET) { console.log(NET.report()); NET.close(); } srv.close(); process.exit(0);
