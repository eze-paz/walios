// OPFS bridge worker: owns ALL OPFS handles so the (synchronous) OS worker can
// fault the tree in lazily over a SharedArrayBuffer — the riscv-vm ?p9lazy model.
// Spawned by the PAGE (or the app worker) as a sibling of wali-worker (a nested worker would
// starve under its blocked parent).
//
// ONE bridge serves EVERY kernel of a tab (WORKER_V bridge4). Each kernel gets its own
// CHANNEL ({t:'sab', ch, sab|port, scope}): its own SAB window, folder scope, change reports,
// watchdog and poison flag. Channels are served concurrently (Atomics.waitAsync per SAB).
// A standalone host (the /walios/ terminal) sends one 'sab' without `ch`: that is channel 0
// and everything works as it always did.
//
// Locks. A sync access handle locks its file against every other handle in the browser
// (except, on Chromium, other 'readwrite-unsafe' ones), and there used to be one bridge per
// kernel: the shell's, the warm Python's and every other conversation's held their own handles
// on the same files, and whichever came second got EBUSY -- "OSError: [Errno 5] Input/output
// error" in Python. Now:
//   - READS take no lock at all: a file opened for reading is read through a File snapshot
//     (getFile()), which works in every browser while anything else holds the file;
//   - WRITES go through ONE sync handle per file for the whole tab, shared (ref-counted) by
//     every channel that writes it, opened 'readwrite-unsafe' where the browser honours that
//     (Chromium: then other tabs' walios bridges can hold it too);
//   - a write that still meets a lock (another tab, the app's own createWritable) goes to a
//     PRIVATE COPY of the file, saved over it when the last writer closes (retried until the
//     lock is gone) instead of failing with EBUSY.
// SAB layout (same shape as the wisp bridge): Int32Array ctl at 0 —
// [0]=req seq, [1]=done seq, [2]=op, [3..5]=args, [6]=res, [7]=aux; data at 32.
'use strict';
const OP = { READDIR: 1, OPEN: 2, READ: 3, WRITE: 4, TRUNC: 5, CLOSE: 6, UNLINK: 7, MKDIR: 8, RMDIR: 9, RENAME: 10, RELEASE: 11, SETMODE: 12, FSYNC: 13, SYMLINK: 14, RENAMEDIR: 15, STAT: 16, LOCK: 17, UNLOCK: 18, SETMTIME: 19, LINK: 20, SETOWNER: 21, APPEND: 22 };
const EDQUOT = -122;   // shellfs download budget spent (the kernel names dbx search)
const EPERM = -1, ENOENT = -2, EIO = -5, EBADF = -9, EACCES = -13, EEXIST = -17, EBUSY = -16, EINVAL = -22, ENOSPC = -28, ENOTEMPTY = -39, EISDIR = -21, EXDEV = -18, ENOTDIR = -20;
const te = new TextEncoder(), td = new TextDecoder();
let root = null, rootReady = null;

// ---- channels ----------------------------------------------------------------
const chans = new Map();                      // ch id -> channel
// A scope of the form "*<folder>\n<folder>…" (a host: a chat that may write in several
// workspace folders, its own and the user's projects): /root is the whole workspace, and writes
// are refused (EROFS) outside those folders. Reads go anywhere, as with no scope.
function mkChan(id, scope0, cf) {
  let scope = scope0, writable = null;
  if (String(scope0 || '').startsWith('*')) { writable = String(scope0).slice(1).split('\n').map((x) => x.replace(/^\/+|\/+$/g, '')).filter(Boolean); scope = ''; }
  return { id, scope, writable, cf: cf && cf.path ? { team: !!cf.team, path: String(cf.path) } : null, ctl: null, data: null, poisoned: false, closed: false, phase: '', phaseRel: '',
    noted: new Set(), changed: new Set(), changeTimer: null, removed: new Set(), removedTimer: null, hydrating: 0 };
}
// Every message about a channel carries its id, so the host routes it to that kernel.
function post(C, m) { try { self.postMessage(C ? Object.assign(m, { ch: C.id }) : m); } catch {} }

// Optional scope (per channel): every guest path is resolved under this OPFS folder
// ("projects/x"), so /root is that folder and nothing outside it is reachable. Unlike `subdir`,
// rels stay full workspace paths, so the cloud index, hydration and change reports all keep
// working unchanged. Set by the spawner (e.g. a conversation's folder).
// The home's dotfolders stay the home's in a scoped kernel: ~/.ssh is the workspace-root
// .ssh whatever the conversation's folder is (ssh reads $HOME/.ssh, and HOME=/root is the
// folder). Everything else under /root stays confined to the folder.
// Shared app store ('share-store', with host-cfg appDir): files the model writes under
// /root/<appDir> (memory, skills, routines) are the APP's store whatever the folder
// (otherwise a scoped kernel would write <folder>/<appDir>/..., which the
// app never reads). Off by default: a scoped kernel cannot see the app's store.
let shareStore = false;
// A host's settings ({t:'host-cfg'}, sent once after the worker starts; none by default):
//   appDir    the app's own folder at the OPFS root, shared by every scope when 'share-store' is on
//   storeDirs more of the app's own folders at the OPFS root, treated as appDir is (['app-archive'])
//   sharedDir the folder that mirrors the host's shared-app listing ('shared-index')
//   cacheDir  where the host keeps cloud-folder caches at the OPFS root (never listed as files)
let APP_DIR = '', STORE_DIRS = [], SHARED = '', CF_CACHE = '';
const inAppDir = (r) => (!!APP_DIR && (r === APP_DIR || r.startsWith(APP_DIR + '/'))) || STORE_DIRS.some((d) => r === d || r.startsWith(d + '/'));
let dlBudget = null;                          // shellfs: {files, bytes} per command, or null (no cap)                       // set by the host ('share-store', or on 'sab')
const HOME_SHARED = ['.ssh'];
const homeShared = (r) => HOME_SHARED.some((h) => r === h || r.startsWith(h + '/')) || (shareStore && inAppDir(r)) || (!!sharedDirs && isShared(r));
// OPFS refuses '\' in a name (Linux takes any byte but '/' and NUL): git's tests make
// 'post\image.txt' and `git submodule add` of a path with a backslash failed EACCES. Every
// path from the kernel passes through S, which stores a backslash as U+F05C (private use);
// listings turn it back (unBs), so the guest only ever sees the real name.
const BS_ESC = '';
const unBs = (n) => n.indexOf(BS_ESC) >= 0 ? n.split(BS_ESC).join('\\') : n;
const S = (C, rel) => { const scope = C.scope; const r = String(rel || '').replace(/^\/+/, '').split('\\').join(BS_ESC); if (scope && homeShared(r)) return r; return scope ? (r ? scope + '/' + r : scope) : r; };

// ---- bounded, never-hanging service --------------------------------------
// The guest is BLOCKED (Atomics.wait) for as long as one request takes, and a channel's
// requests are served one at a time. So a single await in here that never settles -- an
// IndexedDB open queued behind another tab's transaction, a cloud download whose connection
// stalls, an OPFS call the browser never answers -- used to wedge /root for the life of the
// bridge: `ls` hung, the run could not be suspended (a process blocked inside a syscall never
// reaches a park point), the tool reported "spinning without syscalls", and run_python's next
// boot hung on the same thing for 180s. Seen in prod for ~16 hours in one tab (2026-11-06/07).
//
// Every request now answers within a budget whatever the cause:
//   - each external wait (IndexedDB, download) has its own bound and degrades instead
//     of hanging (no index = local files only; a download that stalls = EIO for that file);
//   - a watchdog around the whole request answers EIO when the budget runs out, tells the
//     host which step stalled ('stuck'), and POISONS that CHANNEL: from then on every request
//     on it is answered EIO at once. Poisoned rather than "carry on", because the stalled
//     request still owns the channel's ctl/data window -- if it ever woke up it would write a
//     stale answer over a later request's. The host detaches a poisoned channel with its
//     kernel and the next run boots a fresh kernel on a fresh channel (the host
//     retires it). Other channels are not affected: they never wait on each other.
let debugStall = '';                          // test hook, see 'debug-stall'
let debugNoMove = false;                      // test hook: behave like a browser without handle.move()
let debugEio = '';                            // test hook, see 'debug-eio'
let debugHostWaits = null;                    // test hook, see 'debug-hostwaits'
// Budgets can be shortened by the spawner (tests); prod uses the defaults below.
let BUDGET_MS = 30000;                        // any request that is not downloading cloud bytes
const DOWNLOAD_MS = 300000;                   // pulling one cloud-only file down (large file, slow link)
const IDB_MS = 8000;                          // reading the mode sidecar (and an older host's cloud index)
function bounded(p, ms, what) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(what + ' did not finish in ' + Math.round(ms / 1000) + 's'), { name: 'TimeoutError' })), ms); })])
    .finally(() => clearTimeout(t));
}
// One-line notes for the host to show the model (degraded, not failed): once each per channel and run.
function note(C, msg) {
  if (C) { if (C.noted.has(msg)) return; C.noted.add(msg); }
  post(C, { t: 'note', msg });
}

// ---- change reporting ------------------------------------------------------
// The app's sync ledger (localStorage 'dbxfull-sync-state') decides what survives
// cleanup: a local file with NO entry is an orphan and the sync provider deletes it. Every
// write that happens here is invisible to that ledger -- so a shell's `git clone`
// was deleted wholesale the next time the app synced. Report what changes; the page
// owns the marking, because a Worker has no localStorage.
//
// Batched on a microtask-ish timer: a build writes thousands of files and one
// postMessage each would be pure overhead. `hydrating` suppresses reports for the
// bytes we are pulling DOWN from the cloud -- those already match the cloud, and
// marking them dirty would upload them straight back (the sync provider guards its own
// downloads the same way, with _pulling). Per channel: the host attributes a channel's
// writes to the conversation that owns its kernel.

// Paths the guest deleted. Listing a cloud-only file (above) means the guest can
// see files whose bytes are still in the cloud -- and `rm` on one used to remove
// nothing and then re-list it from the index, so the file looked undeletable. The
// remote delete goes through the app's own handshake (the host's delete event ->
// the sync provider's onFileDeleted), but that is asynchronous and needs a token, while `rm`
// has to look like it worked NOW. So a deleted path is remembered here and
// suppressed from every cloud-index merge; the page persists the set and replays it
// on boot, because a Worker has no storage of its own. Shared by every channel.
let tombs = new Set();
// A deleted folder hides everything under it too: its cloud-only children are never listed
// (no tree walk) to be tombstoned one by one.
const isTomb = (rel) => {
  if (!tombs.size) return false;
  const lo = String(rel).replace(/^\/+/, '').toLowerCase();
  for (let i = lo.length; i > 0; i = lo.lastIndexOf('/', i - 1)) if (tombs.has(lo.slice(0, i))) return true;
  return false;
};
function flushChanged(C) {
  if (C.changeTimer) { clearTimeout(C.changeTimer); C.changeTimer = null; }
  if (C.changed.size) { const rels = [...C.changed]; C.changed = new Set(); post(C, { t: 'opfs-changed', rels }); }
}
function reportChange(C, rel) {
  if (!C || C.hydrating || !rel) return;
  if (C.cf) {
    cfRevs.set(relLo(rel), 'local');   // written here: never replaced by the folder's copy
    const wlo = relLo(rel), wcut = wlo.lastIndexOf('/');
    wroteAt.set(wcut < 0 ? '' : wlo.slice(0, wcut), Date.now());
  }
  C.changed.add(String(rel).replace(/^\/+/, ''));
  if (C.changeTimer) return;
  C.changeTimer = setTimeout(() => { C.changeTimer = null; flushChanged(C); }, 250);
}
function flushRemoved(C) {
  if (C.removedTimer) { clearTimeout(C.removedTimer); C.removedTimer = null; }
  if (C.removed.size) { const rels = [...C.removed]; C.removed = new Set(); post(C, { t: 'opfs-removed', rels }); }
}
function reportRemoved(C, rel) {
  if (!rel) return;
  const nr = String(rel).replace(/^\/+/, '');
  // Cancel any create for this path still sitting in the debounced batch, so a file
  // that was created and then deleted/renamed-away in the same run (git's temp pack
  // files, lock files, a scratch `rm -rf`) does NOT get flushed as a create AFTER the
  // delete already landed — which would leave a card for a gone file and mark a
  // non-existent path dirty in the sync ledger.
  C.changed.delete(nr);
  // Batched like reportChange: an `rm -rf` of a big tree used to post one message
  // per file while creates rode a 250ms debounce.
  C.removed.add(nr);
  if (C.removedTimer) return;
  C.removedTimer = setTimeout(() => flushRemoved(C), 250);
}

// ---- dehydrated (cloud-only) files ----------------------------------------
// A host's cloud sync may be on-demand: a file can exist in the user's cloud storage and
// have NO bytes in OPFS at all. Those files were invisible to the guest, so a
// directory full of them listed EMPTY -- `ls /root/<app>/secrets` looked like
// data loss when the data was merely not downloaded yet. So:
//   listing  -> the cloud INDEX (the sync provider writes it to IndexedDB; the store is
//               named in the provider config) is merged in,
//               giving the real name/size/mtime with no network at all;
//   opening  -> the bytes are pulled down on first touch (get_temporary_link ->
//               the provider's worker module (self.WaliosCloud.download), the same
//               path the file tools use).
//
// Provider-neutral: the spawner posts {t:'cloud', provider} (the sync provider's
// worker config); this bridge importScripts
// provider.workerModule and talks to self.WaliosCloud only.
// Placeholders are only ever shown when we hold a token to hydrate them with, so
// the guest never sees a file it cannot then read.

