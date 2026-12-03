/* =============================================================================
   modules/dropbox.js — Full-Dropbox sync provider.

   The app's sole cloud-sync provider (the former App-folder modules/dropbox.js
   was removed 2026-06-18). Registers a Sandpie sync provider + its cloud-sync
   settings panel. Self-contained: its own dbx* transport + a `dbxfull-*`
   localStorage namespace.

   Requires the user's Dropbox app to be **Full Dropbox** access type with scopes:
     account_info.read, files.metadata.read, files.content.read, files.content.write

   Model
   -----
   - The user's OWN working files (the OPFS root: conversations, scripts, …) sync
     TWO-WAY into /sandpie in the user's OWN Dropbox — i.e. their HOME namespace,
     with NO Dropbox-API-Path-Root header. On a team space that home namespace is
     the member's personal folder (what shows as /<Member Name>/sandpie from the
     team root), so each user's workspace is physically private to them. That
     folder is the ONLY place the sync engine ever writes.
     (Was: <teamParent>/<email-local-part>/ under the team-space root namespace;
      that legacy layout was imported into each member's personal folder long ago.)
   - The TEAM path-root is still used, but ONLY for the sharing hub and for
     cloud browse/search (`team: true` on the transport helpers). Sync never
     touches it. Everything team-scoped hangs off teamParent(), default
     /R+D+I/sandpie (overridable; the deployment's GET /config dropboxParent
     supplies the org default).
   - NOTHING else syncs by default (full Dropbox can be 100s of GB). In on-demand
     ("dehydrated") mode the working folder is browsed/hydrated lazily instead of
     bulk-downloaded.
   ============================================================================= */
