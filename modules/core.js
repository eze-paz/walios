/* =============================================================================
   sandpie core — host contract + foundational globals.
   Loaded first (classic <script>, NOT a module) so $, the shared
   conversation state, and window.Sandpie exist as bare globals before any
   module runs. Dependencies flow ONE way: modules depend on these; this file
   names no specific module.
   ============================================================================= */
const $ = id => document.getElementById(id);
window.$ = $;

/* =============================================================================
   Sync provider contract (cloud storage behind the workspace)
   -----------------------------------------------------------------------------
   One module registers ONE provider with Sandpie.registerSyncProvider(impl). The
   rest of the app (conversations, sharing, projects, tools, the worker) talks to
   it through this interface only — never to a vendor API — so a second provider
   (Microsoft Graph for SharePoint/OneDrive, Google Drive, …) is a drop-in: a page
   module implementing SyncProvider plus a worker module implementing
   SandpieCloudWorkerClient. modules/dropbox.js + modules/cloud-dropbox-worker.js
   are the reference implementation.

   Paths: `rel` = a workspace-relative OPFS path ("projects/x/a.txt"); `absPath` =
   the provider's own absolute path ("/sandpie/projects/x/a.txt", "/R+D+I/…").
   Revisions (`rev`) and cursors are OPAQUE strings minted by the provider.
   Entry = { name, kind: 'file'|'folder'|'deleted', path (absPath), size?, rev?,
             hash?, cloudMtime? (ISO string), sharingInfo? }.
   Scope options on cloud* calls: { team?: boolean, ns?: string } — team:true =
   the team shared area (department folders), ns = an arbitrary provider namespace
   (a shared folder read in place); both optional, default = the user's own space.

   @typedef {Object} SyncProvider
   -- identity (required) --
   @property {string} id                       'dropbox' | 'graph' | 'gdrive' … (stable; stored in localStorage sandpie-sync-connected)
   @property {string} displayName              what the UI and the tool prompts call it ("Dropbox", "OneDrive")
   @property {() => (Object|null)} workerConfig  the worker-side config, posted as {type:'cloud-config', provider}; null when not connected.
                                               Shape: { id, displayName, workerModule (URL of the SandpieCloudWorkerClient module),
                                               workingRoot, teamParent, indexStore?: {db, store, key}, auth: {…provider-private} }
   -- connection + sync engine (required) --
   @property {() => boolean} isConnected
   @property {() => Promise<void>} sync         run one sync pass (no-op while another runs)
   @property {(rel: string, opfsMtime: number) => (string|null)} fileStatus   'synced'|'dirty'|'pending'|… for the file browser
   @property {() => Object} getState            the sync ledger { [rel]: {rev, size, syncedMtime} } (read-only use outside the provider)
   @property {boolean} initialSyncDone          getter: first sync of this page load finished
   @property {(opts?: {timeoutMs?: number}) => Promise<{ran: boolean, reason?: string}>} flushBeforeReload   push dirty files before a reload (Sandpie.reload)
   @property {() => number} unsyncedCount
   @property {(rel: string) => void} forget      optimistic local forget of a just-deleted rel (ledger + cloud index)
   -- workspace location --
   @property {() => string} workingRoot         absPath of the synced workspace ('' until resolved)
   @property {() => string} teamParent          absPath of the team-folders root ('' on a non-team account)
   @property {() => string} cloudParent         same as teamParent — the team shared area sharing.js hangs its hub off ('' = local hub)
   @property {() => Promise<Entry[]>} listTeamFolders   department folders this user may see
   @property {() => string} accountEmail        the cloud account's email ('' unknown) — sharing identity
   -- on-demand ("dehydrated") workspace (optional; omit all four for an eager-only provider) --
   @property {() => boolean} isDehydrated
   @property {(rel: string) => Promise<Object|null>} cloudStat   one path's {kind, size, rev, serverModified}; null = not in the cloud (or eager / disconnected)
   @property {(rel, opts) => Promise<Object|null>} lsDir   { [rel]: {kind, name, size, serverModified} } — live per-folder listing (one list_folder call); null when disconnected or eager (there is no cloud index)
   @property {(rel: string) => boolean} isExempt   rel is always eager (app metadata)
   @property {(rel: string) => Promise<boolean>} hydrate   fetch one cloud-only rel into OPFS; false = not in the cloud
   -- kept versions of a workspace file (optional; secrets.js recovers deleted records with it) --
   @property {{ revisions: (rel, limit?) => Promise<Entry[]>,     newest first, also of a deleted file
                downloadRev: (rel, rev) => Promise<Uint8Array> }} [history]
   -- raw cloud access by absPath (sharing hub, projects picker, archive search) --
   @property {() => boolean} cloudConnected
   @property {(absPath, bytes: Uint8Array, scope?) => Promise<Entry>} cloudUpload
   @property {(absPath, scope?) => Promise<Uint8Array>} cloudDownload
   @property {(absPath, bytes: number, scope?) => Promise<Uint8Array>} cloudDownloadHead   first `bytes` bytes
   @property {(absPath, scope?) => Promise<string>} cloudFrontmatter   a SKILL.md's '---…---' block or ''
   @property {(absPath, scope?) => Promise<void>} cloudDelete          recursive; no-op when absent
   @property {(absPath, recursive?: boolean, scope?) => Promise<Entry[]>} cloudList   [] when absent
   @property {(query, absPath, opts?: {filenameOnly?, maxResults?}) => Promise<{paths: string[], hasMore: boolean}>} cloudSearch   keyword search
   @property {(absPath, scope?) => Promise<{entries: Entry[], cursor: string}>} cloudListWithCursor
   @property {(cursor, scope?) => Promise<{entries: Entry[], cursor: string}>} cloudListContinue   throws on a stale cursor → caller re-lists
   @property {(absPath) => Promise<void>} workspaceDelete              delete inside the user's own space
   @property {(absPath, scope?) => Promise<void>} [cloudMkdir]         optional (projects picker "New folder")
   Worker side. The provider's `workerConfig().workerModule` is a classic script the
   worker cores importScripts() on the first cloud-config; it must assign
   self.SandpieCloud implementing:
   @typedef {Object} SandpieCloudWorkerClient
   @property {(provider: Object|null) => void} configure   the config object posted by the page (null = disconnected)
   @property {() => boolean} connected
   @property {() => string} id
   @property {() => string} displayName
   @property {() => string} workingRoot        absPath of the workspace ('' until resolved)
   @property {() => string} teamParent
   @property {(opts?: {json?: boolean, team?: boolean}) => Object} tokenHeaders   auth headers for a direct call
   @property {(absPath, opts?: {recursive?, team?, cap?: number}) => Promise<Row[]>} list   Row = {path, pathLower?, name?, kind:'file'|'directory', size?, cloudMtime?}; rows.capped = true when `cap` stopped it
   @property {(query, opts?: {path?, filenameOnly?, extensions?: string[], team?, maxResults?}) => Promise<{paths: string[], hasMore: boolean}>} search
   @property {(absPath, opts?: {team?}) => Promise<Row|null>} stat   null when absent
   @property {(absPath, opts?: {team?}) => Promise<string>} tempLink
   @property {(absPath, opts?: {team?}) => Promise<Uint8Array>} download   throws; e.notFound = true when absent
   @property {(absPath, opts?: {team?}) => Uint8Array} downloadSync       blocking XHR (Pyodide's open() hook)
   @property {(absPath, bytes, opts?: {team?}) => Promise<Row>} upload   overwrite; throws with e.retryable (429/5xx) and e.retryAfterS
   @property {(absFrom, rel) => Promise<Row>} copyIntoWorkspace          server-side copy of a folder into <workingRoot>/<rel>
   @property {(absPath, opts?: {team?}) => Promise<boolean>} remove        recursive delete; false when absent
   @property {(absPath, opts?: {team?}) => Promise<Row|null>} mkdir        create a folder (parents too); null when it exists
   @property {(absPath, rev, opts?: {team?}) => Promise<Row>} restoreRev   the file becomes `rev` again (a new revision)
   @property {(rev, opts?: {team?}) => Promise<Uint8Array>} downloadRev    bytes of one revision
   Row also carries `rev` (the provider's revision id) where the provider has one.
   remove/mkdir/restoreRev/downloadRev serve a conversation whose folder is a cloud
   folder outside the workspace (folders.js kind 'cloud'): the file tools act on it
   in place.
   Messages (page → tools worker; the tools worker relays the same to its Pyodide
   pool and to the walios OPFS bridges as {t:'cloud', provider}):
     {type:'cloud-config', provider, dehydrated}   {type:'cloud-index', index, exempt}
     {type:'cloud-config-request', id, refresh?} (worker → page)  →  {type:'cloud-config-ack', id, ok}
       (refresh: the worker's token got a 401 — refresh it, push the config, then ack)
   The pre-paint splash gate in sandpie.html cannot ask the provider, so every
   provider mirrors three facts into localStorage under SYNC_GATE_KEYS:
   connected (= provider id, or absent), lastSync (ms), flush (ms, one-shot).
   ============================================================================= */