// ---- POSIX mode sidecar ----------------------------------------------------
// OPFS stores bytes and a read-only mtime: there is no mode and no owner to set.
// The OS worker used to stamp every OPFS-backed file 0644 on fault-in and keep
// chmod in RAM only, so an ssh key was "UNPROTECTED PRIVATE KEY FILE" again after
// every reboot, +x never survived, and sshd's 0600 host-key check failed forever.
// Modes now live in a tiny IndexedDB store keyed by rel path -- ONLY paths the guest
// gave an explicit mode (chmod, open(O_CREAT, 0600), a rename keeping attrs), so it
// stays small. READDIR returns them alongside size/mtime; unlink/rmdir/rename keep
// the store in step. Per origin like OPFS itself: modes do not travel via cloud.
const META_DB = 'walios-fsmeta', META_STORE = 'modes';
let modes = null, modesPromise = null;         // rel path -> mode bits (0..0o7777)
// Explicit mtimes (utimensat: touch -d, tar x, make's stamps, git's test-tool chmtime) live in
// the same store under MT_KEY + rel, as [mtime ms, OPFS lastModified when it was set]. OPFS
// cannot set a file's lastModified, so the kernel's value vanished at the next listing. The
// record holds only while the file's lastModified is still that base: a later write moves
// it, and the write's own time wins, as on Linux. (Older workers read these keys as modes of
// paths that never exist: harmless.)
const MT_KEY = '\u0000mt:';
const mtimes = new Map();                      // rel path -> [mtime ms, base lastModified]
// Inode numbers that a rename carried over, under IN_KEY + rel. The kernel numbers a /root
// file by a hash of its path (stable across kernels and reboots: git's index stores st_ino),
// so a rename used to give the file a new number -- Linux keeps it (pjdfstest rename/00, 09,
// 10). A rename now records the number the entry had under its OLD name for its new name
// (every entry of a renamed directory too); the listing hands it back as `i`. Only renamed
// entries get a record, so the store stays small. pathIno must match wali-worker.js's.
const IN_KEY = '\u0000in:';
// Owners (uid, gid) of /root entries, under OW_KEY + rel: only ones that are not root's, so
// the store stays small. OPFS keeps no owner, so a file a non-root process made (postgres,
// sshd's privilege-separated user, pjdfstest's -u 65534) read as root's after a reboot or in
// another kernel -- and the kernel could not enforce directory permissions on /root at all.
const OW_KEY = '\u0000ow:';
const owners = new Map();                      // rel path -> [uid, gid]
// Hard links (OP.LINK), under LK_KEY + rel: the names of one inode share a group number (the
// inode number of the first name). OPFS has no links -- each name is its own file, and the
// kernel writes through every name (wali-worker linkMirror) -- so without a record a new kernel
// saw unrelated files: nlink 1, different st_ino, a write through one name not seen through the
// other. READDIR hands each name its peers (h) and their count (hn). Only linked names have a
// record; a group down to one name loses it. Unlink/rmdir/rename keep it in step (dropModes,
// moveModes), like owners.
const LK_KEY = '\u0000lk:';
const links = new Map();                       // rel path -> group number
function setLinks(sets) {                      // [[rel, group]]
  if (!sets.length) return;
  for (const [n, v] of sets) links.set(n, v);
  metaWrite((st) => { for (const [n, v] of sets) st.put(v, LK_KEY + n); });
  busPost({ t: 'lk', sets });
}
function dropLinks(rel) {
  const gone = []; for (const k of links.keys()) if (k === rel || k.startsWith(rel + '/')) gone.push(k);
  if (!gone.length) return;
  const groups = new Set(gone.map((k) => links.get(k)));
  for (const k of gone) links.delete(k);
  for (const g of groups) { const left = []; for (const [k, v] of links) if (v === g) left.push(k); if (left.length === 1) { links.delete(left[0]); gone.push(left[0]); } }
  metaWrite((st) => { for (const k of gone) st.delete(LK_KEY + k); });
  busPost({ t: 'lkdrop', gone });
}
function moveLinks(oldRel, newRel) {
  dropLinks(newRel);
  const mv = []; for (const [k, v] of links) if (k === oldRel || k.startsWith(oldRel + '/')) mv.push([k, newRel + k.slice(oldRel.length), v]);
  if (!mv.length) return;
  for (const [o, n, v] of mv) { links.delete(o); links.set(n, v); }
  metaWrite((st) => { for (const [o, n, v] of mv) { st.delete(LK_KEY + o); st.put(v, LK_KEY + n); } });
  busPost({ t: 'lkmove', mv });
}
const inos = new Map();                        // rel path -> inode number
function pathIno(s) {
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 0x01000193) ^ (h2 >>> 13); }
  return 2 ** 40 + (h1 >>> 0) * 2 ** 12 + ((h2 >>> 0) & 0xfff);
}
// The kernel hashes the path below ITS mount (no scope): undo S()'s scope prefix.
const unscoped = (C, r) => { const sc = C && C.scope; if (!sc || homeShared(r)) return r; return r === sc ? '' : r.startsWith(sc + '/') ? r.slice(sc.length + 1) : r; };
const inoFor = (C, rel, dir) => { const v = inos.get(rel); return v !== undefined ? v : pathIno((dir ? 'd:' : 'f:') + unscoped(C, rel)); };
function dropInos(rel) {
  const gone = []; for (const k of inos.keys()) if (k === rel || k.startsWith(rel + '/')) gone.push(k);
  if (!gone.length) return;
  for (const k of gone) inos.delete(k);
  metaWrite((s) => { for (const k of gone) s.delete(IN_KEY + k); });
  busPost({ t: 'idrop', rel });
}
function setOwner(rel, uid, gid) {
  rel = normRel(rel); if (!modes || !rel) return;
  const v = (uid || gid) ? [uid >>> 0, gid >>> 0] : null;
  if (v) { owners.set(rel, v); metaWrite((s) => s.put(v, OW_KEY + rel)); }
  else { if (!owners.has(rel)) return; owners.delete(rel); metaWrite((s) => s.delete(OW_KEY + rel)); }
  busPost({ t: 'ow', rel, v });
}
function dropOwners(rel) {
  const gone = []; for (const k of owners.keys()) if (k === rel || k.startsWith(rel + '/')) gone.push(k);
  if (!gone.length) return;
  for (const k of gone) owners.delete(k);
  metaWrite((s) => { for (const k of gone) s.delete(OW_KEY + k); });
  busPost({ t: 'owdrop', rel });
}
function moveOwners(oldRel, newRel) {          // the entry keeps its owner under the new name
  dropOwners(newRel);
  const mv = []; for (const [k, v] of owners) if (k === oldRel || k.startsWith(oldRel + '/')) mv.push([k, newRel + k.slice(oldRel.length), v]);
  if (!mv.length) return;
  for (const [o, n, v] of mv) { owners.delete(o); owners.set(n, v); }
  metaWrite((s) => { for (const [o, n, v] of mv) { s.delete(OW_KEY + o); s.put(v, OW_KEY + n); } });
  busPost({ t: 'owmove', mv });
}
function carryInos(sets) {                     // [[new rel, inode number]]: after a rename
  if (!sets.length) return;
  for (const [n, v] of sets) inos.set(n, v);
  metaWrite((s) => { for (const [n, v] of sets) s.put(v, IN_KEY + n); });
  busPost({ t: 'ino', sets });
}
const normRel = (rel) => String(rel).replace(/^\/+/, '');
// Bounded (IDB_MS): an open can queue forever behind another connection's version change
// or another tab's long transaction. A late success closes the connection it was given.
function metaDb(C) {
  return new Promise((resolve) => {
    let req, settled = false;
    const done = (db) => { if (settled) { try { db && db.close(); } catch {} return; } settled = true; clearTimeout(t); resolve(db); };
    const t = setTimeout(() => { note(C, 'walios: file modes unavailable (IndexedDB did not answer in ' + IDB_MS / 1000 + 's) - chmod bits fall back to defaults this run'); done(null); settled = true; }, IDB_MS);
    try { req = indexedDB.open(META_DB, 1); } catch { return done(null); }
    req.onupgradeneeded = () => { try { req.result.createObjectStore(META_STORE); } catch {} };
    req.onerror = () => done(null);
    req.onblocked = () => {};                 // keep waiting, but the timer above still bounds it
    req.onsuccess = () => done(req.result);
  });
}
async function loadModes(C) {
  if (modes) return modes;
  if (!modesPromise) modesPromise = (async () => {
    const m = new Map();
    if (C) C.phase = 'reading file modes (IndexedDB)';
    const db = await metaDb(C);
    // Unavailable: serve defaults, and only look again in a minute -- retrying on every
    // request would make each listing pay the whole IDB_MS while the store is stuck.
    if (!db) { modes = m; setTimeout(() => { if (modes === m) { modes = null; modesPromise = null; } }, 60000); return m; }
    await bounded(new Promise((res) => {
      let tx; try { tx = db.transaction(META_STORE, 'readonly'); } catch { return res(); }
      const st = tx.objectStore(META_STORE), rk = st.getAllKeys(), rv = st.getAll();
      tx.oncomplete = () => { const ks = rk.result || [], vs = rv.result || [];
        for (let i = 0; i < ks.length; i++) {
          if (typeof ks[i] === 'string' && ks[i].startsWith(MT_KEY)) { if (Array.isArray(vs[i])) mtimes.set(ks[i].slice(MT_KEY.length), vs[i]); }
          else if (typeof ks[i] === 'string' && ks[i].startsWith(IN_KEY)) { if (typeof vs[i] === 'number') inos.set(ks[i].slice(IN_KEY.length), vs[i]); }
          else if (typeof ks[i] === 'string' && ks[i].startsWith(OW_KEY)) { if (Array.isArray(vs[i])) owners.set(ks[i].slice(OW_KEY.length), vs[i]); }
          else if (typeof ks[i] === 'string' && ks[i].startsWith(LK_KEY)) { if (typeof vs[i] === 'number') links.set(ks[i].slice(LK_KEY.length), vs[i]); }
          else m.set(ks[i], vs[i] | 0);
        }
        res(); };
      tx.onerror = tx.onabort = () => res();
    }), IDB_MS, 'reading file modes').catch(() => { note(C, 'walios: file modes unavailable (IndexedDB read stalled) - chmod bits fall back to defaults this run'); });
    try { db.close(); } catch {}
    modes = m;
    return modes;
  })();
  return modesPromise;
}
// Fire-and-forget persistence: the in-memory map is already updated, so the guest
// sees the new mode immediately; a lost write only costs the mode after a reboot.
function metaWrite(fn) {
  metaDb(null).then((db) => {
    if (!db) return;
    try { const tx = db.transaction(META_STORE, 'readwrite'); fn(tx.objectStore(META_STORE)); tx.oncomplete = tx.onerror = tx.onabort = () => db.close(); }
    catch { db.close(); }
  });
}
// A symlink on the mount is a small OPFS file holding its target, marked by a mode record
// that KEEPS the type bits (S_IFLNK); every other record is permission bits only.
const S_IFMT = 0o170000, S_IFLNK = 0o120000;
const isLinkMode = (m) => m !== undefined && (m & S_IFMT) === S_IFLNK;
const modeRecord = (mode) => isLinkMode(mode) ? (mode & 0o177777) : (mode & 0o7777);
// Every tab has its own bridge and its own copy of the mode map (loaded once). A change made
// in one tab is broadcast so the others' maps stay current -- without it a symlink (or a
// chmod 600) made in tab A read as a plain file (0644) in tab B until B's worker restarted.
let modesBus = null;
try {
  modesBus = new BroadcastChannel('walios-modes');
  modesBus.onmessage = (ev) => {
    const m = ev.data; if (!m || !modes) return;
    if (m.t === 'set') { if (m.v < 0) modes.delete(m.rel); else modes.set(m.rel, m.v); }
    else if (m.t === 'drop') { for (const k of [...modes.keys()]) if (k === m.rel || k.startsWith(m.rel + '/')) modes.delete(k);
      for (const k of [...mtimes.keys()]) if (k === m.rel || k.startsWith(m.rel + '/')) mtimes.delete(k); }
    else if (m.t === 'move') { for (const [o, n, v] of m.mv) { modes.delete(o); modes.set(n, v); } }
    else if (m.t === 'mt') { if (m.v) mtimes.set(m.rel, m.v); else mtimes.delete(m.rel); }
    else if (m.t === 'mtmove') { for (const [o, n, v] of m.mv) { mtimes.delete(o); mtimes.set(n, v); } }
    else if (m.t === 'ino') { for (const [n, v] of m.sets) inos.set(n, v); }
    else if (m.t === 'ow') { if (m.v) owners.set(m.rel, m.v); else owners.delete(m.rel); }
    else if (m.t === 'owdrop') { for (const k of [...owners.keys()]) if (k === m.rel || k.startsWith(m.rel + '/')) owners.delete(k); }
    else if (m.t === 'owmove') { for (const [o, n, v] of m.mv) { owners.delete(o); owners.set(n, v); } }
    else if (m.t === 'lk') { for (const [n, v] of m.sets) links.set(n, v); }
    else if (m.t === 'lkdrop') { for (const k of m.gone) links.delete(k); }
    else if (m.t === 'lkmove') { for (const [o, n, v] of m.mv) { links.delete(o); links.set(n, v); } }
    else if (m.t === 'idrop') { for (const k of [...inos.keys()]) if (k === m.rel || k.startsWith(m.rel + '/')) inos.delete(k); }
  };
} catch (_) { modesBus = null; }
const busPost = (m) => { try { if (modesBus) modesBus.postMessage(m); } catch (_) {} };
function setMode(rel, mode) {
  rel = normRel(rel); if (!modes || !rel) return;
  if (mode < 0) { modes.delete(rel); metaWrite((s) => s.delete(rel)); busPost({ t: 'set', rel, v: -1 }); }
  else { const v = modeRecord(mode); modes.set(rel, v); metaWrite((s) => s.put(v, rel)); busPost({ t: 'set', rel, v }); }
}
function setMtime(rel, v) {                    // v: [mtime ms, base lastModified], or null to forget
  rel = normRel(rel); if (!modes || !rel) return;
  if (v) { mtimes.set(rel, v); metaWrite((s) => s.put(v, MT_KEY + rel)); }
  else { if (!mtimes.has(rel)) return; mtimes.delete(rel); metaWrite((s) => s.delete(MT_KEY + rel)); }
  busPost({ t: 'mt', rel, v: v || null });
}
// The mtime to report for a file whose OPFS lastModified is `lm`: its explicit one while that
// still holds (see MT_KEY), else lm (a stale record is dropped).
function mtimeOf(rel, lm) {
  const r = mtimes.get(rel); if (!r) return lm;
  if (r[1] === lm) return r[0];
  setMtime(rel, null); return lm;
}
function dropMtimes(rel) {
  const gone = []; for (const k of mtimes.keys()) if (k === rel || k.startsWith(rel + '/')) gone.push(k);
  for (const k of gone) mtimes.delete(k);
  if (gone.length) metaWrite((s) => { for (const k of gone) s.delete(MT_KEY + k); });
}
function moveMtimes(oldRel, newRel) {          // rename keeps the mtime (Linux); the base moves with it
  const mv = []; for (const [k, v] of mtimes) if (k === oldRel || k.startsWith(oldRel + '/')) mv.push([k, newRel + k.slice(oldRel.length), v]);
  if (!mv.length) return;
  for (const [o, n, v] of mv) { mtimes.delete(o); mtimes.set(n, v); }
  metaWrite((s) => { for (const [o, n, v] of mv) { s.delete(MT_KEY + o); s.put(v, MT_KEY + n); } });
  busPost({ t: 'mtmove', mv });
}
function dropModes(rel) {                      // a path (and anything under it) is gone
  rel = normRel(rel); if (!modes || !rel) return;
  dropMtimes(rel); dropInos(rel); dropOwners(rel); dropLinks(rel);
  const gone = []; for (const k of modes.keys()) if (k === rel || k.startsWith(rel + '/')) gone.push(k);
  if (!gone.length) return;
  for (const k of gone) modes.delete(k);
  metaWrite((s) => { for (const k of gone) s.delete(k); });
  busPost({ t: 'drop', rel });
}
function moveModes(oldRel, newRel) {
  oldRel = normRel(oldRel); newRel = normRel(newRel); if (!modes || !oldRel || !newRel) return;
  moveMtimes(oldRel, newRel); moveOwners(oldRel, newRel); moveLinks(oldRel, newRel);
  const mv = []; for (const [k, v] of modes) if (k === oldRel || k.startsWith(oldRel + '/')) mv.push([k, newRel + k.slice(oldRel.length), v]);
  if (!mv.length) return;
  for (const [o, n, v] of mv) { modes.delete(o); modes.set(n, v); }
  metaWrite((s) => { for (const [o, n, v] of mv) { s.delete(o); s.put(v, n); } });
  busPost({ t: 'move', mv });
}
let cloudCfg = null;   // the provider config (null = no cloud)
const cloudModulesLoaded = new Set();
// The provider's worker module (cloudCfg.workerModule, importScripts) sets self.WaliosCloud.
function cloud() { const c = self.WaliosCloud; return (c && cloudCfg && c.connected()) ? c : null; }
function cloudName() { return (cloudCfg && cloudCfg.displayName) || 'cloud'; }
function setCloud(provider, lazy, ls) {
  if (provider && provider.workerModule && !cloudModulesLoaded.has(provider.workerModule)) {
    try { importScripts(provider.workerModule); cloudModulesLoaded.add(provider.workerModule); }
    catch (e) { try { console.error('[opfs-worker] cloud provider module failed to load:', provider.workerModule, (e && e.message) || e); } catch {} }
  }
  cloudCfg = provider || null;
  cloudLazy = !!lazy;
  lsHost = !!ls;
  if (self.WaliosCloud) { try { self.WaliosCloud.configure(cloudCfg); } catch {} }
  // Listings were made with the old config -- except an older host's pushed index, which is
  // current already (it pushes every change, see 'cloud-index'). Only a DIFFERENT folder or account
  // drops them: the host posts this config at the start of every walios run (and with each token
  // refresh), and dropping on each one threw away a running sweep's tree listing whenever any chat
  // ran a command (measured: the same tree listed 5 times in one cold grep -r).
  const a0 = (provider && provider.auth) || {};
  const key = JSON.stringify([provider && provider.id, provider && provider.workingRoot, a0.pathRoot, a0.teamRoot, a0.homeNs, !!a0.token, cloudLazy, lsHost]);
  // (Kept dropping on every post: listings kept across runs went stale against the guest's own
  // writes -- a file one command wrote was ENOENT to the next in a Dropbox folder, 2026-12-01.)
  if (lsHost || pushedIdx === undefined) dropIndex();
  cloudKey = key;
}
let cloudKey = null;
// ---- cloud-only files: listed live, one folder at a time ----
// There is no cloud index. The host answers "what is in this cloud folder" (askHost 'cloud-ls',
// the host's cloud client: one list_folder call). A folder's answer is
// kept LS_TTL_MS, so one `ls -l` (READDIR, then a stat per entry) costs one call, not one per
// entry; a later command sees the cloud as it is then. Only an on-demand ("dehydrated")
// workspace has cloud-only files; an eager one lists OPFS alone, as before.
const LS_TTL_MS = 5000;
// Under the bridge's 30 s stall watchdog: a guest op held past it poisons the channel. Past this the guest sees local files only
// (said once); the next listing tries again.
const LS_MS = 20000, LS_TREE_MS = 25000;
let cloudLazy = false;
// The host answers 'cloud-ls' (it says so in its cloud message: ls). The kernel is served to
// every app version at once, so an OLDER app -- which pushes a whole-workspace index instead
// ('cloud-index', or IndexedDB) -- keeps working: lsDir/cloudEntry/lsTree below then answer from
// that index (the legacy backend further down). Remove it once no app pushes an index.
let lsHost = false;
let lsDirs = new Map();      // lower-case dir -> { at, kids: Map(lower name -> {n, e}) | null = no such cloud folder }
let lsWait = new Map();      // lower-case dir -> in-flight listing
let lsGen = 0;               // bumped when listings are dropped: an older answer is not kept
function dropIndex() { lsDirs = new Map(); lsWait = new Map(); lsGen++; idxByDir = idxByPath = idxPromise = null; idxGen++; trees = []; treeBig = new Map(); }
// Can this workspace have cloud-only files? (Listing them does not need a download budget,
// only a connection the host can list with.)
function haveIndex(C) {
  // A Dropbox-folder project's channel (C.cf): its folder is always on demand.
  if (C && C.cf) return lsHost && !!(cloudCfg && cloudCfg.auth);
  return lsHost ? (cloudLazy && !!(cloudCfg && cloudCfg.auth)) : !!(idxByDir && idxByDir.size);
}
// What to ask the host for the cloud folder at lower-case rel lo: under a Dropbox-folder
// channel's cache (C.scope) it is that folder (C.cf, rel from the folder); anything else is the
// workspace (the home's .ssh, the app store). The answer's keys are relative to what was asked.
function cloudArgs(C, lo) {
  if (C && C.cf) { const s = relLo(C.scope); if (lo === s) return { rel: '', cf: C.cf }; if (lo.startsWith(s + '/')) return { rel: lo.slice(s.length + 1), cf: C.cf }; }
  return { rel: lo };
}
// A listing key back to the bridge's own (OPFS) rel.
const keyRel = (C, args, p) => (args.cf ? (C.scope + (p ? '/' + p : '')) : p);
const relLo = (rel) => String(rel || '').replace(/^\/+|\/+$/g, '').toLowerCase();
function kidsOf(list) {
  if (!list) return null;
  const kids = new Map();
  for (const [p, e] of Object.entries(list)) { const n = p.split('/').pop(); if (n) kids.set(n.toLowerCase(), { n, e }); }
  return kids;
}
// The cloud folder's entries, or null (no cloud-only files here, no such cloud folder, or the
// listing failed -- said once as a note; local files still list).
async function lsDir(C, dir, listing) {   // listing: a READDIR asked (only those make a walk)
  if (!lsHost) {   // older host: its index
    const ix = await loadIndex(C), lo0 = relLo(dir);
    const kids = ix.get(lo0);
    if (kids) return kids;
    const self0 = idxEntry(lo0);
    return self0 && self0.kind === 'folder' ? new Map() : null;
  }
  if (!haveIndex(C)) return null;
  const lo = relLo(dir);
  const have = lsDirs.get(lo);
  if (have && (Date.now() - have.at < LS_TTL_MS || sweepLive(have.tree))) return have.kids;
  let p = lsWait.get(lo);
  if (!p) {
    const gen = lsGen;
    p = (async () => {
      if (C) C.phase = 'listing the cloud folder /' + lo;
      const r = await askHost(C, 'cloud-ls', cloudArgs(C, lo), LS_MS);
      if (!r || !r.ok) {
        note(C, 'walios: could not list ' + cloudName() + ' folder /' + lo + ' (' + (r ? r.error : 'the app did not answer') + ') - only local files are shown');
        return null;
      }
      const kids = r.list === false ? null : kidsOf(r.list);
      if (gen === lsGen) lsDirs.set(lo, { at: Date.now(), kids });
      if (listing) noteWalk(C, lo);
      return kids;
    })().finally(() => { if (lsWait.get(lo) === p) lsWait.delete(lo); });
    lsWait.set(lo, p);
  }
  return p;
}
// One cloud entry ({kind, size, serverModified, path}) by its rel, from its folder's listing.
async function cloudEntry(C, rel) {
  const lo = relLo(rel); if (!lo) return null;
  const cut = lo.lastIndexOf('/');
  const kids = await lsDir(C, cut < 0 ? '' : lo.slice(0, cut));
  const k = kids && kids.get(cut < 0 ? lo : lo.slice(cut + 1));
  return k ? k.e : null;
}
// Everything the cloud has under rel (one recursive call): lower-case rel -> entry; null when
// it could not be listed.
async function lsTree(C, rel) {
  if (!lsHost) {   // older host: its index
    await loadIndex(C);
    const lo0 = relLo(rel), out0 = new Map();
    for (const [k, e] of (idxByPath || new Map())) if (k === lo0 || k.startsWith(lo0 + '/')) out0.set(k, e);
    return out0;
  }
  if (!haveIndex(C)) return null;
  const args = cloudArgs(C, relLo(rel));
  const r = await askHost(C, 'cloud-ls', Object.assign({ recursive: true }, args), LS_TREE_MS);
  if (!r || !r.ok) { note(C, 'walios: could not list ' + cloudName() + ' under /' + relLo(rel) + ' (' + (r ? r.error : 'the app did not answer') + ')'); return null; }
  const out = new Map();
  for (const [p, e] of Object.entries(r.list || {})) out.set(keyRel(C, args, p).toLowerCase(), e);
  return out;
}
// ---- sweeps: one command reading a whole cloud folder tree (grep -r, find -exec cat, cp -r) ----
// Measured 2026-12-01 (1,097 files / 60 MB, desktop/test/grep-cloud-bench.mjs): a cold `grep -r`
// over a dehydrated folder took 848 s -- one list_folder per directory (~428, ~72 s) and one
// download per file, strictly one at a time (a channel serves one request at a time, so even 8
// parallel readers in the guest downloaded one file at a time). A sweep is recognized here, at
// the storage layer, whatever program makes it:
//   1. three cloud listings in a row within SWEEP_IDLE_MS = a walk: the walk's top folder is
//      listed ONCE, recursively (capped at TREE_CAP entries; a capped answer is incomplete and is
//      not used -- that tree is "too big" and keeps the per-folder listings). Every folder under
//      it is then answered from that one listing for as long as the walk keeps using it;
//   2. three cloud-only files opened in one tree (or one folder) = a sweep: the rest of that
//      tree's cloud-only files come down in the background, RA_CONC at a time, outside the
//      channel's one-at-a-time loop. The guest's own open waits for an in-flight read-ahead of
//      the same file instead of downloading it twice. It stops when the guest stops reading
//      there (SWEEP_IDLE_MS), at RA_MAX_BYTES, or where the per-command download budget ends.
// Nothing fails on a guess: a tree too big to list, or a file too big to read ahead, is simply
// left to the old per-file path.
const SWEEP_IDLE_MS = 10000, SWEEP_MAX_MS = 15 * 60000, TREE_CAP = 10001, SWEEP_LS_N = 3, SWEEP_OPEN_N = 3;
const RA_CONC = 12, RA_MAX_FILE = 100 * 1048576, RA_MAX_BYTES = 512 * 1048576;
let trees = [];              // [{ root, at, used, names: Map(lo -> name), files: [lo] }] live tree listings
let treeBig = new Map();     // root -> when it was too big to list in one go (not tried again for a while)
const seeding = new Set();   // roots being listed
const under = (lo, root) => root === '' || lo === root || lo.startsWith(root + '/');
// Is this tree listing still in use? Using it keeps it alive (a slow cold walk takes minutes).
function sweepLive(t) {
  if (!t) return false;
  const now = Date.now();
  if (now - t.used > SWEEP_IDLE_MS || now - t.at > SWEEP_MAX_MS) return false;
  t.used = now;
  return true;
}
function noteWalk(C, lo) {
  if (!lsHost) return;
  const now = Date.now();
  // A walk goes DOWN from the first folder it lists. A listing outside it starts a new walk:
  // two unrelated commands in a row must not merge into one walk of their common ancestor
  // (often the whole workspace -- measured: it listed and read ahead every project).
  // Per channel (C.walk: { root, n, t }): one kernel's command, never two kernels' listings merged.
  // The workspace root never starts or joins a walk: the kernel lists it while resolving any /root/...
  // path, and a walk rooted there covers everything but may not be listed in one go (seedTree), so it
  // stayed stuck at the root and the project folder below was never listed whole (live grep -r 757.8 s).
  if (!C || !lo) return;
  const w = C.walk;
  if (w && now - w.t < SWEEP_IDLE_MS && under(lo, w.root)) { w.n++; w.t = now; }
  else C.walk = { root: lo, n: 1, t: now };
  if (C.walk.n >= SWEEP_LS_N) seedTree(C, C.walk.root);
}
// One recursive listing of root, installed as every folder's listing under it (background: the
// guest's current request goes on with its own per-folder listing meanwhile).
async function seedTree(C, root) {
  // Never the whole workspace in one go (desktop/test/real-dropbox-e2e.mjs pins it: a big workspace
  // is thousands of listing pages). A walk from the workspace root keeps its per-folder listings, and
  // read-ahead still works folder by folder. A Dropbox-folder project's own root is one folder: fine.
  if (!root && !(C && C.cf)) return;
  if (seeding.has(root) || trees.some((t) => under(root, t.root) && sweepLive(t))) return;
  const big = treeBig.get(root); if (big && Date.now() - big < SWEEP_MAX_MS) return;
  seeding.add(root);
  const gen = lsGen;
  let r = null;
  const args = cloudArgs(C, root);
  try { r = await askHost(C, 'cloud-ls', Object.assign({ recursive: true, cap: TREE_CAP }, args), LS_TREE_MS); } finally { seeding.delete(root); }
  if (!r || !r.ok || !r.list || gen !== lsGen) return;
  if (r.capped) { treeBig.set(root, Date.now()); return; }
  const now = Date.now();
  const t = { root, at: now, used: now, names: new Map(), files: [] };
  const dirs = new Map([[root, new Map()]]);
  for (const [p0, e] of Object.entries(r.list)) {
    const p = keyRel(C, args, p0), lo = p.toLowerCase(), cut = lo.lastIndexOf('/'), parent = cut < 0 ? '' : lo.slice(0, cut), n = p.slice(cut + 1);
    if (!under(parent, root)) continue;
    if (!dirs.has(parent)) dirs.set(parent, new Map());
    dirs.get(parent).set(n.toLowerCase(), { n, e });
    t.names.set(lo, n);
    if (e.kind === 'folder') { if (!dirs.has(lo)) dirs.set(lo, new Map()); }
    else t.files.push(lo);
  }
  t.files.sort();
  for (const [d, kids] of dirs) lsDirs.set(d, { at: now, kids, tree: t });
  trees = trees.filter((x) => !under(x.root, root) && sweepLive(x));
  trees.push(t);
}
// ---- read-ahead ----
// lower-case rel -> { p, cancelled, writing }: a file coming down in the background.
const raFly = new Map();
// Dropbox-folder channels (C.cf) have no sync engine behind their cache: lower-case rel -> the
// rev the cached copy came from, or 'local' (written here; its upload is the host's). An open
// checks it against the folder's listing (cfFresh).
const cfRevs = new Map();
// When a folder was last written by the chat (lower-case dir -> ms): the deletion sweep below
// waits this out, so a file written and uploaded just now is not swept while the folder's
// cached listing (LS_TTL_MS) still predates its upload.
const wroteAt = new Map();
// The guest touched rel (any open): a read-ahead over its tree/folder is still wanted.
function raTouch(C, lo) {
  const s = C.ra, now = Date.now();
  if (s && under(lo, s.scope)) s.t = now;
  // ...and so is the tree listing over it: a sweep reading files already read ahead lists no folders,
  // and its tree expired mid-walk (measured: 55 recursive listings in one cold grep -r).
  for (const t of trees) if (under(lo, t.root) && now - t.used <= SWEEP_IDLE_MS) t.used = now;
}
// A cloud-only file was just downloaded for the guest: is this a sweep? Then read ahead.
function readAhead(C, rel) {
  if (!cloud()) return;
  const lo = relLo(rel), now = Date.now();
  const cut = lo.lastIndexOf('/'), dir = cut < 0 ? '' : lo.slice(0, cut);
  const t = trees.find((x) => under(lo, x.root) && sweepLive(x));
  const scope = t ? t.root : dir;
  let s = C.ra;
  if (!s || s.scope !== scope || now - s.t > SWEEP_IDLE_MS) s = C.ra = { scope, n: 0, t: now, started: false, stop: false };
  s.n++; s.t = now;
  if (s.started || s.n < SWEEP_OPEN_N) return;
  s.started = true;
  // The guest's own spelling of the scope (OPFS names are case-sensitive; the cloud's are not).
  const pre = scope ? String(rel).replace(/^\/+/, '').slice(0, scope.length) : '';
  let list;   // [{ lo, rel, e }] in path order
  if (t) {
    list = [];
    for (const f of t.files) {
      const segs = f.slice(scope ? scope.length + 1 : 0).split('/'), names = [];
      let acc = scope, ok = true;
      for (const sg of segs) { acc = acc ? acc + '/' + sg : sg; const n = t.names.get(acc); if (!n) { ok = false; break; } names.push(n); }
      const kid = ok && lsDirs.get(f.slice(0, f.lastIndexOf('/') < 0 ? 0 : f.lastIndexOf('/')));
      const ent = kid && kid.kids && kid.kids.get(f.slice(f.lastIndexOf('/') + 1));
      if (ent) list.push({ lo: f, rel: (pre ? pre + '/' : '') + names.join('/'), e: ent.e });
    }
  } else {
    const have = lsDirs.get(dir); if (!have || !have.kids) return;
    list = [...have.kids.values()].filter((k) => k.e.kind !== 'folder')
      .map((k) => ({ lo: (dir ? dir + '/' : '') + k.n.toLowerCase(), rel: (pre ? pre + '/' : '') + k.n, e: k.e }))
      .sort((a, b) => (a.lo < b.lo ? -1 : a.lo > b.lo ? 1 : 0));
  }
  // The guest walks in name order: start just past the file it opened, then wrap around.
  let i = list.findIndex((f) => f.lo > lo); if (i < 0) i = 0;
  runReadAhead(C, s, list.slice(i).concat(list.slice(0, i)));
}
function runReadAhead(C, s, order) {
  let i = 0, bytes = 0, fly = 0, flyBytes = 0;
  const alive = () => !s.stop && C.ra === s && Date.now() - s.t <= SWEEP_IDLE_MS && !C.closed && !C.poisoned && !!cloud();
  const lane = async () => {
    while (i < order.length && alive()) {
      const f = order[i++], size = f.e.size | 0;
      if (raFly.has(f.lo) || isTomb(f.rel) || raIsGone(f.lo) || size > RA_MAX_FILE || (sharedDirs && isShared(f.rel))) continue;
      if (await isLocal(f.rel) || raFly.has(f.lo)) continue;
      // The per-command budget counts downloads still in flight too (they count once written):
      // RA_CONC lanes checking it at once would otherwise all pass it.
      if (dlBudget && !inGitDir(f.rel) && ((C.dlN | 0) + fly >= dlBudget.files || (C.dlBytes | 0) + flyBytes + size > dlBudget.bytes)) { s.stop = true; return; }
      if (bytes + size > RA_MAX_BYTES) { s.stop = true; return; }
      bytes += size; fly++; flyBytes += size;
      const job = { cancelled: false, writing: null, p: null };
      raFly.set(f.lo, job);
      job.p = raOne(C, f, job);
      try { await job.p; } catch (_) {} finally { fly--; flyBytes -= size; if (raFly.get(f.lo) === job) raFly.delete(f.lo); }
    }
  };
  for (let k = 0; k < RA_CONC; k++) lane();
}
async function raOne(C, f, job) {
  const c = cloud(); if (!c) return;
  const bytes = await bounded(Promise.resolve().then(() => c.download(f.e.path || (c.workingRoot() + '/' + f.rel), { team: !!f.e.team })), DOWNLOAD_MS, 'downloading ' + f.rel);
  // Re-checked at the last moment: the guest may have deleted, renamed or created it meanwhile.
  if (job.cancelled || isTomb(f.rel) || raIsGone(f.lo) || await isLocal(f.rel)) return;
  job.writing = (async () => {
    if (job.cancelled) return;
    const { d, name } = await parentOf(f.rel, 1);
    if (job.cancelled) return;
    const sh = await openSync(await d.getFileHandle(name, { create: true }), 12);
    try { sh.truncate(0); shWrite(sh, bytes, 0); sh.flush(); } finally { sh.close(); }
    bump(f.rel);
    C.dlN = (C.dlN || 0) + 1; C.dlBytes = (C.dlBytes || 0) + bytes.length;
    if (C.cf) cfRevs.set(f.lo, f.e.rev || '');
    post(C, { t: 'hydrated', rel: f.rel, size: bytes.length, rev: f.e.rev || '' });
  })();
  await job.writing;
}
// Before the guest deletes or renames rel: read-aheads under it are called off, and one already
// writing finishes first, so it cannot land after the delete (resurrecting the file) or recreate
// a renamed folder under its old name.
// A path renamed away is not tombstoned until the page answers (its delete handshake), and the
// cloud still lists it meanwhile: queued read-aheads skip it from the moment of the rename.
const raGone = new Set();
const raIsGone = (lo) => { if (!raGone.size) return false; for (let i = lo.length; i > 0; i = lo.lastIndexOf('/', i - 1)) if (raGone.has(lo.slice(0, i))) return true; return false; };
async function raSettle(rel, gone) {
  if (gone) raGone.add(relLo(rel));
  if (!raFly.size) return;
  const lo = relLo(rel), wait = [];
  for (const [k, job] of raFly) if (under(k, lo)) { job.cancelled = true; if (job.writing) wait.push(job.writing.catch(() => {})); }
  if (wait.length) await Promise.all(wait);
}
// ---- legacy backend: an older host's whole-workspace index ----
const IDB_DEFAULT = { db: 'walios-cloud', store: 'cloudIndex', key: 'index' };   // the provider config's indexStore overrides it
function indexStore() { return Object.assign({}, IDB_DEFAULT, (cloudCfg && cloudCfg.indexStore) || {}); }
let idxByDir = null;         // lower-case dir path -> Map(lower name -> {n, e})
let idxByPath = null;        // lower-case rel path -> entry
let idxPromise = null;
let idxGen = 0;              // bumped whenever the index is dropped: a load that started earlier must not install its (older) result
let pushedIdx;               // the index as the host pushed it ({t:'cloud-index'}); undefined = read IndexedDB
// Resolves the parsed index, null when there is none, or 'timeout' when IndexedDB did not
// answer within IDB_MS. Never hangs.
function idbReadIndex(key) {
  return new Promise((resolve) => {
    const st = indexStore();
    let settled = false, dbRef = null;
    const done = (v) => { if (settled) return; settled = true; clearTimeout(t); try { dbRef && dbRef.close(); } catch {} resolve(v); };
    const t = setTimeout(() => done('timeout'), IDB_MS);
    let req; try { req = indexedDB.open(st.db); } catch { return done(null); }
    req.onupgradeneeded = () => { try { req.result.createObjectStore(st.store); } catch {} };
    req.onerror = () => done(null);
    req.onblocked = () => {};
    req.onsuccess = () => {
      const db = req.result; dbRef = db;
      if (settled) { try { db.close(); } catch {} return; }
      let g; try { g = db.transaction(st.store, 'readonly').objectStore(st.store).get(key); }
      catch { return done(null); }
      g.onerror = () => done(null);
      g.onsuccess = () => { let v = null; try { v = g.result ? JSON.parse(g.result) : null; } catch {} done(v); };
    };
  });
}
async function loadIndex(C) {
  if (idxByDir) return idxByDir;
  if (!idxPromise) idxPromise = (async () => {
    const gen = idxGen;
    let raw;
    if (pushedIdx) raw = pushedIdx;
    else {
      if (C) C.phase = 'reading the cloud file list (IndexedDB)';
      raw = await idbReadIndex(indexStore().key);
      if (raw === 'timeout') {
        note(C, 'walios: the cloud file list did not load (IndexedDB did not answer in ' + IDB_MS / 1000 + 's) - cloud-only files are not listed right now; local files work normally');
        setTimeout(() => { if (idxGen === gen && !pushedIdx) dropIndex(); }, 60000);
        raw = null;
      }
      if (gen !== idxGen) return loadIndex(C);
    }
    raw = raw || {};
    const byDir = new Map(), byPath = new Map();
    for (const k of Object.keys(raw)) {
      const rel = k.replace(/^\/+/, ''); if (!rel) continue;
      const e = raw[k];
      byPath.set(rel.toLowerCase(), e);
      const cut = rel.lastIndexOf('/');
      const dir = cut < 0 ? '' : rel.slice(0, cut).toLowerCase();
      const name = cut < 0 ? rel : rel.slice(cut + 1);
      let d = dir;
      for (;;) {
        if (!byDir.has(d)) byDir.set(d, new Map());
        const c2 = d.lastIndexOf('/'); const parent = c2 < 0 ? '' : d.slice(0, c2);
        if (d === '') break;
        const dn = c2 < 0 ? d : d.slice(c2 + 1);
        if (!byDir.has(parent)) byDir.set(parent, new Map());
        if (!byDir.get(parent).has(dn)) byDir.get(parent).set(dn, { n: dn, e: { kind: 'folder' } });
        d = parent;
      }
      byDir.get(dir).set(name.toLowerCase(), { n: name, e });
    }
    if (gen === idxGen) { idxByDir = byDir; idxByPath = byPath; }
    return byDir;
  })();
  return idxPromise;
}
const idxEntry = (rel) => (idxByPath ? idxByPath.get(String(rel).toLowerCase()) : null);
const cloudMs = (e) => (e && (e.serverModified || e.cloudMtime) ? (Date.parse(e.serverModified || e.cloudMtime) || 0) : 0);

