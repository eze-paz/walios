// Browser storage (OPFS) as a backend for fuseDevice: const fs = await opfsBackend({ folder: 'home' }). Run it in a worker.
// Files and folders keep their real names and places in OPFS, so the page (and data walios left there) sees the same files.
// What OPFS cannot hold (mode, owner, times, inode number, links, special files, extended attributes) is in memory and in a journal,
// <folder>/.penguin/meta.0 and meta.1: one JSON line per change, rewritten when it grows. A hard-linked file has its bytes under one name ("home").
//
// A change of names is done in memory and in the journal at once; OPFS follows in the background (a create, move or delete takes it about a
// millisecond). Operations on the same name or file wait for each other. Before a move or delete its intention is in the journal, and the next
// mount finishes what was cut off.
// Opening a file for writing takes Chromium 25 ms on disk, so a new small file (up to 256 KB) goes into memory and, at once, into one data log,
// .penguin/data; its own OPFS file is written in the background. fsync and sync make journal and log durable. Journal lines may be up to 50 ms
// old when the tab dies.
// Small writes (a line at a time, as awk and shells write) are gathered in memory and reach OPFS with the journal, at most 50 ms later, or
// before anything else uses that file (read, truncate, fsync, close, move): each call of OPFS's write() costs Chromium 0.08 ms, Firefox 0.03 ms,
// so one per write() made /tmp four times slower than the disk image, which keeps its files in memory. A write that fails then is the file's
// error, given to its next write or fsync, as Linux does with written-back pages.
//
// Safari's OPFS takes 'a' and 'A' for one file, and lists accented letters in another form. There the first such name in a folder is stored as it is,
// and another one that would meet it gets a stored name of its own (README~1k3f9a.md), kept in the journal.
// On a Mac its path, with Safari's own folders before it, may have 1,024 bytes: a longer one is refused at once with ENAMETOOLONG (about 840 are left).
import { fsError } from './fs-fuse.js';
const IFMT = 0o170000, IFDIR = 0o040000, IFREG = 0o100000, IFLNK = 0o120000, STATE = '.penguin', BS = '';
// OPFS refuses '\' in a name; walios stores the same stand-in
const esc = (n) => (n.includes('\\') ? n.replaceAll('\\', BS) : n), unesc = (n) => (n.includes(BS) ? n.replaceAll(BS, '\\') : n);
const foldKey = (n) => n.normalize('NFD').toUpperCase().toLowerCase().normalize('NFD');
const isDir = (f) => (f.mode & IFMT) === IFDIR, isReg = (f) => (f.mode & IFMT) === IFREG, real = (f) => isDir(f) || isReg(f);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), ms2t = (ms) => [Math.floor(ms / 1000), Math.floor((ms % 1000) * 1e6)];
let lastT = 0; const now = () => { let t = performance.timeOrigin + performance.now(); if (t <= lastT) t = lastT + 0.001; lastT = t; return ms2t(t); };
const b64 = (u) => { let s = ''; for (const b of u) s += String.fromCharCode(b); return btoa(s); }, unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const after = (p, fn) => (p ? p.then(fn) : fn());

/** One Linux per folder: a second tab gets an error instead of a broken journal. A page that was just reloaded may need a moment to let go. */
async function onlyOne(key) {
  if (!globalThis.navigator?.locks) return;
  for (let i = 0; ; i++) {
    if (await new Promise((r) => navigator.locks.request(key, { ifAvailable: true }, (l) => { r(!!l); return l ? new Promise(() => {}) : undefined; }))) return;
    if (i > 100) throw Object.assign(new Error('this storage folder is in use by another tab'), { name: 'NoModificationAllowedError' });
    await sleep(50);
  }
}