/* =============================================================================
   SandpieCommands - Text Command Registry
   ============================================================================= */
const SandpieCommands = (() => {
  const commands = new Map();
  return {
    register(cmd = {}) {
      if (!cmd.name) { console.warn('SandpieCommands: missing name'); return false; }
      commands.set(cmd.name, cmd);
      return true;
    },
    unregister(name) { return commands.delete(name); },
    get(name) { return commands.get(name) || null; },
    list() { return Array.from(commands.values()); },
    // ctx.convId: the chat the command came from (the composer it was typed in, or the
    // message whose button ran it). Commands act on that chat only, never the focused one.
    async dispatch(text, ctx) {
      const trimmed = text.slice(3).trim(); // strip '>>>'
      if (!trimmed) return false;
      const parts = trimmed.split(/\s+/);
      const cmd = commands.get(parts[0]);
      if (!cmd) return false;
      if (cmd.run) {
        try {
          const result = await cmd.run(text, parts, ctx || {});
          if (SandpieCommandView) SandpieCommandView.show(result, cmd.name);
        } catch (err) {
          if (SandpieCommandView) SandpieCommandView.show('Error: ' + err.message, cmd.name);
        }
      } else {
        if (SandpieCommandView) SandpieCommandView.show('(command not yet implemented)', cmd.name);
      }
      return true;
    },
    hintFor(text) {
      // Return placeholder hint for matching commands
      const t = text.slice(3).trimStart();
      if (t === '') return null;
      const matches = [];
      for (const c of commands.values()) {
        if (c.name.startsWith(t)) matches.push(c);
      }
      if (matches.length === 0) return null;
      return matches.slice(0, 6).map(c => c.usage || c.name).join(' \u00B7 ');
    },
    complete(text) {
      const t = text.slice(3).trimStart();
      const matches = [];
      for (const c of commands.values()) {
        if (c.name.startsWith(t)) matches.push(c.name);
      }
      if (matches.length === 0) return null;
      matches.sort();
      let prefix = matches[0];
      for (let i = 1; i < matches.length; i++) {
        let j = 0;
        while (j < prefix.length && j < matches[i].length && prefix[j] === matches[i][j]) j++;
        prefix = prefix.slice(0, j);
      }
      return { matches, prefix, single: matches.length === 1 };
    }
  };
})();
window.SandpieCommands = SandpieCommands;