async function isLocal(rel, hit) {          // hit: an object that receives { d, name, fh } when local
  try { const { d, name } = await parentOf(rel); const fh = await d.getFileHandle(name); if (hit) Object.assign(hit, { d, name, fh }); return true; }
  catch { return false; }
}
// Pull a cloud-only file's bytes into OPFS. Returns true if the file is local
// afterwards; THROWS when it is indexed but could not be fetched, so the caller
// reports a real error instead of an empty read (the whole point of this work).
const inGitDir = (rel) => /(^|\/)\.git\//.test(String(rel));
// Dropbox compares names case-insensitively; OPFS (and Linux) do not. Two names that differ
// only in case (README and readme, a git tree with both) are two files here and ONE in the
// cloud, where one silently replaces the other. Said once per pair when such a name is
// created while a cloud is connected: against the cloud index, and against names created
// in this tab this session.
const createdCase = new Map();              // lower-case rel -> rel as created
function caseClash(C, rel) {
  rel = String(rel).replace(/^\/+/, '');
  if (!rel || !cloud()) return;
  const lo = rel.toLowerCase();
  let other = null;
  const prev = createdCase.get(lo);
  if (prev && prev !== rel) other = prev;
  if (!other) {   // against the folder's cloud listing, if one is at hand (no network on a create)
    const cut = rel.lastIndexOf('/');
    const dk = cut < 0 ? '' : rel.slice(0, cut).toLowerCase();
    const kd = lsHost ? (lsDirs.get(dk) || {}).kids : (idxByDir && idxByDir.get(dk));
    const k = kd && kd.get((cut < 0 ? rel : rel.slice(cut + 1)).toLowerCase());
    if (k && k.n !== (cut < 0 ? rel : rel.slice(cut + 1))) other = (cut < 0 ? '' : rel.slice(0, cut + 1)) + k.n;
  }
  createdCase.set(lo, rel);
  if (other) note(C, 'walios: /' + rel + ' and /' + other + ' differ only in letter case; ' + cloudName()
    + ' treats them as ONE file, so in the cloud one will replace the other. Rename one of them.');
}
// ---- installed shared apps: the team hub's listing, not OPFS's ----------------
// <sharedDir>/<app>/... mirrors the host's shared-app hub, and the hub is the
// ONLY source of truth for what exists there. OPFS holds just the files fetched so far, and
// may hold leftovers of apps the hub dropped; the workspace cloud index never covers this
// folder. So, once the host has sent the hub's file list ('shared-index', every run start):
//   listing -> that list, plus what was written here in an app the hub has (an edit or a new file
//              the host has not published yet); a leftover of a dropped app is not shown,
//   opening -> a file not fetched yet comes down through the host (the page knows the hub),
//   rm      -> deletes on the hub through the host and answers with the hub's answer,
//   mv      -> the same for the old name (put back when the hub refuses).
// The folder is the host's in every scope (homeShared): a folder-scoped or cloud channel reaches it too.
// No list from the host (an older host) = the old behaviour: OPFS as it is.
const isShared = (rel) => { if (!SHARED) return false; const r = String(rel).replace(/^\/+/, '').toLowerCase(); return r === SHARED || r.startsWith(SHARED + '/'); };
let sharedDirs = null;                        // dir (lower) -> Map(name lower -> {n, d} | {n, s, m})
let sharedFiles = null;                       // file (lower) -> true
// Apps (lower id) whose list holds a file of unknown size: an app never opened on that page is
// known by its main file and manifest alone (sharing.js install), which listed as 0 bytes dated
// 1970 -- an empty file, to a model. Listing such an app's folder asks the host to have the page
// list that app first (sharedListApp); asked once per app per bridge.
let sharedUnknown = new Set();
const sharedAsked = new Set();
const sharedMade = new Set();                 // folders made here that hold no file yet (lower-case rel)
const sharedApp = (rel) => String(rel).replace(/^\/+/, '').toLowerCase().split('/').slice(0, SHARED.split('/').length + 1).join('/');
const sharedLive = (rel) => sharedDirs.has(sharedApp(rel));   // the app rel is in is on the hub
async function sharedHas(rel) { return sharedFiles.has(String(rel).replace(/^\/+/, '').toLowerCase()) || (sharedLive(rel) && await isLocal(rel)); }
async function anyFile(d) { for await (const h of d.values()) if (h.kind === 'file' || await anyFile(h)) return true; return false; }
// One folder: the hub's entries and the local ones -> Map(stored name -> listing entry), or null.
async function sharedList(C, rel) {
  const lr = String(rel).replace(/^\/+/, '').toLowerCase(), kids = sharedDirs.get(lr), out = new Map();
  if (kids) for (const [k, e] of kids) out.set(k, Object.assign({}, e));
  if (lr === SHARED || !sharedLive(rel)) return kids ? out : null;
  let d = null; try { d = await walkDir(rel); } catch (_) {}
  if (!d && !kids) return null;
  let any = !!kids || sharedMade.has(lr);
  if (d) for await (const [n, h] of d.entries()) {
    const k = n.toLowerCase();
    if (h.kind === 'file') { const f = await h.getFile(); out.set(k, { n, s: f.size, m: f.lastModified }); any = true; }
    else if (!out.has(k) && (sharedMade.has(lr + '/' + k) || await anyFile(h))) { out.set(k, { n, d: 1 }); any = true; }
  }
  return any ? out : null;
}
// Delete rel on the hub: 0, or the errno to answer. ENOENT = the hub does not have it.
async function sharedRemove(C, rel) {
  C.phase = 'deleting on the team hub'; C.phaseRel = rel;
  const p = await askHost(C, 'shared-remove', { rel: String(rel).replace(/^\/+/, '') }, BUDGET_MS - 5000);
  const r = p && Array.isArray(p.results) && p.results[0];
  return r && r.ok ? 0 : !r ? EIO : r.code === 'ENOENT' ? ENOENT : r.code === 'EPERM' ? EACCES : EIO;
}
// A new name under the shared folder: only inside an app the hub has (anything else would never
// be published, and never be listed again).
function sharedNoNew(C, rel) {
  if (!(sharedDirs && isShared(rel)) || sharedLive(rel)) return false;
  note(C, 'walios: /' + String(rel).replace(/^\/+/, '') + ' was not created: ' + SHARED + '/ only holds the apps your team has already installed.');
  return true;
}
function setShared(files, apps) {
  if (!Array.isArray(files) || !SHARED) { sharedDirs = sharedFiles = null; return; }
  const D = SHARED.split('/').length;          // segs[D] is the app
  const dirs = new Map([[SHARED, new Map()]]), fl = new Map();
  sharedUnknown = new Set();
  for (const f of files) {
    const p = String((f && f.path) || '').replace(/^\/+/, '');
    if (!isShared(p) || p.toLowerCase() === SHARED) continue;
    const segs = p.split('/');
    if (f.size == null && segs[D]) sharedUnknown.add(segs[D].toLowerCase());
    for (let i = D + 1; i <= segs.length; i++) {        // <sharedDir>/<app>/...
      const parent = segs.slice(0, i - 1).join('/').toLowerCase(), name = segs[i - 1];
      if (!dirs.has(parent)) dirs.set(parent, new Map());
      const last = i === segs.length;
      if (!dirs.get(parent).has(name.toLowerCase())) dirs.get(parent).set(name.toLowerCase(), last
        ? { n: name, s: (f.size | 0), m: f.mtime ? (Date.parse(f.mtime) || 0) : 0 }
        : { n: name, d: 1 });
    }
    fl.set(p.toLowerCase(), true);
  }
  // an app stays a folder while the hub holds it, even with no file left in it
  for (const id of Array.isArray(apps) ? apps : []) {
    const n = String(id), k = n.toLowerCase(); if (!n || n.includes('/')) continue;
    if (!dirs.get(SHARED).has(k)) dirs.get(SHARED).set(k, { n, d: 1 });
    if (!dirs.has(SHARED + '/' + k)) dirs.set(SHARED + '/' + k, new Map());
  }
  sharedDirs = dirs; sharedFiles = fl;
}
// After a delete on the hub: drop the path (a file or a whole subtree) from the list.
function sharedForget(rel) {
  if (!sharedDirs) return;
  const lr = String(rel).replace(/^\/+/, '').toLowerCase();
  for (const k of [...sharedFiles.keys()]) if (k === lr || k.startsWith(lr + '/')) sharedFiles.delete(k);
  for (const k of [...sharedDirs.keys()]) if (k === lr || k.startsWith(lr + '/')) sharedDirs.delete(k);
  const cut = lr.lastIndexOf('/'); const pd = sharedDirs.get(lr.slice(0, cut));
  if (pd) pd.delete(lr.slice(cut + 1));
}
// A round trip to the host ('host-req'); null on timeout or no host answer.
const hostWaits = new Map(); let hostSeq = 0;
// Never past the request's own budget (C.deadline, set by serve): one request can ask the host
// several times in a row (a cloud listing per directory of a path), and each wait had its own
// bound under the watchdog's but their SUM did not -- one slow host (an rclone rcd busy with a
// big listing) then tripped the watchdog, which poisoned the channel and retired the kernel.
// Now the request runs out of budget by itself: null here, EIO/degraded from handle(), and the
// channel stays healthy.
function askHost(C, kind, data, ms) {
  const id = ++hostSeq;
  if (C && C.deadline) ms = Math.min(ms, C.deadline - Date.now());
  if (!(ms > 0)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const t = setTimeout(() => { hostWaits.delete(id); resolve(null); }, ms);
    hostWaits.set(id, (payload) => { clearTimeout(t); hostWaits.delete(id); resolve(payload); });
    post(C, Object.assign({ t: 'host-req', id, kind }, data));
  });
}
async function sharedListApp(C, rel) {
  const app = String(rel).replace(/^\/+/, '').split('/')[SHARED.split('/').length];
  if (!app || !sharedUnknown.has(app.toLowerCase()) || sharedAsked.has(app.toLowerCase())) return;
  sharedAsked.add(app.toLowerCase());
  C.phase = 'listing a shared app (team hub)'; C.phaseRel = rel;
  const p = await askHost(C, 'shared-list', { app }, 20000);   // an older host: no answer, the list stays
  if (p && Array.isArray(p.files)) setShared(p.files, p.apps);
}
async function sharedHydrate(C, rel) {
  if (!sharedFiles.has(String(rel).replace(/^\/+/, '').toLowerCase())) return false;   // not on the hub: ENOENT
  C.phase = 'downloading a shared app file (team hub)'; C.phaseRel = rel;
  const p = await askHost(C, 'hydrate', { rel: String(rel).replace(/^\/+/, '') }, DOWNLOAD_MS - 5000);
  if (!(p && p.ok)) throw new Error('the team hub file could not be fetched');
  return isLocal(rel);
}

