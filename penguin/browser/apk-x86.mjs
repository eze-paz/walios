// Alpine edge's own x86-64 packages, with all they depend on, as ONE root for Penguin's /opt/x86_64 (the root Blink overlays on "/",
// as walios's kernel/bin/apk-x86 sets it up inside walios). Runs on this PC; nothing of it is executed here.
//   node browser/apk-x86.mjs <out.tar.gz> <pkg>...      then FILES=<out.tar.gz>=opt/x86_64
// Downloads go to bin/x86/cache (index refreshed once a day). Absolute links become relative, so they stay inside the root.
// APK_X86_MIRROR overrides the mirror.
import fs from 'node:fs'; import zlib from 'node:zlib'; import path from 'node:path';
const M = process.env.APK_X86_MIRROR || 'https://dl-cdn.alpinelinux.org/alpine/edge';
const C = new URL('../bin/x86/cache/', import.meta.url); fs.mkdirSync(new URL('apk/', C), { recursive: true });
const [out, ...want] = process.argv.slice(2); if (!out || !want.length) { console.error('usage: apk-x86.mjs <out.tar.gz> <pkg>...'); process.exit(2); }
const get = async (u) => { for (let t = 0; ; t++) { try { const r = await fetch(u); if (!r.ok) throw Error(r.status + ' ' + u); return Buffer.from(await r.arrayBuffer()); } catch (e) { if (t > 4) throw e; await new Promise((r) => setTimeout(r, 3000 * (t + 1))); } } };

