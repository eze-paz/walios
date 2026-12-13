// opfs-adapter.mjs — walios-vfs provider backed by the REAL walios OPFS bridge
// (kernel/opfs-worker.js), driven over its SharedArrayBuffer protocol, as the kernel
// drives it. This is the conformance target that matters: the filesystem Walios
// actually runs on. Run it with tests/vfs/opfs-conformance.html (served over http
// with COOP/COEP, for SharedArrayBuffer; OPFS needs a secure context -- localhost counts).
//
// The adapter supplies the POSIX discipline the kernel (wali-worker.js) normally
// owns — access-mode fd checks, append offsets, type-checked errno mapping —
// because the bridge speaks raw storage ops and its catch-all errno mapping is
// coarse by design (the kernel refines it). Two bridge contracts shape the fd
// table: errnos arrive NEGATIVE (the protocol convention), and the bridge holds
// ONE handle per path per channel (the kernel never double-opens; its OPEN
// self-heal reclaims leaked ids) — so adapter fds refcount one shared bridge
// handle per path, which is also what makes two fds see one file's live view.
// The file SIZE lives on that shared handle too: a per-fd copy goes stale the
// moment another fd writes, and an append would then land mid-file.
// Directory renames are recursive copy+delete, exactly the kernel's own mv
// fallback (the bridge answers XDEV for dirs by contract; FILE renames stay
// atomic via handle.move).
import { E, VfsError, RDONLY, WRONLY, CREAT, EXCL, TRUNC, APPEND } from './protocol.mjs';

const OP = { READDIR: 1, OPEN: 2, READ: 3, WRITE: 4, TRUNC: 5, CLOSE: 6, UNLINK: 7, MKDIR: 8, RMDIR: 9, RENAME: 10, RELEASE: 11, FSYNC: 13, RENAMEDIR: 15 };
const te = (s) => new TextEncoder().encode(s);
const td = new TextDecoder();
// '/a//b/./c/' -> '/a/b/c' (the one spelling used for keys AND sent to the bridge)
const norm = (p) => '/' + String(p || '').split('/').filter((s) => s && s !== '.').join('/');
// The bridge's data window (the kernel uses 1 MB; bigger reads and writes are split, see call).
const SAB_DATA = 16 << 20;
const hi32 = (v) => (typeof v === 'number' && v >= 2147483648) ? Math.floor(v / 4294967296) : 0;

export class OpfsProvider {
  // opts.noMove: behave like a browser without handle.move() (tests the copy fallbacks).
  // opts.scope: reuse an OPFS scope (a second bridge over the same files, e.g. crash recovery).
  constructor(workerUrl = 'opfs-worker.js', opts = {}) {
    this.fds = new Map();          // adapter fd -> { h, access, append }
    this.paths = new Map();        // normalized path -> h = { id, refs, size, key } (ONE bridge handle per path)
    this.opening = new Map();      // normalized path -> in-flight bridge OPEN (two opens never both reach the bridge)
    this.nextFd = 1;
    this.disposed = false;
    this.notes = [];
    this._scope = opts.scope || ('vfs-conf-' + Date.now().toString(36) + '-' + (OpfsProvider._n = (OpfsProvider._n || 0) + 1));
    this.worker = new Worker(workerUrl);
    // ctl (Int32 x8): [0] request seq, [1] reply seq, [2] op (reply: aux high word), [3..5] a0..a2,
    // [6] result, [7] a1 high word (reply: aux); the data window follows at byte 32.
    this.sab = new SharedArrayBuffer(32 + SAB_DATA);
    this.ctl = new Int32Array(this.sab, 0, 8);
    this.bdata = new Uint8Array(this.sab, 32);
    this.chain = Promise.resolve();   // one request at a time, in order (the bridge serves one)
    this.ready = new Promise((res, rej) => {
      const fail = (why) => rej(new Error('bridge init failed: ' + why));
      const timer = setTimeout(() => fail('timeout'), 10000);
      this.worker.onmessage = (ev) => {
        const m = ev.data || {};
        if (m.t === 'note') { this.notes.push(m.msg); return; }   // the bridge's one-line notices
        if (m.ready === undefined) return fail(JSON.stringify(m).slice(0, 200));
        clearTimeout(timer);
        res(m);
      };
    });
    if (opts.noMove) this.worker.postMessage({ t: 'debug-nomove', on: true });   // before 'sab': no op can precede it
    this.worker.postMessage({ t: 'sab', sab: this.sab, subdir: this._scope, scope: this._scope, ch: 0 });
  }