/* ---- built-in commands: help, clear ------------------------------------ */
(function() {
  function helpTable() {
    const cmds = SandpieCommands.list().sort((a, b) => {
      if (a.module !== b.module) return a.module.localeCompare(b.module);
      return a.name.localeCompare(b.name);
    });
    const maxName = cmds.reduce((m, c) => Math.max(m, (c.usage || c.name).length), 0);
    let out = '';
    let lastModule = '';
    for (const c of cmds) {
      if (c.module !== lastModule) {
        if (lastModule) out += '\n';
        out += '[' + c.module + ']\n';
        lastModule = c.module;
      }
      const name = (c.usage || c.name).padEnd(maxName);
      out += '  ' + name + '  ' + c.help + '\n';
    }
    return out || '(no commands registered)';
  }
  function helpDetail(cmdName) {
    const c = SandpieCommands.get(cmdName);
    if (!c) return 'Unknown command: ' + cmdName;
    let out = '';
    out += 'Command:  ' + c.name + '\n';
    out += 'Module:   ' + c.module + '\n';
    out += 'Usage:    ' + (c.usage || c.name) + '\n';
    out += 'Help:     ' + c.help + '\n';
    return out;
  }
  SandpieCommands.register({
    name: 'help',
    module: 'core',
    help: 'List commands or get help for one',
    usage: '>>> help [command]',
    run(text, parts) {
      if (parts.length > 1) return helpDetail(parts[1]);
      return helpTable();
    }
  });
  SandpieCommands.register({
    name: 'clear',
    module: 'core',
    help: 'Close the inline output panel',
    usage: '>>> clear',
    run() {
      if (SandpieCommandView) SandpieCommandView.hide();
      return '';
    }
  });

  SandpieCommands.register({
    name: 'copy',
    module: 'core',
    help: 'Copy the conversation object to clipboard — whole transcript by default; >>> copy active copies the active (post-compaction) transcript',
    usage: '>>> copy [active]',
    async run(text, parts, ctx) {
      // '>>> copy active' ships the ACTIVE transcript: what the model actually
      // sees after a compaction — the summary + the messages after the boundary,
      // omitting the pre-compaction span. Mirrors buildAgentConfig() in
      // conversations.js; the marker is duplicated here because core.js loads
      // first as a classic script and cannot see module-scoped bindings.
      const SUMMARY_MARKER = '[Earlier conversation auto-summarized to preserve context]';
      const activeOnly = !!(parts && parts.length > 1 && parts[1] === 'active');
      const s = ctx && ctx.convId ? convStreams.get(ctx.convId) : null;   // the chat it was typed in
      const fullMessages = s ? s.messages : null;
      if (!fullMessages || !fullMessages.length) return 'No conversation here to copy.';
      const firstUser = fullMessages.find(m => m.role === 'user');
      let derived = 'Untitled';
      if (firstUser && firstUser.content) {
        const text = typeof firstUser.content === 'string'
          ? firstUser.content
          : firstUser.content.filter(p => p.type === 'text').map(p => p.text).join('');
        derived = text.slice(0, 60);
      }
      let sysContent = (typeof SandpieSystemPrompt !== 'undefined' && SandpieSystemPrompt.get)
        ? await SandpieSystemPrompt.get()
        : (localStorage.getItem('sandpie-system-prompt') || '');   // the DEFAULT literal lives only in SandpieSystemPrompt (this branch is unreachable — the module always loads first)
      if (typeof SandpieMindframe !== 'undefined' && SandpieMindframe.systemBlock) {
        try { sysContent += SandpieMindframe.systemBlock(fullMessages); } catch (_) {}
      }
      const compaction = (s && s.compaction) ? s.compaction : null;
      let messagesToCopy = fullMessages;
      if (activeOnly && compaction && compaction.boundary > 0 && compaction.boundary < fullMessages.length) {
        // Non-destructive compaction: the summary becomes the head message and
        // the pre-boundary span is omitted. Boundary state is dropped from the
        // payload because the summary is now materialized inline — the copy must
        // round-trip as a self-contained conversation.
        messagesToCopy = [
          { role: 'user', content: SUMMARY_MARKER + '\n\n' + compaction.summary },
          ...fullMessages.slice(compaction.boundary),
        ];
      }
      const payload = {
        id: s.id,
        title: derived,
        updated: new Date().toISOString(),
        messages: messagesToCopy,
        systemPrompt: { role: 'system', content: sysContent },
        compaction: activeOnly ? null : compaction,
      };
      const json = JSON.stringify(payload, null, 2);
      try {
        await navigator.clipboard.writeText(json);
        const label = activeOnly ? ' (active transcript)' : '';
        return 'Copied ' + messagesToCopy.length + ' message(s)' + label + ' to clipboard (' + json.length + ' chars).';
      } catch (e) {
        return 'Clipboard error: ' + e.message;
      }
    }
  });
})();

