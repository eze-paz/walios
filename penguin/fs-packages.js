// walios packages (.tar.gz) as read-only folders that come when first used:
//   storage({ kind: 'packages', tag: 'packages', base: '/bin/', list: { 'walios-numpy': 'walios-numpy.tar.gz' }, convert: true })
//   mount -t virtiofs packages /packages;  mount -t overlay overlay -o lowerdir=/packages/walios-numpy,upperdir=...,workdir=... /site-packages
// The first look into a package's folder downloads it; the stream is unpacked into ONE OPFS file (contents one after the other) next to a small index.
// Later that file is opened and read in place: nothing but the index and what Linux caches is in memory. convert: .so files are made ready for the shared memory.
import { fsError } from './fs-fuse.js';
const td = new TextDecoder(), T0 = [1700000000, 0], FMT = 2;

/** Reads a tar from a stream of byte arrays: f(entry, read) per entry; read(piece => ...) passes its contents on. */
async function untar(stream, f) {
  const rd = stream.getReader(); let buf = new Uint8Array(0), total = 0; const more = async () => { const { done, value } = await rd.read(); if (done) return false; total += value.length; if (!buf.length) buf = value; else { const b = new Uint8Array(buf.length + value.length); b.set(buf); b.set(value, buf.length); buf = b; } return true; };
  const take = async (n) => { while (buf.length < n) if (!await more()) throw new Error('the package ends too early'); const r = buf.subarray(0, n); buf = buf.subarray(n); return r; };
  const pass = async (n, out) => { while (n) { if (!buf.length && !await more()) throw new Error('the package ends too early'); const r = buf.subarray(0, n); buf = buf.subarray(r.length); n -= r.length; out?.(r); } };
  const all = async (n) => { const b = new Uint8Array(n); let o = 0; await pass(n, (p) => { b.set(p, o); o += p.length; }); return b; }, str = (h, a, n) => { let e = a; while (e < a + n && h[e]) e++; return td.decode(h.subarray(a, e)); }; let long = null, link = null;
  for (;;) { while (buf.length < 512) if (!await more()) return total; const h = (await take(512)).slice(); if (!h[0]) return total; const num = (a, n) => (h[a] & 128 ? h.subarray(a + 1, a + n).reduce((x, y) => x * 256 + y, 0) : parseInt(str(h, a, n), 8) || 0);
    let size = num(124, 12); const t = h[156] ? String.fromCharCode(h[156]) : '0', pad = (n) => -n & 511;
    if (t === 'L' || t === 'K' || t === 'x' || t === 'g') { const b = td.decode(await all(size)); await pass(pad(size)); if (t === 'L') long = b.replace(/\0+$/, ''); else if (t === 'K') link = b.replace(/\0+$/, ''); else if (t === 'x') for (const m of b.matchAll(/\d+ ([^=\n]+)=([^\n]*)\n/g)) { if (m[1] === 'path') long = m[2]; if (m[1] === 'linkpath') link = m[2]; } continue; }
    const pre = str(h, 257, 5) === 'ustar' ? str(h, 345, 155) : '', e = { name: long ?? (pre ? pre + '/' : '') + str(h, 0, 100), link: link ?? str(h, 157, 100), type: t, mode: num(100, 8) & 0o7777, mtime: num(136, 12), size }; long = link = null; let did = false;
    await f(e, { stream: async (out) => { did = true; await pass(size, out); }, all: () => { did = true; return all(size); } }); if (!did) await pass(size); await pass(pad(size)); }
}

