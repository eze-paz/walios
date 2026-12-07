// MemoryProvider — the reference implementation of the walios-vfs contract.
// Correctness reference first, speed second: sparse chunked files (so huge
// offsets are cheap), single-map entry replacement (rename is atomic by
// construction), typed directory entries. Every future provider (OPFS, PC,
// cloud-backed) must produce the same observable behaviour as this.
import { E, VfsError, fail, RDONLY, WRONLY, RDWR, CREAT, EXCL, TRUNC, APPEND, ACCESS_MASK } from './protocol.mjs';

const CHUNK = 65536;

class FileNode {
  constructor() { this.type = 'file'; this.size = 0; this.chunks = new Map(); this.mtime = Date.now(); }
  readAt(offset, length) {
    if (offset < 0 || length < 0) fail(E.EINVAL, 'bad offset/length');
    const end = Math.min(offset + length, this.size);
    if (offset >= end) return new Uint8Array(0);
    const out = new Uint8Array(end - offset);
    for (let i = offset; i < end;) {
      const ci = Math.floor(i / CHUNK), co = i % CHUNK;
      const n = Math.min(CHUNK - co, end - i);
      const c = this.chunks.get(ci);
      if (c) out.set(c.subarray(co, co + n), i - offset);   // missing chunk reads as zeros (sparse)
      i += n;
    }
    return out;
  }
  writeAt(offset, bytes) {
    if (offset < 0) fail(E.EINVAL, 'bad offset');
    for (let i = 0; i < bytes.length;) {
      const at = offset + i, ci = Math.floor(at / CHUNK), co = at % CHUNK;
      const n = Math.min(CHUNK - co, bytes.length - i);
      let c = this.chunks.get(ci);
      if (!c) { c = new Uint8Array(CHUNK); this.chunks.set(ci, c); }
      c.set(bytes.subarray(i, i + n), co);
      i += n;
    }
    if (offset + bytes.length > this.size) this.size = offset + bytes.length;
    this.mtime = Date.now();
  }
  truncate(size) {
    if (size < 0) fail(E.EINVAL, 'bad size');
    if (size < this.size) {
      for (const ci of [...this.chunks.keys()]) {
        const start = ci * CHUNK;
        if (start >= size) this.chunks.delete(ci);
        else if (start + CHUNK > size) this.chunks.get(ci).fill(0, size - start);
      }
    }
    this.size = size; this.mtime = Date.now();
  }
}

class DirNode {
  constructor() { this.type = 'dir'; this.children = new Map(); this.mtime = Date.now(); }
}

export class MemoryProvider {
  constructor() { this.root = new DirNode(); this.fds = new Map(); this.nextFd = 1; }
  capabilities() {
    return { rangeIO: true, atomicRename: true, exclusiveCreate: true, locks: true,
             symlinks: false, fsync: true, largeOffsets: true, sparse: true };
  }

