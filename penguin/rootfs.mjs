// The test system: walios's own busybox.wasm, unmodified, as every command, plus an /init script.
// FILES=host=guest,... puts more files in; APPS=bash,git,... unpacks walios packages (fetch-bin.mjs pkg:NAME) the way `apk add` does.
// With BLOCKS every program and .so is converted for the shared memory first (kept in bin/blk/).
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import zlib from 'node:zlib';
import { cpio } from './cpio.mjs'; import { WALIOS } from './walios-dir.mjs'; import { toBlock, OPT } from './to-block.mjs'; import { toPassive } from './to-passive.mjs'; import { fewerLocals } from './fewer-locals.mjs';
const root = new URL('.', import.meta.url);
const isWasm = (d) => d.length > 8 && d[0] === 0 && d[1] === 0x61 && d[2] === 0x73 && d[3] === 0x6d;
// Wasm files that no program here can run or load stay as they are: object files (crt1.o; they have a section "linking") and libraries of other
// systems, which want a memory that is not shared (the libc.so that clang brings for WASI).
const isData = (d) => { let p = 8; const u = () => { let r = 0, s = 0, b; do { b = d[p++]; r += (b & 127) * 2 ** s; s += 7; } while (b & 128); return r; }, skip = () => { const n = u(); p += n; }, limits = () => { const f = d[p++]; u(); if (f & 1) u(); return f; };
  while (p < d.length) { const id = d[p++], n = u(), e = p + n; if (id === 0 && d[p] === 7 && String.fromCharCode(...d.subarray(p + 1, p + 8)) === 'linking') return true;
    if (id === 2) for (let i = u(); i > 0; i--) { skip(); skip(); const k = d[p++]; if (k === 0) u(); else if (k === 1) { p++; limits(); } else if (k === 2) { if (!(limits() & 2)) return true; } else if (k === 3) p += 2; else { p++; u(); } } p = e; } return false; };
export function convert(d) { if (!process.env.BLOCKS || !isWasm(d) || isData(d)) return d;
  const f = new URL('bin/blk/' + crypto.createHash('sha1').update(d).update(toBlock.toString()).update(JSON.stringify(OPT)).digest('hex'), root);
  if (!fs.existsSync(f)) { fs.mkdirSync(new URL('.', f), { recursive: true }); fs.writeFileSync(f, toBlock(toPassive(d), OPT)); } return fs.readFileSync(f); }
// a package's tar: with links and modes, which tar.mjs leaves out (hard links become copies)
export function untarAll(file, prefix = '') { const b = zlib.gunzipSync(fs.readFileSync(file)), out = []; let o = 0, long = null, llong = null; const by = new Map();
  const str = (a, n) => { let e = a; while (e < a + n && b[e]) e++; return b.toString('utf8', a, e); };
  while (o + 512 <= b.length && b[o]) { const h = o; let name = str(h, 100), link = str(h + 157, 100); const size = parseInt(str(h + 124, 12), 8) || 0, mode = (parseInt(str(h + 100, 8), 8) || 0o644) & 0o7777, t = String.fromCharCode(b[h + 156]), pre = str(h + 257, 5) === 'ustar' && b[h + 262] === 0 ? str(h + 345, 155) : '';
    const d = b.subarray(h + 512, h + 512 + size); o += 512 + Math.ceil(size / 512) * 512;
    if (t === 'L' || t === 'K') { const s = d.toString().replace(/\0+$/, ''); if (t === 'L') long = s; else llong = s; continue; }
    if (t === 'x') { const s = d.toString(); long = /\d+ path=(.*)\n/.exec(s)?.[1] ?? long; llong = /\d+ linkpath=(.*)\n/.exec(s)?.[1] ?? llong; continue; } if (t === 'g') continue;
    if (long) { name = long; long = null; } else if (pre) name = pre + '/' + name; if (llong) { link = llong; llong = null; }
    const clean = (n) => (prefix + '/' + n).split('/').filter((x) => x && x !== '.').join('/'), p = clean(name); if (!p) continue;
    if (t === '5') out.push({ path: p, dir: true, mode }); else if (t === '2') out.push({ path: p, link }); else if (t === '1') { const e = by.get(clean(link)); if (e) out.push({ ...e, path: p }); }
    else if (t === '0' || t === '\0') { const e = { path: p, data: d, mode }; by.set(p, e); out.push(e); } }
  return out; }
