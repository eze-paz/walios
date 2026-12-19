// Makes fs-walios-dsk.js: walios's own disk-image code (kernel/wali-worker.js, from "---- /root in a disk image" to "---- end disk image"),
// word for word, inside a function that gives it what it uses of walios's RAM filesystem. So Penguin reads and writes .walios-image/
// exactly as walios does: the same records, locks, compaction, migration, export, catch-up and host file operations.
// Run after walios's kernel changes:   node fs-walios-gen.mjs     (checks that nothing the section uses is missing: node t-walios-dsk.mjs)
import fs from 'node:fs';
import { execSync } from 'node:child_process';
const here = new URL('.', import.meta.url), src = fs.readFileSync(new URL('../kernel/wali-worker.js', here), 'utf8').replace(/\r\n/g, '\n');
const A = '// ---- /root in a disk image', B = '// ---- end disk image';
const a = src.indexOf(A), b = src.indexOf(B, a);
if (a < 0 || b < 0) throw new Error('markers not found in kernel/wali-worker.js');
const section = src.slice(a, b);
let rev = ''; try { rev = execSync('git log -1 --format=%h -- kernel/wali-worker.js', { cwd: new URL('..', here) }).toString().trim(); } catch {}

// What the section uses of the rest of wali-worker.js. The RAM parts are walios's own code (files of the disk image are never on the
// OPFS bridge here, so its branches for that are left out); the rest is what a file device has instead of a kernel.
const shims = String.raw`
const E = { PERM: 1, NOENT: 2, IO: 5, BADF: 9, AGAIN: 11, ACCES: 13, EXIST: 17, XDEV: 18, NOTDIR: 20, ISDIR: 21, INVAL: 22, NOSPC: 28, NOTEMPTY: 39 };
const td = new TextDecoder(), te = new TextEncoder();
const self = env.self;                       // postMessage: the device's messages to the host; __dskVerify, __dskFailReload, __dskNoShare: tests
const post = (s, fd) => env.out(s, fd);       // a "[host] ..." line for the guest's stderr
const files = new Map(), dirs = new Map([['/', new Set()]]);
const dirMtimes = new Map(), dirCtimes = new Map(), dirAtimes = new Map(), dirExact = new Map(), dirOwners = new Map(), dirModes = new Map();
const dirTouch = (p) => { const last = dirMtimes.get(p) || 0, now = Date.now(), t = now > last ? now : last + 0.01; dirMtimes.set(p, t); dirCtimes.set(p, t); dirExact.delete(p); };
function isNormAbs(p) { const n = p.length; if (n > 1 && p.charCodeAt(n - 1) === 47) return false;
  for (let i = p.indexOf('/'); i !== -1; i = p.indexOf('/', i + 1)) { const c = p.charCodeAt(i + 1); if (c === 47) return false;
    if (c === 46) { const d = p.charCodeAt(i + 2); if (d === 47 || i + 2 === n) return false; if (d === 46) { const e = p.charCodeAt(i + 3); if (e === 47 || i + 3 === n) return false; } } }
  return true; }
function norm(p, cwd) { if (!p.startsWith('/')) p = (cwd.endsWith('/') ? cwd.slice(0, -1) : cwd) + '/' + p; if (isNormAbs(p)) return p;
  const out = []; for (const part of p.split('/')) { if (!part || part === '.') continue; if (part === '..') out.pop(); else out.push(part); } return '/' + out.join('/'); }
function mkdirp(p) { if (dirs.has(p)) return; const parent = p.slice(0, p.lastIndexOf('/')) || '/'; mkdirp(parent); dirs.set(p, new Set()); dirs.get(parent).add(p.slice(p.lastIndexOf('/') + 1)); dirTouch(p); dirTouch(parent); }
function addFile(p, data, mode = 0o100644) { const parent = p.slice(0, p.lastIndexOf('/')) || '/'; mkdirp(parent); dirs.get(parent).add(p.slice(p.lastIndexOf('/') + 1));
  const t = Date.now(); files.set(p, { data, size: data.length, mode, mtimeMs: t, ctimeMs: t, atimeMs: t }); dirTouch(parent); }
function rmEntry(p) { const parent = p.slice(0, p.lastIndexOf('/')) || '/';
  files.delete(p); dirs.delete(p); dirMtimes.delete(p); dirOwners.delete(p); dirModes.delete(p); dirCtimes.delete(p); dirAtimes.delete(p); dirExact.delete(p);
  const d = dirs.get(parent); if (d) { d.delete(p.slice(p.lastIndexOf('/') + 1)); dirTouch(parent); } }
const SPARSE_AT = 256 * 1024 * 1024, PAGE_SZ = 1 << 20, MAX_FILE_SIZE = 2 ** 44 - 4096;
let fileIoError = 0;
function sparseOn(f) { if (f.pages) return; if (f.lzOut) dskLzIn(f); if (f.lz) dskLzDrop(f);
  const pages = new Map(), d = f.data || new Uint8Array(0), n = Math.min(d.length, f.size);
  for (let o = 0; o < n; o += PAGE_SZ) { const c = d.subarray(o, Math.min(n, o + PAGE_SZ)); if (c.some((x) => x)) { const pg = new Uint8Array(PAGE_SZ); pg.set(c); pages.set(o / PAGE_SZ, pg); } }
  f.pages = pages;
  Object.defineProperty(f, 'data', { configurable: true, enumerable: true,
    get() { const out = new Uint8Array(this.size); for (const [i, pg] of this.pages) out.set(pg.subarray(0, Math.max(0, Math.min(PAGE_SZ, this.size - i * PAGE_SZ))), i * PAGE_SZ); return out; },
    set(v) { delete this.pages; Object.defineProperty(this, 'data', { configurable: true, enumerable: true, writable: true, value: v }); } }); }
function sparseWrite(f, pos, bytes) { f.dv = (f.dv | 0) + 1; if (f.dsk) dskDirty++; if (!(pos >= f.dskBase)) f.dskAO = false; sparseOn(f);
  for (let done = 0; done < bytes.length;) { const i = Math.floor((pos + done) / PAGE_SZ), o = (pos + done) - i * PAGE_SZ, k = Math.min(PAGE_SZ - o, bytes.length - done);
    let pg = f.pages.get(i); if (!pg) f.pages.set(i, pg = new Uint8Array(PAGE_SZ)); pg.set(bytes.subarray(done, done + k), o); done += k; }
  f.size = Math.max(f.size, pos + bytes.length); f.mtimeMs = f.ctimeMs = Date.now(); return bytes.length; }
function sparseRead(f, pos, n) { const end = Math.min(pos + n, f.size); if (end <= pos) return new Uint8Array(0); const out = new Uint8Array(end - pos);
  for (let at = pos; at < end;) { const i = Math.floor(at / PAGE_SZ), o = at - i * PAGE_SZ, k = Math.min(PAGE_SZ - o, end - at); const pg = f.pages.get(i); if (pg) out.set(pg.subarray(o, o + k), at - pos); at += k; }
  return out; }
function sparseTrunc(f, n) { for (const i of [...f.pages.keys()]) { if (i * PAGE_SZ >= n) f.pages.delete(i); else if ((i + 1) * PAGE_SZ > n) f.pages.get(i).fill(0, n - i * PAGE_SZ); } }
function fileRead(f, pos, n) {
  if (f.lzOut) return dskLzRead(f, pos, n);
  if (f.pages) return sparseRead(f, pos, n);
  const end = Math.min(pos + n, f.size);
  if (end <= f.data.length || end <= pos) return f.data.subarray(pos, end);
  const out = new Uint8Array(end - pos); if (pos < f.data.length) out.set(f.data.subarray(pos, f.data.length)); return out; }
function fileWrite(f, pos, bytes) {
  f.dv = (f.dv | 0) + 1; if (f.dsk) dskDirty++; if (!(pos >= f.dskBase)) f.dskAO = false;
  if (f.lzOut) { if (!f.pages && pos === f.size && pos + bytes.length <= SPARSE_AT && dskLzAppend(f, bytes)) { f.mtimeMs = f.ctimeMs = Date.now(); return bytes.length; } dskLzIn(f); }
  if (f.pages || pos + bytes.length > SPARSE_AT) return sparseWrite(f, pos, bytes);
  if (pos + bytes.length > f.data.length) { const nd = new Uint8Array(Math.max(pos + bytes.length, f.data.length * 2, 64)); nd.set(f.data.subarray(0, f.size)); f.data = nd; }
  f.data.set(bytes, pos); f.size = Math.max(f.size, pos + bytes.length); f.mtimeMs = f.ctimeMs = Date.now();
  return bytes.length; }
function truncFile(f, n) {   // -> 0 or an errno
  f.dv = (f.dv | 0) + 1; if (f.dsk) dskDirty++; f.dskAO = false;
  if (n < 0) return E.INVAL;
  if (n > MAX_FILE_SIZE) return 27;
  if (f.lzOut) dskLzTrunc(f, n);
  else if (f.pages) sparseTrunc(f, n);
  else if (f.data && n < f.size) f.data.fill(0, n, Math.min(f.size, f.data.length));
  f.mtimeMs = f.ctimeMs = Date.now(); f.size = n; return 0; }
// The OPFS bridge's folders: the image never holds them (dskSkip). In Penguin they are mounts of their own over these paths.
let opfsMount = null, opfsAlso = [], APP_DIR = '';
const underPath = (p, m) => p === m || p.startsWith(m === '/' ? '/' : m + '/');
const opfsAlsoOf = (p) => { for (const a of opfsAlso) if (underPath(p, a[0])) return a; return null; };
const inOpfs = (p) => (!!opfsMount && (p === opfsMount || p.startsWith(opfsMount + '/'))) || (opfsAlso.length > 0 && opfsAlsoOf(p) !== null);
function opfsAlsoSet(list) { if (!Array.isArray(list)) return; opfsAlso = list.filter((x) => Array.isArray(x) && x[0]).map((x) => [norm(String(x[0]), '/'), String(x[1] || '')]); for (const a of opfsAlso) mkdirp(a[0]); }
function mountSetOpfs(p) { opfsMount = p; }
function mountAdd(m) { return m; }
// Files Linux holds (the device's nodes it knows): a reload of the image puts these objects back at their paths, as walios does for open fds.
const heldFds = new Map(), procs = new Map([[0, { fds: heldFds }]]);
`;