  // One bridge request. A read or write bigger than the data window goes as several, in order.
  async call(op, a0, a1, a2, bytes) {
    const max = this.bdata.length;
    if (op === OP.READ && a2 > max) {
      const parts = []; let got = 0, last = null;
      while (got < a2) {
        const want = Math.min(max, a2 - got);
        last = await this.call1(op, a0, a1 + got, want, null);
        if (last.res > 0) { parts.push(last.data); got += last.res; }
        if (last.res < want) break;
      }
      const data = new Uint8Array(got); let o = 0; for (const p of parts) { data.set(p, o); o += p.length; }
      return { res: got, aux: last ? last.aux : 0, data };
    }
    if (op === OP.WRITE && bytes && bytes.length > max) {
      let done = 0, last = null;
      while (done < bytes.length) {
        const n = Math.min(max, bytes.length - done);
        last = await this.call1(op, a0, a1 + done, n, bytes.subarray(done, done + n));
        if (last.res <= 0) break;
        done += last.res;
      }
      return { res: done, aux: last ? last.aux : 0, data: new Uint8Array(0) };
    }
    return this.call1(op, a0, a1, a2, bytes);
  }
  call1(op, a0, a1, a2, bytes) {
    const run = async () => {
      if (this.disposed) throw new VfsError(E.EBADF, 'provider disposed');
      const ctl = this.ctl;
      if (bytes) this.bdata.set(bytes, 0);
      ctl[2] = op; ctl[3] = a0 | 0; ctl[4] = a1 | 0; ctl[5] = a2 | 0; ctl[7] = hi32(a1);   // offset high word
      const prev = Atomics.load(ctl, 1);
      Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);
      while (Atomics.load(ctl, 1) === prev) {
        if (this.disposed) throw new VfsError(E.EBADF, 'provider disposed');
        if (typeof Atomics.waitAsync === 'function') { const w = Atomics.waitAsync(ctl, 1, prev, 1000); if (w.async) await w.value; }
        else await new Promise((r) => setTimeout(r, 1));
      }
      const res = ctl[6] | 0, aux = ctl[7], auxh = ctl[2];
      if (res < 0) throw new VfsError(res, 'bridge op -> errno ' + (-res));
      // aux carries a size: its high word comes back in ctl[2] (64-bit sizes, see opfs-worker finishNow)
      const n = (op === OP.READ || op === OP.READDIR) && res > 0 ? Math.min(res, this.bdata.length) : 0;
      return { res, aux: auxh ? (aux >>> 0) + auxh * 4294967296 : (aux | 0), data: this.bdata.slice(0, n) };
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }
  callPath(op, path, a1 = 0) { const b = te(path); return this.call(op, b.length, a1, 0, b); }
  fd(fd) { const f = this.fds.get(fd); if (!f) throw new VfsError(E.EBADF, 'bad fd'); return f; }
  // The path stops naming this handle (unlinked, renamed over): its fds keep the handle,
  // a later open of the path gets a fresh one.
  detach(key) { const h = this.paths.get(key); if (h) { this.paths.delete(key); h.key = null; } }

  // Test hook: a raw control message to the bridge ('cloud', 'cloud-index', 'dl-budget', ...).
  async debugPost(m) { await this.ready; this.worker.postMessage(m); }
  // Test hook: make the bridge behave like a browser without handle.move() (copy fallbacks).
  async debugNoMove(on) { await this.ready; this.worker.postMessage({ t: 'debug-nomove', on: !!on }); }

  async capabilities() {
    // largeOffsets: the bridge carries 64-bit offsets and sizes (high words beside the Int32
    // slots) since 2026-11-17; before that it was honestly false (2 GiB ceiling).
    return { rangeIO: true, atomicRename: true, exclusiveCreate: true, locks: true, largeOffsets: true, fsync: true };
  }

