// ---- /root in a disk image -----------------------------------------------------------------
// The run message's `disk` (e.g. '/root') is a mount whose files live in this kernel's RAM
// filesystem and are kept in one OPFS image (folder m.diskStore, default '.walios-image', at
// the OPFS root), shared by every kernel of this origin: other conversations, other tabs.
// The OPFS bridge mount (m.opfs, e.g. /root/sandpie: the app's own files) stays inside it and
// is never saved in the image.
// Image: two files a.img / b.img, each a 64-byte header (magic, version, generation, valid)
// plus records (DIR, FILE, META, SYM, DEL, MOVE), each with its length and a CRC32. The valid
// file with the higher generation is the image; the other is the next compaction target.
// Sharing: the image is only opened inside a Web Lock, for one sync at a time. A sync
//  1. encodes what this kernel changed since its last sync (a scan of the mount against the
//     saved state: new, changed, renamed, removed entries),
//  2. replays what other kernels appended since this kernel last looked (or the whole image,
//     when another kernel compacted it),
//  3. replays its own records again if others' were applied (so a path both changed ends as
//     this kernel's, the order of the log), then appends them, flushes, and closes the image.
// A file another kernel changed is updated in place, so an open descriptor sees the new bytes.
// When: before every run (catch up), at the end of every run, every DSK_TICK_MS during a run,
// on fsync / fdatasync / sync / syncfs of a mount file, and around a host file operation.
// A crash loses at most the unsynced tail; a torn record is dropped at load.
const DSK_HDR = 64, DSK_MAGIC = 0x4b534457 /* 'WDSK' */, DSK_TICK_MS = 2000;
const DSK_T = { DIR: 1, FILE: 2, META: 3, SYM: 4, DEL: 5, MOVE: 6, APPEND: 7 };
// APPEND: bytes added at the end of a file. A file this kernel only appended to since its last
// pass (f.dskAO, f.dskBase = its size then) is saved as its new tail, not whole: two kernels
// appending to one log at once both keep their lines (a whole-file FILE record would let the
// last pass win). Replayed from another kernel, the tail goes in before this kernel's own
// unsaved tail, which is where the image will have it once this kernel's APPEND follows.
let dsk = null;
const dskCrcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function dskCrc(u8, a, b) { let c = 0xffffffff; for (let i = a; i < b; i++) c = dskCrcT[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
const dskObjIds = new WeakMap(); let dskObjSeq = 0;
const dskOid = (f) => { let n = dskObjIds.get(f); if (!n) dskObjIds.set(f, n = ++dskObjSeq); return n; };
const dskSkip = (p) => inOpfs(p);   // the bridge mount inside the image mount is not ours
function dskFileBytes(f) {
  if (f.pages) return sparseRead(f, 0, f.size);
  const d = f.data || new Uint8Array(0);
  if (d.length >= f.size) return d.subarray(0, f.size);
  const o = new Uint8Array(f.size); o.set(d); return o;
}
function dskWriter() {
  let buf = new Uint8Array(1 << 16), dv = new DataView(buf.buffer), n = 0, start = 0;
  const need = (k) => { if (n + k <= buf.length) return; let L = buf.length * 2; while (L < n + k) L *= 2; const nb = new Uint8Array(L); nb.set(buf.subarray(0, n)); buf = nb; dv = new DataView(buf.buffer); };
  const W = {
    u8(v) { need(1); buf[n++] = v; }, u16(v) { need(2); dv.setUint16(n, v, true); n += 2; }, u32(v) { need(4); dv.setUint32(n, v >>> 0, true); n += 4; },
    f64(v) { need(8); dv.setFloat64(n, +v || 0, true); n += 8; },
    bytes(b) { W.u32(b.length); need(b.length); buf.set(b, n); n += b.length; },
    str(s) { const b = te.encode(s); W.u16(b.length); need(b.length); buf.set(b, n); n += b.length; },
    begin(type, path) { need(8); start = n; n += 8; W.u8(type); W.str(path); },
    end() { const len = n - start - 8; dv.setUint32(start, len, true); dv.setUint32(start + 4, dskCrc(buf, start + 8, n), true); W.count++; },
    out() { return buf.subarray(0, n); }, size() { return n; }, count: 0,
  };
  return W;
}
const dskMeta = (W, o) => { W.u32(o.mode); W.u32(o.uid); W.u32(o.gid); W.f64(o.mtime); W.f64(o.ctime); W.f64(o.atime); W.u32(o.flags); };
function dskFileMeta(f) { return { mode: f.mode >>> 0, uid: f.uid | 0, gid: f.gid | 0, mtime: f.mtimeMs, ctime: f.ctimeMs, atime: f.atimeMs, flags: f.flags | 0 }; }
function dskDirMeta(p) { const o = dirOwners.get(p); return { mode: dirModes.has(p) ? dirModes.get(p) : 0o755, uid: o ? o.uid | 0 : 0, gid: o ? o.gid | 0 : 0, mtime: dirMtimes.get(p) || 0, ctime: dirCtimes.get(p) || 0, atime: dirAtimes.get(p) || 0, flags: 0 }; }
// The RAM tree under the mount: path -> { k: 'd'|'f'|'s', sig, f, oid, dv, size }
function dskScan() {
  const cur = new Map(), root = dsk.mount, stack = [root];
  while (stack.length) {
    const p = stack.pop(), kids = dirs.get(p); if (!kids) continue;
    { const m = dskDirMeta(p); cur.set(p, { k: 'd', sig: `d${m.mode}/${m.uid}/${m.gid}/${m.mtime}/${m.ctime}` }); }
    for (const name of kids) {
      const c = p === '/' ? '/' + name : p + '/' + name;
      if (dskSkip(c)) continue;
      if (dirs.has(c)) { stack.push(c); continue; }
      const f = files.get(c); if (!f || f.fnode || f.dev || f.sock || f.br !== undefined) continue;
      f.dsk = 1;
      const oid = dskOid(f), dv = f.dv | 0;
      if (f.sym !== undefined) cur.set(c, { k: 's', f, oid, sig: `s${oid}/${f.sym}/${f.mode}/${f.uid | 0}/${f.gid | 0}/${f.mtimeMs}` });
      else cur.set(c, { k: 'f', f, oid, dv, size: f.size, mt: f.mtimeMs, sig: `f${oid}/${dv}/${f.size}/${f.mtimeMs}/${f.ctimeMs}/${f.mode}/${f.uid | 0}/${f.gid | 0}/${f.flags | 0}` });
    }
  }
  return cur;
}
function dskEmitFull(W, cur) {
  for (const [p, e] of cur) {
    if (e.k === 'd') { W.begin(DSK_T.DIR, p); dskMeta(W, dskDirMeta(p)); W.end(); }
    else if (e.k === 's') { W.begin(DSK_T.SYM, p); dskMeta(W, dskFileMeta(e.f)); W.str(String(e.f.sym)); W.end(); }
    else { W.begin(DSK_T.FILE, p); dskMeta(W, dskFileMeta(e.f)); W.bytes(dskFileBytes(e.f)); W.end(); }
  }
}
// The records that bring the saved state up to `cur`. MOVEs and puts first, then DELs (a DEL
// never names a MOVE's source; only the top of each removed subtree).
function dskDiff(cur, saved) {
  const W = dskWriter(), gone = new Set();
  for (const p of saved.keys()) if (!cur.has(p)) gone.add(p);
  const byOid = new Map(); for (const p of gone) { const e = saved.get(p); if (e.k === 'f') byOid.set(e.oid, p); }
  const moved = new Set();
  for (const [p, e] of cur) {
    const s = saved.get(p); if (s && s.sig === e.sig) continue;
    if (e.k === 'd') { W.begin(DSK_T.DIR, p); dskMeta(W, dskDirMeta(p)); W.end(); continue; }
    if (e.k === 's') { W.begin(DSK_T.SYM, p); dskMeta(W, dskFileMeta(e.f)); W.str(String(e.f.sym)); W.end(); continue; }
    const from = !s ? byOid.get(e.oid) : null, fs0 = from ? saved.get(from) : null;
    if (fs0 && fs0.dv === e.dv && fs0.size === e.size && !moved.has(from)) {   // a rename: no data rewritten
      moved.add(from); W.begin(DSK_T.MOVE, p); W.str(from); W.end();
      W.begin(DSK_T.META, p); dskMeta(W, dskFileMeta(e.f)); W.end(); continue;
    }
    if (s && s.k === 'f' && s.oid === e.oid && s.dv === e.dv && s.size === e.size && s.mt === e.mt) {
      W.begin(DSK_T.META, p); dskMeta(W, dskFileMeta(e.f)); W.end(); continue; }   // chmod/chown only
    if (s && s.k === 'f' && s.oid === e.oid && e.f.dskAO === true && e.f.dskBase === s.size && e.size > s.size) {   // only appended to
      W.begin(DSK_T.APPEND, p); dskMeta(W, dskFileMeta(e.f)); W.bytes(dskFileBytes(e.f).slice(s.size, e.size)); W.end(); continue; }
    W.begin(DSK_T.FILE, p); dskMeta(W, dskFileMeta(e.f)); W.bytes(dskFileBytes(e.f)); W.end();
  }
  for (const p of gone) {
    if (moved.has(p)) continue;
    const par = p.slice(0, p.lastIndexOf('/')) || '/';
    if (gone.has(par) && !moved.has(par)) continue;
    W.begin(DSK_T.DEL, p); W.end();
  }
  return W;
}
function dskHeader(h, gen, valid) { const b = new Uint8Array(DSK_HDR), v = new DataView(b.buffer); v.setUint32(0, DSK_MAGIC, true); v.setUint32(4, 1, true); v.setUint32(8, gen, true); v.setUint32(12, valid ? 1 : 0, true); h.write(b, { at: 0 }); }
function dskGen(h) { const b = new Uint8Array(DSK_HDR); const n = h.getSize() >= DSK_HDR ? h.read(b, { at: 0 }) : 0; const v = new DataView(b.buffer);
  return n === DSK_HDR && v.getUint32(0, true) === DSK_MAGIC && v.getUint32(12, true) === 1 ? v.getUint32(8, true) : 0; }
function dskRmTree(p) {
  const kids = dirs.get(p);
  if (kids) for (const n of [...kids]) { const c = p === '/' ? '/' + n : p + '/' + n; if (!dskSkip(c)) dskRmTree(c); }
  if (p !== dsk.mount && !(dirs.get(p) && dirs.get(p).size)) rmEntry(p);
}
function dskPlace(p) {   // parent directories exist, nothing of another kind is in the way
  const par = p.slice(0, p.lastIndexOf('/')) || '/';
  if (files.has(par)) rmEntry(par);
  mkdirp(par); dirs.get(par).add(p.slice(p.lastIndexOf('/') + 1));
}
// Replay records [from, to) of u8 into the RAM tree. Directory metadata is applied at the end
// (adding entries touches their parents' times). Returns the end of the valid records.
function dskInsert(f, at, add) {   // add goes in at offset at (the bytes from at move up)
  const old = dskFileBytes(f), nd = new Uint8Array(old.length + add.length);
  nd.set(old.subarray(0, at), 0); nd.set(add, at); nd.set(old.subarray(at), at + add.length);
  delete f.pages; f.data = nd; f.size = nd.length; f.dv = (f.dv | 0) + 1;
}
// mine: this kernel's own records, put back on top after other kernels' were replayed
function dskReplay(u8, from, to, mine) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), dirMeta = new Map();
  let at = from, n = 0;
  const under = (p) => p === dsk.mount || p.startsWith(dsk.mount + '/');
  while (at + 8 <= to) {
    const len = dv.getUint32(at, true), crc = dv.getUint32(at + 4, true);
    if (len === 0 || at + 8 + len > to || dskCrc(u8, at + 8, at + 8 + len) !== crc) break;
    let q = at + 8;
    const type = u8[q++], pl = dv.getUint16(q, true); q += 2;
    const p = td.decode(u8.subarray(q, q + pl)); q += pl;
    const rdMeta = () => { const m = { mode: dv.getUint32(q, true), uid: dv.getUint32(q + 4, true), gid: dv.getUint32(q + 8, true), mtime: dv.getFloat64(q + 12, true), ctime: dv.getFloat64(q + 20, true), atime: dv.getFloat64(q + 28, true), flags: dv.getUint32(q + 36, true) }; q += 40; return m; };
    const setF = (f, m) => { f.mode = m.mode; f.uid = m.uid; f.gid = m.gid; f.mtimeMs = m.mtime; f.ctimeMs = m.ctime; f.atimeMs = m.atime; if (m.flags) f.flags = m.flags; else delete f.flags; };
    at += 8 + len; n++;
    if (!under(p) || dskSkip(p)) continue;   // never outside the mount, never into the bridge mount
    if (type === DSK_T.DIR) {
      const m = rdMeta(); if (files.has(p)) rmEntry(p); mkdirp(p); dirMeta.set(p, m);
    } else if (type === DSK_T.FILE || type === DSK_T.SYM) {
      const m = rdMeta(); let data = null, sym;
      if (type === DSK_T.FILE) { const k = dv.getUint32(q, true); q += 4; data = u8.slice(q, q + k); q += k; }
      else { const tl = dv.getUint16(q, true); q += 2; sym = td.decode(u8.subarray(q, q + tl)); q += tl; }
      const old = files.get(p);
      if (old && data && old.sym === undefined && !old.fnode && !old.dev && !old.sock && old.br === undefined) {
        // in place: a descriptor open on this file sees the new bytes
        delete old.pages; old.data = data; old.size = data.length; old.dv = (old.dv | 0) + 1; setF(old, m); old.dskBase = data.length; old.dskAO = true;
      } else {
        if (dirs.has(p)) dskRmTree(p);
        const f = data ? { data, size: data.length } : { data: new Uint8Array(0), size: 0, sym };
        dskPlace(p); setF(f, m); files.set(p, f); f.dskBase = f.size; f.dskAO = true;
      }
    } else if (type === DSK_T.APPEND) {
      const m = rdMeta(), k = dv.getUint32(q, true); q += 4; const add = u8.slice(q, q + k); q += k;
      const f = files.get(p);
      if (f && f.sym === undefined && !f.fnode && !f.dev && !f.sock && f.br === undefined) {
        const pend = f.dskAO === true && f.dskBase !== undefined && f.size > f.dskBase ? f.size - f.dskBase : 0;
        if (mine) { if (pend < k) dskInsert(f, f.size, add); }   // still in RAM, unless another kernel's FILE replaced the file
        else if (pend) { dskInsert(f, f.dskBase, add); f.dskBase += k; }   // before this kernel's unsaved tail
        else { dskInsert(f, f.size, add); setF(f, m); if (f.dskAO === true) f.dskBase = f.size; }
      }
    } else if (type === DSK_T.META) {
      const m = rdMeta(); const f = files.get(p); if (f) setF(f, m);
    } else if (type === DSK_T.MOVE) {
      const sl = dv.getUint16(q, true); q += 2; const src = td.decode(u8.subarray(q, q + sl)); q += sl;
      const f = files.get(src);
      if (f && under(src)) { if (dirs.has(p)) dskRmTree(p); rmEntry(src); dskPlace(p); files.set(p, f); }
    } else if (type === DSK_T.DEL) {
      if (dirs.has(p)) dskRmTree(p); else if (files.has(p)) rmEntry(p);
      for (const k of [...dirMeta.keys()]) if (k === p || k.startsWith(p + '/')) dirMeta.delete(k);
    } else { at -= 8 + len; n--; break; }
  }
  for (const [p, m] of dirMeta) if (dirs.has(p)) { dirModes.set(p, m.mode & 0o7777); dirOwners.set(p, { uid: m.uid, gid: m.gid }); dirMtimes.set(p, m.mtime); dirCtimes.set(p, m.ctime); if (m.atime) dirAtimes.set(p, m.atime); }
  return { at, n };
}
async function dskOpen() {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(dsk.store, { create: true });
  const ha = await (await dir.getFileHandle('a.img', { create: true })).createSyncAccessHandle();
  let hb;
  try { hb = await (await dir.getFileHandle('b.img', { create: true })).createSyncAccessHandle(); } catch (e) { ha.close(); throw e; }
  return { ha, hb };
}
// The image stays open between passes while no other kernel wants it: this kernel keeps the
// Web Lock (and the two sync access handles) until another kernel asks on the BroadcastChannel
// 'walios-image:<store>'; it lets go as soon as it is idle (at once, or after the pass in
// flight). A terminated kernel's lock and handles are released by the browser.
function dskChan() {
  if (dsk.bc || typeof BroadcastChannel !== 'function') return dsk.bc;
  dsk.bc = new BroadcastChannel('walios-image:' + dsk.store);
  dsk.bc.onmessage = (ev) => { if (ev.data !== 'want' || !dsk.hold) return; dsk.wanted = true; if (!dsk.inflight) dskRelease(); };
  return dsk.bc;
}
function dskRelease() {
  const h = dsk.hold; if (!h) return;
  dsk.hold = null; dsk.wanted = false;
  try { h.ha.close(); } catch (_) {}
  try { h.hb.close(); } catch (_) {}
  h.rel(); dsk.st.handoffs++;
}
function dskAcquire() {
  if (dsk.hold) return Promise.resolve();
  // A waiter keeps asking until it has the lock: a 'want' reaches only the kernel holding the lock
  // at that moment, and the lock may go to another waiter first, which never heard it.
  const name = 'walios-image:' + dsk.store, bc = dskChan();
  const want = () => { if (bc) { try { bc.postMessage('want'); } catch (_) {} } };
  want(); const iv = setInterval(want, 50);
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    navigator.locks.request(name, { mode: 'exclusive' }, async () => {
      clearInterval(iv);
      let hs;
      try { hs = await dskOpen(); } catch (e) { reject(e); return; }
      await new Promise((rel) => {
        dsk.hold = { ha: hs.ha, hb: hs.hb, rel }; dsk.st.openMs += performance.now() - t0; dsk.st.opens++; resolve();
        // others already queued for the lock: give it back after this pass
        if (navigator.locks.query) navigator.locks.query().then((q) => { if (dsk.hold && dsk.hold.rel === rel && (q.pending || []).some((p) => p.name === name)) { dsk.wanted = true; if (!dsk.inflight) dskRelease(); } }, () => {});
      });
    }).catch((e) => { clearInterval(iv); reject(e); });
  });
}
// Mutations of the RAM filesystem (file writes and truncations, entries added or removed,
// directory modes and owners): a pass that sees none since the last one skips its scan. The
// pass at the end of a run always scans (that also catches a chmod or utimes on a file).
let dskDirty = 0;
const dskUnder = (k) => dsk && typeof k === 'string' && (k === dsk.mount || k.startsWith(dsk.under));
const DSK_META_SC = new Set(['chmod', 'fchmod', 'fchmodat', 'fchmodat2', 'chown', 'fchown', 'lchown', 'fchownat', 'utimes', 'utimensat', 'futimesat', 'futimens',
  'setxattr', 'lsetxattr', 'fsetxattr', 'removexattr', 'lremovexattr', 'fremovexattr']);