const tail = String.raw`
// every structural change under the mount counts as a mutation (dskDirty), as walios's own Map wrappers do
for (const M of [files, dirs, dirModes, dirOwners, dirMtimes, dirCtimes]) { const s0 = M.set.bind(M), d0 = M.delete.bind(M);
  M.set = (k, v) => { if (dskUnder(k)) { dskDirty++; if (M === files && v && typeof v === 'object') v.dsk = 1; } return s0(k, v); };
  M.delete = (k) => { if (dskUnder(k)) dskDirty++; return d0(k); }; }
return {
  get dsk() { return dsk; }, dirty() { dskDirty++; },
  dskMount, dskSync, dskFsop, dskStatText, dskLegacyNow, dskRmTree, dskPlace, dskRelOf, dskIRel, dskOut, dskMayWrite, dskSkip,
  inAppDir: (r) => !!APP_DIR && (r === APP_DIR || r.startsWith(APP_DIR + '/')),
  files, dirs, dirMtimes, dirCtimes, dirAtimes, dirOwners, dirModes, dirTouch, norm, mkdirp, addFile, rmEntry, fileRead, fileWrite, truncFile,
  hostCfg(m) { if (typeof m.appDir === 'string') APP_DIR = m.appDir.replace(/^\/+|\/+$/g, ''); },
  setOpfs(p, also) { if (p) { opfsMount = norm(p, '/'); mkdirp(opfsMount); } else opfsMount = null; opfsAlsoSet(also); },
  get opfsMount() { return opfsMount; }, inOpfs, heldFds,
  get ioError() { const e = fileIoError; fileIoError = 0; return e; },
};
`;

const out = '// GENERATED by fs-walios-gen.mjs from walios kernel/wali-worker.js' + (rev ? ' (' + rev + ')' : '') + ': do not edit, run `node fs-walios-gen.mjs` again.\n'
  + '// walios\'s disk image (.walios-image/a.img, b.img) for a Penguin file device: see fs-walios-image.js.\n'
  + '/* eslint-disable */\nexport function diskImage(env) {\n' + shims + '\n// ======== walios kernel/wali-worker.js, unchanged ========\n' + section + '// ======== end of walios ========\n' + tail + '}\n';
fs.writeFileSync(new URL('fs-walios-dsk.js', here), out);
console.log('fs-walios-dsk.js: ' + section.split('\n').length + ' lines of walios' + (rev ? ' ' + rev : ''));