  // Shared bridge handle for `key`, opening it at most once even under concurrent open()s.
  async handleFor(key, flags) {
    for (;;) {
      const h = this.paths.get(key);
      if (h) {
        if ((flags & CREAT) && (flags & EXCL)) throw new VfsError(E.EEXIST, 'O_EXCL: we hold the file open, so it exists');
        return h;
      }
      const inflight = this.opening.get(key);
      if (inflight) { await inflight.catch(() => {}); continue; }   // then re-check: it may have failed
      const job = (async () => {
        const a1 = (flags & CREAT ? 1 : 0) | (flags & EXCL ? 2 : 0);
        const r = await this.callPath(OP.OPEN, key, a1);
        const nh = { id: r.res, refs: 0, size: r.aux >= 0 ? r.aux : 0, key };   // OPEN answers aux = size (raw)
        this.paths.set(key, nh);
        return nh;
      })();
      this.opening.set(key, job);
      try { return await job; } finally { if (this.opening.get(key) === job) this.opening.delete(key); }
    }
  }

  async open(path, flags) {
    await this.ready;
    const access = flags & 3;
    if (!access) throw new VfsError(E.EINVAL, 'open: access mode required');
    const h = await this.handleFor(norm(path), flags);
    h.refs++;
    const fd = this.nextFd++;
    this.fds.set(fd, { h, access, append: !!(flags & APPEND) });
    if (flags & TRUNC) { await this.call(OP.TRUNC, h.id, 0, 0, null); h.size = 0; }
    return fd;
  }
  async read(fd, off, n) {
    const f = this.fd(fd);
    if (f.access === WRONLY) throw new VfsError(E.EBADF, 'read on WRONLY fd');
    const r = await this.call(OP.READ, f.h.id, off, n, null);
    return r.data.subarray(0, r.res);
  }
  async write(fd, off, bytes) {
    const f = this.fd(fd);
    if (f.access === RDONLY) throw new VfsError(E.EBADF, 'write on RDONLY fd');
    const at = f.append ? f.h.size : off;       // POSIX append: the offset argument is ignored
    const r = await this.call(OP.WRITE, f.h.id, at, bytes.length, bytes);
    f.h.size = Math.max(f.h.size, at + r.res);
    return r.res;
  }
  async ftruncate(fd, n) {
    const f = this.fd(fd);
    if (f.access === RDONLY) throw new VfsError(E.EBADF, 'ftruncate on RDONLY fd');
    await this.call(OP.TRUNC, f.h.id, n, 0, null);
    f.h.size = n;
  }
  async fsync(fd) {
    const f = this.fd(fd);
    await this.call(OP.FSYNC, f.h.id, 0, 0, null);
  }
  async close(fd) {
    const f = this.fd(fd);
    this.fds.delete(fd);
    const h = f.h;
    if (--h.refs <= 0) {
      if (h.key && this.paths.get(h.key) === h) this.paths.delete(h.key);
      await this.call(OP.CLOSE, h.id, 0, 0, null);
    }
  }