/* =============================================================================
   SandpieCommandView - Inline output panel controller
   ============================================================================= */
const SandpieCommandView = (() => {
  let panel = null, body = null, promptEl = null;
  function ensure() {
    if (panel) return;
    panel = $('commandOutput');
    if (!panel) return;
    body = panel.querySelector('.cmd-body');
    promptEl = panel.querySelector('.cmd-prompt');
  }
  return {
    show(output, cmdName) {
      ensure();
      if (!panel || !body) return;
      if (output instanceof HTMLElement) {
        body.innerHTML = '';
        body.appendChild(output);
      } else {
        body.textContent = typeof output === 'string' ? output : JSON.stringify(output, null, 2);
      }
      if (promptEl) promptEl.textContent = '>>> ' + (cmdName || '');
      panel.style.display = '';
    },
    hide() { if (panel) panel.style.display = 'none'; },
    clear() { if (body) body.textContent = ''; }
  };
})();
window.SandpieCommandView = SandpieCommandView;


/* =============================================================================
   Shared conversation state — host-global because several modules read it as bare
   globals. There is deliberately NO shared "focused chat's messages" array: every
   chat's list is its own stream's (convStreams.get(id).messages), so nothing can
   read or overwrite another chat's history through a shared variable.
   ============================================================================= */
const convStreams = new Map();
const convLastViewed = new Map();
let activeConvId = null; // always start on homescreen (was: localStorage read)

/* --- API URL routing: provider proxy, local /proxy/, or direct ---
   The proxy is a PER-PROVIDER field now (no global provider): callers pass the
   provider's proxyUrl; null/'' falls back to the local /proxy/ on localhost. */