// tar reading (an .apk is three gzip members: signature, control, data; read as one tar)
function untar(b) { const out = []; let o = 0, long = null, llong = null; const str = (a, n) => { let e = a; while (e < a + n && b[e]) e++; return b.toString('utf8', a, e); };
  while (o + 512 <= b.length) { if (!b[o]) { o += 512; continue; } const h = o; let name = str(h, 100), link = str(h + 157, 100); const size = parseInt(str(h + 124, 12), 8) || 0, mode = (parseInt(str(h + 100, 8), 8) || 0o644) & 0o7777, t = String.fromCharCode(b[h + 156]), pre = str(h + 257, 5) === 'ustar' && b[h + 262] === 0 ? str(h + 345, 155) : '';
    const d = b.subarray(h + 512, h + 512 + size); o += 512 + Math.ceil(size / 512) * 512;
    if (t === 'L' || t === 'K') { const s = d.toString().replace(/\0+$/, ''); if (t === 'L') long = s; else llong = s; continue; }
    if (t === 'x') { const s = d.toString(); long = /\d+ path=(.*)\n/.exec(s)?.[1] ?? long; llong = /\d+ linkpath=(.*)\n/.exec(s)?.[1] ?? llong; continue; } if (t === 'g') continue;
    if (long) { name = long; long = null; } else if (pre) name = pre + '/' + name; if (llong) { link = llong; llong = null; }
    out.push({ name: name.replace(/^\.\//, '').replace(/\/$/, ''), t, mode, link, data: d }); }
  return out; }
// tar writing: ustar, with a pax header for long names
function tarOf(entries) { const parts = []; const hdr = (name, t, mode, size, link) => { const h = Buffer.alloc(512); h.write(name.slice(0, 100), 0); h.write(mode.toString(8).padStart(7, '0'), 100); h.write('0000000', 108); h.write('0000000', 116); h.write(size.toString(8).padStart(11, '0'), 124); h.write('00000000000', 136); h.write('        ', 148); h.write(t, 156); h.write((link || '').slice(0, 100), 157); h.write('ustar\0' + '00', 257);
    let s = 0; for (const c of h) s += c; h.write(s.toString(8).padStart(6, '0') + '\0 ', 148); return h; };
  const pad = (n) => Buffer.alloc((512 - (n % 512)) % 512);
  for (const e of entries) { const size = e.t === '0' ? e.data.length : 0;
    if (e.name.length > 99 || (e.link || '').length > 99) { const rec = (k, v) => { const body = ' ' + k + '=' + v + '\n', bl = Buffer.byteLength(body); let n = bl + 1; while (n !== bl + String(n).length) n = bl + String(n).length; return n + body; }; const p = Buffer.from(rec('path', e.name) + (e.link ? rec('linkpath', e.link) : '')); parts.push(hdr('pax', 'x', 0o644, p.length), p, pad(p.length)); }
    parts.push(hdr(e.name, e.t, e.mode, size, e.link)); if (size) parts.push(e.data, pad(size)); }
  parts.push(Buffer.alloc(1024)); return Buffer.concat(parts); }

// index: P name, V version, D deps, p provides
const idxFile = new URL('index.json', C); let pkgs;
if (fs.existsSync(idxFile) && Date.now() - fs.statSync(idxFile).mtimeMs < 864e5) pkgs = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
else { pkgs = {}; for (const r of ['main', 'community']) { const ix = untar(zlib.gunzipSync(await get(`${M}/${r}/x86_64/APKINDEX.tar.gz`))).find((e) => e.name === 'APKINDEX').data.toString();
    for (const blk of ix.split('\n\n')) { const f = {}; for (const l of blk.split('\n')) if (l[1] === ':') f[l[0]] = l.slice(2); if (f.P && !pkgs[f.P]) pkgs[f.P] = { r, v: f.V, d: (f.D || '').split(' ').filter(Boolean), p: (f.p || '').split(' ').filter(Boolean), s: +f.I || 0 }; } }
  fs.writeFileSync(idxFile, JSON.stringify(pkgs)); }
const prov = {}; for (const [n, p] of Object.entries(pkgs)) { prov[n] = n; for (const x of p.p) { const k = x.replace(/[=<>~].*/, ''); if (!(k in prov)) prov[k] = n; } }
const base = ['alpine-baselayout', 'busybox', 'busybox-binsh', 'musl'], done = new Set(), plan = [], q = [...want, ...base, ...(process.env.KEEP || '').split(',').filter(Boolean)];
while (q.length) { const x = q.shift().replace(/[=<>~].*/, ''); if (x.startsWith('!')) continue; const n = prov[x]; if (!n) { if (want.includes(x)) throw Error('not in Alpine edge x86_64: ' + x); console.log('skipped (not found): ' + x); continue; }
  if (done.has(n)) continue; done.add(n); plan.push(n); q.push(...pkgs[n].d); }
console.log(plan.length + ' packages, ' + Math.round(plan.reduce((s, n) => s + pkgs[n].s, 0) / 1e6) + ' MB installed');

// ELF DT_NEEDED of a 64-bit little-endian file: [] for anything else
function needed(b) { if (b.length < 64 || b.readUInt32BE(0) !== 0x7f454c46 || b[4] !== 2) return [];
  const phoff = Number(b.readBigUInt64LE(32)), phn = b.readUInt16LE(56), ph = [];
  for (let i = 0; i < phn; i++) { const o = phoff + i * 56; ph.push({ t: b.readUInt32LE(o), off: Number(b.readBigUInt64LE(o + 8)), va: Number(b.readBigUInt64LE(o + 16)), sz: Number(b.readBigUInt64LE(o + 32)) }); }
  const dyn = ph.find((p) => p.t === 2); if (!dyn) return []; const v2o = (va) => { const l = ph.find((p) => p.t === 1 && va >= p.va && va < p.va + p.sz); return l ? va - l.va + l.off : -1; };
  const ents = []; for (let o = dyn.off; o + 16 <= dyn.off + dyn.sz; o += 16) { const tag = Number(b.readBigInt64LE(o)); if (!tag) break; ents.push([tag, Number(b.readBigUInt64LE(o + 8))]); }
  const str = v2o(ents.find((e) => e[0] === 5)?.[1] ?? -1); if (str < 0) return [];
  return ents.filter((e) => e[0] === 1).map((e) => { let s = str + e[1], t = s; while (b[t]) t++; return b.toString('utf8', s, t); }); }

const pfiles = new Map();
for (const n of plan) { const p = pkgs[n], f = new URL(`apk/${n}-${p.v}.apk`, C);
  if (!fs.existsSync(f)) { fs.writeFileSync(f, await get(`${M}/${p.r}/x86_64/${n}-${p.v}.apk`)); }
  pfiles.set(n, untar(zlib.gunzipSync(fs.readFileSync(f)))); }
// NEEDED=1: only the packages that own a library its programs load at start (DT_NEEDED, all the way), the packages asked for,
// the base, and KEEP=<pkg,...>. What a program dlopen()s later (GL, GTK, media) is then missing, as intended for a first headless run.
let keep = plan;
if (process.env.NEEDED) {
  const owner = new Map(), soname = new Map(); for (const [n, es] of pfiles) for (const e of es) { owner.set(e.name, n); const b = path.posix.basename(e.name); if (/\.so/.test(b) && /^(usr\/)?lib\//.test(e.name) && !soname.has(b)) soname.set(b, n); }
  const want2 = new Set(), seenSo = new Set();
  const addPkg = (n) => { if (want2.has(n) || !pfiles.has(n)) return; want2.add(n); for (const e of pfiles.get(n)) if (e.t === '0' || e.t === '\0') for (const s of needed(e.data)) if (!seenSo.has(s)) { seenSo.add(s); const o = soname.get(s); if (o) addPkg(o); else console.log('no package has ' + s); } };
  for (const n of [...want, ...base, ...(process.env.KEEP || '').split(',').filter(Boolean)]) addPkg(prov[n] || n);
  keep = plan.filter((n) => want2.has(n)); console.log('NEEDED: ' + keep.length + ' packages kept, left out: ' + plan.filter((n) => !want2.has(n)).join(' '));
}
const files = new Map();
for (const n of keep) {
  for (const e of pfiles.get(n)) { if (!e.name || e.name.startsWith('.')) continue;
    if (e.t === '2' && e.link.startsWith('/')) { const up = '../'.repeat(e.name.split('/').length - 1); e.link = up + e.link.slice(1); }   // relative: stays in the root
    if (e.t === '1') { const t = files.get(e.link.replace(/^\.\//, '')); if (t) { files.set(e.name, { ...t, name: e.name }); continue; } }
    if (e.t === '5' && files.has(e.name)) continue; files.set(e.name, { name: e.name, t: e.t === '\0' ? '0' : e.t, mode: e.mode, link: e.link, data: e.data }); } }
// Penguin's own /tmp, /run, /dev, /proc, /sys: the root has none of them, so with BLINK_OVERLAYS=/opt/x86_64:/ a directory a program makes there
// and a socket it binds in it are in the same place (Chromium's SingletonSocket in a mkdtemp() folder failed with ENOENT)
for (const k of [...files.keys()]) if (/^(tmp|run|dev|proc|sys|var\/tmp|var\/run)(\/|$)/.test(k)) files.delete(k);
const buf = zlib.gzipSync(tarOf([...files.values()].filter((e) => ['0', '2', '5'].includes(e.t))), { level: 6 });
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, buf);
console.log(out + ': ' + files.size + ' entries, ' + buf.length + ' bytes; ' + plan.join(' '));