export async function packagesBackend({ list = {}, base = '/', folder = 'packages', convert = false }) {
  let dir = await navigator.storage.getDirectory(); for (const x of ['.penguin', ...folder.split('/').filter(Boolean)]) dir = await dir.getDirectoryHandle(x, { create: true });
  const stats = { installed: 0, opened: 0, bytes: 0, reads: 0, ms: {} }, names = new Map(Object.entries(list)); let ino = 2; const { toBlock } = convert ? await import('./host/dist/to-block.js') : {};
  const mk = (mode, more) => ({ a: { ino: ino++, mode, size: 0, nlink: 1, uid: 0, gid: 0, atime: T0, mtime: T0, ctime: T0 }, kids: (mode & 0o170000) === 0o040000 ? new Map() : null, arr: null, ...more });
  const root = mk(0o040755); root.a.ino = 1;
  const add = (d, n, f) => { f.up = d; d.kids.set(n, f); d.arr = null; if (f.kids) d.a.nlink++; };
  for (const n of names.keys()) add(root, n, mk(0o040755, { pkg: n }));
  const sah = async (h) => { for (const t0 = Date.now(); ;) { try { return await h.createSyncAccessHandle({ mode: 'read-only' }); } catch (e) { if (Date.now() - t0 > 5000) throw e; await new Promise((r) => setTimeout(r, 20)); } } };
  const file = async (n, create) => dir.getFileHandle(n, { create });

  async function install(n, url) {   // index: [path, type, mode, mtime, size, offset | link target]
    const r = await fetch(new URL(url, new URL(base, location.href))); if (!r.ok) throw fsError(r.status === 404 ? 'ENOENT' : 'EIO', url + ': ' + r.status); const h = await file(n + '.data', true), w = await h.createSyncAccessHandle(), index = []; let at = 0; const out = (p) => { if (w.write(p, { at }) !== p.length) throw fsError('ENOSPC'); at += p.length; };
    try { w.truncate(0); await untar(r.body.pipeThrough(new DecompressionStream('gzip')), async (e, data) => { const p = e.name.split('/').filter((x) => x && x !== '.').join('/'); if (!p) return; const start = at;
      if (e.type === '5') index.push([p, 'd', e.mode, e.mtime]); else if (e.type === '2') index.push([p, 'l', 0o777, e.mtime, 0, e.link]); else if (e.type === '1') index.push([p, 'h', 0, 0, 0, e.link.split('/').filter((x) => x && x !== '.').join('/')]);
      else if (e.type === '0' || e.type === '7') { if (toBlock && /\.so$/.test(p)) out(toBlock(await data.all())); else await data.stream(out); index.push([p, 'f', e.mode, e.mtime, at - start, start]); } }); w.flush(); } finally { w.close(); }
    // the index is written last: without it the package counts as not there
    const ih = await file(n + '.index', true), iw = await ih.createSyncAccessHandle(), b = new TextEncoder().encode(JSON.stringify({ fmt: FMT, url, convert: !!convert, index })); iw.truncate(0); iw.write(b, { at: 0 }); iw.flush(); iw.close(); stats.installed++; return index;
  }
  async function bring(d) { const t = performance.now(), n = d.pkg, url = names.get(n); let index = null;
    try { const j = JSON.parse(await (await (await file(n + '.index')).getFile()).text()); if (j.fmt === FMT && j.url === url && j.convert === !!convert) index = j.index; } catch {}
    if (!index) index = await install(n, url); const data = await sah(await file(n + '.data')), at = (p) => { let x = d; if (p) for (const c of p.split('/')) { let y = x.kids.get(c); if (!y) { y = mk(0o040755, {}); add(x, c, y); } x = y; } return x; };
    for (const [p, t2, mode, mtime, size, where] of index) { const i = p.lastIndexOf('/'), up = at(i < 0 ? '' : p.slice(0, i)), name = p.slice(i + 1), time = [mtime, 0];
      if (t2 === 'h') { const o = at(where); o.a.nlink++; up.kids.set(name, o); continue; } let f = t2 === 'd' ? up.kids.get(name) : null; if (!f) { f = mk((t2 === 'd' ? 0o040000 : t2 === 'l' ? 0o120000 : 0o100000) | (mode || 0o644), t2 === 'f' ? { data, at: where } : t2 === 'l' ? { target: where } : {}); add(up, name, f); }
      f.a.mtime = f.a.ctime = f.a.atime = time; f.a.size = t2 === 'l' ? new TextEncoder().encode(where).length : size || 0; }
    d.ready = null; d.pkg = null; stats.opened++; stats.ms[n] = Math.round(performance.now() - t); }
  // a package that could not be fetched is asked for again the next time
  const need = (d) => (d.pkg ? (d.ready ||= bring(d).catch((e) => { d.ready = null; console.error('[packages] ' + d.pkg + ': ' + e); throw e.errno ? e : fsError('EIO'); })) : null), then = (p, f) => (p ? p.then(f) : f());
  let shared = true;
  return { root, stats, valid: { entry: 1e6, attr: 1e6, missing: 1e6 }, missingFor: (d) => (d === root ? 0 : 1e6),
    attr: (f) => f.a, kind: (f) => f.a, lookup: (d, n) => then(need(d), () => d.kids?.get(n) || null), list: (d) => then(need(d), () => (d.arr ||= [...d.kids].map(([name, node], i) => ({ name, node, cookie: i + 3 })))), readlink: (f) => f.target,
    read: (f, off, segs) => { let n = 0; stats.reads++; for (const p0 of segs) { const p = p0.subarray(0, Math.max(0, Math.min(p0.length, f.a.size - off - n))); if (!p.length) break; let k; if (shared) try { k = f.data.read(p, { at: f.at + off + n }); } catch (e) { if (e.name !== 'TypeError') throw e; shared = false; } if (!shared) { const t = new Uint8Array(p.length); k = f.data.read(t, { at: f.at + off + n }); p.set(t); } n += k; stats.bytes += k; if (k < p0.length) break; } return n; },
    call: (what, n, url) => { if (what === 'add' && !names.has(n)) { names.set(n, url); add(root, n, mk(0o040755, { pkg: n })); root.a.mtime = root.a.ctime = [Math.floor(Date.now() / 1000), 0]; return true; } return false; } };
}