/** folder: '' is all of OPFS. recheck: ms after which a file that the page could have changed is looked at again (Infinity: only Linux writes here). */
export async function opfsBackend({ folder = '', recheck = 2000, idleClose = 200, stats = {} } = {}) {
  let top = await navigator.storage.getDirectory(); for (const p of folder.split('/').filter(Boolean)) top = await top.getDirectoryHandle(p, { create: true });
  await onlyOne('penguin-fs:' + folder);
  const st = await top.getDirectoryHandle(STATE, { create: true });
  Object.assign(stats, { opfsOps: 0, journalBytes: 0, errors: 0, external: 0, opens: 0 });

  // ---- inodes ----
  const inodes = new Map(), started = now(); let nextIno = 2;
  function inode(ino, mode, t = now()) {
    const f = { ino, mode, uid: 0, gid: 0, at: t, mt: t, ct: t, nlink: 1, size: 0, rdev: 0, target: null, x: null,
      par: null, name: '', more: null, loc: null,           // home (loc: where OPFS has it at this moment), and the other names of a hard-linked file as [folder, name]
      j: false, wall: 0,                                    // in the journal; when it was last written there
      h: null, busy: null, sah: null, opening: null, used: 0, err: null,   // OPFS handle, its running operation, the open file
      known: false, own: false, lm: undefined, seen: 0, hint: false, looking: null, closed: 0,   // what we know about the file in OPFS
      held: 0, gone: false, moves: 0, gd: null, gn: '', trashed: false, done: null, id: null, mem: null, pend: null, F: null, unsynced: false,   // mem: contents not yet in their own OPFS file; F: the browser's snapshot
      ents: (mode & IFMT) === IFDIR ? new Map() : null, loaded: false, loading: null, listed: 0, arr: null, cookie: 3, names: null, ghosts: null };
    f.id = { f }; inodes.set(ino, f); return f;             // id: what Linux knows the file by; a new one when somebody else changed the file
  }
  const root = inode(1, IFDIR | 0o755, started); root.h = top; root.j = true; root.par = root;
  const put = (d, n, f, ok) => { d.ents.set(n, { name: n, f, cookie: d.cookie++, ok }); d.arr = null; };   // ok: it is in OPFS
  const cut = (d, n) => { d.ents.delete(n); d.arr = null; };
  let folds = false;   // this browser's OPFS ignores case; then d.owner: key -> the name stored under it, d.alias: name -> what it is stored as
  const stored = (d, n) => d.alias?.get(n) ?? esc(n);
  const named = (d, s) => (folds ? d.owner?.get(foldKey(s)) ?? unesc(s).normalize('NFC') : unesc(s));
  const lives = (d, n) => { const f = d.ents.get(n)?.f; return (d === root && n === STATE) || !!f && real(f) && f.par === d && f.name === n; };
  /** Before a name is written to OPFS. Returns the names whose operations have to end first. */
  function claim(d, n) { if (!folds) return []; const own = d.owner ??= new Map(), k = foldKey(esc(n)), o = own.get(k); let a = d.alias?.get(n);
    if (!a) { if (o === undefined || o === n || !lives(d, o)) { own.set(k, n); if (o === undefined || o === n) return []; ghostAway(d, o); return [[d, o]]; }
      const i = n.lastIndexOf('.'), ext = i > 0 && n.length - i < 12 ? n.slice(i) : ''; let h = 7; for (const c of n) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
      do a = esc([...n.slice(0, n.length - ext.length)].slice(0, 40).join('') + '~' + (h++).toString(36) + ext); while (own.has(foldKey(a))); (d.alias ??= new Map()).set(n, a); }
    own.set(foldKey(a), n); add(['a', d.ino, n, a]); return []; }
  let longest = Infinity; const bytes = (n) => te.encode(n.normalize('NFD')).length;
  const deep = (f) => { let m = 0; if (f.ents) for (const e of f.ents.values()) if (real(e.f)) m = Math.max(m, 1 + bytes(stored(f, e.name)) + deep(e.f)); return m; };
  const fits = (d, n, f) => { if (longest !== Infinity && bytes(pathOf(d, n)) + (f ? deep(f) : 0) > longest) throw fsError('ENAMETOOLONG'); };
  const pathOf = (d, n) => { const p = [stored(d, n)]; for (let x = d; x !== root; x = x.par) p.unshift(stored(x.par, x.name)); return p.join('/'); };
  const same = (d, n) => (m) => m[0] === d && m[1] === n;
  function name(f, d, n) { if (!f.par) { f.par = d; f.name = n; } else if (!(f.par === d && f.name === n)) (f.more ??= []).push([d, n]); f.nlink = 1 + (f.more?.length || 0); }
  function unname(f, d, n) {
    if (f.par === d && f.name === n) { const m = f.more?.shift(); if (m) [f.par, f.name] = m; else { f.nlink = 0; f.gone = true; inodes.delete(f.ino); return; } }
    else if (f.more) f.more = f.more.filter((m) => !same(d, n)(m));
    f.nlink = 1 + (f.more?.length || 0);
  }
  function rehome(f, d, n) { if (f.par === d && f.name === n) return; const old = [f.par, f.name]; f.more = [...(f.more || []).filter((m) => !same(d, n)(m)), old]; f.par = d; f.name = n; }

  // ---- journal ----
  const te = new TextEncoder(), dirty = new Set(), intents = new Map(); let gen = 0, log = null, spare = null, logPos = 0, buf = [], timer = null, live = 0, nextIntent = 1;
  const gathered = new Set(); let pend = new Uint8Array(1 << 16), pendN = 0;   // open files with small writes not in OPFS yet (f.wb); data log bytes not written yet (they end at dataPos)
  const irec = (f) => { const r = ['i', f.ino, f.mode, f.uid, f.gid, f.at, f.mt, f.ct, f.size, f.wall];
    if (f.target !== null || f.rdev || f.x?.size) r.push({ t: f.target ?? undefined, r: f.rdev || undefined, x: f.x?.size ? [...f.x].map(([k, v]) => [k, b64(v)]) : undefined }); return r; };
  const later = () => { timer ??= setTimeout(() => { try { commit(); } catch (e) { stats.errors++; console.error('[opfs] journal: ' + e.message); } }, 50); };
  const add = (r) => { buf.push(r); later(); };
  const persist = (f) => { if (f.j) return; f.j = true; dirty.add(f); for (const [d, n] of [[f.par, f.name], ...(f.more || [])]) { persist(d); buf.push(['e', d.ino, n, f.ino, 1]); } };   // only what Linux changed is in the journal
  const touch = (f) => { if (f.gone) return; persist(f); dirty.add(f); later(); };
  function commit() {
    if (timer) { clearTimeout(timer); timer = null; } for (const f of gathered) wbFlush(f); logFlush(); if (!buf.length && !dirty.size) return;
    const w = Date.now(); let s = ''; for (const f of dirty) if (!f.gone) { f.wall = w; s += JSON.stringify(irec(f)) + '\n'; }
    for (const r of buf) s += JSON.stringify(r) + '\n';
    const b = te.encode(s); if (log.write(b, { at: logPos }) !== b.length) throw fsError('ENOSPC'); dirty.clear(); buf = []; logPos += b.length; stats.journalBytes = logPos;
    if (logPos > 1 << 20 && logPos > live * 3) compact();
  }
  function compact() {
    let s = JSON.stringify(['begin', gen + 1, nextIno]) + '\n' + JSON.stringify(irec(root)) + '\n'; const did = new Set();
    const walk = (d) => { for (const e of d.ents.values()) { const f = e.f; if (!f.j) continue; if (!did.has(f)) { did.add(f); s += JSON.stringify(irec(f)) + '\n'; } s += JSON.stringify(['e', d.ino, e.name, f.ino, e.ok ? 1 : 0]) + '\n'; if (d.alias?.has(e.name)) s += JSON.stringify(['a', d.ino, e.name, d.alias.get(e.name)]) + '\n'; if (f.ents) walk(f); } };
    walk(root); for (const f of did) if (f.more?.length) s += JSON.stringify(['h', f.ino, f.par.ino, f.name]) + '\n';
    for (const f of unsaved) if (!f.gone) { data.write(f.mem.subarray(0, f.size), { at: dataPos }); s += JSON.stringify(['t', f.ino, 0]) + '\n' + JSON.stringify(['w', f.ino, 0, f.size, dataPos]) + '\n'; dataPos += f.size; }
    data.flush(); for (const [k, r] of intents) s += JSON.stringify([...r, k]) + '\n'; s += '["end"]\n';
    const b = te.encode(s); spare.truncate(0); if (spare.write(b, { at: 0 }) !== b.length) { spare.truncate(0); return false; }
    spare.flush(); gen++; [log, spare] = [spare, log]; logPos = live = b.length; spare.truncate(0); spare.flush(); return true;
  }
  const openRetry = async (h, opt, ms = 5000) => { for (const t0 = Date.now(); ;) { try { return await h.createSyncAccessHandle(opt); } catch (e) { if (!/NoModification|InvalidState/.test(e.name) || Date.now() - t0 > ms) throw e; await sleep(20); } } };

  // Moves a file or folder inside OPFS. Chromium cannot move folders: then every file in it is moved.
  async function moveAny(h, d, n, d2, n2) {
    if (h.kind === 'file') return h.move(d2, n2);
    if (typeof h.move === 'function') { try { await h.move(d2, n2); return; } catch (e) { if ((folds && foldKey(n) === foldKey(n2) && await d.isSameEntry(d2)) || !/TypeError|NotSupported|InvalidModification|NotAllowed|InvalidState/.test(e.name)) throw e; } }
    const to = await d2.getDirectoryHandle(n2, { create: true }), l = []; for await (const [k, c] of h.entries()) l.push([k, c]);
    for (let i = 0; i < l.length; i += 32) await Promise.all(l.slice(i, i + 32).map(([k, c]) => moveAny(c, h, k, to, k)));
    await d.removeEntry(n, { recursive: true });
  }

  const SMALL = 256 << 10, data = await openRetry(await st.getFileHandle('data', { create: true })), unsaved = new Set(); let dataPos = data.getSize();
  { const has = (n) => st.getFileHandle(n).then(() => true, () => false); await st.getFileHandle('\u00fc', { create: true }); folds = await has('DATA') || await has('u\u0308');
    if (folds) { await st.removeEntry('probe', { recursive: true }).catch(() => {}); let d = await st.getDirectoryHandle('probe', { create: true }), n = STATE.length + 6, lo = 0, hi = 201; const ok = (p) => p.then((h) => h, () => null);
      for (let h; n < 4096 && (h = await ok(d.getDirectoryHandle('p'.repeat(200), { create: true }))); n += 201) d = h;
      if (n < 4096) { while (hi - lo > 1) { const k = (lo + hi) >> 1; if (await ok(d.getFileHandle('q'.repeat(k), { create: true }))) lo = k; else hi = k; } longest = n + 1 + lo - 10; }   // 10: a name of its own may be longer
      await st.removeEntry('probe', { recursive: true }).catch(() => {}); } }
  { // read the newest complete journal
    const logs = [];
    for (const i of [0, 1]) {
      const s = await openRetry(await st.getFileHandle('meta.' + i, { create: true })), b = new Uint8Array(s.getSize()); s.read(b, { at: 0 });
      const L = new TextDecoder().decode(b).split('\n'); let g = 0; try { const h = JSON.parse(L[0] || '[]'); if (h[0] === 'begin' && L.includes('["end"]')) g = h[1]; } catch {} logs.push({ s, g, L });
    }
    logs.sort((a, b) => b.g - a.g); log = logs[0].s; spare = logs[1].s; gen = logs[0].g; const open = new Map();
    if (gen) for (const l of logs[0].L) {
      if (!l) continue; let r; try { r = JSON.parse(l); } catch { break; }   // a torn last line ends it
      const D = (i) => { const d = inodes.get(i); return d?.ents ? d : null; };
      switch (r[0]) {
        case 'begin': nextIno = Math.max(nextIno, r[2]); break;
        case 'i': { const f = inodes.get(r[1]) || inode(r[1], r[2]); if (r[1] < 2 ** 40) nextIno = Math.max(nextIno, r[1] + 1); f.j = true; [, , f.mode, f.uid, f.gid, f.at, f.mt, f.ct, f.size, f.wall] = r;
          const o = r[10] || {}; f.target = o.t ?? null; f.rdev = o.r || 0; f.x = o.x ? new Map(o.x.map(([k, v]) => [k, unb64(v)])) : null; break; }
        case 'e': { const d = D(r[1]), f = inodes.get(r[3]); if (d && f) { put(d, r[2], f, !!r[4]); name(f, d, r[2]); } break; }
        case 'd': { const d = D(r[1]), e = d?.ents.get(r[2]); if (e) { cut(d, r[2]); unname(e.f, d, r[2]); } break; }
        case 'c': { const f = inodes.get(r[1]), e = f?.par?.ents.get(f.name); if (f) f.wall = r[2]; if (e) e.ok = true; break; }
        case 'l': { const f = inodes.get(r[1]); if (f) f.wall = r[2]; break; }   // we wrote it later than its 'i' line says
        case 'h': { const f = inodes.get(r[1]), d = D(r[2]); if (f && d) rehome(f, d, r[3]); break; }
        case 's': { const d1 = D(r[1]), d2 = D(r[3]), a = d1?.ents.get(r[2]), b = d2?.ents.get(r[4]); if (a && b) exchange(d1, r[2], a.f, d2, r[4], b.f); break; }
        case 'a': { const d = D(r[1]); if (d) (d.alias ??= new Map()).set(r[2], r[3]); break; }
        case 'x': case 'm': { const k = r[r.length - 1]; open.set(k, r); nextIntent = Math.max(nextIntent, k + 1); break; }
        case 'y': open.delete(r[1]); break;
        case 't': case 'w': { const f = inodes.get(r[1]); if (f) (f.pend ??= []).push(r); break; }
        case 'v': { const f = inodes.get(r[1]); if (f) { f.pend = null; f.wall = r[2]; } break; }
      }
    }
    for (const f of inodes.values()) if (f.pend) { f.size = 0; f.mem = new Uint8Array(0); for (const r of f.pend) { if (r[0] === 't') memSize(f, r[2]); else { memSize(f, Math.max(f.size, r[2] + r[3])); data.read(f.mem.subarray(r[2], r[2] + r[3]), { at: r[4] }); } } f.pend = null; f.known = true; unsaved.add(f); }
    for (const f of [...inodes.values()]) if (!f.par) inodes.delete(f.ino);
    for (const d of inodes.values()) if (d.alias) for (const n of d.alias.keys()) if (!d.ents.has(n)) d.alias.delete(n);
    if (folds) { root.owner = new Map([[foldKey(STATE), STATE]]); for (const d of inodes.values()) if (d.ents) for (const e of d.ents.values()) if (lives(d, e.name)) (d.owner ??= new Map()).set(foldKey(stored(d, e.name)), e.name); }
    const at = async (p, make) => { const a = p.split('/'), n = a.pop(); let d = top; for (const x of a) d = await d.getDirectoryHandle(x, { create: make }); return [d, n]; };
    const get = async (d, n) => { try { return await d.getFileHandle(n); } catch (e) { if (e.name === 'TypeMismatchError') return d.getDirectoryHandle(n); throw e; } };
    for (const r of open.values()) {
      try { const [d, n] = await at(r[1]); if (r[0] === 'x') await d.removeEntry(n, { recursive: true }); else { const h = await get(d, n), [d2, n2] = await at(r[2], true); await moveAny(h, d, n, d2, n2); } }
      catch (e) { if (e.name !== 'NotFoundError') console.warn('[opfs] could not finish ' + r[0] + ' ' + r[1] + ': ' + e.name); }
    }
    stats.recovered = open.size; try { await st.removeEntry('trash', { recursive: true }); } catch {}
    if (!compact()) throw fsError('ENOSPC', 'no room for the journal');
  }
  for (const f of unsaved) if (f.gone) unsaved.delete(f);
  const trash = await st.getDirectoryHandle('trash', { create: true });
  function exchange(d1, n1, f, d2, n2, g) {
    const ok1 = d1.ents.get(n1).ok, ok2 = d2.ents.get(n2).ok, re = (x, od, on, nd, nn) => { if (x.par === od && x.name === on) { x.par = nd; x.name = nn; } else x.more = x.more.map((m) => (same(od, on)(m) ? [nd, nn] : m)); };
    cut(d1, n1); cut(d2, n2); re(f, d1, n1, d2, n2); re(g, d2, n2, d1, n1); put(d2, n2, f, ok1); put(d1, n1, g, ok2);
  }

  // ---- OPFS follows ----
  const note = (d, n) => { const m = d.recent ??= new Map(); if (m.size > 5000) m.clear(); m.set(n, performance.now()); }; let moved = -1e9;   // what we did in OPFS lately, to know our own changes in the browser's notices
  const ours = (d, n) => performance.now() - moved < 1000 || performance.now() - (d.recent?.get(n) ?? -1e9) < 1000 || !!d.names?.has(n) || !!d.ghosts?.has(n) || !!d.ents.get(n)?.f.own;
  const running = new Set(); let walls = 0, wall = null;   // wall: a folder is being moved or removed, everything later waits for it
  const oops = (f) => (e) => { stats.errors++; (stats.log ??= []).push((f ? f.name + ': ' : '') + e.name + ' ' + e.message + ' ' + String(e.stack).split('\n').slice(1, 4).join(' ').replace(/https?:\/\/[^/]*/g, '')); if (stats.log.length > 10) stats.log.shift(); console.error('[opfs] ' + (f ? f.name + ': ' : '') + e.name + ' ' + e.message, e); if (f) f.err = e; };
  const track = (p) => { running.add(p); const end = () => running.delete(p); p.then(end, end); return p; };
  // The end of an operation is written before the next one on that name starts: otherwise a new mount could repeat it on a newer file.
  const intent = (...r) => { const k = nextIntent++; intents.set(k, r); buf.push([...r, k]); commit(); return () => { intents.delete(k); buf.push(['y', k]); commit(); }; };
  function phys(keys, f, fn) {
    const w = [wall, f?.busy, ...keys.map(([d, n]) => d.names?.get(n))].filter(Boolean); stats.opfsOps++; if (f) f.moves++;
    const p = (async () => { if (w.length) await Promise.all(w); await fn(); })().catch(oops(f)).then(() => { if (f) f.moves++; for (const [d, n] of keys) { note(d, n); if (d.names?.get(n) === p) d.names.delete(n); } if (f?.busy === p) f.busy = null; });
    for (const [d, n] of keys) (d.names ??= new Map()).set(n, p); if (f) f.busy = p; return track(p);
  }
  function alone(fn) { const w = [...running]; stats.opfsOps++; walls++; const p = (async () => { await Promise.all(w.map((x) => x.catch(() => {}))); await fn(); })().catch(oops()).then(() => { walls++; moved = performance.now(); if (wall === p) wall = null; }); wall = p; return track(p); }
  // Linux does not wait for OPFS (what is still to do is in the journal) unless far too much is open.
  const room = () => (running.size > 20000 ? Promise.race(running) : undefined);
  const dirH = async (d) => { while (!d.h && d.busy) await d.busy; return handle(d); };
  const find = async (d, n, dir) => { const h = await dirH(d); return dir ? h.getDirectoryHandle(n) : h.getFileHandle(n); };   // n: as stored
  const handle = async (f) => { while (!f.h) { const m = mark(f), h = await find(...(f.loc || [f.par, stored(f.par, f.name)]), isDir(f)); if (mark(f) === m) f.h = h; } return f.h; };   // moved while we looked: that handle is wrong already
  // A moved folder: the handles of everything in it are wrong, also of what left it while it was moving (so: collected before and after).
  const within = (f, s = new Set()) => { s.add(f); if (f.ents) for (const g of [...[...f.ents.values()].filter((e) => e.f.par === f).map((e) => e.f), ...(f.ghosts?.values() || [])]) within(g, s); return s; };
  const forget = (...sets) => { for (const s of sets) for (const f of s) f.h = null; };
  const close = (f) => { if (f.sah) { wbFlush(f); f.wb = null; f.sah.close(); f.sah = null; f.closed = Date.now(); if (f.own && !f.gone) { f.wall = f.closed; add(['l', f.ino, f.wall]); note(f.par, f.name); } } opened.delete(f); };
  const shut = async (f) => { if (f.opening) await f.opening.catch(() => {}); close(f); };
  /** Before a folder moves: deleted files that are still open leave it (their place is in the journal as a path), and all that is in it is returned. */
  const clear = (f) => { const w = within(f); for (const d of w) for (const n of [...(d.ghosts?.keys() || [])]) ghostAway(d, n); return w; };

  function create(d, n, f) { f.known = true; f.own = true; const wait = claim(d, n), s = stored(d, n); f.loc = [d, s]; ghostAway(d, n);
    phys([[d, n], ...wait], f, async () => { const dh = await dirH(d); f.h = isDir(f) ? await dh.getDirectoryHandle(s, { create: true }) : await dh.getFileHandle(s, { create: true }); const e = f.par.ents.get(f.name); if (e?.f === f) { e.ok = true; f.wall = f.closed = Date.now(); add(['c', f.ino, f.wall]); } }); }
  // Not found, but a move began meanwhile: the name in memory was ahead of OPFS. Look again after the move.
  const mark = (f) => f.moves + ':' + walls, early = (e, f, m) => e.name === 'NotFoundError' && mark(f) !== m;
  // A deleted file stays where it is until Linux has let go of it, or until its name is wanted again.
  function ghost(d, n, f) { f.gone = true; f.gd = d; f.gn = n; (d.ghosts ??= new Map()).set(n, f); f.done = intent('x', pathOf(d, n)); if (!f.held) burn(f); }
  function burn(f) {
    if (f.mem) { f.mem = null; memDone(f); }
    if (f.trashed) { phys([], f, async () => { await shut(f); await trash.removeEntry(String(f.ino)); }); return; } if (!f.gd) return;
    const d = f.gd, n = f.gn, s = stored(d, n); f.gd = null; d.ghosts.delete(n); phys([[d, n]], f, async () => { await shut(f); try { await (await dirH(d)).removeEntry(s); } catch (e) { if (e.name !== 'NotFoundError') throw e; } f.done(); });
  }
  function ghostAway(d, n) { const f = d.ghosts?.get(n); if (!f) return; if (!f.held) return burn(f); d.ghosts.delete(n); f.gd = null; f.trashed = true;
    phys([[d, n]], f, async () => { const h = await handle(f); await shut(f); await h.move(trash, String(f.ino)); f.h = h; f.loc = [{ h: trash }, String(f.ino)]; f.done(); }); }
  function follow(f, d1, n1, d2, n2) { const wait = claim(d2, n2), s1 = stored(d1, n1), s2 = stored(d2, n2), done = intent('m', pathOf(d1, n1), pathOf(d2, n2)); ghostAway(d2, n2);
    if (isDir(f)) { const w = clear(f); alone(async () => { for (const x of w) await shut(x); await moveAny(await handle(f), await dirH(d1), s1, await dirH(d2), s2); f.loc = [d2, s2]; forget(w, within(f)); done(); }); }
    else phys([[d1, n1], [d2, n2], ...wait], f, async () => { const h = await handle(f); await shut(f); await h.move(await dirH(d2), s2); f.h = h; f.loc = [d2, s2]; done(); }); }
  function rmFolder(d, n, f) { cut(d, n); persist(d); if (f.j) add(['d', d.ino, n]); for (const g of [...(f.ghosts?.keys() || [])]) ghostAway(f, g); f.gone = true; f.nlink = 0; inodes.delete(f.ino);
    const s = stored(d, n), done = intent('x', pathOf(d, n)); alone(async () => { try { await (await dirH(d)).removeEntry(s, { recursive: true }); } catch (e) { if (e.name !== 'NotFoundError') throw e; } done(); }); }
  function swap(d1, n1, f, d2, n2, g) {
    const p1 = pathOf(d1, n1), p2 = pathOf(d2, n2), s1 = stored(d1, n1), s2 = stored(d2, n2), h1 = real(f) && f.par === d1 && f.name === n1, h2 = real(g) && g.par === d2 && g.name === n2, t = 'swap' + nextIntent;
    exchange(d1, n1, f, d2, n2, g); add(['s', d1.ino, n1, d2.ino, n2]); for (const x of [f, g]) { x.ct = now(); touch(x); } tick(d1); if (d2 !== d1) tick(d2); ghostAway(d1, n1); ghostAway(d2, n2); const w = [clear(f), clear(g)];
    if (h1) claim(d2, n2); if (h2) claim(d1, n1); const e1 = stored(d1, n1), e2 = stored(d2, n2), i1 = h1 && intent('m', p1, STATE + '/' + t), i2 = h2 && intent('m', p2, pathOf(d1, n1)), i3 = h1 && intent('m', STATE + '/' + t, pathOf(d2, n2));
    alone(async () => { const D1 = await dirH(d1), D2 = await dirH(d2), get = (d, n, x) => (isDir(x) ? d.getDirectoryHandle(n) : d.getFileHandle(n)); for (const x of [...w[0], ...w[1]]) await shut(x);
      if (h1) { await moveAny(await get(D1, s1, f), D1, s1, st, t); i1(); } if (h2) { await moveAny(await get(D2, s2, g), D2, s2, D1, e1); i2(); } if (h1) { await moveAny(await get(st, t, f), st, t, D2, e2); i3(); }
      if (h1) f.loc = [d2, e2]; if (h2) g.loc = [d1, e1]; forget(...w, within(f), within(g)); });
  }

  // ---- small new files: in memory and in the data log until they have their own OPFS file ----
  let memBytes = 0, saving = 0, saver = null, waiters = [];
  function memSize(f, n) { if (n > f.mem.length) { const b = new Uint8Array(Math.max(n, f.mem.length * 2)); b.set(f.mem.subarray(0, f.size)); f.mem = b; } else if (n < f.size) f.mem.fill(0, n, f.size); f.size = n; }
  const inMem = (f, end) => !f.gone && end <= SMALL && (f.mem || (f.known && f.size === 0 && !f.sah && !f.opening));
  const memStart = (f) => { if (!f.mem) { f.mem = new Uint8Array(0); unsaved.add(f); saveLater(100); } };
  function memWrite(f, off, segs, len) { memStart(f); const old = f.size; memSize(f, Math.max(old, off + len)); let o = off; for (const p of segs) { f.mem.set(p, o); o += p.length; }
    if (pendN + len > 1 << 20) try { logFlush(); } catch (e) { memSize(f, old); throw e; }
    if (pendN + len > pend.length) { const b = new Uint8Array(Math.max(pendN + len, pend.length * 2)); b.set(pend.subarray(0, pendN)); pend = b; }
    pend.set(f.mem.subarray(off, off + len), pendN); pendN += len; buf.push(['w', f.ino, off, len, dataPos]); dataPos += len; memBytes += len; later(); return len; }
  /** The data log's gathered bytes into OPFS (before the journal lines that point at them). */
  function logFlush() { if (!pendN) return; if (data.write(pend.subarray(0, pendN), { at: dataPos - pendN }) !== pendN) throw fsError('ENOSPC'); pendN = 0; if (pend.length > 1 << 20) pend = new Uint8Array(1 << 16); }
  /** An open file's gathered small writes into OPFS. */
  function wbFlush(f) { const w = f.wb; gathered.delete(f); if (!w || !w.n) return; const n = w.n; w.n = 0; if (!f.sah) { f.err = fsError('EIO'); return; }
    try { if (move(f.sah, w.b.subarray(0, n), w.at, true) !== n) f.err = fsError('ENOSPC'); } catch (e) { f.err = e; } }
  function memDone(f) { f.mem = null; unsaved.delete(f); if (!unsaved.size && dataPos) { commit(); dataPos = 0; memBytes = 0; } else if (memBytes > 0) memBytes = Math.max(0, memBytes - f.size); for (const w of waiters.splice(0)) w(); }
  function saveLater(ms) { saver ??= setTimeout(() => { saver = null; for (const f of unsaved) { if (saving >= 4) break; if (f.saving) continue; f.saving = true; saving++; using(f, () => 0).catch((e) => { if (!f.gone) oops(f)(e); }).finally(() => { f.saving = false; saving--; if (unsaved.size) saveLater(f.mem ? 1000 : 0); }); } }, ms); }

  // ---- open files: one handle each, closed when idle so that the page can write the file too ----
  const opened = new Set(); let sweeper = null;
  function sweep() { sweeper = null; const t = performance.now(); for (const f of opened) if (t - f.used > idleClose) close(f); if (opened.size) sweeper = setTimeout(sweep, idleClose); }
  async function open(f) {
    for (;;) { if (f.gone && !f.gd && !f.trashed) throw fsError('ESTALE');
      if (wall) { await wall; continue; } if (f.busy) { await f.busy; continue; } if (f.sah) return; if (f.opening) { await f.opening; continue; } if (f.err) { const e = f.err; f.err = null; throw e; }
      if (opened.size > 100) for (const g of opened) { if (!g.opening) { close(g); break; } }
      const m = mark(f); f.opening = (async () => { f.sah = await openRetry(await handle(f), { mode: 'readwrite-unsafe' }); stats.opens++; if (!f.mem) f.size = f.sah.getSize(); f.known = true; f.used = performance.now(); opened.add(f); sweeper ??= setTimeout(sweep, idleClose); })().finally(() => { f.opening = null; });
      try { await f.opening; } catch (e) { if (!early(e, f, m)) throw e; }
    }
  }
  /** Runs fn(handle) at once when the file is open, else as soon as it is; nothing can close it in between. */
  const using = (f, fn, gather) => { f.used = performance.now(); f.F = null; /* a snapshot taken before a write through the handle is out of date */ if (!f.sah || f.busy) return open(f).then(() => using(f, fn, gather));
    if (!gather) wbFlush(f);   // whatever uses the file sees its gathered writes
    if (f.mem) { const s = f.sah, b = f.mem.subarray(0, f.size); s.truncate(0); if (s.write(b, { at: 0 }) !== b.length) throw fsError('ENOSPC'); f.own = f.unsynced = true; f.wall = Date.now(); buf.push(['v', f.ino, f.wall]); later(); memDone(f); } return fn(f.sah); };
  /** A small file that is not open: the browser's snapshot, several times cheaper than opening it. */
  async function snapshot(f, off, segs) { for (let i = 0; ; i++) { while (wall || f.busy) await (wall || f.busy); if (f.mem || f.sah) return read(f, off, segs);
      try { const F = f.F || await (await handle(f)).getFile(); f.F = null; const b = new Uint8Array(await F.arrayBuffer()); if (f.mem || f.sah) return read(f, off, segs); return copyOut(b, b.length, off, segs); } catch (e) { if (i > 2) throw e; } } }
  const copyOut = (b, size, off, segs) => { let n = 0; for (const p of segs) { const k = Math.max(0, Math.min(p.length, size - off - n)); p.set(b.subarray(off + n, off + n + k)); n += k; if (k < p.length) break; } return n; };
  function read(f, off, segs) { if (f.mem) return copyOut(f.mem, f.size, off, segs); if (!f.sah && !f.gone && f.size <= SMALL) return snapshot(f, off, segs); return using(f, (s) => { let n = 0; for (const p of segs) { const k = move(s, p, off + n, false); n += k; if (k < p.length) break; } return n; }); }
  // A browser that refuses shared memory in read() and write() gets a buffer of our own.
  let sharedOk = true, tmp = null, watched = false;
  function move(s, p, at, write) {
    if (sharedOk) try { return write ? s.write(p, { at }) : s.read(p, { at }); } catch (e) { if (e.name !== 'TypeError') throw e; sharedOk = false; }
    tmp ??= new Uint8Array(1 << 20); let n = 0; while (n < p.length) { const t = tmp.subarray(0, Math.min(tmp.length, p.length - n)); if (write) t.set(p.subarray(n, n + t.length)); const k = write ? s.write(t, { at: at + n }) : s.read(t, { at: at + n }); if (!write) p.set(t.subarray(0, k), n); n += k; if (k < t.length) break; } return n;
  }

  // ---- what others changed ----
  const stale = (f) => !f.mem && (!f.known || (!f.sah && !f.busy && !f.opening && !f.gone && performance.now() - f.seen > (f.hint ? 0 : recheck)));
  const look = (f) => f.looking ||= (async () => { let m;
    try { while (wall || f.busy) await (wall || f.busy); m = mark(f); if (f.sah || f.gone || f.mem) { f.known = true; return; }
      await track((async () => { const first = f.lm === undefined, own = f.own; f.own = false; f.hint = false; const F = await (await handle(f)).getFile(); if (f.sah || f.own || f.gone || f.mem) return; f.F = F;
        const other = !F.size && !f.size && (own || f.j) ? false : own ? F.size !== f.size || F.lastModified > f.closed + 100 : first ? !f.j || F.size !== f.size || F.lastModified > f.wall + 1500 : F.lastModified !== f.lm || F.size !== f.size;
        f.lm = F.lastModified; f.known = true; f.seen = performance.now(); if (!other) return;
        f.size = F.size; f.mt = f.ct = ms2t(F.lastModified); if (!f.j) f.at = f.mt; if (!first || own) { stats.external++; f.id = { f }; } if (f.j) touch(f); })());
    } catch (e) { if (e.name !== 'NotFoundError') throw e; if (mark(f) !== m) { f.looking = null; if (!f.gone) await look(f); return; } if (!f.gone) vanish(f); throw fsError('ENOENT'); } finally { f.looking = null; } })();
  function vanish(f) { for (const [d, n] of [[f.par, f.name], ...(f.more || [])]) if (d.ents.get(n)?.f === f) { cut(d, n); if (f.j) add(['d', d.ino, n]); d.mt = d.ct = now(); } stats.external++; f.gone = true; f.nlink = 0; inodes.delete(f.ino); }
  // the inode number of a file that nobody changed yet: from its path, so it is the same after a reload
  const hash = (s) => { let a = 0x811c9dc5, b = 0x1234567; for (let i = 0; i < s.length; i++) { a = Math.imul(a ^ s.charCodeAt(i), 16777619); b = Math.imul(b ^ s.charCodeAt(i), 0x5bd1e995) ^ (b >>> 13); } return 2 ** 40 + (a >>> 0) * 1024 + (b & 1023); };
  function adopt(d, n, h) { const e = d.ents.get(n), dir = h.kind === 'directory';   // true: it is new here
    if (e) { if (!real(e.f)) return false; if (isDir(e.f) === dir) { if (e.f.par === d && e.f.name === n) { e.f.h ||= h; e.f.loc = [d, stored(d, n)]; } e.ok = true; return false; } vanish(e.f); }
    let ino = hash(pathOf(d, n)); while (inodes.has(ino)) ino++; const f = inode(ino, dir ? IFDIR | 0o755 : IFREG | 0o644, started); f.h = h; f.loc = [d, stored(d, n)]; put(d, n, f, true); name(f, d, n); if (folds) (d.owner ??= new Map()).set(foldKey(esc(n)), n); return true; }
  const load = (d) => d.loading ||= (async () => {
    try { if (wall) await wall; while (d.busy) await d.busy; if (d.gone) return;
      await track((async () => { const dh = await handle(d), was = [...d.ents.values()], busy = new Set(d.names?.keys()), found = new Map(); for await (const [n, h] of dh.entries()) found.set(named(d, n), h); if (d === root) found.delete(STATE);
        const skip = (n) => busy.has(n) || d.names?.has(n) || d.ghosts?.has(n); let changed = false;
        for (const [n, h] of found) if (!skip(n) && adopt(d, n, h)) changed = true;
        for (const e of was) if (d.ents.get(e.name) === e && !found.has(e.name) && real(e.f) && e.f.par === d && e.f.name === e.name && !skip(e.name)) { if (e.ok) { vanish(e.f); changed = true; } else { if (!e.f.mem) e.f.size = 0; create(d, e.name, e.f); } }
        if (changed && d.loaded) { d.mt = d.ct = now(); stats.external++; } d.loaded = true; d.hint = false; d.listed = performance.now(); })());
    } catch (e) { if (e.name === 'NotFoundError' && d !== root) { if (!d.gone) vanish(d); throw fsError('ENOENT'); } throw e; } finally { d.loading = null; } })();
  const fresh = (d) => (d.gone || (d.loaded && !d.hint && performance.now() - d.listed <= recheck) ? null : load(d));
  /** Looks at one name in OPFS. */
  const probe = (d, n) => track((async () => { if (wall) await wall; while (d.busy) await d.busy; if (d.gone || d.names?.has(n) || d.ghosts?.has(n)) return; const e = d.ents.get(n); if (e && (!real(e.f) || e.f.par !== d || e.f.name !== n || !e.ok)) return;
    if (e && !e.f.ents) { if (!e.f.sah && !e.f.mem) { e.f.hint = true; await look(e.f).catch(() => {}); } return; }
    let h = null; const dh = await handle(d); try { h = await dh.getFileHandle(stored(d, n)); } catch (x) { if (x.name === 'TypeMismatchError') h = await dh.getDirectoryHandle(stored(d, n)).catch(() => null); }
    if (d.gone || wall || d.ents.get(n) !== e || d.names?.has(n) || d.ghosts?.has(n)) return; if (h ? adopt(d, n, h) : e && (vanish(e.f), true)) { d.mt = d.ct = now(); stats.external++; } })().catch(() => {}));
  // A notice about a name that we changed ourselves a moment ago is most likely about that: it is checked later, when there is nothing else to do.
  const doubts = new Map(); let doubter = null;
  const doubt = (d, n) => { doubts.set(d.ino + '/' + n, [d, n]); doubter ??= setTimeout(settle, 1200); };
  async function settle() { for (const [k, [d, n]] of doubts) { if (running.size || wall) break; if (d.gone) { doubts.delete(k); continue; } if (d.names?.has(n) || d.ghosts?.has(n) || d.ents.get(n)?.f.mem || performance.now() - (d.recent?.get(n) ?? -1e9) < 1000) continue; doubts.delete(k); await probe(d, n); } doubter = doubts.size ? setTimeout(settle, 500) : null; }
  /** The page (or Chromium's observer) says that this path changed. */
  function changed(path, sure = true) { const a = (typeof path === 'string' ? path.split('/') : path).filter(Boolean); if (!a.length || a[0] === STATE) return; const last = a.pop(); let d = root;
    for (let i = 0; i < a.length; i++) { const e = d.ents?.get(named(d, a[i])); if (!e) return changed(a.slice(0, i + 1), sure); if (!e.f.ents) return; d = e.f; }
    const n = named(d, last), e = d.ents.get(n); if (!d.loaded && !e) return; if (!sure && ours(d, n)) return doubt(d, n); if (e && isReg(e.f)) e.f.hint = true; return probe(d, n); }
  if (recheck !== Infinity && typeof FileSystemObserver === 'function') try {
    const o = new FileSystemObserver((rs) => { for (const r of rs) { const p = r.relativePathComponents || [], from = r.relativePathMovedFrom;
      if (r.type === 'errored' || r.type === 'unknown') { for (const f of inodes.values()) if (f.ents) f.hint = true; else f.seen = -1e9; if (r.type === 'errored') recheck = 2000; continue; }
      if (from) changed(from, false); if (r.type === 'disappeared') { let d = root; for (const s of p.slice(0, -1)) d = d?.ents?.get(unesc(s))?.f; if (!d?.ents?.has(unesc(p[p.length - 1] || ''))) continue; } changed(p, false); } });
    await o.observe(top, { recursive: true }); recheck = Infinity; watched = true; } catch {}

  // ---- what Linux asks for ----
  const tick = (d) => { d.mt = d.ct = now(); touch(d); };
  const dirOk = (d, n) => { if (d.gone) throw fsError('ENOENT'); if (d === root && n === STATE) throw fsError('EPERM'); };
  function born(d, n, f, ctx) { const sg = d.mode & 0o2000; f.uid = ctx.uid; f.gid = sg ? d.gid : ctx.gid; if (sg && isDir(f)) f.mode |= 0o2000; f.par = d; f.name = n; f.j = true; persist(d); put(d, n, f, !real(f)); dirty.add(f); add(['e', d.ino, n, f.ino, real(f) ? 0 : 1]); tick(d); if (real(f)) create(d, n, f); }
  const make = (d, n, mode, ctx, more) => after(fresh(d), () => { dirOk(d, n); if (d.ents.has(n)) throw fsError('EEXIST'); if (real({ mode })) fits(d, n); const f = Object.assign(inode(nextIno++, mode), more); if (f.ents) { f.loaded = true; f.listed = performance.now(); } born(d, n, f, ctx); return after(room(), () => f.id); });
  const strip = (f) => { if (isDir(f)) return; f.mode &= ~0o4000; if (f.mode & 0o10) f.mode &= ~0o2000; f.x?.delete('security.capability'); };
  function detach(d, n, f) { const home = f.par === d && f.name === n; cut(d, n); persist(d); if (f.j) add(['d', d.ino, n]); f.ct = now();
    if (f.more?.length) { unname(f, d, n); touch(f); if (home) { add(['h', f.ino, f.par.ino, f.name]); if (isReg(f)) follow(f, d, n, f.par, f.name); } return; }
    f.nlink = 0; inodes.delete(f.ino); if (isReg(f)) ghost(d, n, f); else f.gone = true; }
  function rename(d1, n1, d2, n2, flags) { const a = d1.ents.get(n1), b = d2.ents.get(n2); if (!a) throw fsError('ENOENT'); dirOk(d2, n2); if (b && flags & 1) throw fsError('EEXIST'); const f = a.f; if (real(f)) fits(d2, n2, f); if (flags & 2 && b && real(b.f)) fits(d1, n1, b.f); persist(f); persist(d2);
    if (flags & 2) { if (!b) throw fsError('ENOENT'); persist(b.f); swap(d1, n1, f, d2, n2, b.f); return room(); }
    if (b) { if (b.f === f) return; if (b.f.ents && !f.ents) throw fsError('EISDIR'); if (!b.f.ents && f.ents) throw fsError('ENOTDIR'); if (b.f.ents) rmFolder(d2, n2, b.f); else detach(d2, n2, b.f); }
    const home = f.par === d1 && f.name === n1; cut(d1, n1); if (home) { f.par = d2; f.name = n2; } else f.more = f.more.map((m) => (same(d1, n1)(m) ? [d2, n2] : m)); put(d2, n2, f, a.ok);
    add(['e', d2.ino, n2, f.ino, a.ok ? 1 : 0]); add(['d', d1.ino, n1]); if (home && f.more?.length) add(['h', f.ino, d2.ino, n2]); f.ct = now(); touch(f); tick(d1); if (d2 !== d1) tick(d2);
    if (home && real(f)) follow(f, d1, n1, d2, n2); if (flags & 4) born(d1, n1, inode(nextIno++, 0o020000), { uid: 0, gid: 0 }); return room(); }
  function out(f) { let nlink = f.nlink; if (f.ents) { nlink = 2; for (const e of f.ents.values()) if (e.f.ents) nlink++; } return { ino: f.ino, mode: f.mode, size: f.ents ? 4096 : f.size, nlink: f.gone ? 0 : nlink, uid: f.uid, gid: f.gid, rdev: f.rdev, atime: f.at, mtime: f.mt, ctime: f.ct }; }
  const all = async () => { while (running.size || unsaved.size) if (!running.size) await new Promise((r) => waiters.push(r)); else await Promise.all([...running].map((p) => p.catch(() => {}))); };
  // Created in memory and in the journal, but the tab died before OPFS had it.
  (function again(d) { for (const e of [...d.ents.values()]) { const f = e.f; if (!real(f) || f.par !== d || f.name !== e.name) continue; f.loc = [d, stored(d, e.name)]; if (!e.ok) { create(d, e.name, f); if (!f.mem && !f.ents) f.known = false; } if (f.ents) again(f); } })(root);
  let est = { t: 0 };
  if (unsaved.size) saveLater(500);   // what the last session did not get to

  return { root: root.id, stats, changed, idle: all, state: () => ({ running: running.size, wall: !!wall, unsaved: unsaved.size, saving, opened: opened.size, waiters: waiters.length, doubts: doubts.size }), about: (i) => i && { name: i.f.name, busy: !!i.f.busy, opening: !!i.f.opening, sah: !!i.f.sah, mem: i.f.mem?.length, looking: !!i.f.looking, gone: i.f.gone, size: i.f.size, saving: !!i.f.saving },
    valid: recheck === Infinity && !watched ? { entry: 3600, attr: 3600, missing: 3600 } : { entry: 1, attr: 1, missing: 1 },
    hold: (i) => { i.f.held++; }, forget: (i) => { const f = i.f; if (--f.held <= 0 && f.gone && isReg(f)) burn(f); }, kind: ({ f }) => f,
    attr: ({ f }) => { const p = isReg(f) ? stale(f) && look(f) : f.ents && !f.loaded && !f.gone && load(f); return p ? p.then(() => out(f)) : out(f); },
    lookup: ({ f: d }, n) => after(fresh(d), () => { const e = d.ents.get(n); if (e && isReg(e.f) && stale(e.f)) return look(e.f).then(() => e.f.id, () => null); return e ? e.f.id : null; }),
    list: ({ f: d }) => after(fresh(d), () => (d.arr ||= [...d.ents.values()].map((e) => ({ name: e.name, cookie: e.cookie, node: e.f.id })))),
    readlink: ({ f }) => f.target, mknod: ({ f: d }, n, mode, rdev, ctx) => make(d, n, mode & IFMT ? mode : mode | IFREG, ctx, { rdev }), mkdir: ({ f: d }, n, mode, ctx) => make(d, n, IFDIR | mode, ctx),
    symlink: ({ f: d }, n, target, ctx) => make(d, n, IFLNK | 0o777, ctx, { target, size: te.encode(target).length }),
    link: ({ f }, { f: d }, n) => after(fresh(d), () => { dirOk(d, n); if (d.ents.has(n)) throw fsError('EEXIST'); if (f.gone) throw fsError('ENOENT'); if (isReg(f)) fits(d, n); persist(f); persist(d); ghostAway(d, n); put(d, n, f, true); name(f, d, n); add(['e', d.ino, n, f.ino, 1]); f.ct = now(); touch(f); tick(d); }),
    unlink: ({ f: d }, n) => after(fresh(d), () => { const e = d.ents.get(n); if (!e) throw fsError('ENOENT'); if (e.f.ents) throw fsError('EISDIR'); detach(d, n, e.f); tick(d); return room(); }),
    rmdir: ({ f: d }, n) => after(fresh(d), () => { const f = d.ents.get(n)?.f; if (!f) throw fsError('ENOENT'); if (!f.ents) throw fsError('ENOTDIR'); return after(fresh(f), () => { if (f.ents.size) throw fsError('ENOTEMPTY'); rmFolder(d, n, f); tick(d); return room(); }); }),
    rename: ({ f: d1 }, n1, { f: d2 }, n2, flags) => after(fresh(d1), () => after(fresh(d2), () => { const b = d2.ents.get(n2)?.f; return b?.ents && !(flags & 2) ? after(fresh(b), () => { if (b.ents.size) throw fsError('ENOTEMPTY'); return rename(d1, n1, d2, n2, flags); }) : rename(d1, n1, d2, n2, flags); })),
    setattr: ({ f }, c) => { const go = () => { const t = now(); if (c.uid !== undefined || c.gid !== undefined) { f.uid = c.uid ?? f.uid; f.gid = c.gid ?? f.gid; strip(f); } if (c.killPriv) strip(f); if (c.mode !== undefined) f.mode = (f.mode & IFMT) | (c.mode & 0o7777);
        if (c.size !== undefined) f.mt = t; if (c.atime) f.at = c.atime === 'now' ? t : c.atime; if (c.mtime) f.mt = c.mtime === 'now' ? t : c.mtime; f.ct = c.ctime || t; touch(f); };
      if (c.size === undefined) return go(); if (f.ents) throw fsError('EISDIR'); if (inMem(f, c.size) || (c.size === 0 && !f.sah && !f.opening && !f.gone)) { if (!f.mem) f.size = 0; memStart(f); f.known = true; memSize(f, c.size); buf.push(['t', f.ino, c.size]); return go(); } return using(f, (s) => { f.unsynced = true; s.truncate(c.size); f.size = c.size; f.own = true; go(); }); },
    read: ({ f }, off, segs) => read(f, off, segs),
    write: ({ f }, off, segs, kill) => { const len = segs.reduce((n, p) => n + p.length, 0); if (inMem(f, off + len)) { memWrite(f, off, segs, len); f.mt = f.ct = now(); if (kill) strip(f); touch(f); return memBytes > 64 << 20 ? new Promise((r) => waiters.push(() => r(len))) : len; }
      const small = len <= 16384, failed = () => { if (f.err) { const e = f.err; f.err = null; throw e; } };
      return using(f, (s) => { failed(); f.unsynced = true; let n = 0;
        if (small) { let w = f.wb; if (w?.n && (w.at + w.n !== off || w.n + len > w.b.length)) { wbFlush(f); failed(); } if (!w) w = f.wb = { b: new Uint8Array(65536), at: 0, n: 0 };   // gathered (see the top)
          if (!w.n) w.at = off; for (const p of segs) { w.b.set(p, w.n); w.n += p.length; } n = len; gathered.add(f); later(); }
        else for (const p of segs) { let k; try { k = move(s, p, off + n, true); } catch (e) { if (n) break; throw e; } n += k; if (k < p.length) { if (!n) throw fsError('ENOSPC'); break; } } f.size = Math.max(f.size, off + n); f.own = true; f.mt = f.ct = now(); if (kill) strip(f); touch(f); return n; }, small); },
    fallocate: ({ f }, mode, off, len) => { if (mode & ~3) throw fsError('EOPNOTSUPP'); return using(f, (s) => { const end = off + len; if (mode & 2) { const z = new Uint8Array(1 << 20); for (let p = off; p < Math.min(end, f.size);) p += s.write(z.subarray(0, Math.min(z.length, Math.min(end, f.size) - p)), { at: p }); } else if (!(mode & 1) && end > f.size) { s.truncate(end); f.size = end; } f.own = true; f.mt = f.ct = now(); touch(f); }); },
    fsync: async ({ f }) => { if (f.unsynced && !f.mem) { while (f.busy || wall) await (f.busy || wall); await using(f, (s) => s.flush()); f.unsynced = false; } logFlush(); data.flush(); commit(); log.flush(); if (f.err) { const e = f.err; f.err = null; throw e; } },
    syncfs: async () => { for (const f of opened) if (f.sah && f.unsynced) { wbFlush(f); f.sah.flush(); f.unsynced = false; } logFlush(); data.flush(); commit(); log.flush(); },
    getxattr: ({ f }, n) => f.x?.get(n) || null, listxattr: ({ f }) => [...(f.x?.keys() || [])],
    setxattr: ({ f }, n, v, flags) => { if (flags & 1 && f.x?.has(n)) throw fsError('EEXIST'); if (flags & 2 && !f.x?.has(n)) throw fsError('ENODATA'); (f.x ??= new Map()).set(n, v); f.ct = now(); touch(f); },
    removexattr: ({ f }, n) => { if (!f.x?.delete(n)) throw fsError('ENODATA'); f.ct = now(); touch(f); },
    statfs: () => after(est.t && performance.now() - est.t < 5000 ? null : navigator.storage.estimate().then((e) => { est = { t: performance.now(), total: e.quota, free: Math.max(0, e.quota - e.usage) }; }), () => ({ ...est, files: inodes.size })),
    destroy: async () => { for (const f of [...opened]) { if (f.sah) { wbFlush(f); f.sah.flush(); } close(f); } logFlush(); data.flush(); commit(); log.flush(); } };
}
