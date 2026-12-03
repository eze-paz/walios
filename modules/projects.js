/* =============================================================================
   projects.js — project registry + folder picker (non-beta)
   -----------------------------------------------------------------------------
   A project = a named root folder in the user's cloud storage that conversations can
   be filed under. This module owns the registry (sandpie/config/projects.json —
   under the exempt sandpie/ subtree, so it syncs across devices like pins.json)
   and the cloud folder-picker modal used by "+ New project".

   Registry entries: { id, name, root, ns, created, lastUsed }
     - id: stable short id — conversations bind to projectId, NOT to root/name,
       so renaming or re-pointing a project never orphans them.
     - name: ALWAYS the folder's own name (no custom names). Colliding folder
       names are disambiguated by appending parent-path segments until unique.
     - root: the full absolute cloud path (authoritative; name is cosmetic).
   A built-in DEFAULT project (the sync workspace root, e.g. /sandpie) always
   exists, is listed first, and cannot be removed.
   No beta gating, no sidebar grouping, no per-project conversation folders.
   ========================================================================== */
(function () {
  const _pjT = (s, v) => (window.SandpieLanguage && SandpieLanguage.t) ? SandpieLanguage.t(s, v) : (v ? Object.keys(v).reduce((o, k) => s.split('{' + k + '}').join(String(v[k])), s) : s);

  'use strict';
  if (!window.Sandpie) { console.warn('[projects] no Sandpie host'); return; }

  const REG_PATH = 'sandpie/config/projects.json';
  const O = () => Sandpie.opfs;
  const P = () => (Sandpie.syncProvider && Sandpie.syncProvider()) || null;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const norm = (s) => String(s || '').replace(/\/+$/, '').toLowerCase();

  let _cache = null;            // last loaded registry (array)

  const newId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  // ---- default project -------------------------------------------------------
  // The sync workspace root (e.g. /sandpie) is the always-present default: the
  // chip shows it when a conversation has no explicit project, so "unfiled" and
  // "default" are the same thing. Not deletable.
  function defaultProject() {
    const root = (P() && P().workingRoot && P().workingRoot()) || '/sandpie';
    return { id: 'default', name: root.split('/').filter(Boolean).pop() || 'sandpie', root, ns: 'home', personal: true };
  }
  // Display name = the folder's own name; on collision, append parent-path
  // segments until unique ("test", "test — FPI_C_Conectividad", …).
  function _deriveName(root, reg) {
    const segs = String(root || '').split('/').filter(Boolean);
    let depth = 1;
    const cand = (d) => d === 1 ? segs[segs.length - 1] : segs[segs.length - d] + '/' + segs[segs.length - d + 1];
    let name = cand(depth);
    const taken = () => reg.some(x => String(x.name).toLowerCase() === name.toLowerCase());
    while (taken() && depth < segs.length) { depth++; name = cand(depth); }
    return name;
  }

  // ---- registry ------------------------------------------------------------
  async function loadRegistry() {
    try {
      const a = JSON.parse(await O().read(REG_PATH));
      const list = Array.isArray(a) ? a : [];
      // Backfill stable ids for pre-id entries (e.g. the legacy "test" project).
      let dirty = false;
      for (const p of list) { if (!p.id) { p.id = newId(); dirty = true; } }
      if (dirty) await saveRegistry(list);
      _cache = list;
      return list;
    } catch { _cache = []; return []; }
  }
  async function saveRegistry(list) {
    _cache = list;
    try {
      await O().write(REG_PATH, JSON.stringify(list, null, 2));
      Sandpie.events.emit('file:changed', REG_PATH);
    } catch (e) { console.warn('[projects] registry save failed:', e); }
  }
  // All projects for the picker: the default first, then the registry
  // newest-used first.
  async function list() {
    const reg = await loadRegistry();
    const rest = reg.slice().sort((a, b) => String(b.lastUsed || b.created || '').localeCompare(String(a.lastUsed || a.created || '')));
    return [defaultProject(), ...rest];
  }
  function cached() { return _cache ? _cache.slice() : null; }
  // The default project is synthesized, not stored in the registry - resolve it
  // here too so callers never have to special-case its id.
  function byId(id) { return id === 'default' ? defaultProject() : ((_cache || []).find(x => x.id === id) || null); }
  async function create(root, ns) {
    const reg = await loadRegistry();
    const existing = reg.find(x => norm(x.root) === norm(root));
    if (existing) return existing;
    const now = new Date().toISOString();
    const p = { id: newId(), name: _deriveName(root, reg), root, ns: ns || 'home', created: now, lastUsed: now };
    reg.push(p);
    await saveRegistry(reg);
    return p;
  }
  async function rename(id, name) {
    const reg = await loadRegistry();
    const p = reg.find(x => x.id === id);
    if (p && String(name || '').trim()) { p.name = String(name).trim(); await saveRegistry(reg); }
    return p;
  }
  async function remove(id) {
    if (id === 'default') return;   // the default project cannot be removed
    const reg = (await loadRegistry()).filter(x => x.id !== id);
    await saveRegistry(reg);
  }
  async function touch(id) {
    const reg = await loadRegistry();
    const p = reg.find(x => x.id === id);
    if (p) { p.lastUsed = new Date().toISOString(); await saveRegistry(reg); }
  }

  // ---- folder picker -------------------------------------------------------
  // Modal that browses the user's cloud storage (own space + team folders) and
  // resolves to { name, root, ns } — or null if cancelled. Reuses the share-modal
  // CSS. Navigation uses the sync provider's cloudList/listTeamFolders.
  function pickFolder() {
    return new Promise((resolve) => {
      const prov = P();
      const cloudName = (prov && prov.displayName) || 'cloud sync';
      if (!prov || !prov.isConnected || !prov.isConnected()) { alert(_pjT('Connect {x} first (Settings → Cloud sync).', { x: cloudName })); resolve(null); return; }
      let loc = null;   // { team:boolean, path:string } — null = the roots menu
      const back = document.createElement('div'); back.className = 'share-modal-back';
      back.innerHTML =
        '<div class="share-modal" data-chrome style="min-width:min(520px,92vw)">' +
          '<div class="share-modal-h">Choose a project folder</div>' +
          '<div class="proj-crumbs" style="font-size:.75rem;opacity:.8;margin-bottom:.4rem;word-break:break-all"></div>' +
          '<div class="proj-browser" style="max-height:46vh;overflow:auto;border:1px solid var(--sp-border);border-radius:6px"></div>' +
          '<div class="share-modal-btns" style="margin-top:.6rem">' +
            '<button class="ghost" data-act="cancel">Cancel</button>' +
            '<button class="ghost" data-act="newfolder">New folder here</button>' +
            '<button class="ghost share-primary" data-act="use">Use this folder</button>' +
          '</div>' +
          '<div class="share-modal-msg"></div>' +
        '</div>';
      document.body.appendChild(back);
      const crumbs = back.querySelector('.proj-crumbs');
      const browser = back.querySelector('.proj-browser');
      const msg = back.querySelector('.share-modal-msg');
      const useBtn = back.querySelector('[data-act="use"]');
      const newBtn = back.querySelector('[data-act="newfolder"]');
      const close = (val) => { back.remove(); resolve(val || null); };
      back.addEventListener('click', (e) => { if (e.target === back) close(null); });
      back.querySelector('[data-act="cancel"]').onclick = () => close(null);

      const rowEl = (label, onClick, isDir) => {
        const d = document.createElement('div');
        d.style.cssText = 'padding:.4rem .6rem;cursor:pointer;border-bottom:1px solid var(--sp-border);display:flex;gap:.4rem;align-items:center';
        d.innerHTML = (isDir ? '📁 ' : '') + esc(label);
        d.onmouseenter = () => d.style.background = 'var(--sp-accent-dim)';
        d.onmouseleave = () => d.style.background = '';
        d.onclick = onClick;
        return d;
      };

      async function renderRoots() {
        loc = null;
        crumbs.textContent = cloudName;
        useBtn.style.visibility = 'hidden'; newBtn.style.visibility = 'hidden';
        browser.replaceChildren();
        browser.appendChild(rowEl('My ' + cloudName, () => navigate({ team: false, path: '' }), true));
        browser.appendChild(rowEl('Team folders', async () => {
          msg.textContent = 'Loading team folders…';
          let depts = [];
          try { depts = (prov.listTeamFolders ? await prov.listTeamFolders() : []) || []; } catch (_) {}
          msg.textContent = '';
          browser.replaceChildren();
          browser.appendChild(rowEl('‹ back', renderRoots, false));
          if (!depts.length) browser.appendChild(rowEl('(no team folders)', () => {}, false));
          for (const t of depts) {
            const p = t.path || t.root || ('/' + (t.name || ''));
            browser.appendChild(rowEl(t.name || p, () => navigate({ team: true, path: p }), true));
          }
        }, true));
      }

      async function navigate(next) {
        loc = next;
        crumbs.textContent = (next.team ? 'Team ' : '') + (next.path || '/');
        useBtn.style.visibility = 'visible'; newBtn.style.visibility = 'visible';
        msg.textContent = 'Loading…';
        let entries = [];
        try { entries = (await prov.cloudList(next.path || '', false, { team: next.team })) || []; }
        catch (e) { msg.textContent = 'Error: ' + ((e && e.message) || e); return; }
        msg.textContent = '';
        browser.replaceChildren();
        if (next.path) browser.appendChild(rowEl('‹ up', () => navigate({ team: next.team, path: next.path.replace(/\/[^/]+$/, '') }), false));
        const dirs = entries.filter(e => (e.kind === 'folder' || e['.tag'] === 'folder'));
        dirs.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
        if (!dirs.length) browser.appendChild(rowEl('(no subfolders — you can Use this folder)', () => {}, false));
        for (const e of dirs) {
          const full = (e.path_display || e.path_lower || (next.path + '/' + e.name));
          browser.appendChild(rowEl(e.name, () => navigate({ team: next.team, path: full }), true));
        }
      }

      useBtn.onclick = async () => {
        if (!loc || !loc.path) { msg.textContent = 'Open a folder first (the ' + cloudName + ' root itself can\'t be a project).'; return; }
        const picked = { name: loc.path.split('/').filter(Boolean).pop(), root: loc.path, ns: loc.team ? 'team' : 'home' };
        // Register the project NOW, at the click: the home card, the sidebar group
        // and the selector list all read the folders.js registry, so they show it
        // immediately — even with zero conversations in it.
        try { if (window.SandpieFolders && SandpieFolders.regTouch) { await SandpieFolders.regTouch({ kind: 'cloud', path: picked.root, team: picked.ns === 'team' }); SandpieFolders.repaintAll(); } } catch (_) {}
        close(picked);
      };
      newBtn.onclick = async () => {
        if (!loc) { msg.textContent = 'Open a location first.'; return; }
        if (!prov.cloudMkdir) { msg.textContent = 'Folder creation not available on this provider.'; return; }
        const nm = ((await sandpiePrompt('New folder name:')) || '').trim();
        if (!nm) return;
        const full = (loc.path || '') + '/' + nm;
        msg.textContent = 'Creating…';
        try {
          await prov.cloudMkdir(full, { team: loc.team });
          msg.textContent = '';
          navigate({ team: loc.team, path: full });
        } catch (e) { msg.textContent = 'Create failed: ' + ((e && e.message) || e); }
      };

      navigate({ team: true, path: '' });   // start at the team root (most projects live there)
    });
  }

  // New-project flow: pick a folder (naming it inline in the same modal),
  // register it. Returns the created project (or null if cancelled). Binding to
  // the current conversation is the caller's job (conversations.js).
  async function newProjectFlow() {
    const picked = await pickFolder();
    if (!picked) return null;
    return await create(picked.root, picked.ns);
  }

  // Chrome i18n: English source + optional {x}/{y} vars -> the UI language.
  // Falls back to the English source when SandpieLanguage is not loaded.
  function ui(en, x, y) {
    try { const L = window.SandpieLanguage; if (L && typeof L.t === 'function') return L.t(en, { x: x, y: y }); } catch (_) {}
    let out = en;
    if (x !== undefined) out = out.split('{x}').join(String(x));
    if (y !== undefined) out = out.split('{y}').join(String(y));
    return out;
  }
  // ---- change_folder() consent modal ---------------------------------------
  // The change_folder() tool asks to move the conversation's writes to another
  // project folder. WRITE-ONLY trigger: reads never need this. Reuses the
  // share-modal chrome. Resolves to a text result for the tool round-trip.
  async function requestChange(target, reason, convId, curProj, curFolder) {
    target = String(target || '').trim(); reason = String(reason || '').trim();
    if (!target) return 'Error: change_folder: target is required.';
    // Singleton sweep: only ONE share-style modal may exist. A second request
    // while one is open would STACK overlays (the share-modal Cancel bug,
    // d54985b). Resolve any previous modal before opening this one.
    for (const prev of document.querySelectorAll('.share-modal-back')) {
      const prevClose = prev._shareClose;
      if (typeof prevClose === 'function') { try { prevClose(null); } catch (_) {} }
      else prev.remove();
    }
    const reg = await list();
    // folders.js keeps the REAL working-folder registry (ws/pc/cloud) - projects
    // created via the folder picker ("Folder on this PC..." etc.) live THERE,
    // not in this module's registry. Merge it in or every change_folder to such
    // a project reports "No such project".
    let regAll = reg;
    try {
      if (window.SandpieFolders && SandpieFolders.regLoad) await SandpieFolders.regLoad();
      const fr = (window.SandpieFolders && SandpieFolders.registry ? SandpieFolders.registry() : []) || [];
      const nrm = (s) => String(s || '').toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '');
      const have = new Set(reg.map((p2) => nrm(p2.root)));
      const extra = fr.filter((f) => f && f.path && !have.has(nrm(f.path))).map((f) => ({ id: f.id || (f.kind + ':' + nrm(f.path)), name: f.name || String(f.path).split('/').filter(Boolean).pop(), root: f.path, kind: f.kind, path: f.path }));
      if (extra.length) regAll = reg.concat(extra);
    } catch (_) {}
    const tLow = target.toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '');
    // A path on this PC (C:\…, \\server\share\…): a PC folder, never a workspace path.
    // It used to become the workspace project "projects/c:/users/…/documents", whose
    // Dropbox copy can't exist, so every command then failed with "no folder on this PC".
    const pcTarget = /^[a-z]:[\\/]/i.test(target) || /^\\\\[^\\]/.test(target);
    const dsk = (window.SandpieFolders && window.SandpieDesktop && SandpieDesktop.available && SandpieDesktop.available()) ? SandpieDesktop : null;
    if (pcTarget && !dsk) return 'Error: "' + target + '" is a folder on a PC; only the sandpie desktop app can work in one. Ask the user to open this chat in the desktop app, or pick a workspace project instead.';
    let match = null;
    if (pcTarget) {
      // only a PC project with that very path (no name or suffix guesses)
      match = regAll.find(p => p.kind === 'pc' && dsk.same(p.path || p.root, target)) || null;
    } else {
      match = regAll.find(p => (p.name || '').toLowerCase() === tLow) || null;
      if (!match) match = regAll.find(p => { const r = String(p.root || '').toLowerCase().replace(/\\/g, '/').replace(/\/+$/, ''); return r && (tLow.endsWith(r) || r.endsWith(tLow)); }) || null;
    }
    // A PC folder not approved yet: the desktop app's OWN yes/no box is the only prompt
    // (the page may not widen the write fence by itself; no folder window either).
    if (pcTarget && !dsk.approved(target)) {
      if (!dsk.canApprove || !dsk.canApprove()) return 'Error: this desktop app version cannot switch to a folder on this PC by itself yet (it updates itself on restart). Ask the user to pick "' + target + '" with the folder chip under the message box.';
      let real;
      try { real = await dsk.approveFolder(target, reason); }
      catch (e) { return 'Error: the folder did not change: ' + String((e && e.message) || e).replace(/^[A-Z_]+: /, '') + '. Tell the user; do not retry without an explicit user request.'; }
      if (!real) return 'Error: the user declined the folder change — keep writing to the current folder. Do not retry without an explicit user request.';
      const folder = { kind: 'pc', path: real };
      try { await SandpieFolders.regTouch(folder); } catch (_) {}
      const nm = String(real).split(/[\\/]/).filter(Boolean).pop() || real;
      return { ok: true, id: 'pc:' + SandpieFolders.deviceId() + ':' + String(real).toLowerCase(), name: nm, folder };
    }
    return new Promise((resolve) => {
      const back = document.createElement('div'); back.className = 'share-modal-back';
      const curName = (curProj && curProj.name) || 'default';
      // Folder spec to move the conversation to on accept: a ws project's path,
      // a pc project as its pc marker, a cloud one as its cloud ref. null = the
      // project has no usable folder here (accept then binds the chip only).
      const _mPath = match ? (match.path || match.root || '') : '';
    const projFolder = match ? (match.kind === 'pc' ? { kind: 'pc', path: _mPath } : match.kind === 'cloud' ? { kind: 'cloud', path: _mPath, team: !!match.team } : (_mPath ? { kind: 'ws', path: _mPath } : null)) : null;
      back.innerHTML =
        '<div class="share-modal" data-chrome style="min-width:min(480px,92vw)">' +
          '<div class="share-modal-h">' + esc('Switch project folder?') + '</div>' +
          '<div style="font-size:.85rem;line-height:1.5;padding:.2rem 0 .4rem">' +
            esc(ui('Move this conversation\'s working folder to the project “{x}”?', (match && match.name) || target)) + '<br>' +
            (match ? '<span style="opacity:.75">' + esc(ui('Project folder: {x}', match.root || match.path || '')) + '</span><br>' : '') +
            '<span style="opacity:.75">' + esc(ui('Current folder: {x}', curFolder ? (curFolder.kind === 'pc' ? (curFolder.path + ' (on this PC)') : curFolder.kind === 'cloud' ? (curFolder.path + ' (cloud)') : curFolder.path) : ui('none yet — an auto folder is created on first write'))) + '</span>' +
          '</div>' +
          '<div class="share-opt share-dim" data-no-i18n style="font-size:.8rem;border-left:2px solid var(--sp-border);padding-left:.5rem;margin:.2rem 0 .4rem"><b>' + esc(ui('Why:')) + '</b> ' + esc(reason) + '</div>' +
          '<div class="share-modal-msg" style="font-size:.8rem"></div>' +
          '<div class="share-modal-btns"><button class="ghost" data-act="deny">' + esc(ui('Deny')) + '</button><button class="ghost share-primary" data-act="accept">' + esc(ui('Accept')) + '</button></div>' +
        '</div>';
      document.body.appendChild(back);
      const msg = back.querySelector('.share-modal-msg');
      const acceptBtn = back.querySelector('[data-act="accept"]');
      let settled = false;
      const close = (val) => {
        if (settled) return; settled = true;
        back.remove(); resolve(val);
      };
      back._shareClose = close;
      back.addEventListener('click', (e) => { if (e.target === back) close('Error: the user declined the folder change — keep writing to the current folder. Do not retry without an explicit user request.'); });
      back.querySelector('[data-act="deny"]').onclick = () => close('Error: the user declined the folder change — keep writing to the current folder. Do not retry without an explicit user request.');
      if (match) {
        msg.textContent = ui('Existing project — {x} ({y})', match.name, match.root || '');
      } else if (pcTarget) {
        msg.textContent = ui('Folder on this PC: {x}', target);
      } else {
        msg.textContent = ui('Will create a new project "{x}" on Accept', target);
      }
      acceptBtn.onclick = async () => {
        try {
          let proj = match, folder = projFolder;
          if (pcTarget) {
            // approved already (an unapproved one was asked about above, by the desktop app)
            const real = dsk.approved(folder ? folder.path : target) || dsk.approved(target);
            if (!real) { close('Error: the folder "' + target + '" is no longer approved on this PC. Ask the user to pick it with the folder chip under the message box.'); return; }
            folder = { kind: 'pc', path: real };
            try { await SandpieFolders.regTouch(folder); } catch (_) {}
            const key = 'pc:' + SandpieFolders.deviceId() + ':' + String(real).toLowerCase();
            const nm = String(real).split(/[\\/]/).filter(Boolean).pop() || real;
            proj = (proj && proj.kind === 'pc' && dsk.same(proj.path || proj.root, real)) ? proj : { id: key, name: nm, root: real, kind: 'pc', path: real };
          } else if (!proj) {
            // no registry match — create it AUTOMATICALLY on Accept (the modal itself
            // is the consent step; the model never needs a create flag). Created
            // from the target string. A cloud-style target (starts with '/') becomes a
            // team-namespace cloud project; anything else is a workspace path.
            const root = tLow.startsWith('/') ? target : (tLow.startsWith('projects/') ? target : 'projects/' + tLow);
            proj = await create(root, tLow.startsWith('/') ? 'team' : 'home');
            folder = tLow.startsWith('/') ? { kind: 'cloud', path: root, team: true } : { kind: 'ws', path: root };
          }
          if (proj.id) await touch(proj.id);   // folders.js-merged entries have no projects.json id to touch
          close({ ok: true, id: proj.id, name: proj.name, folder: folder });
        } catch (e) { msg.textContent = 'Error: ' + ((e && e.message) || e); }
      };
    });   // resolves {ok, id, name} on accept, or the deny text
  }

  window.SandpieProjects = {
    REG_PATH, loadRegistry, saveRegistry, list, cached, byId, defaultProject,
    create, rename, remove, touch, pickFolder, newProjectFlow, requestChange,
  };
})();
