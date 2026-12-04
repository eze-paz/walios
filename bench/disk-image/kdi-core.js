// ---- walios disk image (SPIKE, option F) -------------------------------------------------
// A mount (m.disk, e.g. /data) whose files live in the kernel's own RAM filesystem and are
// saved into one OPFS file through a sync access handle the kernel worker holds itself: no
// bridge round trip per file op. The file is a header plus records, each with a CRC; a sync
// appends the records that bring the saved tree up to the RAM tree (found by a scan of the
// mount: new, changed, moved and removed entries). A crash loses at most the unsynced tail;
// a torn record is dropped at load. Two files (a/b) alternate as compaction targets: the
// valid one with the higher generation wins at load.
// Sync points: the end of every run (before 'exit' is posted), fsync/fdatasync on a mount
// file, sync/syncfs, and every DSK_TICK_MS while a run is going.
const DSK_HDR = 64, DSK_MAGIC = 0x4b534457 /* 'WDSK' */, DSK_TICK_MS = 2000;
const DSK_T = { DIR: 1, FILE: 2, META: 3, SYM: 4, DEL: 5, MOVE: 6 };
let dsk = null;
const dskCrcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function dskCrc(u8, a, b) { let c = 0xffffffff; for (let i = a; i < b; i++) c = dskCrcT[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
const dskObjIds = new WeakMap(); let dskObjSeq = 0;
const dskOid = (f) => { let n = dskObjIds.get(f); if (!n) dskObjIds.set(f, n = ++dskObjSeq); return n; };
function dskFileBytes(f) {
  if (f.pages) return sparseRead(f, 0, f.size);
  const d = f.data || new Uint8Array(0);
  if (d.length >= f.size) return d.subarray(0, f.size);
  const o = new Uint8Array(f.size); o.set(d); return o;
}
// Record writer: grows one buffer; rec(type, path) then fields.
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
    { const m = dskDirMeta(p); cur.set(p, { k: 'd', sig: `d${m.mode}/${m.uid}/${m.gid}/${m.mtime}/${m.ctime}` }); }   // the mount root too: its mode, owner and times
    for (const name of kids) {
      const c = p === '/' ? '/' + name : p + '/' + name;
      if (dirs.has(c)) { stack.push(c); continue; }
      const f = files.get(c); if (!f || f.fnode || f.dev || f.sock) continue;
      const oid = dskOid(f), dv = f.dv | 0;
      if (f.sym !== undefined) cur.set(c, { k: 's', f, oid, sig: `s${oid}/${f.sym}/${f.mode}/${f.uid | 0}/${f.gid | 0}/${f.mtimeMs}` });
      else cur.set(c, { k: 'f', f, oid, dv, size: f.size, sig: `f${oid}/${dv}/${f.size}/${f.mtimeMs}/${f.ctimeMs}/${f.mode}/${f.uid | 0}/${f.gid | 0}/${f.flags | 0}` });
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
// Append what changed since the last sync. Returns 0, or an errno-ish nonzero on failure.
function dskSync(why) {
  if (!dsk || dsk.dead || dsk.busy) return 0;
  dsk.busy = true;
  const t0 = performance.now();
  try {
    const cur = dskScan(), saved = dsk.saved, W = dskWriter();
    const t1 = performance.now();
    // removals: a saved path that is gone, whose parent is still there (DEL removes a subtree)
    const gone = new Set();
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
      if (s && s.k === 'f' && s.oid === e.oid && s.dv === e.dv && s.size === e.size && s.sig.split('/')[3] === e.sig.split('/')[3]) {
        W.begin(DSK_T.META, p); dskMeta(W, dskFileMeta(e.f)); W.end(); continue; }   // chmod/chown/ctime only
      W.begin(DSK_T.FILE, p); dskMeta(W, dskFileMeta(e.f)); W.bytes(dskFileBytes(e.f)); W.end();
    }
    // DELs go first: a MOVE's source must still exist when it is replayed, so DEL only the
    // removed paths that were not moved (and only the top of each removed subtree).
    const D = dskWriter();
    for (const p of gone) {
      if (moved.has(p)) continue;
      const par = p.slice(0, p.lastIndexOf('/')) || '/';
      if (gone.has(par) && !moved.has(par)) continue;
      D.begin(DSK_T.DEL, p); D.end();
    }
    // Order: MOVEs and new entries first, then DELs (a DEL never names a MOVE source).
    const recs = W.size() + D.size() ? dskCat(W.out(), D.out()) : null;
    const t2 = performance.now();
    if (recs && recs.length) {
      dsk.h.write(recs, { at: dsk.end }); dsk.end += recs.length; dsk.h.flush();
      dsk.recs += W.count + D.count; dsk.bytes += recs.length;
    }
    dsk.saved = cur;
    const t3 = performance.now();
    dsk.st.syncs++; dsk.st.scanMs += t1 - t0; dsk.st.encMs += t2 - t1; dsk.st.ioMs += t3 - t2; dsk.st.last = `${why} ${cur.size} entries, ${recs ? recs.length : 0} B, scan ${(t1 - t0).toFixed(1)} enc ${(t2 - t1).toFixed(1)} io ${(t3 - t2).toFixed(1)} ms`;
    if (dsk.end > 8 * 1024 * 1024 && dsk.end > 3 * dsk.live()) dskCompact(cur);
    return 0;
  } catch (e) {
    post('[host] disk image sync failed: ' + (e && e.message || e) + '\n', 2); dsk.st.errors++;
    return 5;
  } finally { dsk.busy = false; }
}
function dskCat(a, b) { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }
function dskHeader(h, gen, valid) { const b = new Uint8Array(DSK_HDR), v = new DataView(b.buffer); v.setUint32(0, DSK_MAGIC, true); v.setUint32(4, 1, true); v.setUint32(8, gen, true); v.setUint32(12, valid ? 1 : 0, true); h.write(b, { at: 0 }); }
// Rewrite the whole tree into the other file, then make it the active one.
function dskCompact(cur) {
  const t0 = performance.now();
  const o = dsk.other, W = dskWriter(); dskEmitFull(W, cur || dskScan());
  o.h.truncate(0); dskHeader(o.h, 0, false); o.h.write(W.out(), { at: DSK_HDR }); o.h.flush();
  dskHeader(o.h, dsk.gen + 1, true); o.h.flush();
  const old = { h: dsk.h, name: dsk.name };
  dsk.gen++; dsk.h = o.h; dsk.name = o.name; dsk.other = old; dsk.end = DSK_HDR + W.size(); dsk.bytes = W.size(); dsk.recs = W.count;
  dsk.st.compactions++; dsk.st.compactMs += performance.now() - t0;
}
function dskLiveBytes() { let n = 0; for (const e of dsk.saved.values()) if (e.k === 'f') n += e.size + 64; else n += 64; return n; }
function dskRmTree(p) {
  const kids = dirs.get(p);
  if (kids) for (const n of [...kids]) dskRmTree(p === '/' ? '/' + n : p + '/' + n);
  rmEntry(p);
}
function dskPlace(p) {   // parent directories exist, nothing of another kind is in the way
  const par = p.slice(0, p.lastIndexOf('/')) || '/';
  if (files.has(par)) rmEntry(par);
  mkdirp(par); dirs.get(par).add(p.slice(p.lastIndexOf('/') + 1));
}
// Replay one file's records into the RAM tree. Returns the number of bytes that were valid.
function dskReplay(u8, from, to, dirMeta) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let at = from, n = 0;
  while (at + 8 <= to) {
    const len = dv.getUint32(at, true), crc = dv.getUint32(at + 4, true);
    if (len === 0 || at + 8 + len > to || dskCrc(u8, at + 8, at + 8 + len) !== crc) break;
    let q = at + 8;
    const type = u8[q++], pl = dv.getUint16(q, true); q += 2;
    const p = td.decode(u8.subarray(q, q + pl)); q += pl;
    const rdMeta = () => { const m = { mode: dv.getUint32(q, true), uid: dv.getUint32(q + 4, true), gid: dv.getUint32(q + 8, true), mtime: dv.getFloat64(q + 12, true), ctime: dv.getFloat64(q + 20, true), atime: dv.getFloat64(q + 28, true), flags: dv.getUint32(q + 36, true) }; q += 40; return m; };
    const setF = (f, m) => { f.mode = m.mode; f.uid = m.uid; f.gid = m.gid; f.mtimeMs = m.mtime; f.ctimeMs = m.ctime; f.atimeMs = m.atime; if (m.flags) f.flags = m.flags; else delete f.flags; };
    if (type === DSK_T.DIR) {
      const m = rdMeta(); if (files.has(p)) rmEntry(p); mkdirp(p); dirMeta.set(p, m);
    } else if (type === DSK_T.FILE || type === DSK_T.SYM) {
      const m = rdMeta(); let f;
      if (type === DSK_T.FILE) { const k = dv.getUint32(q, true); q += 4; const data = u8.slice(q, q + k); q += k; f = { data, size: k }; }
      else { const tl = dv.getUint16(q, true); q += 2; f = { data: new Uint8Array(0), size: 0, sym: td.decode(u8.subarray(q, q + tl)) }; q += tl; }
      if (dirs.has(p)) dskRmTree(p);
      dskPlace(p); setF(f, m); files.set(p, f);
    } else if (type === DSK_T.META) {
      const m = rdMeta(); const f = files.get(p); if (f) setF(f, m);
    } else if (type === DSK_T.MOVE) {
      const sl = dv.getUint16(q, true); q += 2; const src = td.decode(u8.subarray(q, q + sl)); q += sl;
      const f = files.get(src);
      if (f) { if (dirs.has(p)) dskRmTree(p); rmEntry(src); dskPlace(p); files.set(p, f); }
    } else if (type === DSK_T.DEL) {
      if (dirs.has(p)) dskRmTree(p); else if (files.has(p)) rmEntry(p);
      for (const k of [...dirMeta.keys()]) if (k === p || k.startsWith(p + '/')) dirMeta.delete(k);
    } else break;
    at += 8 + len; n++;
  }
  return { at, n };
}
async function dskMount(mount, store) {
  const t0 = performance.now();
  const st = { loadMs: 0, readMs: 0, replayMs: 0, syncs: 0, scanMs: 0, encMs: 0, ioMs: 0, compactions: 0, compactMs: 0, errors: 0, last: '', loaded: 0, truncatedAt: -1 };
  let dir, ha, hb;
  try {
    dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(store, { create: true });
    ha = await (await dir.getFileHandle('a.img', { create: true })).createSyncAccessHandle();
    hb = await (await dir.getFileHandle('b.img', { create: true })).createSyncAccessHandle();
  } catch (e) {
    try { ha && ha.close(); } catch (_) {}
    post(`[host] disk image at ${mount} unavailable (${e && e.name || e}): another tab may hold it; ${mount} is RAM-only\n`, 2);
    mkdirp(mount); return;
  }
  const hdr = (h) => { const b = new Uint8Array(DSK_HDR); const n = h.getSize() >= DSK_HDR ? h.read(b, { at: 0 }) : 0; const v = new DataView(b.buffer);
    return n === DSK_HDR && v.getUint32(0, true) === DSK_MAGIC && v.getUint32(12, true) === 1 ? v.getUint32(8, true) : 0; };
  const ga = hdr(ha), gb = hdr(hb);
  let act = { h: ha, name: 'a.img' }, oth = { h: hb, name: 'b.img' }, gen = ga;
  if (gb > ga) { act = { h: hb, name: 'b.img' }; oth = { h: ha, name: 'a.img' }; gen = gb; }
  mkdirp(mount);
  dsk = { mount, store, h: act.h, name: act.name, other: oth, gen, end: DSK_HDR, saved: new Map(), recs: 0, bytes: 0, st, dead: false, busy: false, live: dskLiveBytes };
  if (!gen) { act.h.truncate(0); dskHeader(act.h, 1, true); act.h.flush(); dsk.gen = 1; }
  else {
    const size = act.h.getSize(), u8 = new Uint8Array(size);
    const r0 = performance.now(); act.h.read(u8, { at: 0 }); st.readMs = performance.now() - r0;
    const dirMeta = new Map();
    const p0 = performance.now(); const { at, n } = dskReplay(u8, DSK_HDR, size, dirMeta);
    for (const [p, m] of dirMeta) if (dirs.has(p)) { dirModes.set(p, m.mode & 0o7777); dirOwners.set(p, { uid: m.uid, gid: m.gid }); dirMtimes.set(p, m.mtime); dirCtimes.set(p, m.ctime); if (m.atime) dirAtimes.set(p, m.atime); }
    st.replayMs = performance.now() - p0; st.loaded = n;
    if (at < size) { st.truncatedAt = at; act.h.truncate(at); act.h.flush(); post(`[host] disk image: dropped a torn tail (${size - at} bytes at ${at})\n`, 2); }
    dsk.end = at; dsk.recs = n; dsk.bytes = at - DSK_HDR;
  }
  dsk.saved = dskScan();   // the baseline: what the image holds now
  mountAdd({ path: mount, type: 'disk', source: store, fstype: 'ext4', opts: 'rw' });
  st.loadMs = performance.now() - t0;
  post(`[host] disk image mounted at ${mount} (${dsk.saved.size} entries, ${dsk.end} bytes, ${st.loadMs.toFixed(0)} ms)\n`, 2);
}
function dskStatText() {
  if (!dsk) return 'none\n';
  const s = dsk.st;
  return `mount ${dsk.mount}\nfile ${dsk.name} gen ${dsk.gen}\nbytes ${dsk.end}\nrecords ${dsk.recs}\nentries ${dsk.saved.size}\nload_ms ${s.loadMs.toFixed(1)}\nread_ms ${s.readMs.toFixed(1)}\nreplay_ms ${s.replayMs.toFixed(1)}\nloaded_records ${s.loaded}\ntruncated_at ${s.truncatedAt}\nsyncs ${s.syncs}\nscan_ms ${s.scanMs.toFixed(1)}\nenc_ms ${s.encMs.toFixed(1)}\nio_ms ${s.ioMs.toFixed(1)}\ncompactions ${s.compactions}\ncompact_ms ${s.compactMs.toFixed(1)}\nerrors ${s.errors}\nlast ${s.last}\n`;
}
// ---- end disk image ------------------------------------------------------------------------