export function packages(list) { const idx = JSON.parse(fs.readFileSync(WALIOS + '/package-index.json', 'utf8')).packages; return list.flatMap((n) => { const p = idx[n]; if (!p?.file) throw Error('no such package: ' + n);
  const f = new URL('bin/pkg/' + n + '/' + path.basename(p.file), root); if (!fs.existsSync(f)) throw Error('not fetched: node fetch-bin.mjs pkg:' + n);
  if (p.kind === 'exe') return [{ path: 'usr/bin/' + (/^([^:\s]+):/.exec(p.smoke || '')?.[1] || n), data: fs.readFileSync(f) }]; return untarAll(f); }); }
// later entries win; parent folders are made as needed
function tree(entries) { const m = new Map(); const dir = (p) => { const u = p.split('/').slice(0, -1); for (let i = 1; i <= u.length; i++) { const d = u.slice(0, i).join('/'); if (!m.has(d)) m.set(d, { path: d, dir: true }); } };
  for (const e of entries) { dir(e.path); if (e.dir && m.has(e.path)) continue; m.delete(e.path); m.set(e.path, e); } return [...m.values()]; }
export function rootfsEntries(script, extra = []) {
  const bb = convert(Buffer.from(fewerLocals(fs.readFileSync(new URL('bin/busybox.wasm', root))))),   // fewer locals: deep recursion fits WebKit's small stack (notes/webkit.md)
    links = fs.readFileSync(WALIOS + '/kernel/busybox.links', 'utf8').split(/\s+/).filter(Boolean);
  const e = ['bin', 'sbin', 'usr', 'usr/bin', 'usr/sbin', 'proc', 'sys', 'tmp', 'dev', 'root', 'etc', 'usr/lib'].map((p) => ({ path: p, dir: true }));
  e.push({ path: 'dev/console', node: [5, 1] }, { path: 'dev/null', node: [1, 3] }, { path: 'bin/busybox', data: bb });
  const seen = new Set(['/bin/busybox']); for (const l of [...links, '/bin/sh', '/bin/ash']) if (!seen.has(l)) { seen.add(l); e.push(process.env.SYMLINKS ? { path: l.slice(1), link: '/bin/busybox' } : { path: l.slice(1), same: '/bin/busybox' }); }   // hard links: a symlink costs the kernel a 64 KB page each (330 of them: 21 MB); SYMLINKS=1 as before
  e.push({ path: 'init', data: '#!/bin/sh\nexport PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root\nmount -t proc proc /proc; mount -t sysfs sys /sys; mount -t devtmpfs dev /dev 2>/dev/null; mkdir -p /dev/pts /dev/shm; mount -t devpts pts /dev/pts 2>/dev/null; ln -sf /proc/self/fd /dev/fd; ln -sf fd/0 /dev/stdin; ln -sf fd/1 /dev/stdout; ln -sf fd/2 /dev/stderr\n' + script + '\necho __DONE__\npoweroff -f\n' });
  const more = [...packages((process.env.APPS || '').split(',').filter(Boolean)), ...(process.env.FILES || '').split(',').filter(Boolean).flatMap((s) => { const i = s.lastIndexOf('='), h = s.slice(0, i), g = s.slice(i + 1).replace(/^\//, ''); return /\.tar\.gz$/.test(h) ? untarAll(h, g) : [{ path: g, data: fs.readFileSync(h) }]; })]
    .map((x) => (x.data && typeof x.data !== 'string' ? { ...x, data: convert(x.data) } : x));
  return tree([...e, ...extra, ...more]);
}
export function rootfs(script, extra = []) { return cpio(rootfsEntries(script, extra)); }