  // 'dir' | 'file' | 'none' — READDIR is the bridge's type oracle (a file where a
  // directory is asked for surfaces as TypeMismatchError -> EEXIST in its catch-all).
  async probe(path) {
    path = norm(path);
    if (this.paths.has(path)) return 'file';   // we hold it open as a file
    try { await this.callPath(OP.READDIR, path); return 'dir'; }
    catch (e) {
      if (e.errno === -17) return 'file';               // TypeMismatch: a FILE where a dir was asked
      if (e.errno !== -2) throw e;
      // READDIR's NotFoundError ALSO fires for an existing file (no cloud index to say
      // otherwise) -- disambiguate with a plain open: a file opens, a directory answers
      // EEXIST (getFileHandle on a dir), only a missing path answers ENOENT again.
      try { const r = await this.callPath(OP.OPEN, path, 0); await this.call(OP.CLOSE, r.res, 0, 0, null); return 'file'; }
      catch (e2) {
        if (e2.errno === -17) return 'dir';
        if (e2.errno === -2) return 'none';
        throw e2;
      }
    }
  }
  async mkdir(path) {
    path = norm(path);
    if (await this.probe(path) !== 'none') throw new VfsError(E.EEXIST);
    await this.callPath(OP.MKDIR, path);
  }
  async rmdir(path) {
    path = norm(path);
    const t = await this.probe(path);
    if (t === 'none') throw new VfsError(E.ENOENT);
    if (t === 'file') throw new VfsError(E.ENOTDIR);
    await this.callPath(OP.RMDIR, path);
  }
  async unlink(path) {
    path = norm(path);
    const t = await this.probe(path);
    if (t === 'none') throw new VfsError(E.ENOENT);
    if (t === 'dir') throw new VfsError(E.EISDIR);
    await this.callPath(OP.UNLINK, path);
    this.detach(path);
  }
  async readdir(path) {
    path = norm(path);
    const t = await this.probe(path);
    if (t === 'none') throw new VfsError(E.ENOENT);
    if (t === 'file') throw new VfsError(E.ENOTDIR);
    const r = await this.callPath(OP.READDIR, path);
    return JSON.parse(td.decode(r.data.subarray(0, r.res))).map((e) => e.n);
  }
  async stat(path) {
    path = norm(path);
    const t = await this.probe(path);
    if (t === 'none') throw new VfsError(E.ENOENT);
    if (t === 'dir') return { type: 'dir' };
    // Held open? Report the shared handle's live size — a second bridge OPEN here would
    // trip the worker's self-heal and reclaim the handle the live fds are using.
    const h = this.paths.get(path);
    if (h) return { type: 'file', size: h.size };
    const r = await this.callPath(OP.OPEN, path, 0);   // RDONLY, no create
    await this.call(OP.CLOSE, r.res, 0, 0, null);
    return { type: 'file', size: r.aux >= 0 ? r.aux : 0 };
  }
  async rename(oldPath, newPath) {
    oldPath = norm(oldPath); newPath = norm(newPath);
    const to = await this.probe(oldPath);
    if (to === 'none') throw new VfsError(E.ENOENT);
    if (oldPath === newPath) return;                   // POSIX: renaming a name onto itself is a no-op
    if (newPath.startsWith(oldPath + '/')) throw new VfsError(E.EINVAL, 'rename: destination inside the source');
    const tn = await this.probe(newPath);
    if (to === 'file' && tn === 'dir') throw new VfsError(E.EISDIR);
    if (to === 'dir' && tn === 'file') throw new VfsError(E.ENOTDIR);
    if (to === 'dir') {
      if (tn === 'dir' && (await this.readdir(newPath)).length) throw new VfsError(E.ENOTEMPTY);
      // The bridge's RENAMEDIR: atomic where the browser has directory move(), otherwise every
      // file moved by handle under a crash-safe journal. EXDEV (cloud-only files inside) ->
      // the kernel's own mv fallback, copy + delete.
      try { await this.callPath(OP.RENAMEDIR, oldPath + '\0' + newPath); }
      catch (e) {
        if (!(e instanceof VfsError) || e.errno !== -18) throw e;
        if (tn === 'dir') await this.rmdir(newPath);
        await this.copyTree(oldPath, newPath);
        await this.rmTree(oldPath);
        return;
      }
      for (const [k, h] of [...this.paths]) {          // open files under the tree follow it
        if (!k.startsWith(oldPath + '/')) continue;
        const nk = newPath + k.slice(oldPath.length);
        this.paths.delete(k); h.key = nk; this.paths.set(nk, h);
      }
      return;
    }
    await this.callPath(OP.RENAME, oldPath + '\0' + newPath);   // atomic (handle.move)
    // The bridge moves its handles with the file; mirror that in the path table.
    this.detach(newPath);
    const h = this.paths.get(oldPath);
    if (h) { this.paths.delete(oldPath); h.key = newPath; this.paths.set(newPath, h); }
  }
  async copyTree(src, dst) {
    await this.mkdir(dst);
    for (const name of await this.readdir(src)) {
      const s = src + '/' + name, d = dst + '/' + name;
      if (await this.probe(s) === 'dir') await this.copyTree(s, d);
      else {
        const fd = await this.open(s, RDONLY);
        const bytes = await this.read(fd, 0, (await this.stat(s)).size);
        await this.close(fd);
        const w = await this.open(d, CREAT | WRONLY);
        await this.write(w, 0, bytes);
        await this.close(w);
      }
    }
  }
  async rmTree(path) {
    for (const name of await this.readdir(path)) {
      const p = path + '/' + name;
      if (await this.probe(p) === 'dir') await this.rmTree(p);
      else await this.unlink(p);
    }
    await this.rmdir(path);
  }

  // Tear down: drop every bridge id, stop the worker, delete this provider's OPFS scope.
  async dispose() {
    if (this.disposed) return;
    try { await this.ready; await this.call(OP.RELEASE, 0, 0, 0, null); } catch (_) {}
    this.disposed = true;
    this.fds.clear(); this.paths.clear();
    this.worker.terminate();
    try { const root = await navigator.storage.getDirectory(); await root.removeEntry(this._scope, { recursive: true }); } catch (_) {}
  }
}