const isLocalhost = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
function api(url, proxyUrl) {
  const stripped = url.replace(/^https?:\/\//, '');
  const remote = (proxyUrl || '').trim().replace(/\/$/, '');
  if (remote) return remote + '/proxy/' + stripped;
  if (isLocalhost) return '/proxy/' + stripped;
  return url;
}

/* =============================================================================
   Sandpie — core contract / host API.
   The single integration surface a module may touch. Dependencies flow ONE way:
   modules depend on Sandpie; Sandpie never names a specific module. Optional
   capabilities (e.g. cloud sync) are plugged in through a registry, so when a
   module is absent its slot is simply empty and the calls degrade to no-ops —
   the page boots and core chat works with any module removed.
   ============================================================================= */
const Sandpie = (() => {
  // --- event bus -------------------------------------------------------------
  const _bus = new Map(); // event name -> Set<callback>
  const events = {
    on(evt, cb) {
      let s = _bus.get(evt);
      if (!s) _bus.set(evt, s = new Set());
      s.add(cb);
      return () => events.off(evt, cb);
    },
    off(evt, cb) { _bus.get(evt)?.delete(cb); },
    emit(evt, payload) {
      for (const cb of (_bus.get(evt) || [])) {
        try { cb(payload); } catch (e) { console.warn('[Sandpie] listener error for', evt, e); }
      }
    },
  };

  // --- sync provider registry (cloud sync is an optional capability) ---------
  // A provider implements the SyncProvider contract documented at the top of this
  // file. With no provider registered every call below is a no-op and the file
  // browser falls back to a local-only view.
  const SYNC_GATE_KEYS = { connected: 'sandpie-sync-connected', lastSync: 'sandpie-sync-last-ts', flush: 'sandpie-sync-flush-ts' };
  let _sync = null;
  function registerSyncProvider(impl) {
    if (impl && (!impl.id || !impl.displayName)) console.warn('[Sandpie] registerSyncProvider: a provider needs id + displayName (see the SyncProvider contract in core.js)');
    _sync = impl;
    events.emit('sync:provider-changed', impl);
    return () => { if (_sync === impl) { _sync = null; events.emit('sync:provider-changed', null); } };
  }

  // --- tool registry (a feature can bring its own tools) ----------------------
  // A tool is { name, description, parameters, worker?, before?, available? }:
  //   name/description/parameters — exactly what tools.js's static catalog holds
  //     (parameters = a JSON-schema object); toolDefs() merges them in.
  //   worker — where the HANDLER runs. `true` = the registering script itself
  //     (document.currentScript.src) is imported into the tools worker, where it
  //     calls Sandpie.registerTool({ name, handler }) again; a string = that URL
  //     instead. A tool with no worker side is schema-only (the page intercepts it).
  //   before — a catalog name to sit in front of (keeps the tool order, and so the
  //     provider prompt cache, stable); default: after the catalog.
  //   available() — optional; false hides the tool from the model this turn.
  // Registering a name the static catalog already has OVERRIDES it (that is how a
  // built-in migrates out: register it, then delete the static copy). Two modules
  // registering the same name is refused loudly. The registries can be switched
  // off for a rollback: localStorage 'sandpie-registries-off' = '1' makes
  // toolDefs() and the rail ignore them (the calls still succeed, nothing shows).
  const _tools = new Map();     // name -> def (page side; handlers live in the worker)
  const _workerModules = new Set(); // worker-only backends: no model schema
  const REGISTRIES_OFF_KEY = 'sandpie-registries-off';
  function registriesEnabled() { try { return localStorage.getItem(REGISTRIES_OFF_KEY) !== '1'; } catch (_) { return true; } }
  function _scriptUrl() { try { const s = document.currentScript; return s && s.src ? s.src : ''; } catch (_) { return ''; } }
  function registerTool(def) {
    const d = def || {};
    const name = String(d.name || '').trim();
    if (!/^[a-z][a-z0-9_]*$/.test(name)) { console.error('[Sandpie] registerTool: bad name', d.name); return false; }
    if (typeof d.description !== 'string' || !d.parameters || typeof d.parameters !== 'object') { console.error('[Sandpie] registerTool(' + name + '): description (string) and parameters (schema object) are required'); return false; }
    if (_tools.has(name)) { console.error('[Sandpie] registerTool: "' + name + '" is already registered by ' + (_tools.get(name).workerUrl || 'another module') + ' — refused'); return false; }
    let workerUrl = '';
    if (d.worker === true) workerUrl = _scriptUrl();
    else if (typeof d.worker === 'string' && d.worker) { try { workerUrl = new URL(d.worker, location.href).href; } catch (_) { workerUrl = d.worker; } }
    if (d.worker === true && !workerUrl) console.warn('[Sandpie] registerTool(' + name + '): worker:true but no document.currentScript — pass the URL explicitly');
    const rec = { name, description: d.description, parameters: d.parameters, before: d.before || '', available: (typeof d.available === 'function') ? d.available : null, workerUrl };
    _tools.set(name, rec);
    // The worker may already be running: hand it the module now. Before it exists,
    // conversations.js flushes workerToolModules() when it creates the worker.
    if (workerUrl && registriesEnabled()) { try { const w = window._sandpieWorker; if (w) w.postMessage({ type: 'tool-modules', urls: [workerUrl] }); } catch (_) {} }
    events.emit('tools:changed', { name });
    return () => { if (_tools.get(name) === rec) { _tools.delete(name); events.emit('tools:changed', { name, removed: true }); } };
  }
  function registerWorkerModule(url) {
    const workerUrl = url || _scriptUrl();
    if (!workerUrl) throw new Error('registerWorkerModule: a worker module URL is required');
    _workerModules.add(workerUrl);
    if (registriesEnabled()) { try { const w = window._sandpieWorker; if (w) w.postMessage({ type: 'tool-modules', urls: [workerUrl] }); } catch (_) {} }
    return () => { _workerModules.delete(workerUrl); };
  }
  function registeredTools() { return registriesEnabled() ? [..._tools.values()] : []; }
  function workerToolModules() {
    const registered = [..._tools.values()].map(t => t.workerUrl).filter(Boolean);
    return registriesEnabled() ? [...new Set([..._workerModules, ...registered])] : [];
  }

  // --- panel registry (a feature can bring its own rail panel) ----------------
  // { id, title, icon?, order?, mount(el), unmount?() } — modules/panels.js adds a
  // rail button per panel and opens it in a modal of the Files/Apps family;
  // mount(el) paints into the modal body (called on every open), unmount() on close.
  // Without panels.js loaded nothing shows; registering still succeeds.
  const _panels = new Map();    // id -> def
  function registerPanel(def) {
    const d = def || {};
    const id = String(d.id || '').trim();
    if (!/^[a-z][a-z0-9_-]*$/.test(id)) { console.error('[Sandpie] registerPanel: bad id', d.id); return false; }
    if (typeof d.mount !== 'function') { console.error('[Sandpie] registerPanel(' + id + '): mount(el) is required'); return false; }
    if (_panels.has(id)) { console.error('[Sandpie] registerPanel: "' + id + '" is already registered — refused'); return false; }
    const rec = { id, title: d.title || id, icon: d.icon || 'extension', order: (d.order == null ? 100 : d.order), mount: d.mount, unmount: (typeof d.unmount === 'function') ? d.unmount : null };
    _panels.set(id, rec);
    events.emit('panels:changed', { id });
    return () => { if (_panels.get(id) === rec) { _panels.delete(id); events.emit('panels:changed', { id, removed: true }); } };
  }
  function panels() { return registriesEnabled() ? [..._panels.values()].sort((a, b) => (a.order - b.order) || a.title.localeCompare(b.title)) : []; }

  // --- app banner --------------------------------------------------------------
  // The one place for messages that are NOT about a chat: a banner at the top of the
  // window. Chat output never comes here; it goes only into its own chat
  // (conversations.js). kind: 'error' | 'info' | 'progress'. ms: auto-hide (progress
  // stays until hidden). key: a later show() with the same key replaces it.
  function banner(text, opts = {}) {
    const { kind = 'error', key = '' } = opts;
    const ms = opts.ms != null ? opts.ms : (kind === 'progress' ? 0 : 8000);
    let root = document.getElementById('appBanner');
    if (!root) {
      root = document.createElement('div');
      root.id = 'appBanner';
      root.setAttribute('role', 'status');
      root.style.cssText = 'position:fixed;top:0.6rem;left:50%;transform:translateX(-50%);z-index:5000;display:flex;flex-direction:column;gap:0.35rem;width:min(640px,calc(100vw - 32px));pointer-events:none;';
      document.body.appendChild(root);
    }
    let el = key ? [...root.children].find((c) => c.dataset.key === key) : null;
    if (!el) {
      el = document.createElement('div');
      if (key) el.dataset.key = key;
      el.style.cssText = 'pointer-events:auto;display:flex;align-items:center;gap:0.6rem;padding:0.5rem 0.75rem;border-radius:8px;font:0.86rem system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,0.35);background:var(--sp-surface,#1c2128);color:var(--sp-text,#e6edf3);border:1px solid var(--sp-border,#30363d);';
      root.appendChild(el);
    }
    el.className = 'app-banner app-banner-' + kind;
    el.style.borderLeft = '4px solid ' + (kind === 'error' ? 'var(--sp-danger,#f85149)' : kind === 'progress' ? 'var(--sp-accent,#58a6ff)' : 'var(--sp-border,#30363d)');
    el.replaceChildren();
    const t = document.createElement('span');
    t.style.cssText = 'flex:1;min-width:0;overflow-wrap:anywhere;';
    t.textContent = String(text);
    const hide = () => { clearTimeout(el._t); el.remove(); };
    const x = document.createElement('button');
    x.type = 'button'; x.textContent = 'x'; x.title = 'Dismiss'; x.className = 'app-banner-close';
    x.style.cssText = 'background:none;border:0;color:inherit;cursor:pointer;opacity:0.7;font:inherit;';
    x.onclick = hide;
    el.append(t, x);
    clearTimeout(el._t);
    if (ms) el._t = setTimeout(hide, ms);
    return { hide };
  }
  function bannerHide(key) {
    const root = document.getElementById('appBanner');
    const el = root && key ? [...root.children].find((c) => c.dataset.key === key) : null;
    if (el) { clearTimeout(el._t); el.remove(); }
  }
  window.SandpieBanner = { show: banner, hide: bannerHide };

  // --- refresh interception --------------------------------------------------
  // A refresh reloads BEFORE the sync provider has pushed anything still marked
  // dirty, and before the cloud's cursor has been read past our own uploads — the
  // second one is why the boot splash used to appear with nothing to download.
  // So: flush first, then reload for real.
  //
  // HARD LIMIT, worth knowing: only key-driven refreshes can be intercepted.
  // The browser's reload button, the address bar and closing the tab cannot be
  // delayed by a page — `beforeunload` may only raise a native dialog, it cannot
  // await async work, and requests started during unload are cut off. There is no
  // API that makes those paths wait for a sync.
  let _reloading = false;
  const RELOAD_PROGRESS_KEY = 'reload-flush';
  async function reloadWithSync() {
    if (_reloading) return;               // second F5 while flushing: ignore, one reload is coming
    _reloading = true;
    // The app banner (the flush is for all chats at once), and only
    // if the flush is slow enough to be worth explaining — a clean refresh is
    // instant, so normally nothing appears at all.
    const notice = setTimeout(() => {
      try { banner('Finishing sync before reload…', { kind: 'progress', key: RELOAD_PROGRESS_KEY }); } catch (_) {}
    }, 250);
    try {
      if (_sync?.flushBeforeReload) await _sync.flushBeforeReload();
      else if (_sync?.sync) await _sync.sync();
    } catch (e) {
      console.warn('[reload] pre-reload flush failed, reloading anyway:', e);
    } finally {
      clearTimeout(notice);
      // The reload wipes the DOM anyway; this only matters if something blocks it.
      try { bannerHide(RELOAD_PROGRESS_KEY); } catch (_) {}
      location.reload();
    }
  }
  // Capture phase so this wins over any per-element handler.
  window.addEventListener('keydown', (e) => {
    const isF5 = e.key === 'F5';
    const isCmdR = (e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'R');
    if (!isF5 && !isCmdR) return;
    // Shift = hard reload (cache bypass). Never intercept it: that is the escape
    // hatch for a wedged page, and it must stay instant.
    if (e.shiftKey || e.altKey) return;
    // Opt-out for hosts where Ctrl-R belongs to the content (the walios shell uses
    // it for history search). They flush on pagehide instead.
    if (window.SANDPIE_NO_RELOAD_INTERCEPT) return;
    if (!_sync?.isConnected?.()) return;  // nothing to flush → let the browser reload
    e.preventDefault();
    reloadWithSync();
  }, true);

  return {
    events,

    // primitives the page owns and modules are allowed to use
    $,
    api,
    // defined in modules/conversations.js. Chat output passes its chat's host. Without one it is not about a chat: the app banner.
    get addMsg() { return (role, text, host, animate) => host ? window.addMsg(role, text, host, animate) : banner(text, { kind: role === 'err' ? 'error' : 'info' }); },
    get banner() { return window.SandpieBanner; },
    // Pane → content container (.conv-host when mounted), and a composer-safe
    // append. Both from modules/conversations.js. Modules that render into a pane
    // MUST use them: a bare appendChild on a pane lands below the sticky composer.
    get paneScrollEl()  { return window.paneScrollEl; },
    get appendContent() { return window.appendContent; },
    get opfs()   { return opfs; },
    get tokens() { return (typeof SandpieTokens !== 'undefined') ? SandpieTokens : null; },
    opfsMtime(path)        { return opfs.lastModified(path); },
    isGenerating()         { return (typeof anyStreamGenerating === 'function' && anyStreamGenerating()) || (typeof window !== 'undefined' && typeof window.anyStreamGenerating === 'function' && window.anyStreamGenerating()) || false; },
    openFilePath()         { return window._openFilePath; },
    refreshFiles()         { return refreshFileList(); },
    refreshConversations() { return refreshConversationList(); },

    // extension registries (see the comments above each)
    registerTool, registeredTools, registerWorkerModule, workerToolModules,
    registerPanel, panels,
    registriesEnabled,

    // sync capability
    SYNC_GATE_KEYS,
    registerSyncProvider,
    syncProvider() { return _sync; },
    // The connected provider's display name for UI/prompt text ("Dropbox"); the
    // fallback is what to say when no provider is registered.
    cloudName(fallback) { return (_sync && _sync.displayName) || fallback || 'cloud storage'; },
    sync()         { return _sync?.sync?.(); },
    reload()       { return reloadWithSync(); },
    fileSyncStatus(path, opfsMtime) { return _sync?.fileStatus?.(path, opfsMtime) ?? null; },
    initialSyncDone()               { return _sync ? !!_sync.initialSyncDone : window._sandpieBootDone; },
  };
})();
window.Sandpie = Sandpie;

/* =============================================================================
   SandpieActivity — non-LLM usage beacons (best-effort, never breaks the UI).
   Queues client actions (artifact open/edit/share, file open/edit, run_python,
   chat send) and flushes them to POST /api/usage/activity in batches (≤50),
   every 30s and on pagehide via sendBeacon. Auth is the same-origin session
   cookie; the server resolves the user from the JWT. A failure just drops the
   batch — analytics must never affect the chat.
   ============================================================================= */
const SandpieActivity = (() => {
  const Q = [];
  const MAX = 50;
  const FLUSH_MS = 30000;
  let timer = null;
  // meta: optional details stored with the event (server keeps ≤500 chars of its JSON).
  function fire(event, kind, path, session_id, meta) {
    try {
      Q.push({ event, kind: kind || undefined, path: path || undefined, session_id: session_id || undefined, meta: meta || undefined, ts: Date.now() });
      if (!timer) timer = setTimeout(flush, FLUSH_MS);
    } catch (_) {}
  }
  // A file the user tried to open did not open (reply link, file card, Files panel):
  // event file_open_fail, so these show up server-side instead of only as a chat bubble.
  // path: what was asked for; why: the error; extra: e.g. { from, clicked, resolved }.
  function openFailed(path, why, extra) {
    try {
      const conv = (extra && extra.convId) || null;   // the chat that tried to open it, if any
      let folder = null;
      try { const f = conv && window.SandpieFolders ? (SandpieFolders.runFolder || SandpieFolders.folderFor)(conv) : null; folder = f ? f.kind : null; } catch (_) {}
      fire('file_open_fail', 'error', String(path || ''), undefined, Object.assign({
        why: String((why && why.message) || why || 'unknown').slice(0, 200),
        app: window.sandpieDesktop ? 'desktop' : 'browser', conv, folder,
      }, extra || {}));
      flush();   // rare and worth seeing promptly: don't wait for the 30s batch
    } catch (_) {}
  }
  async function flush() {
    timer = null;
    if (!Q.length) return;
    const batch = Q.splice(0, MAX);
    try {
      const r = await fetch(new URL('/api/usage/activity', location.href).href, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events: batch }),
        keepalive: true,
      });
      if (!r.ok) { if (r.status === 401) return; }   // unauthenticated: drop (never retry-loop)
    } catch (_) {}
    if (Q.length) setTimeout(flush, FLUSH_MS);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('pagehide', () => {
      if (!Q.length) return;
      try {
        navigator.sendBeacon(new URL('/api/usage/activity', location.href).href,
          new Blob([JSON.stringify({ events: Q.splice(0, MAX) })], { type: 'application/json' }));
      } catch (_) {}
    });
  }
  // flush: send the queue now (crash-report.js: an app that dies within 30 s of starting again
  // would otherwise take its report with it)
  return { fire, openFailed, flush };
})();
window.SandpieActivity = SandpieActivity;

