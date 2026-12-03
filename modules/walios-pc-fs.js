// walios-pc-fs.js — walios's /root served from the conversation's folder ON THIS PC
// (desktop app). Speaks the same SAB protocol as walios/opfs-worker.js, so the kernel
// can't tell the difference, but every operation goes to the desktop bridge
// (window.sandpieDesktop, through sandpie-worker → page → desktop.js), which pins it
// to that one folder: nothing outside it can be read or written.
//
// The bridge moves whole files, so an open file is held in memory: OPEN reads it,
// READ/WRITE/TRUNC work on the copy, CLOSE (and RELEASE / flush at the end of a run)
// writes it back if it changed. RENAME of a file is copy + delete (no atomic rename
// in the bridge). Deletes go to the Recycle Bin, like delete_file.
//
// Messages: in  { t:'sab', sab }           start serving
//               { t:'pc-result', id, payload }   a bridge call's reply
//               { t:'flush' }               write back pending files, answer { t:'flushed' }
//           out { t:'pc', id, method, params }   a bridge call (sandpie-worker answers)
//               { t:'ready' }
'use strict';
// 13-18: the ops opfs-worker.js gained for git (fsync, symlinks, directory rename, a fresh
// fstat size, fcntl/flock locks). Unanswered they came back EINVAL, which the kernel passed
// on: fsync and flock failed, `mv dir` failed.
const OP = { READDIR: 1, OPEN: 2, READ: 3, WRITE: 4, TRUNC: 5, CLOSE: 6, UNLINK: 7, MKDIR: 8, RMDIR: 9, RENAME: 10, RELEASE: 11, SETMODE: 12,
  FSYNC: 13, SYMLINK: 14, RENAMEDIR: 15, STAT: 16, LOCK: 17, UNLOCK: 18, SETMTIME: 19, LINK: 20 };
const EDQUOT = -122;   // shellfs download budget spent (Dropbox folders only; the kernel names dbxsearch)
const EPERM = -1, ENOENT = -2, EIO = -5, EBADF = -9, EACCES = -13, EEXIST = -17, ENOTDIR = -20, EISDIR = -21, EINVAL = -22, ENOTEMPTY = -39;
const BRIDGE_BUSY = 0x7ea7;   // must match the kernel's SLOW_MARK (see opfs-worker.js)
const te = new TextEncoder(), td = new TextDecoder();
let ctl, data;
let dlBudget = null, dlN = 0, dlBytes = 0;   // {files, bytes} per command; reset on flush
const handles = new Map(); let nextId = 1;   // id → { rel, buf: Uint8Array, len, dirty }

// ---- bridge calls ------------------------------------------------------------
const pending = new Map(); let callSeq = 0;
// → { ok:true, value } | { ok:false, code, error }
function call(method, params) {
  const id = 'pcfs' + (++callSeq);
  return new Promise((resolve) => {
    pending.set(id, resolve);
    self.postMessage({ t: 'pc', id, method, params });
  });
}
const errno = (d) => d.code === 'ENOENT' ? ENOENT : d.code === 'EOUTSIDE' || d.code === 'EPERM' || d.code === 'ENOROOT' ? EACCES
  : d.code === 'EISDIR' ? EISDIR : d.code === 'ENOTDIR' ? ENOENT : EIO;
