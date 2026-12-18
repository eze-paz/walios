// A disk for Linux in one OPFS file, formatted as ext4 the first time:  storage({ kind: 'disk', file: 'penguin.disk', gb: 16 })
//   then in Linux:  mount -t ext4 /dev/vda /mnt
// Every file operation stays inside Linux, so it is much faster than one OPFS file per file, and ext4 has everything Linux has.
// The page cannot see the files by name. The OPFS file grows as the disk fills (256 KB at a time) and does not shrink; space of deleted files is used again.
import { blockDevice } from './host/dist/virtio/block.js';
const CL = 256 << 10, HEAD = 4096, BS = 4096;

export async function diskDevice({ file = 'penguin.disk', gb = 16, label = 'penguin' }) {
  let d = await navigator.storage.getDirectory(); const p = file.split('/'), n = p.pop(); for (const x of p) d = await d.getDirectoryHandle(x, { create: true });
  const h = await d.getFileHandle(n, { create: true }); let s; for (const t0 = Date.now(); ;) { try { s = await h.createSyncAccessHandle(); break; } catch (e) { if (Date.now() - t0 > 5000) throw e; await new Promise((r) => setTimeout(r, 20)); } }
  return blockDevice(await openDisk(s, { gb, label }));
}

/** The disk over anything with read(u8, {at}), write(u8, {at}), getSize(), truncate(n), flush(), close() (an OPFS sync access handle). */
export async function openDisk(s, { gb = 16, label = 'penguin' } = {}) {
  const head = new Uint8Array(HEAD), hv = new DataView(head.buffer); let shared = true, tmp = null;
  const io = (write, p, at) => { if (shared) try { return write ? s.write(p, { at }) : s.read(p, { at }); } catch (e) { if (e.name !== 'TypeError') throw e; shared = false; } if (!tmp || tmp.length < p.length) tmp = new Uint8Array(Math.max(p.length, 1 << 20)); const t = tmp.subarray(0, p.length); if (write) { t.set(p); return s.write(t, { at }); } const k = s.read(t, { at }); p.set(t.subarray(0, k)); return k; };
  const fresh = s.getSize() < HEAD || (s.read(head, { at: 0 }), hv.getUint32(0, true) !== 0x4b534450);
  const capacity = fresh ? Math.min(gb, 128) * 2 ** 30 : hv.getUint32(8, true) * 2 ** 20, map = new Uint32Array(capacity / CL), base = HEAD + Math.ceil(map.byteLength / 4096) * 4096;
  if (!fresh) s.read(new Uint8Array(map.buffer), { at: HEAD }); else { s.truncate(0); s.write(new Uint8Array(map.buffer), { at: HEAD }); }
  let used = 0; for (const c of map) if (c > used) used = c;
  // calls f(piece, place in the OPFS file or -1) for every part of a request that lies in one cluster
  const parts = (off, arrays, f) => { let n = 0; for (const a of arrays) for (let o = 0; o < a.length;) { const c = Math.floor(off / CL), q = off % CL, k = Math.min(CL - q, a.length - o); if (f(a.subarray(o, o + k), c, q) !== k) return n; o += k; off += k; n += k; } return n; };
  const place = (c) => base + (c - 1) * CL;
  const readv = (off, arrays) => parts(off, arrays, (p, c, q) => { if (!map[c]) { p.fill(0); return p.length; } const k = io(false, p, place(map[c]) + q); if (k < p.length) p.fill(0, k); return p.length; });
  const writev = (off, arrays) => parts(off, arrays, (p, c, q) => { const is = map[c] || used + 1; let k; try { k = io(true, p, place(is) + q); } catch { return 0; } if (k !== p.length) return k;
    if (!map[c]) { map[c] = used = is; s.write(new Uint8Array(map.buffer.slice(c * 4, c * 4 + 4)), { at: HEAD + c * 4 }); } return k; });
  const st = { capacity, fresh, read: (o, t) => readv(o, [t]), write: (o, t) => writev(o, [t]), readv, writev, flush: () => s.flush(), close: () => { s.flush(); s.close(); } };
  if (fresh) { mkext4(capacity, (o, b) => { if (st.write(o, b) !== b.length) throw Object.assign(new Error('no room for the disk'), { name: 'QuotaExceededError' }); }, label); hv.setUint32(0, 0x4b534450, true); hv.setUint32(4, 1, true); hv.setUint32(8, capacity / 2 ** 20, true); s.flush(); s.write(head, { at: 0 }); s.flush(); }
  return st;
}

