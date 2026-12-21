// The worker of the packages device (pkg-fs.js): fetches programs and tars as walios's kernel does (package index, mirrors, Cache Storage),
// converts their wasm for the shared memory, and talks to the guest helper that unpacks tars. pkg-host.js starts it; see notes/pkg-host.md.
// Messages from the page side carry `pkg`: cfg, add, mount, files, reply. To it: hostcall, done, helper, log.
import { serveDevice, serveDeviceError } from './host/dist/virtio/remote.js';
import { pkgFs } from './pkg-fs.js';
import { toBlock } from './host/dist/to-block.js';
import { fewerLocals } from './fewer-locals.js';
import { toPassive } from './to-passive.js';
import { lazyFiles, mountScript } from './pkg-lazy.js';

const te = new TextEncoder(), td = new TextDecoder();
let CFG = null, BASE = self.location.href, filesP = null, filesAt = 0, convKey = null;
const manifest = Object.create(null), lazyTars = Object.create(null), added = new Map();
const progs = new Map();          // url -> Promise<bytes>   (converted, companions mounted)
const companions = new Map();     // url -> Promise<bool>
const log = (s) => postMessage({ pkg: 'log', s });

// ---- fetching (wali-worker.js fetchPkg/fetchArt)
const ASSETS = 'walios-assets-v1', MINE = 'penguin-pkg-v1';
function pkgFiles(fresh) {
  if (!filesP || fresh) { filesAt = Date.now(); filesP = fetch(CFG.index, { cache: fresh ? 'no-store' : 'no-cache' }).then(async (r) => { if (!r.ok) throw new Error(`package index ${CFG.index}: HTTP ${r.status}`); return (await r.json()).files || {}; }); filesP.catch(() => { filesP = null; }); }
  return filesP;
}
async function fetchArt(url) {
  if (url.startsWith('pkg:')) { const name = url.slice(4).replace(/\?.*$/, '');
    if (!CFG) throw new Error(`${name}: no package index in the run message`);
    let files = await pkgFiles(), f = files[name]; if (!f && Date.now() - filesAt > 10000) { files = await pkgFiles(true); f = files[name]; }
    if (!f) throw new Error(`${name}: not in the package index`); let last = null;
    for (const m of CFG.mirrors) { if (!f[m]) continue; try { const r = await fetchArt(f[m]); if (r.ok) return r; last = new Error('HTTP ' + r.status); } catch (e) { last = e; } log(`[pkg] ${name}: the ${m} mirror failed (${last.message}), trying the next one\n`); }
    throw last || new Error(`${name}: on no mirror in ${CFG.mirrors.join(', ')}`); }
  const abs = new URL(url, BASE).href; let c = null;
  if (typeof caches !== 'undefined' && /[?&]v=/.test(abs)) try { c = await caches.open(ASSETS); const hit = await c.match(abs); if (hit) return hit; } catch { c = null; }
  const r = await fetch(abs); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  if (c) try { await c.put(abs, r.clone()); } catch {} return r;
}
const bytesOf = async (url) => new Uint8Array(await (await fetchArt(url)).arrayBuffer());

// ---- converting (rootfs.mjs convert): every wasm program and .so, except object files and libraries for a memory of their own
const isWasm = (d) => d.length > 8 && d[0] === 0 && d[1] === 0x61 && d[2] === 0x73 && d[3] === 0x6d;
const isData = (d) => { let p = 8; const u = () => { let r = 0, s = 0, b; do { b = d[p++]; r += (b & 127) * 2 ** s; s += 7; } while (b & 128); return r; }, skip = () => { const n = u(); p += n; }, limits = () => { const f = d[p++]; u(); if (f & 1) u(); return f; };
  while (p < d.length) { const id = d[p++], n = u(), e = p + n; if (id === 0 && d[p] === 7 && td.decode(d.subarray(p + 1, p + 8)) === 'linking') return true;
    if (id === 2) for (let i = u(); i > 0; i--) { skip(); skip(); const k = d[p++]; if (k === 0) u(); else if (k === 1) { p++; limits(); } else if (k === 2) { if (!(limits() & 2)) return true; } else if (k === 3) p += 2; else { p++; u(); } } p = e; } return false; };