const rel = (r) => String(r || '').replace(/^\/+/, '');
// A file's bytes, or the failed reply. One read caps at 64 MiB on the desktop bridge (EFBIG,
// which became EIO: every walios git command in a repo with a pack over 64 MiB failed), so a
// big file is read in ranges. An end that ignores ranges (an older desktop build, a cloud
// folder) answers the first range with the whole file, which is then used as is.
const RANGE = 16 * 1024 * 1024;
async function readWhole(r, size) {
  if (!(size > RANGE)) { const rd = await call('fs.read', { path: r, opts: { encoding: 'base64' } }); return rd.ok ? b64ToBytes(rd.value) : rd; }
  const out = new Uint8Array(size);
  let at = 0;
  while (at < size) {
    const rd = await call('fs.read', { path: r, opts: { encoding: 'base64', offset: at, length: Math.min(RANGE, size - at) } });
    if (!rd.ok) return rd;
    const b = b64ToBytes(rd.value);
    if (at === 0 && b.length === size) return b;
    if (!b.length) break;                      // shorter than its stat: what is there
    out.set(b.subarray(0, size - at), at);
    at += b.length;
  }
  return at === size ? out : out.subarray(0, at);
}
// Copy one file (rename, link and directory moves are copies here), big ones in ranges too.
async function copyFile(o, n, size) {
  if (size == null) { const st = await call('fs.stat', { path: o, opts: {} }); if (!st.ok) return st; size = st.value.size; }
  const b = await readWhole(o, size);
  if (!(b instanceof Uint8Array)) return b;
  return call('fs.write', { path: n, data: bytesToB64(b), opts: { encoding: 'base64' } });
}
function b64ToBytes(s) { const bin = atob(s || ''); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
function bytesToB64(u) { let bin = ''; for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(bin); }

async function writeBack(h) {
  if (!h.dirty) return true;
  const d = await call('fs.write', { path: h.rel, data: bytesToB64(h.buf.subarray(0, h.len)), opts: { encoding: 'base64' } });
  if (d.ok) h.dirty = false; else console.warn('[walios-pc-fs] write-back failed', h.rel, d.error);
  return d.ok;
}
async function flushAll() { for (const h of handles.values()) await writeBack(h); }
function grow(h, need) {
  if (need <= h.buf.length) return;
  const nb = new Uint8Array(Math.max(need, h.buf.length * 2, 4096)); nb.set(h.buf.subarray(0, h.len)); h.buf = nb;
}
// Directory o -> n, recursively (n is created; the kernel has checked it is absent or empty).
// -> 0 or a negative errno.
async function copyTree(o, n) {
  const mk = await call('fs.mkdir', { path: n, opts: {} });
  if (!mk.ok) { const s = await call('fs.stat', { path: n, opts: {} }); if (!s.ok || s.value.type !== 'dir') return errno(mk); }
  const ls = await call('fs.list', { path: o, opts: {} });
  if (!ls.ok) return errno(ls);
  for (const e of ls.value.entries || []) {
    const from = o + '/' + e.name, to = n + '/' + e.name;
    if (e.type === 'dir') { const r = await copyTree(from, to); if (r < 0) return r; continue; }
    const w = await copyFile(from, to, e.size);
    if (!w.ok) return errno(w);
  }
  return 0;
}
async function closeByRel(r) {
  for (const [id, h] of handles) if (h.rel === r) { await writeBack(h); handles.delete(id); }
}

// ctl[2] is the op slot on the way in and a size answer's HIGH 32 bits on the way out (the
// kernel's auxBig, since b1093f31 -- the same contract as opfs-worker.js finishNow). Left
// holding the op number, every OPEN/READ size read as op * 2^32 + size: an 8 GiB .git/index,
// and git died "Cannot handle files this big" in every PC/Dropbox-folder repo.
function finish(res, aux) {
  ctl[6] = res | 0;
  ctl[2] = (typeof aux === 'number' && aux >= 2147483648) ? Math.floor(aux / 4294967296) : 0;
  ctl[7] = aux | 0;
  Atomics.add(ctl, 1, 1); Atomics.notify(ctl, 1);
}
async function handle(op) {
  const a0 = ctl[3], a1 = ctl[4], a2 = ctl[5];
  Atomics.store(ctl, 5, BRIDGE_BUSY);
  try {
    switch (op) {
      case OP.READDIR: {                     // in: path — out: JSON [{n, d?} | {n, s, m}]
        const r = rel(td.decode(data.slice(0, a0)));
        const d = await call('fs.list', { path: r || '.', opts: {} });
        if (!d.ok) return finish(errno(d), 0);
        const out = (d.value.entries || []).map((e) => e.type === 'dir' ? { n: e.name, d: 1 } : { n: e.name, s: e.size | 0, m: Math.round(e.mtime || 0) });
        out.sort((x, y) => x.n < y.n ? -1 : x.n > y.n ? 1 : 0);
        const b = te.encode(JSON.stringify(out));
        if (b.length > data.length) return finish(EINVAL, 0);
        data.set(b, 0); return finish(b.length, 0);
      }
      case OP.OPEN: {                        // in: path, a1=create — out: res=id, aux=size
        const r = rel(td.decode(data.slice(0, a0)));
        await closeByRel(r);
        const st = await call('fs.stat', { path: r, opts: {} });
        let buf = new Uint8Array(0), dirty = false;
        if (st.ok) {
          if (st.value.type === 'dir') return finish(EISDIR, 0);
          if (dlBudget && (dlN >= dlBudget.files || dlBytes >= dlBudget.bytes)) return finish(EDQUOT, 0);
          const rd = await readWhole(r, st.value.size);
          if (!(rd instanceof Uint8Array)) return finish(errno(rd), 0);
          buf = rd;
          dlN++; dlBytes += buf.length;
        } else if (st.code === 'ENOENT' && a1) {
          dirty = true;                      // a new file: create it now, even if nothing is written
        } else return finish(errno(st), 0);
        const id = nextId++;
        const h = { rel: r, buf, len: buf.length, dirty };
        handles.set(id, h);
        if (dirty && !(await writeBack(h))) { handles.delete(id); return finish(EACCES, 0); }
        return finish(id, h.len);
      }
      case OP.READ: { const h = handles.get(a0); if (!h) return finish(EBADF, 0);
        const at = a1 >>> 0, n = Math.max(0, Math.min(a2, h.len - at));
        if (n > 0) data.set(h.buf.subarray(at, at + n), 0);
        return finish(n, 0); }
      case OP.WRITE: { const h = handles.get(a0); if (!h) return finish(EBADF, 0);
        const at = a1 >>> 0; grow(h, at + a2);
        h.buf.set(data.subarray(0, a2), at); h.len = Math.max(h.len, at + a2); h.dirty = true;
        return finish(a2, 0); }
      case OP.TRUNC: { const h = handles.get(a0); if (!h) return finish(EBADF, 0);
        const n = a1 >>> 0; grow(h, n); if (n > h.len) h.buf.fill(0, h.len, n); h.len = n; h.dirty = true;
        return finish(0, 0); }
      case OP.CLOSE: { const h = handles.get(a0);
        if (h) { const ok = await writeBack(h); handles.delete(a0); if (!ok) return finish(EIO, 0); }
        return finish(0, 0); }
      case OP.UNLINK: case OP.RMDIR: {       // in: path
        const r = rel(td.decode(data.slice(0, a0)));
        for (const [id, h] of handles) if (h.rel === r) handles.delete(id);   // its pending bytes go with it
        const st = await call('fs.stat', { path: r, opts: {} });
        if (!st.ok) return finish(errno(st), 0);
        if (op === OP.RMDIR) {
          if (st.value.type !== 'dir') return finish(EINVAL, 0);
          const ls = await call('fs.list', { path: r, opts: {} });
          if (ls.ok && (ls.value.entries || []).length) return finish(ENOTEMPTY, 0);
        } else if (st.value.type === 'dir') return finish(EISDIR, 0);
        const t = await call('fs.trash', { path: r, opts: {} });
        return finish(t.ok ? 0 : errno(t), 0);
      }
      case OP.MKDIR: {
        const r = rel(td.decode(data.slice(0, a0)));
        const st = await call('fs.stat', { path: r, opts: {} });
        if (st.ok) return finish(st.value.type === 'dir' ? 0 : EEXIST, 0);
        const d = await call('fs.mkdir', { path: r, opts: {} });
        return finish(d.ok ? 0 : errno(d), 0);
      }
      case OP.RENAME: {                      // in: old \0 new — files only (copy + delete)
        const [o, n] = td.decode(data.slice(0, a0)).split('\0').map(rel);
        await closeByRel(o); await closeByRel(n);
        const st = await call('fs.stat', { path: o, opts: {} });
        if (!st.ok) return finish(errno(st), 0);
        if (st.value.type === 'dir') return finish(EINVAL, 0);
        const w = await copyFile(o, n, st.value.size);
        if (!w.ok) return finish(errno(w), 0);
        const t = await call('fs.trash', { path: o, opts: {} });
        return finish(t.ok ? 0 : errno(t), 0);
      }
      case OP.FSYNC: { const h = handles.get(a0); if (!h) return finish(EBADF, 0);   // durable = written back to the folder
        return finish((await writeBack(h)) ? 0 : EIO, 0); }
      case OP.STAT: { const h = handles.get(a0); if (!h) return finish(EBADF, 0);    // out: aux = current size + 1
        return finish(0, h.len + 1); }
      // One kernel serves a folder; its own lock table already orders that kernel's processes.
      case OP.LOCK: case OP.UNLOCK: return finish(0, 0);
      // A Windows folder holds no symlinks: EPERM, as Linux answers on a filesystem without them
      // (vfat). git init probes it and sets core.symlinks=false.
      case OP.SYMLINK: return finish(EPERM, 0);
      case OP.RENAMEDIR: {                   // in: old \0 new -- copy the tree, then delete the old one (as RENAME)
        const [o, n] = td.decode(data.slice(0, a0)).split('\0').map(rel);
        // Open handles stay valid (the kernel keeps its bridge ids across the rename, as
        // opfs-worker.js moves files by handle): written back now, re-pointed below.
        const moved = [...handles.values()].filter((h) => h.rel === o || h.rel.startsWith(o + '/'));
        for (const h of moved) await writeBack(h);
        const st = await call('fs.stat', { path: o, opts: {} });
        if (!st.ok) return finish(errno(st), 0);
        if (st.value.type !== 'dir') return finish(ENOTDIR, 0);
        const r = await copyTree(o, n);
        if (r < 0) return finish(r, 0);
        for (const h of moved) h.rel = n + h.rel.slice(o.length);
        const t = await call('fs.trash', { path: o, opts: {} });
        return finish(t.ok ? 0 : errno(t), 0);
      }
      case OP.LINK: {                        // in: old \0 new -- link(2): a copy (no hard links here either)
        const [o, n] = td.decode(data.slice(0, a0)).split('\0').map(rel);
        await closeByRel(o);
        const ex = await call('fs.stat', { path: n, opts: {} });
        if (ex.ok) return finish(EEXIST, 0);
        const w = await copyFile(o, n);
        return finish(w.ok ? 0 : errno(w), 0);
      }
      case OP.SETMTIME: return finish(0, 0); // the folder keeps its own times
      case OP.SETMODE: return finish(0, 0);  // Windows files have no POSIX mode
      case OP.RELEASE: { await flushAll(); handles.clear(); return finish(0, 0); }
    }
    finish(EINVAL, 0);
  } catch (e) {
    console.error('[walios-pc-fs] op', op, 'failed:', e);
    finish(EIO, 0);
  }
}

// Message bridge (kernel without SharedArrayBuffer -- the Android app, any page without
// cross-origin isolation): {t:'call', id, op, a0, a1, a2, bytes} -> {t:'reply', id, res,
// aux, data}, one request at a time, the same protocol as opfs-worker.js servePort. Before
// this a Dropbox-folder conversation there had no /root at all (the bridge only spoke SAB).
function servePort(port) {
  let chain = Promise.resolve();
  port.onmessage = (ev) => {
    const m = ev.data; if (!m || m.t !== 'call') return;
    chain = chain.then(async () => {
      const inb = m.bytes ? new Uint8Array(m.bytes) : null;
      ctl = new Int32Array(8);
      data = new Uint8Array(Math.max(1 << 20, inb ? inb.length : 0, m.op === OP.READ ? (m.a2 | 0) : 0));
      if (inb) data.set(inb, 0);
      ctl[2] = m.op; ctl[3] = m.a0 | 0; ctl[4] = m.a1 | 0; ctl[5] = m.a2 | 0;
      try { await handle(m.op); } catch (e) { try { finish(EIO, 0); } catch (_) {} }
      const n = (m.op === OP.READ || m.op === OP.READDIR) && ctl[6] > 0 ? Math.min(ctl[6], data.length) : 0;
      const out = data.slice(0, n);
      try { port.postMessage({ t: 'reply', id: m.id, res: ctl[6], aux: ctl[7], data: out.buffer }, [out.buffer]); } catch {}
    });
  };
}

self.onmessage = async (ev) => {
  const m = ev.data || {};
  if (m.t === 'pc-result') { const r = pending.get(m.id); if (r) { pending.delete(m.id); r(m.payload || { ok: false, code: 'EBRIDGE', error: 'empty reply' }); } return; }
  if (m.t === 'dl-budget') { dlBudget = m.budget || null; return; }
  if (m.t === 'flush') { dlN = 0; dlBytes = 0; await flushAll(); try { self.postMessage({ t: 'flushed' }); } catch {} return; }
  if (m.t !== 'sab') return;
  if (m.dlBudget !== undefined) dlBudget = m.dlBudget || null;
  if (m.port) { servePort(m.port); self.postMessage({ ready: true }); return; }
  ctl = new Int32Array(m.sab, 0, 8); data = new Uint8Array(m.sab, 32);
  self.postMessage({ ready: true });
  let last = 0;
  const canAsync = typeof Atomics.waitAsync === 'function';
  while (true) {
    if (canAsync) { const r = Atomics.waitAsync(ctl, 0, last); if (r.async) await r.value; }
    else Atomics.wait(ctl, 0, last);
    const seq = Atomics.load(ctl, 0); if (seq === last) continue; last = seq;
    await handle(ctl[2]);
  }
};