(function () {
  'use strict';
  if (!window.Sandpie) { console.warn('[dropbox] no Sandpie host — disabled'); return; }
  if (!self.SandpieDbxToken) { console.error('[dropbox] modules/dbx-token.js must load first — disabled'); return; }
  if (!self.SandpieDbxSyncState) { console.error('[dropbox] modules/dbx-syncstate.js must load first — disabled'); return; }

  const PROVIDER_ID = 'dropbox';
  const PROVIDER_NAME = 'Dropbox';                      // what the UI and the tool prompts call this provider
  const WORKER_MODULE = '/modules/cloud-dropbox-worker.js?v=3';   // the worker-side client (self.SandpieCloud) — bump with the file
  // ---- persistent state (dbxfull-* namespace) -------------------------------
  const TOKENS_KEY = self.SandpieDbxToken.TOKENS_KEY;   // shared with /walios (modules/dbx-token.js)
  const PKCE_KEY   = 'dbxfull-pkce';
  const ROOT_KEY   = 'dbxfull-working-root';
  const STATE_KEY  = self.SandpieDbxSyncState.STATE_KEY;   // shared with /walios (modules/dbx-syncstate.js)
  const INDEX_KEY  = 'dbxfull-cloud-index';
  const CURSOR_KEY = 'dbxfull-cursor';
  const APPKEY_CFG = 'dbxfull-appkey';
  // ---- FIXED LAYOUT. Deliberately not configurable ------------------------
  // Both roots are part of the org's agreed structure, not a per-user preference:
  // a workspace somewhere unexpected is invisible to nobody but its owner, and a
  // mistyped team root silently detaches someone from every department hub. Change
  // them here, not in the UI.
  const DEFAULT_WSROOT = '/sandpie';            // personal workspace, in the user's own Dropbox
  const DEFAULT_TEAM_PARENT = '/IA';            // team-folders root; one folder per department (IA/R+D+I, …)
  const HUB_DIR = 'shared-hub';                 // per-department hub dir name (lowercase; must match sharing.js)
  const MAX_TEAM_FOLDERS = 50;                  // sanity bound on a misconfigured team root
  const AUTOCONN_OPTOUT = 'dbxfull-no-autoconnect';   // localStorage: set on explicit Disconnect
  const AUTOCONN_TRIED  = 'dbxfull-autoconn-tried';   // sessionStorage: per-session auto-connect loop guard
  const NS_KEY     = 'dbxfull-pathroot';        // team-space root namespace id ('' when root === home)
  const HOMENS_KEY = 'dbxfull-homens';          // home namespace id — needed for cross-namespace `ns:` paths
  const NS_VER_KEY = 'dbxfull-ns-ver';          // detection-logic version; bump ⇒ force a one-time re-fetch
  const EMAIL_KEY  = 'dbxfull-email';           // cached account email (sharing identity + legacy root)
  const SIG_KEY    = 'dbxfull-target-sig';      // namespace|path signature; change ⇒ reset sync state
  const NS_DETECT_VER = '3';                    // 2: detect via root !== home. 3: also capture home_namespace_id.
  const DEHYDRATED_KEY = 'dbxfull-dehydrated';  // DEPRECATED: on-demand is now the default when connected
  const PENDING_KEY    = 'dbxfull-pending';       // uploaded-but-not-yet-cursor-confirmed paths (protect from cleanup)
  const LAST_SYNC_KEY = 'dbxfull-last-sync-ts';   // Date.now() after each successful sync (device-switch detection)
  const SYNC_RUN_KEY  = 'dbxfull-sync-run-ts';    // Date.now() when ANY tab last finished a sync (ok or not): paces the timer across tabs
  const FLUSH_KEY     = 'dbxfull-flush-ts';       // Date.now() when a pre-reload flush pushed our work (pre-paint gate)
  // Provider-NEUTRAL mirrors of the three facts sandpie.html's pre-paint splash gate
  // reads before any module runs (it cannot ask the provider): connected? last sync?
  // last pre-reload flush? Every provider writes these same keys (core.js: SYNC_GATE_KEYS).
  const GATE = (window.Sandpie && Sandpie.SYNC_GATE_KEYS) || { connected: 'sandpie-sync-connected', lastSync: 'sandpie-sync-last-ts', flush: 'sandpie-sync-flush-ts' };
  function mirrorGate() { try { if (tokens()) localStorage.setItem(GATE.connected, PROVIDER_ID); else localStorage.removeItem(GATE.connected); } catch (_) {} }
  const EXEMPT_PREFIXES = ['sandpie/conversations', 'sandpie/memory', 'sandpie/config', 'sandpie/routines', 'sandpie/shared-installed', 'sandpie/shared-incoming', 'sandpie/secrets/vault'];   // app metadata: always eagerly synced + never dehydrate-purged. memory MUST be exempt: it's injected into every system prompt page-side (memory.js list()/systemBlock read local OPFS directly, NOT via the worker's lazy hydration), so purging it locally silently breaks recall. sandpie/config holds pins.json (read page-side at boot by pins.js — same reason). sandpie/routines: routines.js reads every routine page-side to schedule it. sandpie/secrets/vault: secrets.js decrypts every record at boot to scrub and substitute (encrypted, small).
  // The personal workspace sync must NOT mirror the hub-managed subtree: every
  // device installs it from the TEAM hub (sharing.js), and a second authority
  // here — pushing/pulling the user's own mirror of it — resurrected
  // uninstalled artifacts and ping-ponged copies between devices. Still listed
  // in EXEMPT_PREFIXES (never dehydrate-purged); just invisible to push, pull,
  // cleanup passes and the file:changed/file:deleted reactions.
  const NOSYNC_PREFIX = 'sandpie/shared-installed';
  // SSH private keys are local-only: never uploaded in plain text, never pulled, never
  // cleaned up as orphans. Their values live encrypted in the secrets vault, which puts
  // the file back on each device (secrets.js sshSync). Public keys, known_hosts, config
  // and authorized_keys hold nothing secret and sync as usual.
  // git's transient files are local-only too: lock files (index.lock, refs/heads/x.lock,
  // packed-refs.lock), temp objects and packs, a receive's quarantine, gc.pid. Uploading them
  // churned the cloud on every commit, and a device that pulled a stale index.lock found its
  // repo "locked by another git process".
  const GIT_TRANSIENT = /(^|\/)\.git\/(?:.*\.lock|gc\.pid|objects\/(?:[0-9a-f]{2}\/)?tmp_[^/]*|objects\/pack\/(?:tmp_|\.tmp-)[^/]*|objects\/incoming-[^/]+\/.*)$/i;
  const isLocalOnlyRel = (p) => { const r = String(p).replace(/^\/+/, ''); return /^\.ssh\/(?!.*\.pub$)(?!(?:known_hosts(?:\.old)?|config|authorized_keys|environment)$)[^/]+$/i.test(r) || GIT_TRANSIENT.test(r); };
  // Conversation scratch (.work/ at any depth) is NOT INDEXED (2026-11-20): it was 45,777 of the
  // 58,061 entries every device listed and kept (toolchains, clones, build trees). It still
  // uploads when written, and the worker's file tools reach it on another device by live listing
  // and download (they never needed the index). Without an index entry the cleanup passes could
  // not tell it from a remote deletion, so they never touch it; nor the pending set (no listing
  // ever confirms it) or the 24 h purge (which walks the index).
  const isWorkRel = (p) => /(^|\/)\.work(\/|$)/i.test(String(p).replace(/^\/+/, ''));
  const isNoSyncRel = (p) => { const r = String(p).replace(/^\/+/, ''); return r === NOSYNC_PREFIX || r.startsWith(NOSYNC_PREFIX + '/') || isLocalOnlyRel(r); };
  // Paths this module is writing right now (downloads/hydration). opfs.write emits
  // file:changed for EVERY write, which is what finally makes user edits upload —
  // but our own downloads must not be mistaken for edits and pushed straight back.
  const _pulling = new Set();
  const DBX_REDIRECT = location.origin + location.pathname;

  // ===========================================================================
  //  Transport  (own copy; full-Dropbox absolute paths)
  // ===========================================================================
  function dbxRoute(url) {
    // Browser → Dropbox directly. Dropbox supports CORS across the API (the PKCE
    // token endpoint, the RPC endpoints, and the content endpoints), so no server
    // hop is needed. The previous build prefixed a server-side /proxy/ (shared
    // with the LLM proxy via the AI provider's #proxyUrl field), but the thin
    // sandpie-server has no /proxy/ route — and proxying would route the user's
    // Dropbox access token through our server. Going direct keeps that token in
    // the browser. If a deployment's egress truly can't reach *.dropboxapi.com,
    // reintroduce a proxy hop here, decoupled from the AI provider's proxyUrl.
    return url;
  }
  function b64url(buf) {
    return btoa(String.fromCharCode(...new Uint8Array(buf)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  }
  async function pkceChallenge() {
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return { verifier, challenge: b64url(hash) };
  }
  // ---- transport pacing + resilience --------------------------------------
  // Dropbox rate-limits aggressively (429 "too_many_requests"), and a 429 comes
  // back WITHOUT the CORS Access-Control-Allow-Origin header, so the browser
  // reports it as a CORS failure rather than a status. When a noisy client (the
  // boot-time sandpie/scripts prune deleting hundreds of files) fires delete_v2
  // back-to-back, they ALL hit the limit and ALL look like network errors.
  // Two rules make it self-healing, for EVERY Dropbox endpoint in this module
  // (RPC api(), token refresh, content-API uploads, temp-link downloads):
  //   1. PACE: max DBX_MAX_CONCURRENT in flight, >= DBX_GAP_MS between request
  //      starts. On 429 the gap widens adaptively (x1.6 up to DBX_GAP_MAX_MS)
  //      and only tightens again once traffic is healthy.
  //   2. RETRY: transient failures (429/5xx/408/425, and fetch-throws — which
  //      include the CORS-masked 429s) are retried with exponential backoff.
  //      Permanent 4xx (400/401/403/404/409...) return to the caller untouched.
  // The one exception: the OAuth code exchange (raw fetch) — one-shot, and its
  // failures are permanent invalid_grant errors, never transient.
  const DBX_MAX_CONCURRENT = 4;
  const DBX_GAP_MS = 120;          // normal min spacing between request starts (~8/s)
  const DBX_GAP_MAX_MS = 3000;
  const DBX_MAX_RETRIES = 4;       // attempts total = 1 + this
  const DBX_RETRY_BASE_MS = 400;   // 0.4s -> 0.8s -> 1.6s -> 3.2s (+jitter)
  let _dbxActive = 0;
  let _dbxLastStart = 0;
  let _dbxGapMs = DBX_GAP_MS;
  const _dbxSleep = (ms) => new Promise(r => setTimeout(r, ms));
  async function dbxFetch(url, init = {}, { retries = DBX_MAX_RETRIES } = {}) {
    const streamBody = !!(init.body && typeof init.body.getReader === 'function');   // streams are consumed on first attempt — never re-send
    for (let attempt = 0; ; attempt++) {
      // Claim a slot: bounded concurrency + min spacing between request starts.
      // The claim is synchronous after the while, so no interleaving can push us
      // past the cap.
      while (!(_dbxActive < DBX_MAX_CONCURRENT && Date.now() - _dbxLastStart >= _dbxGapMs)) await _dbxSleep(40);
      _dbxActive++;
      _dbxLastStart = Date.now();
      let res;
      try {
        res = await fetch(url, init);
      } catch (e) {
        _dbxActive--;
        if (e && e.name === 'AbortError') throw e;   // caller cancelled — don't retry
        if (streamBody || attempt >= retries) throw e;   // fetch-throw = network flap or CORS-masked 429
        console.warn('[dropbox] dbxFetch retry (network/CORS):', url);
        await _dbxSleep(Math.min(4000, DBX_RETRY_BASE_MS * Math.pow(2, attempt) + Math.random() * 200));
        continue;
      }
      _dbxActive--;
      if (res.ok) {
        if (_dbxGapMs > DBX_GAP_MS) _dbxGapMs = Math.max(DBX_GAP_MS, Math.round(_dbxGapMs / 1.4));   // healthy again -> tighten stepwise
        return res;
      }
      const status = res.status;
      if ((status !== 429 && status !== 408 && status !== 425 && status < 500) || attempt >= retries) return res;   // permanent 4xx -> caller handles
      if (status === 429) _dbxGapMs = Math.min(DBX_GAP_MAX_MS, _dbxGapMs * 1.6);   // rate-limited -> widen spacing
      console.warn(`[dropbox] dbxFetch retry (HTTP ${status}):`, url);
      await _dbxSleep(Math.min(4000, DBX_RETRY_BASE_MS * Math.pow(2, attempt) + Math.random() * 200));
    }
  }

  // The read/refresh half lives in modules/dbx-token.js, shared with
  // /walios/terminal.html. It used to be duplicated, and the copies drifted: this
  // one refreshed an expired token, walios read `access_token` and ignored
  // `expires_at` -- so the shell usually held a dead token, and opfs-worker hides
  // every cloud-only file when it cannot hydrate, making a directory of dehydrated
  // files list EMPTY. One implementation, so that cannot happen again.
  const DbxToken = self.SandpieDbxToken;
  function tokens() { return DbxToken.read(); }
  // Web apps listen on BroadcastChannel('sandpie-files') for files that changed, instead of
  // polling: { type: 'files-changed', paths: [workspace paths], from: 'cloud' | 'local' }.
  // 'cloud' = changed or deleted in Dropbox by someone/somewhere else; 'local' = written in
  // this browser (a page's PUT, an agent's command). sharing.js announces team-app files.
  let _filesBc = null;
  function _announceFiles(paths, from) {
    const list = [...new Set((paths || []).filter((p) => typeof p === 'string' && p))];
    if (!list.length) return;
    try { (_filesBc || (_filesBc = new BroadcastChannel('sandpie-files'))).postMessage({ type: 'files-changed', paths: list, from }); } catch (_) {}
  }
  try { (typeof window !== 'undefined' ? window : self).SandpieAnnounceFiles = _announceFiles; } catch (_) {}
  async function accessToken({ force = false } = {}) {
    const before = tokens();
    const tok = await DbxToken.accessToken({ fetchImpl: (u, i) => dbxFetch(dbxRoute(u), i), force });
    // Same as before: a refresh has to reach the worker, which holds its own copy.
    if (!before || before.access_token !== tok) pushCloudConfigToWorker();
    return tok;
  }
  // TEAM-scoped calls only. The default API behavior — no header — resolves paths
  // against the member's HOME namespace, which is where the personal workspace now
  // lives; that is the default for every transport helper below. Pass `team: true`
  // to reach team/department folders (e.g. /R+D+I) instead: the sharing hub and
  // cloud browse/search. No-op on a non-team account (no team root namespace).
  // `ns` roots the call at an arbitrary namespace instead. A shared folder IS a
  // namespace (the spec has `alias SharedFolderId = NamespaceId`), so passing a
  // shared_folder_id here reads that folder IN PLACE — no mounting, nothing added
  // to the user's Dropbox. Membership is the only gate; PathRootError.no_permission
  // is what you get without it.
  function pathRootHeader({ team = false, ns = '' } = {}) {
    if (ns) return { 'Dropbox-API-Path-Root': JSON.stringify({ '.tag': 'namespace_id', namespace_id: String(ns) }) };
    const t = localStorage.getItem(NS_KEY);
    return (team && t) ? { 'Dropbox-API-Path-Root': JSON.stringify({ '.tag': 'root', root: t }) } : {};
  }
  function pathRootHeaderObj() { return pathRootHeader({ team: true }); }
  // Dropbox-API-Arg travels in an HTTP header, which must be ASCII. Escape every
  // non-ASCII char as \uXXXX (Dropbox un-escapes server-side) — otherwise a path
  // with accents (e.g. "DOCUMENTACIÓ", "Pràctiques") is sent as raw Latin-1 and
  // the request is rejected (empty 401 at the proxy). Paths in JSON *bodies* are
  // unaffected, which is why upload/list worked and only download broke.
  function apiArg(obj) {
    return JSON.stringify(obj).replace(/[^\x00-\x7F]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  }
  async function api(path, body, { team = false, ns = '', signal } = {}) {
    const token = await accessToken();
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    Object.assign(headers, pathRootHeader({ team, ns }));
    const res = await dbxFetch(dbxRoute('https://api.dropboxapi.com' + path), {
      method: 'POST', headers, body: JSON.stringify(body), signal,
    });
    if (!res.ok) throw new Error(`Dropbox ${path}: ${res.status} ${await res.text()}`);
    return await res.json();
  }
  // DeletedMetadata sometimes lacks path_display (only path_lower). Fallback so
  // deletion entries survive `cloudToRel` and actually remove items from index.
  // sharingInfo carries no_access / traverse_only, which is how Dropbox tells us the
  // user can see a folder exists but isn't a member — the basis of the team picker.
  const mapEntry = e => ({ name: e.name, kind: e['.tag'], path: e.path_display || e.path_lower, size: e.size, rev: e.rev, hash: e.content_hash, cloudMtime: e.server_modified, sharingInfo: e.sharing_info || null });
  async function listFolder(folderPath, { recursive = false, team = false, ns = '' } = {}) {
    let data = await api('/2/files/list_folder', { path: folderPath === '/' ? '' : folderPath, recursive, include_deleted: true }, { team, ns });
    let entries = data.entries.slice();
    while (data.has_more) { data = await api('/2/files/list_folder/continue', { cursor: data.cursor }, { team, ns }); entries = entries.concat(data.entries); }
    return { entries: entries.map(mapEntry), cursor: data.cursor };
  }
  // Dropbox requires list_folder/continue to run under the SAME path-root as the
  // list_folder that minted the cursor — a team-hub cursor continued without the
  // header 409s (PathRootError) every time, silently degrading the hub sync to a
  // full listing on every poll. Default team:false = the home-namespace workspace
  // cursor, which is correct header-less.
  async function listContinue(cursor, { team = false, ns = '' } = {}) {
    let data = await api('/2/files/list_folder/continue', { cursor }, { team, ns });
    let entries = data.entries.slice();
    while (data.has_more) { data = await api('/2/files/list_folder/continue', { cursor: data.cursor }, { team, ns }); entries = entries.concat(data.entries); }
    return { entries: entries.map(mapEntry), cursor: data.cursor };
  }
  async function download(path, signal, { team = false, ns = '' } = {}) {
    // /2/files/download's SUCCESS (200) response does NOT carry CORS headers — only
    // its preflight and ERROR responses do. So a direct browser fetch can read an
    // error but not the file: a 200 fails the browser CORS check ("No
    // Access-Control-Allow-Origin"), which is exactly what breaks sync. The old
    // build hid this by routing through a same-origin /proxy/; this server has none
    // (see dbxRoute). Dropbox's documented browser-download path is
    // get_temporary_link (a normal RPC — fully CORS-enabled) → GET the returned URL
    // (a plain GET = no custom headers = NO preflight, and the temp-link host returns
    // ACAO), which works cross-origin even under the prod COOP/COEP isolation.
    const tl = await api('/2/files/get_temporary_link', { path }, { team, ns });
    const res = await dbxFetch(dbxRoute(tl.link), { method: 'GET', signal });
    if (!res.ok) throw new Error(`Download ${path}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  // download() plus the file's metadata (rev, size) from the same temporary-link call;
  // null when the path is not in the cloud (a file, not a folder).
  async function downloadMeta(path, { team = false, ns = '' } = {}) {
    let tl;
    try { tl = await api('/2/files/get_temporary_link', { path }, { team, ns }); }
    catch (e) { if (/not_found|not_file|malformed_path/.test(String(e && e.message))) return null; throw e; }
    const res = await dbxFetch(dbxRoute(tl.link), { method: 'GET' });
    if (!res.ok) throw new Error(`Download ${path}: ${res.status}`);
    const m = tl.metadata || {};
    return { bytes: new Uint8Array(await res.arrayBuffer()), e: { rev: m.rev || '', size: m.size || 0 } };
  }
  // The first `bytes` bytes of a file — enough for an HTML <head> or a SKILL.md
  // frontmatter, without pulling the whole file. A single "bytes=0-N" Range is a
  // CORS-safelisted header (no preflight); a host that ignores it just answers
  // 200 with the full body, which is trimmed here.
  async function downloadHead(path, bytes, { team = false, ns = '' } = {}) {
    const tl = await api('/2/files/get_temporary_link', { path }, { team, ns });
    const res = await dbxFetch(dbxRoute(tl.link), { method: 'GET', headers: { Range: 'bytes=0-' + (Math.max(1, bytes) - 1) } });
    if (!res.ok) throw new Error(`Download head ${path}: ${res.status}`);
    const u8 = new Uint8Array(await res.arrayBuffer());
    return u8.byteLength > bytes ? u8.subarray(0, bytes) : u8;
  }
  async function uploadSessionStart(content, close = true) {
    const token = await accessToken();
    const res = await dbxFetch(dbxRoute('https://content.dropboxapi.com/2/files/upload_session/start'), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': apiArg({ close }) },
      body: content,
    });
    if (!res.ok) throw new Error(`Upload session start: ${res.status} ${await res.text()}`);
    return await res.json();
  }
  async function uploadSessionFinishBatch(entries) {
    const token = await accessToken();
    const res = await dbxFetch(dbxRoute('https://api.dropboxapi.com/2/files/upload_session/finish_batch_v2'), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries }),
    });
    if (!res.ok) throw new Error(`Finish batch: ${res.status} ${await res.text()}`);
    return await res.json();
  }
  // Bounded-parallel upload_session/start (5 at a time), then ONE finish_batch_v2
  // commit for the whole batch — far fewer commit round-trips than per-file
  // uploads, and avoids too_many_write_operations throttling on a large first
  // sync. Adapted from dropbox.js; commit path is prefixed with the working root.
  async function uploadBatch(files) {
    const CONCURRENCY = 5;
    const sessions = [];
    for (let i = 0; i < files.length; i += CONCURRENCY) {
      const chunk = files.slice(i, i + CONCURRENCY);
      const results = await Promise.all(chunk.map(async ({ rel, content, lm, s }) => {
        try {
          const session = await uploadSessionStart(content, true);
          return {
            cursor: { session_id: session.session_id, offset: content.byteLength },
            commit: { path: relToCloud(rel), mode: 'overwrite', mute: true, autorename: false },
            rel, lm, s, content,
          };
        } catch (err) { console.warn('[dropbox] session start failed:', rel, err); return null; }
      }));
      sessions.push(...results.filter(Boolean));
    }
    if (!sessions.length) return [];
    const entries = sessions.map(x => ({ cursor: x.cursor, commit: x.commit }));
    const result = await uploadSessionFinishBatch(entries);
    if (result['.tag'] === 'async_job_id') { console.warn('[dropbox] finish_batch returned async_job_id — skipped, will retry next sync'); return []; }
    if (!result.entries) { console.warn('[dropbox] unexpected finish_batch response:', result); return []; }
    return sessions.map((x, i) => ({ ...x, meta: result.entries[i] }));
  }
  async function del(path, { team = false, ns = '' } = {}) {
    try { return await api('/2/files/delete_v2', { path }, { team, ns }); }
    catch (e) { if (String(e.message).includes('not_found')) return null; throw e; }
  }

  // Batched deletion: ONE files/delete_batch call (chunked at 1000, the API's
  // per-batch max) for a whole set of paths, polled via delete_batch/check — the
  // same async-job pattern move_batch_v2 uses below. The per-file delete_v2 loop
  // is exactly what 429s after an rm -rf (see the pacing note at the top of this
  // module): a batch is one rate-limited call no matter how many paths it carries.
  // args: DeleteArg-shaped objects ({path}); the SAME object comes back in ok /
  // failed so the caller can keep its own parallel bookkeeping alongside each path.
  async function deleteBatch(args, { team = false, ns = '' } = {}) {
    const ok = [], failed = [];
    for (let i = 0; i < args.length; i += 1000) {
      const chunk = args.slice(i, i + 1000);
      let job = await api('/2/files/delete_batch', { entries: chunk.map((a) => ({ path: a.path })) }, { team, ns });
      for (let n = 0; job && job['.tag'] === 'async_job_id' && n < 300; n++) {
        await _dbxSleep(n < 10 ? 300 : 1000);
        job = await api('/2/files/delete_batch/check', { async_job_id: job.async_job_id }, { team, ns });
      }
      if (!job || job['.tag'] === 'async_job_id' || job['.tag'] === 'failed') throw new Error('delete_batch: ' + JSON.stringify(job).slice(0, 400));
      const settled = Array.isArray(job.entries) ? job.entries : [];
      if (settled.length !== chunk.length) throw new Error('delete_batch incomplete: ' + JSON.stringify(job).slice(0, 400));
      chunk.forEach((a, j) => {
        const r = settled[j] || {};
        // a per-entry not_found is success for us — same as del(): already gone counts as gone
        if (r['.tag'] === 'success' || /not_found/.test(JSON.stringify(r))) ok.push(a);
        else failed.push({ arg: a, reason: r.reason || r });
      });
    }
    return { ok, failed };
  }
  async function getCurrentAccount() { return await api('/2/users/get_current_account', null); }
  async function dbxMeta(path, team) {
    // Metadata, or null if absent. Rethrows other errors so the caller can abort.
    // not_found ⇒ absent here. malformed_path ⇒ this path is invalid in THIS
    // namespace — treat as absent so the caller can fall through.
    try { return await api('/2/files/get_metadata', { path }, { team }); }
    catch (e) { if (/not_found|malformed_path/.test(String(e && e.message))) return null; throw e; }
  }

  // ===========================================================================
  //  Working root  (/sandpie, in the user's own HOME namespace)
  // ===========================================================================
  function workingRoot() { return localStorage.getItem(ROOT_KEY) || ''; }
  function sanitizeSeg(s) { return String(s).replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^_+|_+$/g, '') || 'user'; }
  function normPath(p, fallback) {
    let s = String(p == null ? '' : p).trim() || fallback;
    if (!s.startsWith('/')) s = '/' + s;
    return s.replace(/\/+$/, '') || fallback;
  }
  // The TEAM shared area — where the sharing hub lives. Always resolved against the
  // team-space root namespace (`team: true`), independent of the personal workspace.
  // '' on a non-team account: there is no team space, so sharing falls back to its
  // local simulation (see sharing.js cloudOn()/cloudParent()).
  function teamParent() { return DEFAULT_TEAM_PARENT; }
  // The department folders under the team root that THIS user can actually reach.
  // Dropbox already enforces cross-visibility: a department folder the user is not
  // a member of either doesn't come back at all, or comes back flagged no_access /
  // traverse_only. Filtering on those flags is what makes the share picker show
  // only the teams they're allowed to see, without us maintaining any list.
  //
  // The root may live in the team space (a team folder) or be a plain shared folder
  // mounted in the user's own Dropbox, so try the team path-root first and fall
  // back to the home namespace.
  async function listTeamFolders() {
    const root = teamParent();
    if (!root) return [];
    const read = async (team) => {
      try { return (await listFolder(root, { recursive: false, team })).entries; }
      catch (e) { if (/not_found|malformed_path|no_permission|path_root/i.test(String((e && e.message) || e))) return null; throw e; }
    };
    let entries = await read(true), team = true;
    if (entries === null) { entries = await read(false); team = false; }
    if (entries === null) return [];
    const out = entries
      .filter(e => e.kind === 'folder')
      // Never treat our own hub as a department. A root that already contains a
      // shared-hub (an older layout, or a root pointed one level too deep) would
      // otherwise yield <root>/shared-hub/shared-hub and a listing per pass for a
      // path that cannot exist.
      .filter(e => String(e.name || '').toLowerCase() !== HUB_DIR)
      .filter(e => { const si = e.sharingInfo || {}; return !si.no_access && !si.traverse_only; })
      .map(e => ({ name: e.name, path: e.path, team }))
      .sort((a, b) => a.name.localeCompare(b.name));
    // A correctly pointed root holds a handful of departments. Many more means it
    // is aimed at something else — every extra entry costs a listing per poll tick,
    // which is how the sharing calls get rate-limited out.
    if (out.length > MAX_TEAM_FOLDERS) {
      console.warn('[dropbox] team root ' + root + ' has ' + out.length + ' subfolders — is it pointing at the department root? Using the first ' + MAX_TEAM_FOLDERS + '.');
      return out.slice(0, MAX_TEAM_FOLDERS);
    }
    return out;
  }
  async function ensureWorkingRoot() {
    // Account fetched once (cached): the team-space root namespace (team accounts
    // only) + the home namespace id + the account email (sharing identity).
    let ns = localStorage.getItem(NS_KEY);
    let email = localStorage.getItem(EMAIL_KEY);
    if (ns === null || !email || localStorage.getItem(NS_VER_KEY) !== NS_DETECT_VER) {
      const acct = await getCurrentAccount();
      const ri = acct.root_info || {};
      // Team space ⇔ the root namespace differs from the home namespace. Do NOT gate on
      // root_info['.tag']: an account sitting in a team space can still report '.tag' ===
      // 'user' while having a distinct root_namespace_id (confirmed in the field). Gating on
      // the tag left the path-root header off, so team paths like /R+D+I resolved against the
      // personal home folder instead of the team space. '' ⇒ no team space at all.
      ns = (ri.root_namespace_id && ri.root_namespace_id !== ri.home_namespace_id) ? ri.root_namespace_id : '';
      email = acct.email || acct.account_id || 'user';
      localStorage.setItem(NS_KEY, ns);
      localStorage.setItem(HOMENS_KEY, ri.home_namespace_id || '');
      localStorage.setItem(EMAIL_KEY, email);
      localStorage.setItem(NS_VER_KEY, NS_DETECT_VER);
      console.info('[dropbox] workspace → home namespace ' + (ri.home_namespace_id || '(default)') + '; team root ' + (ns || '(none)'));
    }
    // Workspace = /sandpie in the user's own Dropbox. No <email> subfolder: the home
    // namespace is already per-user, and the path is fixed (see DEFAULT_WSROOT).
    // Tests only: a localhost-served app may point the workspace at a throwaway folder
    // (desktop/test/real-dropbox-e2e.mjs syncs a real account without touching /sandpie).
    let testRoot = '';
    try { if (/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) testRoot = localStorage.getItem('sandpie-test-wsroot') || ''; } catch (_) {}
    const root = /^\/sandpie-e2e-[\w-]+$/.test(testRoot) ? testRoot : DEFAULT_WSROOT;
    // Relocate guard. The sync target is (namespace + path): the SAME path string
    // resolves to DIFFERENT folders under different path-roots (home namespace vs
    // team space), so the namespace MUST be part of the signature — otherwise
    // switching roots reuses stale state and wrongly deletes local files as
    // "removed remotely". When the signature changes (root edit, or the one-time
    // move off the team space) drop the old sync state so the new location starts
    // fresh: re-pull there + re-push the local working dir, deleting nothing.
    const sig = 'home|' + root;
    if (localStorage.getItem(SIG_KEY) !== sig) {
      localStorage.setItem(SIG_KEY, sig);
      localStorage.removeItem(STATE_KEY);
      localStorage.removeItem(CURSOR_KEY);
      localStorage.removeItem(PENDING_KEY);
    }
    localStorage.setItem(ROOT_KEY, root);
    return root;
  }
  // OPFS rel "foo/bar.json"  <->  Dropbox "<workingRoot>/foo/bar.json".
  // Archived JSONL keeps its semantic .jsonl name in OPFS. Dropbox's full-text
  // index does not index .jsonl, so its CLOUD copy is named .txt (verified with
  // identical text files). Mapping at this boundary keeps every reader, writer,
  // sidecar and archive move unchanged, and preserves actual content bytes.
  const ARCHIVE_BODY = /^sandpie\/conversations\/archived\/[^/]+\.jsonl$/i;
  const ARCHIVE_TXT = /^sandpie\/conversations\/archived\/[^/]+\.txt$/i;
  function relToCloud(rel) {
    const r = String(rel).replace(/^\/+/, '');
    return workingRoot() + '/' + (ARCHIVE_BODY.test(r) ? r.replace(/\.jsonl$/i, '.txt') : r);
  }
  function cloudToRel(p) {
    const rp = workingRoot().replace(/^\/+/, '').toLowerCase();
    let s = String(p).replace(/^\/+/, '');
    if (s.toLowerCase().startsWith(rp + '/')) {
      const rel = s.slice(rp.length + 1);
      return ARCHIVE_TXT.test(rel) ? rel.replace(/\.txt$/i, '.jsonl') : rel;
    }
    if (s.toLowerCase() === rp) return '';
    return null;   // outside the working root — ignore
  }

  const ARCHIVE_DIR = 'sandpie/conversations/archived';
  const ARCHIVE_TXT_DONE = 'dbxfull-archived-text-v1';
  const ARCHIVE_TXT_LOCK = 'dbxfull-archived-text-lock-v1';
  const _migrationOwner = Math.random().toString(36).slice(2);
  let _archMigration = null;
  // One automatic, resumable, login-independent migration per HOME namespace +
  // workspace. Only archive-body metadata is listed/moved: never sync a folder,
  // read a JSONL body, or move a .meta.json / legacy .json. The localStorage
  // lease stops two tabs submitting the same batch. Failures remain retryable.
  async function migrateArchivedTextInternal() {
    if (!tokens() || !workingRoot()) return { ok: false, skipped: true };
    const scope = (localStorage.getItem(HOMENS_KEY) || '') + '|' + workingRoot();
    if (localStorage.getItem(ARCHIVE_TXT_DONE) === scope) return { ok: true, migrated: 0, cached: true };
    const now = Date.now();
    let lock = null;
    try { lock = JSON.parse(localStorage.getItem(ARCHIVE_TXT_LOCK) || 'null'); } catch (_) {}
    if (lock && lock.owner !== _migrationOwner && Number(lock.expires) > now) return { ok: false, inProgress: true };
    localStorage.setItem(ARCHIVE_TXT_LOCK, JSON.stringify({ owner: _migrationOwner, expires: now + 120000 }));
    try {
      // This listing is a metadata preflight. It is NEVER the action itself.
      // JSONL files with an existing .txt destination stay untouched; retry will
      // re-check them, without a lossy delete/rename.
      const archiveCloud = workingRoot() + '/' + ARCHIVE_DIR;
      const listed = await listFolder(archiveCloud, { recursive: false, team: false });
      const names = new Set(listed.entries.filter(e => e.kind === 'file').map(e => e.name.toLowerCase()));
      const pairs = [];
      for (const e of listed.entries) {
        if (e.kind !== 'file' || !/^[^/]+\.jsonl$/i.test(e.name || '')) continue;
        if (!e.path || !e.path.toLowerCase().startsWith(archiveCloud.toLowerCase() + '/')) continue;
        const target = e.path.replace(/\.jsonl$/i, '.txt');
        if (names.has((e.name.slice(0, -6) + '.txt').toLowerCase())) {
          console.warn('[dropbox] archive text migration: destination already exists; preserving both:', e.name);
          continue;
        }
        // Sidecars and legacy .json backups are intentionally never included.
        pairs.push({ from_path: e.path, to_path: target, autorename: false, allow_ownership_transfer: false });
      }
      pairs.sort((a, b) => a.from_path.localeCompare(b.from_path));
      for (let i = 0; i < pairs.length; i += 100) {
        const chunk = pairs.slice(i, i + 100);
        let job = await api('/2/files/move_batch_v2', { entries: chunk, autorename: false, allow_ownership_transfer: false });
        for (let n = 0; job && job['.tag'] === 'async_job_id' && n < 300; n++) {
          await _dbxSleep(n < 10 ? 300 : 1000);
          const status = await api('/2/files/move_batch/check_v2', { async_job_id: job.async_job_id });
          if (status && status['.tag'] === 'in_progress') continue;
          job = status;
          break;
        }
        if (!job || job['.tag'] === 'failed' || job['.tag'] === 'async_job_id') throw new Error('Archive text move batch: ' + JSON.stringify(job).slice(0, 400));
        const settled = Array.isArray(job.entries) ? job.entries : [];
        const failures = settled.filter(e => e && e['.tag'] !== 'success');
        if (failures.length || (settled.length && settled.length !== chunk.length)) throw new Error('Archive text move batch incomplete: ' + JSON.stringify(failures).slice(0, 400));
      }
      // Verify with a fresh bounded metadata listing, not just a 200 response.
      const after = await listFolder(archiveCloud, { recursive: false, team: false });
      const remaining = after.entries.filter(e => e.kind === 'file' && /^[^/]+\.jsonl$/i.test(e.name || ''));
      if (remaining.length) throw new Error('Archive text migration verification: ' + remaining.length + ' source file(s) remain');
      localStorage.setItem(ARCHIVE_TXT_DONE, scope);
      if (pairs.length) console.info('[dropbox] Migrated', pairs.length, 'archived JSONL file(s) to searchable .txt cloud names');
      return { ok: true, migrated: pairs.length };
    } catch (e) {
      console.warn('[dropbox] Archive text migration will retry:', e && e.message || e);
      return { ok: false, error: String(e && e.message || e) };
    } finally {
      try {
        const current = JSON.parse(localStorage.getItem(ARCHIVE_TXT_LOCK) || 'null');
        if (current && current.owner === _migrationOwner) localStorage.removeItem(ARCHIVE_TXT_LOCK);
      } catch (_) {}
    }
  }
  function migrateArchivedText() {
    if (!_archMigration) _archMigration = migrateArchivedTextInternal().finally(() => { _archMigration = null; });
    return _archMigration;
  }


  // ===========================================================================
  //  No cloud index
  // ===========================================================================
  // There is no copy of the cloud's file tree anywhere (it was an IndexedDB index of the
  // whole workspace: tens of thousands of entries, re-read by every tab and every walios
  // bridge). What is in a cloud folder is asked when something needs it (lsDir: one
  // list_folder call); what changed is the cursor's change feed (cloudChanges). The old store is
  // deleted once per browser; another tab still on older code just rebuilds its own.
  const OLD_IDB_NAME = 'sandpie-dbxfull';
  const OLD_IDX_GEN_KEY = 'dbxfull-index-gen';
  function dropOldIndexStore() {
    try { localStorage.removeItem(INDEX_KEY); localStorage.removeItem(OLD_IDX_GEN_KEY); } catch (_) {}
    try { indexedDB.deleteDatabase(OLD_IDB_NAME); } catch (_) {}
  }
  // Bumped after a sync that changed local files: the other tabs refresh their lists
  // (the 'storage' listener in boot), as they did on an index commit.
  const SYNC_GEN_KEY = 'dbxfull-sync-gen';
  function bumpSyncGen() { try { localStorage.setItem(SYNC_GEN_KEY, Date.now().toString(36) + '.' + Math.random().toString(36).slice(2, 8)); } catch (_) {} }

  // ===========================================================================
  //  Sync state
  // ===========================================================================
  // The ledger lives in modules/dbx-syncstate.js, shared with /walios/terminal.html:
  // anything that writes to OPFS outside this module must be able to mark what it
  // wrote, or Pass 2 below deletes it as an orphan.
  const Ledger = self.SandpieDbxSyncState;
  function syncState() { return Ledger.read(); }
  function setSyncState(s) { const h = _held.get(s); if (h) commitHeld(h); else Ledger.write(s); }

  // A sync holds its copy of the ledger for seconds (listing, downloads, uploads,
  // the purge) while hydration, edits (file:changed) and walios marks keep writing
  // the real one. Writing the whole held copy back erased those: a file hydrated
  // mid-sync lost its entry, so a later remote edit could no longer mark the local
  // copy stale and reads kept serving the old bytes; an edit made mid-sync lost its
  // dirty mark and was never uploaded.
  //
  // heldState() is that copy, but it remembers every key it hands out or changes.
  // Writing it back applies ONLY those keys onto a fresh read, and a key someone
  // else changed in the meantime keeps their value: it is newer than what this
  // sync based its decision on (a dirty mark just means one more upload next time).
  const _held = new WeakMap();
  function heldState() {
    const target = syncState(), seen = new Map();   // key -> JSON as first read ('' = absent)
    const note = (k) => { if (typeof k === 'string' && !seen.has(k)) seen.set(k, k in target ? JSON.stringify(target[k]) : ''); };
    const proxy = new Proxy(target, {
      get(t, k) { note(k); return t[k]; },          // nested edits (state[p].size = …) are caught too
      set(t, k, v) { note(k); t[k] = v; return true; },
      deleteProperty(t, k) { note(k); delete t[k]; return true; },
    });
    _held.set(proxy, { target, seen });
    return proxy;
  }
  function commitHeld(h) {
    const fresh = syncState();
    for (const [k, was] of h.seen) {
      const now = k in fresh ? JSON.stringify(fresh[k]) : '';
      if (now !== was) continue;                     // changed by another writer since: theirs is newer
      if (k in h.target) fresh[k] = h.target[k]; else delete fresh[k];
    }
    Ledger.write(fresh);
    // Continue from what is now stored, so a second write compares against it.
    for (const k of Object.keys(h.target)) delete h.target[k];
    Object.assign(h.target, fresh);
    h.seen.clear();
  }
  function dehydrated() { return !!tokens(); }  // always on-demand when Dropbox is connected
  // Every skill's SKILL.md is local like memory: the system prompt's skill list is built
  // from them page-side at every send. On demand, the list depended on the cloud index
  // being loaded and on a frontmatter fetch per skill, and a send at start-up froze a
  // prompt that called every skill "no SKILL.md" (2026-11-19). The rest of a skill folder
  // (scripts, templates, keys) stays on demand: load_skill and the worker hydrate it.
  const SKILL_MD_RE = /^sandpie\/skills\/[^/]+\/skill\.md$/;
  function isExemptRel(rel) {
    const r = String(rel).replace(/^\/+/, '').toLowerCase();
    if (SKILL_MD_RE.test(r)) return true;
      return EXEMPT_PREFIXES.some(p => {
      const pl = p.toLowerCase();
      if (r === pl || r.startsWith(pl + '/')) {
        // The archived dir is fully on-demand (bodies AND metas): the Archive tab
        // lists ids from file names and fetches one page of metas at a time;
        // open/unarchive/delete fetch what they touch.
        if (r.startsWith('sandpie/conversations/archived/')) return false;
        // Archived memory copies (.pruned/) are on-demand: nothing builds the prompt
        // from them; only restore and the Settings Archived list read one.
        if (r.startsWith('sandpie/memory/.pruned/')) return false;
        // Active conversation bodies (.jsonl) are on-demand too: only the metas
        // drive the sidebar; a body is fetched when its chat opens.
        if (r.startsWith('sandpie/conversations/') && r.endsWith('.jsonl')) return false;
        return true;
      }
      return false;
    });
  }
  // Convert an already-synced workspace to on-demand: remove LOCAL copies of clean
  // cloud files so they re-fetch lazily. SAFETY: deletes via opfs.remove() only —
  // it never emits 'file:deleted', so onFileDeleted/del() never runs and NOTHING
  // is deleted from Dropbox. Skips exempt folders, the open file, and any file
  // with unsynced local edits (lm > syncedMtime) so no local change is lost.
  // The set of files present in OPFS, as { has(rel) }. Falls back to a per-file
  // opfs.exists() if the walk fails, so a listing error never reads as "not local".
  async function localFileSet(opfs) {
    try { const s = new Set(await opfs.list()); return { has: (rel) => s.has(rel) }; }
    catch (e) {
      console.warn('[dropbox] opfs.list() FAILED, checking files one by one:', e && e.message);
      return { has: (rel) => opfs.exists(rel) };
    }
  }

  async function dehydratePurge() {
    const opfs = Sandpie.opfs;
    const st = heldState();
    const openFilePath = Sandpie.openFilePath ? Sandpie.openFilePath() : null;
    let purged = 0, kept = 0;
    // The candidates are the ledger's entries (every clean synced copy is one), checked
    // against one walk of OPFS rather than an opfs.exists() each.
    const local = await localFileSet(opfs);
    for (const rel of Object.keys(st)) {
      if (!st[rel] || !st[rel].rev || isWorkRel(rel) || isNoSyncRel(rel)) continue;
      if (isExemptRel(rel) || rel === openFilePath) { kept++; continue; }
      // A git repository's internals stay local once fetched: dehydrating .git turned the next
      // git command into hundreds of one-by-one downloads (objects, packs, the index).
      if (/(^|\/)\.git\//.test(rel)) { kept++; continue; }
      // A chat loaded in this tab keeps its body local (conversations.js).
      if (window.SandpieConvFileInUse && window.SandpieConvFileInUse(rel)) { kept++; continue; }
      if (!(await local.has(rel))) continue;                   // already not local
      const s = st[rel];
      const lm = await Sandpie.opfsMtime(rel);
      if (!s || lm > s.syncedMtime) { kept++; continue; }      // untracked or locally modified — keep
      if (Date.now() - lm < 86400000) { kept++; continue; }    // modified in the last 24h — keep
      try { await opfs.remove(rel); delete st[rel]; purged++; } // OPFS-only delete; Dropbox untouched
      catch (_) {}
    }
    setSyncState(st);
    return { purged, kept };
  }

  // .work/ is not synced like the rest, so dehydratePurge never touches it. Its local
  // copies go the same way on every sync, on-demand or not: uploaded (ledgered, no local edit
  // since), not modified for 7 days, not the open file. OPFS-only (opfs.remove emits no
  // file:deleted), so the Dropbox copy stays and the file tools still read it from there.
  // A file never uploaded stays until it is.
  // COST: it runs inside the cross-tab sync lock, which a new tab's first sync waits on with
  // the splash up. The first version stat'ed every ledgered .work file on every sync (tens of
  // thousands on the desktop app) and held the lock for minutes (2026-11-20). Now: the age
  // comes from the ledger (syncedMtime is the file's mtime when uploaded; an edit since marks
  // it dirty, syncedMtime 0), so only files already past the age touch OPFS, and one pass
  // stops after WORK_PURGE_BUDGET_MS; the rest go on later syncs. Never on the boot sync.
  const WORK_KEEP_MS = 7 * 86400000;   // a chat resumed within a week finds its scratch local (walios sees only local + indexed files)
  const WORK_PURGE_BUDGET_MS = 1500;
  async function purgeWorkCopies() {
    const opfs = Sandpie.opfs;
    const st = heldState(), live = syncState(), p = pending();
    const openFilePath = Sandpie.openFilePath ? Sandpie.openFilePath() : null;
    const t0 = Date.now(), now = t0;
    let purged = 0, dropped = 0;
    for (const rel of Object.keys(live)) {
      if (!isWorkRel(rel) || rel === openFilePath) continue;
      // A repo's .git stays whole: purging old objects one by one (walios sees only local +
      // indexed files, and .work is unindexed) left clones as husks git called corrupt.
      if (/(^|\/)\.git\//.test(rel)) continue;
      const l = live[rel];
      if (!l || !l.syncedMtime || !l.rev || p[rel]) continue;          // not (fully) uploaded
      if (now - l.syncedMtime < WORK_KEEP_MS) continue;                  // young: no I/O at all
      if (Date.now() - t0 > WORK_PURGE_BUDGET_MS) break;                 // the rest next sync
      const s = st[rel];
      if (!s || s.syncedMtime !== l.syncedMtime) continue;               // changed under us
      let lm = 0; try { lm = await Sandpie.opfsMtime(rel); } catch (_) { continue; }
      if (!lm) { delete st[rel]; dropped++; continue; }                  // no local copy: just the stale entry
      if (lm > s.syncedMtime || now - lm < WORK_KEEP_MS) continue;       // edited since upload
      try { await opfs.remove(rel); delete st[rel]; purged++; } catch (_) {}
    }
    if (purged || dropped) setSyncState(st);
    return { purged, dropped };
  }

  // (One-time housekeeping retired 2026-09-18: cleanupStaleArtifacts /
  // migrateExemptToSandpie / migrateArtifactsOut + their guards dbxfull-artifacts-cleaned,
  // dbxfull-subs-removed, dbxfull-index-files-cleaned, dbxfull-sandpie-migrated-v2,
  // dbxfull-artifacts-out. All devices had already migrated.)

  function cursor() { return localStorage.getItem(CURSOR_KEY) || null; }
  function setCursor(c) { if (c) localStorage.setItem(CURSOR_KEY, c); else localStorage.removeItem(CURSOR_KEY); }

  // ---- pending-upload set (protect freshly-uploaded files from cleanup race) ----
  // cloudChanges() clears entries as soon as the change feed or a scan confirms them.
  // This prevents the deletion pass from removing a file whose upload succeeded but
  // whose cursor has not yet moved past it. No timeout needed — deterministic.
  function pending() {
    try { return JSON.parse(localStorage.getItem(PENDING_KEY) || '{}'); }
    catch { return {}; }
  }
  function setPending(obj) { localStorage.setItem(PENDING_KEY, JSON.stringify(obj)); }
  // rev given (the worker's write-time upload): remember WHICH upload is pending and
  // when it finished, so a listing taken before it (showing an older rev of the
  // path) does not count as confirming it. Without a rev: 1, as before.
  function addPending(rel, rev) {
    if (isWorkRel(rel)) return;   // .work/ is skipped by the feed: nothing would ever confirm it
    const p = pending();
    if (rev) { p[rel] = { rev, at: Date.now() }; setPending(p); }
    else if (!p[rel]) { p[rel] = 1; setPending(p); }
  }
  function removePending(rel) {
    const p = pending(); if (p[rel]) { delete p[rel]; setPending(p); }
  }
  // Batch-remove what a listing confirmed. confirmed: [rel, rev] pairs (rev null for
  // a deletion). A rev-tracked entry survives a listing that shows a different rev
  // and STARTED before the upload finished (it predates our copy); a later listing
  // is authoritative whatever it shows, and a deletion always clears.
  function clearPending(confirmed, listStartedAt) {
    const p = pending(); let changed = false;
    for (const c of confirmed) {
      const [r, rev] = Array.isArray(c) ? c : [c, null];
      const v = p[r]; if (!v) continue;
      if (v && typeof v === 'object' && rev != null && v.rev !== rev && !(listStartedAt > v.at)) continue;
      delete p[r]; changed = true;
    }
    if (changed) setPending(p);
  }

  let _syncing = false;
  let initialSyncDone = !tokens();

  // One sync engine at a time across ALL tabs/windows of this origin (and the
  // standalone /walios/ page, which runs this module). _syncing only guards this
  // page; two tabs syncing at once each listed and downloaded the same delta and
  // wrote the shared ledger and index under each other. Longpoll wakes every tab
  // at the same moment, which made that overlap routine instead of rare.
  //   waitMs 0: take it only if free (a periodic/woken sync just stands down;
  //            the tab that holds it does the work and the 'storage' event
  //            brings its index here).
  //   waitMs n: queue up to n ms, then call fn(false) (the caller decides).
  //   Infinity: queue until it is free.
  // The hold is capped so a request that never settles cannot wedge every tab.
  const RUN_LOCK = 'sandpie-dbx-sync-run';
  const RUN_LOCK_MAX_MS = 10 * 60 * 1000;
  async function withSyncLock(fn, waitMs = 0) {
    const L = navigator.locks;
    if (!L || typeof L.request !== 'function') return fn(true);
    const o = { mode: 'exclusive' };
    let ac = null, timer = null;
    if (!waitMs) o.ifAvailable = true;
    else if (waitMs !== Infinity) { ac = new AbortController(); o.signal = ac.signal; timer = setTimeout(() => ac.abort(), waitMs); }
    let work = null, broken = false;
    try {
      await L.request(RUN_LOCK, o, (lock) => {
        clearTimeout(timer);
        if (!lock) return;
        work = Promise.resolve().then(() => fn(true));
        let cap;
        const capped = new Promise((r) => { cap = setTimeout(() => {
          console.warn('[dropbox] sync lock held over ' + (RUN_LOCK_MAX_MS / 60000) + ' min — releasing it to the other tabs');
          r(); }, RUN_LOCK_MAX_MS); });
        return Promise.race([work.catch(() => {}), capped]).finally(() => clearTimeout(cap));
      });
    } catch (e) {
      clearTimeout(timer);
      if (!(e && e.name === 'AbortError')) { console.warn('[dropbox] sync lock unavailable, running unlocked:', e); broken = true; }
    }
    if (work) return work;
    return fn(broken);   // broken lock API: behave as before it existed
  }
  let _syncCount = 0;
  let _syncStartedAt = 0;   // runSync start (ms): files newer than this are never cleanup orphans

  // ---- what changed in the cloud: the change feed, or a bounded scan ------------
  // The workspace is never listed whole. With a cursor, Dropbox's change feed
  // (list_folder/continue) says what changed anywhere under the working root since the
  // last sync, and that is all an on-demand workspace needs: changed app metadata is
  // pulled, a local copy that went stale or was deleted remotely is dropped, everything
  // else stays in the cloud until something opens it.
  // Without a cursor (a new device, a reset feed, opts.full) the feed starts NOW
  // (get_latest_cursor, taken BEFORE listing, so a change made meanwhile still arrives
  // next sync) and a SCAN lists only what must be checked: the app's metadata folders
  // (EAGER_TREES recursively, EAGER_FLAT one level) and, one level each, the folders that
  // hold local copies. covered(rel): was rel's folder listed? Only there may "not in the
  // listing" mean "deleted in the cloud"; anything else is kept (the safe direction).
  // The cursor is committed by runSync once the changes are applied (a failed pass
  // re-reads the same feed and re-applies it: idempotent).
  const EAGER_TREES = ['sandpie/memory', 'sandpie/config', 'sandpie/routines', 'sandpie/shared-incoming', 'sandpie/secrets/vault', 'sandpie/skills'];
  const EAGER_FLAT = ['sandpie/conversations'];   // metas + bodies; archived/ is on demand (the Archive tab lists it)
  const SCAN_DIR_MAX = 400;                         // folders with local copies listed per scan; the rest are not judged
  const parentRel = (rel) => { const i = rel.lastIndexOf('/'); return i < 0 ? '' : rel.slice(0, i); };
  const relUnder = (rel, dir) => { const r = String(rel).toLowerCase(), d = String(dir).toLowerCase(); return r === d || r.startsWith(d + '/'); };
  async function cloudChanges() {
    const stored = cursor();
    if (stored) {
      try {
        const listStartedAt = Date.now();
        const result = await listContinue(stored);
        const delta = [], deletions = [], confirmed = [];
        // Snapshot pending BEFORE clearPending wipes it: a rel that was pending is a
        // file WE uploaded, echoed back by the feed (see _logSyncCause).
        const pendingBefore = pending();
        for (const e of result.entries) {
          const rel = cloudToRel(e.path);
          if (rel == null || rel === '' || isWorkRel(rel)) continue;
          if (e.kind === 'deleted') deletions.push(rel); else delta.push([rel, e]);
          confirmed.push([rel, e.kind === 'deleted' ? null : e.rev]);
        }
        if (confirmed.length) clearPending(confirmed, listStartedAt);
        // Deletions the server confirms (ours or another device's) are no longer pending.
        if (deletions.length) setPendingDeletes(pendingDeletes().filter(r => !deletions.includes(r)));
        return { mode: 'delta', cursor: result.cursor, delta, deletions, deltaOwn: delta.filter(([rel]) => pendingBefore[rel]).map(([rel]) => rel) };
      } catch (err) {
        console.warn('[dropbox] change feed failed, scanning instead:', err.message);
        // A rate limit mid-delete-storm is transient: keep the cursor, retry the cheap feed next sync.
        if (/rate_limit|too_many|\b429\b/i.test(String((err && err.message) || err))) throw err;
        setCursor(null);
      }
    }
    return cloudScan();
  }
  async function cloudScan() {
    const startedAt = Date.now();
    const root = workingRoot();
    const none = { mode: 'scan', cursor: null, cloud: {}, covered: () => false, absent: true, delta: null, deletions: [], deltaOwn: [] };
    let latest;
    try { latest = (await api('/2/files/list_folder/get_latest_cursor', { path: root, recursive: true, include_deleted: true })).cursor; }
    catch (e) {
      // The working folder is not there (yet, or briefly): nothing is authoritative,
      // so nothing local is deleted on this pass (C3).
      if (String(e.message).includes('not_found')) { setPending({}); return none; }
      throw e;
    }
    const cloud = {}, trees = [], flats = new Set(), confirmed = [];
    const take = (entries) => {
      for (const e of entries) {
        const rel = cloudToRel(e.path);
        if (rel == null || rel === '' || isWorkRel(rel) || e.kind === 'deleted') continue;
        cloud[rel] = e; confirmed.push([rel, e.rev]);
      }
    };
    const list = async (dir, recursive) => {   // true = listed (a missing folder lists as empty)
      try { take((await listFolder(dir ? relToCloud(dir) : root, { recursive })).entries); return true; }
      catch (e) { if (String(e.message).includes('not_found')) return true; throw e; }
    };
    for (const t of EAGER_TREES) if (await list(t, true)) trees.push(t);
    const dirs = new Set(EAGER_FLAT);
    let localFiles = []; try { localFiles = await Sandpie.opfs.list(); } catch (_) {}
    for (const rel of Object.keys(syncState()).concat(localFiles)) {
      if (isWorkRel(rel) || isNoSyncRel(rel) || trees.some((t) => relUnder(rel, t))) continue;
      dirs.add(parentRel(rel));
    }
    let n = 0;
    for (const d of dirs) {
      if (n++ >= SCAN_DIR_MAX) { console.info('[dropbox] scan: ' + (dirs.size - SCAN_DIR_MAX) + ' more folder(s) with local copies not checked this pass'); break; }
      if (await list(d, false)) flats.add(d.toLowerCase());
    }
    if (confirmed.length) clearPending(confirmed, startedAt);
    const covered = (rel) => trees.some((t) => relUnder(rel, t)) || flats.has(parentRel(rel).toLowerCase());
    // An empty scan of an existing workspace is not authoritative either (C3).
    return { mode: 'scan', cursor: latest, cloud, covered, absent: Object.keys(cloud).length === 0, delta: null, deletions: [], deltaOwn: [] };
  }
  // ---- bounded-parallel per-file download ------------------------------------
  const DL_CONCURRENCY = 32;   // wire drain is still capped by dbxFetch pacing (429 safety); this lets more write/mtime tail queue behind in-flight fetches
  async function bulkDownload(items, state, opfs, onProgress) {
    if (!items.length) return;
    let i = 0, done = 0;
    const total = items.length;
    async function worker() {
      while (i < items.length) {
        const it = items[i++];
        try {
          const bytes = await download(it.cloudPath);
          _pulling.add(it.rel);                    // our own write — not a user edit
          try { await opfs.write(it.rel, bytes); } finally { _pulling.delete(it.rel); }
          const mtime = await Sandpie.opfsMtime(it.rel);
          state[it.rel] = { rev: it.e.rev, size: it.e.size, syncedMtime: mtime };
        } catch (err) { console.warn('[dropbox] download failed:', it.rel, err); }
        if (onProgress) { try { onProgress(++done, total); } catch (_) {} }
      }
    }
    await Promise.all(Array.from({ length: Math.min(DL_CONCURRENCY, items.length) }, worker));
  }

  // ---- many app files at once: one zip request per folder ---------------------------
  // A new device pulls about 830 small app files, two requests each (temporary link, then
  // GET), paced at ~8 requests a second. Most of them sit in four folders that are kept
  // whole on every device, so when a sync has ZIP_MIN_FILES or more to pull from one of
  // them, that folder is fetched as ONE zip (files/download_zip; measured 2026-11-22 from
  // the app: 655 files, 1.5 MB, 8 s). The zip is a shortcut, never the authority: a file is
  // written from it only if this sync's listing asked for it and the size matches the
  // listed one. Everything else goes per file exactly as before: files outside these
  // folders, a name or size that does not match, a folder with only a few files to pull,
  // a zip request that fails. A file that changed between the listing and the zip is
  // recorded under the listed revision, and the next cursor delta fetches it again (the
  // per-file path has the same window).
  const ZIP_FOLDERS = ['sandpie/config', 'sandpie/routines', 'sandpie/secrets/vault', 'sandpie/memory'];   // small ones first: the splash bar moves early
  const ZIP_MIN_FILES = 8;
  // Files of a zip as Map(name → { size, read() → Uint8Array }), from its central directory.
  // Dropbox stores entries uncompressed (method 0); deflate (8) is read too. null: not a
  // zip this can read (truncated, zip64), and the caller falls back to per-file.
  function zipEntries(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= 0 && i >= buf.length - 65557; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return null;
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    if (count === 0xFFFF || p === 0xFFFFFFFF) return null;
    const td = new TextDecoder();
    const out = new Map();
    for (let n = 0; n < count; n++) {
      if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) return null;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), size = dv.getUint32(p + 24, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
      const name = td.decode(buf.subarray(p + 46, p + 46 + nl));
      p += 46 + nl + el + cl;
      if (name.endsWith('/') || csize === 0xFFFFFFFF || size === 0xFFFFFFFF || (method !== 0 && method !== 8)) continue;
      out.set(name, { size, read: async () => {
        if (lho + 30 > buf.length || dv.getUint32(lho, true) !== 0x04034b50) throw new Error('zip: bad local header');
        const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
        if (start + csize > buf.length) throw new Error('zip: truncated entry');
        const raw = buf.subarray(start, start + csize);
        if (method === 0) return raw.slice();
        const ds = new DecompressionStream('deflate-raw');
        const w = ds.writable.getWriter(); w.write(raw); w.close();
        return new Uint8Array(await new Response(ds.readable).arrayBuffer());
      } });
    }
    return out;
  }
  async function downloadZip(cloudFolder) {
    const token = await accessToken();
    const res = await dbxFetch(dbxRoute('https://content.dropboxapi.com/2/files/download_zip'), {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Dropbox-API-Arg': apiArg({ path: cloudFolder }) },
    });
    if (!res.ok) throw new Error('download_zip ' + cloudFolder + ': ' + res.status + ' ' + (await res.text()).slice(0, 200));
    return new Uint8Array(await res.arrayBuffer());
  }
  // Writes what it can of `items` (all under folderRel) from that folder's zip and returns
  // the items still to fetch per file. Never throws.
  async function zipPullFolder(folderRel, items, state, opfs, tick) {
    const left = new Set(items);
    const t0 = Date.now();
    try {
      const folderCloud = relToCloud(folderRel);
      const buf = await downloadZip(folderCloud);
      const entries = zipEntries(buf);
      if (!entries) throw new Error('not a readable zip (' + buf.length + ' bytes)');
      // Zip names start at the zipped folder's own name ("memory/note.md"); the listing has
      // each file's full cloud path. Dropbox paths are case-insensitive: compare lowercased.
      const parent = folderCloud.slice(0, folderCloud.lastIndexOf('/') + 1).toLowerCase();
      const byCloud = new Map();
      for (const [name, ent] of entries) byCloud.set(parent + name.toLowerCase(), ent);
      const queue = items.slice();
      const worker = async () => {
        while (queue.length) {
          const it = queue.shift();
          const ent = byCloud.get(String(it.cloudPath || '').toLowerCase());
          if (!ent || ent.size !== it.e.size) continue;                 // per file
          try {
            const data = await ent.read();
            if (data.length !== it.e.size) continue;
            _pulling.add(it.rel);                                         // our own write — not a user edit
            try { await opfs.write(it.rel, data); } finally { _pulling.delete(it.rel); }
            state[it.rel] = { rev: it.e.rev, size: it.e.size, syncedMtime: await Sandpie.opfsMtime(it.rel) };
            left.delete(it);
            if (tick) tick();
          } catch (err) { console.warn('[dropbox] zip entry failed, pulling it per file:', it.rel, err && err.message); }
        }
      };
      await Promise.all(Array.from({ length: Math.min(8, items.length) }, worker));
      _splashLog('[dropbox] ' + folderRel + ': ' + (items.length - left.size) + ' of ' + items.length + ' file(s) from one zip request (' + buf.length + ' bytes, ' + (Date.now() - t0) + ' ms)');
    } catch (e) {
      console.warn('[dropbox] zip of ' + folderRel + ' failed, pulling its files one by one:', e && e.message);
    }
    return [...left];
  }
  // The pull step: bulkDownload, with the zip shortcut for the folders above. onProgress(done,
  // total) is called once per file, whichever way it arrived.
  async function pullFiles(items, state, opfs, onProgress) {
    const groups = new Map();
    for (const it of items) {
      const r = String(it.rel).toLowerCase();
      const f = ZIP_FOLDERS.find((d) => r.startsWith(d + '/'));
      if (f) { if (!groups.has(f)) groups.set(f, []); groups.get(f).push(it); }
    }
    const zipJobs = ZIP_FOLDERS.filter((f) => (groups.get(f) || []).length >= ZIP_MIN_FILES).map((f) => [f, groups.get(f)]);
    if (!zipJobs.length) return bulkDownload(items, state, opfs, onProgress);   // the usual case: exactly as before
    const zipped = new Set(); for (const [, g] of zipJobs) for (const it of g) zipped.add(it);
    const total = items.length;
    let n = 0;
    const tick = onProgress ? () => { try { onProgress(++n, total); } catch (_) {} } : null;
    const leftovers = [];
    // The other files download per file WHILE the zips are in flight, so the bar keeps moving.
    await Promise.all([
      bulkDownload(items.filter((it) => !zipped.has(it)), state, opfs, tick),
      (async () => { for (const [f, g] of zipJobs) leftovers.push(...await zipPullFolder(f, g, state, opfs, tick)); })(),
    ]);
    await bulkDownload(leftovers, state, opfs, tick);
  }

  // ---- device-switch splash screen (full-screen Globe) -----------------------
  // Shows a branded overlay when sync detects files changed on another device.
  // Hidden as soon as sync completes. Uses sandpie CSS vars for dark/light mode.
  let _splashActive = false;
  let _splashTotal = 0;

  function _showSyncSplash(totalFiles) {
    _splashActive = true;
    let splash = document.getElementById('deviceSyncSplash');
    if (!splash) {
      // Fallback only — normally the element is static in sandpie.html (first paint).
      splash = document.createElement('div');
      splash.id = 'deviceSyncSplash';
      splash.innerHTML =
        '<div class="splash-grid"></div>' +
        '<div class="splash-glow"></div>' +
        '<div class="splash-content">' +
          '<div class="splash-icon-ring">' +
            '<div class="ring-outer"></div>' +
            '<div class="ring-inner"></div>' +
            '<span class="ring-emoji"><svg class="ring-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" shape-rendering="geometricPrecision" text-rendering="geometricPrecision" fill="currentColor" stroke="currentColor"><ellipse rx="50" ry="50" transform="matrix(0.112215 0 0 0.112215 27.110750 9.013440)" fill="currentColor" stroke="currentColor" stroke-width="0"></ellipse> <ellipse rx="50" ry="50" transform="matrix(0.112215 0 0 0.112215 12.889250 30.986560)" fill="currentColor" stroke="currentColor" stroke-width="0"></ellipse> <line x1="-25" y1="0" x2="25" y2="0" transform="matrix(-0.261472 0.406229 0.840873 0.541233 19.481456 20.866512)" fill="currentColor" stroke="currentColor"></line> <line x1="-25" y1="0" x2="25" y2="0" transform="matrix(-0.261472 0.406229 0.840873 0.541233 22.500000 20.866512)" fill="currentColor" stroke="currentColor"></line> <line x1="-25" y1="0" x2="25" y2="0" transform="matrix(-0.261472 0.406229 0.840873 0.541233 16.481456 20.866512)" fill="currentColor" stroke="currentColor"></line></svg></span>' +
          '</div>' +
          '<div class="splash-brand"><span class="bracket">[</span>sandpie<span class="bracket">]</span></div>' +
          '<div class="splash-tagline">Synchronizing</div>' +
          '<div class="splash-progress">' +
            '<div class="splash-progress-track"><div id="spProgFill" class="splash-progress-fill"></div></div>' +
            '<div id="spProgLabel" class="splash-progress-label"><span></span><span></span></div>' +
          '</div>' +
        '</div>';
      document.body.appendChild(splash);
    } else {
      // Static element already visible from first paint — reset any fade state.
      splash.style.opacity = '1';
      splash.style.transition = '';
    }
    _splashTotal = totalFiles;
    const fill = document.getElementById('spProgFill');
    const label = document.getElementById('spProgLabel');
    if (totalFiles > 0) {
      // Determinate: stop the pulse, width is driven by _updateSyncSplash.
      if (fill) { fill.classList.add('determinate'); fill.style.marginLeft = '0'; }
      _updateSyncSplash(0, totalFiles);
    } else {
      // Base state is the indeterminate pulse — just drop determinate.
      // Keep the label BLANK (the static markup's two empty spans) — no
      // "Syncing…" filler when there's nothing to download.
      if (fill) fill.classList.remove('determinate');
    }
  }

  // verb: what this phase does to each file — 'deleted' (cleanup passes) or 'downloaded'
  let _splashVerb = 'downloaded';
  function _updateSyncSplash(done, total, verb) {
    const fill = document.getElementById('spProgFill');
    const label = document.getElementById('spProgLabel');
    if (!fill || !label || !total) return;
    fill.classList.add('determinate');
    fill.style.marginLeft = '0';
    const pct = Math.min(100, Math.round((done / total) * 100));
    fill.style.width = pct + '%';
    label.innerHTML = '<span>' + done + ' ' + (verb || _splashVerb) + '</span><span>' + (total - done) + ' remaining</span>';
  }
  // A determinate phase on the splash (the bar restarts at 0 for each phase).
  function _showSyncSplashPhase(verb, total) {
    _splashVerb = verb;
    _showSyncSplash(total);
  }

  // Lifting the splash right after the cursor check reveals the welcome before
  // sharing.js has read the team hub. Wait for sharing's first sync/render so
  // the Sharing tab (Settings) has data when opened. Timeout guards against
  // sharing.js being absent/erroring (never hang the splash).
  function _hideSyncSplashAfterHome(instant) {
    let hidden = false;
    const doHide = () => { if (hidden) return; hidden = true; _hideSyncSplash(instant); };
    if (!window.Sandpie || !Sandpie.events || !Sandpie.events.on) { doHide(); return; }
    let off = null;
    off = Sandpie.events.on('sharing:home-rendered', () => { try { if (off) off(); } catch (_) {} doHide(); });
    setTimeout(function() { try { if (off) off(); } catch (_) {} doHide(); }, 3000);
  }

  function _hideSyncSplash(instant) {
    _splashActive = false;
    const el = document.getElementById('deviceSyncSplash');
    if (!el) return;
    // Unconditional: the bar ALWAYS lands at 100% before any close (determinate
    // run, indeterminate dehydrated-only sync, no-delta flash, or error path).
    const fill = document.getElementById('spProgFill');
    const label = document.getElementById('spProgLabel');
    if (fill) {
      fill.classList.add('determinate');   // stop the pulse
      fill.style.marginLeft = '0';
      fill.style.width = '100%';
    }
    if (label) {
      label.innerHTML = _splashTotal > 0
        ? '<span>' + _splashTotal + ' ' + _splashVerb + '</span><span>0 remaining</span>'
        : '<span>Synchronized</span><span></span>';
    }
    if (instant) { el.remove(); return; }
    el.style.opacity = '0'; el.style.transition = 'opacity .3s ease';
    setTimeout(function() { el.remove(); }, 350);
  }

  // ---- "why did the splash appear?" diagnostics -------------------------------
  // Two independent gates decide the splash, and they can disagree:
  //   1. pre-paint TIME gate in sandpie.html — removes the splash if the last
  //      successful sync was < 60s ago (logs '[splash] pre-paint …').
  //   2. this CURSOR gate — keeps it whenever Dropbox reports any delta.
  // Gate 2 counts our OWN uploads echoed back through the cursor as a "change",
  // which is how you get a splash that then has nothing to download.
  // Routine per-sync diagnostics are chatty (several lines each, and a sync runs
  // every minute or two plus on every change); off by default. Re-enable with
  // localStorage 'sandpie-splash-log' = '1'. Even then, a sync's lines are held
  // and printed only if it did something (pulled, pushed or deleted, showed the
  // splash, or failed): a no-op sync stays silent. console.warn/error always show.
  let _syncLog = null;        // the running sync's held lines
  let _syncDidWork = false;
  function _splashLog(...args) {
    try {
      if (localStorage.getItem('sandpie-splash-log') !== '1') return;
      if (_syncLog) _syncLog.push(args); else console.log(...args);
    } catch (_) {}
  }

  function _logSyncCause(delta, deletions, deltaOwn) {
    const lastTs = parseInt(localStorage.getItem(LAST_SYNC_KEY) || '0', 10);
    const age = lastTs ? Math.round((Date.now() - lastTs) / 1000) + 's ago' : 'never';
    _splashLog('[splash] sync #' + _syncCount + ' | splash on screen: ' + _splashActive
      + ' | last successful sync: ' + age
      + ' | cursor: ' + (cursor() ? 'stored' : 'none → full re-list'));
    if (delta === null) {
      _splashLog('[splash] cause: FULL RE-LIST (no cursor or empty cloud index) — every cloud file is reconsidered');
      return;
    }
    if (!delta.length && !deletions.length) {
      _splashLog('[splash] cause: no cursor delta — nothing changed remotely');
      return;
    }
    const own = new Set(deltaOwn || []);
    _splashLog('[splash] cause: cursor delta — ' + delta.length + ' changed, ' + deletions.length
      + ' deleted; ' + own.size + '/' + delta.length + ' of the changes are OUR OWN uploads echoed back');
    for (const [rel, e] of delta) {
      _splashLog('   ' + (own.has(rel) ? 'own upload  ' : 'REMOTE      ') + rel + '  rev=' + e.rev);
    }
    for (const rel of deletions) _splashLog('   deleted     ' + rel);
  }

  // The ONLY place the last-sync timestamp is written. It means "a sync actually
  // completed just now" — the pre-paint gate in sandpie.html suppresses the splash
  // on the strength of it, so stamping it when no sync ran would hide a real
  // device switch.
  function stampSynced(why) {
    localStorage.setItem(LAST_SYNC_KEY, String(Date.now()));
    try { localStorage.setItem(GATE.lastSync, String(Date.now())); } catch (_) {}
    _splashLog('[splash] last-sync timestamp refreshed (' + why + ')');
  }

  // Upload every file marked dirty (syncedMtime === 0). Extracted from sync() so the
  // pre-reload flush can push WITHOUT sync()'s pull/cleanup pass — that pass walks
  // every local file and does an opfs.exists() per cloud entry, which is far too
  // slow to hold a refresh on.
  async function pushDirty(state) {
    const opfs = Sandpie.opfs;
    const dirty = [];
    for (const rel of Object.keys(state)) {
      if (state[rel].syncedMtime !== 0) continue;
      if (!(await opfs.exists(rel))) {
        // Created and removed before it was ever uploaded (no rev): nothing to send or
        // delete, and left here it stays "unsynced" forever. With a rev, leave it.
        if (!state[rel].rev) delete state[rel];
        continue;
      }
      dirty.push({ rel, lm: await Sandpie.opfsMtime(rel), s: state[rel] });
    }
    const BATCH_SIZE = 50;
    for (let i = 0; i < dirty.length; i += BATCH_SIZE) {
      const chunk = dirty.slice(i, i + BATCH_SIZE);
      const files = await Promise.all(chunk.map(async ({ rel, lm, s }) => ({ rel, lm, s, content: await opfs.readBytes(rel) })));
      try {
        const results = await uploadBatch(files);
        for (const r of results) {
          if (r.meta && r.meta['.tag'] === 'success') {
            state[r.rel] = {
              rev: r.meta.rev || (r.s && r.s.rev) || '',
              size: r.meta.size != null ? r.meta.size : (r.s && r.s.size != null ? r.s.size : r.content.byteLength),
              syncedMtime: r.lm,
            };
            addPending(r.rel);   // protect from deletion until cursor confirms
          } else {
            console.warn('[dropbox] batch item failed:', r.rel, r.meta);
          }
        }
      } catch (err) { console.warn('[dropbox] batch upload failed:', err); }
    }
    setSyncState(state);
    return dirty.length;
  }

  // ---- pre-reload flush -------------------------------------------------------
  // Work a reload would otherwise lose or misreport: files marked dirty and files
  // uploaded but not yet confirmed by the cursor.
  function unsyncedCount() {
    const st = syncState();
    let dirty = 0;
    for (const k of Object.keys(st)) if (st[k] && st[k].syncedMtime === 0) dirty++;
    return { dirty, pending: Object.keys(pending()).length };
  }
  // Called from Sandpie.reload() before a user-initiated refresh.
  //
  // It does NOT run a full sync. sync() pulls too: it walks every local file for the
  // deletion passes and does an opfs.exists() per cloud entry, which took long enough
  // that the refresh visibly hung and then blew the timeout. Pulling is the next
  // boot's job anyway. So the flush only does what a reload would otherwise lose:
  //   1. push files marked dirty (the actual data-loss risk)
  //   2. read the cursor once, which confirms those uploads and consumes their echo
  //      — unconsumed, our own uploads look like a remote change on the next boot
  // and it exits immediately when there is nothing of ours outstanding, so a normal
  // refresh is not delayed at all.
  //
  // It does not stamp the last-sync timestamp: no pull happened, so "a sync
  // completed" would be false. It records FLUSH_KEY instead, and does so UP FRONT
  // rather than on success. FLUSH_KEY means "the next load is a deliberate,
  // user-initiated reload of this device" — and the splash exists to announce that
  // ANOTHER device changed things while you were away. A refresh you just asked for
  // is not that, however the uploads happen to go. Writing it only on success was
  // the bug behind "it waits, then splashes anyway": a flush that hit the timeout
  // cost the full wait AND left the marker unwritten.
  // Never rejects and never outlives timeoutMs.
  async function flushBeforeReload({ timeoutMs = 2500 } = {}) {
    if (!tokens()) return { ran: false, reason: 'dropbox not connected' };
    localStorage.setItem(FLUSH_KEY, String(Date.now()));
    try { localStorage.setItem(GATE.flush, String(Date.now())); } catch (_) {}
    const before = unsyncedCount();
    // Only UNSENT edits are worth waiting for. `pending` means "uploaded, waiting for
    // the cursor to confirm" — the bytes are already in Dropbox, nothing can be lost,
    // and the echo it produces no longer matters now that the splash is decided by
    // toDownload rather than the delta. Waiting on pending was making ordinary
    // refreshes slow for no benefit.
    if (!before.dirty) {
      console.log('[reload] no unsent edits — reloading immediately ('
        + before.pending + ' upload(s) awaiting cursor confirmation, which needs no work here)');
      return { ran: false, reason: 'nothing to flush', before };
    }
    console.log('[reload] flushing ' + before.dirty + ' unsent edit(s) — ' + before.pending + ' already-uploaded pending');
    const work = (async () => {
      // Brief wait only: a periodic sync mid-flight will finish its own push.
      const t0 = Date.now();
      while (_syncing && Date.now() - t0 < 1500) await new Promise(r => setTimeout(r, 100));
      // Another tab syncing: wait briefly for it; if it is still busy, upload anyway
      // (overwrite uploads are safe to repeat) but leave the listing to that tab.
      const pushed = await withSyncLock(async (held) => {
        // The uploads' echo is absorbed by the next boot's change feed (same rev: nothing
        // to pull). Reading the feed here would advance the cursor past other devices'
        // changes without applying them.
        return await pushDirty(heldState());
      }, 1000);
      const after = unsyncedCount();
      console.log('[reload] flush done — pushed ' + pushed + '; ' + after.dirty + ' dirty, ' + after.pending + ' pending left');
      return { ran: true, pushed, before, after };
    })();
    let timer = null;
    const timeout = new Promise(res => {
      timer = setTimeout(() => {
        console.warn('[reload] flush exceeded ' + timeoutMs + 'ms — reloading with uploads outstanding;'
          + ' they stay marked dirty and go up on the next sync');
        res({ ran: true, timedOut: true, before });
      }, timeoutMs);
    });
    try { return await Promise.race([work, timeout]); }
    catch (e) {
      console.warn('[reload] flush failed, reloading anyway:', e && e.message);
      return { ran: false, reason: (e && e.message) || 'error' };
    } finally {
      clearTimeout(timer);   // work won: don't let the loser warn afterwards
    }
  }

  // ---- the sync engine (working dir only) ------------------------------------
  // Returns { ok, reason }. Callers that need to know whether a sync REALLY happened
  // (flushBeforeReload, which must not refresh the last-sync timestamp otherwise)
  // check `ok`; the periodic caller ignores it.
  async function sync(opts = {}) {
    if (!tokens()) return { ok: false, reason: 'dropbox not connected' };
    if (_syncing) return { ok: false, reason: 'a sync is already running' };
    if (Sandpie.isGenerating()) {
      // Deliberately not overridden for a pre-reload flush: this guard exists to keep
      // a sync from PULLING (and deleting/overwriting) while a turn is writing files.
      _splashLog('[splash] sync SKIPPED — a model turn is generating; last-sync timestamp stays stale');
      return { ok: false, reason: 'a model turn is generating' };
    }
    _syncing = true;   // claimed before the lock request, so this page cannot queue a second one
    // Who waits for another tab's sync instead of standing down:
    //  - this page's FIRST sync: it ends the boot splash and starts the watcher,
    //    so it must run here (after the other tab's, it is a cheap empty delta);
    //  - a sync with local edits waiting (the post-turn sync): the other tab's
    //    sync may have read the ledger before these marks, so do not leave them
    //    for the next tick. If that tab is still busy after 30s, the tick retries.
    let dirty = false;
    try { dirty = Ledger.dirtyPaths().length > 0; } catch (_) {}
    const waitMs = !initialSyncDone ? Infinity : (dirty ? 30000 : 0);
    const r = await withSyncLock((held) => held ? runSync(opts) : null, waitMs);
    if (r === null) { _syncing = false; return { ok: false, reason: 'a sync is already running in another tab' }; }
    return r;
  }
  async function runSync(opts) {
    // Device-switch detection: if last sync was < 5 min ago, skip the splash
    // DISABLED after testing — splash now fires on any cursor delta.
    // const _lastSync = parseInt(localStorage.getItem(LAST_SYNC_KEY) || '0', 10);
    // const _isRecent = (Date.now() - _lastSync) < 300000;
    _syncing = true; setBusy(true); _syncCount++; _syncStartedAt = Date.now();
    _syncLog = []; _syncDidWork = false;
    let outcome = { ok: false, reason: 'did not finish' };
    const firstSync = !initialSyncDone;
    const opfs = Sandpie.opfs;
    const openFilePath = Sandpie.openFilePath();
    try {
      await ensureWorkingRoot();
      dbxStatus('', 'connected');
      const ch = opts.full ? await cloudScan() : await cloudChanges();
      const { delta, deletions, deltaOwn } = ch;
      // Device-switch signal: the cursor reported changes (adds/changes OR
      // deletions). No stale-time gate — splash fires on ANY delta now.
      // (delta covers dehydrated files too — they still changed on another device.)
      const _deviceSwitch = !!((delta && delta.length > 0) || (deletions && deletions.length > 0));
      _logSyncCause(delta, deletions, deltaOwn);

      const state = heldState();
      // hub-managed subtree: drop legacy state entries so neither Pass 1 nor the
      // dirty-push loop ever touches it (see NOSYNC_PREFIX)
      for (const k of Object.keys(state)) if (isNoSyncRel(k)) delete state[k];
      // ── Dropbox is the authority: a local copy whose cloud file is gone goes too ──
      let removedAny = false;
      const p = pending();
      const isConv = p => p.includes('conversations');
      let allLocal = [], removedCount = 0, keptCount = 0;
      // `state` is this sync's HELD copy of the ledger, read when the sync started. A file
      // created while the sync runs is marked dirty in the LIVE ledger only, so the held copy
      // has no entry for it and it looked like an orphan: 2026-11-18 a 470-file memory-doctor
      // copy written mid-sync was deleted here. Check the live ledger and the file's age too.
      const liveLedger = syncState();
      const dirtyOrPending = (path) => (state[path] && state[path].syncedMtime === 0) || (liveLedger[path] && liveLedger[path].syncedMtime === 0) || !!p[path];
      // First DECIDE what goes (toDelete), then delete it, so the splash can show the
      // deletions as a progress bar like the downloads (2026-11-19, Android).
      const toDelete = new Map();   // path -> 'pass1' (ledgered) | 'pass2' (no ledger entry)
      if (ch.mode === 'scan' && ch.absent) {
        // C3: an absent/empty scan is NOT authoritative: deleting against it would wipe
        // every clean local file on a transient blip.
        _splashLog('[dropbox] cleanup SKIPPED — cloud listing not authoritative (absent/empty); no local deletes this pass');
      } else if (ch.mode === 'scan') {
        // Only folders the scan listed are judged (ch.covered): elsewhere absence means nothing.
        const inCloud = new Set(Object.keys(ch.cloud).map((k) => k.toLowerCase()));
        // ── Pass 1: ledgered local copies whose cloud file is gone ──
        for (const path of Object.keys(state)) {
          if (isWorkRel(path) || !ch.covered(path) || inCloud.has(path.toLowerCase())) continue;
          if (dirtyOrPending(path)) { if (isConv(path)) console.debug('[dropbox] PASS1 KEEP (dirty/pending):', path); continue; }
          toDelete.set(path, 'pass1');
        }
        // ── Pass 2: local files with no ledger entry and no cloud file ──
        try { allLocal = await opfs.list(); } catch (e) { console.warn('[dropbox] opfs.list() FAILED:', e && e.message); }
        for (const path of allLocal) {
          if (toDelete.has(path)) continue;
          if (isNoSyncRel(path) || isWorkRel(path) || !ch.covered(path) || inCloud.has(path.toLowerCase())) { keptCount++; continue; }
          if (dirtyOrPending(path)) { keptCount++; continue; }
          if (!state[path] && !liveLedger[path]) {
            // only an orphan if it predates this sync (a file written during it is new; its upload is next)
            let lm = 0; try { lm = await Sandpie.opfsMtime(path); } catch (_) {}
            if (!lm || lm >= _syncStartedAt) { keptCount++; continue; }
          }
          if (isConv(path)) console.debug('[dropbox] PASS2 DELETE orphan:', path);
          toDelete.set(path, 'pass2');
        }
      } else if (deletions && deletions.length) {
        // The feed reported deletions: their clean local copies go. The feed names a deleted
        // folder only, not what was in it, so a deleted folder takes every ledgered copy under it.
        for (const path of Object.keys(state)) {
          if (isWorkRel(path) || isNoSyncRel(path) || !deletions.some((d) => relUnder(path, d))) continue;
          if (dirtyOrPending(path)) { keptCount++; continue; }
          toDelete.set(path, 'pass1');
        }
      }

      // ── Delete what the passes chose, with progress on the splash ──
      const delTotal = toDelete.size;
      if (_splashActive && delTotal) {
        _splashLog('[splash] KEEPING splash — ' + delTotal + ' local file(s) to delete');
        _showSyncSplashPhase('deleted', delTotal);
      }
      let delDone = 0;
      for (const [path, pass] of toDelete) {
        try {
          if (pass === 'pass1') {
            const exists = await opfs.exists(path);
            if (isConv(path)) console.debug('[dropbox] PASS1 DELETE:', path, 'exists=', exists);
            if (!exists) { delete state[path]; continue; }
            await opfs.remove(path);
            delete state[path]; removedAny = true; removedCount++;
          } else {
            await opfs.remove(path);
            if (state[path]) delete state[path];
            removedAny = true; removedCount++;
          }
        } catch (e) {
          console.warn('[dropbox] ' + pass.toUpperCase() + ' remove FAILED:', path, e && e.message);
        } finally {
          delDone++;
          if (_splashActive && delTotal) _updateSyncSplash(delDone, delTotal, 'deleted');
        }
      }
      if (toDelete.size || ch.mode === 'scan') _splashLog('[dropbox] cleanup done (' + ch.mode + '):', removedCount, 'deleted,', keptCount, 'kept');

      // pull
      const toConsider = ch.mode === 'scan' ? Object.entries(ch.cloud) : delta;
      const latestOf = new Map(toConsider);   // the feed may hold several entries for one path: the last is current
      const toDownload = [];
      const local = await localFileSet(opfs);              // after passes 1/2 removed their files
      for (const [path, e] of toConsider) {
        if (e.kind !== 'file') continue;
        if (isNoSyncRel(path)) continue;                    // hub-managed — never pull the stale mirror
        if (dehydrated() && !isExemptRel(path)) {
          // On-demand: never download eagerly — but a hydrated local copy whose
          // cloud rev moved on is STALE, and hydrate() serves whatever exists
          // locally without a rev check. Drop the clean stale copy (OPFS-only —
          // opfs.remove never emits file:deleted, Dropbox untouched) so the next
          // touch re-hydrates fresh. Keep the open file and any unsynced edit.
          const s = state[path];
          const ce = latestOf.get(path) || e;
          if (s && s.rev !== ce.rev && s.syncedMtime !== 0 && path !== openFilePath
              && !p[path] && await local.has(path)) {
            const lm = await Sandpie.opfsMtime(path);
            if (lm <= s.syncedMtime) {
              try { await opfs.remove(path); delete state[path]; } catch (_) {}
            }
          }
          continue;
        }
        const s = state[path];
        const localExists = await local.has(path);
        if (!s) {
          if (localExists) state[path] = { rev: e.rev, size: e.size, syncedMtime: await Sandpie.opfsMtime(path) };
          else toDownload.push({ rel: path, cloudPath: e.path, e });
          continue;
        }
        const cloudChanged = s.rev !== e.rev;
        if (path === openFilePath) continue;
        if (cloudChanged || !localExists) { toDownload.push({ rel: path, cloudPath: e.path, e }); continue; }
        state[path].size = e.size;
      }
      // Splash is static in sandpie.html (first paint). Keep it ONLY when there are
      // files to download, because that is the only thing it displays — a progress
      // bar. Deciding on the cursor delta instead (the old _deviceSwitch test) kept
      // it up at 0/0 for syncs with no work: our own uploads come back through the
      // cursor as "changes", and in dehydrated mode remote changes are not downloaded
      // eagerly at all. Both cases are a delta with an empty toDownload.
      if (_splashActive) {
        if (toDownload.length) {
          _splashLog('[splash] KEEPING splash — ' + toDownload.length + ' file(s) to download');
          _showSyncSplashPhase('downloaded', toDownload.length);
        } else {
          _splashLog('[splash] lifting splash — nothing to download'
            + (_deviceSwitch ? ' (the cursor delta needs no local writes)' : ' (no cursor delta)'));
          // no work: the post-bulkDownload hide covers this; never wait on sharing
        }
      }
      await pullFiles(toDownload, state, opfs, _splashActive ? function(d, t) { _updateSyncSplash(d, t); } : null);
      // All user-visible pull work is done (pass 1/2 deletions + every download).
      // Lift the full-screen splash NOW — pushDirty/dehydratePurge below are
      // local/upload/prune work the user should never wait on.
      if (_splashActive) _hideSyncSplash(true);

      // push: only files explicitly marked dirty (syncedMtime===0) by edit events.
      // A full-scan upload that treated "no state entry" as dirty has been removed
      // because it causes mega-uploads when localStorage state is lost or reset and
      // Dropbox already holds the correct copies. Dropbox is the authority; we only
      // upload files the conversation itself created or edited.
      // NOTE: the open file is skipped when PULLING (never clobber what someone is
      // editing) but must NOT be skipped here — a Save in the viewer marks the open
      // file dirty, and skipping it meant the user's own edit sat unuploaded until
      // they closed the file.
      const dirtyCount = await pushDirty(state);
      // The feed's changes are applied: move the cursor past them.
      if (ch.cursor) setCursor(ch.cursor);

      // Dehydrate files not modified in the last 24h.
      if (dehydrated()) await dehydratePurge();
      if (!firstSync) await purgeWorkCopies();

      // Any change-feed activity should refresh the viewer, which lists cloud
      // folders live in on-demand mode. Adds of cloud-only files skip download
      // (toDownload empty) and remote deletes remove nothing from OPFS
      // (removedAny false), so without delta/deletions here the viewer would only
      // update on a manual page refresh.
      const cursorChanged = (delta && delta.length) || (deletions && deletions.length);
      // The boot sync alone is not news for the log: it prints only if it moved files.
      if (toDownload.length || dirtyCount || removedAny || cursorChanged) _syncDidWork = true;
      if (toDownload.length || removedAny) bumpSyncGen();   // the other tabs refresh their lists
      if (firstSync || toDownload.length || dirtyCount || removedAny || cursorChanged) {
        await Sandpie.refreshFiles();
        await Sandpie.refreshConversations();
        // Let sharing.js react to pulled changes (e.g. a new file in shared-incoming
        // → refresh the invite notifications + banner without a manual refresh).
        try { Sandpie.events.emit('sync:done', { downloaded: toDownload.map(d => d.rel), deletions: deletions || [] }); } catch (_) {}
      }
      // Tell open pages (web apps, same origin) which files changed in the cloud, so an app
      // can reload its data instead of polling. Our own uploads echoed back are left out.
      if (delta && (delta.length || (deletions && deletions.length))) {
        const own = new Set(deltaOwn || []);
        _announceFiles(delta.filter(([rel, e]) => !own.has(rel) && e && e.kind !== 'folder').map(([rel]) => rel).concat(deletions || []), 'cloud');
      }
      // Remember when sync last completed — used to detect device switches on next load
      stampSynced('sync #' + _syncCount + ' completed');
      // Pending deletes are background cleanup — never block the splash or the sync
      // timestamp. Fire-and-forget so the user never waits on paced delete_v2 calls.
      flushPendingDeletes().catch(e => console.warn('[dropbox] pending-delete retry failed:', e && e.message));
      outcome = { ok: true };
    } catch (e) {
      dbxStatus('Sync failed: ' + e.message, 'error');
      // The timestamp is only stamped on the success path above, so a throw here
      // leaves it stale — that alone can make the next reload splash.
      console.warn('[splash] sync #' + _syncCount + ' THREW before stamping the last-sync timestamp'
        + ' — it stays stale, so the next reload may splash:', e);
      outcome = { ok: false, reason: (e && e.message) || 'sync threw' };
    } finally {
      initialSyncDone = true; setBusy(false); _syncing = false; _lastSyncAt = Date.now();
      const held = _syncLog || []; _syncLog = null;
      if (_syncDidWork || _splashActive || !outcome.ok) for (const a of held) try { console.log(...a); } catch (_) {}
      try { localStorage.setItem(SYNC_RUN_KEY, String(_lastSyncAt)); } catch (_) {}
      if (_splashActive) _hideSyncSplashAfterHome();
    }
    return outcome;
  }



  // ---- when to sync: change notification + fallback timer ---------------------
  // Dropbox's list_folder/longpoll holds a request open on the stored cursor and
  // answers {changes:true} as soon as anything under the working root changes
  // (no token: it only says "something changed"). It is ONLY a trigger: the work
  // is the same sync() as before, whose cursor delta + rev check decide what to
  // pull, so this changes when a sync runs, never what it does to OPFS.
  //
  // The timer stays as the backstop for what the cursor never reports (pending
  // deletes, the 24h dehydrate purge, sharing) and for any longpoll outage:
  //   - longpoll healthy:  a sync at least every SYNC_FALLBACK_MS. It must stay
  //     under sandpie.html's RECENT_SYNC_MS (5 min), or a casual refresh would
  //     stop skipping the device-switch splash.
  //   - longpoll failing:  every SYNC_POLL_MS, as before.
  //   - local edits waiting (dirty in the ledger, including walios/pyodide marks
  //     that never fire file:changed): a sync on the next tick.
  // Pacing is shared by every tab (SYNC_RUN_KEY): any tab's sync counts, so N
  // open tabs do not make N periodic syncs. Woken syncs are at least
  // WAKE_MIN_GAP_MS apart, so a folder that never stops changing costs at most
  // one sync per gap instead of one on the heels of the last. The first change
  // after a quiet spell still lands at once.
  const LONGPOLL_URL = 'https://notify.dropboxapi.com/2/files/list_folder/longpoll';
  const LONGPOLL_TIMEOUT_S = 120;      // Dropbox allows 30..480 (it adds up to 90s jitter)
  const SYNC_TICK_MS = 30000;
  const SYNC_POLL_MS = 60000;
  const SYNC_FALLBACK_MS = 120000;
  const WAKE_MIN_GAP_MS = 10000;
  let _lastSyncAt = 0;                 // end of the last sync() THIS page ran (ok or failed)
  let _lastWakeSyncAt = 0;             // end of the last sync the longpoll woke here
  function lastSyncAnyTab() {
    let t = 0; try { t = parseInt(localStorage.getItem(SYNC_RUN_KEY) || '0', 10) || 0; } catch (_) {}
    return Math.max(_lastSyncAt, t);
  }
  // gen: each start() gets a new one and a loop exits as soon as it is no longer
  // the current one, so a stop() + start() inside a sleep never leaves two loops.
  const _watch = { running: false, healthy: false, failures: 0, abort: null, wakes: 0, lastError: '', gen: 0, loops: 0, lastWake: null };
  const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function syncTick(now = Date.now()) {   // now: tests only
    if (document.hidden || !tokens()) return;
    if (!_watch.running && initialSyncDone) watchChanges();
    const age = now - lastSyncAnyTab();
    const due = age >= (_watch.healthy ? SYNC_FALLBACK_MS : SYNC_POLL_MS);
    let dirty = false;
    try { dirty = Ledger.dirtyPaths().length > 0; } catch (_) {}
    if (due || dirty) sync();
  }

  // One longpoll loop per page. It never syncs while the tab is hidden (the old
  // timer did not either); syncTick catches up when the tab returns.
  async function watchChanges() {
    if (_watch.running) return;
    _watch.running = true;
    const gen = ++_watch.gen;
    const live = () => _watch.gen === gen && _watch.running;
    _watch.loops++;
    try {
      while (live() && tokens()) {
        const c = cursor();
        if (!c || !initialSyncDone || document.hidden) { await _sleep(5000); continue; }
        let data = null;
        try {
          const ac = new AbortController(); _watch.abort = ac;
          // Not dbxFetch: its 4 request slots would sit blocked for the whole hold.
          const res = await fetch(LONGPOLL_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cursor: c, timeout: LONGPOLL_TIMEOUT_S }), signal: ac.signal });
          if (res.ok) data = await res.json();
          else _watch.lastError = 'HTTP ' + res.status + ' ' + (await res.text().catch(() => '')).slice(0, 120);
        } catch (e) {
          if (!live()) break;
          _watch.lastError = (e && e.message) || String(e);
        } finally { if (_watch.gen === gen) _watch.abort = null; }
        if (!live()) break;
        if (!data) {
          // A reset/expired cursor (409) is repaired by the next sync's own full
          // re-list; until then, back off and let the timer carry the load.
          _watch.healthy = false; _watch.failures++;
          await _sleep(Math.min(300000, 15000 * Math.pow(2, Math.min(_watch.failures - 1, 5))));
          continue;
        }
        _watch.healthy = true; _watch.failures = 0; _watch.lastError = '';
        if (data.changes && cursor() === c) {
          _watch.wakes++;
          // Short settle: a save of several files arrives as one burst, and our
          // own uploads echo back here right after a sync pushes them.
          await _sleep(1500);
          // Self-change deferral: the pending-delete flush we just committed echoes back
          // here as a wake. That flush already confirmed its deletions server-side and
          // trimmed ledger+index, so this wake sync is redundant bookkeeping - defer it
          // until the window expires (a delete storm keeps refreshing the window, so an
          // rm -rf no longer syncs per flush). Sleeping here, not skipping, keeps the
          // longpoll from re-arming on an unmoved cursor and spinning.
          while (live() && Date.now() < _selfChangeUntil) await _sleep(500);
          // Short polls, not one long sleep, so stop() never waits the gap out.
          while (live() && Date.now() - _lastWakeSyncAt < WAKE_MIN_GAP_MS) await _sleep(500);
          // Another tab may have pulled it meanwhile (the cursor is shared).
          // lastWake: what this wake did, for diagnostics (changeWatch.state()).
          if (live() && cursor() === c && !document.hidden) {
            const r = await sync(); _lastWakeSyncAt = Date.now();
            _watch.lastWake = { at: _lastWakeSyncAt, ok: !!(r && r.ok), reason: (r && r.reason) || '' };
          } else _watch.lastWake = { at: Date.now(), ok: false, reason: !live() ? 'stopped' : cursor() !== c ? 'cursor already moved' : 'hidden' };
          // A sync that could not run (a turn is generating, another sync holds
          // the engine) leaves the cursor where it was, and the next longpoll on it
          // would answer at once. Wait for some sync to move it, up to the timer's pace.
          for (let i = 0; i < 60 && live() && cursor() === c; i++) await _sleep(1000);
        }
        if (data.backoff && live()) await _sleep(data.backoff * 1000);
      }
    } finally {
      _watch.loops--;
      if (_watch.gen === gen) { _watch.running = false; _watch.healthy = false; }
    }
  }
  function stopWatchingChanges() {
    _watch.running = false;
    _watch.gen++;   // retire the current loop even if it is sleeping
    try { if (_watch.abort) _watch.abort.abort(); } catch (_) {}
    _watch.abort = null;
  }

  // ---- file-browser status + event reactions --------------------------------
  function fileStatus(path, opfsMtime) {
    const s = syncState()[path];
    if (!s) return null;
    return opfsMtime <= s.syncedMtime ? 'synced' : 'modified';
  }
  function onFileChanged(path) {
    const rel = String(path).replace(/^\/+/, '');
    if (!rel) return;
    if (isNoSyncRel(rel)) return;   // hub-managed — sharing.js owns its cloud side
    if (_pulling.has(rel)) return;  // a file WE just downloaded, not a user edit
    const st = syncState();
    if (st[rel]) st[rel].syncedMtime = 0; else st[rel] = { rev: '', size: 0, syncedMtime: 0 };
    setSyncState(st);
  }
  // Remove a path (and its subtree) from BOTH the sync state and the cloud index.
  // The file viewer and the worker read the cloud index in dehydrated mode, so
  // skipping the index left a deleted cloud-only placeholder still showing (and
  // re-listable) after the delete. Re-pushes the trimmed index to the worker.
  // ---- moving a workspace path (folders.js) ---------------------------------------
  // One file or folder moves in the cloud AND in OPFS, and the sync ledger + cloud index
  // are re-keyed from the old path to the new one, so nothing is downloaded or uploaded
  // again (a repo's .git stays put). Sync is held off while it runs. The destination
  // must not exist (the caller picks a free name). Returns { ok, cloud, local }.
  async function localMove(from, to) {
    const O = Sandpie.opfs;
    const fp = from.split('/'), tp = to.split('/');
    let srcParent; try { srcParent = await O.resolveDir(fp.slice(0, -1)); } catch (_) { return false; }
    const name = fp[fp.length - 1];
    let h = null;
    try { h = await srcParent.getDirectoryHandle(name); } catch (_) { try { h = await srcParent.getFileHandle(name); } catch (_) { return false; } }
    const dstParent = await O.resolveDir(tp.slice(0, -1), { create: true });
    const dstName = tp[tp.length - 1];
    if (typeof h.move === 'function') { await h.move(dstParent, dstName); return true; }
    // No FileSystemHandle.move: copy the tree, then remove the source.
    const copy = async (src, parent, nm) => {
      if (src.kind === 'file') {
        const f = await src.getFile();
        const fh = await parent.getFileHandle(nm, { create: true });
        const w = await fh.createWritable(); await w.write(await f.arrayBuffer()); await w.close();
        return;
      }
      const d = await parent.getDirectoryHandle(nm, { create: true });
      for await (const [n, c] of src.entries()) await copy(c, d, n);
    };
    await copy(h, dstParent, dstName);
    await srcParent.removeEntry(name, { recursive: true });
    return true;
  }
  async function movePath(fromRel, toRel) {
    const norm = (x) => String(x || '').replace(/\\/g, '/').split('/').filter(Boolean).join('/');
    const from = norm(fromRel), to = norm(toRel);
    if (!from || !to || from === to) throw new Error('movePath: bad paths');
    if (/^sandpie(\/|$)/i.test(from) || /^sandpie(\/|$)/i.test(to)) throw new Error('movePath: sandpie data is never moved');
    if ((to.toLowerCase() + '/').startsWith(from.toLowerCase() + '/')) throw new Error('movePath: cannot move a folder into itself');
    const lf = from.toLowerCase(), under = (k) => { const kk = k.toLowerCase(); return kk === lf || kk.startsWith(lf + '/'); };
    for (let i = 0; i < 300 && _syncing; i++) await new Promise(r => setTimeout(r, 100));
    if (_syncing) throw new Error('movePath: a sync is still running');
    _syncing = true;
    // Another tab's sync must not interleave with the move (it reads the same paths'
    // changes and writes the ledger); queue behind it, never drop the user's move.
    return withSyncLock(() => movePathLocked(from, to, under), 30000).finally(() => { _syncing = false; });
  }
  async function movePathLocked(from, to, under) {
    try {
      const st0 = syncState();
      const ledgered = Object.keys(st0).some((k) => under(k) && st0[k] && st0[k].rev);
      const inCloud = tokens() ? !!(await dbxMeta(relToCloud(from), false)) : ledgered;
      let cloud = false;
      if (inCloud && tokens()) {
        const args = { from_path: relToCloud(from), to_path: relToCloud(to), autorename: false, allow_ownership_transfer: false };
        try { await api('/2/files/move_v2', args); }
        catch (e) {
          if (!/too_many_files|too_many_write_operations/.test(String(e && e.message))) throw e;
          // Very big folders: the batch API, polled until done.
          let job = await api('/2/files/move_batch_v2', { entries: [{ from_path: args.from_path, to_path: args.to_path }], autorename: false });
          for (let i = 0; job && job['.tag'] === 'async_job_id' && i < 600; i++) {
            await new Promise(r => setTimeout(r, 1000));
            const st = await api('/2/files/move_batch/check_v2', { async_job_id: job.async_job_id });
            if (st['.tag'] === 'complete') { job = st; break; }
            if (st['.tag'] === 'failed') throw new Error('move_batch failed: ' + JSON.stringify(st).slice(0, 200));
          }
        }
        cloud = true;
      } else if (inCloud) throw new Error('movePath: ' + from + ' is in the cloud and the cloud is not connected');
      const local = await localMove(from, to);
      // Re-key: ledger entries under `from` now live under `to`.
      const rekey = (k) => to + k.slice(from.length);
      const st = syncState(); let sCh = false;
      for (const k of Object.keys(st)) if (under(k)) { st[rekey(k)] = st[k]; delete st[k]; sCh = true; }
      if (sCh) setSyncState(st);
      try { Sandpie.events.emit('file:moved', { from, to }); } catch (_) {}
      return { ok: true, cloud, local };
    } finally { _syncing = false; }
  }


  function forgetFromState(rel) {
    const lk = String(rel).toLowerCase();
    const st = syncState(); let sChanged = false;
    for (const k of Object.keys(st)) { const kk = k.toLowerCase(); if (kk === lk || kk.startsWith(lk + '/')) { delete st[k]; sChanged = true; } }
    if (sChanged) setSyncState(st);
  }
  // ---- delete handshake (confirm-before-trim) -------------------------------
  // A delete_v2 that fails (rate-limit, network, offline) used to trim the ledger
  // FIRST, ghosting the file: still in Dropbox but missing from the manifest, so
  // invisible in the viewer and unreachable by any cleanup. Now the ledger entry
  // stays and the rel is tracked in dbxfull-pending-deletes until the deletion is
  // CONFIRMED — delete_v2 success (incl. not_found), or the cursor delta reports
  // it. sync() retries pending deletes every pass, so a stuck path stays visible
  // (never ghosted) and self-heals once the transport recovers. Visible is the
  // safe direction: a click hydrates it back, it is never silently hidden.
  const PENDING_DEL_KEY = 'dbxfull-pending-deletes';
  function pendingDeletes() { try { return JSON.parse(localStorage.getItem(PENDING_DEL_KEY) || '[]'); } catch { return []; } }
  function setPendingDeletes(list) { try { localStorage.setItem(PENDING_DEL_KEY, JSON.stringify([...new Set(list)])); } catch (_) {} }
  function removePendingDelete(rel) { setPendingDeletes(pendingDeletes().filter(r => r !== rel)); }
  function onFileDeleted(path) {
    const rel = String(path).replace(/^\/+/, '');
    if (isNoSyncRel(rel)) { forgetFromState(rel); return; }   // hub-managed: tidy local bookkeeping, never touch the personal cloud
    // No cloud rev in the ledger does not mean "not in the cloud" any more: an on-demand
    // file is in the cloud with no local copy. It goes through the handshake like the
    // rest; a path that was never uploaded comes back not_found, which confirms it.
    // Handshake: keep the ledger entry until the remote delete is confirmed.
    const pend = pendingDeletes();
    if (!pend.includes(rel)) { pend.push(rel); setPendingDeletes(pend); }
    if (!tokens()) return;   // offline: stays pending; sync() retries once connected
    schedulePendingFlush();   // debounced: an rm -rf burst lands as ONE batched flush
  }
  // ---- pending-delete flush (batched + directory-rooted) --------------------
  // retryPendingDeletes used to fire one paced delete_v2 PER path: an rm -rf (or
  // the boot-time scripts prune) spammed N sequential calls and tripped the 429
  // wall the pacing block at the top works around. flushPendingDeletes instead:
  //   1. is debounced (schedulePendingFlush), so a burst of file:deleted events
  //      lands in ONE flush;
  //   2. collapses a fully-covered directory into ONE root delete — delete_v2 on
  //      a folder is recursive server-side, so when EVERY cloud and ledger path
  //      under dir/ is already pending, deleting the root is exactly equivalent
  //      and one API call (if anything under dir/ stays alive, the files are
  //      deleted individually and the root is never touched);
  //   3. sends the rest through files/delete_batch (one rate-limited call per
  //      1000 paths; a single path keeps the plain delete_v2).
  // The confirm-before-trim handshake is untouched: a rel leaves the pending list
  // (and the ledger) only after its deletion is CONFIRMED — delete success (incl.
  // not_found) — so a failed batch keeps every path visible and self-healing.
  let _pendingDeleteInFlight = false;
  let _selfChangeUntil = 0;   // defer the longpoll wake-sync after our own delete flush
  const PENDING_FLUSH_MS = 1500;
  let _pendingFlushTimer = 0, _pendingFlushFirst = 0;
  function schedulePendingFlush() {
    // True debounce (each new delete resets the timer) with a max wait, so one
    // rm -rf collapses into a single batch but a steady drip cannot starve it.
    const now = Date.now();
    if (!_pendingFlushFirst) _pendingFlushFirst = now;
    if (_pendingFlushTimer) clearTimeout(_pendingFlushTimer);
    if (now - _pendingFlushFirst >= 10000) {   // steady drip: stop postponing, flush now
      _pendingFlushFirst = 0; _pendingFlushTimer = 0;
      flushPendingDeletes().catch((e) => console.warn('[dropbox] pending-delete flush failed:', e && e.message));
      return;
    }
    _pendingFlushTimer = setTimeout(() => {
      _pendingFlushTimer = 0; _pendingFlushFirst = 0;
      flushPendingDeletes().catch((e) => console.warn('[dropbox] pending-delete flush failed:', e && e.message));
    }, PENDING_FLUSH_MS);
  }
  async function flushPendingDeletes() {
    if (_pendingDeleteInFlight) return;   // don't double-process on overlapping syncs
    _pendingDeleteInFlight = true;
    try {
    const pend = pendingDeletes();
    if (!pend.length || !tokens()) return;
    // 1) a pending parent swallows its children (the bridge reports the folder and its files)
    const roots = [];
    for (const rel of [...pend].sort((a, b) => a.length - b.length || a.localeCompare(b))) {
      const k = rel.toLowerCase();
      if (roots.some((r) => { const rk = r.toLowerCase(); return k === rk || k.startsWith(rk + '/'); })) continue;
      roots.push(rel);
    }
    const dirDeletes = [], covered = new Map();   // (folder collapse needed the cloud tree: gone)
    // 3) the plan: collapsed dirs first, then the leftover singles — one batch
    const planned = dirDeletes.map((d) => ({ rel: d, covers: covered.get(d.toLowerCase()) }));
    for (const rel of roots) {
      const k = rel.toLowerCase();
      if (dirDeletes.some((d) => { const dk = d.toLowerCase(); return k === dk || k.startsWith(dk + '/'); })) continue;
      planned.push({ rel, covers: null });
    }
    const confirmed = new Set();
    for (let i = 0; i < planned.length; i += 1000) {
      const chunk = planned.slice(i, i + 1000).map((x) => ({ path: relToCloud(x.rel), plan: x }));
      try {
        const res = chunk.length === 1
          ? { ok: [chunk[0]], failed: [] }   // a single path: plain delete_v2, no batch overhead
          : await deleteBatch(chunk);
        for (const a of res.ok) {
          confirmed.add(a.plan.rel);
          if (a.plan.covers) for (const c of a.plan.covers) confirmed.add(c);
        }
        for (const f of res.failed) console.warn('[dropbox] delete failed (stays pending):', f.arg.path, JSON.stringify(f.reason).slice(0, 200));
      } catch (e) {
        const msg = String((e && e.message) || e);
        if (/not_found/i.test(msg)) {   // already gone server-side: nothing to delete, confirm it
          for (const a of chunk) { confirmed.add(a.plan.rel); if (a.plan.covers) for (const c of a.plan.covers) confirmed.add(c); }
          continue;
        }
        console.warn('[dropbox] delete_batch pending (will retry):', e && e.message);
      }
    }
    if (confirmed.size) _selfChangeUntil = Date.now() + 8000;   // our batch commit wakes the longpoll: defer that redundant sync (this flush already confirmed + trimmed)
    if (confirmed.size) {
      const confList = [...confirmed];
      // a collapsed dir forgets its whole subtree — its children are redundant
      const forgetList = confList.filter((r) => {
        const rk = r.toLowerCase();
        return !confList.some((o) => { const ok2 = o.toLowerCase(); return ok2 !== rk && rk.startsWith(ok2 + '/'); });
      });
      const confirmedLC = new Set(confList.map((r) => r.toLowerCase()));
      setPendingDeletes(pend.filter((r) => !confirmedLC.has(r.toLowerCase())));
      for (const rel of forgetList) forgetFromState(rel);
    }
    } finally { _pendingDeleteInFlight = false; }
  }
  // Fetch one dehydrated file into OPFS. Shared by the provider's hydrate() hook
  // and the service worker's /files/ fault-in — both need exactly this, and a
  // second copy would drift.
  async function hydrateRel(rel) {
    const r0 = String(rel).replace(/^\/+/, '');
    // Legacy-path fallback: sandpie/artifacts/ was migrated OUT to artifacts/
    // (one-time migration, retired 2026-09-18). A stored path under the dead
    // prefix is not in the cloud: the download below retries the new place.
    let r = r0;
    // Team packages aren't in the personal workspace: sharing.js fetches them
    // from their hub folder on first read.
    if (r.startsWith('sandpie/shared-installed/')) return !!(window.SandpieSharing && SandpieSharing.hydrate && await SandpieSharing.hydrate(r));
    if (!dehydrated() || isExemptRel(r)) return false;
    if (await Sandpie.opfs.exists(r)) return true;
    // Ask for the file itself: not_found = genuinely absent (no index to ask first).
    let got = await downloadMeta(relToCloud(r));
    if (!got && r0.startsWith('sandpie/artifacts/')) { r = r0.slice('sandpie/'.length); if (await Sandpie.opfs.exists(r)) return true; got = await downloadMeta(relToCloud(r)); }
    if (!got) return false;
    const { bytes, e } = got;
    _pulling.add(r);                                // our own write — not a user edit
    try { await Sandpie.opfs.write(r, bytes); } finally { _pulling.delete(r); }
    // Record as a clean synced copy (same as worker-hydrated) so it's flushed
    // on next boot and writes back if edited.
    try { const st = syncState(); st[r] = { rev: e.rev || '', size: e.size || 0, syncedMtime: await Sandpie.opfsMtime(r) }; setSyncState(st); } catch (_) {}
    return true;
  }
  // The provider's WORKER-SIDE config (Sandpie.syncProvider().workerConfig()): what
  // the worker cores post to the module named in `workerModule`, which implements
  // the neutral self.SandpieCloud client (see core.js SandpieCloudWorkerClient).
  // Everything Dropbox-specific travels inside `auth`: the token, the TEAM root
  // namespace (cloud browse/search of /R+D+I and friends — never workspace paths,
  // which live in the home namespace = no path-root header, pathRoot:null) and the
  // home namespace id (for a cross-namespace copy_to_workspace).
  // Posted even while DISCONNECTED (auth: null): the workers then know the
  // provider's name for their error text and can preload its module.
  function workerConfig() {
    const t = tokens();
    return {
      id: PROVIDER_ID, displayName: PROVIDER_NAME, workerModule: WORKER_MODULE,
      workingRoot: localStorage.getItem(ROOT_KEY) || '',
      teamParent: teamParent(),
      auth: t ? {
        token: t.access_token,
        pathRoot: null,                                    // workspace ops: home namespace
        teamRoot: localStorage.getItem(NS_KEY) || null,    // cloud browse/search: team namespace
        homeNs: localStorage.getItem(HOMENS_KEY) || '',    // for cross-namespace copy_to_workspace
      } : null,
    };
  }
  let _pushedConnected = null;   // what the worker last got: null = nothing yet, else connected?
  function pushCloudConfigToWorker() {
    const worker = window._sandpieWorker;
    if (!worker) {
      // Worker initialised by conversations.js which loads after this module.
      setTimeout(pushCloudConfigToWorker, 1000);
      return;
    }
    const cfg = workerConfig();
    const connected = !!cfg.auth;
    if (_pushedConnected !== false || connected) {   // first push, or a real token to deliver; a repeated "still disconnected" is skipped
      worker.postMessage({ type: 'cloud-config', provider: cfg, dehydrated: dehydrated() });
      _pushedConnected = connected;
    }
    if (!connected) setTimeout(pushCloudConfigToWorker, 1000);   // first-login: keep polling until the OAuth exchange lands
  }

  // Lazy config acquisition: when a cloud-needing tool runs before the page
  // pushed the config (first-login OAuth race), the worker posts a
  // cloud-config-request and we answer with the current config + an ack.
  // ok:false when still unconnected — the worker errors out right away.
  function wireConfigRequestListener() {
    const worker = window._sandpieWorker;
    if (!worker) { setTimeout(wireConfigRequestListener, 500); return; }
    if (worker._cloudCfgReqWired) return;
    worker._cloudCfgReqWired = true;
    worker.addEventListener('message', async (ev) => {
      const d = ev.data; if (!d || d.type !== 'cloud-config-request') return;
      const had = !!tokens();
      // refresh: the worker's token copy got a 401 — get a new token before answering
      // (forced: the stored one may still look fresh to us).
      if (d.refresh && had) { try { await accessToken({ force: true }); } catch (e) { console.warn('[dropbox] token refresh for the worker failed:', (e && e.message) || e); } }
      pushCloudConfigToWorker();
      try { worker.postMessage({ type: 'cloud-config-ack', id: d.id, ok: had }); } catch (_) {}
    });
  }
  // The worker holds a COPY of the token, refreshed only when this page calls Dropbox.
  // A page that made no authenticated call for hours (the change long-poll needs no
  // token) left the worker's copy dead (expired_access_token). Refresh ahead of time.
  function keepWorkerTokenFresh() {
    if (keepWorkerTokenFresh._t) return;
    keepWorkerTokenFresh._t = setInterval(() => {
      if (!tokens() || DbxToken.msUntilStale() > 10 * 60 * 1000) return;
      accessToken().catch(() => {});   // refreshes + pushes the new token to the worker
    }, 5 * 60 * 1000);
  }
  function wireServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    pushCloudConfigToWorker();
    navigator.serviceWorker.addEventListener('message', (ev) => {
      const d = ev.data; if (!d) return;
      // The SW serves /files/ straight out of OPFS, so a dehydrated file 404s and
      // an artifact fetching its own sibling assets breaks. It asks us to fetch the
      // file first; we answer on the port it supplied and it retries the read.
      if (d.type === 'sw-hydrate' && d.rel) {
        const port = ev.ports && ev.ports[0];
        (async () => {
          let ok = false;
          try { ok = await hydrateRel(d.rel); }
          catch (e) { console.warn('[dropbox] sw hydrate failed:', d.rel, (e && e.message) || e); }
          if (port) { try { port.postMessage({ ok }); } catch (_) {} }
        })();
        return;
      }
      if (d.type === 'opfs-deleted-by-python' && Array.isArray(d.paths)) {
        // Worker-side deletion channel (python os.remove, and the delete_file
        // tool — the message name is historical). Route through the SAME
        // confirm-before-trim handshake the UI path uses (Sandpie.events
        // 'file:deleted' → onFileDeleted): the ledger entry survives until the
        // remote delete is CONFIRMED, so a failed delete_v2 can no longer ghost
        // the file (gone from the manifest, still in Dropbox), and isNoSyncRel
        // is honoured so a hub-managed file is never deleted from the user's
        // personal cloud. This handler previously trimmed immediately and
        // skipped both guards.
        for (const p of d.paths) onFileDeleted(p);
        // Fan the deletion to the worker pool so sibling interpreters drop their
        // MEMFS copies (the manager broadcasts fs-removed to every pyodide worker).
        try { const w = window._sandpieWorker; if (w) w.postMessage({ type: 'opfs-removed', paths: d.paths }); } catch (_) {}
        return;
      }
      if (d.type === 'sw-opfs-changed' && Array.isArray(d.paths)) {
        _announceFiles(d.paths, 'local');   // a page's PUT or an agent's write, in this browser
        const st = syncState(); let changed = false;
        for (const p of d.paths) { if (isNoSyncRel(p)) continue; if (!st[p]) st[p] = { rev: '', size: 0, syncedMtime: 0 }; else st[p].syncedMtime = 0; changed = true; }
        if (changed) setSyncState(st);
        return;
      }
      // The worker uploaded a file it had just written (sandpie-worker _cloudUploadRel).
      // Record that copy as synced so the next sync does not upload it again, but only
      // if OPFS still holds the exact copy that went up: a later write keeps its dirty
      // mark (and its own upload). pending protects it from the orphan pass until the
      // cursor reports it, exactly as pushDirty does.
      if (d.type === 'worker-uploaded' && d.rel && d.mtime) {
        (async () => {
          const rel = String(d.rel).replace(/^\/+/, '');
          if (!rel || isNoSyncRel(rel)) return;
          let cur = 0; try { cur = await Sandpie.opfsMtime(rel); } catch (_) {}
          if (cur !== d.mtime) return;
          const st = syncState();
          const was = st[rel];
          if (was && was.syncedMtime !== 0) {
            if (was.syncedMtime === d.mtime && was.rev !== d.rev) {
              // Two uploads claim the same local copy (same mtime, different revs): no
              // telling which bytes are which, so upload it again rather than guess.
              was.syncedMtime = 0; setSyncState(st);
            }
            return;   // otherwise already recorded (by pushDirty or an earlier report)
          }
          st[rel] = { rev: d.rev || (was && was.rev) || '', size: d.size != null ? d.size : ((was && was.size) || 0), syncedMtime: d.mtime };
          setSyncState(st);
          addPending(rel, d.rev);
        })();
        return;
      }
      // The worker fetched (hydrated) cloud files into OPFS. Record them as clean
      // synced copies so they aren't re-uploaded, but ARE flushed on next boot and
      // — if later edited — become dirty and write back. (Read-only hydration for
      // run_python stays in MEMFS and is not reported here.)
      if (d.type === 'worker-hydrated' && Array.isArray(d.paths)) {
        (async () => {
          const got = [];
          for (const p of d.paths) {
            let e = null; try { e = await dbxMeta(relToCloud(p), false); } catch (_) {}
            if (e && e['.tag'] === 'file') got.push([p, { rev: e.rev || '', size: e.size || 0, syncedMtime: await Sandpie.opfsMtime(p) }]);
          }
          if (got.length) { const st = syncState(); for (const [p, v] of got) st[p] = v; setSyncState(st); }
        })();
        return;
      }
    });
  }

  // ===========================================================================
  //  OAuth
  // ===========================================================================
  // A managed deployment (sandpie-server) can provide the company Dropbox app
  // key via GET /config, so the panel pre-fills it and "Connect" is one click.
  // The key is a PUBLIC PKCE client_id, not a secret. null = not fetched yet;
  // '' = no server / unset → fall back to the user-entered or saved key. Cached.
  let _serverAppKey = null;

  // Fetch GET /config once for the deployment's Dropbox app key (non-secret) so the
  // panel can one-click connect. The folder layout is NOT taken from here any more:
  // both roots are fixed constants, so a stale server value cannot detach a user
  // from their workspace or from the department hubs.
  async function loadServerConfig() {
    if (_serverAppKey !== null) return;
    try {
      const res = await fetch('/config', { headers: { Accept: 'application/json' } });
      const cfg = res.ok ? ((await res.json()) || {}) : {};
      _serverAppKey = cfg.dropboxAppKey || '';
    } catch { _serverAppKey = ''; }
  }
  async function serverAppKey() { await loadServerConfig(); return _serverAppKey; }
  function saveConfig() {
    const el = document.getElementById('dbxfullAppKey');
    if (el) localStorage.setItem(APPKEY_CFG, el.value || '');
  }
  function toggleConnection() { if (tokens()) disconnect(); else connect(); }
  async function connect() {
    localStorage.removeItem(AUTOCONN_OPTOUT);     // a (re)connect cancels any prior opt-out
    let appKey = (document.getElementById('dbxfullAppKey')?.value || '').trim();
    if (!appKey) appKey = await serverAppKey();   // managed deployment provides it
    if (!appKey) { dbxStatus('Enter your full-access Dropbox app key first', 'error'); return; }
    saveConfig();
    const { verifier, challenge } = await pkceChallenge();
    localStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, app_key: appKey, ts: Date.now() }));
    const params = new URLSearchParams({
      client_id: appKey, response_type: 'code', redirect_uri: DBX_REDIRECT,
      code_challenge: challenge, code_challenge_method: 'S256', token_access_type: 'offline',
    });
    location.href = 'https://www.dropbox.com/oauth2/authorize?' + params.toString();
  }
  function disconnect() {
    // Explicit disconnect opts out of auto-connect (see maybeAutoConnect) so a
    // managed-login user who disconnects isn't silently reconnected on reload.
    localStorage.setItem(AUTOCONN_OPTOUT, '1');
    stopWatchingChanges();
    linkApi('DELETE');   // and the server's copy, so other devices don't pick it up again
    // Keep APPKEY_CFG so a reconnect reuses the key.
    // Drop the local sync state (stale once disconnected; re-pulled on reconnect).
    [TOKENS_KEY, STATE_KEY, CURSOR_KEY, ROOT_KEY, NS_KEY, HOMENS_KEY, NS_VER_KEY, EMAIL_KEY, SIG_KEY, PENDING_KEY].forEach(k => localStorage.removeItem(k)); dropOldIndexStore();
    mirrorGate();
    try { if (window._sandpieWorker) window._sandpieWorker.postMessage({ type: 'cloud-config', provider: workerConfig(), dehydrated: false }); } catch (_) {}
    _pushedConnected = false;
    dbxStatus('Not connected', 'disconnected');
    Sandpie.refreshFiles();
  }
  // Auto-connect for managed (server-login) deployments. Triggered by the
  // 'account:signedin' bus event (account.js): if the user signed in through the
  // server, isn't already connected, hasn't explicitly disconnected, and the
  // deployment provides a Dropbox app key (GET /config), start the OAuth flow
  // automatically — seamless when Dropbox is federated to the same IdP. The
  // per-session AUTOCONN_TRIED guard stops a cancelled/failed bounce from looping.
  async function maybeAutoConnect(user) {
    // Per-org sync policy from /auth/me (user.sync): autoconnect flag + allowed
    // providers. Generic — today dropbox, tomorrow other sync systems.
    if (!user || !user.sync || !user.sync.autoconnect) return;
    if (!(user.sync.providers || []).includes("dropbox")) return;
    if (tokens()) return;                                 // already connected
    if (localStorage.getItem(AUTOCONN_OPTOUT)) return;    // user opted out via Disconnect
    if (sessionStorage.getItem(AUTOCONN_TRIED)) return;   // already tried this session
    const key = await serverAppKey();
    if (!key) return;                                     // no managed app key → nothing to do
    sessionStorage.setItem(AUTOCONN_TRIED, '1');
    connect();                                            // → Dropbox OAuth
  }
  // ---- the server's copy of the connection (sandpie-server dropbox-link.js) ----
  // Dropbox is set up once per USER: after connecting, the refresh token goes to the
  // server; a browser or desktop app with no connection takes it from there at sign-in
  // instead of the Dropbox OAuth bounce; a browser connected before this existed
  // uploads its own ("backfill"). Disconnect removes the server copy too.
  async function linkApi(method, body) {
    try {
      const r = await fetch('/api/dropbox/link', {
        method, credentials: 'same-origin',
        headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      return r.ok ? await r.json() : null;
    } catch (_) { return null; }
  }
  // One refresh with a given token: proves it still works (and yields an access token).
  async function refreshWith(refreshToken, appKey) {
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: appKey });
    const res = await fetch(dbxRoute('https://api.dropboxapi.com/oauth2/token'), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(),
    });
    return res.ok ? res.json() : null;
  }
  // → true when this device was connected from the server's copy.
  async function syncServerLink() {
    const pkce = (() => { try { return JSON.parse(localStorage.getItem(PKCE_KEY) || 'null'); } catch (_) { return null; } })();
    if (new URLSearchParams(location.search).get('code') || (pkce && Date.now() - pkce.ts < 10 * 60 * 1000)) return false;   // a Dropbox connect is finishing
    const local = tokens();
    if (local && local.refresh_token && local.app_key) {
      const srv = await linkApi('GET');
      if (!srv || srv.linked) return false;
      const d = await refreshWith(local.refresh_token, local.app_key).catch(() => null);
      if (!d) return false;                                   // dead here too: nothing worth keeping
      const r = await linkApi('PUT', { refresh_token: local.refresh_token, app_key: local.app_key, backfill: true });
      console.log('[dropbox] server copy of the connection:', r && r.stored ? 'stored' : (r && r.reason) || 'not stored');
      return false;
    }
    if (local || localStorage.getItem(AUTOCONN_OPTOUT)) return false;   // disconnected on purpose here
    const srv = await linkApi('GET');
    if (!srv || !srv.linked) return false;
    const d = await refreshWith(srv.refresh_token, srv.app_key).catch(() => null);
    if (!d || tokens()) return false;
    localStorage.setItem(TOKENS_KEY, JSON.stringify({
      access_token: d.access_token, refresh_token: srv.refresh_token,
      expires_at: Date.now() + d.expires_in * 1000, app_key: srv.app_key,
    }));
    mirrorGate();
    try { await ensureWorkingRoot(); } catch (e) { console.warn('[dropbox] restore pre-sync:', e && e.message); }
    pushCloudConfigToWorker();
    dbxStatus('', 'connected');
    sync();
    return true;
  }
  async function onSignedIn(user) {
    let restored = false;
    try { restored = await syncServerLink(); } catch (e) { console.warn('[dropbox] server link:', e && e.message); }
    if (!restored) return maybeAutoConnect(user);
  }
  async function exchangeCode(code) {
    const stashed = JSON.parse(localStorage.getItem(PKCE_KEY) || 'null');
    if (!stashed) throw new Error('Missing PKCE state');
    if (Date.now() - stashed.ts > 10 * 60 * 1000) { localStorage.removeItem(PKCE_KEY); throw new Error('PKCE expired — reconnect'); }
    const body = new URLSearchParams({
      code, grant_type: 'authorization_code', client_id: stashed.app_key,
      code_verifier: stashed.verifier, redirect_uri: DBX_REDIRECT,
    });
    const res = await fetch(dbxRoute('https://api.dropboxapi.com/oauth2/token'), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(),
    });
    if (!res.ok) throw new Error('Code exchange failed: ' + await res.text());
    const data = await res.json();
    localStorage.setItem(TOKENS_KEY, JSON.stringify({
      access_token: data.access_token, refresh_token: data.refresh_token,
      expires_at: Date.now() + data.expires_in * 1000, app_key: stashed.app_key,
    }));
    localStorage.removeItem(PKCE_KEY);
    mirrorGate();
    // a new connection replaces the server's copy (other devices pick it up at sign-in)
    await linkApi('PUT', { refresh_token: data.refresh_token, app_key: stashed.app_key });
  }

  // ===========================================================================
  //  Sidebar "Cloud sync" section + status
  // ===========================================================================
  // Connection-state UI. dbxStatus()/setBusy() just record the latest message +
  // busy count; renderCloudState() paints the panel from the single source of
  // truth — tokens() (connected?), _busy (syncing?), _lastErr — so the panel is
  // correct whenever it (re)renders, not only when an event fires. The previous
  // bug: wireCloudPanel never repainted, so the button was frozen at "Connect".
  // Safe when the panel isn't mounted — every element lookup is guarded.
  let _busy = 0;
  let _lastMsg = '';
  let _lastErr = false;
  let _pluginConnected = null;   // what the plugin registry was last told (renderCloudState)
  function dbxStatus(text, kind) {
    _lastErr = kind === 'error';
    _lastMsg = text || '';   // e.g. "Mirroring …"; '' falls back to "Connected"
    renderCloudState();
  }
  function setBusy(b) {
    _busy = Math.max(0, _busy + (b ? 1 : -1));
    renderCloudState();
  }
  function renderCloudState() {
    try { if (window.SandpieDropboxCard) SandpieDropboxCard.paint(); } catch (_) {}
    const connected = !!tokens();
    // Keep the registry current on connection and disconnection, and only then: this repaint
    // runs at the start and end of every sync, and each update() re-installed the
    // dropbox-sharing skill from the server (3 GET /api/skills/dropbox-sharing per sync per tab).
    if (connected !== _pluginConnected && window.SandpiePlugins && SandpiePlugins.update) { _pluginConnected = connected; SandpiePlugins.update('dropbox', { connected }); }
    const dot  = document.getElementById('dbxfullDot');
    const text = document.getElementById('dbxfullStatusText');
    const acct = document.getElementById('dbxfullAccount');
    const btn  = document.getElementById('dbxfullToggleBtn');
    const root = document.getElementById('dbxfullRoot');
    const key  = document.getElementById('dbxfullAppKey');
    let color, label, pulse = false;
    if (_lastErr)       { color = 'var(--sp-danger)';   label = _lastMsg || 'Error'; }
    else if (_busy)     { color = 'var(--sp-warn)';     label = 'Syncing…'; pulse = true; }
    else if (connected) { color = 'var(--sp-success)';  label = _lastMsg || 'Connected'; }
    else                { color = 'var(--sp-text-dim)'; label = 'Not connected'; }
    if (dot)  { dot.style.background = color; dot.style.animation = pulse ? 'sync-pulse 1s ease-in-out infinite' : 'none'; }
    if (text) { text.textContent = label; text.title = label; text.style.color = _lastErr ? 'var(--sp-danger)' : 'var(--sp-text)'; }
    if (acct) { acct.textContent = connected ? (localStorage.getItem(EMAIL_KEY) || '') : ''; }
    if (btn)  { btn.textContent = connected ? 'Disconnect' : 'Connect'; }
    if (key)  { key.style.display = connected ? 'none' : ''; }   // app key only matters before connecting
    if (root) {
      const tp = teamParent();
      root.textContent = connected
        ? (workingRoot()
            ? ('Syncing to ' + workingRoot() + ' in your own Dropbox' + (tp ? ' · sharing via ' + tp : ''))
            : 'Resolving folder…')
        : 'Syncs to a folder in your own Dropbox — nobody else on the team can see it.';
    }
  }
  const CLOUD_HTML = `
        <div style="display:flex; align-items:center; gap:0.45rem; padding:0.4rem 0.55rem; margin-bottom:0.6rem; border:1px solid var(--sp-border); border-radius:6px; background:var(--sp-panel);">
          <span id="dbxfullDot" style="width:9px; height:9px; border-radius:50%; flex:none; background:var(--sp-text-dim);"></span>
          <span id="dbxfullStatusText" style="font-size:0.8rem; font-weight:500; flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">Not connected</span>
          <span id="dbxfullAccount" style="font-size:0.7rem; color:var(--sp-text-dim); margin-left:auto; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:55%;"></span>
        </div>
        <input id="dbxfullAppKey" autocomplete="off" placeholder="Dropbox app key (Full Dropbox access)" style="width:100%; padding:0.4rem; margin-bottom:0.5rem; background:var(--sp-panel); border:1px solid var(--sp-border); border-radius:6px; color:var(--sp-text); font-size:0.85rem;">
        <button class="ghost" id="dbxfullToggleBtn" style="width:100%;">Connect</button>
        <div id="dbxfullRoot" style="font-size:0.65rem; color:var(--sp-text-dim); margin-top:0.4rem;"></div>

      `;
  function wireCloudPanel(body) {
    const input = body.querySelector('#dbxfullAppKey');
    if (input) {
      input.addEventListener('input', saveConfig);
      const existing = tokens()?.app_key || localStorage.getItem(APPKEY_CFG) || '';
      input.value = existing;
      // No key of their own → pre-fill the deployment's company key (if any) so
      // Connect is one click. Async; only fill if the user hasn't typed since.
      if (!existing) serverAppKey().then(k => { if (k && !input.value) input.value = k; });
    }
    body.querySelector('#dbxfullToggleBtn')?.addEventListener('click', toggleConnection);
    renderCloudState();   // paint the live connection state on (re)render — the fix
  }
  // Cloud sync settings tab REMOVED 2026-11-06: the Plugins-tab card is the only
  // Dropbox surface now. The Dropbox token + app key stay in localStorage
  // (secrets are never synced).
  // ===========================================================================
  //  Plugins-tab card — Dropbox shown as the FIRST integration card in the
  //  Plugins tab, styled like the msgraph/whatsapp plugin cards (logo + title
  //  + status pill + Connect/Disconnect). Pure UX: it reuses the same
  //  connection state (tokens()/toggleConnection) and is repainted by
  //  renderCloudState(); no permission toggles (Dropbox is all-or-nothing
  //  Full-Dropbox access). The Cloud sync tab stays unchanged.
  // ===========================================================================
  const DBX_LOGO =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" style="width:18px;height:18px;">' +
    '<path fill="#0061FF" d="M6 1.807L0 5.629l6 3.822 6.001-3.822L6 1.807zM18 1.807l-6 3.822 6 3.822 6-3.822-6-3.822zM0 13.274l6 3.822 6.001-3.822L6 9.452l-6 3.822zM18 9.452l-6 3.822 6 3.822 6-3.822-6-3.822zM6 18.371l6.001 3.822 6-3.822-6-3.822L6 18.371z"/></svg>';

  const DBX_CARD_CSS = `
.dbx-card{border:1px solid var(--sp-border);border-radius:12px;background:var(--sp-panel);
  padding:16px;box-shadow:0 1px 3px rgba(0,0,0,.25);margin-bottom:14px}
.dbx-head{display:flex;align-items:center;gap:10px;margin-bottom:12px}
.dbx-logo{width:34px;height:34px;border-radius:8px;background:var(--sp-surface);
  border:1px solid var(--sp-border);display:flex;align-items:center;justify-content:center;flex:none}
.dbx-title{flex:1;min-width:0}
.dbx-title b{display:block;font-size:.9rem;font-weight:600}
.dbx-title span{display:block;font-size:.68rem;color:var(--sp-text-dim)}
.dbx-pill{font-size:.62rem;font-weight:600;padding:.18rem .6rem;border-radius:99px;flex:none;
  display:inline-flex;align-items:center;gap:.3rem}
.dbx-pill .d{width:6px;height:6px;border-radius:50%;background:currentColor}
.dbx-pill.ok{color:var(--sp-success);background:color-mix(in srgb,var(--sp-success) 12%,transparent)}
.dbx-pill.err{color:var(--sp-danger);background:color-mix(in srgb,var(--sp-danger) 12%,transparent)}
.dbx-pill.off{color:var(--sp-text-dim);background:var(--sp-surface)}
.dbx-acct{font-size:.72rem;color:var(--sp-text-dim);margin-bottom:10px;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}
.dbx-btn{width:100%;padding:.55rem .8rem;border-radius:8px;font-size:.8rem;font-weight:600;
  cursor:pointer;transition:filter .15s ease,background .15s ease,border-color .15s ease}
.dbx-btn.dbx-primary{background:var(--sp-accent);border-color:var(--sp-accent);color:var(--sp-bg)}
.dbx-btn.dbx-primary:hover{filter:brightness(1.1)}
.dbx-btn.dbx-ghost{background:var(--sp-surface);border:1px solid rgba(248,81,73,.4);color:var(--sp-danger)}
.dbx-btn.dbx-ghost:hover{background:color-mix(in srgb,var(--sp-danger) 10%,transparent)}
.dbx-hint{font-size:.66rem;color:var(--sp-text-dim);margin-top:10px;line-height:1.5}
`;
  function injectDbxCardCss() {
    if (document.getElementById('dbx-card-css')) return;
    const st = document.createElement('style');
    st.id = 'dbx-card-css';
    st.textContent = DBX_CARD_CSS;
    document.head.appendChild(st);
  }

  function dbxCardPaint() {
    const pill = document.getElementById('dbxCardPill');
    const acct = document.getElementById('dbxCardAcct');
    const btn  = document.getElementById('dbxCardBtn');
    if (!pill) return;
    const connected = !!tokens();
    pill.className = 'dbx-pill ' + (_lastErr ? 'err' : (connected ? 'ok' : 'off'));
    pill.innerHTML = '<span class="d"></span>' +
      (_lastErr ? (_lastMsg || 'Error') : (connected ? 'Connected' : 'Not connected'));
    if (acct) acct.textContent = connected ? (localStorage.getItem(EMAIL_KEY) || '') : '';
    if (btn) {
      btn.className = 'dbx-btn ' + (connected ? 'dbx-ghost' : 'dbx-primary');
      btn.textContent = connected ? 'Disconnect' : 'Connect with Dropbox';
    }
  }

  const DBX_CARD_HTML = `
        <div class="dbx-card">
          <div class="dbx-head">
            <div class="dbx-logo">${DBX_LOGO}</div>
            <div class="dbx-title"><b>Dropbox</b><span>Cloud sync &amp; file storage</span></div>
            <span id="dbxCardPill" class="dbx-pill off"><span class="d"></span>Not connected</span>
          </div>
          <div id="dbxCardAcct" class="dbx-acct"></div>
          <button id="dbxCardBtn" class="dbx-btn dbx-primary">Connect with Dropbox</button>
          <div class="dbx-hint">Syncs your workspace to a folder in your own Dropbox — nobody else on the team can see it.</div>
        </div>
  `;

  // Mounted by msgraph.js at the TOP of the Plugins panel, before its own card.
  function mountDbxCard(panel) {
    injectDbxCardCss();
    const host = document.createElement('div');
    host.innerHTML = DBX_CARD_HTML;
    panel.appendChild(host.firstElementChild);
    document.getElementById('dbxCardBtn')?.addEventListener('click', toggleConnection);
    dbxCardPaint();
  }

  function addSection() {
    // Cloud sync settings tab removed 2026-11-06: the Plugins tab card is the only surface.
    // The shared Plugins registry mounts our card first.
    window.SandpieDropboxCard = { mount: mountDbxCard, paint: dbxCardPaint };
    if (window.SandpiePlugins) SandpiePlugins.register({ id: 'dropbox', order: 10, status: () => ({ connected: !!tokens() }), skillName: 'dropbox-sharing', skillSource: 'server', mount: mountDbxCard, onShow: () => SandpiePlugins.refresh('dropbox') });
  }

  // (One-time team-to-home workspace import retired 2026-09-18: MIGRATE_TO_HOME /
  // maybeMigrateToHome, flag dbxfull-home-migrated-v1, PARENT_KEY + legacyTeamRoot.
  // Every workspace had already migrated; see git history if ever needed.)

  // ===========================================================================
  //  Boot
  // ===========================================================================
  function boot() {
    // Splash markup is static in sandpie.html (first paint, removed inline if
    // no Dropbox). Active only if it survived that — i.e. this user is connected.
    _splashActive = !!document.getElementById('deviceSyncSplash');
    // The flush marker is one-shot: it belongs to the reload that just happened, and
    // must not suppress the splash on some later unrelated load inside its window.
    localStorage.removeItem(FLUSH_KEY);
    try { localStorage.removeItem(GATE.flush); } catch (_) {}
    mirrorGate();
    addSection();
    dropOldIndexStore();   // the old IndexedDB cloud index, if this browser still has one
    // Claim the single-syncer lock. The standalone /walios/ page runs THIS module
    // when nobody else is (walios/walios-sync.js) and takes the same lock with
    // ifAvailable; steal:true means the app always wins and walios stands down.
    // The app does not gate its own sync on the lock — it is purely the signal
    // that says "an authoritative syncer exists", so two app tabs are unaffected.
    try {
      if (navigator.locks && !window.SANDPIE_SYNC_LOCK_HELD) navigator.locks.request('sandpie-dbx-sync', { steal: true }, () => new Promise(() => {}))
        .catch(() => {});   // stolen by a newer app tab: harmless, that tab syncs
    } catch (_) {}
    Sandpie.registerSyncProvider({
      id: PROVIDER_ID, displayName: PROVIDER_NAME,
      workerConfig,
      sync, fileStatus, getState: syncState,
      isConnected: () => !!tokens(),
      // Pre-reload flush: push dirty files and consume our own cursor echo before
      // the page goes away (see flushBeforeReload). Called by Sandpie.reload().
      flushBeforeReload: (opts) => flushBeforeReload(opts),
      unsyncedCount: () => unsyncedCount(),
      // Change notification (longpoll): state for diagnostics, start/stop for tests.
      changeWatch: { state: () => Object.assign({ lastSyncAt: _lastSyncAt, lastSyncAnyTab: lastSyncAnyTab() }, _watch, { abort: undefined }), start: () => watchChanges(), stop: stopWatchingChanges, tick: (now) => syncTick(now) },
      // --- Kept versions of a workspace file (Dropbox keeps them; secrets.js recoverOrphans) ---
      history: {
        // Bytes of one revision (get_temporary_link accepts "rev:…" paths; see download()).
        downloadRev: (rel, rev) => download('rev:' + rev),
        // Kept revisions of a workspace file, newest first, also when the file was deleted
        // (files/list_revisions keeps them). → [{ rev, size, cloudMtime, … }]
        revisions: async (rel, limit = 10) => ((await api('/2/files/list_revisions', { path: relToCloud(rel), mode: 'path', limit })).entries || []).map(mapEntry),
      },
      // Absolute Dropbox path of the synced workspace (/sandpie, home namespace).
      // Lets the search tool tell the model where it is, so it can scope a cloud
      // search to the team shared folder instead of guessing.
      workingRoot: () => (localStorage.getItem(ROOT_KEY) || '').replace(/\/+$/, ''),
      teamParent: () => teamParent(),
      get initialSyncDone() { return initialSyncDone; },
      // Dehydrated-mode hooks: let the file browser show the full Dropbox tree
      // (what the LLM sees) as cloud placeholders and fetch one on demand when
      // opened. hydrate() uses download() → opfs.write — the same read-only path
      // as bulk sync; it never emits file:deleted, so nothing is deleted remotely.
      isDehydrated: () => dehydrated(),
      // Live per-folder listing -- the index-free answer to "what is in this folder".
      // The app worker lists it (sandpie-worker.js _cloudLs: one list_folder call) with the
      // token it already holds. Returns an index-SHAPED object
      // ({ rel: { kind, name, size, serverModified } }, rels from the workspace root; recursive:
      // everything under rel); null when disconnected or eager. Failures throw -- no index fallback.
      lsDir: (rel, { recursive = false } = {}) => {
        if (!tokens() || !dehydrated()) return Promise.resolve(null);   // eager: every file is local, as cloudIndex() was
        const worker = window._sandpieWorker;
        if (!worker) return Promise.reject(new Error('lsDir: the app worker is not running'));
        return new Promise((resolve, reject) => {
          const ch = new MessageChannel();
          ch.port1.onmessage = (ev) => { const d = ev.data || {}; ch.port1.close(); if (d.ok) resolve(d.list === false ? {} : d.list); else reject(new Error(d.error || 'cloud listing failed')); };
          worker.postMessage({ type: 'cloud-ls', rel: String(rel || ''), recursive: !!recursive }, [ch.port2]);
        });
      },
      // One cloud file's (or folder's) metadata: the index-free answer to "is X in the
      // cloud?" -- one request for that name, never a listing of its folder. null = not
      // there, disconnected, or eager (every file is local). Throws on a real failure.
      cloudStat: async (rel) => {
        if (!tokens() || !dehydrated()) return null;
        const m = await dbxMeta(relToCloud(String(rel || '').replace(/^\/+/, '')), false);
        if (!m) return null;
        return { kind: m['.tag'] === 'folder' ? 'folder' : 'file', size: m.size || 0, rev: m.rev || '', serverModified: m.server_modified || '' };
      },
      migrateArchivedText: () => migrateArchivedText(),
      isExempt: (rel) => isExemptRel(rel),
      isLocalOnly: (rel) => isLocalOnlyRel(rel),
      movePath: (from, to) => movePath(from, to),
      hydrate: (rel) => hydrateRel(rel),
      // --- Sharing transport (sharing.js) -----------------------------------
      // Read/write arbitrary paths OUTSIDE the per-user workspace, using the same
      // authed API. `team: true` (the default for these, since sharing is
      // team-scoped) resolves the path against the TEAM root namespace via the
      // path-root header — the personal workspace no longer lives there, so the
      // sharing hub is the only thing that still uses it.
      // cloudParent() = the team shared area (e.g. /R+D+I/sandpie); '' on a
      // non-team account, which makes sharing.js fall back to its local hub.
      // Each takes {team} (team-space root) or {ns} (an arbitrary namespace, e.g. a
      // shared_folder_id — reads someone's shared folder without mounting it).
      cloudConnected: () => !!tokens(),
      cloudParent: () => teamParent(),               // the team-folders ROOT, e.g. /IA
      listTeamFolders: () => listTeamFolders(),      // departments this user may see
      // ifRev: the revision this upload is based on. Passing it switches Dropbox
      // to mode "update": the server rejects the write (409) when the file moved
      // on since it was read - a server-side guard against overwriting a newer
      // version (package-sync and team write-back races). '' keeps "overwrite".
      async cloudUpload(absPath, bytes, { team = true, ns = '' } = {}, ifRev = '') {
        const token = await accessToken();
        const mode = ifRev ? { '.tag': 'update', update: ifRev } : 'overwrite';
        const res = await dbxFetch(dbxRoute('https://content.dropboxapi.com/2/files/upload'), {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream',
                     'Dropbox-API-Arg': apiArg({ path: absPath, mode, mute: true, autorename: false }),
                     ...pathRootHeader({ team, ns }) },
          body: bytes,
        });
        if (!res.ok) throw new Error('cloudUpload ' + absPath + ': ' + res.status + ' ' + (await res.text()).slice(0, 200));
        return await res.json();
      },
      cloudDownload: (absPath, { team = true, ns = '' } = {}) => download(absPath, undefined, { team, ns }),
      // First `bytes` bytes only (metadata reads: HTML <head>, SKILL.md frontmatter).
      cloudDownloadHead: (absPath, bytes, { team = true, ns = '' } = {}) => downloadHead(absPath, bytes, { team, ns }),
      // A SKILL.md's frontmatter block ('---…---'), or '' if it has none. Reads
      // the first 16 KB; only a frontmatter longer than that costs a full read.
      async cloudFrontmatter(absPath, { team = true, ns = '' } = {}) {
        const HEAD = 16384, FM = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
        const u8 = await downloadHead(absPath, HEAD, { team, ns });
        let m = FM.exec(new TextDecoder().decode(u8));
        if (!m && u8.byteLength >= HEAD) m = FM.exec(new TextDecoder().decode(await download(absPath, undefined, { team, ns })));
        return m ? m[0] : '';
      },
      cloudDelete: (absPath, { team = true, ns = '' } = {}) => del(absPath, { team, ns }),   // delete_v2 (recursive for folders); no-op on not_found
      // Metadata of a cloud path (null = absent).
      async cloudStat(absPath, { team = true, ns = '' } = {}) {
        try { return mapEntry(await api('/2/files/get_metadata', { path: absPath }, { team, ns })); }
        catch (e) { if (/not_found/.test(String((e && e.message) || e))) return null; throw e; }
      },
      async cloudList(absPath, recursive = false, { team = true, ns = '' } = {}) {
        try { return (await listFolder(absPath, { recursive, team, ns })).entries; }
        catch (e) { if (String((e && e.message) || e).includes('not_found')) return []; throw e; }
      },
      // Content search over the cloud (files/search_v2), scoped to an absolute
      // Dropbox path. filenameOnly=true matches names only. Returns {paths,
      // hasMore} of path_display strings. Lets conversations.js search ARCHIVED
      // conversation content without hydrating their .jsonl bodies (step 1 of
      // the archive-dehydration plan).
      async cloudSearch(query, absPath, { filenameOnly = false, maxResults = 100, signal, cursor = '' } = {}) {
        const opts = { path: absPath || '', max_results: Math.min(Math.max(1, maxResults), 1000), file_status: 'active', filename_only: !!filenameOnly };
        const data = await api(cursor ? '/2/files/search/continue_v2' : '/2/files/search_v2', cursor ? { cursor } : { query, options: opts }, { team: false, signal });
        const matches = (Array.isArray(data.matches) ? data.matches : []).map(m => {
          const md = m.metadata?.metadata || m.metadata || {};
          return { path: md.path_display || md.path_lower || '', kind: md['.tag'] || '', modified: md.server_modified || '', matchType: m.match_type?.['.tag'] || '' };
        }).filter(m => m.path);
        return { paths: matches.map(m => m.path), matches, hasMore: !!data.has_more, cursor: data.cursor || '' };
      },
      // Cursor-based delta listing for the TEAM hub — mirrors the workspace sync's
      // dbxfull-cursor: the cursor is a per-device localStorage variable, never a
      // file. Returns {entries, cursor}; callers store the cursor and pass it to
      // cloudListContinue() on the next poll to get ONLY what changed.
      async cloudListWithCursor(absPath, { team = true, ns = '' } = {}) {
        try { return await listFolder(absPath, { recursive: true, team, ns }); }
        catch (e) { if (String((e && e.message) || e).includes('not_found')) return { entries: [], cursor: '' }; throw e; }
      },
      async cloudListContinue(cursor, { team = true } = {}) {
        try { return await listContinue(cursor, { team }); }
        catch (e) { throw e; }   // stale/expired cursor → caller falls back to a full list
      },
      // The local Dropbox identity used for team-hub ownership.
      accountEmail: () => localStorage.getItem(EMAIL_KEY) || '',
      // Workspace-scoped variants (home namespace) — used by sharing.js to clean up
      // its own copies inside the user's workspace, which is NOT in the team root.
      workspaceDelete: (absPath) => del(absPath, { team: false }),
      // Optimistic local forget (sync state + cloud index) for a just-deleted
      // rel — lets the file viewer re-render immediately without waiting for
      // the remote delete_v2 confirmation. The pending-deletes handshake still
      // owns the actual remote deletion.
      forget: (rel) => forgetFromState(rel),
    });
    if (window.SANDPIE_PACKAGE_ONLY) {
      // A standalone app iframe reuses the authed transport above, never the
      // personal-workspace factory below. package-sync.js scopes every call
      // to its own team package folder and answers sw-hydrate itself.
      window.dispatchEvent(new Event('sandpie-package-transport-ready'));
      if (tokens()) ensureWorkingRoot().catch(e => console.warn('[app-sync] Dropbox setup:', e));
      return;
    }

    Sandpie.events.on('file:deleted', onFileDeleted);
    Sandpie.events.on('file:changed', onFileChanged);
    Sandpie.events.on('account:signedin', onSignedIn);   // managed login → the server's copy of the connection, else auto-connect Dropbox
    wireConfigRequestListener();
    keepWorkerTokenFresh();
    wireServiceWorker();
    setInterval(syncTick, SYNC_TICK_MS);
    // Back from the background: catch up now rather than on the next tick.
    document.addEventListener('visibilitychange', () => { if (!document.hidden && tokens() && Date.now() - lastSyncAnyTab() >= SYNC_POLL_MS) sync(); });
    // Another tab's sync changed local files: refresh the lists here too, so chats and
    // files another device made show up without this tab running a sync of its own.
    window.addEventListener('storage', (e) => {
      if (e.key !== SYNC_GEN_KEY || !tokens()) return;
      for (const f of ['refreshFiles', 'refreshConversations']) {
        try { Promise.resolve(Sandpie[f] && Sandpie[f]()).catch(() => {}); } catch (_) {}
      }
    });

    const code = new URLSearchParams(location.search).get('code');
    if (code) {
      exchangeCode(code).then(async () => {
        history.replaceState({}, '', location.pathname);
        await ensureWorkingRoot();
        pushCloudConfigToWorker();   // worker may have missed the first-login push; deliver now
        dbxStatus('', 'connected');
        sync();
      }).catch(e => dbxStatus('Auth failed: ' + e.message, 'error'));
    } else if (tokens()) {
      (async () => {
        try { await ensureWorkingRoot(); }
        catch (e) { console.warn('[dropbox] pre-sync:', e && e.message); }
        dbxStatus('', 'connected');
        // On-demand mode is now default; ephemeral purge happens in sync cycle
        sync();
      })();
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