// a custom section by name: walios.block = already converted; dylink.0 = a library (.so), not a program
const hasSection = (d, name) => { let p = 8; const u = () => { let r = 0, s = 0, b; do { b = d[p++]; r += (b & 127) * 2 ** s; s += 7; } while (b & 128); return r; };
  while (p < d.length) { const id = d[p++], n = u(), e = p + n; if (id === 0) { const l = u(); if (td.decode(d.subarray(p, p + l)) === name) return true; } p = e; } return false; };
const hasBlock = (d) => hasSection(d, 'walios.block');
const isProgram = (d) => isWasm(d) && !isData(d) && !hasBlock(d) && !hasSection(d, 'dylink.0');
export function convert(d) { if (!isWasm(d) || isData(d) || hasBlock(d)) return d; const t = performance.now(); const r = toBlock(toPassive(fewerLocals(d)), {}); stats.convMs += performance.now() - t; stats.converted++; return r; }
async function key() { if (!convKey) { const h = new Uint8Array(await crypto.subtle.digest('SHA-1', te.encode(toBlock.toString() + fewerLocals.toString() + toPassive.toString()))); convKey = [...h.slice(0, 8)].map((x) => x.toString(16).padStart(2, '0')).join(''); } return convKey; }
// converted results kept in Cache Storage, by url and converter
async function cached(kind, url, make) {
  const k = `https://penguin.invalid/${kind}/${await key()}/${encodeURIComponent(new URL(url, BASE).href)}`; let c = null;
  if (/[?&]v=|^(tarprog:)?pkg:/.test(url) && typeof caches !== 'undefined') try { c = await caches.open(MINE); const hit = await c.match(k); if (hit) { stats.cacheHits++; const h = new Uint8Array(await hit.arrayBuffer()); h.inCache = true; return h; } } catch { c = null; }
  const b = await make(); if (c) try { await c.put(k, new Response(b)); b.inCache = true; } catch {} return b;
}

