// folders.js — the conversation folder: ONE folder each conversation works in,
// chosen with the folder chip in the timer row (left of the Files chip).
//
// Two kinds:
//   - a WORKSPACE folder ("projects/acme", in OPFS — browser and desktop app). The
//     worker holds every tool to it (sandpie-worker.js _wsContain): file tools,
//     search, Python and walios see only that folder. Stored in the conversation's
//     meta (meta.folder), so it syncs with the conversation.
//   - a folder ON THIS PC (desktop app only, through desktop.js / the bridge). The
//     file tools and `shell` act there. Stored per PC (localStorage): a path on
//     this PC means nothing on another one.
//   - a CLOUD folder: any folder of the connected cloud (Dropbox) outside the synced
//     workspace — the user's own space or a team folder. The file tools act on it in
//     place through the provider (sandpie-worker.js _cf*); Python works on a staged
//     copy. Stored in meta.folder as "cloud:<home|team>:<absolute path>", so it syncs.
// Setting one clears the other. A conversation ALWAYS has a folder: one that gets
// none by its first run is given an AUTO folder in the workspace (projects/chat-<id>),
// so its files never land at the workspace root and its history is its own. The
// auto-titler then names the existing folder the chat belongs to (if any) and the
// chat is moved there right away (user decision 2026-10-20: no confirmation).
//
// It publishes window.SandpieFolders: conversations.js paints the chip through
// paintFolderChip and sends runConfig() to the worker; tools.js words the tools
// after folderForRun(); images.js saves uploads into a workspace folder.
//
// CLASSIC script, loaded after desktop.js.
(function () {
  if (!window.Sandpie) return;
  const D = () => (window.SandpieDesktop && SandpieDesktop.available()) ? SandpieDesktop : null;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const norm = (p) => String(p == null ? '' : p).replace(/\\/g, '/').split('/').filter((s) => s && s !== '.').join('/');
  const baseName = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
  // Cloud folders: { kind:'cloud', path:'/abs/path', team:bool }; meta.folder spells them
  // "cloud:<home|team>:<abs path>" (a workspace folder never starts with "cloud:").
  const CLOUD_RE = /^cloud:(home|team):(\/.*)$/;
  const cloudSpec = (f) => 'cloud:' + (f.team ? 'team' : 'home') + ':' + f.path;
  const parseField = (v) => { const m = CLOUD_RE.exec(String(v || '')); return m ? { kind: 'cloud', team: m[1] === 'team', path: m[2] } : { kind: 'ws', path: v }; };
  const cloudProvider = () => { try { const p = Sandpie.syncProvider && Sandpie.syncProvider(); return p && p.isConnected && p.isConnected() ? p : null; } catch (_) { return null; } };
  const cloudName = () => { try { return (Sandpie.cloudName && Sandpie.cloudName('Dropbox')) || 'Dropbox'; } catch (_) { return 'Dropbox'; } };
  const cloudNorm = (p) => '/' + String(p || '').replace(/\\/g, '/').split('/').filter(Boolean).join('/');
  const stream = (id) => { try { return (id && typeof convStreams !== 'undefined') ? convStreams.get('' + id) || null : null; } catch (_) { return null; } };
  // Is this the focused chat? Asked of the pane manager (conversations.js), for grouping only.
  const isFocused = (id) => { try { return !!(window.SandpieIsFocusedConv && SandpieIsFocusedConv(id)); } catch (_) { return false; } };

  // ---------------- which workspace folders may be chosen ----------------
  // Not the workspace root (that is "no folder") and nothing in sandpie/ — sandpie's
  // own data. The picker doesn't even list it.
  const isSandpie = (n) => n === 'sandpie' || n.startsWith('sandpie/');
  function wsAllowed(p) {
    const n = norm(p).toLowerCase();
    return !!n && !isSandpie(n);
  }

  // ---------------- conversation → folder ----------------
  const PC_KEY = 'sandpie-desktop-conv-folders';      // { convId: "C:\\…" } — per PC
  const RECENT_KEY = 'sandpie-ws-folders-recent';     // workspace folders picked lately, newest first
  const LAST_KEY = 'sandpie-last-folder';             // last folder picked on ANY chat — per device, never synced; new chats seed from it
  let pending = null;   // { kind, path } picked on a chat with no id yet; bound by its first send
  const readJson = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? d : v; } catch (_) { return d; } };
  const writeJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };
  const pcMap = () => { const m = readJson(PC_KEY, {}); return (m && typeof m === 'object') ? m : {}; };
  function recent() { const a = readJson(RECENT_KEY, []); return Array.isArray(a) ? a.filter(wsAllowed).slice(0, 8) : []; }
  function touchRecent(p) { writeJson(RECENT_KEY, [p].concat(recent().filter((x) => x !== p)).slice(0, 8)); }
  function forgetRecent(p) { writeJson(RECENT_KEY, recent().filter((x) => x !== p)); regForget({ kind: 'ws', path: p }).then(() => { try { paintHome(); } catch (_) {} }).catch(() => {}); }
  // ---------------- the project registry (synced) ----------------
  // sandpie/config/folders.json — under the eagerly synced sandpie/config subtree, so every
  // device sees the same list. One entry per project: { id, kind: 'ws'|'pc', path, name,
  // device: { id, name } | null (PC folders only: the computer they are on), created, lastUsed }.
  // A PC project of ANOTHER device is listed greyed out (its files are over there).
  const REG_PATH = 'sandpie/config/folders.json';
  const DEVICE_KEY = 'sandpie-device-id';
  let reg = null;            // cached registry (array) once loaded
  let regLoading = null;
  // Projects the user removed from the list ({ id, kind: 'gone' } in the same file, which older
  // clients skip): a chat still bound to one must not bring it back (adopt()).
  let regGone = [];
  // Every change of the list repaints the places that show it: the home cards and the sidebar's
  // project groups (conversations.js listens); the dock's selector reads it when it opens.
  const regChanged = () => { try { Sandpie.events.emit('folders:projects'); } catch (_) {} };
  // Every registry change repaints the home cards too (idempotent: paintHome skips
  // when its signature is unchanged) — a project picked anywhere shows up at once.
  try { paintHome(); } catch (_) {}
  function deviceId() {
    let id = null;
    try { id = localStorage.getItem(DEVICE_KEY); } catch (_) {}
    if (!id) { id = 'd' + Math.random().toString(36).slice(2, 10); try { localStorage.setItem(DEVICE_KEY, id); } catch (_) {} }
    return id;
  }
  // Ids this computer had before (its localStorage was wiped and the page made a new one):
  // still this computer. The desktop app keeps them (preload.js puts them here); more are
  // learned from the project list (regReconcile).
  const ALIASES_KEY = 'sandpie-device-aliases';
  function deviceAliases() { try { const a = JSON.parse(localStorage.getItem(ALIASES_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (_) { return []; } }
  function isMine(id) { return !!id && (id === deviceId() || deviceAliases().includes(id)); }
  function addAliases(ids) {
    const have = deviceAliases(), more = ids.filter((x) => x && x !== deviceId() && !have.includes(x));
    if (!more.length) return;
    try { localStorage.setItem(ALIASES_KEY, JSON.stringify(have.concat(more))); } catch (_) {}
    try { const sd = window.sandpieDesktop; if (sd && sd.device && sd.device.addAliases) sd.device.addAliases(more).catch(() => {}); } catch (_) {}
  }
  function deviceName() {
    const d = D(), i = d && d.info();
    if (!i) return 'this device';
    if (i.hostname) return String(i.hostname);
    const os = i.platform === 'win32' ? 'Windows' : i.platform === 'darwin' ? 'Mac' : 'Linux';
    const user = String(i.home || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop();
    return (user ? user + "'s " : '') + os + ' PC';
  }
  const regKey = (f) => f.kind === 'pc' ? 'pc:' + deviceId() + ':' + String(f.path).toLowerCase() : f.kind === 'cloud' ? (f.team ? 'cloud:team:' : 'cloud:home:') + cloudNorm(f.path).toLowerCase() : 'ws:' + norm(f.path);
  async function regLoad() {
    if (reg) return reg;
    if (!regLoading) regLoading = (async () => {
      try {
        const a = JSON.parse(await Sandpie.opfs.read(REG_PATH));
        reg = Array.isArray(a) ? a.filter((e) => e && e.id && e.path && (e.kind === 'ws' || e.kind === 'pc' || e.kind === 'cloud')) : [];
        regGone = Array.isArray(a) ? a.filter((e) => e && e.id && e.kind === 'gone').map((e) => e.id) : [];
      }
      catch (_) { reg = []; regGone = []; }
      regLoading = null;
      regChanged();
      return reg;
    })();
    return regLoading;
  }
  async function regSave() {
    try {
      const out = reg.concat(regGone.map((id) => ({ id, kind: 'gone', path: '-' })));
      await Sandpie.opfs.write(REG_PATH, new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }));
      Sandpie.events.emit('file:changed', REG_PATH);   // flags it dirty: the sync pushes it
    } catch (e) { console.warn('[folders] registry save failed:', e); }
    regChanged();
  }
  // Record a folder as a project (new or used again). Auto folders are never projects.
  async function regTouch(f) {
    if (!f || (f.kind === 'ws' && isAuto(f.path))) return;
    await regLoad();
    const id = regKey(f), now = new Date().toISOString();
    regGone = regGone.filter((x) => x !== id);   // picked again: a project again
    let e = reg.find((x) => x.id === id);
    if (!e) { e = { id, kind: f.kind, path: f.kind === 'pc' ? f.path : f.kind === 'cloud' ? cloudNorm(f.path) : norm(f.path), name: baseName(f.path), device: f.kind === 'pc' ? { id: deviceId(), name: deviceName() } : null, created: now, lastUsed: now }; if (f.kind === 'cloud') e.team = !!f.team; reg.push(e); }
    else { e.lastUsed = now; e.name = baseName(f.path); if (f.kind === 'pc') e.device = { id: deviceId(), name: deviceName() }; }
    await regSave();
  }
  async function regForget(f) {
    await regLoad();
    const id = f.id || regKey(f), n = reg.length;   // a list entry carries its id (another PC's folder)
    reg = reg.filter((x) => x.id !== id);
    if (reg.length !== n) { if (f.kind !== 'pc' && !regGone.includes(id)) regGone.push(id); await regSave(); }
  }
  // Forget a folder on this PC: the desktop app drops it from its approved folders (the folder
  // and its files stay where they are) and it leaves the project list. Chats bound to it go
  // back to a folder of their own.
  async function forgetPc(f) {
    const d = D();
    try { if (d) await d.removeRoot(f.path); } catch (err) { console.warn('[folders] forget failed:', err); }
    try { await regForget(Object.assign({}, f, { kind: 'pc' })); } catch (err) { console.warn('[folders] forget failed:', err); }
  }
  // Folders chats are bound to (meta.folder) that the list doesn't have: bound before the list
  // existed, or by an older client. One that still exists becomes a project, so the sidebar, the
  // home cards and the selector show it alike; one the user removed, or that is gone, doesn't.
  const adopting = new Set();
  async function adopt(fields) {
    await regLoad();
    let added = false;
    for (const v of fields || []) {
      const f = valid(aliased(parseField(v)));
      if (!f || (f.kind === 'ws' && isAuto(f.path))) continue;
      const id = regKey(f);
      if (adopting.has(id) || regGone.includes(id) || reg.find((x) => x.id === id)) continue;
      adopting.add(id);
      if (f.kind === 'ws') { try { await Sandpie.opfs.resolveDir(f.path.split('/')); } catch (_) { continue; } }
      const now = new Date().toISOString();
      const e = { id, kind: f.kind, path: f.path, name: baseName(f.path), device: null, created: now, lastUsed: now };
      if (f.kind === 'cloud') e.team = !!f.team;
      reg.push(e); added = true;
    }
    if (added) { await regSave(); try { paintHome(); } catch (_) {} }
    return added;
  }
  // The registry id of the project a conversation list row belongs to ('' = none): the list's own
  // key, so the sidebar groups exactly the projects the home cards and the selector show.
  // A PC folder: this device's binding, else the one saved with the chat (meta.pcFolder).
  function convProjectKey(c) {
    const id = c && c.id ? '' + c.id : '';
    if (!id) return '';
    const mine = pcMap()[id];
    if (mine) return 'pc:' + deviceId() + ':' + String(mine).toLowerCase();
    // An open chat's binding is newer than its saved row (a pick saves later, or only at the
    // first send): group by it, so a folder change moves the chat at once.
    const s = stream(id);
    if (s && s._folderSet) c = { id, folder: s.folder, pcFolder: s.pcFolder };
    else if (!c.folder && !c.pcFolder && pending && isFocused(id)) { const p = valid(pending); if (p && p.kind !== 'pc') return regKey(p); }
    const pf = c.pcFolder;
    if (pf && pf.path && pf.device) return 'pc:' + pf.device + ':' + String(pf.path).toLowerCase();
    if (!c.folder) return '';
    const f = aliased(parseField(c.folder));
    if (f.kind === 'ws' && (isAuto(f.path) || !wsAllowed(f.path))) return '';
    return regKey(f);
  }
  // This device's PC folder of a chat in the form meta.pcFolder keeps it, or null.
  function pcFolderOf(convId) { const p = pcMap()['' + convId]; return p ? { device: deviceId(), path: p } : null; }
  // This device's PC projects follow its approved folders: one removed from the app (the ⚙ modal,
  // the chip's ✕) leaves the registry too. Returns true when something changed.
  async function regReconcile() {
    const d = D();
    if (!d) return false;
    await regLoad();
    const n = reg.length;
    // This PC under an older id (same computer name, a folder approved here): an alias. Its
    // entries are this PC's folders listed twice: dropped (this id's entries are kept below).
    const host = deviceName();
    const old = reg.filter((x) => x.kind === 'pc' && x.device && x.device.id && x.device.id !== deviceId() && !isMine(x.device.id) && x.device.name === host && d.approved(x.path));
    if (old.length) addAliases([...new Set(old.map((x) => x.device.id))]);
    reg = reg.filter((x) => !(x.kind === 'pc' && x.device && x.device.id !== deviceId() && isMine(x.device.id)));
    const mine = 'pc:' + deviceId() + ':';
    const have = new Set(d.roots().map((r) => mine + String(r).toLowerCase()));
    reg = reg.filter((x) => x.kind !== 'pc' || !x.id.startsWith(mine) || have.has(x.id));
    let added = false;
    for (const r of d.roots()) if (!reg.find((x) => x.id === mine + String(r).toLowerCase())) { const now = new Date().toISOString(); reg.push({ id: mine + String(r).toLowerCase(), kind: 'pc', path: r, name: baseName(r), device: { id: deviceId(), name: deviceName() }, created: now, lastUsed: now }); added = true; }
    if (reg.length !== n || added) { await regSave(); return true; }
    return false;
  }
  // First run with an empty registry: seed it from what this device already knows.
  async function regSeed() {
    await regLoad();
    if (reg.length) return;
    const now = new Date().toISOString();
    for (const p of recent()) if (!isAuto(p)) reg.push({ id: 'ws:' + norm(p), kind: 'ws', path: norm(p), name: baseName(p), device: null, created: now, lastUsed: now });
    const d = D();
    if (d) for (const r of d.roots()) reg.push({ id: 'pc:' + deviceId() + ':' + String(r).toLowerCase(), kind: 'pc', path: r, name: baseName(r), device: { id: deviceId(), name: deviceName() }, created: now, lastUsed: now });
    if (reg.length) await regSave();
  }
  function touchUsed(f) { regTouch(f).then(() => { try { paintHome(); } catch (_) {} }).catch(() => {}); }
  // Another device's PC project: visible, not usable here.
  const isRemote = (e) => e.kind === 'pc' && !(e.device && isMine(e.device.id));
  // The registry re-read after every sync pull: another device may have added a project.
  try { Sandpie.events.on('sync:done', (ev) => { if (ev && Array.isArray(ev.downloaded) && ev.downloaded.some((p) => String(p).replace(/^\/+/, '') === REG_PATH)) { reg = null; regLoad().then(() => paintHome()).catch(() => {}); } }); } catch (_) {}

  function valid(f) {
    if (!f) return null;
    if (f.kind === 'pc') { const d = D(); const r = d && d.approved(f.path); return r ? { kind: 'pc', path: r } : null; }
    if (f.kind === 'ws' && wsAllowed(f.path)) return { kind: 'ws', path: norm(f.path) };
    if (f.kind === 'cloud' && f.path && cloudNorm(f.path) !== '/') return { kind: 'cloud', path: cloudNorm(f.path), team: !!f.team };
    return null;
  }
  // → { kind:'pc'|'ws', path } | null
  function folderFor(convId) {
    if (!convId) return valid(pending);
    const pc = valid({ kind: 'pc', path: pcMap()['' + convId] });
    if (pc) return pc;
    const s = stream(convId);
    const sp = s && s.pcFolder;   // saved with the chat; a binding of THIS device counts here
    if (sp && isMine(sp.device)) { const v = valid({ kind: 'pc', path: sp.path }); if (v) return v; }
    return valid(s && s.folder ? aliased(parseField(s.folder)) : null);
  }
  // Workspace folders the (removed) Organize feature moved are recorded in
  // sandpie/config/path-aliases.json { map: { from: to } }: a chat bound to an old path
  // follows its folder. Read-only now; nothing writes new aliases.
  const ALIAS_FILE = 'sandpie/config/path-aliases.json';
  let _aliases = {}, _aliasTries = 0, _aliasHooked = false;
  function loadAliases() {
    let o = null; try { o = window.Sandpie && Sandpie.opfs; } catch (_) {}   // the getter throws until storage is up
    if (!(o && o.read)) { if (_aliasTries++ < 120) setTimeout(loadAliases, 500); return; }
    o.read(ALIAS_FILE).then((t) => { const j = JSON.parse(t); if (j && j.map && typeof j.map === 'object') _aliases = j.map; }).catch(() => {});
    if (!_aliasHooked && Sandpie.events) { _aliasHooked = true; try { Sandpie.events.on('file:changed', (p) => { if (p === ALIAS_FILE) loadAliases(); }); } catch (_) {} }
  }
  setTimeout(loadAliases, 0);
  function aliasPath(p) {
    let path = String(p || '');
    for (let n = 0; n < 8; n++) {   // follow chains (a → b → c), bounded
      let hit = null;
      for (const from of Object.keys(_aliases)) if ((path === from || path.startsWith(from + '/')) && (!hit || from.length > hit.length)) hit = from;
      if (!hit) break;
      path = _aliases[hit] + path.slice(hit.length);
    }
    return path;
  }
  function aliased(f) {
    return (f && f.kind === 'ws') ? { kind: 'ws', path: aliasPath(f.path) } : f;
  }
  // opts.auto: the app moved the chat on its own (the titler's pick, a clone routed to its
  // project, a repair, a sync): not the user's choice, so not remembered for new chats.
  function setFolder(convId, f, opts) {
    f = valid(f);
    if (!convId) { pending = f; return; }
    const id = '' + convId;
    // The chat's copy on this PC (localFolders, set by runConfig / moveFolder) belongs to the folder it
    // was found for: after a change to another folder it is stale, and runFolder (links, attachments)
    // kept answering with the old one until the next run. Kept only while it is this folder's.
    { const l = localFolders.get(id), lp = l && l.path ? String(l.path).replace(/\\/g, '/').toLowerCase() : '';
      if (l && !(f && f.kind === 'ws' && lp.endsWith('/' + norm(f.path).toLowerCase()))) localFolders.delete(id); }
    const m = pcMap(); delete m[id];
    if (f && f.kind === 'pc') m[id] = f.path;
    writeJson(PC_KEY, m);
    const s = (typeof window.ensureStream === 'function') ? window.ensureStream(id) : stream(id);
    if (s) {
      const ws = f && f.kind === 'ws' ? f.path : f && f.kind === 'cloud' ? cloudSpec(f) : null;
      // A PC folder is saved with the chat too (meta.pcFolder, with its device), so every device
      // groups the chat under its project; only this device works in it.
      const pcf = f && f.kind === 'pc' ? { device: deviceId(), path: f.path } : null;
      if ((s.folder || null) !== ws || JSON.stringify(s.pcFolder || null) !== JSON.stringify(pcf) || !s._folderSet) {
        s.folder = ws; s.pcFolder = pcf; s._folderSet = true;
        // Persist with the conversation (meta.folder). A chat with no messages yet
        // has nothing to save; its first send saves the stream, folder included.
        if (s.messages && s.messages.length && typeof window.saveConv === 'function') window.saveConv(id, { touchUpdated: false }).catch(() => {});
      }
    }
    if (f && f.kind === 'ws' && !isAuto(f.path)) touchRecent(f.path);   // auto folders don't crowd the recent list
    // Last-used-folder cache: an explicit pick of a REAL folder remembers it, so the
    // next new chat starts there (majority workflow). Auto folders, clears and the app's own
    // moves (opts.auto) don't: a titler move into a project used to be remembered, and every
    // new chat after it started in that project instead of its own folder (autofolder-e2e).
    try { if (f && !(f.kind === 'ws' && isAuto(f.path)) && !(opts && opts.auto)) writeJson(LAST_KEY, f); } catch (_) {}
    touchUsed(f);
    // …and the sidebar's project groups (conversations.js), which file the chat under it now.
    try { Sandpie.events.emit('folders:conv', { convId: convId ? '' + convId : '' }); } catch (_) {}
    // Every change of folder repaints the chip AND the dock (its header names the folder),
    // whichever path changed it (picker, home card, titler move); once per tick.
    if (!repaintQueued) { repaintQueued = true; setTimeout(() => { repaintQueued = false; repaintAll(); }, 0); }
  }
  let repaintQueued = false;
  // ---------------- auto folders ----------------
  // Auto v2 (beta, server features.json "auto"): every chat outside a project works in
  // auto/<YYYY-MM>/<chat id>, renamed to its title once the titler names it; "Move to
  // project" nests it as a subfolder. Off: the old per-chat projects/chat-<id>.
  // Design: docs/plans/auto-folder-and-repos.md.
  const AUTO_FLAG = 'sandpie-feature-auto';
  const autoV2 = () => { try { return localStorage.getItem(AUTO_FLAG) === '1'; } catch (_) { return false; } };
  (async () => {
    try {
      const r = await fetch(new URL('/api/features', location.href).href, { credentials: 'same-origin', cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json();
      const on = !!(j && j.features && j.features.auto);
      if (on !== autoV2()) { localStorage.setItem(AUTO_FLAG, on ? '1' : '0'); setTimeout(repaintAll, 0); }
    } catch (_) {}
  })();
  const AUTO_RE = /^(projects\/chat-|auto(\/|$))/i;
  const safeId = (convId) => String(convId).replace(/[^A-Za-z0-9._-]/g, '-');
  const autoMonth = (convId) => { const m = /^(\d{4}-\d{2})/.exec(String(convId)); return m ? m[1] : new Date().toISOString().slice(0, 7); };
  const autoPath = (convId) => autoV2() ? 'auto/' + autoMonth(convId) + '/' + safeId(convId) : 'projects/chat-' + safeId(convId);
  const isAuto = (p) => AUTO_RE.test(norm(p));
  // The chat's own folder under auto/, still named by its id (the titler has not renamed it yet).
  const AUTO_OWN_RE = /^auto\/(\d{4}-\d{2})\/([^/]+)$/;
  const autoLabel = () => autoV2() ? 'Auto' : 'Auto folder';
  // At send time: a folder picked before the conversation existed now belongs to it;
  // a conversation with no folder at all gets its auto folder.
  function folderForRun(convId) {
    if (convId) previews.delete('' + convId);   // the real binding replaces any warm-up preview
    // Only the chat on screen takes the folder picked before it existed (the one the home composer
    // is creating): a routine or any other chat that happened to send first used to take it (audit P3).
    if (convId && pending && !folderFor(convId) && isFocused(convId)) {
      const p = pending; pending = null;
      setFolder(convId, p);
      setTimeout(repaintAll, 0);
    }
    if (convId && !folderFor(convId)) {
      // Last-used-folder seed: the cache is per-device localStorage and valid() re-checks it
      // against THIS device (pc approval / ws allow-list / cloud reachability), so a folder
      // that only exists on another machine falls through to the auto folder here. A stale
      // cache entry is left in place — the folder may be back on the right device.
      const last = valid(readJson(LAST_KEY, null));
      if (last) {
        setFolder(convId, last);
        setTimeout(repaintAll, 0);
        return folderFor(convId);
      }
      const auto = autoPath(convId);
      setFolder(convId, { kind: 'ws', path: auto });
      try { Sandpie.opfs.resolveDir(auto.split('/'), { create: true }).catch(() => {}); } catch (_) {}
      setTimeout(repaintAll, 0);
    }
    return folderFor(convId);
  }
  // The auto-titler named one of the selector's folders for a chat still in its auto folder:
  // move it there now (files, history, binding). Anything not in the selector is ignored.
  // opts.keepSource: a turn is still running — leave the old auto folder in place (a write may
  // land there at any moment); the turn-end sweep carries what is in it and removes it.
  async function applyTitlerFolder(convId, path, opts) {
    const keep = !!(opts && opts.keepSource);
    const f = folderFor(convId);
    if (!convId || !path || !f || f.kind !== 'ws' || !isAuto(f.path)) return false;
    const cands = await candidateFolders();
    const d = D();
    const pc = d && cands.find((c) => d.approved(c) && d.same(c, path));
    if (pc) return autoV2() ? moveIntoProject(convId, { kind: 'pc', path: pc }, keep, true) : moveToPc(convId, f.path, pc, keep, true);
    const cl = cloudEntries().find((e) => e.path.toLowerCase() === cloudNorm(path).toLowerCase());
    if (cl && String(path).startsWith('/')) { const cf = { kind: 'cloud', path: cl.path, team: !!cl.team }; return autoV2() ? moveIntoProject(convId, cf, keep, true) : moveToCloud(convId, f.path, cf, keep, true); }
    const ws = norm(path);
    if (!cands.includes(ws) || isAuto(ws)) return false;
    if (autoV2()) return moveIntoProject(convId, { kind: 'ws', path: ws }, keep, true);
    return moveFolder(convId, f.path, ws, keep, true);
  }
  // A name under `parent` nobody uses yet (OPFS + the cloud index): "name", "name (2)", …
  async function freeWsPath(parent, name) {
    const taken = new Set((await wsChildren(parent).catch(() => [])).map((c) => String(c.name || c).toLowerCase()));
    try { for (const x of await Sandpie.opfs.list(parent).catch(() => [])) { const seg = norm(x).slice(norm(parent).length + 1).split('/')[0]; if (seg) taken.add(seg.toLowerCase()); } } catch (_) {}
    let cand = name;
    for (let i = 2; taken.has(cand.toLowerCase()) && i < 100; i++) cand = name + ' (' + i + ')';
    return norm(parent) + '/' + cand;
  }
  const titleSeg = (t) => String(t || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/[. ]+$/, '').slice(0, 80);
  // Where a chat's workspace files physically are: 'opfs' (browser, in-app copy), 'local'
  // (desktop without Dropbox: Documents\sandpie) or 'dropbox' (desktop: the local Dropbox copy).
  function wsHome(convId) { const l = convId ? localFolders.get('' + convId) : null; return l && l.path ? (l.local ? 'local' : 'dropbox') : 'opfs'; }
  // Move a whole workspace folder wherever its files are. In the cloud this is one server-side
  // move (dropbox.js movePath: cloud + in-app copy + sync ledger); on the desktop the Dropbox
  // client then mirrors it on disk.
  async function moveWsDir(convId, from, to) {
    const p = cloudProvider();
    if (wsHome(convId) === 'local') { const r = await D().localMove(from, to); if (r && r.error) throw new Error(r.error); return; }
    if (p && p.movePath) { await p.movePath(from, to); return; }
    if (await copyWs(from, to, null)) { try { await Sandpie.opfs.remove(from); } catch (_) {} }
  }
  // The chat's file list (dock cards, reply links) follows a whole-folder move.
  function retargetPrefix(convId, from, to) {
    const s = stream(convId);
    const pairs = ((s && s.filesTouched) || []).map((x) => String((x && x.path) || '')).filter((p) => p.startsWith(from + '/')).map((p) => [p, to + p.slice(from.length)]);
    retarget(convId, pairs);
  }
  // Auto v2: the titler named the chat — its folder auto/<month>/<id> becomes auto/<month>/<title>.
  // Only while it still carries the id (never re-renamed). On the desktop's local Dropbox copy
  // never under a running turn (its tools write there).
  async function renameAuto(convId, title, opts) {
    if (!autoV2() || !convId) return false;
    const f = folderFor(convId);
    const m = f && f.kind === 'ws' ? AUTO_OWN_RE.exec(f.path) : null;
    if (!m || m[2] !== safeId(convId)) return false;
    const seg = titleSeg(title);
    if (!seg) return false;
    const keep = !!(opts && opts.keepSource);
    const to = await freeWsPath('auto/' + m[1], seg);
    if (wsHome(convId) !== 'dropbox') return moveFolder(convId, f.path, to, keep, true);
    if (keep) return false;
    await moveWsDir(convId, f.path, to);
    retargetPrefix(convId, f.path, to);
    setFolder(convId, { kind: 'ws', path: to }); repaintAll();
    return true;
  }
  // "Move to project" (Auto v2): the chat's Auto folder goes INTO the project as a subfolder
  // named after it; the chat is bound to the project itself. Empty Auto folder: just rebind.
  async function moveIntoProject(convId, target, keepSource, auto) {
    const O = Sandpie.opfs;
    const f = folderFor(convId);
    if (!f || f.kind !== 'ws' || !isAuto(f.path) || !target) return false;
    const from = norm(f.path);
    const home = wsHome(convId);
    const empty = home === 'dropbox' ? !(await localHasFiles(convId)) : await autoEmpty(convId);
    if (empty) {
      if (!keepSource) { try { await O.remove(from); } catch (_) {} }
      setFolder(convId, target, { auto }); repaintAll(); return true;
    }
    const sub = baseName(from);
    if (home !== 'opfs') {
      // On disk (desktop): only into a workspace project, and never under a running turn.
      if (keepSource || target.kind !== 'ws') return false;
      const to = await freeWsPath(target.path, sub);
      await moveWsDir(convId, from, to);
      retargetPrefix(convId, from, to);
      setFolder(convId, target, { auto }); repaintAll();
      return true;
    }
    const moved = [];
    if (target.kind === 'pc') await copyToPc(from, target.path, moved, sub);
    else if (target.kind === 'cloud') await copyToCloud(from, { kind: 'cloud', path: target.path + '/' + sub, team: !!target.team }, moved);
    else {
      const to = await freeWsPath(target.path, sub);
      await copyWs(from, to, moved);
    }
    if (!keepSource) retarget(convId, moved);
    if (!keepSource) { try { await O.remove(from); Sandpie.events.emit('file:deleted', from); } catch (_) {} }
    setFolder(convId, target, { auto });
    try { if (O.refreshFileList) O.refreshFileList().catch(() => {}); } catch (_) {}
    repaintAll();
    return true;
  }
  // Copy every file under the OPFS folder `from` into the approved PC folder `real`
  // (a name already taken there gets " (from chat)"). Returns the number of files copied.
  // The chat's touched-file list (the Files dock, reply links) names the files where they WERE:
  // each copy below records old -> new so a move can point the list at the new place (a PC
  // file as "pc:<device>:<abs>", a cloud file as "cloud:<ns>:<abs>"). Without it the old paths
  // were deleted with the auto folder and the dock lost the turn's files.
  const pcAbs = (real, rel) => { const sep = String(real).includes('\\') ? '\\' : '/'; return String(real).replace(/[\\/]+$/, '') + sep + String(rel).split('/').join(sep); };
  function retarget(convId, moved) {
    if (!moved || !moved.length) return;
    try { if (window.SandpieConvFiles) SandpieConvFiles.retarget(convId, moved); } catch (e) { console.warn('[folders] retarget:', e); }
  }
  // No Dropbox (desktop 0.11.1+): a workspace folder is a real folder on this PC
  // (Documents\sandpie), not the in-app workspace, so its files are there. Moving the chat into
  // a PC folder moves THOSE (copyToPc only sees the in-app copy, empty in this mode): copied
  // over (a name already there gets " (from chat)"), then removed. The chat recorded them by
  // their path on disk, so moved gets [that key, the new key] pairs for its file list.
  const localMode = () => { const p = cloudProvider(); return !!(D() && D().localFolder) && (!p || p.id !== 'dropbox'); };
  async function localToPc(from, real, moved) {
    const d = D();
    if (!localMode()) return 0;
    const l = await d.localFolder(norm(from));
    if (!l || !l.path) return 0;
    const src = l.path, dev = deviceId();
    let n = 0;
    const walk = async (rel) => {
      let ls; try { ls = await d.list(rel || '.', { root: src }); } catch (_) { return; }
      for (const e of (ls && ls.entries) || []) {
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.type === 'dir') { await walk(r); continue; }
        if (e.type !== 'file') continue;
        let to = r;
        if (await d.stat(to, { root: real }).then(() => true, () => false)) { const m = /^(.*?)(\.[^./]*)?$/.exec(to); to = (m[1] || to) + ' (from chat)' + (m[2] || ''); }
        await d.writeFile(to, await d.read(r, { root: src, encoding: 'base64' }), { root: real, encoding: 'base64' });
        if (moved) moved.push(['pc:' + dev + ':' + pcAbs(src, r), 'pc:' + dev + ':' + pcAbs(real, to)]);
        n++;
      }
    };
    await walk('');
    if (n && d.trash) { const ls = await d.list('.', { root: src }).catch(() => null); for (const e of (ls && ls.entries) || []) await d.trash(e.name, { root: src }).catch(() => {}); }
    return n;
  }
  // Does the chat's auto folder hold files? In the in-app workspace, or (no Dropbox) on disk.
  async function autoHasFiles(auto) {
    if ((await Sandpie.opfs.list(auto).catch(() => [])).length) return true;
    if (!localMode()) return false;
    const d = D(), l = await d.localFolder(norm(auto)).catch(() => null);
    if (!l || !l.path) return false;
    const ls = await d.list('.', { root: l.path }).catch(() => null);
    return !!(ls && ls.entries && ls.entries.length);
  }
  async function copyToPc(from, real, moved, prefix) {
    const O = Sandpie.opfs, d = D();
    const files = await O.list(from).catch(() => []);
    let n = 0;
    for (const f of files) {
      let rel = f.slice(from.length).replace(/^\/+/, '');
      if (!rel) continue;
      if (prefix) rel = prefix + '/' + rel;
      if (await d.stat(rel, { root: real }).then(() => true, () => false)) { const m = /^(.*?)(\.[^./]*)?$/.exec(rel); rel = (m[1] || rel) + ' (from chat)' + (m[2] || ''); }
      await d.writeFile(rel, b64(new Uint8Array(await O.readBytes(f))), { root: real, encoding: 'base64' });
      if (moved) moved.push([f, 'pc:' + deviceId() + ':' + pcAbs(real, rel)]);
      n++;
    }
    return n;
  }
  // Copy every file under the OPFS folder `from` into the workspace folder `to` (collisions
  // get " (from chat)"). Returns the number of files copied.
  async function copyWs(from, to, moved) {
    const O = Sandpie.opfs;
    const files = await O.list(from).catch(() => []);
    const existing = new Set((await O.list(to).catch(() => [])).map((x) => x.toLowerCase()));
    for (const f of files) {
      const rel = f.slice(from.length).replace(/^\/+/, '');
      let dest = rel ? to + '/' + rel : to;
      if (existing.has(dest.toLowerCase())) { const m = /^(.*?)(\.[^./]*)?$/.exec(dest); dest = (m[1] || dest) + ' (from chat)' + (m[2] || ''); }
      await O.write(dest, new Blob([await O.readBytes(f)]));
      if (moved) moved.push([f, dest]);
      try { Sandpie.events.emit('file:changed', dest); } catch (_) {}
    }
    return files.length;
  }
  // Auto folder (OPFS) → an approved PC folder: copy every file there, drop the auto folder,
  // bind the chat to the PC folder.
  async function moveToPc(convId, from, real, keepSource, auto) {
    const O = Sandpie.opfs;
    from = norm(from);
    const moved = [];
    await copyToPc(from, real, moved);
    if (!keepSource) await localToPc(from, real, moved);   // no Dropbox: the files are on disk
    if (!keepSource) retarget(convId, moved);
    if (!keepSource) { try { await O.remove(from); Sandpie.events.emit('file:deleted', from); } catch (_) {} }
    setFolder(convId, { kind: 'pc', path: real }, { auto });
    try { if (O.refreshFileList) O.refreshFileList().catch(() => {}); } catch (_) {}
    repaintAll();
    return true;
  }
  // Auto folder (OPFS) → a cloud folder: upload every file there (a name already taken gets
  // " (from chat)"), drop the auto folder, bind the chat to the cloud folder.
  async function copyToCloud(from, cf, moved) {
    const O = Sandpie.opfs, p = cloudProvider();
    if (!p) throw new Error(cloudName() + ' is not connected');
    const files = await O.list(from).catch(() => []);
    if (!files.length) return 0;
    let have = new Set();
    try { have = new Set((await p.cloudList(cf.path, true, { team: !!cf.team }) || []).filter((e) => e.kind !== 'deleted').map((e) => String(e.path || '').toLowerCase())); } catch (_) {}
    let n = 0;
    for (const f of files) {
      let rel = f.slice(from.length).replace(/^\/+/, '');
      if (!rel) continue;
      let dest = cf.path + '/' + rel;
      if (have.has(dest.toLowerCase())) { const m = /^(.*?)(\.[^./]*)?$/.exec(dest); dest = (m[1] || dest) + ' (from chat)' + (m[2] || ''); }
      await p.cloudUpload(dest, new Uint8Array(await O.readBytes(f)), { team: !!cf.team });
      if (moved) moved.push([f, (cf.team ? 'cloud:team:' : 'cloud:home:') + dest]);
      n++;
    }
    return n;
  }
  async function moveToCloud(convId, from, cf, keepSource, auto) {
    const O = Sandpie.opfs;
    from = norm(from);
    const moved = [];
    await copyToCloud(from, cf, moved);
    if (!keepSource) retarget(convId, moved);
    if (!keepSource) { try { await O.remove(from); Sandpie.events.emit('file:deleted', from); } catch (_) {} }
    setFolder(convId, cf, { auto });
    try { if (O.refreshFileList) O.refreshFileList().catch(() => {}); } catch (_) {}
    repaintAll();
    return true;
  }
  function b64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  // Move the conversation's folder (every file under it) to `to`, rebind, keep the history with it.
  async function moveFolder(convId, from, to, keepSource, auto) {
    const O = Sandpie.opfs;
    from = norm(from); to = norm(to);
    if (!from || !to || from === to || !wsAllowed(to)) return false;
    const moved = [];
    const n = await copyWs(from, to, moved);
    if (!keepSource) retarget(convId, moved);
    if (!n) { try { await O.resolveDir(to.split('/'), { create: true }); } catch (_) {} }
    if (!keepSource) { try { await O.remove(from); Sandpie.events.emit('file:deleted', from); } catch (_) {} }
    // No Dropbox (local mode): the chat's files are in Documents\sandpie on this PC — move them there.
    const l = convId ? localFolders.get('' + convId) : null, d = D();
    // Under a running turn (keepSource) a write may still land in the old folder: the
    // turn-end sweep moves what is there.
    if (l && l.local && d && d.localMove) {
      if (!keepSource) { const r = await d.localMove(from, to); if (r && r.error) console.warn('[folders] moving the local folder failed:', r.error); }
      localFolders.set('' + convId, await toLocal(d, to));
    }
    setFolder(convId, { kind: 'ws', path: to }, { auto });
    try { if (O.refreshFileList) O.refreshFileList().catch(() => {}); } catch (_) {}
    repaintAll();
    return true;
  }
  // After a folder switch under a running turn: a tool call already in flight may still have
  // written into the old auto folder. Carry whatever is there into the chat's folder now.
  async function sweep(convId, from) {
    const O = Sandpie.opfs, f = folderFor(convId);
    from = norm(from);
    if (!from || !isAuto(from) || !f) return 0;
    // Local mode (no Dropbox): the old auto folder is on disk — move what is there.
    const l = convId ? localFolders.get('' + convId) : null, d = D();
    if (l && l.local && d && d.localMove && f.kind === 'ws' && f.path !== from) {
      const r = await d.localMove(from, f.path);
      if (r && r.error) console.warn('[folders] sweeping the local folder failed:', r.error);
    }
    // Local mode, moved into a PC folder: the files are on disk (localToPc), not in the app.
    let local = 0;
    if (f.kind === 'pc') { const lm = []; local = await localToPc(from, f.path, lm); retarget(convId, lm); }
    const files = await O.list(from).catch(() => []);
    if (!files.length) { try { await O.remove(from); } catch (_) {} if (local) { try { if (O.refreshFileList) O.refreshFileList().catch(() => {}); } catch (_) {} } return local; }
    const moved = [];
    const n = f.kind === 'pc' ? await copyToPc(from, f.path, moved) : f.kind === 'cloud' ? await copyToCloud(from, f, moved) : (f.path === from ? 0 : await copyWs(from, f.path, moved));
    retarget(convId, moved);
    if (f.kind === 'pc' || f.kind === 'cloud' || f.path !== from) { try { await O.remove(from); Sandpie.events.emit('file:deleted', from); } catch (_) {} }
    try { if (O.refreshFileList) O.refreshFileList().catch(() => {}); } catch (_) {}
    return n;
  }
  // Folders the titler may pick: exactly what the chip's selector offers — the approved PC
  // folders (desktop), the project list's workspace and cloud folders; never an auto folder.
  async function candidateFolders() {
    const out = [];
    const d = D();
    if (d) for (const r of d.roots()) out.push(r);
    await regLoad().catch(() => {});
    for (const e of homeProjects()) if (e.kind === 'ws' && !out.includes(e.path)) out.push(e.path);
    for (const e of cloudEntries()) if (!out.includes(e.path)) out.push(e.path);
    return out;
  }
  // The cloud folders the registry knows (only while the cloud is connected: they are unusable otherwise).
  function cloudEntries() { return cloudProvider() ? (reg || []).filter((e) => e.kind === 'cloud' && e.path) : []; }
  // Desktop app: a workspace or cloud folder lives in the user's Dropbox, so on this PC it
  // IS the Dropbox app's local copy — the chat works there like in a picked PC folder (shell,
  // file tools), one folder and nothing to keep in step. The chat still
  // stores its workspace/cloud folder: other devices and the browser see the same folder.
  // convId → { path } (the local folder) | { error } (why not), set by runConfig.
  const localFolders = new Map();
  async function resolveLocal(f) {
    const d = D(), p = cloudProvider();
    if (!d || !f || f.kind === 'pc') return null;
    // No Dropbox: a workspace folder is a real folder in Documents\sandpie on this PC.
    if (!p || p.id !== 'dropbox') return f.kind === 'ws' ? toLocal(d, f.path) : { error: 'this folder is in Dropbox, which is not connected here' };
    if (f.kind === 'cloud') return d.dropboxFolder(f.path, !!f.team);
    const wr = p.workingRoot ? cloudNorm(p.workingRoot()) : '';
    if (wr === '/') return { error: 'the workspace has no Dropbox folder yet' };
    return d.dropboxFolder(wr + '/' + norm(f.path), false);
  }
  // The workspace folder on this PC without Dropbox (desktop.js localFolder). Files an
  // earlier version kept for it in the in-app workspace are copied there once (never
  // overwriting a file on disk; the in-app copies stay), so nothing seems to vanish.
  const migrated = new Set();
  async function toLocal(d, wsPath) {
    const got = d.localFolder ? await d.localFolder(norm(wsPath)) : { error: 'this desktop app version has no local folders yet' };
    const l = got.path ? Object.assign({}, got, { local: true }) : got;
    if (!l.path || migrated.has(l.path)) return l;
    migrated.add(l.path);
    try {
      const base = norm(wsPath);
      const files = await Sandpie.opfs.list(base).catch(() => []);
      for (const full of files.slice(0, 2000)) {
        const rel = norm(full).slice(base.length + 1);
        if (!rel || await d.stat(rel, { root: l.path }).then(() => true, () => false)) continue;
        const bytes = await Sandpie.opfs.readBytes(full);
        let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        await d.writeFile(rel, btoa(bin), { root: l.path, encoding: 'base64', tool: 'upload', label: rel.split('/').pop() });
      }
    } catch (e) { console.warn('[folders] copying the in-app files to', l.path, 'failed:', e); }
    return l;
  }
  // → { desktop, folder, cloudFolder } for the worker's run config.
  async function runConfig(convId) {
    const f = folderForRun(convId);
    touchUsed(f);
    const d = D();
    const local = d ? await resolveLocal(f) : null;
    if (convId) { if (local) localFolders.set('' + convId, local); else localFolders.delete('' + convId); }
    if (local && local.path) return { desktop: d.runConfigFor(null, { local: local.path }), folder: null, cloudFolder: null };
    return {
      desktop: d ? d.runConfigFor(f && f.kind === 'pc' ? f.path : null, { noFolder: local && local.error }) : null,
      folder: f && f.kind === 'ws' ? f.path : null,
      // A cloud folder outside the workspace: the worker's file tools act on it in place.
      cloudFolder: f && f.kind === 'cloud' ? { path: f.path, team: !!f.team } : null,
    };
  }
  // The folder the tools act in, as runConfig last resolved it: a PC folder (picked, or the
  // local Dropbox copy of the chat's folder) → { kind:'pc', path }; else folderFor's.
  function runFolder(convId) {
    const l = convId ? localFolders.get('' + convId) : null;
    if (l && l.path) return { kind: 'pc', path: l.path };
    return folderFor(convId);
  }
  const noLocalReason = (convId) => { const l = convId ? localFolders.get('' + convId) : null; return (l && l.error) || null; };
  // Attachments go WITH the message and INTO the chat's folder. They are saved in the
  // workspace as soon as they are attached — often before the chat (and so its folder)
  // exists — so at send time, once the folder is bound (an auto folder at the first
  // message), each attached file is moved into it: the workspace folder, the PC folder /
  // local Dropbox copy (desktop), or the Dropbox folder. Each part then names where it
  // lives (path: a workspace path or a located key) and its path in the chat's folder
  // (folderPath), which is what the model is told. content: the message (string or parts).
  async function placeAttachments(convId, content) {
    if (!convId || !Array.isArray(content)) return content;
    const src = (p) => p.type === 'file' && p.file && p.file.path ? p.file.path : p.type === 'image_url' && p.image_url && /^opfs:\/\//.test(p.image_url.url) ? p.image_url.url.slice(7) : null;
    if (!content.some((p) => p && src(p) && !(window.opfs && opfs.located && opfs.located.is(src(p))))) return content;
    try { await runConfig(convId); } catch (_) {}   // binds the folder; resolves a local Dropbox copy
    const f = runFolder(convId);
    if (!f) return content;
    const d = D(), cp = cloudProvider();
    const relOf = (p, from) => norm(p.rel || (p.file && p.file.rel) || String(from).split('/').pop());
    const out = [];
    for (const p of content) {
      const from = p && src(p);
      if (!from || (opfs.located && opfs.located.is(from))) { out.push(p); continue; }
      let to = from, folderPath = null;
      try {
        if (f.kind === 'ws') {
          const base = norm(f.path), cur = norm(from);
          if (cur === base || cur.startsWith(base + '/')) folderPath = cur.slice(base.length + 1);
          else {
            folderPath = await freeName((r) => Sandpie.opfs.exists(base + '/' + r), relOf(p, from));
            to = base + '/' + folderPath;
            await Sandpie.opfs.write(to, await Sandpie.opfs.readBytes(cur));
            await Sandpie.opfs.remove(cur).catch(() => {});
          }
        } else if (f.kind === 'pc' && d) {
          const bytes = await Sandpie.opfs.readBytes(from);
          folderPath = await freeName((r) => d.stat(r, { root: f.path }).then(() => true, () => false), relOf(p, from));
          let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
          const w = await d.writeFile(folderPath, btoa(bin), { root: f.path, encoding: 'base64', tool: 'upload', label: folderPath.split('/').pop() });
          to = 'pc:' + deviceId() + ':' + ((w && w.path) || (String(f.path).replace(/[\\/]+$/, '') + '\\' + folderPath.split('/').join('\\')));
          await Sandpie.opfs.remove(from).catch(() => {});
        } else if (f.kind === 'cloud' && cp && cp.cloudUpload) {
          const bytes = await Sandpie.opfs.readBytes(from);
          const base = cloudNorm(f.path);
          folderPath = await freeName(async (r) => !!(cp.cloudStat && await cp.cloudStat(base + '/' + r, { team: !!f.team })), relOf(p, from));
          await cp.cloudUpload(base + '/' + folderPath, bytes, { team: !!f.team });
          to = cloudSpec({ team: !!f.team, path: base + '/' + folderPath });
          await Sandpie.opfs.remove(from).catch(() => {});
        }
      } catch (e) { console.warn('[folders] attachment not moved into the chat folder:', from, e); to = from; folderPath = null; }
      if (p.type === 'file') out.push({ ...p, file: { ...p.file, path: to, folderPath } });
      else out.push({ ...p, image_url: { ...p.image_url, url: 'opfs://' + to }, folderPath, name: p.name || String(from).split('/').pop() });
    }
    return out;
  }
  // rel, or "name-2.ext" (…) under the same folder when rel is taken.
  async function freeName(taken, rel) {
    if (!(await taken(rel))) return rel;
    const i = rel.lastIndexOf('/'), dir = i >= 0 ? rel.slice(0, i + 1) : '', nm = rel.slice(i + 1);
    const dot = nm.lastIndexOf('.'), b = dot > 0 ? nm.slice(0, dot) : nm, ext = dot > 0 ? nm.slice(dot) : '';
    for (let n = 2; n < 1000; n++) { const r = dir + b + '-' + n + ext; if (!(await taken(r))) return r; }
    return dir + b + '-' + Date.now() + ext;
  }
  // The chat works in a local Dropbox copy that already holds files: they reach the
  // in-browser copy only after Dropbox syncs them, so the titler must not move that folder.
  async function localHasFiles(convId) {
    const l = convId ? localFolders.get('' + convId) : null, d = D();
    if (!(l && l.path && d) || l.local) return false;   // local mode: moveFolder moves it on disk
    try { return (await d.list(l.path, { root: l.path })).entries.length > 0; } catch (_) { return true; }
  }

  // The chat's auto folder holds nothing yet — on disk in local mode, else in the workspace.
  async function autoEmpty(convId) {
    const f = folderFor(convId);
    if (!(f && f.kind === 'ws' && isAuto(f.path))) return false;
    const l = convId ? localFolders.get('' + convId) : null, d = D();
    if (l && l.local && l.path && d) { try { return (await d.list(l.path, { root: l.path })).entries.length === 0; } catch (_) { return false; } }
    return (await Sandpie.opfs.list(f.path).catch(() => [])).length === 0;
  }

  // (Auto v2 repo routing -- clone redirect, second-checkout refusal, promote on commit -- was
  // removed 2026-11-23: git runs exactly as the model writes it.)

  // ---------------- workspace folder browser ----------------
  // Folders at `path`: local OPFS ∪ what the cloud index knows (on-demand files).
  async function wsChildren(path) {
    const n = norm(path), out = new Map();
    try { for (const e of await Sandpie.opfs.listDir(n)) if (e.kind === 'directory') out.set(e.name.toLowerCase(), e.name); } catch (_) {}
    try {
      const sp = Sandpie.syncProvider && Sandpie.syncProvider();
      let idx = null;
      if (sp && sp.lsDir) idx = await sp.lsDir(n, { recursive: false });   // throws on failure: no index fallback
      if (idx) {
        const lead = n ? n + '/' : '';
        for (const k of Object.keys(idx)) {
          if (!k.startsWith(lead) || !idx[k] || idx[k].kind !== 'folder') continue;
          const nm = k.slice(lead.length);
          if (nm && !out.has(nm.toLowerCase())) out.set(nm.toLowerCase(), nm);
        }
      }
    } catch (_) {}
    return [...out.values()].filter((nm) => wsAllowed(n ? n + '/' + nm : nm) && (n || nm.toLowerCase() !== '.trash')).sort((a, b) => a.localeCompare(b));
  }
  // Modal: browse the workspace, pick a folder (or make one). → path | null
  function pickWsFolder() {
    return new Promise((resolve) => {
      let at = '';
      const back = document.createElement('div'); back.className = 'share-modal-back';
      back.innerHTML =
        '<div class="share-modal" data-chrome style="min-width:min(480px,92vw)">' +
          '<div class="share-modal-h">Choose a browser folder</div>' +
          '<div class="ws-crumbs" style="font-size:.75rem;opacity:.8;margin-bottom:.4rem;word-break:break-all"></div>' +
          '<div class="ws-browser" style="max-height:46vh;overflow:auto;border:1px solid var(--sp-border);border-radius:6px"></div>' +
          '<div class="share-modal-btns" style="margin-top:.6rem">' +
            '<button class="ghost" data-act="cancel">Cancel</button>' +
            '<button class="ghost" data-act="new">New folder here</button>' +
            '<button class="ghost share-primary" data-act="use">Use this folder</button>' +
          '</div>' +
          // Inline name field (window.prompt doesn't exist in the desktop app).
          '<div class="ws-new" style="display:none;gap:.4rem;margin-top:.5rem;align-items:center">' +
            '<input type="text" class="ws-new-name" placeholder="New folder name" style="flex:1;min-width:0;background:var(--sp-panel);color:var(--sp-text);border:1px solid var(--sp-border);border-radius:6px;padding:.35rem .5rem;font-size:.8rem">' +
            '<button class="ghost" data-act="create">Create</button>' +
          '</div>' +
          '<div class="share-modal-msg"></div>' +
        '</div>';
      document.body.appendChild(back);
      const crumbs = back.querySelector('.ws-crumbs'), list = back.querySelector('.ws-browser');
      const msg = back.querySelector('.share-modal-msg'), useBtn = back.querySelector('[data-act="use"]');
      const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey, true); resolve(v || null); };
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
      document.addEventListener('keydown', onKey, true);
      back.addEventListener('click', (e) => { if (e.target === back) close(null); });
      back.querySelector('[data-act="cancel"]').onclick = () => close(null);
      const row = (label, onClick, dim) => {
        const d = document.createElement('div');
        d.className = 'ws-row';
        d.style.cssText = 'padding:.4rem .6rem;cursor:pointer;border-bottom:1px solid var(--sp-border);display:flex;gap:.4rem;align-items:center' + (dim ? ';opacity:.55' : '');
        d.textContent = label;
        d.onmouseenter = () => { d.style.background = 'var(--sp-panel)'; };
        d.onmouseleave = () => { d.style.background = ''; };
        d.onclick = onClick;
        return d;
      };
      async function go(path) {
        at = norm(path);
        crumbs.textContent = 'Browser' + (at ? ' / ' + at.split('/').join(' / ') : '');
        useBtn.disabled = !wsAllowed(at);
        msg.textContent = '';
        list.replaceChildren();
        if (at) list.appendChild(row('‹ up', () => go(at.split('/').slice(0, -1).join('/'))));
        const kids = await wsChildren(at);
        for (const nm of kids) {
          const p = at ? at + '/' + nm : nm;
          const r = row('📁 ' + nm, () => go(p));
          r.dataset.path = p;
          list.appendChild(r);
        }
        if (!kids.length) list.appendChild(row('(no subfolders)', () => {}, true));
      }
      useBtn.onclick = () => { if (wsAllowed(at)) close(at); };
      const newRow = back.querySelector('.ws-new'), newName = back.querySelector('.ws-new-name');
      back.querySelector('[data-act="new"]').onclick = () => { newRow.style.display = 'flex'; newName.value = ''; newName.focus(); };
      newName.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); create(); } });
      back.querySelector('[data-act="create"]').onclick = () => create();
      const create = async () => {
        const nm = norm(newName.value.trim());
        if (!nm || nm.includes('/')) { msg.textContent = nm ? 'Use a single folder name.' : 'Type a name first.'; return; }
        const p = at ? at + '/' + nm : nm;
        if (!wsAllowed(p)) { msg.textContent = 'sandpie keeps its own data there — choose another place.'; return; }
        try { await Sandpie.opfs.resolveDir(p.split('/'), { create: true }); newRow.style.display = 'none'; await go(p); }
        catch (e) { msg.textContent = 'Could not create it: ' + ((e && e.message) || e); }
      };
      go('');
    });
  }

  // ---------------- folder chip (timer row, left of Files) ----------------
  let panelEl = null;
  function closePanel() {
    if (panelEl) { panelEl.remove(); panelEl = null; }
    document.querySelectorAll('.mt-folder .dock-hd.open').forEach((el) => el.classList.remove('open'));
  }
  // The chip's text and tooltip for a conversation (also the dock header's folder button).
  function labelFor(convId) {
    const f = folderFor(convId);
    const auto = f && f.kind === 'ws' && isAuto(f.path);
    const name = f ? (auto ? autoLabel() : baseName(f.path)) : autoLabel();
    const title = f && f.kind === 'cloud' ? 'Folder in ' + cloudName() + ': ' + f.path + (cloudProvider() ? '' : ' (not connected)')
      : f ? (f.kind === 'pc' ? 'Working folder on this PC: ' + f.path
                             : (auto ? 'This conversation works in its own folder, ' + f.path + '. Once it has a title it moves to a matching existing folder, if there is one; or pick one here.' : 'Browser folder: ' + f.path))
      : (autoV2() ? 'This conversation gets a folder of its own under auto/ at its first message; click to pick a project instead' : 'A folder of its own is created for this conversation at its first message (projects/chat-…); click to pick another');
    return { name, title };
  }
  // End of a turn: the chip shows "+N files" for FLASH_MS, then rotates back to the folder name.
  const FLASH_MS = 2500;
  const flashes = new Map();   // convId → { n, until }
  function flashChip(convId, n) {
    const id = '' + (convId || '');
    if (!n) return;
    flashes.set(id, { n, until: Date.now() + FLASH_MS });
    for (const hd of document.querySelectorAll('.msg-timer .mt-folder .dock-hd')) {
      const slot = hd.closest('.msg-timer');
      if ((slot && slot.dataset.convId || '') !== id) continue;
      const fl = hd.querySelector('.fl'); if (fl) fl.textContent = n === 1 ? '+1 file' : '+' + n + ' files';
      void hd.offsetWidth;   // start from the name, so the class change animates
      hd.classList.add('flash');
    }
    setTimeout(() => {
      const f = flashes.get(id); if (f && f.until > Date.now() + 50) return;   // a newer flash owns it
      flashes.delete(id);
      for (const hd of document.querySelectorAll('.msg-timer .mt-folder .dock-hd.flash')) { const slot = hd.closest('.msg-timer'); if ((slot && slot.dataset.convId || '') === id) { hd.classList.remove('flash'); const fl = hd.querySelector('.fl'); setTimeout(() => { if (fl && !hd.classList.contains('flash')) fl.textContent = ''; }, 450); } }
    }, FLASH_MS);
  }
  function paintFolderChip(slot, convId) {
    if (!slot) return;
    const old = slot.querySelector(':scope > .mt-folder');
    if (old) old.remove();
    convId = convId || slot.dataset.convId || '';
    const chip = document.createElement('span');
    chip.className = 'mt-folder';
    chip.style.cssText = 'margin-left:auto;display:inline-flex;';
    chip.innerHTML = '<span class="dock-hd"><span class="rot"><span class="nm"></span><span class="fl"></span></span></span>';
    const hd = chip.querySelector('.dock-hd');
    const lb = labelFor(convId);
    chip.querySelector('.nm').textContent = lb.name;
    hd.title = lb.title;
    const fx = flashes.get('' + convId);
    if (fx && fx.until > Date.now()) { chip.querySelector('.fl').textContent = fx.n === 1 ? '+1 file' : '+' + fx.n + ' files'; hd.classList.add('flash'); }
    if (window.SandpieDock && SandpieDock.isOpen(convId, slot.closest('#messages, #messagesSide'))) hd.classList.add('open');
    // The chip opens the dock (its header holds the folder ▾ that changes the folder).
    hd.addEventListener('click', (e) => { e.stopPropagation(); if (window.SandpieDock) SandpieDock.toggle(convId, slot); else togglePanel(hd, convId); });
    slot.appendChild(chip);
  }
  function repaintAll() {
    document.querySelectorAll('.msg-timer').forEach((slot) => paintFolderChip(slot, slot.dataset.convId || ''));
    // The open dock's header names the folder too (conversations.js stamps its conversation).
    document.querySelectorAll('.dk-folder[data-conv-id]').forEach((b) => {
      const l = labelFor(b.dataset.convId), nm = b.querySelector('.nm');
      if (nm && nm.textContent !== l.name) nm.textContent = l.name;
      b.title = l.title || '';
    });
    if (reg) regReconcile().then((changed) => { if (changed) paintHome(); }).catch(() => {});
    try { paintHome(); } catch (e) { console.warn('[folders] home cards:', e); }
  }
  function togglePanel(hd, convId) {
    if (panelEl) { closePanel(); return; }
    const current = folderFor(convId);
    const panel = document.createElement('div');
    panel.className = 'proj-panel mp-panel visible';
    panel.style.position = 'fixed';
    panel.style.maxWidth = '320px';
    // onForget: ✕ (drop the folder from the list; a PC folder is also forgotten by the desktop app).
    const item = (label, title, sel, onPick, onForget) => {
      const it = document.createElement('div');
      it.className = 'proj-item' + (sel ? ' sel' : '');
      it.title = title;
      it.innerHTML = '<span class="nm"></span>' + (onForget ? '<button class="proj-del" title="Remove from this list">✕</button>' : '');
      it.querySelector('.nm').textContent = label;
      it.addEventListener('click', (e) => {
        e.stopPropagation();
        if (onForget && e.target.closest('.proj-del')) { onForget(); return; }
        onPick();
      });
      return it;
    };
    const fill = () => {
      panel.innerHTML = '';
      const d = D();
      // Auto folder first: the chat works in a folder of its own (projects/chat-<id>), and new
      // chats start in theirs (the last-used folder is forgotten). Not a project.
      const autoCur = !current || (current.kind === 'ws' && isAuto(current.path));
      const au = item(autoLabel(), autoCur && current ? 'browser/' + current.path : 'New chats start in a folder of their own', autoCur, () => {
        try { localStorage.removeItem(LAST_KEY); } catch (_) {}
        if (!convId) { pending = null; closePanel(); repaintAll(); return; }
        const p = autoPath(convId);
        try { Sandpie.opfs.resolveDir(p.split('/'), { create: true }).catch(() => {}); } catch (_) {}
        choose({ kind: 'ws', path: p });
      });
      au.classList.add('ws', 'auto');
      panel.appendChild(au);
      // Then the project list itself — the same entries, in the same order, as the home cards.
      // Another PC's folder, or a cloud folder while the cloud is disconnected, is listed greyed.
      const list = homeProjects();
      // A chat in a workspace folder the list doesn't know (yet) still shows where it works.
      if (current && current.kind === 'ws' && !isAuto(current.path) && !list.find((e) => e.kind === 'ws' && e.path === current.path))
        list.push({ kind: 'ws', path: current.path, name: baseName(current.path) });
      for (const e of list) {
        const name = e.name || baseName(e.path);
        if (isRemote(e) || (e.kind === 'cloud' && !cloudProvider())) {
          const where = e.kind === 'cloud' ? cloudName() + ' is not connected' : 'On ' + ((e.device && e.device.name) || 'another computer');
          const it = item(name, where + ': ' + e.path, false, () => {}, async () => { await regForget(e); refill(); });
          it.classList.add('off');
          panel.appendChild(it);
          continue;
        }
        if (e.kind === 'pc') {
          const r = e.path;
          // ✕ forgets the folder: sandpie loses access to it (its files stay) and it leaves the list.
          panel.appendChild(item(name, r, !!(current && current.kind === 'pc' && d && d.same(current.path, r)),
            () => choose({ kind: 'pc', path: r }),
            async () => { await forgetPc(e); refill(); }));
        } else if (e.kind === 'ws') {
          const p = e.path;
          const it = item(name, 'browser/' + p, !!(current && current.kind === 'ws' && current.path === p),
            () => choose({ kind: 'ws', path: p }), () => { forgetRecent(p); refill(); });
          it.classList.add('ws');
          panel.appendChild(it);
        } else {
          const cf = { kind: 'cloud', path: e.path, team: !!e.team };
          const it = item(name, cloudName() + ': ' + e.path, !!(current && current.kind === 'cloud' && current.path.toLowerCase() === e.path.toLowerCase() && !!current.team === !!e.team),
            () => choose(cf), async () => { await regForget(cf); refill(); });
          it.classList.add('cloud');
          panel.appendChild(it);
        }
      }
      const add = (cls, label, run) => {
        const a = document.createElement('div');
        a.className = cls;
        a.innerHTML = '<span class="plus">＋</span> ' + esc(label);
        a.addEventListener('click', async (e) => { e.stopPropagation(); closePanel(); try { const f = await run(); if (f) choose(f); } catch (err) { console.warn('[folders] pick failed:', err); } });
        panel.appendChild(a);
      };
      // The pickers only resolve a path — register the project here, so a pick
      // becomes a card/sidebar group/selector item at once (same as homeNew).
      add('proj-add proj-add-ws', 'Browser folder…', async () => { const p = await pickWsFolder(); if (!p) return null; await regTouch({ kind: 'ws', path: p }).catch(() => {}); return { kind: 'ws', path: p }; });
      if (d) add('proj-add proj-add-pc', 'Folder on this PC…', async () => { const p = await d.pickFolder(); if (!p) return null; await regTouch({ kind: 'pc', path: p }).catch(() => {}); return { kind: 'pc', path: p }; });
      if (cloudProvider() && window.SandpieProjects && SandpieProjects.pickFolder) add('proj-add proj-add-cloud', cloudName() + ' folder…', pickCloudFolder);
    };
    const refill = () => { if (panelEl) { fill(); place(); } repaintAll(); };
    const choose = (f) => {
      // Auto v2: picking a project for a chat in its Auto folder MOVES it there (as a subfolder).
      if (autoV2() && convId && current && current.kind === 'ws' && isAuto(current.path) && !(f.kind === 'ws' && isAuto(f.path))) {
        const st = stream(convId);
        if (!(st && st.generating)) { closePanel(); moveIntoProject(convId, f, false).catch((e) => console.warn('[folders] move to project failed:', e)).then(() => repaintAll()); return; }
      }
      setFolder(convId, f); closePanel(); repaintAll(); try { if (typeof window._paintDockChip === 'function') { const pane = hd.closest && hd.closest('#messages, #messagesSide'); const sl = (pane || document).querySelector('.msg-timer-slot .msg-timer'); if (sl) window._paintDockChip(sl, (typeof convStreams !== 'undefined' && convStreams.get('' + convId)) || null); } } catch (_) {} };
    const r = hd.getBoundingClientRect();
    const place = () => {
      const pw = panel.offsetWidth, ph = panel.offsetHeight;
      const left = Math.max(8, Math.min(r.right - pw, window.innerWidth - pw - 8));
      let top = r.bottom + 4;
      if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 4);
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
    };
    fill();
    document.body.appendChild(panel);
    place();
    hd.classList.add('open');
    panelEl = panel;
    if (!reg) regLoad().then(() => { if (panelEl === panel) { fill(); place(); } }).catch(() => {});
  }
  // Pick any folder of the connected cloud (own space or a team folder). One inside the synced
  // workspace becomes a workspace folder (it is already local); anything else a cloud folder.
  async function pickCloudFolder() {
    const picked = await SandpieProjects.pickFolder();
    if (!picked || !picked.root) return null;
    const team = picked.ns === 'team';
    const abs = cloudNorm(picked.root);
    const p = cloudProvider();
    const wr = p && p.workingRoot ? cloudNorm(p.workingRoot()) : '';
    if (!team && wr && wr !== '/' && (abs.toLowerCase() === wr.toLowerCase() || abs.toLowerCase().startsWith(wr.toLowerCase() + '/'))) {
      const rel = abs.slice(wr.length).replace(/^\/+/, '');
      return rel && wsAllowed(rel) ? { kind: 'ws', path: rel } : null;
    }
    const f = { kind: 'cloud', path: abs, team };
    await regTouch(f);
    return f;
  }
  document.addEventListener('click', (e) => { if (panelEl && !panelEl.contains(e.target)) closePanel(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && panelEl) closePanel(); });
  // The desktop bridge answers info() asynchronously: repaint once its folders are known.
  if (window.SandpieDesktop && SandpieDesktop.ready) SandpieDesktop.ready.then(repaintAll).catch(() => {});

  // ---------------- home screen: the project cards ----------------
  // Under the greeting of an empty chat: the folders the chip's selector offers (approved PC
  // folders + recent workspace folders), as small cards sorted by last use, capped at HOME_MAX
  // with an "N more …" card that opens the chip's selector, and "+ new". With no project yet:
  // two placeholder cards ("Project 1", "Project 2") and "+ new". Click = set the chat's folder.
  const HOME_MAX = 6;
  // Registry entries, most recently used first. PC projects of this device must also be approved
  // here (their folder may have been removed); other devices' PC projects come along as remote.
  function homeProjects() {
    const d = D(), mine = new Set(d ? d.roots().map((r) => String(r).toLowerCase()) : []);
    return (reg || [])
      .filter((e) => e.kind === 'ws' ? wsAllowed(e.path) && !isAuto(e.path) : e.kind === 'cloud' ? true : (isRemote(e) || mine.has(String(e.path).toLowerCase())))
      .slice().sort((x, y) => String(x.created || '').localeCompare(String(y.created || '')));  // stable order (oldest first): sorting by lastUsed made the clicked card jump to the front on every selection
  }
  function ago(ms) {
    if (!ms) return '';
    const s = Math.max(0, (Date.now() - ms) / 1000);
    // m/h/d only (days from there on): language-agnostic, never translated.
    if (s < 60) return '<1m';
    if (s < 3600) return Math.round(s / 60) + 'm';
    if (s < 86400) return Math.round(s / 3600) + 'h';
    return Math.round(s / 86400) + 'd';
  }
  function homeConvId() { const slot = document.querySelector('#msgTimerMain .msg-timer'); return (slot && slot.dataset && slot.dataset.convId) || ''; }   // the main pane's bound chat, else none
  // "+ new": the workspace picker in a browser; on the desktop the chip's selector (both kinds).
  function homeNew() {
    const convId = homeConvId();   // resolved now, not when the card was painted
    if (D()) {
      const hd = document.querySelector('#msgTimerMain .mt-folder .dock-hd');
      if (hd) { togglePanel(hd, convId); return; }
      // Welcome screen (no chat opened yet): there is no dock chip to open the
      // selector from — fall back to the cloud picker directly. pickCloudFolder
      // registers the project (regTouch), so the card appears at once; the
      // folder binding lands on the chat when one starts (setFolder('') keeps
      // it as pending/last-used).
      pickCloudFolder().then((f) => { if (f) { setFolder(convId, f); repaintAll(); } }).catch((err) => console.warn('[folders] pick failed:', err));
      return;
    }
    pickWsFolder().then((p) => {
      if (!p) return;
      // Register the project NOW (the ws picker only resolves a path): without
      // this the welcome screen's pick never becomes a project/card.
      regTouch({ kind: 'ws', path: p }).catch(() => {});
      setFolder(convId, { kind: 'ws', path: p });
      repaintAll();
    }).catch((err) => console.warn('[folders] pick failed:', err));
  }
  function paintHome(list) {
    const hc = document.getElementById('homeCenter');
    if (!hc || !hc.isConnected) return;
    let row = hc.querySelector(':scope > .home-projects');
    const greet = hc.querySelector(':scope > .home-greeting');
    if (!row) { row = document.createElement('div'); row.className = 'home-projects'; if (greet && greet.nextSibling) hc.insertBefore(row, greet.nextSibling); else if (greet) hc.appendChild(row); else hc.insertBefore(row, hc.firstChild); }
    else if (greet && row.previousSibling !== greet) { hc.insertBefore(row, greet.nextSibling); }
    const convId = homeConvId();
    const cur = folderFor(convId);
    // The registry is read (and seeded) only once the page has finished loading: OPFS and the
    // sync layer are not to be touched during boot.
    if (!reg && !Array.isArray(list)) {
      if (document.readyState !== 'complete') { if (!paintHome._armed) { paintHome._armed = true; window.addEventListener('load', () => setTimeout(() => paintHome(), 300), { once: true }); } return; }
      if (!paintHome._loading) paintHome._loading = regLoad().then(() => regSeed()).then(() => regReconcile()).then(() => { paintHome._loading = null; paintHome(); }).catch((e) => { paintHome._loading = null; console.warn('[folders] registry:', e); });
      return;
    }
    const all = Array.isArray(list) ? list : homeProjects();
    // Idempotent: the home pane is under a MutationObserver (background.js) that repaints the
    // greeting — and so this — on every DOM change; rebuilding only when the content differs
    // keeps that from looping.
    const sig = JSON.stringify([!!D(), !!cloudProvider(), convId, cur, all.map((e) => [e.id || e.path, e.kind, e.lastUsed || '', e.name || '', e.device && e.device.id])]);
    if (row.dataset.sig === sig) return;
    row.dataset.sig = sig;
    row.innerHTML = '';
    const card = (cls, name, fact, when, onClick, title, entry) => {
      const c = document.createElement('div');
      c.className = 'hp-card' + (cls ? ' ' + cls : '');
      c.innerHTML = '<div class="nm"></div><div class="ft"><span class="k"></span><span class="t"></span></div><button class="hp-gear" hidden title="Remove from the list" aria-label="Remove from the list">✕</button>';
      c.querySelector('.nm').textContent = name;
      c.querySelector('.k').textContent = fact || '';
      c.querySelector('.t').textContent = when || '';
      if (title) c.title = title;
      c.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
      // Hover \u2715 (top-right): remove the folder from the list (a PC folder is also forgotten
      // by the desktop app; its files stay where they are).
      const g = c.querySelector('.hp-gear');
      if (entry && cls !== 'remote' && cls !== 'ph' && cls !== 'new' && cls !== 'more' && cls !== 'auto') g.hidden = false;
      g.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (cls === 'ph' || cls === 'new' || cls === 'more' || cls === 'auto' || !entry) return;
        const f = { kind: entry.kind, path: entry.path, id: entry.id, team: !!entry.team };
        try { if (f.kind === 'ws') forgetRecent(f.path); else if (f.kind === 'pc') await forgetPc(f); else await regForget(f); } catch (err) { console.warn('[folders] card remove failed:', err); }
        try { paintHome(); } catch (_) {}
      });
      row.appendChild(c);
      return c;
    };
    const d = D();
    if (!all.length) {
      card('ph', 'Project 1', '', '', homeNew, 'Set up a project: a folder this chat works in');
      card('ph', 'Project 2', '', '', homeNew, 'Set up a project: a folder this chat works in');
    } else {
      for (const e of all.slice(0, HOME_MAX)) {
        const f = { kind: e.kind, path: e.path }, when = ago(Date.parse(e.lastUsed || '') || 0);
        if (e.kind === 'cloud' && !cloudProvider()) { card('remote', e.name || baseName(e.path), cloudName().toLowerCase(), when, () => {}, cloudName() + ' is not connected: ' + e.path); continue; }
        if (isRemote(e)) { card('remote', e.name || baseName(e.path), 'on ' + ((e.device && e.device.name) || 'another PC'), when, () => {}, 'This project is on ' + ((e.device && e.device.name) || 'another computer') + ': ' + e.path); continue; }
        if (e.kind === 'cloud') f.team = !!e.team;
        const sel = !!(cur && cur.kind === f.kind && (f.kind === 'pc' ? (d && d.same(cur.path, f.path)) : cur.path === f.path));
        card(sel ? 'sel' : '', e.name || baseName(f.path), f.kind === 'pc' ? 'pc' : f.kind === 'cloud' ? cloudName().toLowerCase() : 'browser', when,
          () => { setFolder(homeConvId(), f); repaintAll(); }, f.kind === 'pc' ? f.path : f.kind === 'cloud' ? cloudName() + ': ' + f.path : 'browser/' + f.path, e);
      }
      if (all.length > HOME_MAX) card('more', (all.length - HOME_MAX) + ' more …', '', '', () => { const hd = document.querySelector('#msgTimerMain .mt-folder .dock-hd'); if (hd) togglePanel(hd, homeConvId()); }, 'All projects');
    }
    // The auto folder back as a home card (removed in e46b45b without the user's
    // consent): first card, selected when the chat works in its auto folder.
    const autoCur = !cur || (cur.kind === 'ws' && isAuto(cur.path));
    card(autoCur ? 'sel auto' : 'auto', autoLabel(), 'browser', '',
      () => { try { localStorage.removeItem(LAST_KEY); } catch (_) {} const cid = homeConvId(); if (!cid) { pending = null; repaintAll(); return; } const p = autoPath(cid); try { Sandpie.opfs.resolveDir(p.split('/'), { create: true }).catch(() => {}); } catch (_) {} setFolder(cid, { kind: 'ws', path: p }); repaintAll(); },
      cur && autoCur ? 'browser/' + cur.path : 'New chats start in a folder of their own');
    card('new', '+ new', '', '', homeNew, 'New project: a folder this chat works in');
  }
  // ---------------- one-time repair (bug fixed in 13ca73cb, 2026-10-20/21) ----------------
  // A chat opened cold lost its folder and its next message bound a NEW auto folder over it
  // (meta.folder = projects/chat-<id>). Its files were never moved. Evidence of where it was:
  // 1. the old folder-history journals (sandpie/history/ws/<folder with / as __>.jsonl,
  //    entry.conv), newest entry outside an auto folder wins. Nothing writes them any more;
  //    purgeHistory deletes them once this repair has run;
  // 2. else the chat's own meta.filesTouched: the newest touched file inside a known project
  //    (registry/recent workspace folder). Boot pruned sandpie/history until this commit, so
  //    on most devices the journals of that window are gone and only this one is left.
  // Rebind only a chat whose meta.folder is its own auto folder, that auto folder has no
  // files, and the evidence folder still exists.
  const REPAIR_KEY = 'sandpie-folder-repair-13ca73cb';
  async function repairLostFolders() {
    const O = Sandpie.opfs, CONV = 'sandpie/config/chats', HIST = 'sandpie/history/ws';   // CONV: where active chats' metas are (conversations.js metaPath)
    const dirExists = async (p) => { try { await O.resolveDir(p.split('/')); return true; } catch (_) { return false; } };
    const seen = new Map();   // convId → { folder, ts } (newest journal entry outside an auto folder)
    let journals = [];
    try { journals = await O.listDir(HIST); } catch (_) {}
    for (const j of journals) {
      if (j.kind !== 'file' || !j.name.endsWith('.jsonl') || j.name === '_workspace.jsonl') continue;
      const folder = norm(j.name.slice(0, -6).replace(/__/g, '/'));
      if (!wsAllowed(folder) || isAuto(folder)) continue;
      let text = '';
      try { text = await O.read(HIST + '/' + j.name); } catch (_) { continue; }
      for (const line of String(text || '').split('\n')) {
        let e; try { e = JSON.parse(line); } catch (_) { continue; }
        if (!e || !e.conv) continue;
        const ts = +e.tsEnd || +e.ts || 0, prev = seen.get('' + e.conv);
        if (!prev || ts > prev.ts) seen.set('' + e.conv, { folder, ts });
      }
    }
    await regLoad().catch(() => {});
    const projects = [...new Set((reg || []).filter((e) => e.kind === 'ws').map((e) => norm(e.path)).concat(recent().map(norm)))]
      .filter((f) => wsAllowed(f) && !isAuto(f)).sort((x, y) => y.length - x.length);   // longest (innermost) first
    const fromTouched = (meta) => {
      const ft = (Array.isArray(meta.filesTouched) ? meta.filesTouched : []).filter((f) => f && typeof f.path === 'string').sort((x, y) => (y.ts || 0) - (x.ts || 0));
      for (const f of ft) { const rel = norm(String(f.path).replace(/^\/*files\//, '')); const hit = projects.find((pr) => rel.startsWith(pr + '/')); if (hit) return { folder: hit, via: 'filesTouched' }; }
      return null;
    };
    const fixed = [];
    fixed.skipped = [];   // damaged-looking chats left alone, and why
    let metas = [];
    try { metas = await O.listDir(CONV); } catch (_) {}
    for (const m of metas) {
      if (m.kind !== 'file' || !m.name.endsWith('.meta.json')) continue;
      const id = m.name.slice(0, -'.meta.json'.length), auto = autoPath(id);
      const p = CONV + '/' + m.name;
      let meta; try { meta = JSON.parse(await O.read(p)); } catch (_) { continue; }
      if (!meta || meta.folder !== auto || pcMap()[id]) continue;
      const ev = seen.has(id) ? { folder: seen.get(id).folder, via: 'journal' } : fromTouched(meta);
      if (!ev) continue;
      if (await autoHasFiles(auto)) { fixed.skipped.push({ conv: id, why: 'auto folder has files' }); continue; }
      if (!(await dirExists(ev.folder))) { fixed.skipped.push({ conv: id, why: ev.folder + ' is gone' }); continue; }
      meta.folder = ev.folder;
      await O.write(p, JSON.stringify(meta));
      try { Sandpie.events.emit('file:changed', p); } catch (_) {}
      // A chat already in memory: rebind its stream too (setFolder saves it when it has messages).
      if (stream(id)) setFolder(id, { kind: 'ws', path: ev.folder }, { auto: true });
      if (await dirExists(auto)) { try { await O.remove(auto); Sandpie.events.emit('file:deleted', auto); } catch (_) {} }
      fixed.push({ conv: id, from: auto, to: ev.folder, via: ev.via });
    }
    return fixed;
  }
  // ---------------- one-time cleanup: the removed folder history ----------------
  // The folder history (ws-history.js, removed) kept one journal per folder in the workspace,
  // synced like the rest of sandpie/: sandpie/history/ws/*.jsonl (workspace folders) and
  // sandpie/history/cloud/*.jsonl (cloud folders). Nothing reads or writes them now, so they
  // are deleted: locally, and through the sync provider's delete (file:deleted) from the cloud,
  // also where they are only in the cloud (on-demand workspace). Best effort and silent; safe to
  // run again. The flag is set only when the cloud was connected (both copies handed over).
  const PURGE_KEY = 'sandpie-history-purged-v1';
  const HISTORY_DIRS = ['sandpie/history/ws', 'sandpie/history/cloud'];
  async function purgeHistory() {
    try { if (localStorage.getItem(PURGE_KEY)) return; } catch (_) { return; }
    const O = Sandpie.opfs;
    for (const dir of HISTORY_DIRS) {
      try { await O.remove(dir); } catch (_) {}   // absent locally: fine
      try { Sandpie.events.emit('file:deleted', dir); } catch (_) {}   // the cloud copy (a no-op when it never synced)
    }
    // sandpie/history itself, when nothing else is left in it.
    try { const rest = await O.listDir('sandpie/history'); if (!rest || !rest.length) await O.remove('sandpie/history'); } catch (_) {}
    // Without the cloud connected only the local copies went: run again at a later boot.
    if (cloudProvider()) { try { localStorage.setItem(PURGE_KEY, new Date().toISOString()); } catch (_) {} }
  }
  // After load; with the cloud connected, after its first pull (the cloud index then knows the
  // journals that exist only in the cloud).
  function schedulePurge() {
    try { if (localStorage.getItem(PURGE_KEY)) return; } catch (_) { return; }
    let ran = false, synced = false;
    try { Sandpie.events.on('sync:done', () => { synced = true; }); } catch (_) {}
    const run = () => { if (ran) return; ran = true; purgeHistory().catch(() => {}); };
    const start = () => setTimeout(() => {
      if (!cloudProvider() || synced) return run();
      Sandpie.events.on('sync:done', () => setTimeout(run, 500));
      setTimeout(run, 60000);
    }, 2000);
    if (document.readyState === 'complete') start(); else window.addEventListener('load', start, { once: true });
  }
  function scheduleRepair() {
    try { if (localStorage.getItem(REPAIR_KEY)) { schedulePurge(); return; } } catch (_) { return; }
    let ran = false, synced = false;
    try { Sandpie.events.on('sync:done', () => { synced = true; }); } catch (_) {}
    const run = () => {
      if (ran) return; ran = true;
      repairLostFolders().then((fixed) => {
        try { localStorage.setItem(REPAIR_KEY, new Date().toISOString()); } catch (_) {}
        if (fixed.length) { console.log('[folders] repaired ' + fixed.length + ' chat folder binding(s):', fixed); repaintAll(); }
        else console.log('[folders] folder repair: nothing to fix' + (fixed.skipped && fixed.skipped.length ? ' (left alone: ' + JSON.stringify(fixed.skipped) + ')' : ''));
        purgeHistory().catch(() => {});   // the repair read the journals: they can go now
      }).catch((e) => { ran = false; console.warn('[folders] folder repair failed:', e); });
    };
    // After load; with the cloud connected, after its first pull too (a fresh device has no metas before it).
    const start = () => setTimeout(() => {
      if (!cloudProvider() || synced) return run();
      Sandpie.events.on('sync:done', () => setTimeout(run, 500));
      setTimeout(run, 60000);
    }, 2000);
    if (document.readyState === 'complete') start(); else window.addEventListener('load', start, { once: true });
  }
  scheduleRepair();

  // Eager seed for a brand-new chat: bind the cached last-used folder NOW (if it is
  // still valid on this device) so the mt-folder chip and the home picker SHOW it
  // before the first message — not only at send time (folderForRun re-checks anyway).
  function seedLast(convId) {
    if (!convId || folderFor(convId)) return;
    const last = valid(readJson(LAST_KEY, null));
    if (last) setFolder(convId, last);
  }
  // Warm-up preview (conversations.js prompt-cache warm-up for a chat not created yet):
  // the folder the chat WILL work in once its first send binds one (folderForRun), found
  // without binding or creating it. Only its KIND has to be right: the worker's cache
  // layout replaces the folder path itself with generic text before any request.
  // On the desktop a workspace/cloud folder is worked in through its copy on this PC
  // (runConfig): an auto folder does not exist yet, so its PARENT is resolved instead.
  const previews = new Map();   // convId -> { folder, noLocal }
  async function previewRunFolder(convId) {
    if (!convId) return null;
    if (folderFor(convId)) { previews.delete('' + convId); return null; }   // already bound: the real one applies
    const f = valid(pending) || valid(readJson(LAST_KEY, null)) || { kind: 'ws', path: autoPath(convId) };
    let pv = { folder: f, noLocal: null };
    const d = D();
    if (d && f.kind !== 'pc') {
      try {
        const auto = f.kind === 'ws' && isAuto(f.path);
        const segs = norm(f.path).split('/');
        const probe = auto ? { kind: 'ws', path: segs.slice(0, -1).join('/') } : f;
        const l = probe.path ? await resolveLocal(probe) : null;
        if (l && l.path) pv = { folder: { kind: 'pc', path: auto ? l.path + '\\' + segs[segs.length - 1] : l.path }, noLocal: null };
        else if (l && l.error) pv = { folder: f, noLocal: l.error };
      } catch (_) {}
    }
    previews.set('' + convId, pv);
    return pv;
  }
  const previewFor = (convId) => (convId && previews.get('' + convId)) || null;
  window.SandpieFolders = {
    previewRunFolder, previewFor,
    isMine,
    folderFor,
    seedLast,
    repairLostFolders,
    folderForRun,
    isAuto, autoV2, renameAuto, moveIntoProject, applyTitlerFolder, candidateFolders, moveFolder, sweep, regLoad, regTouch,
    regReload: () => { reg = null; return regLoad(); },
    setFolder,
    runConfig,
    runFolder,
    noLocalReason,
    localHasFiles,
    autoEmpty,
    placeAttachments,
    paintFolderChip,
    pickCloudFolder, cloudSpec, parseField, labelFor, flashChip, openPicker: (anchor, convId) => togglePanel(anchor, convId), paintHome, homeProjects, registry: () => (reg || []).slice(), deviceId, REG_PATH,
    projectsReady: () => !!reg, convProjectKey, pcFolderOf, adopt,
    repaintAll,
    pickWsFolder,
    wsAllowed,
  };
})();