/** An empty ext4: 4 KB blocks, all tables at the front (flex_bg), a 32 MB journal, no copies of the superblock. Only parts that are not zero are written. */
export function mkext4(size, put, label = '') {
  const BPG = 32768, IPG = 8192, ITB = IPG * 256 / BS, blocks = Math.floor(size / BS), G = Math.ceil(blocks / BPG), gdt = Math.ceil(G * 32 / BS), bb = 1 + gdt, ib = bb + G, it = ib + G, root = it + G * ITB, lost = root + 1, JN = 8192, jr = lost + 1, end = jr + JN, t = Math.floor(Date.now() / 1000);
  if (blocks % BPG) throw new Error('size must be whole groups of 128 MB'); const uuid = crypto.getRandomValues(new Uint8Array(16)), seed = crypto.getRandomValues(new Uint8Array(16));
  const V = (n) => { const b = new Uint8Array(n); return [b, new DataView(b.buffer)]; }, [sb, s] = V(BS), o = 1024, u32 = (a, v) => s.setUint32(o + a, v, true), u16 = (a, v) => s.setUint16(o + a, v, true);
  u32(0, G * IPG); u32(4, blocks); u32(12, blocks - end); u32(16, G * IPG - 11); u32(24, 2); u32(28, 2); u32(32, BPG); u32(36, BPG); u32(40, IPG); u32(48, t); u16(54, 0xffff); u16(56, 0xef53); u16(58, 1); u16(60, 1); u32(64, t); u32(76, 1); u32(84, 11); u16(88, 256);
  u32(92, 4 | 8 | 0x20 | 0x200); u32(96, 2 | 0x40 | 0x200); u32(100, 1 | 2 | 8 | 0x20 | 0x40); sb.set(uuid, o + 104); sb.set(new TextEncoder().encode(label).subarray(0, 16), o + 120); u32(224, 8); sb.set(seed, o + 236); sb[o + 252] = 1; u32(264, t); u16(348, 32); u16(350, 32); u32(352, 1); sb[o + 372] = Math.ceil(Math.log2(Math.max(2, G))); put(0, sb);
  const [gd, g] = V(gdt * BS); for (let i = 0; i < G; i++) { const a = i * 32, full = Math.min(BPG, Math.max(0, end - i * BPG)); g.setUint32(a, bb + i, true); g.setUint32(a + 4, ib + i, true); g.setUint32(a + 8, it + i * ITB, true); g.setUint16(a + 12, BPG - full, true); g.setUint16(a + 14, IPG - (i ? 0 : 11), true); g.setUint16(a + 16, i ? 0 : 2, true);
    const bm = new Uint8Array(BS); bm.fill(255, 0, full >> 3); if (full & 7) bm[full >> 3] = (1 << (full & 7)) - 1; put((bb + i) * BS, bm); const im = new Uint8Array(BS).fill(255, IPG / 8); if (!i) { im[0] = 255; im[1] = 7; } put((ib + i) * BS, im); } put(BS, gd);
  const [ino, v] = V(BS), inode = (n, mode, sz, links, first, len) => { const a = (n - 1) * 256; v.setUint16(a, mode, true); v.setUint32(a + 4, sz, true); for (const k of [8, 12, 16]) v.setUint32(a + k, t, true); v.setUint16(a + 26, links, true); v.setUint32(a + 28, len * 8, true); v.setUint32(a + 32, 0x80000, true);
    v.setUint16(a + 40, 0xf30a, true); v.setUint16(a + 42, 1, true); v.setUint16(a + 44, 4, true); v.setUint32(a + 52, 0, true); v.setUint16(a + 56, len, true); v.setUint32(a + 60, first, true); v.setUint16(a + 128, 32, true); };
  inode(2, 0o40755, BS, 3, root, 1); inode(8, 0o100600, JN * BS, 1, jr, JN); inode(11, 0o40700, BS, 2, lost, 1); put(it * BS, ino);
  const dir = (at, l) => { const [b, w] = V(BS); let p = 0; l.forEach(([i, name], k) => { const len = k === l.length - 1 ? BS - p : (8 + name.length + 3) & ~3; w.setUint32(p, i, true); w.setUint16(p + 4, len, true); b[p + 6] = name.length; b[p + 7] = 2; b.set(new TextEncoder().encode(name), p + 8); p += len; }); put(at * BS, b); };
  dir(root, [[2, '.'], [2, '..'], [11, 'lost+found']]); dir(lost, [[11, '.'], [2, '..']]);
  const [j, w] = V(BS); [0xc03b3998, 4, 0, BS, JN, 1, 1, 0].forEach((x, i) => w.setUint32(i * 4, x)); j.set(uuid, 48); w.setUint32(64, 1); put(jr * BS, j);
}