async function hydrate(C, rel, hit) {      // hit: see isLocal; filled only when nothing came down or went

  if (sharedDirs && isShared(rel)) return (await isLocal(rel)) || sharedHydrate(C, rel);
  const lo = relLo(rel);
  raTouch(C, lo);
  const fly = raFly.get(lo);             // coming down in a read-ahead: wait for it, not a second download
  if (fly) { C.phase = 'waiting for the read-ahead of the cloud-only file'; C.phaseRel = rel; try { await fly.p; } catch (_) {} }
  if (await isLocal(rel, C.cf ? null : hit)) return C.cf ? cfFresh(C, rel, lo) : true;
  if (isTomb(rel)) return false;         // the guest deleted it; do not pull it back
  C.hydrating++;
  let ok;
  try { ok = await hydrateInner(C, rel); } finally { C.hydrating--; }
  if (ok) readAhead(C, rel);
  return ok;
}
// A cached copy in a Dropbox-folder channel, against the folder as it is now (its listing, kept
// LS_TTL_MS or for a live sweep): changed there -> downloaded again; deleted there -> the copy goes
// (ENOENT). A copy written here ('local') always stays, and so does every copy when the listing
// could not be had (a failure is never read as a delete).
async function cfFresh(C, rel, lo) {
  const known = cfRevs.get(lo);
  if (known === 'local' || !cloudArgs(C, lo).cf) return true;
  const e = await cloudEntry(C, rel);
  const cut = lo.lastIndexOf('/'), rec = lsDirs.get(cut < 0 ? '' : lo.slice(0, cut));
  if (!rec) return true;
  if (!e) {
    if (known === undefined) return true;
    try { const { d, name } = await parentOf(rel); await d.removeEntry(name); } catch (_) {}
    cfRevs.delete(lo); bump(rel);
    return false;
  }
  if (e.kind === 'folder' || !e.rev || e.rev === known) return true;
  C.hydrating++;
  try { return await hydrateInner(C, rel); } finally { C.hydrating--; }
}
async function hydrateInner(C, rel) {
  const e = await cloudEntry(C, rel);
  if (!e || e.kind === 'folder') return false;          // not a cloud file: normal ENOENT
  const c = cloud();
  if (!c) throw new Error('no ' + cloudName() + ' connection in this tab');
  // shellfs: one command may download only so many cloud-only files (grep -r over a Dropbox
  // tree would otherwise fetch all of it). Counted per channel, reset on the run's flush.
  // A git repository's internals are exempt: git needs every object it touches, and a repo
  // whose .git went cloud-only (the 24h purge, or a fresh device) failed mid-command with
  // EDQUOT after a few objects -- "git status" broken by a cap meant for grep -r.
  if (dlBudget && !inGitDir(rel) && (C.dlN >= dlBudget.files || C.dlBytes >= dlBudget.bytes)) { const q = new Error('download budget spent'); q.quota = true; throw q; }
  C.phase = 'downloading the cloud-only file'; C.phaseRel = rel;
  const bytes = await bounded(Promise.resolve().then(() => c.download(e.path || (c.workingRoot() + '/' + rel), { team: !!e.team })), DOWNLOAD_MS, 'downloading ' + rel);
  const { d, name } = await parentOf(rel, 1);
  const sh = await openSync(await d.getFileHandle(name, { create: true }), 12);
  try { sh.truncate(0); shWrite(sh, bytes, 0); sh.flush(); } finally { sh.close(); }
  bump(rel);
  C.dlN = (C.dlN || 0) + 1; C.dlBytes = (C.dlBytes || 0) + bytes.length;
  // Tell the spawner, which records a clean sync-state entry so a later edit
  // writes back instead of the copy being re-downloaded or treated as new.
  if (C.cf) cfRevs.set(relLo(rel), e.rev || '');
  post(C, { t: 'hydrated', rel, size: bytes.length, rev: e.rev || '' });
  return true;
}

