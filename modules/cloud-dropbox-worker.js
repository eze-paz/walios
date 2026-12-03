// cloud-dropbox-worker.js — the Dropbox implementation of the WORKER-SIDE cloud
// client (`self.SandpieCloud`, contract: @typedef SandpieCloudWorkerClient in
// modules/core.js). Loaded with importScripts() into sandpie-worker.js, every
// pyodide-worker.js and the walios OPFS bridge (walios/opfs-worker.js) — the page
// names this file in the provider config it posts ({type:'cloud-config',
// provider:{workerModule: '/modules/cloud-dropbox-worker.js?v=N', ...}}), so the
// worker cores hold no provider-specific code or strings: a second provider ships
// its own module implementing the same object.
//
// Plain classic script on purpose (importScripts, no modules). Assigns onto the
// global instead of exporting.
//
// Dropbox specifics kept here, out of the cores:
//  - Two namespaces. The workspace lives in the user's HOME namespace (no
//    Dropbox-API-Path-Root header). Team/department folders (/R+D+I …) are reached
//    with the TEAM root namespace header — `team:true` on list/search/stat/download.
//  - Downloads go get_temporary_link → plain GET: /2/files/download's 200 answer
//    carries no CORS headers, the temp link does.
//  - Dropbox-API-Arg is an HTTP header and must be ASCII: non-ASCII path chars are
//    escaped as \uXXXX.
//  - A folder copied INTO the workspace from the team space needs a server-side
//    copy_v2 whose destination is written as "ns:<home namespace id>/…".
(function (g) {
  'use strict';

  const API = 'https://api.dropboxapi.com';
  const CONTENT = 'https://content.dropboxapi.com';

  let _cfg = null;    // the provider config object the page posted (or null = disconnected)

  function auth() { return (_cfg && _cfg.auth) || {}; }
  function connected() { return !!(_cfg && _cfg.auth && _cfg.auth.token); }
  function workingRoot() { return String((_cfg && _cfg.workingRoot) || '').replace(/\/+$/, ''); }
  function teamParent() { return String((_cfg && _cfg.teamParent) || ''); }
  function displayName() { return (_cfg && _cfg.displayName) || 'Dropbox'; }
  function id() { return (_cfg && _cfg.id) || 'dropbox'; }

  // provider.auth is null while disconnected: the name/module are known, calls refuse.
  function configure(provider) { _cfg = provider || null; }

  // Headers for a call. team:false (default) = the home namespace (workspace
  // paths); team:true = the team-space root namespace (department folders).
  function tokenHeaders({ json = true, team = false } = {}) {
    const a = auth();
    const h = { Authorization: 'Bearer ' + (a.token || '') };
    if (json) h['Content-Type'] = 'application/json';
    const ns = team ? a.teamRoot : a.pathRoot;
    if (ns) h['Dropbox-API-Path-Root'] = JSON.stringify({ '.tag': 'root', root: ns });
    return h;
  }
  function apiArg(obj) {
    return JSON.stringify(obj).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  }
  function err(msg, status, extra) {
    const e = new Error(msg);
    if (status != null) e.status = status;
    return Object.assign(e, extra || {});
  }
  // The token here is a COPY the page posted. It expires (~4 h) and only the page can
  // refresh it: on a 401 the host worker's refreshAuth hook asks the page for a fresh
  // one (it arrives through configure()), then the call is made once more.
  // (2026-11-02..05: "files/search_v2 failed (401): expired_access_token" for users
  // whose page had made no Dropbox call for hours.)
  let refreshing = null;
  async function authed(send) {
    let res = await send();
    if (res.status !== 401 || typeof g.SandpieCloud.refreshAuth !== 'function') return res;
    if (!refreshing) refreshing = Promise.resolve().then(() => g.SandpieCloud.refreshAuth()).catch(() => {}).finally(() => { refreshing = null; });
    await refreshing;
    return send();
  }
  async function rpc(path, body, { team = false } = {}) {
    const res = await authed(() => fetch(API + path, { method: 'POST', headers: tokenHeaders({ json: true, team }), body: JSON.stringify(body) }));
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      const notFound = res.status === 409 && /not_found/.test(txt);
      throw err(displayName() + ' ' + path.replace(/^\/2\//, '') + ' failed (' + res.status + '): ' + txt.slice(0, 300), res.status, { notFound, retryable: res.status === 429 || res.status >= 500 });
    }
    return res.json();
  }
  const mapRow = (e) => ({
    path: e.path_display || e.path_lower,
    pathLower: e.path_lower,
    name: e.name,
    kind: e['.tag'] === 'folder' ? 'directory' : 'file',
    size: e.size,
    rev: e.rev,
    cloudMtime: e.client_modified || e.server_modified,
  });

  // ---- listing ---------------------------------------------------------------
  // rows [{path, pathLower, name, kind:'file'|'directory', size, cloudMtime}];
  // rows.capped = true when `cap` stopped the pagination (more remained).
  async function list(absPath, { recursive = false, team = false, cap = 0 } = {}) {
    const body = { path: absPath === '/' ? '' : (absPath || ''), recursive: !!recursive, include_mounted_folders: false, include_deleted: false, include_has_explicit_shared_members: false, limit: cap ? Math.min(999, Math.max(1, cap)) : 2000 };
    let data = await rpc('/2/files/list_folder', body, { team });
    let entries = data.entries || [];
    while (data.has_more && (!cap || entries.length < cap)) {
      data = await rpc('/2/files/list_folder/continue', { cursor: data.cursor }, { team });
      entries = entries.concat(data.entries || []);
    }
    const capped = !!(cap && data.has_more);
    if (cap && entries.length > cap) entries = entries.slice(0, cap);
    const rows = entries.map(mapRow);
    rows.capped = capped;
    return rows;
  }

  // ---- search ------------------------------------------------------------------
  // Keyword search over names + text contents (files/search_v2). → {paths, hasMore}
  async function search(query, { path = '', filenameOnly = false, extensions = null, team = false, maxResults = 1000 } = {}) {
    const opts = { path: path || '', max_results: Math.min(1000, Math.max(1, maxResults)), file_status: 'active', filename_only: !!filenameOnly };
    if (Array.isArray(extensions) && extensions.length) opts.file_extensions = extensions;
    const data = await rpc('/2/files/search_v2', { query, options: opts }, { team });
    const matches = Array.isArray(data.matches) ? data.matches : [];
    const paths = matches.map((m) => { const md = (m.metadata && m.metadata.metadata) || m.metadata || {}; return md.path_display || md.path_lower || ''; }).filter(Boolean);
    return { paths: paths.sort(), hasMore: !!data.has_more };
  }

  // ---- metadata ----------------------------------------------------------------
  // null when the path does not exist; throws on a transport/auth error.
  async function stat(absPath, { team = false } = {}) {
    try { return mapRow(await rpc('/2/files/get_metadata', { path: absPath }, { team })); }
    catch (e) { if (e && e.notFound) return null; throw e; }
  }

  // ---- bytes -------------------------------------------------------------------
  async function tempLink(absPath, { team = false } = {}) {
    return (await rpc('/2/files/get_temporary_link', { path: absPath }, { team })).link;
  }
  async function download(absPath, { team = false } = {}) {
    const link = await tempLink(absPath, { team });
    const dl = await fetch(link, { method: 'GET' });
    if (!dl.ok) throw err('download ' + absPath + ' returned ' + dl.status, dl.status);
    return new Uint8Array(await dl.arrayBuffer());
  }
  // Synchronous variant (blocking XHR — Worker only): the Pyodide open() hook
  // faults a cloud-only file in INLINE, so it cannot await.
  function downloadSync(absPath, { team = false } = {}) {
    const x1 = new XMLHttpRequest();
    x1.open('POST', API + '/2/files/get_temporary_link', false);
    const h = tokenHeaders({ json: true, team });
    for (const k in h) x1.setRequestHeader(k, h[k]);
    x1.send(JSON.stringify({ path: absPath }));
    if (x1.status !== 200) throw err('get_temporary_link ' + x1.status, x1.status, { notFound: x1.status === 409 });
    const link = JSON.parse(x1.responseText).link;
    const x2 = new XMLHttpRequest();
    x2.open('GET', link, false);
    let ab = true;
    try { x2.responseType = 'arraybuffer'; } catch (_) { ab = false; }
    if (!ab) { try { x2.overrideMimeType('text/plain; charset=x-user-defined'); } catch (_) {} }
    x2.send();
    if (x2.status !== 200) throw err('download ' + x2.status, x2.status);
    if (ab && x2.response) return new Uint8Array(x2.response);
    const s = x2.responseText, b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
    return b;
  }
  // Overwrite upload. Throws with e.retryable on 429/5xx so the caller can retry.
  async function upload(absPath, bytes, { team = false } = {}) {
    const res = await authed(() => fetch(CONTENT + '/2/files/upload', {
      method: 'POST',
      headers: Object.assign(tokenHeaders({ json: false, team }), { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': apiArg({ path: absPath, mode: 'overwrite', mute: true, autorename: false }) }),
      body: bytes,
    }));
    if (!res.ok) throw err('upload ' + absPath + ' refused (' + res.status + ')', res.status, { retryable: res.status === 429 || res.status >= 500, retryAfterS: Number((res.headers && res.headers.get && res.headers.get('Retry-After')) || 0) });
    return mapRow(await res.json().catch(() => ({ path_display: absPath, '.tag': 'file' })));
  }

  // ---- changes outside the workspace (a conversation's cloud folder) --------------
  // Recursive delete; resolves false when the path did not exist.
  async function remove(absPath, { team = false } = {}) {
    try { await rpc('/2/files/delete_v2', { path: absPath }, { team }); return true; }
    catch (e) { if (e && e.status === 409 && /not_found/.test(e.message)) return false; throw e; }
  }
  // Create a folder (parents included); an existing folder is fine.
  async function mkdir(absPath, { team = false } = {}) {
    try { return mapRow((await rpc('/2/files/create_folder_v2', { path: absPath, autorename: false }, { team })).metadata || { path_display: absPath, '.tag': 'folder' }); }
    catch (e) { if (e && e.status === 409 && /conflict/.test(e.message)) return null; throw e; }
  }
  // files/restore: the file becomes revision `rev` again (a NEW revision, so it is undoable).
  async function restoreRev(absPath, rev, { team = false } = {}) { return mapRow(await rpc('/2/files/restore', { path: absPath, rev }, { team })); }
  // Bytes of one revision (get_temporary_link takes "rev:<id>").
  async function downloadRev(rev, { team = false } = {}) { return download('rev:' + rev, { team }); }

  // ---- server-side copy into the workspace ----------------------------------
  // Source: anywhere the user can read (team space, searched with team:true).
  // Destination: <workingRoot>/<rel> in the HOME namespace — across namespaces the
  // destination must be spelled "ns:<home id>/…" under the team path-root.
  async function copyIntoWorkspace(absFrom, rel) {
    const a = auth(), wr = workingRoot();
    if (!wr) throw err('workspace root not resolved yet');
    const r = String(rel || '').replace(/^\/+/, '');
    const toPath = (a.teamRoot && a.homeNs) ? ('ns:' + a.homeNs + wr + '/' + r) : (wr + '/' + r);
    const data = await rpc('/2/files/copy_v2', { from_path: absFrom, to_path: toPath, autorename: true }, { team: true });
    return mapRow((data && data.metadata) || { path_display: wr + '/' + r, name: r.split('/').pop() });
  }

  // refreshAuth: set by the host worker (sandpie-worker.js) — resolves once the page has
  // posted a fresh config. Kept across re-loads of this module.
  const keepRefresh = g.SandpieCloud && g.SandpieCloud.refreshAuth;
  g.SandpieCloud = { configure, connected, id, displayName, workingRoot, teamParent, tokenHeaders, list, search, stat, tempLink, download, downloadSync, upload, remove, mkdir, restoreRev, downloadRev, copyIntoWorkspace, refreshAuth: keepRefresh || null };
})(typeof self !== 'undefined' ? self : globalThis);