function dskSysHook(name, a) { if (DSK_META_SC.has(name) || (name === 'ioctl' && ((a[1] >>> 0) & 0xffff) === 0x6602)) dskDirty++; }   // FS_IOC_SETFLAGS
// One pass over the image: catch up with other kernels, then append this kernel's changes.
// scan: 'always' | 'dirty' (only if something changed). Serialized per kernel (dsk.q).
function dskSync(why, scan = 'dirty') {
  if (!dsk || dsk.dead) return Promise.resolve(0);
  if (why === 'tick' && (dsk.inflight || dskDirty === dsk.lastDirty)) return Promise.resolve(0);
  dsk.inflight++;
  const run = async () => { await dskAcquire(); return dskPass(why, scan); };
  const p = dsk.q.then(run, run).catch((e) => { dsk.st.errors++; dsk.st.lastErr = String(e && e.message || e); post('[host] disk image ' + why + ' failed: ' + dsk.st.lastErr + '\n', 2); return 5; })
    .finally(() => { dsk.inflight--; if (dsk.wanted && !dsk.inflight) dskRelease(); });
  dsk.q = p.catch(() => {});
  return p;
}
function dskPass(why, scan) {
  const st = dsk.st, t0 = performance.now(), hs = dsk.hold;
  try {
    const ga = dskGen(hs.ha), gb = dskGen(hs.hb);
    let act = hs.ha, oth = hs.hb, actName = 'a.img', gen = ga;
    if (gb > ga) { act = hs.hb; oth = hs.ha; actName = 'b.img'; gen = gb; }
    // 1. this kernel's changes since its last pass
    const dirty = dskDirty !== dsk.lastDirty, doScan = dsk.loaded && (scan === 'always' || dirty || dsk.verify);
    const cur0 = doScan ? dskScan() : null;
    const P = cur0 ? dskDiff(cur0, dsk.saved) : null;
    const t1 = performance.now();
    if (P && !dirty && scan !== 'always' && P.size()) { st.missed++; st.lastMissed = why + ': ' + P.count + ' rec'; post('[host] disk image MISSED ' + st.lastMissed + '\n', 2); }   // verify mode: a change the mutation count did not see
    // 2. other kernels' changes
    let theirs = 0, readB = 0;
    if (!gen) {   // a new image
      act = hs.ha; oth = hs.hb; actName = 'a.img';
      act.truncate(0); dskHeader(act, 1, true); act.flush(); gen = 1;
      dsk.end = DSK_HDR;
    } else if (!dsk.loaded || gen !== dsk.gen) {   // first load, or another kernel compacted: the whole image
      if (dsk.loaded) for (const n of [...(dirs.get(dsk.mount) || [])]) { const c = dsk.mount + '/' + n; if (!dskSkip(c)) dskRmTree(c); }
      const size = act.getSize(), u8 = new Uint8Array(size); act.read(u8, { at: 0 }); readB = size;
      const { at, n } = dskReplay(u8, DSK_HDR, size); theirs = n || 1;   // a reload always rescans
      if (at < size) { st.torn += size - at; act.truncate(at); act.flush(); post(`[host] disk image: dropped a torn tail (${size - at} bytes)\n`, 2); }
      dsk.end = at;
    } else {
      const size = act.getSize();
      if (size > dsk.end) {
        const u8 = new Uint8Array(size - dsk.end); act.read(u8, { at: dsk.end }); readB = u8.length;
        const { at, n } = dskReplay(u8, 0, u8.length); theirs = n;
        if (at < u8.length) { st.torn += u8.length - at; act.truncate(dsk.end + at); act.flush(); }
        dsk.end += at;
      }
    }
    dsk.gen = gen; dsk.name = actName;
    const t2 = performance.now();
    // 3. this kernel's changes on top, then into the image
    let wrote = 0;
    if (P && P.size()) {
      const recs = P.out();
      if (theirs) dskReplay(recs, 0, recs.length, true);
      act.write(recs, { at: dsk.end }); act.flush(); dsk.end += recs.length; wrote = recs.length; st.records += P.count;
    }
    // The saved state is now the RAM tree: this pass's scan if nothing of theirs came in, else a
    // fresh one. (No local mutation can be pending unscanned here: a pass scans whenever the
    // mutation count moved, and the mount pass runs before anything exists.)
    if (theirs || !dsk.loaded) dsk.saved = dskScan(); else if (cur0) dsk.saved = cur0;
    if (theirs || cur0 || !dsk.loaded) for (const e of dsk.saved.values()) if (e.k === 'f') { e.f.dskBase = e.size; e.f.dskAO = true; }   // appends from here on are tails
    dsk.lastDirty = dskDirty;   // after the replays, which count as mutations too
    dsk.loaded = true;
    const t3 = performance.now();
    if (dsk.end > 16 * 1024 * 1024 && dsk.end > 3 * dskLiveBytes()) {   // compaction into the other file
      const c0 = performance.now(), W = dskWriter(); dskEmitFull(W, dsk.saved);
      oth.truncate(0); dskHeader(oth, 0, false); oth.write(W.out(), { at: DSK_HDR }); oth.flush();
      dskHeader(oth, dsk.gen + 1, true); oth.flush();
      dsk.gen++; dsk.name = actName === 'a.img' ? 'b.img' : 'a.img'; dsk.end = DSK_HDR + W.size();
      st.compactions++; st.compactMs += performance.now() - c0;
    }
    st.passes++; if (doScan) st.scans++; st.scanMs += t1 - t0; st.readMs += t2 - t1; st.writeMs += t3 - t2;
    st.last = `${why}: ${dsk.saved.size} entries; scan ${doScan ? 'yes' : 'no'}; theirs ${theirs} rec / ${readB} B; mine ${P ? P.count : 0} rec / ${wrote} B; scan ${(t1 - t0).toFixed(1)} read ${(t2 - t1).toFixed(1)} write ${(t3 - t2).toFixed(1)} ms`;
    return 0;
  } catch (e) {
    st.errors++; st.lastErr = String(e && e.message || e);
    post('[host] disk image ' + why + ' failed: ' + st.lastErr + '\n', 2);
    dskRelease();   // reopen on the next pass
    return 5;
  }
}
function dskLiveBytes() { let n = 0; for (const e of dsk.saved.values()) n += (e.k === 'f' ? e.size : 0) + 64; return n; }
async function dskMount(mount, store) {
  if (dsk) return;
  const t0 = performance.now();
  mkdirp(mount);
  dsk = { mount, store, gen: 0, name: '', end: DSK_HDR, saved: new Map(), loaded: false, dead: false, q: Promise.resolve(), inflight: 0, hold: null, wanted: false, bc: null, lastDirty: -1, under: mount === '/' ? '/' : mount + '/', verify: !!self.__dskVerify,
    st: { passes: 0, scans: 0, missed: 0, lastMissed: '', opens: 0, handoffs: 0, openMs: 0, scanMs: 0, readMs: 0, writeMs: 0, records: 0, compactions: 0, compactMs: 0, errors: 0, torn: 0, last: '', lastErr: '', loadMs: 0 } };
  if (!(self.navigator && navigator.storage && navigator.storage.getDirectory && navigator.locks)) {
    dsk.dead = true; post(`[host] no OPFS / Web Locks here: ${mount} is RAM-only\n`, 2); return;
  }
  mountAdd({ path: mount, type: 'disk', source: store, fstype: 'ext4', opts: 'rw' });
  await dskSync('mount');
  dsk.st.loadMs = performance.now() - t0;
  if (!dsk.loaded) { dsk.dead = true; post(`[host] disk image unavailable: ${mount} is RAM-only\n`, 2); }
}
function dskStatText() {
  if (!dsk) return 'none\n';
  const s = dsk.st;
  return `mount ${dsk.mount}\nstore ${dsk.store}\nfile ${dsk.name} gen ${dsk.gen}\nbytes ${dsk.end}\nentries ${dsk.saved.size}\nload_ms ${s.loadMs.toFixed(1)}\npasses ${s.passes}\nscans ${s.scans}\nmissed ${s.missed} ${s.lastMissed}\nopens ${s.opens}\nhandoffs ${s.handoffs}\nopen_ms ${s.openMs.toFixed(1)}\nscan_ms ${s.scanMs.toFixed(1)}\nread_ms ${s.readMs.toFixed(1)}\nwrite_ms ${s.writeMs.toFixed(1)}\nrecords ${s.records}\ncompactions ${s.compactions}\ncompact_ms ${s.compactMs.toFixed(1)}\ntorn ${s.torn}\nerrors ${s.errors}\nlast ${s.last}\nlast_error ${s.lastErr}\n`;
}
// Host file operations on the image ({t:'fsop'}): the app's read_file / write_file for paths
// outside the bridge mount. Paths are absolute kernel paths.
async function dskFsop(m) {
  const reply = (o) => { try { self.postMessage(Object.assign({ t: 'fsop-r', id: m.id }, o)); } catch (_) {} };
  try {
    if (m.opfs) { opfsMount = norm(m.opfs, '/'); mkdirp(opfsMount); mountSetOpfs(opfsMount); }
    if (m.disk && !dsk) await dskMount(norm(m.disk, '/'), m.diskStore || '.walios-image');
    if (!dsk || dsk.dead) return reply({ ok: false, error: 'EIO: no disk image' });
    await dskSync('fsop-read');
    const p = norm(String(m.path || ''), '/');
    if (!(p === dsk.mount || p.startsWith(dsk.mount + '/')) || dskSkip(p)) return reply({ ok: false, error: 'EXDEV: not on the disk image' });
    if (m.op === 'stat') {
      if (dirs.has(p)) return reply({ ok: true, type: 'dir', size: 0, mtime: dirMtimes.get(p) || 0 });
      const f = files.get(p); if (!f) return reply({ ok: false, error: 'ENOENT' });
      return reply({ ok: true, type: f.sym !== undefined ? 'link' : 'file', size: f.size, mtime: f.mtimeMs });
    }
    if (m.op === 'list') {
      const kids = dirs.get(p); if (!kids) return reply({ ok: false, error: dirs.has(p) ? 'EIO' : 'ENOENT' });
      return reply({ ok: true, entries: [...kids].map((n) => { const c = p + '/' + n, f = files.get(c); return { name: n, type: dirs.has(c) ? 'dir' : f && f.sym !== undefined ? 'link' : 'file', size: f ? f.size : 0, mtime: f ? f.mtimeMs : (dirMtimes.get(c) || 0) }; }) });
    }
    if (m.op === 'read') {
      let f = files.get(p), hops = 0;
      while (f && f.sym !== undefined && hops++ < 8) { const t = norm(f.sym, p.slice(0, p.lastIndexOf('/')) || '/'); f = files.get(t); }
      if (!f) return reply({ ok: false, error: dirs.has(p) ? 'EISDIR' : 'ENOENT' });
      const b = dskFileBytes(f).slice(); return reply({ ok: true, data: b.buffer, size: f.size, mtime: f.mtimeMs });
    }
    if (m.op === 'write' || m.op === 'append') {
      if (dirs.has(p)) return reply({ ok: false, error: 'EISDIR' });
      const u = new Uint8Array(m.data || new ArrayBuffer(0));
      const f = files.get(p);
      if (f && f.sym === undefined && f.br === undefined) {
        if (m.op === 'write') { truncFile(f, 0); }
        fileWrite(f, m.op === 'append' ? f.size : 0, u);
      } else { addFile(p, u.slice(), m.mode || 0o100644); }
      await dskSync('fsop-write');
      return reply({ ok: true, size: files.get(p).size });
    }
    if (m.op === 'mkdir') { if (files.has(p)) return reply({ ok: false, error: 'EEXIST' }); mkdirp(p); await dskSync('fsop-mkdir'); return reply({ ok: true }); }
    if (m.op === 'rm') { if (!files.has(p) && !dirs.has(p)) return reply({ ok: false, error: 'ENOENT' }); if (dirs.has(p)) dskRmTree(p); else rmEntry(p); await dskSync('fsop-rm'); return reply({ ok: true }); }
    return reply({ ok: false, error: 'EINVAL: op' });
  } catch (e) { reply({ ok: false, error: String(e && e.message || e) }); }
}
// ---- end disk image ------------------------------------------------------------------------