async function walkDirFull(rel, create) {    // -> dir handle at rel, walked from the root
  let d = root;
  for (const s of rel.split('/').filter(Boolean)) d = await d.getDirectoryHandle(s, { create: !!create });
  return d;
}
// Every op's walk goes through the handle cache (below). A success is the same as the full
// walk's (a held handle resolves its PATH at use time, creates included: see the cache's
// comment); any failure redoes the full walk, so errors and errnos are exactly the old ones.
// Measured 2026-12-03 (rig, /root): a git init+add+commit of 100 files made 5,347
// getDirectoryHandle calls (2.0s of the bridge's 3.9s in a 4.7s run); writing 200 small
// files made 803 (195ms of 716ms).
async function walkDir(rel, create) {        // -> dir handle at rel
  try { return await walkDirCached(rel, create); }
  catch (_) { return await walkDirFull(rel, create); }
}
// READDIR's walk, with the ancestors' handles cached. Measured 2026-11-03 on a dehydrated
// workspace (1,813 directories, 96% of them cloud-only): one `du -s /root` made 3,626
// READDIRs, every one walking its path from the root a segment at a time -- 10,794
// getDirectoryHandle calls, 4.1-8.8s of the bridge's 5.9-16.2s.
//
// Why this cannot list something that is not there: a held directory handle resolves its
// PATH each time it is used (pinned by tests/e2e/opfs-handle-semantics.mjs, Chromium
// 149; Electron 44 has no directory move()): deleted -> NotFoundError, deleted and
// re-created -> the new contents, an ancestor deleted -> NotFoundError. And the directory
// itself is never taken from the cache: its last segment is looked up LIVE from the
// cached parent, so a listing sees exactly what a walk from the root would. Only failures
// can differ in their error NAME (an ancestor replaced by a file reads NotFoundError here,
// TypeMismatchError on a full walk), and READDIR treats every failure alike while there
// is a cloud index; without one, readdirDir redoes the full walk so the errno is the same.
// Creating through a held handle is path-based too: under a deleted directory it fails
// (NotFoundError, nothing resurrected), under a re-created one it lands in the new one
// (tests/e2e/opfs-handle-semantics.mjs, cases 8). So walkDir/parentOf (every other op)
// use this cache as well, with a full walk on any failure.
const dirCache = new Map();                  // rel -> handle of a directory that EXISTED when cached
const DIR_CACHE_MAX = 20000;
async function walkDirCached(rel, create) {
  const segs = rel.split('/').filter(Boolean);
  let i = segs.length - 1, d = null;         // deepest cached PROPER ancestor
  for (; i > 0; i--) { d = dirCache.get(segs.slice(0, i).join('/')); if (d) break; }
  if (!d) { d = root; i = 0; }
  for (; i < segs.length; i++) {
    d = await d.getDirectoryHandle(segs[i], create ? { create: true } : undefined);
    if (dirCache.size >= DIR_CACHE_MAX) dirCache.clear();
    dirCache.set(segs.slice(0, i + 1).join('/'), d);
  }
  return d;
}
async function readdirDir(rel, C) {          // -> dir handle, or throws like walkDir(rel)
  try { return await walkDirCached(rel); }
  catch (e) { if (haveIndex(C)) throw e; return await walkDirFull(rel); }   // no index: the full walk's own error
}
async function parentOf(rel, create) {       // -> { d: parent dir handle, name }
  const segs = rel.split('/').filter(Boolean);
  return { d: await walkDir(segs.slice(0, -1).join('/'), create), name: segs[segs.length - 1] };
}
// A poisoned channel ignores late answers from the request that stalled (see `poisoned`).
function finish(C, res, aux) { if (C.poisoned || C.closed) return; finishNow(C, res, aux); }
// 64-bit sizes/offsets over the Int32 ctl window: an offset argument's HIGH 32 bits arrive in
// ctl[7] (the kernel writes it with every request), and a size answer's high bits go back in
// ctl[2] (the op slot, free once the request is done). Files past 2 GiB (git packs, disk
// images, datasets) used to wrap: a read at 3 GiB read at -1 GiB.
const TWO32 = 4294967296;
// FileSystemSyncAccessHandle.read()/write() in Chromium (149) do not throw when the disk or
// the origin's quota is full: they RETURN base::File::Error as an unsigned 32-bit number
// (-8 = FILE_ERROR_NO_SPACE comes back as 4294967288). That went to the guest as errno 8
// (ENOEXEC, "Exec format error"), and loops doing `done += n` overshot. A count larger than
// what was asked for (or <= 0 for a write) is a failure; -8 is ENOSPC, the rest EIO.
const shBad = (n, asked) => !(n >= 0) || n > asked;
const ioErrOf = (n) => (n | 0) === -8 ? ENOSPC : EIO;
function shWrite(sh, bytes, at) {           // all of bytes, or throws (QuotaExceededError on NO_SPACE)
  let done = 0;
  while (done < bytes.length) {
    const k = sh.write(bytes.subarray(done), { at: at + done });
    if (!(k > 0) || k > bytes.length - done) throw Object.assign(new Error('write failed (' + (k | 0) + ')'), { name: (k | 0) === -8 ? 'QuotaExceededError' : 'WriteError' });
    done += k;
  }
  return done;
}
function finishNow(C, res, aux) {
  const ctl = C.ctl;
  ctl[6] = res | 0;
  ctl[2] = (typeof aux === 'number' && aux >= 2147483648) ? Math.floor(aux / TWO32) : 0;
  ctl[7] = aux | 0;
  Atomics.add(ctl, 1, 1); Atomics.notify(ctl, 1);
}

// ---- open files: lock-free reads, one shared writer per file, private copy on a lock ----
// handles: id -> { id, C, rel, fh, mode, file, fileAt, gen, gone }
//   mode 'r': no lock. Reads come from the shared writer or copy if this tab has one for the
//             file, else from a File snapshot (refreshed when this tab changed the file, or
//             when it is older than SNAP_MS: another tab / the app may have rewritten it).
//   mode 'w': holds a reference on writers.get(rel) -- the ONE sync handle for that file.
//   mode 'c': holds a reference on copies.get(rel) -- the private copy (see startCopy).
// An id opened for reading turns into a writer on its first WRITE/TRUNC, so the kernel needs
// no notion of open flags: O_RDONLY files never take a lock.
const handles = new Map(); let nextId = 1;
const writers = new Map();                   // rel -> { sh, refs: Set<id> }
const opening = new Map();                   // rel -> promise: a writer (or copy) being set up
const copies = new Map();                    // rel -> { rel, buf, size, dirty, refs: Set<id>, committing, C }
const gens = new Map();                      // rel -> generation: bumped on every change made through this bridge
const genOf = (rel) => gens.get(rel) | 0;
// Other tabs have their own bridge, and a change made through one of them never bumped THIS
// bridge's generations: a read snapshot of a file another tab had just replaced (git's
// rename of index.lock over index) stayed in use for up to SNAP_MS, so this tab's git read
// the OLD index -- or old and new bytes mixed -- and wrote that back (two tabs committing
// into one repo: "unordered stage entries in index"). Every bump is now told to the other
// bridges of this origin (coalesced per task) and they bump too.
let gensBus = null;
const gensOut = new Set();
try {
  gensBus = new BroadcastChannel('walios-gens');
  gensBus.onmessage = (ev) => { const m = ev.data; if (m && Array.isArray(m.rels)) for (const r of m.rels) gens.set(r, genOf(r) + 1); };
} catch (_) { gensBus = null; }
function gensTell(rel) {
  if (!gensBus) return;
  if (!gensOut.size) setTimeout(() => { const rels = [...gensOut]; gensOut.clear(); try { gensBus.postMessage({ rels }); } catch (_) {} }, 0);
  gensOut.add(rel);
}
const bump = (rel) => { gens.set(rel, genOf(rel) + 1); gensTell(rel); };
const SNAP_MS = 1000;
const COPY_MAX = 256 * 1024 * 1024;          // a bigger file stays EBUSY rather than being copied into RAM
const isLockErr = (e) => !!e && (e.name === 'NoModificationAllowedError' || e.name === 'InvalidStateError');
// Chromium: 'readwrite-unsafe' handles do not lock each other out (across tabs too), only
// exclusive ones and createWritable streams. Elsewhere the option is ignored and the handle is
// the usual exclusive one -- same code, today's behaviour.
let unsafeMode = null;                       // learned from the first handle: does the browser honour it?
async function openSyncOnce(fh) {
  const sh = await fh.createSyncAccessHandle({ mode: 'readwrite-unsafe' });
  if (unsafeMode === null) unsafeMode = sh.mode === 'readwrite-unsafe';
  return sh;
}
async function openSync(fh, tries) {         // with a short retry: a lock held by an app write lasts milliseconds
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try { return await openSyncOnce(fh); }
    catch (e) { if (!isLockErr(e)) throw e; lastErr = e; if (i < tries - 1) await new Promise((r) => setTimeout(r, i < 5 ? 60 : 150)); }
  }
  throw lastErr;
}
async function fileHandleOf(rel) { const { d, name } = await parentOf(rel); return d.getFileHandle(name); }
async function getFH(e) { if (!e.fh) e.fh = await fileHandleOf(e.rel); return e.fh; }
function closeWriter(rel) {
  const w = writers.get(rel); if (!w) return;
  writers.delete(rel);
  try { w.sh.flush(); w.sh.close(); } catch {}
  bump(rel);
}
// A write met a lock this tab cannot release (another tab's exclusive handle, the app's own
// createWritable). Write a private copy instead of failing with EBUSY; it is saved over the
// file when its last writer closes (commitCopy). Meanwhile every channel of this tab reads and
// writes the copy, so they agree with each other.
async function startCopy(C, rel, fh) {
  const f = await fh.getFile();
  if (f.size > COPY_MAX) throw Object.assign(new Error('locked, and too big to copy'), { name: 'NoModificationAllowedError' });
  const buf = new Uint8Array(Math.max(f.size, 4096));
  buf.set(new Uint8Array(await f.arrayBuffer()), 0);
  copies.set(rel, { rel, buf, size: f.size, dirty: false, refs: new Set(), committing: false, C });
  note(C, 'walios: /' + rel + ' is open in another tab or by the app; writes go to a private copy that is saved over it once the file is closed');
}
async function toWriter(C, e) {
  for (;;) {
    if (e.mode !== 'r') return;
    const cp = copies.get(e.rel); if (cp) { cp.refs.add(e.id); e.mode = 'c'; return; }
    const w = writers.get(e.rel); if (w) { w.refs.add(e.id); e.mode = 'w'; return; }
    const p = opening.get(e.rel);
    if (p) { await p.catch(() => {}); if (!handles.has(e.id)) return; continue; }
    const rel = e.rel;
    C.phase = 'opening the file for writing (OPFS)'; C.phaseRel = rel;
    // Registered in `opening` in the same tick as the checks above (no await in between), so
    // two channels can never both open a writer for one file: the second waits and joins.
    const job = (async () => {
      const fh = await getFH(e);
      try { const sh = await openSync(fh, 12); writers.set(rel, { sh, refs: new Set() }); }
      catch (err) { if (!isLockErr(err)) throw err; await startCopy(C, rel, fh); }
    })();
    opening.set(rel, job);
    try { await job; } finally { if (opening.get(rel) === job) opening.delete(rel); }
    if (!handles.has(e.id)) {                // the channel went away while we were opening
      const w2 = writers.get(rel); if (w2 && !w2.refs.size) closeWriter(rel);
      return;
    }
  }
}
function ensureCap(cp, n) {
  if (n <= cp.buf.length) return;
  const nb = new Uint8Array(Math.max(n, cp.buf.length * 2)); nb.set(cp.buf.subarray(0, cp.size), 0); cp.buf = nb;
}
function cpWrite(cp, bytes, at) {
  ensureCap(cp, at + bytes.length);
  if (at > cp.size) cp.buf.fill(0, cp.size, at);
  cp.buf.set(bytes, at); cp.size = Math.max(cp.size, at + bytes.length); cp.dirty = true;
  return bytes.length;
}
function cpTrunc(cp, n) {
  ensureCap(cp, n);
  if (n > cp.size) cp.buf.fill(0, cp.size, n);
  cp.size = n; cp.dirty = true;
}
// Save a private copy over its file once nothing has it open. Retried (backing off to 10s)
// for as long as the file stays locked: giving up would lose the writes. Stops on its own if
// the file is reopened (the next close commits) or the copy is dropped (unlinked, renamed over).
async function commitCopy(cp) {
  if (cp.committing) return;
  cp.committing = true;
  const t0 = Date.now(); let warned = false;
  try {
    for (let i = 0; ; i++) {
      if (cp.refs.size || copies.get(cp.rel) !== cp) return;
      try {
        const sh = await openSyncOnce(await fileHandleOf(cp.rel));
        try {
          if (cp.refs.size || copies.get(cp.rel) !== cp) return;
          sh.truncate(cp.size);
          shWrite(sh, cp.buf.subarray(0, cp.size), 0);
          sh.flush();
        } finally { sh.close(); }
        copies.delete(cp.rel); bump(cp.rel);
        reportChange(cp.C, cp.rel);          // the sync ledger: these bytes are new
        return;
      } catch (e) {
        if (!isLockErr(e)) {
          try { console.error('[opfs-worker] could not save the private copy of', cp.rel, e); } catch {}
          note(cp.C, 'walios: could not save /' + cp.rel + ' (' + ((e && e.name) || e) + ') - the writes made to it while it was locked are lost');
          if (copies.get(cp.rel) === cp) copies.delete(cp.rel);
          return;
        }
        if (!warned && Date.now() - t0 > 30000) { warned = true; note(cp.C, 'walios: /' + cp.rel + ' is still locked by another tab or the app; its new contents are kept here and saved as soon as it is free'); }
        await new Promise((r) => setTimeout(r, Math.min(10000, 500 * (i + 1))));
      }
    }
  } finally { cp.committing = false; }
}
// Drop an id: its writer/copy reference first (the last one closes the writer / saves the copy).
function closeId(e) {
  handles.delete(e.id);
  if (e.mode === 'w') { const w = writers.get(e.rel); if (w) { w.refs.delete(e.id); if (!w.refs.size) closeWriter(e.rel); } }
  else if (e.mode === 'c') { const cp = copies.get(e.rel); if (cp) { cp.refs.delete(e.id); if (!cp.refs.size) { if (cp.dirty) commitCopy(cp); else copies.delete(e.rel); } } }
  e.mode = 'r';
}
function closeChannelIds(C) { for (const e of [...handles.values()]) if (e.C === C) closeId(e); }
// Before a path is removed or moved: no handle of this tab may hold it (removeEntry and move()
// fail while any sync handle is open). Writers on it close; their ids fall back to mode 'r'
// and take a writer again on their next write.
function letGo(rel) {
  if (writers.has(rel)) {
    for (const e of handles.values()) if (e.rel === rel && e.mode === 'w') e.mode = 'r';
    closeWriter(rel);
  }
}
// The path is gone (unlinked, or renamed over): its ids answer EBADF (the kernel reports EIO),
// and a private copy of it is dropped, as writes to an unlinked file vanish on Linux.
function markGone(rel) {
  for (const e of handles.values()) if (e.rel === rel) { if (e.mode !== 'r') closeIdRefOnly(e); e.gone = true; }
  copies.delete(rel); bump(rel);
}
function closeIdRefOnly(e) {                 // drop the writer/copy reference but keep the id
  if (e.mode === 'w') { const w = writers.get(e.rel); if (w) { w.refs.delete(e.id); if (!w.refs.size) closeWriter(e.rel); } }
  else if (e.mode === 'c') { const cp = copies.get(e.rel); if (cp) cp.refs.delete(e.id); }
  e.mode = 'r';
}
// Each File.slice().arrayBuffer() is a round trip to the browser's file backend: a 32MB read in
// 1MB requests was ~1.5x slower than a sync handle. Sequential reads therefore fetch ahead
// (256KB, doubling to 4MB while the reads stay sequential) and later requests are served from
// that buffer; a random read (SQLite pages, git objects) fetches just what it asked for.
const RA_MIN = 256 * 1024, RA_MAX = 4 * 1024 * 1024;
async function snapRead(C, e, at, len) {
  for (let i = 0; ; i++) {
    try {
      if (!e.file || e.gen !== genOf(e.rel) || Date.now() - e.fileAt > SNAP_MS) {
        C.phase = 'reading the file (OPFS)';
        e.file = await (await getFH(e)).getFile(); e.fileAt = Date.now(); e.gen = genOf(e.rel);
        e.ra = null;                         // read-ahead of the old snapshot
      }
      const size = e.file.size;
      if (at >= size) return new Uint8Array(0);
      const end = Math.min(at + len, size);
      const ra = e.ra;
      if (ra && at >= ra.at && end <= ra.at + ra.bytes.length) { e.next = end; return ra.bytes.subarray(at - ra.at, end - ra.at); }
      const seq = e.next === at;
      e.raw = seq ? Math.min(RA_MAX, Math.max(RA_MIN, (e.raw || RA_MIN) * 2)) : 0;
      const stop = Math.min(size, Math.max(end, at + e.raw));
      const bytes = new Uint8Array(await e.file.slice(at, stop).arrayBuffer());
      e.ra = stop > end ? { at, bytes } : null;
      e.next = end;
      return bytes.subarray(0, end - at);
    } catch (err) {
      e.file = null;
      if (i) throw err;
      e.fh = null;                           // re-resolve: the path may have been replaced
    }
  }
}

const OP_NAME = Object.fromEntries(Object.entries(OP).map(([k, v]) => [v, k]));
const PATH_OPS = new Set([OP.READDIR, OP.OPEN, OP.UNLINK, OP.RMDIR, OP.MKDIR, OP.RENAME, OP.SETMODE, OP.SETOWNER]);
// The watchdog every request goes through (both serve loops). handle() always answers by
// itself unless one of its awaits never settles; then this answers EIO at the budget,
// reports what it was waiting on, and poisons the channel (see the top of the file).
async function serve(C, op) {
  if (C.poisoned) return finishNow(C, EIO, 0);
  const ctl = C.ctl, a0 = ctl[3];
  let rel = '';
  try { rel = PATH_OPS.has(op) ? td.decode(C.data.slice(0, Math.min(a0 | 0, 4096))).split('\0')[0] : ((handles.get(a0) || {}).rel || ''); } catch {}
  C.phase = OP_NAME[op] || ('op ' + op); C.phaseRel = rel;
  // Test hook: a WRITE to a matching path fails with EIO.
  if (debugEio && op === OP.WRITE && rel.includes(debugEio)) return finishNow(C, EIO, 0);
  const work = (debugStall && rel.includes(debugStall)) ? new Promise(() => { C.phase = 'debug stall'; })
    // test hook: n host round trips in a row, each bounded by ms (what a path lookup through
    // the live cloud listing does, one per directory), then EIO; sleep: plain waits instead (a
    // slow browser call that does settle, late)
    : (debugHostWaits && rel.includes(debugHostWaits.rel)) ? (async () => { C.phase = 'debug host waits'; for (let i = 0; i < debugHostWaits.n; i++) { if (debugHostWaits.sleep) await new Promise((r) => setTimeout(r, debugHostWaits.ms)); else await askHost(C, 'debug-wait', { i }, debugHostWaits.ms); } finish(C, EIO, 0); })()
    : null;
  // OPEN and RENAME may download a cloud-only file first (bounded by DOWNLOAD_MS inside).
  const budget = (op === OP.OPEN || op === OP.RENAME) ? DOWNLOAD_MS + BUDGET_MS : BUDGET_MS;
  const t0 = Date.now();
  C.deadline = t0 + budget - 2000;   // askHost's waits end before the watchdog does
  let timer;
  const job = (work || handle(C, op)).then(() => 'ok', () => 'ok');
  const r = await Promise.race([
    job,
    new Promise((res) => { timer = setTimeout(() => res('timeout'), budget); }),
  ]);
  clearTimeout(timer);
  C.deadline = 0;
  const ms = Date.now() - t0;
  if (r === 'timeout') {
    const stuck = { t: 'stuck', op: OP_NAME[op] || op, phase: C.phase, rel: C.phaseRel, ms };
    C.poisoned = true;
    finishNow(C, EIO, 0);
    // This channel's writers/copies would keep the files busy for the rest of the tab.
    closeChannelIds(C);
    try { console.error('[opfs-worker] request stalled; channel poisoned:', stuck); } catch {}
    post(C, stuck);
    // Poisoned only while the stalled request can still write into this channel's window: once
    // it settles after all (a slow browser call, not a hung one), nothing stale is left and the
    // channel serves again. The host hears it ('recovered') and need not retire the kernel.
    job.then(() => { if (C.closed || !C.poisoned) return; C.poisoned = false; post(C, { t: 'recovered', op: stuck.op, rel: stuck.rel, ms: Date.now() - t0 }); });
  } else if (ms > 5000) {
    post(C, { t: 'slow', op: OP_NAME[op] || op, phase: C.phase, rel: C.phaseRel, ms });
  }
}

