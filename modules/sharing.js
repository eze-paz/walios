// sharing.js — team artifact sync.
//
//   LAZY. Nothing here watches the team root, and nothing lists inside an app.
//   When the Apps panel opens (refreshHub) the hub is listed TWO LEVELS deep, one
//   level per call: the team root (e.g. IA/) gives the DEPARTMENTS, each department
//   gives its APP folders. Apps can hold GBs and thousands of files; none of that is
//   listed or read for the panel. The result is kept on this device until the next
//   open. An app that is OPEN watches its own folder (package-sync.js: one listing
//   and one longpoll on that folder's cursor) — no page lists or longpolls the root.
//
//   Per app folder:
//     • new to this device (or moved department) → its manifest .sandpie.json
//       (pin/title/owner/icon/tint) is downloaded — the only file read — and the app
//       is recorded (per-device state, localStorage). A skill (pin SKILL.md) also
//       has its frontmatter read, for the skills list. A legacy folder without a
//       manifest has its top level listed once to find its main file.
//     • already known → nothing is read. Its title/icon/owner stay as recorded until
//       the app is opened: package-sync.js then lists the app's folder (its file
//       list) and re-reads the manifest if its revision moved.
//     • gone from the listing → the local copy and its pins are removed.
//   Files come down the first time something reads them (hydrate(), reached through
//   the sync provider hydrateRel — the service worker, file viewer and worker tools
//   all go through it); a clean local copy unused for a day is fetched again.
//   The icon is written into the manifest at publish, or back-filled into it the
//   first time someone opens an app whose manifest has none.
//
// Department sharing is the ONLY mode. A 1:1 variant (a per-recipient folder
// restricted with sharing/share_folder + access_inheritance no_inherit) was built
// and removed: the cloud answered 409 no_permission because this team does not let
// members create shared folders inside a team folder, so the folder could never be
// restricted to one person. Reviving it needs that team policy changed first —
// otherwise the delivery is readable by everyone with access to the team root,
// which is not what "send to one person" should mean.
//
// Per-device state (localStorage, never a file): for each installed artifact the
// department it came from, the rev of each file we hold, and any local edit still
// waiting to be pushed. `.sandpie.json` on the hub carries {pin,title} — which
// file is the MAIN one — and is parsed into that state, never written to disk.
(function () {
  'use strict';
  const INSTALL_ROOT = 'sandpie/shared-installed';
  // localStorage: { [id]: {team,title,pin,owner,kind,hub,sizes,revs,dirty,metaRev,skill,thumb} }
  //   hub   {rel: rev}  every file the hub holds (the package's file list)
  //   sizes {rel: bytes}
  //   revs  {rel: rev}  the hub rev each LOCAL copy came from (only files on disk)
  //   skill {rev, head} SKILL.md frontmatter, for the skills list
  //   thumb {rel, rev, tint, src} the main file's icon, for the home grid
  const PKG_STATE_KEY = 'sandpie-pkg-state';
  const ID_OVERRIDE_KEY = 'sandpie-share-identity';
  const META = '.sandpie.json';                  // hub metadata: {pin,title,owner}
  // Default owner stamped onto legacy shares that predate the owner field (their
  // real sharer is unrecorded). Set to the admin who originally shared them so they
  // can manage/delete them from the sharing settings. New shares record the actual
  // sharer via me().user, not this.
  const DEFAULT_OWNER = 'aezequiel@gasn2.com';
  // Files that live on the hub but are never installed: leftovers from older
  // builds, and dotfiles generally. Excluded from install, from publish uploads
  // and from the "delete local strays" pass.
  //
  // META is deliberately NOT skipped: it installs like any other file, so a wrong
  // pin or title is fixed by editing that one file and the existing write-back
  // path publishes it (wbPush refuses to push it unless it still parses as JSON).
  // Republishing the whole artifact to correct one field would mint a new rev for
  // every file, which every other member then re-downloads for nothing.
  const SKIP = (rel) => rel === 'package.json' || rel === 'manifest.json' || (rel !== META && /(^|\/)\./.test(rel));
  const parseMeta = (bytes) => {
    const out = { pin: null, title: null, owner: null, icon: null, tint: null };
    if (!bytes) return out;
    try {
      const j = JSON.parse(new TextDecoder().decode(bytes));
      if (j && typeof j.pin === 'string') out.pin = j.pin;
      if (j && typeof j.title === 'string') out.title = j.title;
      // owner: the identifier/email of the teammate who shared this artifact. Only
      // present on artifacts published after this field was added; legacy shares
      // (and retroactively-synthesized META) carry no owner.
      if (j && typeof j.owner === 'string') out.owner = j.owner;
      // icon: the app's icon as a data: URL, tint: its theme colour — what the Apps
      // panel draws, so it never reads the app's HTML or image files for a tile.
      if (j && typeof j.icon === 'string' && /^data:image\//i.test(j.icon)) out.icon = j.icon;
      if (j && typeof j.tint === 'string') out.tint = j.tint;
    } catch (_) {}
    return out;
  };

  const O = () => window.opfs;
  const prov = () => { try { return window.Sandpie && Sandpie.syncProvider && Sandpie.syncProvider(); } catch (_) { return null; } };
  const cloudOn = () => { const p = prov(); return !!(p && p.cloudConnected && p.cloudConnected()); };
  // Underscores survive: skill names allow them (context.js NAME_RE), and folding
  // them to '-' minted a hub artifact whose name no longer matched the source
  // skill (web_search → web-search), so the two could never reconcile.
  const slug = (s) => String(s || '').toLowerCase().replace(/\.[^.]+$/, '').replace(/[^a-z0-9_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'pkg';
  // '-'/'_' folded name equality — legacy hub artifacts still carry the slugged
  // name, so web-search (hub) must match web_search (local).
  const foldName = (s) => String(s || '').toLowerCase().replace(/_/g, '-');
  const norm = (p) => String(p == null ? '' : p).replace(/^\/+/, '').replace(/\/+$/, '');

  // A SKILL.md is never shared as a bare file called "SKILL.md": the shareable
  // unit is the SKILL — its folder. Retarget the share to the parent folder so
  // the artifact is named after the skill, and the installed copy keeps the
  // skills/<name>/SKILL.md shape that context.js discovery expects.
  const isSkillFile = (p) => /(^|\/)SKILL\.md$/i.test(p);
  // One policy for the share picker and hub cleanup. HTML apps may contain any
  // number of pages and supporting assets; one eligible main file qualifies them.
  const isShareMainFile = (p) => !SKIP(p) && (isSkillFile(p) || /\.html?$/i.test(p));
  function skillTarget(src) {
    if (!isSkillFile(src)) return src;
    const cut = src.lastIndexOf('/');
    return cut > 0 ? src.slice(0, cut) : src;   // SKILL.md at the root: nothing to retarget to
  }
  // The skill's name: frontmatter `name:` when it parses, else null. The caller
  // falls back to the folder name, so the shared id matches the frontmatter when
  // the two agree (context.js flags them when they don't).
  async function skillFmName(dirPath) {
    try {
      let bytes = null;
      try { bytes = await O().readBytes(dirPath + '/SKILL.md'); } catch (_) {}
      if (!bytes) { const p = prov(); if (p && p.hydrate && await p.hydrate(dirPath + '/SKILL.md')) bytes = await O().readBytes(dirPath + '/SKILL.md'); }   // on-demand copy
      if (!bytes) return null;
      const fm = window.SandpieContext && SandpieContext.parseFrontmatter && SandpieContext.parseFrontmatter(new TextDecoder().decode(bytes));
      const n = fm && fm.name && String(fm.name).trim();
      return n || null;
    } catch (_) { return null; }
  }

  /* ── identity ─────────────────────────────────────────────────────────── */
  function me() {
    try { const o = JSON.parse(localStorage.getItem(ID_OVERRIDE_KEY) || 'null'); if (o && o.user) return { user: String(o.user), teams: Array.isArray(o.teams) ? o.teams : [] }; } catch (_) {}
    let teams = [];
    try { const u = window.SandpieAccount && SandpieAccount.current && SandpieAccount.current(); if (u && Array.isArray(u.teams)) teams = u.teams; } catch (_) {}
    try { const p = prov(); const e = p && p.accountEmail && p.accountEmail(); if (e) return { user: String(e), teams }; } catch (_) {}
    try { const u = window.SandpieAccount && SandpieAccount.current && SandpieAccount.current(); if (u && (u.email || u.name)) return { user: String(u.email || u.name), teams }; } catch (_) {}
    return { user: 'me@local', teams };
  }
  function setIdentity(id) { if (id) localStorage.setItem(ID_OVERRIDE_KEY, JSON.stringify(id)); else localStorage.removeItem(ID_OVERRIDE_KEY); fire(); }

  /* ── per-device state ─────────────────────────────────────────────────── */
  function pkgState() { try { return JSON.parse(localStorage.getItem(PKG_STATE_KEY) || '{}'); } catch (_) { return {}; } }
  function setPkgState(s) { try { localStorage.setItem(PKG_STATE_KEY, JSON.stringify(s)); } catch (_) {} }
  function stateOf(id) { const st = pkgState(); return st[id] || null; }
  function saveState(id, mk) { const st = pkgState(); st[id] = mk; setPkgState(st); }
  // WHAT EXISTS is decided by the hub listing alone. The state above is per-device
  // bookkeeping (revs, sizes, icons) and may hold apps the hub has long dropped: a
  // window whose hub pass kept failing listed ~30 deleted apps to the shell for months.
  // _live = the ids of the last successful hub listing ON THIS DEVICE (kept in
  // localStorage, since the hub is only listed when the Apps panel opens); null until
  // there is one, and then nothing is listed at all — no listing, no apps.
  const LIVE_KEY = 'sandpie-share-live';
  let _live = (() => { try { const j = JSON.parse(localStorage.getItem(LIVE_KEY) || 'null'); return j && Array.isArray(j.ids) ? new Set(j.ids) : null; } catch (_) { return null; } })();
  const saveLive = () => { try { if (_live) localStorage.setItem(LIVE_KEY, JSON.stringify({ ids: [..._live] })); else localStorage.removeItem(LIVE_KEY); } catch (_) {} };
  const isLive = (id) => !!(_live && _live.has(id));

  /* ── hub paths ────────────────────────────────────────────────────────── */
  function teamRoot() { const p = prov(); return (cloudOn() && p.cloudParent && p.cloudParent()) || ''; }
  function deptRoot(dept) { const r = teamRoot(); return r ? r + '/' + norm(dept) : ''; }
  const hubPath = (dept, id, rel) => deptRoot(dept) + '/' + id + (rel ? '/' + rel : '');
  async function teams() {
    const p = prov();
    if (!(cloudOn() && p && p.listTeamFolders)) return [];
    try { return (await p.listTeamFolders()) || []; } catch (_) { return []; }
  }
  const hubDownload = (abs) => prov().cloudDownload(abs, { team: true });
  // Absolute cloud path of a workspace-relative one (mirrors dropbox.js relToCloud:
  // workingRoot + '/' + rel). Used by publish()'s last-resort cloud read.
  const relToCloudPath = (rel) => { const p = prov(); return ((p && p.workingRoot) ? p.workingRoot().replace(/\/+$/, '') : '') + '/' + String(rel).replace(/^\/+/, ''); };
  const hubUpload = (abs, bytes, ifRev) => prov().cloudUpload(abs, bytes, { team: true }, ifRev);

  /* ── the listing: departments and app folders, one level each ─────────── */
  // The direct child folders of `abs` (list_folder, recursive:false). Tolerant of a
  // provider that answers deeper: a child is an entry of kind folder right under
  // `abs`, or the first segment of a deeper path. Dot-folders are skipped.
  async function childFolders(abs) {
    const entries = await prov().cloudList(abs, false, { team: true });
    const pre = String(abs).replace(/^\/+/, '').replace(/\/+$/, '').toLowerCase() + '/';
    const out = new Map();
    for (const e of entries || []) {
      const full = String(e.path || '').replace(/^\/+/, '');
      if (!full.toLowerCase().startsWith(pre)) continue;
      const rest = full.slice(pre.length), seg = rest.split('/')[0];
      if (!seg || seg.startsWith('.')) continue;
      if (rest.includes('/') || e.kind === 'folder') out.set(seg.toLowerCase(), seg);
    }
    return [...out.values()];
  }
  // → { ok, arts: { [id]: { id, dept } } }. ok=false: a listing failed or the hub is
  // empty — callers must NOT delete anything on that basis (an unreachable root must
  // never wipe installed apps). listed=true with ok=false: read, and it holds nothing.
  async function hubFolders() {
    const p = prov(), root = teamRoot();
    if (!cloudOn() || !root || !p || !p.cloudList) return { ok: false, arts: {} };
    let depts;
    try { depts = await childFolders(root); }
    catch (e) { console.warn('[sharing] hub listing failed:', (e && e.message) || e); return { ok: false, arts: {} }; }
    let ok = true;
    const per = await Promise.all(depts.map(async (dept) => {
      try { return { dept, ids: await childFolders(root + '/' + dept) }; }
      catch (e) { ok = false; console.warn('[sharing] listing of department "' + dept + '" failed:', (e && e.message) || e); return { dept, ids: [] }; }
    }));
    // One local folder per app id: the same name in two departments resolves to the
    // alphabetically-first department, the same on every device.
    per.sort((a, b) => (a.dept < b.dept ? -1 : a.dept > b.dept ? 1 : 0));
    const arts = {};
    for (const { dept, ids } of per) for (const id of ids) {
      if (id === 'shared-hub' || id === 'shared-incoming') continue;   // legacy containers
      if (arts[id]) { console.warn('[sharing] "' + id + '" exists in both "' + arts[id].dept + '" and "' + dept + '" — using "' + arts[id].dept + '". Delete one hub folder to resolve.'); continue; }
      arts[id] = { id, dept };
    }
    if (!Object.keys(arts).length) return { ok: false, listed: ok, arts };
    return { ok, arts };
  }

  /* ── record one app folder: its manifest, nothing else ────────────────── */
  const _metaRepairTried = new Set();   // ids we've attempted a retroactive META upload for this session
  const dbxContentHash = async (bytes) => {          // sha256 over each 4 MiB block's sha256
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const B = 4 * 1024 * 1024, parts = [];
    for (let o = 0; o < u8.byteLength; o += B) parts.push(new Uint8Array(await crypto.subtle.digest('SHA-256', u8.subarray(o, Math.min(o + B, u8.byteLength)))));
    const cat = new Uint8Array(parts.length * 32);
    for (let i = 0; i < parts.length; i++) cat.set(parts[i], i * 32);
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', cat))].map(b => b.toString(16).padStart(2, '0')).join('');
  };
  // A SKILL.md's frontmatter block ('---…---') from its bytes, or ''.
  const skillHead = (bytes) => {
    if (!bytes) return '';
    const m = /^﻿?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(new TextDecoder().decode(bytes));
    return m ? m[0] : '';
  };
  // The main file of a folder without a manifest: its top level, listed once.
  async function topLevelMain(a) {
    let entries = [];
    try { entries = await prov().cloudList(hubPath(a.dept, a.id, ''), false, { team: true }); } catch (_) { return null; }
    const pre = hubPath(a.dept, a.id, '').replace(/^\/+/, '').replace(/\/+$/, '').toLowerCase() + '/';
    const names = (entries || []).filter((e) => e.kind === 'file').map((e) => String(e.path || '').replace(/^\/+/, ''))
      .filter((f) => f.toLowerCase().startsWith(pre) && !f.slice(pre.length).includes('/')).map((f) => f.slice(pre.length));
    if (names.includes('SKILL.md')) return 'SKILL.md';
    if (names.includes('index.html')) return 'index.html';
    return names.filter((n) => !SKIP(n) && /\.html?$/i.test(n)).sort()[0] || null;
  }
  // → true when the app was recorded. false: not an app (no manifest, no main file)
  // or the manifest could not be read now (retried on the next open).
  async function install(a) {
    const dst = INSTALL_ROOT + '/' + a.id;
    const prev = stateOf(a.id);
    if (prev && prev.team && prev.team !== a.dept) await uninstall(a.id);   // moved department: start clean
    // Local copies of revisions nobody recorded (an older build's install, a lost
    // state) can't be trusted as current: drop them; the next read fetches the hub's.
    // A pending edit stays — it goes to the hub first.
    const dirty = (prev && prev.team === a.dept && prev.dirty) || {};
    for (const rel of await listOpfs(dst, '', [])) if (!dirty[rel]) await remove(dst + '/' + rel);
    const bytes = await hubRead(a, META);
    let m;
    if (bytes) m = parseMeta(bytes);
    else if (/not_found/i.test(_lastReadErr)) m = { pin: null, title: null, owner: null, icon: null, tint: null };
    else return false;                                                     // transient: try again next open
    let pin = m.pin;
    if (!pin) pin = await topLevelMain(a);
    if (!pin) return false;
    // Retroactive repair (once per id per session): a manifest that is missing or has
    // no owner gets one, owner = DEFAULT_OWNER, so the sharing settings can offer its
    // owner a delete control.
    if (!m.owner && cloudOn() && !_metaRepairTried.has(a.id)) {
      _metaRepairTried.add(a.id);
      const fixed = { pin, title: m.title || a.id, owner: DEFAULT_OWNER };
      if (m.icon) fixed.icon = m.icon;
      if (m.tint) fixed.tint = m.tint;
      try { await hubUpload(hubPath(a.dept, a.id, META), new TextEncoder().encode(JSON.stringify(fixed))); m.owner = DEFAULT_OWNER; console.info('[sharing] repaired .sandpie.json for "' + a.id + '" (owner=' + DEFAULT_OWNER + (bytes ? '' : ', created') + ')'); }
      catch (e) { console.warn('[sharing] could not repair .sandpie.json for "' + a.id + '":', (e && e.message) || e); }
    }
    const kind = /(^|\/)SKILL\.md$/i.test(pin) ? 'skill' : 'folder';
    let skill = null;
    if (kind === 'skill') {
      try { skill = { rev: '', head: await prov().cloudFrontmatter(hubPath(a.dept, a.id, pin), { team: true }) }; }
      catch (e) { console.warn('[sharing] skill frontmatter failed', a.id, (e && e.message) || e); }
    }
    // The file list starts as the main file and the manifest; the app's own syncer
    // fills in the rest when it is opened. Revisions '' = not known yet.
    const hub = { [pin]: '' }; hub[META] = '';
    const mk = {
      id: a.id, team: a.dept, from: 'team', kind, hub, sizes: {}, mtimes: {}, revs: {}, dirty,
      metaRev: null, metaOwnerRev: null, metaIcon: !!m.icon, skill,
      thumb: (kind !== 'skill' && (m.icon || m.tint)) ? { rel: pin, rev: null, tint: m.tint || null, src: m.icon || null } : null,
      title: m.title || a.id, pin, owner: m.owner || null,
    };
    saveState(a.id, mk);
    // Skills never sit on the home screen (Settings → Sharing lists them); an app's
    // main file is pinned when it first arrives.
    if (window.SandpiePins) try {
      if (kind === 'skill') { for (const p of SandpiePins.list()) if (p === dst || p.startsWith(dst + '/')) SandpiePins.remove(p); }
      else if (!SandpiePins.list().some((p) => p === dst || p.startsWith(dst + '/'))) SandpiePins.add(dst + '/' + pin);
    } catch (_) {}
    if (kind === 'skill') await adoptSkill(a.id);
    console.info('[sharing] ' + a.id + ' ← ' + a.dept + ': recorded from its manifest');
    try { window.dispatchEvent(new CustomEvent('sandpie-shares-installed', { detail: { id: a.id } })); } catch (_) {}
    return true;
  }
  let _lastReadErr = '';
  const hubRead = async (a, rel) => { try { return await hubDownload(hubPath(a.dept, a.id, rel)); } catch (e) { _lastReadErr = String((e && e.message) || e).slice(0, 200); console.warn('[sharing] download failed', a.id + '/' + rel, _lastReadErr); return null; } };
  // A clean local copy nobody has (re)fetched for a day is dropped; the next read
  // fetches it again. Unknown mtime → keep.
  const IDLE_MS = 24 * 60 * 60 * 1000;
  async function idleLocal(path) {
    try { const t = await window.Sandpie.opfsMtime(path); return !!t && (Date.now() - t) > IDLE_MS; } catch (_) { return false; }
  }

  /* ── on-demand fetch ─────────────────────────────────────────────────── */
  // Fetch one installed file from its hub folder into OPFS. Called by the sync provider
  // hydrateRel for every sandpie/shared-installed/ path, so the service worker
  // (/files/ URLs), the file viewer and the worker tools all reach it.
  const _hydrating = new Map();
  const _missWhy = new Map();   // path → why the last hydrate() returned false (for file_open_fail)
  const _listedFor = new Set(); // app ids hydrate() already ran a hub listing for on this page
  function hydrate(path) {
    const p = norm(path);
    if (_hydrating.has(p)) return _hydrating.get(p);
    const miss = (why) => { _missWhy.set(p, why); console.warn('[sharing] hydrate miss', p, why); return false; };
    const job = (async () => {
      const m = /^sandpie\/shared-installed\/([^/]+)\/(.+)$/.exec(p);
      if (!m || !O()) return miss('no-opfs');
      if (!cloudOn()) return miss('cloud-off');
      const id = m[1], rel = m[2];
      let mk = stateOf(id);
      // An app this device has never listed (a pin synced from another computer, a
      // device whose Apps panel was never opened): its department is unknown, so this
      // is the one case a hub listing runs outside the Apps panel. A pass already
      // running (the panel just opened) is waited for instead.
      // Once per app per page, so a pin to a deleted app can't list the hub on every read.
      if ((_live === null || !(mk && mk.team && mk.hub)) && !_listedFor.has(id)) {
        _listedFor.add(id);
        await autoSync(); mk = stateOf(id);
      }
      if (!mk || !mk.team || !mk.hub) return miss('no-state' + (syncing ? ' (sync running)' : ''));
      if (!isLive(id)) return miss(_live ? 'not-on-hub' : 'hub-not-listed-yet');
      // A skill being loaded: list its (small) folder so its helper files are known.
      if (mk.kind === 'skill' && rel === mk.pin) { await listApp(id); mk = stateOf(id) || mk; }
      // A local copy is used as it is, unless nobody has read it for a day: then the
      // hub's current one is fetched (apps are not listed file by file any more, so
      // this keeps a long-unopened copy from going stale). Offline → the old copy.
      let local = false;
      try { local = await O().exists(p); } catch (_) {}
      if (local && !(await idleLocal(p))) { maybeBackfillIcon(id, rel); return true; }
      // A file the last listing doesn't have may have been added since (the hub is
      // listed only when the Apps panel opens, or by the open app's own watcher):
      // ask the hub for that one file rather than calling it missing.
      const known = (rel in mk.hub);
      const bytes = await hubRead({ dept: mk.team, id }, rel);
      if (!bytes && local && !/not_found/i.test(_lastReadErr)) return true;
      if (!bytes) return miss((known ? 'download-failed: ' : 'not-in-hub-list: ') + (_lastReadErr || '?'));
      await write(p, bytes);
      const cur = stateOf(id);
      if (cur) {
        cur.revs = cur.revs || {}; cur.hub = cur.hub || {};
        // Unknown rev for a file found outside the listing: '' makes the next listing
        // treat the local copy as stale and drop it, never as current.
        cur.revs[rel] = known ? mk.hub[rel] : '';
        if (!known) cur.hub[rel] = '';
        saveState(id, cur);
      }
      maybeBackfillIcon(id, rel);
      return true;
    })().finally(() => _hydrating.delete(p));
    _hydrating.set(p, job);
    return job;
  }
  // One app's file list, from a listing of ITS folder (recursive — this one app only),
  // once per page: for a skill when it is loaded (skills are small; its helper files
  // become visible to list_files) and before hydratePackage. An HTML app opened in the
  // viewer gets the same from its own syncer (package-sync.js). Local copies whose hub
  // revision moved are dropped (clean ones; fetched again on read); a copy fetched
  // before its revision was known adopts the listed one. A moved manifest is re-read.
  const _appListed = new Map();
  function listApp(id) {
    if (_appListed.has(id)) return _appListed.get(id);
    const job = (async () => {
      const mk = stateOf(id);
      if (!mk || !mk.team || !cloudOn()) return false;
      const base = hubPath(mk.team, id, '');
      let entries;
      try { entries = await prov().cloudList(base, true, { team: true }); }
      catch (e) { _appListed.delete(id); console.warn('[sharing] listing of app "' + id + '" failed:', (e && e.message) || e); return false; }
      const pre = base.replace(/^\/+/, '').toLowerCase() + '/';
      const hub = {}, sizes = {}, mtimes = {};
      for (const e of entries || []) {
        if (e.kind !== 'file') continue;
        const full = String(e.path || '').replace(/^\/+/, '');
        if (!full.toLowerCase().startsWith(pre)) continue;
        const rel = full.slice(pre.length);
        if (!rel || SKIP(rel)) continue;
        hub[rel] = e.rev || '';
        if (e.size != null) sizes[rel] = e.size;
        if (e.cloudMtime) mtimes[rel] = e.cloudMtime;
      }
      if (!Object.keys(hub).length) return false;   // empty or gone: the next panel open decides
      const cur = stateOf(id); if (!cur) return false;
      const revs = cur.revs || {}, dirty = cur.dirty || {}, dst = INSTALL_ROOT + '/' + id;
      for (const rel of Object.keys(revs)) {
        if (dirty[rel] || revs[rel] === hub[rel]) continue;
        if (revs[rel] === '' && rel in hub) { revs[rel] = hub[rel]; continue; }
        await remove(dst + '/' + rel); delete revs[rel];
      }
      Object.assign(cur, { hub, sizes, mtimes, revs });
      if (hub[META] && hub[META] !== cur.metaRev && !dirty[META]) {
        const b = await hubRead({ dept: cur.team, id }, META);
        if (b) {
          const m = parseMeta(b);
          cur.metaRev = hub[META];
          if (m.title) cur.title = m.title;
          if (m.owner) { cur.owner = m.owner; cur.metaOwnerRev = hub[META]; }
          if (m.pin && (m.pin in hub)) cur.pin = m.pin;
          cur.metaIcon = !!m.icon;
          if (cur.kind !== 'skill' && (m.icon || m.tint)) cur.thumb = { rel: cur.pin, rev: hub[META], tint: m.tint || null, src: m.icon || null };
        }
      }
      saveState(id, cur);
      fire({ added: [], removed: [], updated: [id] });
      return true;
    })();
    _appListed.set(id, job);
    return job;
  }
  // Every file of the package `path` belongs to (an app opened in its own tab has no app
  // page beside it to fetch its manifest, icons and scripts on demand, so they come down
  // with it). Bounded: packages past PKG_PREFETCH_MAX bytes fetch the rest on demand.
  const PKG_PREFETCH_MAX = 50 * 1024 * 1024;
  async function hydratePackage(path) {
    const m = /^sandpie\/shared-installed\/([^/]+)\//.exec(norm(path));
    if (m) await listApp(m[1]);          // its file list: the panel never lists inside an app
    const mk = m && stateOf(m[1]);
    if (!mk || !mk.hub) return 0;
    let total = 0, n = 0;
    for (const rel of Object.keys(mk.hub)) {
      if (SKIP(rel) || rel === META) continue;
      total += (mk.sizes && mk.sizes[rel]) || 0;
      if (total > PKG_PREFETCH_MAX) break;
      if (await hydrate(INSTALL_ROOT + '/' + m[1] + '/' + rel)) n++;
    }
    return n;
  }

  /* ── icons: written into the manifest, never read from the hub for a tile ── */
  // From the main file's own bytes: an image main file is its own icon; an HTML
  // page's <head> names one (og:image / apple-touch-icon / favicon), inlined as a
  // data: URL when it's a small sibling file, plus the theme-color tint.
  // read(rel) → bytes | null. → { src, tint } (either may be null), or null.
  const THUMB_HEAD_BYTES = 64 * 1024, THUMB_INLINE_MAX = 128 * 1024;   // the icon rides in every manifest read
  const IMG_RE = /\.(png|jpe?g|gif|webp|bmp|avif|svg|ico)$/i;
  const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon' };
  const u8 = (b) => b ? (b instanceof Uint8Array ? b : new Uint8Array(b)) : null;
  const dataUrl = async (bytes, name) => {
    const b = u8(bytes); let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return 'data:' + (MIME[(name.split('.').pop() || '').toLowerCase()] || 'application/octet-stream') + ';base64,' + btoa(s);
  };
  async function iconFrom(main, read) {
    try {
      if (IMG_RE.test(main)) { const b = u8(await read(main)); return b && b.byteLength <= THUMB_INLINE_MAX ? { src: await dataUrl(b, main), tint: null } : null; }
      if (!/\.html?$/i.test(main) || !(window.SandpiePins && SandpiePins.thumbFromHtml)) return null;
      const b = u8(await read(main)); if (!b) return null;
      const t = SandpiePins.thumbFromHtml(new TextDecoder().decode(b.subarray(0, THUMB_HEAD_BYTES)), main);
      if (!t) return null;
      let src = null;
      if (t.data) src = t.data.length <= THUMB_INLINE_MAX * 1.4 ? t.data : null;
      else if (t.path && IMG_RE.test(t.path)) { const ib = u8(await read(t.path)); if (ib && ib.byteLength <= THUMB_INLINE_MAX) src = await dataUrl(ib, t.path); }
      return (src || t.tint) ? { src, tint: t.tint || null } : null;
    } catch (e) { console.warn('[sharing] icon failed', main, (e && e.message) || e); return null; }
  }
  // An app opened here whose manifest carries no icon (published before icons went
  // into it): its main file is on this device now, so work the icon out from it, show
  // it here at once, and write it into the hub manifest — anchored at the manifest's
  // revision, so a concurrent edit is never overwritten — for everyone else's panel.
  // Once per app per page.
  const _iconTried = new Set();
  function maybeBackfillIcon(id, rel) {
    const mk = stateOf(id);
    if (!mk || !mk.hub || mk.kind === 'skill' || _iconTried.has(id) || !cloudOn()) return;
    if (rel !== mainFile(mk, Object.keys(mk.hub))) return;
    if (mk.thumb && mk.thumb.src && mk.metaIcon) return;   // the manifest has one already
    _iconTried.add(id);
    backfillIcon(id, rel).catch((e) => console.warn('[sharing] icon back-fill failed', id, (e && e.message) || e));
  }
  async function backfillIcon(id, main) {
    const dst = INSTALL_ROOT + '/' + id + '/';
    const read = async (r) => (await readLocal(dst + r)) || ((r === main || await hydrate(dst + r)) ? await readLocal(dst + r) : null);
    const t = await iconFrom(main, read);
    if (!t) return;
    let cur = stateOf(id); if (!cur) return;
    cur.thumb = { rel: main, rev: (cur.thumb && cur.thumb.rev) || cur.metaRev || '', tint: t.tint, src: t.src };
    saveState(id, cur); fire();
    if (!cur.team || !cur.hub || !(META in cur.hub) || (cur.dirty && cur.dirty[META])) return;
    // The manifest's current revision, asked of the hub (the recorded one may be
    // unknown or old): the upload is anchored at it, never a blind overwrite.
    let st = null; try { st = await prov().cloudStat(hubPath(cur.team, id, META), { team: true }); } catch (_) {}
    const rev = st && st.rev;
    if (!rev) return;
    const bytes = await hubRead({ dept: cur.team, id }, META);
    let j = null; try { j = JSON.parse(new TextDecoder().decode(bytes)); } catch (_) {}
    if (!j || typeof j !== 'object' || Array.isArray(j) || j.icon) return;
    if (t.src) j.icon = t.src;
    if (t.tint) j.tint = t.tint;
    const resp = await hubUpload(hubPath(cur.team, id, META), new TextEncoder().encode(JSON.stringify(j)), rev);
    cur = stateOf(id);
    if (cur && resp && resp.rev) {
      // Our own write: the next listing must not read the manifest again for it.
      cur.hub = cur.hub || {}; cur.hub[META] = resp.rev; cur.metaRev = resp.rev; cur.metaIcon = true;
      if (j.owner && cur.metaOwnerRev === rev) cur.metaOwnerRev = resp.rev;
      if (cur.thumb) cur.thumb.rev = resp.rev;
      saveState(id, cur);
    }
    console.info('[sharing] icon written into the manifest of "' + id + '"');
  }
  // → { src, tint } for a pinned installed file that isn't on disk, or null.
  function thumbFor(path) {
    const m = /^sandpie\/shared-installed\/([^/]+)\/(.+)$/.exec(norm(path));
    const mk = m && stateOf(m[1]);
    const t = mk && mk.thumb;
    return (t && t.rel === m[2]) ? { src: t.src || null, tint: t.tint || null } : null;
  }
  // Cheap thumbnail identity for change detection (no data URL compared): the
  // hub revision a team app's thumbnail was computed from, or null.
  function thumbRevFor(path) {
    const m = /^sandpie\/shared-installed\/([^/]+)\/(.+)$/.exec(norm(path));
    const mk = m && stateOf(m[1]);
    const t = mk && mk.thumb;
    return (t && t.rel === m[2] && t.rev) || null;
  }
  const titleOf = (id) => { const mk = stateOf(id); return (mk && mk.title) || null; };
  // Every installed file the hub holds: [{ path, size }] — for listings (Files
  // browser, list_files), since packages aren't kept on disk.
  function index() {
    const st = pkgState(), out = [];
    for (const id of Object.keys(st)) {
      const mk = st[id];
      if (!mk || !mk.team || !mk.hub || !isLive(id)) continue;
      for (const rel of Object.keys(mk.hub)) out.push({ path: INSTALL_ROOT + '/' + id + '/' + rel, size: (mk.sizes && mk.sizes[rel] != null) ? mk.sizes[rel] : null, mtime: (mk.mtimes && mk.mtimes[rel]) || null });
    }
    return out;
  }
  // Installed skill packages for the skills list: { id, file, head } — head is
  // the SKILL.md frontmatter kept in state (the body is fetched on load_skill).
  function skills() {
    const st = pkgState(), out = [];
    for (const id of Object.keys(st)) {
      const mk = st[id];
      if (mk && mk.team && mk.kind === 'skill' && isLive(id)) out.push({ id, file: INSTALL_ROOT + '/' + id + '/SKILL.md', head: (mk.skill && mk.skill.head) || '' });
    }
    return out;
  }
  // Delete local sandpie/skills/<name>/ folders whose folded name matches an
  // installed hub skill. The deletion must reach the workspace CLOUD too, via
  // 'file:deleted' on the folder (recursive delete_v2 + pending-delete handshake
  // + subtree state/index cleanup in the sync provider). The old code emitted
  // 'file:changed' per removed file, which marks a nonexistent file dirty and
  // never deletes the cloud copy — and since sandpie/skills/**/SKILL.md is
  // exempt (eagerly pulled even in dehydrated mode), every reload re-downloaded
  // the twin's SKILL.md just for adoptSkill to delete it again, forever.
  async function adoptSkill(id) {
    let tops = []; try { tops = await O().listDir('sandpie/skills'); } catch (_) {}
    for (const t of tops) {
      if (t.kind !== 'directory' || foldName(t.name) !== foldName(id)) continue;
      const dir = 'sandpie/skills/' + t.name;
      for (const rel of await listOpfs(dir, '', [])) { try { await O().remove(dir + '/' + rel); } catch (_) {} }
      try { await O().remove(dir); } catch (_) {}
      try { if (window.Sandpie && Sandpie.events) Sandpie.events.emit('file:deleted', dir); } catch (_) {}
      console.info('[sharing] local skill "' + t.name + '" replaced by hub skill "' + id + '" (cloud copy queued for deletion)');
    }
    // Personal skills are on demand now, so a twin may exist only in the cloud.
    const p = prov();
    // One level of sandpie/skills: a twin is a folder name.
    let idx = null;
    if (p && p.lsDir) idx = await p.lsDir('sandpie/skills', { recursive: false });
    if (idx) {
      const seen = new Set(tops.map(t => t.name));
      for (const rel of Object.keys(idx)) {
        const m = idx[rel] && idx[rel].kind === 'folder' ? /^sandpie\/skills\/([^/]+)$/.exec(rel) : null;
        if (!m || seen.has(m[1]) || foldName(m[1]) !== foldName(id)) continue;
        seen.add(m[1]);
        try { if (window.Sandpie && Sandpie.events) Sandpie.events.emit('file:deleted', 'sandpie/skills/' + m[1]); } catch (_) {}
        console.info('[sharing] cloud skill "' + m[1] + '" replaced by hub skill "' + id + '" (queued for deletion)');
      }
    }
  }
  // Which file the home row opens: the publisher's pick, else conventions.
  // META is installed like any other file, so it has to be excluded here or the
  // last resort ("first alphabetically") would pick the dotfile every time.
  function mainFile(mk, files) {
    const cand = files.filter(f => f !== META);
    if (mk && mk.pin && cand.includes(mk.pin)) return mk.pin;
    if (cand.includes('SKILL.md')) return 'SKILL.md';
    if (cand.includes('index.html')) return 'index.html';
    return cand.slice().sort()[0] || null;
  }

  /* ── the poll: push pending edits, mirror the hub, drop what's gone ───── */
  let syncing = false;
  // _synced: a pass over the hub has finished on this page (its package state is current).
  // hydrate() waits for it, up to FIRST_SYNC_WAIT_MS, before calling a file missing.
  let _synced = false;
  const _syncWaiters = [], FIRST_SYNC_WAIT_MS = 90 * 1000;
  const afterFirstSync = () => _synced ? Promise.resolve() : new Promise((r) => { _syncWaiters.push(r); setTimeout(r, FIRST_SYNC_WAIT_MS); });
  const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // One pass at a time. A call while one runs (the Apps panel opened during a
  // write-back retry, say) runs one more pass after it rather than being dropped,
  // and its promise settles when that pass has.
  let _syncP = null, _again = null;
  function autoSync(opts) {
    if (!O() || !cloudOn()) return Promise.resolve();
    if (_syncP) {
      _again = Object.assign(_again || {}, opts || {});
      return _syncP.then(() => _syncP || Promise.resolve());
    }
    syncing = true;
    _syncP = (async () => {
      try { await syncPass(); }
      finally { _synced = true; while (_syncWaiters.length) _syncWaiters.shift()(); }
    })().finally(() => {
      syncing = false; _syncP = null;
      if (_again) { const o = _again; _again = null; autoSync(o); }
    });
    return _syncP;
  }
  // The Apps panel opened: list the departments and their app folders now. The
  // only caller that lists the team root (besides hydrate() for an app never seen).
  const refreshHub = () => autoSync();

  // Write-back retries without a listing: an edit to an installed file that could not
  // be pushed yet stays dirty and is retried on the timer, on focus, and on each pass.
  let _pushing = false;
  async function retryDirty() {
    if (_pushing || syncing || !cloudOn()) return;
    const st = pkgState();
    if (!Object.keys(st).some((id) => st[id] && st[id].dirty && Object.keys(st[id].dirty).length)) return;
    _pushing = true;
    try { await pushDirty(); } catch (e) { console.warn('[sharing] write-back retry failed:', e); } finally { _pushing = false; }
  }
  async function syncPass() {
    try {
      await pushDirty();                       // local edits first
      const scan = await hubFolders();
      const prevIds = _live ? [..._live].sort() : [];
      if (scan.ok) _live = new Set(Object.keys(scan.arts));
      else if (scan.listed) _live = new Set();
      // Couldn't see the hub (or it is empty): delete nothing.
      if (!scan.ok) { if (scan.listed) { saveLive(); if (prevIds.length) fire({ added: [], removed: prevIds, updated: [] }); } return; }
      // New (or moved) app folders: their manifests, a few at a time.
      const fresh = Object.values(scan.arts).filter((a) => { const mk = stateOf(a.id); return !(mk && mk.team === a.dept && mk.hub); });
      const updated = [];
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(6, fresh.length) }, async () => {
        while (next < fresh.length) {
          const a = fresh[next++];
          let okA = false;
          try { okA = await install(a); } catch (e) { console.warn('[sharing] install failed', a.id, e); }
          if (okA) updated.push(a.id);
          else if (!stateOf(a.id)) _live.delete(a.id);   // not an app, or unreadable now: not listed
        }
      }));
      saveLive();
      let touched = updated.length;
      // Anything under the install root the hub doesn't have: an app deleted or
      // renamed on the hub, a leftover from an older build. The hub is the authority.
      let top = []; try { top = await O().listDir(INSTALL_ROOT); } catch (_) {}
      const gone = new Set(top.map(e => e.name).concat(Object.keys(pkgState())));
      for (const name of gone) {
        if (scan.arts[name]) continue;
        console.info('[sharing] removing "' + name + '" — not on the hub');
        await uninstall(name);
        touched++;
      }
      // Pins are synced config: one can name a package this device never installed.
      if (window.SandpiePins) try {
        for (const p of SandpiePins.list()) {
          const m = /^sandpie\/shared-installed\/([^/]+)(\/|$)/.exec(p);
          if (m && !scan.arts[m[1]]) { SandpiePins.remove(p); touched++; console.info('[sharing] pin ' + p + ' removed (package not on the hub)'); }
        }
      } catch (_) {}
      // A pin to a file of a known app that its recorded list doesn't name (a main file
      // renamed, a pin synced from another device): asked of the hub one by one — pins
      // are few — and moved to the app's main file when the hub doesn't have it.
      if (window.SandpiePins) try {
        await Promise.all(SandpiePins.list().map(async (p) => {
          const m = /^sandpie\/shared-installed\/([^/]+)\/(.+)$/.exec(p);
          const mk = m && scan.arts[m[1]] && stateOf(m[1]);
          if (!mk || !mk.team || !mk.hub) return;
          const rel = m[2], keys = Object.keys(mk.hub);
          if (keys.some((k) => k === rel || k.startsWith(rel + '/'))) return;
          let st = null; try { st = await prov().cloudStat(hubPath(mk.team, m[1], rel), { team: true }); } catch (_) { return; }   // unreachable: leave it
          if (st) return;
          const main = mainFile(mk, keys), dst = INSTALL_ROOT + '/' + m[1];
          SandpiePins.remove(p);
          if (main && !SandpiePins.isPinned(dst + '/' + main)) SandpiePins.add(dst + '/' + main);
          touched++;
          console.info('[sharing] pin ' + p + ' → ' + (main ? dst + '/' + main : 'removed') + ' (not on the hub)');
        }));
      } catch (_) {}
      const nowIds = [..._live].sort();
      const change = { added: nowIds.filter((id) => !prevIds.includes(id)), removed: prevIds.filter((id) => !nowIds.includes(id)), updated: updated.filter((id) => prevIds.includes(id)) };
      if (touched || change.added.length || change.removed.length) fire(change);
    } catch (e) { console.warn('[sharing] autoSync failed:', e); }
  }
  // index() for the tools, once this page has read the hub (bounded: a page still
  // starting up answers within `ms`, with whatever the hub listing has said by then).
  async function liveIndex(ms) {
    // Only a pass already under way is waited for: the hub is not listed for this.
    if (_live === null && syncing) await Promise.race([afterFirstSync(), _sleep(ms == null ? 8000 : ms)]);
    return index();
  }

  // `rm` of an installed app: the hub copy is the only one, so deleting goes there.
  //   sandpie/shared-installed/<id>            → the whole app, for everyone (as the
  //                                               trash button in Settings → Sharing)
  //   sandpie/shared-installed/<id>/<file|dir> → that part of it
  // Owner only, files included: a teammate's `rm -rf` must not empty someone else's app
  // file by file before the folder delete is refused. Anything not on the hub listing
  // does not exist (ENOENT). → [{ path, ok, code?, error? }]
  async function removeInstalled(paths) {
    const want = [...new Set((paths || []).map(norm))].filter(p => p.startsWith(INSTALL_ROOT + '/')).sort();
    // A whole app in the same batch (rm -rf reports every file, then the folder) covers its files.
    const roots = new Set(want.filter(p => !p.slice(INSTALL_ROOT.length + 1).includes('/')));
    const out = [];
    let did = false;
    for (const p of want) {
      const m = /^sandpie\/shared-installed\/([^/]+)(?:\/(.+))?$/.exec(p);
      const id = m[1], rel = m[2] || '';
      if (rel && roots.has(INSTALL_ROOT + '/' + id)) { out.push({ path: p, ok: true }); continue; }
      const mk = stateOf(id);
      if (!isLive(id) || !mk || !mk.team) { out.push({ path: p, ok: false, code: 'ENOENT', error: 'not on the team hub' }); continue; }
      const owner = String(mk.owner || DEFAULT_OWNER), who = String(me().user || '');
      if (owner.toLowerCase() !== who.toLowerCase()) {
        out.push({ path: p, ok: false, code: 'EPERM', error: '"' + (mk.title || id) + '" was shared by ' + owner + '; only they can delete it from the team hub (it is left as it was)' });
        continue;
      }
      const pv = prov();
      if (!(cloudOn() && pv && pv.cloudDelete)) { out.push({ path: p, ok: false, code: 'EIO', error: 'cannot reach the team hub; nothing was deleted' }); continue; }
      const hub = mk.hub || {};
      const under = rel ? Object.keys(hub).filter(k => k === rel || k.startsWith(rel + '/')) : null;
      // The file list of an app never opened here holds only its main file: a path it
      // doesn't name is asked of the hub directly (not_found → ENOENT).
      const unknown = !!rel && !under.length;
      let msg = '';
      try {
        await pv.cloudDelete(hubPath(mk.team, id, rel), { team: true });   // delete_v2 (recursive for a folder)
      } catch (e) {
        msg = String((e && e.message) || e) || 'error';
        // Already gone is what was asked: rm -rf deletes an app's files one by one before
        // its folder, and the hub may have dropped the emptied folder by then.
        if (/not_found/i.test(msg)) msg = unknown ? 'ENOENT' : '';
      }
      if (msg === 'ENOENT') { out.push({ path: p, ok: false, code: 'ENOENT', error: 'not on the team hub' }); continue; }
      if (msg) {
        out.push({ path: p, ok: false, code: /403|no_permission|insufficient_permissions|access_denied/i.test(msg) ? 'EPERM' : 'EIO', error: 'the team hub refused the delete: ' + msg.slice(0, 160) });
        continue;
      }
      did = true;
      if (!rel) {
        await uninstall(id);
        _live.delete(id); saveLive();
        _metaRepairTried.delete(id);
        console.info('[sharing] "' + id + '" deleted from the ' + mk.team + ' hub (rm)');
      } else {
        const cur = stateOf(id) || mk;
        for (const k of under) {
          delete (cur.hub || {})[k]; if (cur.sizes) delete cur.sizes[k]; if (cur.revs) delete cur.revs[k]; if (cur.dirty) delete cur.dirty[k];
          await remove(INSTALL_ROOT + '/' + id + '/' + k);
        }
        saveState(id, cur);
        console.info('[sharing] ' + id + '/' + rel + ' deleted from the ' + mk.team + ' hub (rm)');
      }
      out.push({ path: p, ok: true });
    }
    if (did) fire();
    return out;
  }

  // Remove the local copy. Not user-facing: the hub decides what exists, so this
  // only runs when an artifact is gone from the hub (or a publish replaced it).
  async function uninstall(id) {
    const dst = INSTALL_ROOT + '/' + id;
    const st = pkgState(); delete st[id]; setPkgState(st);
    if (window.SandpiePins) { for (const p of SandpiePins.list()) if (p === dst || p.startsWith(dst + '/')) SandpiePins.remove(p); }
    for (const rel of await listOpfs(dst, '', [])) await remove(dst + '/' + rel);
    try { await O().remove(dst); } catch (_) {}
  }

  /* ── write-back: your edits to an installed file go to the hub ────────── */
  const WB_DEBOUNCE = 1500;
  let _wbTimers = {}, _wbDenied = {}, _mine = new Set(), _metaWarned = {};
  const wbNotify = (kind, msg) => { try { if (window.Sandpie && Sandpie.addMsg) Sandpie.addMsg(kind, msg); } catch (_) {} };
  // Our own mirror writes emit file:changed too; ignore exactly those, or every
  // download would be pushed straight back and re-downloaded on the next poll.
  async function write(path, bytes) { _mine.add(path); try { await O().write(path, new Blob([bytes])); } finally { setTimeout(() => _mine.delete(path), 0); } markDirtyForWorkspace(path); }
  async function remove(path) { _mine.add(path); try { await O().remove(path); } catch (_) {} finally { setTimeout(() => _mine.delete(path), 0); } }
  const markDirtyForWorkspace = (p) => { try { if (window.Sandpie && Sandpie.events) Sandpie.events.emit('file:changed', p); } catch (_) {} };
  function wbOnChanged(p) {
    if (typeof p !== 'string' || _mine.has(p)) return;
    const pre = INSTALL_ROOT + '/';
    if (!p.startsWith(pre)) return;
    const rest = p.slice(pre.length), slash = rest.indexOf('/');
    if (slash < 0) return;
    const id = rest.slice(0, slash), rel = rest.slice(slash + 1);
    if (SKIP(rel) || _wbDenied[id]) return;
    const mk = stateOf(id);
    if (!mk || !mk.team) return;
    mk.dirty = mk.dirty || {}; mk.dirty[rel] = true; saveState(id, mk);
    const key = id + '/' + rel;
    clearTimeout(_wbTimers[key]);
    _wbTimers[key] = setTimeout(() => { delete _wbTimers[key]; wbPush(id, rel); }, WB_DEBOUNCE);
  }
  async function wbPush(id, rel) {
    const mk = stateOf(id);
    if (!cloudOn() || !mk || !mk.team) return;
    const abs = hubPath(mk.team, id, rel);
    try {
      const bytes = await O().readBytes(INSTALL_ROOT + '/' + id + '/' + rel);
      if (!bytes) return;
      // Same secrets check as publish: an edit that put a secret in a shared file is not
      // pushed to the team. It stays dirty, so it publishes once the value is replaced.
      if (window.SandpieSecrets && SandpieSecrets.scanForShare) {
        const hits = await SandpieSecrets.scanForShare([{ rel, path: INSTALL_ROOT + '/' + id + '/' + rel, bytes }]);
        if (hits.length) {
          const wk = 'secret:' + id + '/' + rel;
          if (!_metaWarned[wk]) { _metaWarned[wk] = true; wbNotify('err', '⚠ ' + rel + ' (' + id + ') contains a secret (' + hits[0].names.join(', ') + ') and was not published to the team. Replace the value with its {{secret:NAME}} placeholder.'); }
          return;
        }
        delete _metaWarned['secret:' + id + '/' + rel];
      }
      // META is hand-editable, so a typo here would break the pin for everyone on
      // the team. Refuse to publish anything that isn't a JSON object; it stays
      // dirty and is retried on each poll, so fixing the file publishes it. Warn
      // once per file, or every poll would repeat the message.
      if (rel === META) {
        const wk = id + '/' + rel;
        let ok = false;
        try { const j = JSON.parse(new TextDecoder().decode(bytes)); ok = !!j && typeof j === 'object' && !Array.isArray(j); } catch (_) {}
        if (!ok) {
          if (!_metaWarned[wk]) { _metaWarned[wk] = true; wbNotify('err', '⚠ ' + rel + ' de ' + id + ' no és JSON vàlid — no s\'ha publicat. Corregeix-lo i es tornarà a provar.'); }
          return;
        }
        delete _metaWarned[wk];
      }
      // What's on the hub right now - metadata for THIS one file only. The
      // target path is fully known, so a single get_metadata (cloudStat) is
      // enough. The old code recursively listed the artifact's whole folder
      // once per dirty file per sync pass, so one stuck upload reindexed the
      // entire folder on every 60 s tick.
      let hub = null;
      try { hub = await prov().cloudStat(abs, { team: true }); } catch (_) {}
      // Byte-identical already → just mark clean. Uploading would mint a new rev
      // that every other member then downloads for nothing.
      if (hub && hub.hash) { try { if (await dbxContentHash(bytes) === hub.hash) { clean(id, rel, hub.rev || ''); return; } } catch (_) {} }
      // The hub moved since we last synced this file → someone else's change is
      // there. Keep a copy of the local edit and let the hub win the mirror.
      const known = (mk.revs || {})[rel] || '';
      // An unknown revision (never mirrored here, or state lost) counts as moved
      // too: uploading would overwrite a hub version this edit was not based on
      // (2026-11-26 entrada__indice.json incident). The hub wins; keepCopy keeps
      // the local edit visible under artifacts/.
      if (hub && hub.rev && (!known || hub.rev !== known)) { await keepCopy(id, rel, hub.rev); return; }
      // Anchor the write at the hub revision just listed: the provider rejects
      // the upload (409) if the file moved between listing and upload.
      const resp = await hubUpload(abs, bytes, hub ? hub.rev : '');
      if (window.SandpieActivity) SandpieActivity.fire('artifact_edit', 'edit', INSTALL_ROOT + '/' + id + '/' + rel);
      clean(id, rel, (resp && resp.rev) || '');
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (/403|no_permission|insufficient_permissions|no_write_permission|path_root|access_denied/i.test(msg)) { _wbDenied[id] = true; wbNotify('err', '⚠ Sense permís d\'escriptura a l\'hub — el canvi a ' + rel + ' no s\'ha publicat.'); }
      else console.warn('[sharing] write-back failed', id, rel, msg);   // stays dirty → retried next poll
    }
  }
  function clean(id, rel, rev) {
    const mk = stateOf(id); if (!mk) return;
    mk.revs = mk.revs || {}; mk.revs[rel] = rev;
    mk.dirty = mk.dirty || {}; delete mk.dirty[rel];
    saveState(id, mk);
  }
  async function keepCopy(id, rel, hubRev) {
    try {
      const bytes = await O().readBytes(INSTALL_ROOT + '/' + id + '/' + rel);
      if (!bytes) return;
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const dst = 'artifacts/' + id + '.conflicts/' + rel + '.' + ts;   // visible area — sandbox artifacts migrated out
      await O().write(dst, new Blob([bytes]));
      markDirtyForWorkspace(dst);
      const mk = stateOf(id);
      if (mk) { mk.dirty = mk.dirty || {}; delete mk.dirty[rel]; mk.revs = mk.revs || {}; mk.revs[rel] = ''; saveState(id, mk); }   // rev '' → next mirror re-downloads the hub copy
      wbNotify('err', '⚠ ' + rel + ' ha canviat a l\'hub — la teva edició s\'ha desat a ' + dst + ' i NO s\'ha publicat.');
    } catch (e) { console.warn('[sharing] conflict copy failed', e); }
  }
  async function pushDirty() {
    const st = pkgState();
    for (const id of Object.keys(st)) {
      const mk = st[id];
      if (!mk || !mk.team || _wbDenied[id]) continue;
      for (const rel of Object.keys(mk.dirty || {})) { if (!SKIP(rel)) await wbPush(id, rel); }
    }
  }

  /* ── publish: copy your files into a department's artifact folder ─────── */
  // Dehydrated (cloud-only) files aren't in OPFS — merge the cloud index in so
  // publish doesn't silently drop them.
  async function srcFileList(src, dir) {
    let files = dir ? await listOpfs(src, '', []) : [src.split('/').pop()];
    const p = prov();
    let idx = null;
    if (dir && p && p.lsDir) idx = await p.lsDir(norm(src), { recursive: true });   // throws on failure: no index fallback
    if (dir && idx) {
      const pre = norm(src) + '/', set = new Set(files);
      for (const rel of Object.keys(idx)) if (rel.startsWith(pre)) set.add(rel.slice(pre.length));
      files = [...set];
    }
    return files;
  }
  async function publish(srcPath, dept, opts) {
    opts = opts || {};
    // opts.source: the files come from somewhere other than the workspace (a folder
    // on this PC, read through the desktop bridge): { base, isDir, files: Map rel → bytes }.
    const ext = opts.source || null;
    const src = ext ? ext.base : skillTarget(norm(srcPath || ''));   // a SKILL.md shares its whole skill folder
    if (!src) throw new Error('publish: srcPath required');
    if (!dept) throw new Error('publish: a department is required');
    const dir = ext ? ext.isDir : await isDir(src), base = src.split('/').pop();
    // META is excluded from the upload loop even though SKIP now allows it: it is
    // written once, explicitly, after the content lands (see below).
    const files = (ext ? [...ext.files.keys()] : await srcFileList(src, dir)).filter(rel => !SKIP(rel) && rel !== META);
    // A skill is named after the skill itself, never "SKILL.md": frontmatter
    // `name:` first, folder name second.
    const name = (!ext && dir && files.includes('SKILL.md') && await skillFmName(src)) || base;
    const id = opts.id || slug(name);
    const readSrc = async (rel) => {
      if (ext) return ext.files.get(rel) || null;
      const path = dir ? src + '/' + rel : src;
      try { const b = await O().readBytes(path); if (b) return b; } catch (_) {}
      const p = prov();
      if (p && p.hydrate) { try { if (await p.hydrate(path)) return await O().readBytes(path); } catch (e) { console.warn('[sharing] hydrate failed', rel, (e && e.message) || e); } }
      // Last resort: fetch the bytes straight from the cloud (the same transport the
      // hub uses). hydrateRel only downloads paths it finds in the cloud index — a
      // stale index or a path resolved against the wrong root makes it report the
      // file absent without trying, which turned a share into "none of the files
      // could be read" (mmolist, 2026-11-04). Try the download before giving up.
      if (p && p.cloudDownload && cloudOn()) {
        try { const b = await p.cloudDownload(relToCloudPath(path)); if (b) return b; } catch (e) { console.warn('[sharing] cloud read failed', rel, (e && e.message) || e); }
      }
      return null;
    };
    let missed = 0; const sent = [];
    // Read everything first: nothing is uploaded until every text file has been checked
    // for secrets (modules/secrets.js). A file holding a saved or newly found secret
    // blocks the share; secrets({action:'strip', path}) puts placeholders in its place,
    // and each recipient's sandpie fills those from THEIR own vault.
    const blobs = new Map();
    for (const rel of files) { const bytes = await readSrc(rel); if (bytes) blobs.set(rel, bytes); else missed++; }
    if (window.SandpieSecrets && SandpieSecrets.scanForShare) {
      const hits = await SandpieSecrets.scanForShare([...blobs].map(([rel, bytes]) => ({ rel, path: ext ? null : (dir ? src + '/' + rel : src), bytes })));
      if (hits.length) {
        const where = hits.map(h => h.rel + ' (' + h.names.map(n => '{{secret:' + n + '}}').join(', ') + ')').join('; ');
        throw new Error('Not shared: ' + hits.length + ' file' + (hits.length === 1 ? ' contains' : 's contain') + ' a secret — ' + where + ". Replace the values with placeholders first (secrets({action:'strip', path}) does it), then share again.");
      }
    }
    for (const [rel, bytes] of blobs) { await hubUpload(hubPath(dept, id, rel), bytes); sent.push(rel); }
    if (!sent.length) {
      const where = ext ? 'on this PC' : (cloudOn() ? 'in the cloud but not downloaded on this device' : 'in the workspace (OPFS)');
      throw new Error('None of the files in "' + base + '" could be read (' + where + ') — nothing was shared. Files seen: ' + (files.slice(0, 5).join(', ') || '(none)') + (files.length > 5 ? ', …' : '') + '.');
    }
    if (missed) console.warn('[sharing] published without ' + missed + ' unreadable file(s)');
    // Which file everyone opens. Written LAST so it never points at content that
    // hasn't landed yet.
    const pin = (opts.pinFile && sent.includes(opts.pinFile)) ? opts.pinFile
              : sent.includes('SKILL.md') ? 'SKILL.md'
              : sent.includes('index.html') ? 'index.html' : sent.slice().sort()[0];
    // owner records WHO shared this, so the sharing settings can offer them (and
    // only them) a delete-from-hub control. me().user is their email/identifier.
    const owner = (me().user) || '';
    // The icon goes into the manifest, so a teammate's Apps panel draws the tile from
    // that one file without reading the app's HTML or images.
    const meta = { pin, title: name, owner };
    const ic = pin === 'SKILL.md' ? null : await iconFrom(pin, async (rel) => blobs.get(rel) || null);
    if (ic && ic.src) meta.icon = ic.src;
    if (ic && ic.tint) meta.tint = ic.tint;
    try { await hubUpload(hubPath(dept, id, META), new TextEncoder().encode(JSON.stringify(meta))); }
    catch (e) { console.warn('[sharing] main-file marker failed:', (e && e.message) || e); }
    // Record it now (what was just sent IS its file list), so it shows without a listing.
    const dst = INSTALL_ROOT + '/' + id;
    for (const rel of await listOpfs(dst, '', [])) await remove(dst + '/' + rel);   // an older copy of a republished app
    const hub = {}; for (const rel of sent) hub[rel] = ''; hub[META] = '';
    saveState(id, { id, team: dept, from: 'team', kind: /(^|\/)SKILL\.md$/i.test(pin) ? 'skill' : 'folder', hub, sizes: {}, mtimes: {}, revs: {}, dirty: {},
      metaRev: null, metaOwnerRev: null, metaIcon: !!meta.icon, title: name, pin, owner,
      skill: /SKILL\.md$/i.test(pin) ? { rev: '', head: skillHead(blobs.get(pin)) } : null,
      thumb: (meta.icon || meta.tint) ? { rel: pin, rev: null, tint: meta.tint || null, src: meta.icon || null } : null });
    if (_live) { _live.add(id); saveLive(); }
    fire();
    return { id, dests: [dept], pin };
  }

  /* ── home rendering ──────────────────────────────────────────────────── */
  let homeBusy = false, homePending = false;
  // Settings → Sharing tab element refs (created lazily by registerSharingTab).
  // renderHome() paints into the modal panel now — the home screen no longer
  // hosts the shared/team lists.
  let _shareListEl = null, _shareTotalEl = null, _shareEmptyEl = null;
  function fire(detail) { try { window.dispatchEvent(new CustomEvent('sandpie-shares-changed', { detail: detail || null })); } catch (_) {} renderHome(); }
  function subscribe(cb) { const h = () => cb(); window.addEventListener('sandpie-shares-changed', h); return () => window.removeEventListener('sandpie-shares-changed', h); }
  // One row per installed artifact: its main file. Only artifacts this device
  // installed from the hub (state record) appear.
  async function acceptedList() {
    const st = pkgState(), out = [];
    for (const id of Object.keys(st)) {
      const mk = st[id];
      if (!mk || !mk.team || !isLive(id)) continue;
      const entry = mainFile(mk, Object.keys(mk.hub || mk.revs || {}));   // the hub's file list — nothing needs to be on disk
      if (!entry) continue;
      out.push({ id, title: mk.title || id, team: mk.team, kind: mk.kind || 'folder', entry, owner: mk.owner || null });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }
  async function renderHome() {
    if (!_shareListEl || !O()) return;
    if (homeBusy) { homePending = true; return; } homeBusy = true;
    try {
      const box = _shareListEl;
      const list = await acceptedList();
      const myId = (me().user || '').toLowerCase();
      if (_shareTotalEl) _shareTotalEl.textContent = list.length + ' app' + (list.length === 1 ? '' : 's') + ' from the team hub';
      if (_shareEmptyEl) _shareEmptyEl.style.display = list.length ? 'none' : '';
      if (!list.length) { box.innerHTML = ''; return; }
      // No remove button by default: an artifact leaves this list by leaving the
      // hub. Skills carry an "installed skill" badge instead of a pin button.
      // The OWNER (the teammate who shared it) also gets a 🗑 that deletes the
      // whole folder from the hub — which removes it for everyone on next sync.
      // Two ordered groups: skills first, then artifacts (folders/files).
      const skills = list.filter(g => g.kind === 'skill');
      const arts = list.filter(g => g.kind !== 'skill');
      const rowHtml = (g, i) =>
        '<div class="shared-file" data-i="' + i + '">' +
          '<button class="shared-file-open">' + (g.kind === 'skill' ? '🧩' : '📁') + ' ' + esc(g.title) + '</button>' +
          '<span class="shared-by">from ' + esc(g.team) + '</span>' +
          (g.owner && g.owner.toLowerCase() === myId ? '<button class="shared-delete" title="Delete this shared folder for everyone"><svg class="trash-ic" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M9 3h6l1 2h4v2H4V5h4l1-2zM6 9h12l-1 12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L6 9zm4 3v8h1.5v-8H10zm3 0v8h1.5v-8H13z"/></svg></button>' : '') +
          (g.kind === 'skill' ? '<span class="shared-skill-badge">skill</span>' : '<button class="shared-pin"></button>') +
        '</div>';
      const groupHtml = (title, arr, off) => arr.length
        ? '<div class="shared-group-title">' + title + ' · ' + arr.length + '</div>' + arr.map((g, j) => rowHtml(g, off + j)).join('')
        : '';
      box.innerHTML = groupHtml('Skills', skills, 0) + groupHtml('Artifacts', arts, skills.length);
      const flat = skills.concat(arts);
      for (const row of box.querySelectorAll('.shared-file')) {
        const g = flat[+row.getAttribute('data-i')];
        const full = INSTALL_ROOT + '/' + g.id + '/' + g.entry;
        row.querySelector('.shared-file-open').onclick = () => { try { opfs.openFile(full, g.entry.split('/').pop()); } catch (_) {} };
        const pb = row.querySelector('.shared-pin');
        if (pb) { if (window.SandpiePins) { try { SandpiePins.bindButton(pb, full); } catch (_) { pb.remove(); } } else pb.remove(); }
        const db = row.querySelector('.shared-delete');
        if (db) db.onclick = () => deleteShared(g, db);
      }
    } catch (e) { console.warn('[sharing] renderHome failed', e); } finally { homeBusy = false; if (homePending) { homePending = false; renderHome(); } }
  }

  // Owner-only: delete the whole artifact folder from the hub. Because "deletion is
  // ABSENCE from the live listing" (see top-of-file), removing the hub folder makes
  // every device (this one included) uninstall it on the next poll. Confirmed first
  // — it affects everyone on the team, and it's irreversible.
  async function deleteShared(g, btn) {
    if (!g || !g.team || !g.id) return;
    if (!window.confirm(SandpieLanguage.t('Delete “{x}” from the {y} hub?\n\nThis removes it for everyone on the team and cannot be undone.', { x: g.title, y: g.team }))) return;
    const p = prov();
    if (!(cloudOn() && p && p.cloudDelete)) { wbNotify('err', SandpieLanguage.t('⚠ Cannot reach the hub — the shared folder was not deleted.')); return; }
    if (btn) { btn.disabled = true; btn.textContent = '…'; }
    try {
      await p.cloudDelete(hubPath(g.team, g.id, ''), { team: true });   // delete_v2, recursive
      await uninstall(g.id);            // drop the local copy now, don't wait for the poll
      if (_live) { _live.delete(g.id); saveLive(); }
      _metaRepairTried.delete(g.id);
      fire();
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (btn) { btn.disabled = false; btn.innerHTML = '<svg class="trash-ic" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M9 3h6l1 2h4v2H4V5h4l1-2zM6 9h12l-1 12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L6 9zm4 3v8h1.5v-8H10zm3 0v8h1.5v-8H13z"/></svg>'; }
      if (/403|no_permission|insufficient_permissions|access_denied/i.test(msg)) wbNotify('err', SandpieLanguage.t('⚠ No permission to delete “{x}” on the hub.', { x: g.title }));
      else wbNotify('err', SandpieLanguage.t('⚠ Delete failed: {x}', { x: msg }));
    }
  }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  /* ── share dialog ────────────────────────────────────────────────────── */
  // prefill (optional): { dept, pinFile, reqId, convId, convName } — preselects the modal
  // from a share() tool call; reqId lets the worker close it (closeShareRequest), convId/
  // convName say which conversation asked (the modal is page-wide, over any conversation).
// done (optional): { onOk(resultText), onCancel() } — resolves the tool round-trip; when
// present the modal is CONSENT-GATED: closing it without Share resolves as a cancel.
// Only ONE share modal is on screen: stacked overlays made Cancel look broken (cancelling
// the top one revealed an identical one beneath). A newer modal from the SAME conversation
// supersedes the older one (resolved as a cancel); one from ANOTHER conversation waits its
// turn — cancelling it would tell that agent "the user dismissed" when nobody did.
const _shareQueue = [];          // waiting dialogs: { key, reqId, start, drop }
let _shareOpen = null;           // the modal on screen: { key, reqId, back }
const _shareKey = (p) => p.convId || (p.reqId ? 'req:' + p.reqId : 'manual');
function _shareNext() {
  const n = _shareQueue.shift();
  if (n) n.start();
}
function closeShareRequest(reqId) {
  if (!reqId) return;
  const q = _shareQueue.findIndex(x => x.reqId === reqId);
  if (q >= 0) { const [x] = _shareQueue.splice(q, 1); x.drop(); return; }
  if (_shareOpen && _shareOpen.reqId === reqId && typeof _shareOpen.back._shareClose === 'function') _shareOpen.back._shareClose(false, true);
}
// While a modal waits in a hidden tab, flash the tab title so the user finds it.
let _flashTimer = null, _flashBase = '';
const _FLASH = '⏳ Approve share — sandpie';
function _flashStart() {
  if (_flashTimer || !document.hidden) return;
  _flashBase = document.title;
  let on = false;
  _flashTimer = setInterval(() => { on = !on; document.title = on ? _FLASH : _flashBase; }, 1000);
}
function _flashStop() {
  if (!_flashTimer) return;
  clearInterval(_flashTimer); _flashTimer = null;
  if (document.title === _FLASH) document.title = _flashBase;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) _flashStop(); else if (_shareOpen) _flashStart(); });

async function shareDialog(srcPath, prefill, done) {
  prefill = prefill || {}; done = done || {};
  const key = _shareKey(prefill);
  if (_shareOpen && _shareOpen.key === key && typeof _shareOpen.back._shareClose === 'function') {
    try { _shareOpen.back._shareClose(true); } catch (_) {}
  }
  if (_shareOpen) {
    // Another conversation's modal is up: wait for it to close. A queued request of
    // this same conversation is superseded (resolved as a cancel).
    for (let i = _shareQueue.length - 1; i >= 0; i--) if (_shareQueue[i].key === key) _shareQueue.splice(i, 1)[0].drop(true);
    // start() claims the screen synchronously, so nothing else can open in between.
    const go = await new Promise((res) => _shareQueue.push({ key, reqId: prefill.reqId,
      start: () => { _shareOpen = { key, reqId: prefill.reqId, back: null }; res(true); },
      drop: (cancel) => { if (cancel && typeof done.onCancel === 'function') { try { done.onCancel(); } catch (_) {} } res(false); } }));
    if (!go) return;
  } else {
    _shareOpen = { key, reqId: prefill.reqId, back: null };
  }
  try {
    await _shareDialogOpen(srcPath, prefill, done);
  } catch (e) {
    if (_shareOpen && !_shareOpen.back) { _shareOpen = null; _shareNext(); }
    throw e;
  }
}
async function _shareDialogOpen(srcPath, prefill, done) {
    // prefill.source: the files come from somewhere other than the workspace (a
    // file/folder on this PC, read through the desktop bridge): { base, isDir, files: Map rel → bytes }.
    const ext = prefill.source || null;
    const src = ext ? ext.base : skillTarget(norm(srcPath || ''));   // a SKILL.md shares its whole skill folder
    const dir = ext ? ext.isDir : await isDir(src);
    const folderFiles = (ext ? [...ext.files.keys()] : (await srcFileList(src, dir))).filter(f => !SKIP(f)).sort();
    // Fail fast BEFORE the modal: a path that does not exist (or an empty folder)
    // would otherwise open a modal with nothing to share (no Main file selector,
    // publish failing only after the user clicks Share). isDir/listOpfs swallow
    // errors, so a missing target arrives here as dir=false + empty list.
    if (!folderFiles.length) {
      const msg = SandpieLanguage.t('Share target not found or empty: “{x}”. Check the path exists{y} and retry.', { x: srcPath, y: SandpieLanguage.t(ext ? ' on this PC' : ' in the workspace (OPFS)') });
      if (typeof done.onError === 'function') { try { done.onError(new Error(msg)); } catch (_) {} }
      else alert(msg);
      // THROW, not return: shareDialog already claimed _shareOpen — a plain return
      // would leave the modal queue wedged (no modal, no next share ever opening).
      throw new Error(msg);
    }
    // Main-file policy: a share’s main file can only be a SKILL.md or an .html/.htm
    // page — assets/data files never open on their own. A target with no eligible
    // main file (or an explicit pin to an ineligible one) is rejected BEFORE the
    // modal, with a message that tells the requesting LLM how to fix the share.
    const pinEligible = isShareMainFile;
    const pinCandidates = folderFiles.filter(pinEligible);
    if (!pinCandidates.length) {
      const msg = SandpieLanguage.t('“{x}” cannot be shared: only a SKILL.md or an .html/.htm file can be a share\u2019s main file. Package the content as an .html page (or a skill folder containing SKILL.md) and share that instead.', { x: srcPath });
      if (typeof done.onError === 'function') { try { done.onError(new Error(msg)); } catch (_) {} }
      else alert(msg);
      throw new Error(msg);   // modal queue already claimed: must throw, like the not-found path
    }
    if (prefill.pinFile && !pinEligible(norm(prefill.pinFile))) {
      const msg = SandpieLanguage.t('“{x}” cannot be the main file of a share: only a SKILL.md or an .html/.htm file can be. Retry the share without pinFile, or pin an .html file in the target.', { x: prefill.pinFile });
      if (typeof done.onError === 'function') { try { done.onError(new Error(msg)); } catch (_) {} }
      else alert(msg);
      throw new Error(msg);
    }
    const skill = dir && folderFiles.includes('SKILL.md');
    // Skills are titled by the skill name (frontmatter, else folder), never "SKILL.md".
    const dlgName = (skill && await skillFmName(src)) || src.split('/').pop();
    const defPin = skill ? 'SKILL.md' : pinCandidates.includes('index.html') ? 'index.html' : pinCandidates[0];
    const back = document.createElement('div'); back.className = 'share-modal-back';
    back.innerHTML =
      '<div class="share-modal" data-chrome>' +
        '<div class="share-modal-h">Share “' + esc(dlgName) + '”' + (skill ? ' <span class="shared-skill-badge">skill</span>' : '') + '</div>' +
        (prefill.convName ? '<div class="share-modal-from">Requested in “' + esc(prefill.convName) + '”</div>' : '') +
        '<label class="share-opt">Department: <select class="share-in" data-k="team"><option value="">loading…</option></select></label>' +
        // Picker offers only eligible main files (SKILL.md / .html) — skills default to SKILL.md.
        '<div class="share-pin-file"><label class="share-opt">Main file: <select class="share-in" data-k="pinfile">' + pinCandidates.map(f => '<option value="' + esc(f) + '"' + (f === defPin || f === prefill.pinFile ? ' selected' : '') + '>' + esc(f) + '</option>').join('') + '</select></label></div>' +
        '<div class="share-modal-btns"><button class="ghost" data-act="cancel">Cancel</button><button class="ghost share-primary" data-act="share">Share</button></div>' +
        '<div class="share-modal-msg"></div>' +
      '</div>';
    document.body.appendChild(back);
    if (_shareOpen) _shareOpen.back = back;
    _flashStart();
    let settled = false, gone = false;
    // silent: the worker already gave up (Stop) — just take the modal down.
    const close = (cancelled, silent) => {
      if (gone) return; gone = true;
      back.remove();
      if (_shareOpen && _shareOpen.back === back) { _shareOpen = null; _flashStop(); _shareNext(); }
      if (settled) return; settled = true;
      if (cancelled && !silent && typeof done.onCancel === 'function') { try { done.onCancel(); } catch (_) {} }
    };
    back._shareClose = close;
    back.addEventListener('click', (e) => { if (e.target === back) close(true); });
    back.querySelector('[data-act="cancel"]').onclick = () => close(true);
    const sel = back.querySelector('[data-k="team"]');
    const msg = back.querySelector('.share-modal-msg');
    let depts = [];
    try { depts = await teams(); } catch (_) {}   // the modal is up: never leave it without its buttons wired
    sel.innerHTML = depts.length ? depts.map(t => '<option value="' + esc(t.name) + '">' + esc(t.name) + '</option>').join('') : '<option value="">no team folders available</option>';
    if (prefill.dept) { const o = sel.querySelector('option[value="' + CSS.escape(prefill.dept) + '"]'); if (o) sel.value = prefill.dept; }
    back.querySelector('[data-act="share"]').onclick = async () => {
      const dept = sel.value; if (!dept) { msg.textContent = 'Pick a department first.'; return; }
      msg.textContent = 'Sharing…';
      try {
        const pinSel = back.querySelector('[data-k="pinfile"]');
        const pinFile = pinSel ? (pinSel.value || '') : (skill ? 'SKILL.md' : src.split('/').pop());
        const out = await publish(src, dept, { pinFile, source: ext || undefined });
        if (window.SandpieActivity) SandpieActivity.fire('artifact_share', 'share', src);
        const okMsg = '✓ Shared to ' + dept + (out.id ? ' (' + out.id + ')' : '') + '.';
        msg.textContent = okMsg;
        await autoSync({ full: true });
        if (typeof done.onOk === 'function') { try { done.onOk(okMsg); } catch (_) {} settled = true; }
        setTimeout(() => close(false), 900);
      } catch (e) { msg.textContent = 'Error: ' + ((e && e.message) || e); }
    };
  }

  /* ── opfs helpers ────────────────────────────────────────────────────── */
  async function isDir(p) { try { await O().listDir(p); return true; } catch (_) { return false; } }
  async function readLocal(p) { try { return await O().readBytes(p); } catch (_) { return null; } }
  async function listOpfs(base, rel, out) {
    let entries; try { entries = await O().listDir(base + (rel ? '/' + rel : '')); } catch (_) { return out; }
    for (const e of entries) { const r = rel ? rel + '/' + e.name : e.name; if (e.kind === 'directory') await listOpfs(base, r, out); else out.push(r); }
    return out;
  }

  /* ── Settings → Sharing tab ──────────────────────────────────────────── */
  // The shared/team lists moved off the home screen into this modal tab. The
  // tab renders once (lazy); renderHome() paints into it on every refresh.
  function registerSharingTab() {
    if (typeof SandpieSettings === 'undefined' || !SandpieSettings.register) return;
    SandpieSettings.register({
      id: 'sharing', title: 'Sharing', order: 42,
      render(panel) {
        panel.innerHTML = '';
        const head = document.createElement('div');
        head.className = 'share-head';
        const h = document.createElement('h3'); h.textContent = 'Sharing';
        _shareTotalEl = document.createElement('span');
        _shareTotalEl.className = 'share-total';
        head.append(h, _shareTotalEl);
        const sec = document.createElement('div');
        sec.className = 'share-sec-title'; sec.textContent = 'From the team hub (auto-synced)';
        _shareListEl = document.createElement('ul'); _shareListEl.className = 'share-list';
        _shareEmptyEl = document.createElement('div');
        _shareEmptyEl.className = 'share-empty-hint';
        _shareEmptyEl.textContent = 'Nothing shared with you yet — apps appear here automatically when a teammate publishes to the hub.';
        panel.append(head, sec, _shareListEl, _shareEmptyEl);
      },
      onShow() { renderHome(); },   // refresh on every activation, not just first render
    });
  }

  /* ── boot ────────────────────────────────────────────────────────────── */
  // No hub listing and no longpoll at start-up: everything reads the listing this
  // device kept from the last time the Apps panel opened (refreshHub).
  function boot() {
    registerSharingTab();
    renderHome();
    // First paint of the home-screen +Add badge: pins.js loads BEFORE this
    // module, so it can't read the count at its own init — push it a change.
    try { window.dispatchEvent(new CustomEvent('sandpie-shares-changed')); } catch (_) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  const RETRY_MS = 60000;              // write-back retries only; the hub is not listed on a timer
  function shareTick() { if (!document.hidden) retryDirty(); }
  setInterval(shareTick, RETRY_MS);
  window.addEventListener('focus', shareTick);
  try { if (window.Sandpie && Sandpie.events && Sandpie.events.on) Sandpie.events.on('sync:done', () => renderHome()); } catch (_) {}
  try { if (window.Sandpie && Sandpie.events && Sandpie.events.on) Sandpie.events.on('file:changed', wbOnChanged); } catch (_) {}
  try {
    if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', (ev) => {
      const d = ev.data; if (!d) return;
      const paths = (d.type === 'sw-opfs-changed' && Array.isArray(d.paths)) ? d.paths
                  : (d.type === 'forward-to-page' && d.payload && d.payload.type === 'sw-opfs-changed' && Array.isArray(d.payload.paths)) ? d.payload.paths : null;
      if (paths) for (const p of paths) wbOnChanged(p);
    });
  } catch (_) {}

  const missWhy = (path) => _missWhy.get(norm(path)) || null;
  window.SandpieSharing = { me, setIdentity, publish, autoSync, uninstall, subscribe, shareDialog, closeShareRequest, teams, teamRoot, acceptedList, fire, hydrate, hydratePackage, missWhy, thumbFor, thumbRevFor, titleOf, skills, index, liveIndex, removeInstalled, isLive, listed: () => _live !== null, INSTALL_ROOT,
    refreshHub, tick: shareTick };
})();