  // ---- path helpers -------------------------------------------------------
  #split(p) {
    const parts = String(p || '').split('/').filter((s) => s.length && s !== '.');
    if (parts.some((s) => s === '/' )) fail(E.EINVAL, 'bad path');
    return parts;
  }
  #walk(parts) {   // -> node (throws ENOENT/ENOTDIR)
    let n = this.root;
    for (const s of parts) {
      if (n.type !== 'dir') fail(E.ENOTDIR, 'not a directory: ' + s);
      const next = n.children.get(s);
      if (!next) fail(E.ENOENT, 'no such entry: ' + s);
      n = next;
    }
    return n;
  }
  #parentOf(parts) {   // -> { dir, name } of the ENTRY (dir may be missing → ENOENT)
    if (!parts.length) fail(E.EINVAL, 'path is the root');
    const dir = this.#walk(parts.slice(0, -1));
    if (dir.type !== 'dir') fail(E.ENOTDIR, 'parent is not a directory');
    return { dir, name: parts[parts.length - 1] };
  }
  #resolve(p) { return this.#walk(this.#split(p)); }

  // ---- files --------------------------------------------------------------
  open(path, flags) {
    flags = flags | 0;
    const parts = this.#split(path);
    const access = flags & ACCESS_MASK;
    if (access === 0) fail(E.EINVAL, 'no access mode');
    let node = null;
    try { node = this.#walk(parts); } catch (e) { if (!(e instanceof VfsError) || e.errno !== E.ENOENT) throw e; }
    if (node && node.type === 'dir' && access !== RDONLY) fail(E.EISDIR, 'is a directory');
    if (!node) {
      if (!(flags & CREAT)) fail(E.ENOENT, 'no such file: ' + path);
      const { dir, name } = this.#parentOf(parts);
      if (dir.children.has(name)) fail(E.EEXIST, 'exists');   // raced: never silently open the winner
      node = new FileNode(); dir.children.set(name, node); dir.mtime = Date.now();
    } else if (flags & CREAT && flags & EXCL) {
      fail(E.EEXIST, 'exclusive create on existing file: ' + path);
    }
    if (node.type === 'file' && flags & TRUNC) node.truncate(0);
    const fd = this.nextFd++;
    this.fds.set(fd, { node, access, append: !!(flags & APPEND) });
    return fd;
  }
  close(fd) { if (!this.fds.delete(fd)) fail(E.EBADF, 'bad fd'); }
  #fd(fd, wantWrite) {
    const h = this.fds.get(fd);
    if (!h) fail(E.EBADF, 'bad fd');
    if (wantWrite && h.access === RDONLY) fail(E.EBADF, 'fd not open for writing');
    if (!wantWrite && h.access === WRONLY) fail(E.EBADF, 'fd not open for reading');
    if (h.node.type === 'dir') fail(E.EISDIR, 'is a directory');
    return h;
  }
  read(fd, offset, length) { return this.#fd(fd, false).node.readAt(offset, length); }
  write(fd, offset, bytes) {
    const h = this.#fd(fd, true);
    const at = h.append ? h.node.size : offset;
    h.node.writeAt(at, bytes);
    return bytes.length;
  }
  ftruncate(fd, size) { this.#fd(fd, true).node.truncate(size); }
  fsync(fd) { this.#fd(fd, true); return true; }   // memory: durability is trivially immediate

  // ---- entries ------------------------------------------------------------
  stat(path) {
    const n = this.#resolve(path);
    return n.type === 'dir' ? { type: 'dir', size: 0, mtime: n.mtime }
                            : { type: 'file', size: n.size, mtime: n.mtime };
  }
  readdir(path) {
    const n = this.#resolve(path);
    if (n.type !== 'dir') fail(E.ENOTDIR, 'not a directory');
    return [...n.children.keys()].sort();
  }
  mkdir(path) {
    const { dir, name } = this.#parentOf(this.#split(path));
    if (dir.children.has(name)) fail(E.EEXIST, 'exists');
    dir.children.set(name, new DirNode()); dir.mtime = Date.now();
  }
  rmdir(path) {
    const parts = this.#split(path);
    if (!parts.length) fail(E.EINVAL, 'cannot rmdir the root');
    const { dir, name } = this.#parentOf(parts);
    const n = dir.children.get(name);
    if (!n) fail(E.ENOENT, 'no such directory');
    if (n.type !== 'dir') fail(E.ENOTDIR, 'not a directory');
    if (n.children.size) fail(E.ENOTEMPTY, 'directory not empty');
    dir.children.delete(name); dir.mtime = Date.now();
  }
  unlink(path) {
    const { dir, name } = this.#parentOf(this.#split(path));
    const n = dir.children.get(name);
    if (!n) fail(E.ENOENT, 'no such file');
    if (n.type === 'dir') fail(E.EISDIR, 'is a directory');
    dir.children.delete(name); dir.mtime = Date.now();
  }

  // ---- rename: ATOMIC replace, the invariant Git's ref/index publication
  // depends on. One map operation installs the successor; there is no state in
  // which the destination is half-old-half-new.
  rename(oldPath, newPath) {
    const from = this.#parentOf(this.#split(oldPath));
    const node = from.dir.children.get(from.name);
    if (!node) fail(E.ENOENT, 'no such file: ' + oldPath);
    const toParts = this.#split(newPath);
    const fromParts = this.#split(oldPath);
    if (toParts.length > fromParts.length && fromParts.every((s, i) => s === toParts[i])) {
      fail(E.EINVAL, 'destination inside the source');   // would detach the subtree into a cycle
    }
    const to = this.#parentOf(toParts);
    const existing = to.dir.children.get(to.name);
    if (existing === node) return;                     // POSIX: a name onto itself is a no-op
    if (existing) {
      if (node.type === 'dir') {
        if (existing.type !== 'dir') fail(E.ENOTDIR, 'directory over a file');
        if (existing.children.size) fail(E.ENOTEMPTY, 'destination not empty');
      } else if (existing.type === 'dir') fail(E.EISDIR, 'file over a directory');
    }
    // same-directory self-rename is a no-op; otherwise move the subtree in one set()
    if (!(from.dir === to.dir && from.name === to.name)) {
      to.dir.children.set(to.name, node);
      from.dir.children.delete(from.name);
      to.dir.mtime = from.dir.mtime = Date.now();
    }
  }
}