async function serveSab(C) {
  const ctl = C.ctl;
  let last = 0;
  // waitAsync, not the blocking wait: a blocking Atomics.wait parks this thread
  // between requests, and queued message events (notably a refreshed the cloud
  // token) would then never be dispatched -- the loop's own microtask
  // continuation always beats them to the thread. And with several channels on one
  // bridge, a blocking wait on one would starve all the others (the host only shares a
  // bridge where waitAsync exists; a host that does not know channels gets channel 0 alone).
  const canAsync = typeof Atomics.waitAsync === 'function';
  while (!C.closed) {
    if (canAsync) { const r = Atomics.waitAsync(ctl, 0, last); if (r.async) await r.value; }
    else Atomics.wait(ctl, 0, last);
    if (C.closed) break;
    const seq = Atomics.load(ctl, 0); if (seq === last) continue; last = seq;
    try { await serve(C, ctl[2]); } catch (e) { try { finishNow(C, EIO, 0); } catch (_) {} }
  }
}

// C.writable (see mkChan): may this request change something? Only inside the listed folders
// (and the home's dotfolders: HOME=/root, where programs keep caches and settings).
const EROFS = -30;
function writeAllowed(C, op, a0, a1) {
  const ok = (rel) => { const r = String(rel || '').replace(/^\/+/, ''); return homeShared(r) || r.startsWith('.') || C.writable.some((w) => r === w || r.startsWith(w + '/')); };
  const one = () => td.decode(C.data.slice(0, a0));
  const two = () => td.decode(C.data.slice(0, a0)).split(' ');
  switch (op) {
    case OP.OPEN: return !(a1 & 1) || ok(S(C, one()));
    case OP.WRITE: case OP.APPEND: case OP.TRUNC: { const e = handles.get(a0); return !e || ok(e.rel); }
    case OP.UNLINK: case OP.RMDIR: case OP.MKDIR: case OP.SETMODE: case OP.SETMTIME: case OP.SETOWNER: return ok(S(C, one()));
    case OP.RENAME: case OP.RENAMEDIR: { const [o, n] = two(); return ok(S(C, o)) && ok(S(C, n)); }
    case OP.SYMLINK: return ok(S(C, two()[0]));
    case OP.LINK: return ok(S(C, two()[1]));
    default: return true;
  }
}
// Stamped into ctl[5] (the third argument slot, already read into a local) the moment a
// request is picked up, so the kernel can tell "the bridge is slow" (a cloud-only file
// being downloaded on open, which can legitimately take a while) from "the bridge is
// dead" (nothing ever picked the request up). Must match the kernel's SLOW_MARK.
const BRIDGE_BUSY = 0x7ea7;
async function handle(C, op) {
  const ctl = C.ctl, data = C.data;
  const a0 = ctl[3], a1 = ctl[4], a2 = ctl[5];
  const off = (a1 >>> 0) + (ctl[7] | 0) * TWO32;   // a1 as a 64-bit offset/size (READ, WRITE, TRUNC)
  Atomics.store(ctl, 5, BRIDGE_BUSY);
  if (!root) return finish(C, EIO, 0);         // no OPFS in this browser/context
  if (C.writable && !writeAllowed(C, op, a0, a1)) return finish(C, EROFS, 0);
  try {
    switch (op) {
      case OP.READDIR: {                     // in: path — out: JSON [{n, d?} | {n, s, m}]
        const rel = S(C, td.decode(data.slice(0, a0)));
        if (sharedDirs && isShared(rel)) {   // the team hub's list and what was written here (see setShared)
          await sharedListApp(C, rel);
          const kids = await sharedList(C, rel);
          if (!kids) throw Object.assign(new Error('no such dir'), { name: 'NotFoundError' });
          const sout = [...kids.values()];
          await loadModes(C);
          for (const e of sout) {
            const k = rel.replace(/^\/+/, '') + '/' + e.n, pm = modes.get(k); if (pm !== undefined && !isLinkMode(pm)) e.p = pm;
            if (!e.d && e.m) e.m = mtimeOf(k, e.m);
            e.n = unBs(e.n);
          }
          sout.sort((x, y) => x.n < y.n ? -1 : x.n > y.n ? 1 : 0);
          const sb = te.encode(JSON.stringify(sout));
          if (sb.length > data.length) return finish(C, EINVAL, 0);
          data.set(sb, 0); return finish(C, sb.length, 0);
        }
        const out = [], seen = new Set();
        if (!lsHost) await loadIndex(C);     // an older host's index: haveIndex() below reads it
        // A directory can be cloud-ONLY (no local copy at all), in which case the
        // walk throws; that is not an error while the cloud can list it.
        let d = null;
        C.phase = 'listing the directory (OPFS)';
        try { d = await readdirDir(rel, C); } catch (e) { if (!haveIndex(C) && !STORE_DIRS.includes(rel)) throw e; }
        if (d) {
          // Stat every entry IN PARALLEL. This awaited getFile() one entry at a time, so
          // listing a directory cost one OPFS round trip per file: a git objects/ tree of a
          // few thousand entries took whole seconds to fault in, and a fresh kernel (after a
          // timeout kill) paid that again for every directory git touched -- `git status`
          // timing out at 60s on a repo that lists in under a second here.
          const ents = []; for await (const ent of d.entries()) ents.push(ent);
          const dirRel = rel ? rel + '/' : '';
          await Promise.all(ents.map(async ([name, h]) => {
            if (!rel && CF_CACHE && name === CF_CACHE) return;   // the host's cloud-folder caches: not workspace files
            seen.add(name.toLowerCase());
            if (h.kind === 'directory') { out.push({ n: name, d: 1 }); return; }
            // A file this tab is writing through a private copy: its size is the copy's.
            const cp = copies.get(dirRel + name);
            // getFile() may throw while another handle holds the file in some browsers.
            // Still list it (size unknown) rather than aborting the whole directory.
            try { const f = await h.getFile(); out.push({ n: name, s: cp ? cp.size : f.size, m: f.lastModified }); }
            catch { out.push({ n: name, s: cp ? cp.size : 0, m: 0 }); }
          }));
        }
        // Merge the not-yet-downloaded files. This used to be gated on holding a
        // token, on the reasoning that the guest should never see a file it cannot
        // then read -- but the failure mode that produces is a directory of
        // dehydrated files listing EMPTY, which reads as "my data is gone" and is
        // the worse lie. List them; opening one without a token fails loudly (the
        // kernel prints which file and why). `cloudOnly` counts what only the index
        // knows about, so the caller can say so.
        let cloudOnly = 0;
        const kids = await lsDir(C, rel, true);
        // A Dropbox-folder channel: a cached copy (not written here) whose file the folder no
        // longer lists was deleted there -- it goes, as on the next open (cfFresh). It waits
        // out the listing cache after a write: a file the chat just wrote and uploaded is
        // missing from a cached listing, not from the folder.
        if (C.cf && kids && cloudArgs(C, relLo(rel)).cf && Date.now() - (wroteAt.get(relLo(rel)) || 0) >= LS_TTL_MS) {
          const dirLo = relLo(rel);
          for (let i = out.length - 1; i >= 0; i--) {
            const e = out[i]; if (e.d) continue;
            const lo = (dirLo ? dirLo + '/' : '') + e.n.toLowerCase(), known = cfRevs.get(lo);
            if (known === undefined || known === 'local' || kids.has(e.n.toLowerCase())) continue;
            out.splice(i, 1); seen.delete(e.n.toLowerCase()); cfRevs.delete(lo);
            try { await d.removeEntry(e.n); bump((rel ? rel + '/' : '') + e.n); } catch (_) {}
          }
        }
        if (kids) for (const [lname, kid] of kids) {
          if (seen.has(lname)) continue;
          if (isTomb((rel ? rel + '/' : '') + kid.n)) continue;   // deleted by the guest
          if (kid.e.kind === 'folder') { out.push({ n: kid.n, d: 1 }); continue; }
          out.push({ n: kid.n, s: kid.e.size | 0, m: cloudMs(kid.e) });
          cloudOnly++;
        }
        // The scope root lists the home's .ssh too (it lives outside the folder; see S).
        if (C.scope && rel === C.scope && !out.some((e) => e.n === '.ssh')) {
          let hasSsh = false;
          try { await walkDir('.ssh'); hasSsh = true; } catch (_) { hasSsh = !!(await cloudEntry(C, '.ssh')); }
          if (hasSsh) out.push({ n: '.ssh', d: 1 });
        }
        if (C.scope && rel === C.scope && rel !== APP_DIR && shareStore) for (const a of [APP_DIR, ...STORE_DIRS]) if (a && !a.includes('/') && !out.some((e) => e.n === a)) out.push({ n: a, d: 1 });
        if (rel === (C.scope || '') && sharedDirs && !SHARED.includes('/') && sharedDirs.get(SHARED).size && !out.some((e) => e.n.toLowerCase() === SHARED)) out.push({ n: SHARED, d: 1 });
        // Not local and nothing indexed under it -- but if the index KNOWS it as a folder
        // (a cloud folder with no local copy and no indexed files, e.g. an empty one),
        // it is an empty directory, not a missing one. The parent listing showed it, so
        // ENOENT here read as "errno 2 -- this directory will look empty but may not be".
        const knownFolder = !!kids;          // the cloud listed it: it exists there
        if (!d && !out.length && !knownFolder && !STORE_DIRS.includes(rel)) throw Object.assign(new Error('no such dir'), { name: 'NotFoundError' });
        // Stored modes ride along as `p`; entries without one get the kernel's default.
        await loadModes(C);
        if (modes.size) for (const e of out) { const pm = modes.get((rel ? rel + '/' : '') + e.n); if (pm !== undefined) e.p = pm; }
        if (mtimes.size) for (const e of out) if (!e.d && e.m) e.m = mtimeOf((rel ? rel + '/' : '') + e.n, e.m);   // explicit mtimes (MT_KEY)
        if (owners.size) for (const e of out) { const v = owners.get((rel ? rel + '/' : '') + e.n); if (v !== undefined) e.o = v; }   // non-root owners (OW_KEY)
        if (inos.size) for (const e of out) { const v = inos.get((rel ? rel + '/' : '') + e.n); if (v !== undefined) e.i = v; }   // carried by a rename (IN_KEY)
        if (links.size) for (const e of out) {   // a hard link's other names (LK_KEY): those the kernel can see, and how many in all
          if (e.d) continue;
          const me = (rel ? rel + '/' : '') + e.n, g = links.get(me); if (g === undefined) continue;
          const ps = []; for (const [k, v] of links) if (v === g && k !== me) ps.push(k);
          if (!ps.length) continue;
          const sc = C && C.scope, vis = (k) => !sc || homeShared(k) || k === sc || k.startsWith(sc + '/');
          e.hn = ps.length + 1; e.h = ps.filter(vis).map((k) => unscoped(C, k));
        }
        // Symlinks carry their target (`l`): the file's content. A cloud-only one (no local
        // copy yet) lists as a plain file until it is downloaded.
        if (d) await Promise.all(out.filter((e) => !e.d && isLinkMode(e.p)).map(async (e) => {
          try { e.l = await (await (await d.getFileHandle(e.n)).getFile()).text(); } catch (_) { delete e.p; }
        }));
        // aux carries how many entries are cloud-only AND unreadable right now, so
        // the kernel can warn once instead of the guest meeting an EIO per file.
        for (const e of out) e.n = unBs(e.n);   // stored names back to real ones (see BS_ESC)
        out.sort((x, y) => x.n < y.n ? -1 : x.n > y.n ? 1 : 0);   // Promise.all filled `out` in completion order: ls shuffled between calls
        const b = te.encode(JSON.stringify(out));
        if (b.length > data.length) return finish(C, EINVAL, 0);
        data.set(b, 0); return finish(C, b.length, cloud() ? 0 : cloudOnly);
      }
      case OP.OPEN: {                        // in: path, a1=flags (bit0 create, bit1 excl) — out: res=id, aux=size
        const rel = S(C, td.decode(data.slice(0, a0)));
        // Self-heal: an id of THIS channel still open on the path was leaked by a process the
        // kernel lost (it only opens a file it holds no id for).
        for (const e of [...handles.values()]) if (e.C === C && e.rel === rel) closeId(e);
        // A shared app file the hub does not list does not exist, whatever OPFS still holds.
        if (sharedDirs && isShared(rel) && !(a1 & 1) && !(await sharedHas(rel))) return finish(C, ENOENT, 0);
        if ((a1 & 1) && sharedNoNew(C, rel)) return finish(C, EACCES, 0);
        // Cloud-only file: fetch the bytes before handing out a handle. Also on
        // create -- opening a dehydrated file for writing must not start from an
        // empty one and silently discard what is in the cloud.
        // The file was already local: hydrate's own lookup (parent walk + getFileHandle) is the
        // one this open needs -- no await between them changes the tree (one request at a time).
        // Saves a walk and a getFileHandle per open of an existing file.
        const hit = {};
        try { await hydrate(C, rel, hit); } catch (err) { return finish(C, err && err.quota ? EDQUOT : EIO, 0); }
        const { d, name } = hit.fh ? hit : await parentOf(rel, a1 & 1);
        C.phase = 'opening the file (OPFS)';
        // a1 is FLAGS now: bit0 = create, bit1 = exclusive (O_CREAT|O_EXCL). Git takes every
        // lock (index.lock, ref locks, mkstemp temps) with an exclusive create, so the
        // check-and-create must be ONE atomic step at the storage layer -- not a
        // check-then-create in the kernel, whose file map goes stale the moment another
        // tab's kernel writes the same OPFS tree. This worker serves requests strictly one
        // at a time (the SAB loop and the port chain both serialize), so the existence
        // probe here IS the test-and-set.
        let fh;
        if (hit.fh) {
          if ((a1 & 1) && (a1 & 2)) return finish(C, EEXIST, 0);
          fh = hit.fh;
        } else if ((a1 & 1) && (a1 & 2)) {
          try { await d.getFileHandle(name); return finish(C, EEXIST, 0); }
          catch (e) { if (e && e.name !== 'NotFoundError') throw e; }
          fh = await d.getFileHandle(name, { create: true });
        } else {
          fh = await d.getFileHandle(name, { create: !!(a1 & 1) });
        }
        // No lock is taken here: the id reads lock-free until its first write (toWriter).
        let size, file = null;
        const cp = copies.get(rel), w = writers.get(rel);
        if (cp) size = cp.size;
        else if (w) size = w.sh.getSize();
        else { file = await fh.getFile(); size = file.size; }
        if (C.closed) return;
        const id = nextId++;
        handles.set(id, { id, C, rel, fh, mode: 'r', file, fileAt: Date.now(), gen: genOf(rel), gone: false });
        if (a1 & 1) { tombs.delete(String(rel).replace(/^\/+/, '').toLowerCase()); reportChange(C, rel); caseClash(C, rel); }
        return finish(C, id, size);
      }
      case OP.READ: {
        const e = handles.get(a0); if (!e || e.gone) return finish(C, EBADF, 0);
        const cp = copies.get(e.rel), w = writers.get(e.rel);
        let n, size;
        if (cp) { n = Math.max(0, Math.min(a2, cp.size - off)); data.set(cp.buf.subarray(off, off + n), 0); size = cp.size; }
        else if (w) { const b = new Uint8Array(a2); n = w.sh.read(b, { at: off }); if (shBad(n, a2)) return finish(C, ioErrOf(n), 0); data.set(b.subarray(0, n), 0); size = w.sh.getSize(); }   // scratch: handle IO on SAB views is engine-dependent
        else { const b = await snapRead(C, e, off, a2); n = b.length; if (C.closed) return; data.set(b, 0); size = e.file ? e.file.size : -1; }
        // aux = the file's CURRENT size + 1 (0 = unknown). The kernel bounds reads by the size it
        // saw when it opened the file; now that other kernels can write a file this one has open,
        // that size goes stale -- a re-read after the shell rewrote a file Python held came back
        // cut to the old length. The kernel takes this as the file's size (wali-worker fileRead).
        return finish(C, n, size >= 0 ? size + 1 : 0);
      }
      case OP.WRITE: {
        const e = handles.get(a0); if (!e || e.gone) return finish(C, EBADF, 0);
        await toWriter(C, e);
        if (!handles.has(a0) || C.closed) return finish(C, EBADF, 0);
        let n;
        if (e.mode === 'c') n = cpWrite(copies.get(e.rel), data.slice(0, a2), off);
        else n = writers.get(e.rel).sh.write(data.slice(0, a2), { at: off });
        if (shBad(n, a2)) return finish(C, ioErrOf(n), 0);
        bump(e.rel); reportChange(C, e.rel);
        return finish(C, n, 0);
      }
      // O_APPEND: at the file's end as it is NOW (every writer of the file in this browser shares
      // it), so appends from several kernels or tabs never land on each other. -> bytes written;
      // aux = the end after the write.
      case OP.APPEND: {
        const e = handles.get(a0); if (!e || e.gone) return finish(C, EBADF, 0);
        await toWriter(C, e);
        if (!handles.has(a0) || C.closed) return finish(C, EBADF, 0);
        let n, at;
        if (e.mode === 'c') { const cp = copies.get(e.rel); at = cp.size; n = cpWrite(cp, data.slice(0, a2), at); }
        else { const sh = writers.get(e.rel).sh; at = sh.getSize(); n = sh.write(data.slice(0, a2), { at }); }
        if (shBad(n, a2)) return finish(C, ioErrOf(n), 0);
        bump(e.rel); reportChange(C, e.rel);
        return finish(C, n, at + n);
      }
      case OP.TRUNC: {
        const e = handles.get(a0); if (!e || e.gone) return finish(C, EBADF, 0);
        await toWriter(C, e);
        if (!handles.has(a0) || C.closed) return finish(C, EBADF, 0);
        if (e.mode === 'c') cpTrunc(copies.get(e.rel), off);
        else writers.get(e.rel).sh.truncate(off);
        bump(e.rel); reportChange(C, e.rel);
        return finish(C, 0, 0);
      }
      case OP.CLOSE: { const e = handles.get(a0); if (e) closeId(e); return finish(C, 0, 0); }
      case OP.UNLINK: case OP.RMDIR: {       // in: path
        const rel = S(C, td.decode(data.slice(0, a0)));
        // A shared app (or a file / folder of one): deleted on the team hub. The
        // host's page does it and drops the local copy; the result is the hub's answer.
        if (sharedDirs && isShared(rel)) {
          const lr = rel.replace(/^\/+/, '');
          if (lr.toLowerCase() === SHARED) return finish(C, EACCES, 0);
          const onHub = sharedDirs.has(lr.toLowerCase()) || sharedFiles.has(lr.toLowerCase());
          const isFile = await sharedHas(rel), kids = isFile ? null : await sharedList(C, rel), isDir = !!kids;
          if (!isDir && !isFile) return finish(C, ENOENT, 0);
          if (op === OP.UNLINK && isDir) return finish(C, EISDIR, 0);
          if (op === OP.RMDIR && isFile) return finish(C, ENOTDIR, 0);
          if (op === OP.RMDIR && kids.size) return finish(C, ENOTEMPTY, 0);
          letGo(rel);
          // A file written here may have been published since the list was sent: the hub is asked
          // either way. A folder only made here never was.
          const e = isDir && !onHub ? 0 : await sharedRemove(C, rel);
          if (e && !(e === ENOENT && (isDir || !onHub))) return finish(C, e, 0);
          try { const { d, name } = await parentOf(rel); await d.removeEntry(name, { recursive: isDir }); } catch (_) {}   // (the host dropped the file already; an emptied folder stays behind)
          for (const k of [...dirCache.keys()]) if (k === rel || k.startsWith(rel + '/')) dirCache.delete(k);
          sharedMade.delete(lr.toLowerCase());
          C.changed.delete(lr);              // written and deleted in one run: nothing to publish
          sharedForget(rel); markGone(rel);
          return finish(C, 0, 0);
        }
        // Deleting used to hydrate first ("removeEntry needs a real entry"), so `rm`
        // on a cloud-only file failed with the DOWNLOAD's error -- ENOENT if there was
        // no token -- and the file stayed in the listing. A delete needs no bytes:
        // drop the local copy if there is one, tombstone the path either way, and let
        // the page propagate the remote delete.
        await raSettle(rel);
        if (op === OP.UNLINK) {
          letGo(rel);
          // POSIX: unlink() on a directory is EISDIR -- never a silent directory delete
          // (removeEntry would happily remove an EMPTY directory). Probe the type first;
          // a missing file falls through to the NotFoundError -> ENOENT path below.
          // The parent folder may not exist locally at all: a cloud-only file in a folder nothing
          // was downloaded from yet -- e.g. the first op of a fresh Dropbox-folder kernel, whose
          // cache folder (C.scope) is only made by its first write or download. parentOf()'s
          // NotFoundError then means "no local copy", not ENOENT: the cloud listing decides
          // (before, `rm` of a file `ls` had just listed failed ENOENT and the file stayed).
          let pd = null;
          try { pd = await parentOf(rel); }
          catch (e) { if (!(e && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError'))) throw e; }
          if (pd) {
            try { await pd.d.getFileHandle(pd.name); }
            catch (e) { if (e && e.name === 'TypeMismatchError') return finish(C, EISDIR, 0); }
          }
          let hadLocal = false;
          if (pd) {
            try { await pd.d.removeEntry(pd.name, { recursive: false }); hadLocal = true; }
            catch (e) { if (!(e && e.name === 'NotFoundError')) throw e; }
          }
          const ce = hadLocal || isTomb(rel) ? null : await cloudEntry(C, rel);   // a cloud-only path is still "known"
          if (ce && ce.kind === 'folder') return finish(C, EISDIR, 0);
          tombs.add(String(rel).replace(/^\/+/, '').toLowerCase());
          markGone(rel);
          const known = hadLocal || !!ce;
          reportRemoved(C, rel);
          await loadModes(C); dropModes(rel);
          return finish(C, known ? 0 : ENOENT, 0);
        }
        const { d, name } = await parentOf(rel);
        await d.removeEntry(name, { recursive: false });
        // Tombstone the dir, and with it everything the cloud still has under it --
        // otherwise the next listing resurrects the (now deleted) directory populated
        // with cloud-only children, the same lie UNLINK's tombstone already fixes for
        // plain files.
        const lr = String(rel).replace(/^\/+/, '').toLowerCase();
        tombs.add(lr);   // covers its cloud-only children too (isTomb checks ancestors)
        reportRemoved(C, rel);
        await loadModes(C); dropModes(rel);
        return finish(C, 0, 0);
      }
      case OP.LOCK: case OP.UNLOCK: {       // in: path, a1 = 1 shared / 2 exclusive (LOCK)
        // Cross-tab advisory locking for one kernel's aggregate lock on a file (see the
        // kernel's lock table): a Web Lock 'walios-lk:<rel>' held by this worker on behalf of
        // channel C. Whole-file granularity across tabs (byte ranges are exact within a tab):
        // conservative -- a range that would not overlap can still read as busy, never the
        // reverse. Not-available answers EAGAIN at once; the kernel retries for blocking calls.
        const rel = S(C, td.decode(data.slice(0, a0)));
        const held = C.locks || (C.locks = new Map());
        const cur = held.get(rel);
        const want = op === OP.UNLOCK ? 0 : (a1 === 2 ? 2 : 1);
        if (cur && cur.mode === want) return finish(C, 0, 0);
        if (cur) { held.delete(rel); cur.release(); }
        if (!want) return finish(C, 0, 0);
        if (!(self.navigator && navigator.locks)) return finish(C, 0, 0);   // no Web Locks: tab-local only
        const got = await new Promise((resolve) => {
          navigator.locks.request('walios-lk:' + rel, { mode: want === 2 ? 'exclusive' : 'shared', ifAvailable: true }, (lk) => {
            if (!lk) { resolve(null); return; }
            return new Promise((release) => resolve({ mode: want, release }));
          }).catch(() => resolve(null));
        });
        if (!got) {
          // An upgrade that lost: put the shared lock back so the kernel's view stays true.
          if (cur && cur.mode === 1) {
            const back = await new Promise((resolve) => navigator.locks.request('walios-lk:' + rel, { mode: 'shared', ifAvailable: true }, (lk) => lk ? new Promise((release) => resolve({ mode: 1, release })) : resolve(null)).catch(() => resolve(null)));
            if (back) held.set(rel, back);
          }
          return finish(C, -11, 0);           // EAGAIN
        }
        held.set(rel, got);
        return finish(C, 0, 0);
      }
      case OP.STAT: {                        // in: a0 = id -- out: aux = the file's CURRENT size + 1
        // fstat() on an open file. The kernel's own idea of the size goes stale when another
        // tab rewrites or replaces the file; git mmaps exactly st_size bytes of the index, and
        // a short map parses garbage entries. Always a fresh look (the path is re-resolved:
        // the file may have been replaced by a rename from another tab).
        // a1 bit0 = settle: the kernel holds no open fd on the file any more, so the writer can
        // be closed now (it would be at the end of the release grace anyway) -- then the file's
        // lastModified is final and goes back as the mtime (data: Float64). Other tabs list that
        // same lastModified, so every kernel reports one mtime for the file (git's index
        // compares it; a kernel-clock mtime made each fresh kernel re-read every file).
        const e = handles.get(a0); if (!e || e.gone) return finish(C, EBADF, 0);
        if ((a1 & 1) && !copies.get(e.rel)) letGo(e.rel);
        const cp = copies.get(e.rel), w = writers.get(e.rel);
        let size, mtime = -1;
        if (cp) size = cp.size;
        else if (w) size = w.sh.getSize();
        else {
          e.fh = null;
          const f = await (await getFH(e)).getFile();
          if (C.closed) return;
          e.file = f; e.fileAt = Date.now(); e.gen = genOf(e.rel); e.ra = null;
          size = f.size; mtime = f.lastModified;
          await loadModes(C); mtime = mtimeOf(e.rel, mtime);   // an explicit mtime still in force (MT_KEY)
        }
        new DataView(data.buffer, data.byteOffset, 8).setFloat64(0, mtime, true);
        return finish(C, 8, size + 1);
      }
      case OP.RENAMEDIR: {                   // in: old \0 new -- rename a DIRECTORY (see moveTree)
        const [oldRel, newRel] = td.decode(data.slice(0, a0)).split('\0').map((r) => S(C, r));
        if (!oldRel || !newRel) return finish(C, EINVAL, 0);
        if (newRel === oldRel) return finish(C, 0, 0);
        if (newRel.startsWith(oldRel + '/')) return finish(C, EINVAL, 0);
        if (sharedDirs && (isShared(oldRel) || isShared(newRel))) return finish(C, EXDEV, 0);   // file by file: each one is published, or deleted on the hub
        await raSettle(oldRel); await raSettle(newRel);
        let src;
        try { src = await walkDir(oldRel); }
        catch (e) { return finish(C, e && e.name === 'TypeMismatchError' ? ENOTDIR : ENOENT, 0); }
        // The destination: absent, or an EMPTY directory (replaced, as on Linux).
        try {
          const nd = await walkDir(newRel);
          for await (const _ of nd.keys()) return finish(C, ENOTEMPTY, 0);
          const { d: np, name: nn } = await parentOf(newRel);
          await np.removeEntry(nn, { recursive: false });
        } catch (e) {
          if (e && e.name === 'TypeMismatchError') return finish(C, ENOTDIR, 0);
          if (!(e && e.name === 'NotFoundError')) throw e;
        }
        const tree = await localTree(src, oldRel, { files: [], dirs: [] });
        // Cloud-only files cannot be moved by handle: keep the old answer (EXDEV -> mv copies
        // through the store, downloading them) rather than strand them under the old name.
        if (await cloudOnlyUnder(C, oldRel, tree.files)) return finish(C, EXDEV, 0);
        await loadModes(C);
        const carry = [[newRel, inoFor(C, oldRel, true)]];
        for (const o of tree.dirs) carry.push([newRel + o.slice(oldRel.length), inoFor(C, o, true)]);
        for (const o of tree.files) carry.push([newRel + o.slice(oldRel.length), inoFor(C, o, false)]);
        const inosMoved = () => { dropInos(oldRel); dropInos(newRel); carryInos(carry); };
        raGone.add(relLo(oldRel));             // moving now: queued read-aheads skip the old name
        // ATOMIC where the browser has directory move() (Firefox 151; Chromium 149-153 does not).
        if (!debugNoMove && typeof src.move === 'function') {
          for (const f of tree.files) letGo(f);
          const { d: np, name: nn } = await parentOf(newRel, 1);
          let ok = false;
          try { await src.move(np, nn); ok = true; } catch (_) {}
          if (ok) {
            for (const o of tree.files) movedFile(C, o, newRel + o.slice(oldRel.length));
            for (const k of [...dirCache.keys()]) if (k === oldRel || k.startsWith(oldRel + '/')) dirCache.delete(k);
            await loadModes(C); moveModes(oldRel, newRel); inosMoved();
            return finish(C, 0, 0);
          }
        }
        const id = jid();
        const logged = await journalOp((st) => st.put({ id, from: oldRel, to: newRel }, id));
        await moveTree(C, oldRel, newRel); caseClash(C, newRel);
        await loadModes(C); moveModes(oldRel, newRel); inosMoved();
        if (logged) await journalOp((st) => st.delete(id));
        return finish(C, 0, 0);
      }
      case OP.SYMLINK: {                     // in: linkpath \0 target -- a symlink on the mount
        // Stored as a small file holding the target, marked S_IFLNK in the mode sidecar (OPFS
        // has no symlinks). Exclusive: an existing name of any kind is EEXIST, as on Linux.
        const [lrel0, target] = td.decode(data.slice(0, a0)).split('\0');
        const lrel = S(C, lrel0);
        const { d: ld, name: ln } = await parentOf(lrel);
        try { await ld.getFileHandle(ln); return finish(C, EEXIST, 0); }
        catch (e) { if (e && e.name === 'TypeMismatchError') return finish(C, EEXIST, 0); if (e && e.name !== 'NotFoundError') throw e; }
        const fh = await ld.getFileHandle(ln, { create: true });
        const sh = await openSync(fh, 12);
        try { const b = te.encode(target); sh.truncate(0); shWrite(sh, b, 0); sh.flush(); } finally { sh.close(); }
        await loadModes(C); setMode(lrel, S_IFLNK | 0o777);
        tombs.delete(String(lrel).replace(/^\/+/, '').toLowerCase()); reportChange(C, lrel); caseClash(C, lrel);
        return finish(C, 0, 0);
      }
      case OP.LINK: {                        // in: old \0 new -- link(2) on the mount: out: aux = size
        // OPFS has no hard links. A copy under the new name (with the old one's mode and mtime)
        // is what link() is used for in practice: git's clone --local and pack tmp files link
        // objects that never change again. Unlike a real link, later writes through one name
        // are not seen through the other. Exclusive like link(): an existing name is EEXIST.
        const [oldRel, newRel] = td.decode(data.slice(0, a0)).split('\0').map((r) => S(C, r));
        try { await hydrate(C, oldRel); } catch (err) { return finish(C, err && err.quota ? EDQUOT : EIO, 0); }
        if (writers.get(oldRel) && !copies.get(oldRel)) letGo(oldRel);   // pending writes land first
        let src;
        try { src = await (await fileHandleOf(oldRel)).getFile(); }
        catch (e) { return finish(C, e && e.name === 'NotFoundError' ? ENOENT : e && e.name === 'TypeMismatchError' ? EPERM : EIO, 0); }
        const { d: nd, name: nn } = await parentOf(newRel);
        try { await nd.getFileHandle(nn); return finish(C, EEXIST, 0); }
        catch (e) { if (e && e.name === 'TypeMismatchError') return finish(C, EEXIST, 0); if (e && e.name !== 'NotFoundError') throw e; }
        const cp = copies.get(oldRel);
        const bytes = cp ? cp.buf.slice(0, cp.size) : new Uint8Array(await src.arrayBuffer());
        await writeWhole(newRel, bytes);
        await loadModes(C);
        const om = modes.get(normRel(oldRel)); if (om !== undefined) setMode(newRel, om);
        // Only a source with an EXPLICIT mtime needs a record; otherwise the copy's own
        // lastModified (now) is the time. An IndexedDB write per link made every git object
        // write (link tmp -> object, then unlink tmp) slower.
        if (mtimes.has(normRel(oldRel))) {
          try { const lm = (await (await fileHandleOf(newRel)).getFile()).lastModified; setMtime(newRel, [mtimeOf(normRel(oldRel), src.lastModified), lm]); } catch (_) {}
        }
        // One inode from here on, for the next kernel too: a link record for both names (LK_KEY)
        // and the source's inode number under the new name. (git's link-then-unlink of a tmp
        // file never gets here: the kernel renames instead, wali-worker unlinkPath.)
        { const o = normRel(oldRel), n = normRel(newRel); if (o && n) {
            const ino = inoFor(C, o, false), g = links.has(o) ? links.get(o) : ino;
            setLinks(links.has(o) ? [[n, g]] : [[o, g], [n, g]]);
            dropInos(n); carryInos([[n, ino]]);
        } }
        tombs.delete(String(newRel).replace(/^\/+/, '').toLowerCase()); reportChange(C, newRel); caseClash(C, newRel);
        return finish(C, 0, bytes.length);
      }
      case OP.SETMTIME: {                    // in: path, a1 = mtime seconds (unsigned), a2 = milliseconds
        // utimensat on the mount: OPFS keeps its own lastModified, so the time is recorded
        // beside it (MT_KEY) against the file's lastModified right now.
        const rel = S(C, td.decode(data.slice(0, a0)));
        await loadModes(C);
        if (writers.get(rel) && !copies.get(rel)) letGo(rel);   // a pending writer would move lastModified after this
        let lm;
        try { lm = (await (await fileHandleOf(rel)).getFile()).lastModified; }
        catch (e) { return finish(C, e && e.name === 'NotFoundError' ? ENOENT : EIO, 0); }
        setMtime(rel, [(a1 >>> 0) * 1000 + (a2 | 0), lm]);
        return finish(C, 0, 0);
      }
      case OP.SETMODE: {                     // in: path, a1 = mode bits (or -1 to forget)
        const rel = S(C, td.decode(data.slice(0, a0)));
        await loadModes(C); setMode(rel, a1);
        return finish(C, 0, 0);
      }
      case OP.SETOWNER: {                    // in: path, a1 = uid, a2 = gid (0, 0 = root's: forget)
        const rel = S(C, td.decode(data.slice(0, a0)));
        await loadModes(C); setOwner(rel, a1, a2);
        return finish(C, 0, 0);
      }
      case OP.MKDIR: {                       // in: path
        const mrel = S(C, td.decode(data.slice(0, a0)));
        if (sharedNoNew(C, mrel)) return finish(C, EACCES, 0);
        caseClash(C, mrel);
        // A segment that exists as a FILE made getDirectoryHandle(create:true) throw
        // TypeMismatchError, which the catch-all labelled EACCES ("Operation not
        // permitted") with no clue why. Name it: mkdir over an existing FILE is EEXIST.
        const segs = mrel.split('/').filter(Boolean);
        let md = root;
        for (let i = 0; i < segs.length; i++) {
          try { md = await md.getDirectoryHandle(segs[i]); }
          catch (e) {
            if (e && e.name === 'TypeMismatchError') return finish(C, EEXIST, 0);
            if (e && e.name === 'NotFoundError') {         // missing: create the rest
              for (let j = i; j < segs.length; j++) md = await md.getDirectoryHandle(segs[j], { create: true });
              if (sharedDirs && isShared(mrel)) sharedMade.add(mrel.toLowerCase());
              else if (C.cf) post(C, { t: 'cf-mkdir', rel: mrel });
              return finish(C, 0, 0);
            }
            throw e;
          }
        }
        return finish(C, 0, 0);              // already a directory: mkdir -p semantics
      }
      case OP.RENAME: {                      // in: old \0 new
        const [oldRel, newRel] = td.decode(data.slice(0, a0)).split('\0').map((r) => S(C, r));
        if (sharedNoNew(C, newRel)) return finish(C, EACCES, 0);
        letGo(oldRel); letGo(newRel);
        try { await hydrate(C, oldRel); } catch {}   // cannot move bytes that are still in the cloud
        await loadModes(C); const ino = inoFor(C, oldRel, false);
        await raSettle(oldRel, true); await raSettle(newRel);   // a read-ahead must not land on either name
        const { d: od, name: on } = await parentOf(oldRel);
        const { d: nd, name: nn } = await parentOf(newRel, 1);
        const oh = await od.getFileHandle(on);
        // ATOMIC where the browser can do it (FileSystemFileHandle.move, Chromium): git
        // writes every object, ref and index as a temp file and rename()s it into place,
        // relying on the rename being all-or-nothing. The copy+delete below is not: a run
        // killed between the write and the removeEntry left a half-copied loose object or
        // a truncated ref -- the "inflate: data stream error" / "bad object HEAD" a repo
        // showed after a timeout kill. Fall back to copy+delete only where move() is missing.
        let moved = false;
        if (!debugNoMove && typeof oh.move === 'function') {
          try { if (nd === od || (await nd.isSameEntry(od))) await oh.move(nn); else await oh.move(nd, nn); moved = true; } catch {}
        }
        if (!moved) {                        // journalled copy + delete (see finishFileMove)
          const id = jid();
          const tmp = (newRel.includes('/') ? newRel.slice(0, newRel.lastIndexOf('/') + 1) : '') + '.walios-mv-' + id;
          await writeWhole(tmp, new Uint8Array(await (await oh.getFile()).arrayBuffer()));
          const logged = await journalOp((st) => st.put({ id, kind: 'file', from: oldRel, to: newRel, tmp }, id));
          await finishFileMove(oldRel, newRel, tmp);
          if (logged) await journalOp((st) => st.delete(id));
        }
        // Open files follow the file, as on Linux: the ids on the old path now name the new
        // one; whatever was open on the new path was replaced (gone). A private copy moves too.
        // Moved away from its name in a shared app: the hub's copy of that name goes too, and when the
        // hub refuses, the file goes back and the rename fails.
        const oldShared = !!sharedDirs && isShared(oldRel);
        if (oldShared) {
          const e = await sharedRemove(C, oldRel);
          if (e && e !== ENOENT) {
            const h = await fileHandleOf(newRel), nb = new Uint8Array(await (await h.getFile()).arrayBuffer());
            await writeWhole(oldRel, nb); await removeIfThere(newRel);
            bump(oldRel); bump(newRel);
            return finish(C, e, 0);
          }
          sharedForget(oldRel); C.changed.delete(oldRel);
        }
        markGone(newRel); caseClash(C, newRel);
        for (const e of handles.values()) if (e.rel === oldRel) { e.rel = newRel; e.fh = null; e.file = null; }
        const cp = copies.get(oldRel); if (cp) { copies.delete(oldRel); cp.rel = newRel; copies.set(newRel, cp); }
        bump(oldRel); bump(newRel);
        reportChange(C, newRel); if (!oldShared) reportRemoved(C, oldRel);
        await loadModes(C); moveModes(oldRel, newRel);
        dropInos(oldRel); dropInos(newRel); carryInos([[newRel, ino]]);
        return finish(C, 0, 0);
      }
      case OP.FSYNC: {                       // durability barrier on an open handle
        const e = handles.get(a0); if (!e || e.gone) return finish(C, EBADF, 0);
        // Never a false "durable": a flush that throws is EIO.
        const w = writers.get(e.rel);
        if (w) { try { w.sh.flush(); } catch (_) { return finish(C, EIO, 0); } }
        // Copy mode: the bytes live only in this tab's private copy (the file is locked by
        // another tab or the app). One save attempt now; still locked = EIO. The copy stays
        // the live view while it has open ids -- close still commits anything written later.
        const cp = e.mode === 'c' ? copies.get(e.rel) : null;
        if (cp && cp.dirty) {
          try {
            const sh = await openSyncOnce(await fileHandleOf(cp.rel));
            try {
              sh.truncate(cp.size);
              shWrite(sh, cp.buf.subarray(0, cp.size), 0);
              sh.flush();
            } finally { sh.close(); }
          } catch (_) { return finish(C, EIO, 0); }
          cp.dirty = false; bump(cp.rel); reportChange(C, cp.rel);
        }
        return finish(C, 0, 0);
      }
      case OP.RELEASE: {                     // end of run: drop every id of THIS channel
        closeChannelIds(C); return finish(C, 0, 0);
      }
    }
    finish(C, EINVAL, 0);
  } catch (e) {
    // NEVER swallow silently: an unmapped exception used to become EACCES, which
    // busybox prints as "Operation not permitted" with zero clue about the cause.
    console.error('[opfs-worker] op', op, 'failed:', e);
    const n = e && e.name;
    // NoModificationAllowedError/InvalidStateError = a handle outside this tab holds the
    // file (another tab, the app's own writer) and it could not be worked around.
    finish(C, isLockErr(e) ? EBUSY :
           n === 'NotFoundError' ? ENOENT :
           n === 'TypeMismatchError' ? EEXIST :      // a path segment exists as a FILE
           n === 'InvalidModificationError' ? ENOTEMPTY :
           n === 'QuotaExceededError' ? ENOSPC :
           EACCES, 0);
  }
}


// ---- directory rename (RENAMEDIR) -------------------------------------------
// OPFS has no directory move() (Chromium 149-153: FileSystemDirectoryHandle.move is
// undefined), so rename(dir) used to be EXDEV and mv copied every byte. Now the bridge moves
// each FILE with handle.move() (a metadata op, no copying) into a re-created tree, then
// drops the old one. Not atomic to a concurrent observer, but crash-atomic: an intent record
// is written to IndexedDB first and removed last, and a bridge that starts and finds one
// finishes the move (roll forward; every step is idempotent), so a kill mid-rename never
// leaves the tree split between two names for the guest to find.
const JOURNAL_DB = 'walios-journal', JOURNAL_STORE = 'renames';
function journalDb() {
  return new Promise((resolve) => {
    let req, done = false;
    const fin = (db) => { if (done) { try { db && db.close(); } catch {} return; } done = true; clearTimeout(t); resolve(db); };
    const t = setTimeout(() => fin(null), IDB_MS);
    try { req = indexedDB.open(JOURNAL_DB, 1); } catch { return fin(null); }
    req.onupgradeneeded = () => { try { req.result.createObjectStore(JOURNAL_STORE); } catch {} };
    req.onerror = () => fin(null); req.onsuccess = () => fin(req.result);
  });
}
async function journalOp(fn) {             // -> result of fn(store)'s request once the tx completed, or null
  const db = await journalDb(); if (!db) return null;
  try {
    return await bounded(new Promise((res) => {
      const tx = db.transaction(JOURNAL_STORE, 'readwrite');
      const rq = fn(tx.objectStore(JOURNAL_STORE));
      tx.oncomplete = () => res(rq && rq.result !== undefined ? rq.result : true);
      tx.onerror = tx.onabort = () => res(null);
    }), IDB_MS, 'the rename journal');
  } catch (_) { return null; } finally { try { db.close(); } catch {} }
}
async function localTree(d, rel, out) {    // every local file/dir under d (rel-prefixed)
  for await (const [name, h] of d.entries()) {
    const r = rel + '/' + name;
    if (h.kind === 'directory') { out.dirs.push(r); await localTree(h, r, out); } else out.files.push(r);
  }
  return out;
}
// Index-only (cloud, not downloaded) files under rel: they cannot be moved by handle.
async function cloudOnlyUnder(C, rel, localFiles) {
  if (!lsHost) await loadIndex(C);
  if (!haveIndex(C)) return 0;
  const all = await lsTree(C, rel), local = new Set(localFiles.map((f) => f.toLowerCase()));
  if (!all) return 0;
  let n = 0;
  for (const [kr, e] of all) if (e.kind !== 'folder' && !local.has(kr) && !isTomb(kr)) n++;
  return n;
}
// Bookkeeping after a file moved from o to n (by any means): ids and private copies follow
// it, generations bump, the sync ledger hears about both names.
function movedFile(C, o, n) {
  for (const e of handles.values()) if (e.rel === o) { e.rel = n; e.fh = null; e.file = null; }
  const cp = copies.get(o); if (cp) { copies.delete(o); cp.rel = n; copies.set(n, cp); }
  bump(o); bump(n);
  if (C) { reportChange(C, n); reportRemoved(C, o); }
}
async function writeWhole(rel, buf) {      // create/replace rel with buf, flushed
  const { d, name } = await parentOf(rel, 1);
  const sh = await openSync(await d.getFileHandle(name, { create: true }), 12);
  try {
    sh.truncate(0);
    shWrite(sh, buf, 0);
    sh.flush();
  } finally { sh.close(); }
}
async function removeIfThere(rel) {
  try { const { d, name } = await parentOf(rel); await d.removeEntry(name); }
  catch (e) { if (!(e && e.name === 'NotFoundError')) throw e; }
}
// A file rename WITHOUT handle.move() (a browser that lacks it): copy + delete is not
// atomic, so it is journalled. The bytes are first written to a temp sibling of the
// destination (flushed), the intent is recorded, then tmp -> destination, delete the source,
// delete tmp. A bridge that finds the record redoes the last three (idempotent): a kill at
// any point leaves the destination old-or-new after recovery, never half-written for good.
async function finishFileMove(from, to, tmp) {
  let buf;
  try { const { d, name } = await parentOf(tmp); buf = new Uint8Array(await (await (await d.getFileHandle(name)).getFile()).arrayBuffer()); }
  catch (e) { if (e && e.name === 'NotFoundError') return; throw e; }   // tmp gone: the move had finished
  await writeWhole(to, buf);
  if (from !== to) await removeIfThere(from);
  await removeIfThere(tmp);
}
const jid = () => Date.now().toString(36) + Math.random().toString(36).slice(2);
// Move the tree at oldRel to newRel (newRel absent, or an empty dir already removed).
// Idempotent: safe to re-run after a crash at any point.
async function moveTree(C, oldRel, newRel) {
  let src; try { src = await walkDir(oldRel); } catch (e) { if (e && e.name === 'NotFoundError') return; throw e; }
  const dst = await walkDir(newRel, true);
  const ents = []; for await (const ent of src.entries()) ents.push(ent);
  for (const [name, h] of ents) {
    const o = oldRel + '/' + name, n = newRel + '/' + name;
    if (h.kind === 'directory') { await moveTree(C, o, n); continue; }
    letGo(o);
    if (!debugNoMove && typeof h.move === 'function') await h.move(dst, name);
    else {                                   // no move(): copy then delete. The whole tree move is
      // journalled, and a re-run copies again from what is still under the old name.
      await writeWhole(n, new Uint8Array(await (await h.getFile()).arrayBuffer()));
      await src.removeEntry(name);
    }
    movedFile(C, o, n);
  }
  const { d: op, name: on } = await parentOf(oldRel);
  try { await op.removeEntry(on, { recursive: false }); } catch (e) { if (!(e && e.name === 'NotFoundError')) throw e; }
  for (const k of [...dirCache.keys()]) if (k === oldRel || k.startsWith(oldRel + '/')) dirCache.delete(k);
}
let journalRecovered = null;
function recoverRenames() {                // finish renames a killed bridge left half done
  if (!journalRecovered) journalRecovered = (async () => {
    const pending = await journalOp((st) => st.getAll());
    if (!pending || pending === true || !pending.length) return;
    for (const j of pending) {
      try {
        if (j.kind === 'file') await finishFileMove(j.from, j.to, j.tmp);
        else await moveTree(null, j.from, j.to);
        await loadModes(null); moveModes(j.from, j.to);
      }
      catch (e) { try { console.error('[opfs-worker] could not finish an interrupted rename', j, e); } catch {} continue; }
      await journalOp((st) => st.delete(j.id));
    }
  })().catch(() => {});
  return journalRecovered;
}
function initRoot(subdir) {
  if (!rootReady) rootReady = (async () => {
    // No OPFS here (a browser without it, or a context that lacks it): say so and keep
    // serving -- every request is answered EIO -- rather than never answering. The kernel
    // parks on the SAB waiting for us; an unanswered request used to hang the guest forever.
    try { root = await navigator.storage.getDirectory(); }
    catch (e) { root = null; post(null, { ready: false, error: 'OPFS unavailable: ' + ((e && e.message) || e) }); }
    // Optional isolation: scope this mount to an OPFS subdir so a shell can't see or
    // delete the host app's OPFS data (same origin). terminal.html passes subdir.
    if (root && subdir) { for (const s of subdir.split('/').filter(Boolean)) root = await root.getDirectoryHandle(s, { create: true }); }
    // (The legacy full-root mount used to plant a demo hello-from-opfs.txt at the workspace
    // root on every boot. It was clutter in the user's home, synced to their cloud.)
  })();
  return rootReady;
}

self.onmessage = async (ev) => {
  const m = ev.data || {};
  const C = chans.get(m.ch === undefined ? 0 : m.ch) || null;
  if (m.t === 'tombstones') {                // replayed by the page at boot
    for (const r of m.rels || []) tombs.add(String(r).replace(/^\/+/, '').toLowerCase());
    return;
  }
  // The cloud provider config for hydrating cloud-only files. Sent before the
  // initial 'sab' message and re-sendable at any time (an access token lives ~4h;
  // the app refreshes it and pushes the new config). The host sends it before each run,
  // so the channel's degraded-mode notes may be said again.
  if (m.t === 'cloud') { setCloud(m.provider, m.dehydrated, m.ls); if (C) C.noted.clear(); else if (m.ch === undefined) for (const c of chans.values()) c.noted.clear(); return; }
  // An older host's copy of its cloud index (see lsHost). null = it has none: IndexedDB.
  if (m.t === 'cloud-index') {
    pushedIdx = (m.index && typeof m.index === 'object') ? m.index : undefined;
    if (!lsHost) dropIndex();
    return;
  }

  // Test hook (set via the host's 'walios-debug-stall'): a
  // request whose path contains this substring never settles, standing in for the
  // unexplained stalls seen in prod. Off unless a test sets it.
  if (m.t === 'host-cfg') {
    const d = (v) => typeof v === 'string' ? v.replace(/^\/+|\/+$/g, '') : '';
    APP_DIR = d(m.appDir); STORE_DIRS = (Array.isArray(m.storeDirs) ? m.storeDirs : []).map(d).filter(Boolean); SHARED = d(m.sharedDir).toLowerCase(); CF_CACHE = d(m.cacheDir);
    return;
  }
  if (m.t === 'share-store') { shareStore = !!m.on; return; }
  if (m.t === 'shared-index') { setShared(m.files, m.apps); return; }   // the team hub's apps (see setShared)
  if (m.t === 'cf-rev') { if (m.rel && cfRevs.get(relLo(m.rel)) === 'local') cfRevs.set(relLo(m.rel), String(m.rev || '')); return; }
  if (m.t === 'host-res') { const w = hostWaits.get(m.id); if (w) w(m.payload); return; }
  if (m.t === 'dl-budget') { dlBudget = m.budget || null; return; }
  if (m.t === 'debug-eio') { debugEio = m.rel ? String(m.rel) : ''; return; }
  if (m.t === 'debug-nomove') { debugNoMove = !!m.on; return; }
  if (m.t === 'debug-hostwaits') { debugHostWaits = m.rel ? { rel: String(m.rel), n: m.n | 0, ms: +m.ms || 1000, sleep: !!m.sleep } : null; if (m.budgetMs > 0) BUDGET_MS = m.budgetMs | 0; return; }
  if (m.t === 'debug-stall') { debugStall = m.rel ? String(m.rel) : ''; if (m.budgetMs > 0) BUDGET_MS = m.budgetMs | 0; return; }
  // Fire the pending change batch NOW instead of waiting out the 250ms debounce,
  // then ack. The walios() tool sends this on the guest's exit so every write is
  // reported (and attributed to the finishing run) before the tool result resolves.
  if (m.t === 'flush') {
    const list = C ? [C] : (m.ch === undefined ? [...chans.values()] : []);
    for (const c of list) { flushChanged(c); flushRemoved(c); c.dlN = 0; c.dlBytes = 0; }
    post(C, { t: 'flushed' });
    return;
  }
  // The host is done with this channel (its kernel was dropped): release what it holds.
  if (m.t === 'detach') {
    if (!C) return;
    flushChanged(C); flushRemoved(C);
    C.closed = true; chans.delete(C.id);
    closeChannelIds(C);
    if (C.locks) { for (const l of C.locks.values()) l.release(); C.locks.clear(); }
    if (C.ctl) { try { Atomics.notify(C.ctl, 0); } catch {} }   // wake its serve loop so it ends
    return;
  }
  if (m.t !== 'sab') return;
  if (m.provider) setCloud(m.provider);
  if (m.shareStore !== undefined) shareStore = !!m.shareStore;
  if (m.dlBudget !== undefined) dlBudget = m.dlBudget || null;
  const id = m.ch === undefined ? 0 : m.ch;
  const old = chans.get(id); if (old) { old.closed = true; closeChannelIds(old); if (old.locks) { for (const l of old.locks.values()) l.release(); old.locks.clear(); } }
  const ch = mkChan(id, String(m.scope || '').replace(/^\/+|\/+$/g, ''), m.cf);
  chans.set(id, ch);
  ch.ctl = new Int32Array(m.sab, 0, 8); ch.data = new Uint8Array(m.sab, 32);
  await initRoot(m.subdir);
  if (root) await recoverRenames();
  post(m.ch === undefined ? null : ch, { ready: true });
  serveSab(ch);
};
