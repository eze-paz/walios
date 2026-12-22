// node -r pre.cjs run-chrome.mjs <linux|walios> '<script>' [cpus]: the same shell script in headless Chromium on either kernel.
// production app: no run-queue
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'; import { rootfs, rootfsEntries, convert } from './rootfs.mjs'; import { untar } from './tar.mjs'; import { WALIOS } from './walios-dir.mjs'; import { convertModules, way, OPT } from './to-block.mjs';
const blkSo = (l) => (process.env.BLOCKS && !process.env.RAWSO ? convertModules(l) : l);
// MULTI=sep,old,new: several versions of Python side by side, as /usr/bin/py-<name>, with MULTINP=1 also numpy in /site-<name> (t-cost.sh; the names are in to-block.mjs)
function multi() { const np = process.env.MULTINP ? untar('bin/walios-numpy.tar.gz', '').map((e) => ({ ...e, path: e.path.replace(/^\.\//, '') })).filter((e) => !/\/(tests|__pycache__)(\/|$)|\.pyi$/.test(e.path) && /^(numpy|_shims|[^/]+$)/.test(e.path) && !/(^|\/)\.?$/.test(e.path)) : [];
  return (process.env.MULTI || '').split(',').filter(Boolean).flatMap((v) => [{ path: 'site-' + v, dir: true }, { path: 'usr/bin/py-' + v, data: way(v, 'python', fs.readFileSync('bin/python_cxx.wasm')) }, ...np.map((e) => ({ ...e, path: `site-${v}/${e.path}`, data: /\.so$/.test(e.path) && e.data?.length ? way(v, e.path.split('/').pop(), e.data) : e.data }))]); }
const GITSHIP = fs.existsSync('bin/asy-git/git.wasm') && fs.existsSync('cacert.pem');
const [which, script, cpus = '4'] = process.argv.slice(2), TMO = +(process.env.TMO || 100) * 1000, WAL = path.resolve(WALIOS);
if (!process.env.APPSERVE) setTimeout(() => { console.log('[stuck: stopped a minute after the time limit]'); process.exit(2); }, TMO + 60000).unref();   // a frozen page never answers evaluate(), and would hold the queue
const bench = fs.readFileSync(WAL + '/tests/bench/python/bench.py'), micro = fs.readFileSync('micro.py');
const NET = process.env.NET && await (await import('./net-hook.mjs')).netHook();
const hook = process.env.HOOK ? await import(new URL(process.env.HOOK, import.meta.url)) : {};   // optional, see fs-hook.mjs: init(script), page, serve(), launch(), after()
const script0 = (process.env.APPSH ? (process.env.MINIMAL ? '' : 'export PYTHONHOME=/py PYTHONPATH=/site-packages/_shims:/py/Lib:/site-packages PYTHONDONTWRITEBYTECODE=1\n') + 'export PS1="penguin$ "\ncd /root\nsh\n' : (process.env.MINIMAL ? '' : 'export PYTHONHOME=/py PYTHONPATH=/site-packages/_shims:/py/Lib:/site-packages PYTHONDONTWRITEBYTECODE=1\n') + 'cd /root\n' + script);
const extra = [...(process.env.MINIMAL ? [] : [{ path: 'py', dir: true }, ...untar('bin/pylib.tar.gz', 'py/'), { path: 'site-packages', dir: true }, ...(process.env.PKGS || '').split(',').filter(Boolean).flatMap((p) => blkSo(untar('bin/' + p + '.tar.gz', 'site-packages/'))).filter((e) => !/\/(tests|__pycache__)(\/|$)|\.pyi$/.test(e.path)).map((e) => ({ ...e, path: e.path.replace('/./', '/') })).filter((e) => !/\/\.?$/.test(e.path) && new RegExp(process.env.ONLY || '.').test(e.path)), { path: 'root/mods.py', data: fs.readFileSync('t-mods.py') }, { path: 'root/spawn.py', data: fs.readFileSync('t-spawn.py') }, ...multi(), { path: 'root/loopcost.py', data: fs.readFileSync('t-loopcost.py') }, { path: 'root/stop.sh', data: fs.readFileSync('t-stop.sh') }, { path: 'root/ctrlc.py', data: fs.readFileSync('t-ctrlc.py') }, { path: 'root/npbench.py', data: fs.readFileSync('t-npbench.py') }]), ...(process.env.MINIMAL ? [] : [{ path: 'usr/bin/python3', size: fs.statSync(process.env.PYBIN || 'bin/python_cxx.wasm').size, get data() { return this._d || (this._d = fs.readFileSync(process.env.PYBIN || 'bin/python_cxx.wasm')); } }]), { path: 'root/bench.py', data: bench }, { path: 'root/micro.py', data: micro }, ...(GITSHIP ? [{ path: 'usr/bin/git', data: fs.readFileSync('bin/asy-git/git.wasm') }, { path: 'usr/libexec/git-core/git-remote-http', data: fs.readFileSync('bin/asy-git/http.wasm') }, { path: 'usr/libexec/git-core/git-remote-https', data: fs.readFileSync('bin/asy-git/http.wasm') }, { path: 'etc/ssl/certs/ca-certificates.crt', data: fs.readFileSync('cacert.pem') }] : []), ...(hook.files || []), ...(NET?.files || [])];
const LAZY = !!process.env.LAZY && which === 'linux';
const RECYCLE_MS = +(process.env.RECYCLE_MS || 0);
let lazyEntries = null;
const lazyRootfs = (s, x) => {
  lazyEntries = rootfsEntries('umount /proc 2>/dev/null; umount /sys 2>/dev/null; mount -t proc proc /proc; mount -t sysfs sys /sys 2>/dev/null\n' + s, x);
  lazyEntries.find((e) => e.path === 'init').path = 'init2';
  return rootfs('umount /proc 2>/dev/null; umount /sys 2>/dev/null\nmount -t virtiofs rootfs /newroot\nexec switch_root /newroot /init2\n', [{ path: 'newroot', dir: true }]);
};
const init = which === 'linux' && (hook.init?.(script) || (process.env.LAZY ? lazyRootfs(script0, extra) : rootfs(script0, extra)));
let init2 = null;
if (RECYCLE_MS && process.env.RECYCLE2) { init2 = rootfs('umount /proc 2>/dev/null; umount /sys 2>/dev/null\nmount -t virtiofs rootfs /newroot\nexec switch_root /newroot /init2b\n', [{ path: 'newroot', dir: true }]); if (LAZY && lazyEntries) { const e2 = rootfsEntries((process.env.MINIMAL ? '' : 'export PYTHONHOME=/py PYTHONPATH=/site-packages/_shims:/py/Lib:/site-packages PYTHONDONTWRITEBYTECODE=1\n') + 'cd /root\n' + fs.readFileSync(process.env.RECYCLE2, 'utf8')); const ie = e2.find((y) => y.path === 'init'); ie.path = 'init2b'; lazyEntries.push(ie); } }
const H = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }, T = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' };
const page = `<!doctype html><meta charset=utf-8><script type=module>
${hook.page || ''}
${process.env.LAZY ? `
window.__plugins = async () => { try {
  const { fileSystemDevice, FSError } = await import('/host/dist/virtio/fs.js');
  const man = await (await fetch('/rootfs.json')).json();
  const byPath = new Map(), kids = new Map();
  for (const e of man) { const p = e.p.replace(/^\\/+|\\/+$/g, ''); byPath.set(p, e);
    const i = p.lastIndexOf('/'), d = i < 0 ? '' : p.slice(0, i), n = i < 0 ? p : p.slice(i + 1);
    if (!kids.has(d)) kids.set(d, []); kids.get(d).push([n, p]); }
  const MODE_DIR = 0o40755, MODE_FILE = 0o100755, MODE_LINK = 0o120777;
  const modeOf = (e) => (e.d ? MODE_DIR : e.l !== undefined ? MODE_LINK : MODE_FILE);
  const B = (n) => BigInt(n || 0);
  const attrs = (p) => { const e = p === '' ? { d: 1 } : byPath.get(p); if (e === undefined) throw new FSError('ENOENT');
    return { size: B(e.s), mode: modeOf(e), atime: 0n, mtime: 0n, ctime: 0n, atimensec: 0, mtimensec: 0, ctimensec: 0 }; };
  const cache = new Map();
  const node = (p) => ({ p });
  const trace = (name, args, r) => { try { console.log('.out fs ' + name + ' ' + Array.from(args).map((x) => (x && x.p !== undefined ? x.p : String(x)).slice(0, 60)).join(' ') + (r instanceof Promise ? '' : '')); } catch {} return r; };
  const fs = { root: node(''),
    async lookup(dir, name) { const p = dir.p ? dir.p + '/' + name : name; if (!byPath.has(p)) throw new FSError('ENOENT'); return node(p); },
    async getattr(n) { return attrs(n.p); },
    async access() {},
    async open() { return null; }, async opendir() { return null; },
    async release() {}, async releasedir() {},
    async readlink(n) { const e = byPath.get(n.p); if (!e || e.l === undefined) throw new FSError('EINVAL'); return e.l; },
    async read(n, h, off, len) { const p = n.p; let c = cache.get(p); if (c === undefined) { const r = await fetch('/rootfs/' + p.split('/').map(encodeURIComponent).join('/')); if (!r.ok) { console.log('.out[read-fail] ' + p + ' ' + r.status); throw new FSError('EIO'); } c = new Uint8Array(await r.arrayBuffer()); cache.set(p, c); }
      return c.subarray(Number(off), Number(off) + Number(len)); },
    async *readdir(n) { for (const [nm, cp] of kids.get(n.p) || []) yield { name: nm, node: node(cp), mode: modeOf(byPath.get(cp)) }; },
    // in-memory overlay for writes (tmp-style); the served rootfs itself stays read-only
    async create(dir, name, ctx, flags) { const p = (dir.p ? dir.p + '/' : '') + name; over.set(p, new Uint8Array(0)); return { node: node(p), handle: null }; },
    async write(p, h, off, data) { const cur = over.get(p.p) || new Uint8Array(0); const o = Number(off), end = o + data.length;
      const next = end > cur.length ? new Uint8Array(end) : cur.slice(); if (end > cur.length) next.set(cur); next.set(data, o); over.set(p.p, next); return data.length; },
    async flush() {}, async fsync() {},
    async mkdir(dir, name) { const p = (dir.p ? dir.p + '/' : '') + name; over.set(p, 'dir'); return node(p); },
    async symlink(dir, name, target) { const p = (dir.p ? dir.p + '/' : '') + name; over.set(p, 'lnk:' + target); return node(p); },
    async mknod(dir, name) { const p = (dir.p ? dir.p + '/' : '') + name; over.set(p, 'nod'); return node(p); },
    async unlink(n, name) { const q = n.p ? n.p + '/' + name : name; over.delete(q); modes.delete(q); },
    async rmdir(n, name) { const q = n.p ? n.p + '/' + name : name; over.delete(q); modes.delete(q); },
    async setattr(p, changes) { if (!over.has(p.p)) return attrs(p.p);
      if (changes.mode !== undefined) modes.set(p.p, changes.mode);
      if (changes.size !== undefined && typeof over.get(p.p) !== 'string') { const sz = Number(changes.size), cur = over.get(p.p), n2 = new Uint8Array(sz); n2.set(cur.subarray(0, Math.min(sz, cur.length))); over.set(p.p, n2); }
      const a = overAttrs(over.get(p.p)); if (modes.has(p.p)) a.mode = modes.get(p.p); return a; } };
  const modes = new Map();
  const over = new Map();
  window.__over = over;
  try { const r2 = await navigator.storage.getDirectory(); const dir2 = await r2.getDirectoryHandle('recycle');
    const td = new TextDecoder();
    for await (const [name, h2] of dir2.entries()) { const f2 = await h2.getFile(); const b = new Uint8Array(await f2.arrayBuffer());
      const p2 = name.split('__').join('/');
      over.set(p2, b[0] === 1 ? 'dir' : b[0] === 3 ? 'nod' : b[0] === 2 ? 'lnk:' + td.decode(b.slice(1)) : b.slice(1)); }
    console.log('[restore] ' + over.size + ' entries: ' + Array.from(over.keys()).join(','));
    { const sv = over.get('root/state.txt'); console.log('[restore] state.txt bytes=' + (sv && sv.length) + ' type=' + typeof sv); }
  } catch (e) { console.log('[restore] failed ' + (e && e.message || e)); }
  const baseGetattr = fs.getattr, baseLookup = fs.lookup, baseRead = fs.read, baseReaddir = fs.readdir;
  const overAttrs = (v) => (typeof v === 'string' && v.startsWith('lnk:') ? { size: 0n, mode: MODE_LINK } : v === 'dir' ? { size: 0n, mode: MODE_DIR } : v === 'nod' ? { size: 0n, mode: 0o60600 } : { size: BigInt(v.length), mode: MODE_FILE });
  fs.getattr = async (n) => { const v = over.get(n.p); if (v !== undefined) { const a = overAttrs(v); if (modes.has(n.p)) a.mode = modes.get(n.p); return a; } return baseGetattr(n); };
  fs.lookup = async (d, name) => { const p = (d.p ? d.p + '/' : '') + name; if (p.indexOf('state') >= 0) console.log('[lk] ' + p + ' over=' + over.has(p)); if (over.has(p)) return node(p); return baseLookup(d, name); };
  fs.read = async (n, h, off, len) => { const v = over.get(n.p); if (n.p && n.p.indexOf && n.p.indexOf('state') >= 0) console.log('[rd] ' + n.p + ' has=' + (v !== undefined)); if (v !== undefined && typeof v !== 'string') { const o = Number(off); return v.subarray(o, o + Number(len)); } return baseRead(n, h, off, len); };
  fs.readdir = async function* (n) { const seen = new Set(); for await (const e of baseReaddir(n)) { seen.add(e.name); yield e; } for (const [k, v] of over) { const i = k.lastIndexOf('/'), d = i < 0 ? '' : k.slice(0, i), nm = i < 0 ? k : k.slice(i + 1); if (d === n.p && !seen.has(nm)) yield { name: nm, node: node(k), mode: overAttrs(v).mode }; } };
  for (const k of ['lookup', 'getattr', 'access', 'open', 'opendir', 'release', 'releasedir', 'readlink', 'read', 'readdir']) {
    const f = fs[k]; if (!f) continue;
    fs[k] = function (...a) { if (window.__lastAct) window.__lastAct = Date.now(); try { const r = f.apply(this, a); if (r && r.then) return r.catch((e) => { console.log('[fs] ' + k + ' ERR ' + (e && e.message || e)); throw e; }); return r; }
      catch (e) { console.log('[fs] ' + k + ' ERR ' + (e && e.message || e)); throw e; } };
  }
  return [fileSystemDevice(fs, { tag: 'rootfs' })];
  } catch (e) { window.__out += '[plugins] ' + (e && e.stack || e); throw e; } };` : ''}
globalThis.WORKER_POOL = ${+(process.env.POOL ?? 2)}; ${process.env.HOLD ? 'globalThis.SPARE_MEMORIES = ' + +process.env.HOLD + ';' : ''}
const { bootMachine, consoleDevice, entropyDevice, traceBuf } = await import('/host/dist/index.js'); window.__traceBuf = traceBuf;
if (${+(process.env.POOL ?? 2)}) { globalThis.WORKER_POOL = ${+(process.env.POOL ?? 2)}; await (await import('/host/dist/platform.js')).preparePool(); }
let pool; if (${+(process.env.BLOCKS || 0)}) { const P = await import('/host/dist/pool.js'); pool = P.createPool(Math.min(65535, ${+(process.env.BLOCKS || 0)} * 16));
  const sw = new Worker('/host/dist/swap-worker.js', { type: 'module' }); sw.postMessage({ ...pool, file: ${!!process.env.SWAPFILE} }); await new Promise((r) => { sw.onmessage = r; });
  const c = new Int32Array(pool.ctl); window.__stats = () => Object.entries(P.STATS).map(([k, i]) => k + '=' + c[i]).join(' '); }
window.__out = ''; const d = new TextDecoder(), t0 = performance.now();
const con = new WritableStream({ write(b) { const s = d.decode(b); if (!window.__boot) window.__boot = performance.now() - t0; window.__out += s; if (${!!process.env.MIRROR}) console.log('[out] ' + s); } });
  window.__newIn = () => { let ctl; const st = new ReadableStream({ start(c) { ctl = c; } }); window.__inCtl = ctl; return st; };
  const inc = document.getElementById('cmd');
  const send = () => { const v = inc.value; inc.value = ''; window.__out += v + '\\n'; const go = () => { try { window.__inCtl.enqueue(new TextEncoder().encode(v + '\\n')); } catch (e) { window.__out += '[send] ' + (e && e.message || e) + '\\n'; } }; if (window.__mach) go(); else if (window.__boot2) { window.__boot2(); const w = setInterval(() => { if (window.__mach) { clearInterval(w); go(); } }, 100); } };
  inc.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
  setInterval(() => { const o = document.getElementById('out'); if (o && o.textContent !== window.__out) { o.textContent = window.__out; o.scrollTop = o.scrollHeight; } }, 200);
try { const init = new Uint8Array(await (await fetch('/init.cpio')).arrayBuffer());
  const net = ${!!NET} && await (await import('/host/dist/net-host.js')).createNetwork(${JSON.stringify(NET?.cfg || {})});
  const m = await bootMachine({ pool, cpus: ${+cpus}, args: [...(net ? net.args : []), ...${JSON.stringify(process.env.KARG ? process.env.KARG.trim().split(/\s+/) : [])}, 'rdinit=/init', 'quiet'], initcpio: init, plugins: [consoleDevice(window.__newIn(), con), entropyDevice(), ...(net ? [net.device] : []), ...(await window.__plugins?.() || [])] });
  window.__mach = m;
  const np = ${!!NET?.page} && (async (net, machine) => {${NET?.page || ''}
})(net, m).then((r) => '[page] ' + r + '\\n', (e) => '[page] FAIL ' + e.stack + '\\n');
  ${RECYCLE_MS ? `
  window.__lastAct = Date.now(); window.__recycled = false;
  window.__alive = new Set(); const OW = window.Worker;
  window.Worker = function (...a) { const w = new OW(...a); window.__alive.add(w); const t = w.terminate.bind(w); w.terminate = (...x) => { window.__alive.delete(w); return t(...x); }; return w; };
  window.Worker.prototype = OW.prototype;
  window.__flushOver = async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('recycle', { create: true });
    let n = 0; for (const [p, v] of window.__over) {
      const key = p.split('/').join('__');
      const b = v === 'dir' ? new Uint8Array([1]) : v === 'nod' ? new Uint8Array([3]) : (typeof v === 'string' && v.slice(0, 4) === 'lnk:') ? new Uint8Array([2].concat(Array.from(new TextEncoder().encode(v.slice(4))))) : new Uint8Array([0].concat(Array.from(v)));
      const w = await (await dir.getFileHandle(key, { create: true })).createWritable(); await w.write(b); await w.close(); n++;
    }
  console.log('[flush] ' + n + ' entries: ' + Array.from(window.__over.keys()).join(','));
  };
  const rt = setInterval(async () => {
    if (window.__recycled) return;
    if (Date.now() - window.__lastAct < ${RECYCLE_MS}) return;
    clearInterval(rt); window.__recycled = true;
    try { await window.__flushOver(); } catch (e) { window.__out += '[recycle-flush] ' + (e && e.message || e) + '\\n'; }
    try { if (window.__mach && window.__mach.close) window.__mach.close(); else window.__out += '[recycle] no close method\\n'; } catch (e) { window.__out += '[recycle-close] ' + (e && e.message || e) + '\\n'; }
  try { for (const w of Array.from(window.__alive)) { try { w.terminate(); } catch {} } } catch {}
    window.__mach = null; window.__out += '[recycled]\\n';
  }, 1000);
  window.__boot2 = async () => {
    try {
      const init2b = new Uint8Array(await (await fetch('/init.cpio')).arrayBuffer());
      const con2 = new WritableStream({ write(b) { window.__out += d.decode(b); } });
      const m2 = await bootMachine({ pool, cpus: ${+cpus}, args: ['rdinit=/init', 'quiet'], initcpio: init2b, plugins: [consoleDevice(window.__newIn(), con2), entropyDevice(), ...(await window.__plugins?.() || [])] });
      window.__mach = m2; await m2.closed; window.__done2 = true;
    } catch (e) { window.__out += '[boot2] ' + (e && e.message || e) + '\\n'; window.__done2 = true; }
  };` : ''}
  await m.closed; if (np) window.__out += await Promise.race([np, new Promise((r) => setTimeout(r, 5000, '[page] did NOT finish'))]); } catch (e) { window.__out += '[machine] ' + e.message; } if (window.__traceBuf) { const c = new Int32Array(window.__traceBuf, 0, 1)[0]; window.__tr = Array.from(new Float64Array(window.__traceBuf, 16, Math.min(c, 2000000) * 4)); } window.__done = true;
</script><pre id=out style="white-space:pre-wrap;font:12px monospace;height:70vh;overflow:auto;margin:4px;border:1px solid #555;background:#101010;color:#d6d6d6"></pre><input id=cmd placeholder="type a command, Enter to run" autocomplete=off autofocus style="width:60%;font:12px monospace;margin:4px">`;
const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
  if (hook.serve?.(q, r, p, H)) return;
  if (p === '/linux.html' || p === '/app.html' || p === '/') { r.writeHead(200, { ...H, 'Content-Type': 'text/html' }); return r.end(page); }
  if (LAZY && p === '/rootfs.json') { r.writeHead(200, { ...H, 'Content-Type': 'application/json' }); return r.end(JSON.stringify(lazyEntries.map((x) => ({ p: x.path, d: x.dir ? 1 : undefined, l: x.link, s: x.size !== undefined ? x.size : (x.data ? (typeof x.data === 'string' ? Buffer.byteLength(x.data) : x.data.length) : (x.node ? 0 : undefined)) })))); }
  if (LAZY && p.startsWith('/rootfs/')) { const q = p.slice(8); const x = lazyEntries.find((y) => y.path === q); if (!x || x.dir) { console.error('[rootfs] MISS ' + q); r.writeHead(404); return r.end(); } console.error('[rootfs] GET ' + q + ' ' + (x.data ? x.data.length : 'special')); r.writeHead(200, { ...H, 'Content-Type': 'application/octet-stream' }); return r.end(typeof x.data === 'string' ? Buffer.from(x.data) : x.data); }
  if (init2 && p === '/init2.cpio') { r.writeHead(200, H); return r.end(init2); }
  if (p === '/init.cpio') { r.writeHead(200, H); return r.end(init); }
  let f = p.startsWith('/host/') ? path.resolve('./' + (process.env.HOSTDIR || 'host') + p.slice(5)) : p.startsWith('/walios/') ? path.join(WAL, p.slice(8)) : ''; if (f && p.endsWith('/')) f = path.join(f, 'index.html');
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); } r.writeHead(200, { ...H, 'Content-Type': T[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
await new Promise((r) => srv.listen(+(process.env.APPPORT || 0), '127.0.0.1', r)); const O = 'http://127.0.0.1:' + srv.address().port;
  if (process.env.APPSERVE) { console.log('APP URL ' + O + '/app.html'); await new Promise(() => {}); }
const pw = createRequire(import.meta.url)('playwright'), kind = pw[process.env.BROWSER || 'chromium'],
  // WebKit gives file storage only to a window with a profile on disk; a HOOK with launch() brings its own profile
  prof = !hook.launch && process.env.BROWSER === 'webkit' && process.platform === 'darwin' && fs.mkdtempSync('/tmp/penguin-webkit-'), b = await (hook.launch ? hook.launch(kind) : prof ? kind.launchPersistentContext(prof, { headless: true }) : kind.launch({ headless: true })), pg = await b.newPage();
if (prof) process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
pg.on('pageerror', (e) => console.log('[pageerror] ' + e.message));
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
