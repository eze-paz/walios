// erofs.mjs (pg-mem-opt5): writes an uncompressed EROFS image (Linux's read-only file system, fs/erofs) from rootfs.mjs-style entries,
// to be read by the kernel through a virtio block device: files then cost the kernel memory only when read, and Linux can drop them again
// (in the initramfs every file stays in RAM for good, at least a 64 KB page each). No compression, no xattrs: 4 KB blocks, 32-byte
// compact inodes, every file's data in whole blocks of its own (EROFS_INODE_FLAT_PLAIN), directories as sorted blocks of dirents.
//   erofsImage(entries, file) -> { size, files, dirs, links }   entries: { path, dir } | { path, data, mode } | { path, link } | { path, same }
// Hard links: entries that share one data object (tar hard links in rootfs.mjs's untarAll) or name another with `same` are one inode.
import fs from 'node:fs';
const BLK = 4096, SB = 1024, MAGIC = 0xe0f5e1e2, FT = { reg: 1, dir: 2, lnk: 7 }, S = { reg: 0o100000, dir: 0o040000, lnk: 0o120000 };

export function erofsImage(entries, file) {
  // the tree: later entries win, parent folders are made as needed (as rootfs.mjs's tree())
  const root = { kind: 'dir', mode: 0o755, kids: new Map() }, byPath = new Map([['', root]]);
  const dirOf = (p) => { let d = root, cur = ''; for (const x of p.split('/').filter(Boolean)) { cur = cur ? cur + '/' + x : x; let n = d.kids.get(x);
    if (!n || n.kind !== 'dir') { n = { kind: 'dir', mode: 0o755, kids: new Map() }; d.kids.set(x, n); byPath.set(cur, n); } d = n; } return d; };
  const byData = new Map();
  for (const e of entries) { const parts = e.path.split('/').filter(Boolean); if (!parts.length) continue; const name = parts.pop(), d = dirOf(parts.join('/')), p = [...parts, name].join('/');
    let n;
    if (e.dir) { n = d.kids.get(name); if (n && n.kind === 'dir') { if (e.mode) n.mode = e.mode; continue; } n = { kind: 'dir', mode: e.mode || 0o755, kids: new Map() }; }
    else if (e.link !== undefined) n = { kind: 'lnk', mode: 0o777, data: Buffer.from(e.link) };
    else if (e.same) { n = byPath.get(e.same.replace(/^\//, '')); if (!n) continue; }
    else if (e.data !== undefined) { const data = typeof e.data === 'string' ? Buffer.from(e.data) : e.data; n = byData.get(data); if (!n) { n = { kind: 'reg', mode: e.mode || 0o755, data }; if (data.length) byData.set(data, n); } }
    else continue;   // device nodes and the like: not here
    d.kids.set(name, n); byPath.set(p, n); }

  // inodes: each node once, the root first (its nid must fit 16 bits); nid = byte offset / 32 from block 0 (meta_blkaddr 0)
  const nodes = [], seen = new Set(), walk = (n, parent) => { if (!seen.has(n)) { seen.add(n); n.parent = parent; n.nlink = 0; nodes.push(n); } n.nlink++; if (n.kind === 'dir' && n.parent === parent) for (const k of n.kids.values()) walk(k, n); };
  walk(root, root);
  const inodeStart = Math.ceil((SB + 128) / 32) * 32; nodes.forEach((n, i) => { n.nid = inodeStart / 32 + i; n.ino = i + 1; });
  // directories: entries sorted by name (bytes), '.' and '..' included, packed into blocks
  for (const n of nodes) if (n.kind === 'dir') { n.nlink = 2 + [...n.kids.values()].filter((k) => k.kind === 'dir' && k.parent === n).length;
    const ents = [['.', n], ['..', n.parent], ...n.kids].map(([name, k]) => ({ name: Buffer.from(name), k })).sort((a, b) => Buffer.compare(a.name, b.name));
    const blocks = []; let cur = [], used = 0;
    for (const e of ents) { if (12 * (cur.length + 1) + used + e.name.length > BLK) { blocks.push(cur); cur = []; used = 0; } cur.push(e); used += e.name.length; }
    if (cur.length) blocks.push(cur);
    n.data = Buffer.alloc(blocks.length * BLK);
    blocks.forEach((b, bi) => { const o = bi * BLK; let off = 12 * b.length;
      b.forEach((e, i) => { const p = o + 12 * i; n.data.writeBigUInt64LE(BigInt(e.k.nid), p); n.data.writeUInt16LE(off, p + 8); n.data[p + 10] = FT[e.k.kind]; e.name.copy(n.data, o + off); off += e.name.length; }); }); }
  // data blocks after the inodes
  let blk = Math.ceil((inodeStart + nodes.length * 32) / BLK);
  for (const n of nodes) { const len = n.data ? n.data.length : 0; n.start = len ? blk : 0; blk += Math.ceil(len / BLK); }
  const fd = fs.openSync(file, 'w');
  try {
    const head = Buffer.alloc(Math.ceil((inodeStart + nodes.length * 32) / BLK) * BLK);
    // superblock
    head.writeUInt32LE(MAGIC, SB); head[SB + 12] = 12; head.writeUInt16LE(nodes[0].nid, SB + 14); head.writeBigUInt64LE(BigInt(nodes.length), SB + 16);
    head.writeUInt32LE(blk, SB + 36); head.write('penguin-ro', SB + 64); head[SB + 90] = 12;
    // compact inodes: i_format 0 (compact, flat plain), mode, nlink, size, startblk, ino
    nodes.forEach((n, i) => { const p = inodeStart + i * 32; head.writeUInt16LE((S[n.kind] | (n.mode & 0o7777)) & 0xffff, p + 4); head.writeUInt16LE(Math.min(n.nlink, 65535), p + 6);
      head.writeUInt32LE(n.data ? n.data.length : 0, p + 8); head.writeUInt32LE(n.start, p + 16); head.writeUInt32LE(n.ino, p + 20); });
    fs.writeSync(fd, head, 0, head.length, 0);
    for (const n of nodes) if (n.data && n.data.length) fs.writeSync(fd, n.data, 0, n.data.length, n.start * BLK);
    fs.ftruncateSync(fd, blk * BLK);
  } finally { fs.closeSync(fd); }
  return { size: blk * BLK, files: nodes.filter((n) => n.kind === 'reg').length, dirs: nodes.filter((n) => n.kind === 'dir').length, links: nodes.filter((n) => n.kind === 'lnk').length };
}