// This page's id (one per page load): the routine-claim key (routines.js) and the
// x-sandpie-client header on managed model requests, which the server records with each
// transcript turn — so two devices or tabs running one conversation at once can be told apart.
window.SandpieClientId = (window.SandpieClientId || ('pg-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36)));

/* =============================================================================
   sandpiePrompt(message, defaultValue) → Promise<string|null>
   In-page stand-in for window.prompt(), which Electron does not implement (it
   throws "prompt() is not supported" without showing anything — the desktop
   app's rename, new folder, insert link… all silently did nothing). Same contract as prompt(): the typed
   string on OK/Enter, null on Cancel/Esc/backdrop. Use this, never prompt().
   ============================================================================= */
// One prompt at a time: a second call (a double click on "New folder", or a button still
// reachable behind the first prompt) focuses the open one and answers null itself.
let _sandpiePromptOpen = null;
function sandpiePrompt(message, defaultValue) {
  if (_sandpiePromptOpen && _sandpiePromptOpen.isConnected) {
    try { _sandpiePromptOpen.querySelector('input').focus(); } catch (_) {}
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const t = (s) => (window.SandpieLanguage?.t ? SandpieLanguage.t(s) : s);
    const prevFocus = document.activeElement;
    const wrap = document.createElement('div');
    wrap.className = 'modal sp-prompt';
    wrap.innerHTML =
      '<div class="modal-backdrop"></div>' +
      '<form class="modal-content">' +
        '<label class="sp-prompt-msg"></label>' +
        '<input type="text" autocomplete="off" spellcheck="false">' +
        '<div class="modal-actions">' +
          '<button type="button" class="sp-prompt-cancel"></button>' +
          '<button type="submit" class="sp-prompt-ok"></button>' +
        '</div>' +
      '</form>';
    const form = wrap.querySelector('form'), input = wrap.querySelector('input');
    wrap.querySelector('.sp-prompt-msg').textContent = message || '';
    wrap.querySelector('.sp-prompt-cancel').textContent = t('Cancel');
    wrap.querySelector('.sp-prompt-ok').textContent = t('OK');
    input.value = defaultValue == null ? '' : String(defaultValue);
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      wrap.remove();
      if (_sandpiePromptOpen === wrap) _sandpiePromptOpen = null;
      try { prevFocus?.focus?.(); } catch (_) {}
      resolve(v);
    };
    form.addEventListener('submit', (e) => { e.preventDefault(); finish(input.value); });
    wrap.querySelector('.sp-prompt-cancel').addEventListener('click', () => finish(null));
    wrap.querySelector('.modal-backdrop').addEventListener('click', () => finish(null));
    wrap.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
    });
    document.body.appendChild(wrap);
    _sandpiePromptOpen = wrap;
    input.focus();
    input.select();
  });
}
window.sandpiePrompt = sandpiePrompt;


window._sandpieBootDone = true;

/* =============================================================================
   Page-chrome glue
   ============================================================================= */