// ---- tars: gunzip, give the helper a plain tar. Its libraries (.so) are converted; its programs are not: each becomes a 16-byte stub
// '#!wali-manifest' (the adapter execs a stub as /.walios/run/<its name>) and is taken from the tar and converted on its first run, as a
// package's own program is. git's tar holds 10 programs (53 MB: git-http-push, git-remote-http, ...) that took 4-10 s to convert before
// git's first run, used or not.
const STUB = te.encode('#!wali-manifest\n');
const tarProgs = new Map();   // program name -> { url: the tar, path: in the tar }
const gunzip = async (b) => (b[0] === 0x1f && b[1] === 0x8b ? new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()) : b);
async function plainTar(url) {
  const b = await cached('tarl', url, async () => convertTar(await gunzip(await bytesOf(url))));
  eachEntry(b, (e) => { if (e.type === '1' ? isStubPath.has(url + '\0' + e.link) : e.size === STUB.length && same(b.subarray(e.data, e.data + e.size), STUB)) {
    const path = e.type === '1' ? e.link : e.name; if (e.type !== '1') isStubPath.add(url + '\0' + path); tarProgs.set(baseName(e.name), { url, path }); } });
  return b;
}
const isStubPath = new Set(), baseName = (p) => p.replace(/\/+$/, '').slice(p.replace(/\/+$/, '').lastIndexOf('/') + 1), same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
// every entry of a tar: { name (GNU long names and ustar prefixes joined), type, link, size, head (offset of its header), data, next }
function eachEntry(b, f) {
  const str = (a, n) => { let e = a; while (e < a + n && b[e]) e++; return td.decode(b.subarray(a, e)); };
  let o = 0, long = null, longLink = null;
  while (o + 512 <= b.length && b[o]) { const type = String.fromCharCode(b[o + 156] || 48), size = b[o + 124] & 128 ? 0 : parseInt(str(o + 124, 12), 8) || 0, data = o + 512, next = data + Math.ceil(size / 512) * 512;
    if (type === 'L') { long = str(data, size); o = next; continue; } if (type === 'K') { longLink = str(data, size); o = next; continue; }
    const pre = str(o + 345, 155), name = long || (pre && str(o + 257, 6).startsWith('ustar') ? pre + '/' : '') + str(o, 100), link = longLink || str(o + 157, 100);
    long = longLink = null; f({ name: name.replace(/^\.\//, ''), type, link: link.replace(/^\.\//, ''), size, head: o, data, next }); o = next; }
}
function convertTar(b) {
  const parts = []; let last = 0;
  eachEntry(b, ({ type, size, head, data, next }) => {
    if ((type === '0' || type === '7') && size > 8 && b[data] === 0 && b[data + 1] === 0x61) { const d = b.subarray(data, data + size), c = isProgram(d) ? STUB : convert(d);
      if (c !== d) { parts.push(b.subarray(last, head)); const h = b.slice(head, head + 512); h.set(te.encode(c.length.toString(8).padStart(11, '0') + '\0'), 124); h.fill(32, 148, 156);
        let s = 0; for (const x of h) s += x; h.set(te.encode(s.toString(8).padStart(6, '0') + '\0 '), 148); parts.push(h, c, new Uint8Array(-c.length & 511)); last = next; } } });
  if (!parts.length) return b; parts.push(b.subarray(last)); const r = new Uint8Array(parts.reduce((n, x) => n + x.length, 0)); let q = 0; for (const x of parts) { r.set(x, q); q += x.length; } return r;
}
// a program a tar left as a stub: its bytes from the tar (the tar's download is in the browser's caches; the unpacked tar kept 30 s for the next one)
const tarsOpen = new Map();
async function tarEntry({ url, path }) {
  let p = tarsOpen.get(url); if (!p) { p = bytesOf(url).then(gunzip); tarsOpen.set(url, p); p.catch(() => tarsOpen.delete(url)); setTimeout(() => tarsOpen.delete(url), 30000); }
  const b = await p; let r = null; eachEntry(b, (e) => { if (!r && e.name === path && (e.type === '0' || e.type === '7')) r = b.slice(e.data, e.data + e.size); });
  if (!r) throw new Error(`${path}: not in ${url}`); return r;
}

// ---- the helper: a busybox shell in Linux that unpacks tars and runs small scripts for us
const tarFiles = new Map(); let tarSeq = 0, helper = null; const waiting = new Map(), queued = [];
function helperDo(cmd, bytes, dest) { const n = String(++tarSeq); tarFiles.set(n, bytes); if (DEBUG) log(`[pkg] helper ${cmd} ${n} ${dest || '/'} (${helper ? 'sent' : 'queued'})\n`);
  const t0 = performance.now(); return new Promise((ok, no) => { waiting.set(n, { ok, no, t0, size: bytes.length }); const line = `${cmd} ${n} ${dest || '/'}\n`; if (helper) helper.deliver(line); else queued.push(line); })
    .finally(() => tarFiles.delete(n)); }
const ctl = {
  opened(ch) { helper = ch; for (const l of queued.splice(0)) ch.deliver(l); },
  closed(ch) { if (helper === ch) { helper = null; log('[pkg] the helper closed its channel\n'); } },
  line(s) { const w = s.trim().split(' '); if (DEBUG) log('[pkg] from the helper: ' + s + '\n');
    if (w[0] === 'hello') { postMessage({ pkg: 'helper', pid: +w[1] }); return; }
    if (w[0] === 'done') { const p = waiting.get(w[1]); if (p) { waiting.delete(w[1]); if (DEBUG) log(`[pkg] helper ${w[1]}: ${p.size} bytes in ${Math.round(performance.now() - p.t0)} ms\n`); +w[2] ? p.no(new Error(`unpacking failed (${w[2]})`)) : p.ok(); } } },
};
const sq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const root = (r, prefix) => ((r || '') + '/' + (prefix || '/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
const mounted = new Map();   // root+prefix+url -> promise: a tar is unpacked once
function loadTar(url, prefix, r) { const k = root(r, prefix) + '\0' + url; let p = mounted.get(k);
  if (!p) { const t = performance.now(); p = plainTar(url).then((b) => place(url, b, prefix, r)).then(() => { stats.tars++; stats.tarMs += performance.now() - t; })
    // unpacked into the base: a conversation's overlay that already looked up a folder of it (walios's python sysconfig blob makes /py/Lib
    // in the conversation before python's stdlib comes) keeps its cached view and never sees the new lower files; forgetting the unused
    // dentries makes the next lookup merge them in
    .then(() => r && r !== '/' ? null : helperDo('s', te.encode('echo 2 > /proc/sys/vm/drop_caches 2>/dev/null; exit 0\n')));
    mounted.set(k, p); p.catch(() => mounted.delete(k)); }
  return p; }
// a tar as read-only files of the device where its prefix allows (pkg-lazy.js: they stay out of the kernel's RAM), else unpacked by the helper
const lazy = /[?&]nolazy/.test(self.location.search) ? null : lazyFiles();
async function place(url, b, prefix, r) {
  const dest = root(r, prefix);
  if (lazy) { const h = [...new Uint8Array(await crypto.subtle.digest('SHA-1', te.encode(await key() + ' ' + new URL(url, BASE).href)))].map((x) => x.toString(16).padStart(2, '0')).join('');
    const a = await lazy.add(r ? r.replace(/[^\w.-]/g, '_') : '-', prefix || '/', b, h).catch((e) => { log(`[pkg] ${url}: not as files (${e.message || e})\n`); return null; });
    if (a) { try { await helperDo('s', te.encode(mountScript(r ? root(r, '/') : '', root('', prefix), a.target))); return; } catch (_) { a.undo(); } } }
  return helperDo('x', b, dest);
}
// files as one tar: path -> bytes; mode for all
function filesTar(files, mode) { const parts = [];
  for (const [p, v] of Object.entries(files)) { const d = typeof v === 'string' ? te.encode(v) : new Uint8Array(v.buffer ? v.buffer : v, v.byteOffset || 0, v.byteLength); let name = p.replace(/^\/+/, ''); const h = new Uint8Array(512);
    if (te.encode(name).length > 99) { const nb = te.encode(name + '\0'), lh = new Uint8Array(512); lh.set(te.encode('././@LongLink')); hdr(lh, nb.length, 'L', 0o644); parts.push(lh, nb, new Uint8Array(-nb.length & 511)); name = name.slice(0, 99); }
    h.set(te.encode(name)); hdr(h, d.length, '0', mode ?? 0o644); parts.push(h, d, new Uint8Array(-d.length & 511)); }
  parts.push(new Uint8Array(1024)); const r = new Uint8Array(parts.reduce((n, x) => n + x.length, 0)); let q = 0; for (const x of parts) { r.set(x, q); q += x.length; } return r; }
function hdr(h, size, type, mode) { const put = (o, s) => h.set(te.encode(s), o); put(100, mode.toString(8).padStart(7, '0') + '\0'); put(108, '0000000\0'); put(116, '0000000\0');
  put(124, size.toString(8).padStart(11, '0') + '\0'); put(136, Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0'); h[156] = type.charCodeAt(0); put(257, 'ustar\x0000');
  h.fill(32, 148, 156); let s = 0; for (const x of h) s += x; put(148, s.toString(8).padStart(6, '0') + '\0 '); }
// /bin/<name> stubs for manifest names that have no file there; `force`: also over a busybox applet link (an added package named like an applet)
function stubs(names, force, r) { if (!names.length) return Promise.resolve();
  const s = 'cd ' + root(r, '/bin') + ' || exit 1\nfor n in ' + names.map(sq).join(' ') + '; do\n' + (force ? '  [ "$n" -ef busybox ] && rm -f "$n"\n' : '') +
    '  [ -e "$n" ] || [ -L "$n" ] || { printf \'#!wali-manifest\\n\' > "$n" && chmod 755 "$n"; }\ndone\n';
  return helperDo('s', te.encode(s)); }

// ---- programs
function program(name) {
  let url = manifest[name]; const tp = !url && tarProgs.get(name); if (!url && !tp) return null; if (tp) url = 'tarprog:' + tp.url + '#' + tp.path;
  let p = progs.get(url);
  if (!p) { const t = performance.now(); p = cached('prog', url, async () => { const isNode = /(^|\/)node-stub\.wasm([?#]|$)/.test(url), d = tp ? await tarEntry(tp) : await bytesOf(url); return isNode ? nodeMark(url, convert(nodeStub(d))) : convert(d); }).then((b) => { stats.progs++; stats.progMs += performance.now() - t; log(`[pkg] loaded ${url} (${Math.round(performance.now() - t)} ms)\n`); return b; });
    progs.set(url, p); p.catch((e) => { progs.delete(url); log(`[pkg] failed to load ${url}: ${e.message || e}\n`); }); }
  return p.then(async (b) => { await companion(url); dropLater(url, p, b); return b; }, () => null);
}
// pg-mem-opt4: a program's bytes are not kept here for good once Cache Storage has them: Linux keeps what it read in its page cache, and
// reads again through the device (pkg-fs.js reads by name) only when it dropped it. 30 s after the last use the copy here goes.
// Once Linux has read a program to its end the copy here goes at once (it was 113 MB on the XFCE desktop while the 30 s ran): forgotten
// now, so a later read fetches it again, and its memory given back in the next task, after the replies that already hold it were copied.
function wholeRead(name, b) { let url = manifest[name]; const tp = !url && tarProgs.get(name); if (tp) url = 'tarprog:' + tp.url + '#' + tp.path; if (!url || !b.inCache) return;
  progs.delete(url); clearTimeout(drops.get(url)); drops.delete(url); setTimeout(() => { try { if (b.buffer.transfer) b.buffer.transfer(0); } catch {} }, 0); }
const drops = new Map();
function dropLater(url, p, b) { if (!b || !b.inCache) return; clearTimeout(drops.get(url)); drops.set(url, setTimeout(() => { drops.delete(url); if (progs.get(url) === p) progs.delete(url); }, 30000)); }
// walios's node is node-stub.wasm, whose process runs node's JavaScript in kernel/node/node-proc-worker.js next to it: the adapter finds that
// worker's url in the custom section penguin.node (wali-adapter.js serveNode)
// node-stub.wasm made again for the shared memory: its imports in their order (node calls them by name), plus SYS_brk, which the conversion
// needs; an empty _start and a table. Its code never runs.
function nodeStub(b) {
  let o = 8; const leb = () => { let r = 0, s = 0, x; do { x = b[o++]; r += (x & 127) * 2 ** s; s += 7; } while (x & 128); return r; }, un = (n) => { const r = []; do { let x = n & 127; n = Math.floor(n / 128); if (n) x |= 128; r.push(x); } while (n); return r; };
  let types = null, imps = null; while (o < b.length) { const id = b[o++], n = leb(), e = o + n; if (id === 1) types = [o, e]; if (id === 2) imps = [o, e]; o = e; }
  if (!types || !imps) return b;
  o = types[0]; const nt = leb(), tRest = b.subarray(o, types[1]); o = imps[0]; const ni = leb(), iRest = b.subarray(o, imps[1]);
  const str = (s) => { const x = te.encode(s); return [...un(x.length), ...x]; }, sec = (id, body) => [id, ...un(body.length), ...body];
  const typeSec = sec(1, [...un(nt + 2), ...tRest, 0x60, 1, 0x7f, 1, 0x7e, 0x60, 0, 0]);   // nt: (i32) -> i64 for brk, nt + 1: () -> ()
  const impSec = sec(2, [...un(ni + 1), ...iRest, ...str('wali'), ...str('SYS_brk'), 0, ...un(nt)]);
  let nf = 0; o = imps[0]; leb(); for (let i = 0; i < ni; i++) { o += leb(); o += leb(); const k = b[o++]; if (k === 0) { leb(); nf++; } else if (k === 1) { o++; const f = b[o++]; leb(); if (f & 1) leb(); } else if (k === 2) { const f = b[o++]; leb(); if (f & 1) leb(); } else if (k === 3) o += 2; else { o++; leb(); } }
  const out = [...b.subarray(0, 8), ...typeSec, ...impSec, ...sec(3, [1, ...un(nt + 1)]), ...sec(4, [1, 0x70, 0, 1]), ...sec(6, [0]),
    ...sec(7, [2, ...str('_start'), 0, ...un(nf + 1), ...str('__indirect_function_table'), 1, 0]), ...sec(10, [1, 2, 0, 0x0b])];
  return new Uint8Array(out);
}
function nodeMark(url, b) {
  const leb = (n) => { const r = []; do { let x = n & 127; n >>>= 7; if (n) x |= 128; r.push(x); } while (n); return r; };
  const name = te.encode('penguin.node'), v = te.encode(new URL('node-proc-worker.js?v=nl3', new URL(url, BASE)).href), body = [...leb(name.length), ...name, ...v];
  const r = new Uint8Array(b.length + 1 + leb(body.length).length + body.length); r.set(b); r.set([0, ...leb(body.length), ...body], b.length); return r; }
// a program's companion tars (python's stdlib, perl's library): unpacked before its first run; a failed one is tried again at the next run
function companion(url) { const l = lazyTars[url]; if (!l || !l.length) return true; let p = companions.get(url);
  if (!p) { p = (async () => { let ok = true; for (const [u, prefix] of l) try { await loadTar(u, prefix); } catch (e) { ok = false; log(`[pkg] companion ${u} failed: ${e.message || e}\n`); } if (!ok) companions.delete(url); return ok; })(); companions.set(url, p); }
  return p; }

// ---- host calls
let callSeq = 0; const calls = new Map();
function hostcall(f, reply, sid) {
  const a = f.args || {};
  if (f.op === 'mount') { if (!a.url) return reply({ ok_call: false, error: 'mount without url' }); loadTar(a.url, a.prefix, sidRoot(sid)).then(() => reply({ ok_call: true }), (e) => reply({ ok_call: false, error: String(e.message || e) })); return; }
  const id = ++callSeq; calls.set(id, reply); postMessage({ pkg: 'hostcall', id, frame: f, sid });
}

// a conversation's root as the helper (base namespace) sees it: cfg.sidRoot '/run/pg/s/{sid}/m'; '-' or no template = '/'
let SIDROOT = '';
// a host call's reply waits for the add-pkg messages that came before it: walios's hostChannel answers `apk add` right after posting them,
// and the command must find its /bin stub (e2fsprogs: /bin/chattr was still busybox's link)
let adds = Promise.resolve();
const sidRoot = (sid) => (SIDROOT && sid && sid !== '-' ? SIDROOT.replace('{sid}', sid) : '');
const stats = { progs: 0, progMs: 0, tars: 0, tarMs: 0, converted: 0, convMs: 0, cacheHits: 0 };
const DEBUG = /[?&]debug/.test(self.location.search);
addEventListener('message', async (e) => { const m = e.data; if (!m?.pkg) return; let r = null; if (DEBUG) log('[pkg] message ' + m.pkg + '\n');
  try {
    if (m.pkg === 'cfg') { if (m.base) BASE = m.base; if (m.sidRoot !== undefined) SIDROOT = m.sidRoot; if (m.packages?.index) CFG = { index: new URL(m.packages.index, BASE).href, mirrors: m.packages.mirrors || ['dropbox', 'cloudflare'] };
      const fresh = Object.keys(m.manifest || {}).filter((n) => manifest[n] !== m.manifest[n]); Object.assign(manifest, m.manifest || {}); Object.assign(lazyTars, m.lazyTars || {});
      // as in walios (resolveExec looks in the manifest first): a manifest program outranks busybox's applet of the same name
      // (e2fsprogs's chattr), except the names that are busybox itself (sh, hush)
      const bb = manifest.busybox; await stubs(fresh.filter((n) => manifest[n] === bb), false); await stubs(fresh.filter((n) => manifest[n] !== bb), true); }
    if (m.pkg === 'add') { manifest[m.name] = m.url; added.set(m.name, { name: m.name, url: m.url, tars: m.tars, lazyTars: m.lazyTars });
      if (Array.isArray(m.tars) && m.tars.length) lazyTars[m.url] = m.tars; if (m.lazyTars) Object.assign(lazyTars, m.lazyTars); const p = stubs([m.name], true, m.root); adds = adds.then(() => p).catch(() => {}); await p; }
    if (m.pkg === 'mount') await loadTar(m.url, m.prefix, m.root);
    if (m.pkg === 'files') await helperDo('x', filesTar(m.files, m.mode), m.root || '/');
    if (m.pkg === 'reply') { const f = calls.get(m.id); if (f) { calls.delete(m.id); adds.then(() => f(m.reply || { ok_call: false, error: 'empty reply' })); } return; }
    if (m.pkg === 'stats') r = { ...stats, lazy: lazy?.stats, added: [...added.values()] };
  } catch (x) { r = { error: String(x.message || x) }; }
  if (m.id !== undefined) postMessage({ pkg: 'done', id: m.id, r });
});
try { serveDevice(self, pkgFs({ program, read: wholeRead, tar: (n) => tarFiles.get(n), names: () => Object.keys(manifest), hostcall, ctl, lib: lazy, trace: /[?&]trace/.test(self.location.search) ? (s) => log('[fuse] ' + Math.round(performance.now()) + ' ' + s + '\n') : null }).device); }
catch (err) { console.error('[pkg]', err); serveDeviceError(self, err); }
