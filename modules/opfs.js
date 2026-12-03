// sandpie OPFS core — filesystem primitives and path utilities

// File-viewer preview type sets + text-preview size cap (used by openFile below).
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac']);
const _ctxT = (s, v) => (window.SandpieLanguage && SandpieLanguage.t) ? SandpieLanguage.t(s, v) : s;

function splitPath(path) {
  const parts = String(path).split('/').filter(Boolean);
  const name = parts.pop();
  return { parts, name };
}

const opfs = {
  async root() { return await navigator.storage.getDirectory(); },

  async resolveDir(parts, { create = false } = {}) {
    let dir = await this.root();
    for (const p of parts) dir = await dir.getDirectoryHandle(p, { create });
    return dir;
  },
  async read(path) {
    const { parts, name } = splitPath(path);
    const dir = await this.resolveDir(parts);
    const handle = await dir.getFileHandle(name);
    return await (await handle.getFile()).text();
  },

  async readBytes(path) {
    const { parts, name } = splitPath(path);
    const dir = await this.resolveDir(parts);
    const handle = await dir.getFileHandle(name);
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());

  },

  // Read a byte range [offset, offset+length) from a file as text. Used by
  // the incremental conversation loader to read the END of a large NDJSON
  // file first (most recent messages) without loading the whole file.
  // offset < 0 means |offset| bytes from the end of the file.
  async readTail(path, offset, length) {
    const { parts, name } = splitPath(path);
    const dir = await this.resolveDir(parts);
    const handle = await dir.getFileHandle(name);
    const file = await handle.getFile();
    const size = file.size;
    let start = offset < 0 ? Math.max(0, size + offset) : offset;
    let end = Math.min(size, start + length);
    if (start >= size) return '';
    const blob = file.slice(start, end);
    return await blob.text();
  },
  // EVERY save in the app funnels through here, so this is where "a file changed"
  // is announced. Without it a write is invisible: the file viewer's Save, an
  // editor, a module writing a file — all left the sync state saying "clean", so
  // the cloud never uploaded them (the mechanism was fine; nothing was telling it).
  // Listeners: the sync provider (marks dirty → uploads on the next sync) and sharing.js
  // (pushes an installed team file back to the hub). Both filter what they own,
  // and both suppress their OWN writes, so downloads can't bounce back as uploads.
  async write(path, content) {
    const { parts, name } = splitPath(path);
    const dir = await this.resolveDir(parts, { create: true });
    const handle = await dir.getFileHandle(name, { create: true });
    const w = await handle.createWritable();
    await w.write(content);
    await w.close();
    try { if (typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.emit('file:changed', path); } catch (_) {}
  },
  // Append to the end of a file (creating it if absent) WITHOUT rewriting existing
  // bytes. Preferred path: a dedicated worker holding a FileSystemSyncAccessHandle,
  // which writes in place at end-of-file — a true O(1) append with no swap file.
  // Fallback (worker unavailable / errored / SyncAccessHandle unsupported): open a
  // writable keeping existing data and do one positioned write at the current size.
  // That is O(new bytes) at the API level, but some Chromium versions copy the whole
  // file through a swap on close() — which is exactly what the worker path avoids.
  async append(path, content) {
    if (content == null || content === '') return;
    if (await this._appendViaWorker(path, content)) return;
    await this._appendViaWritable(path, content);
  },
  async _appendViaWritable(path, content) {
    const { parts, name } = splitPath(path);
    const dir = await this.resolveDir(parts, { create: true });
    const handle = await dir.getFileHandle(name, { create: true });
    const size = (await handle.getFile()).size;
    const w = await handle.createWritable({ keepExistingData: true });
    await w.write({ type: 'write', position: size, data: content });
    await w.close();
  },
  // Lazily spin up the append worker and RPC one append across. Returns true on a
  // confirmed in-place append, false if the worker route is unavailable/failed (so
  // the caller falls back). Once construction fails we latch _appendWorker=false and
  // never retry — every subsequent append takes the writable path with no overhead.
  _appendWorker: undefined,        // undefined=untried, Worker=ready, false=disabled
  _appendSeq: 0,
  _appendPending: null,            // Map<seq, {resolve}>
  async _appendViaWorker(path, content) {
    try {
      if (this._appendWorker === false) return false;
      if (this._appendWorker === undefined) {
        // Feature-gate: SyncAccessHandle is worker-only and Chromium-specific.
        if (typeof Worker === 'undefined' || typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.getDirectory) {
          this._appendWorker = false; return false;
        }
        this._appendPending = new Map();
        const w = new Worker('./modules/opfs-append-worker.js?v=1');
        w.onmessage = (e) => {
          const { seq, ok, error } = e.data || {};
          const p = this._appendPending.get(seq);
          if (!p) return;
          this._appendPending.delete(seq);
          if (ok) p.resolve(true); else p.reject(new Error(error || 'append failed'));
        };
        w.onerror = () => {
          // Worker died: fail every in-flight append so callers fall back, then latch off.
          this._appendWorker = false;
          for (const p of this._appendPending.values()) p.reject(new Error('append worker error'));
          this._appendPending.clear();
        };
        this._appendWorker = w;
      }
      const seq = ++this._appendSeq;
      await new Promise((resolve, reject) => {
        this._appendPending.set(seq, { resolve, reject });
        this._appendWorker.postMessage({ seq, path, data: content });
      });
      return true;
    } catch (_) {
      return false;   // fall back to the writable path for this one append
    }
  },

  async remove(path) {
    const { parts, name } = splitPath(path);
    const dir = await this.resolveDir(parts);
    await dir.removeEntry(name, { recursive: true });

    try {
      if (window._sandpieWorker) window._sandpieWorker.postMessage({ type: 'opfs-removed', paths: [path] });
    } catch (_) {}
  },

  async exists(path) {
    try {
      const { parts, name } = splitPath(path);
      const dir = await this.resolveDir(parts);
      await dir.getFileHandle(name);
      return true;
    } catch { return false; }
  },
  async mkdir(path) {
    const parts = String(path).split('/').filter(Boolean);
    await this.resolveDir(parts, { create: true });
  },

  async listDir(path = '') {
    const parts = String(path).split('/').filter(Boolean);
    const dir = await this.resolveDir(parts);
    const out = [];
    for await (const [n, h] of dir.entries()) out.push({ name: n, kind: h.kind });
    return out.sort((a, b) => a.kind !== b.kind ? (a.kind === 'directory' ? -1 : 1) : a.name.localeCompare(b.name));
  },

  async list(prefix = '') {
    const out = [];
    const walk = async (dir, p) => {
      for await (const [n, h] of dir.entries()) {
        const full = p ? `${p}/${n}` : n;
        if (h.kind === 'file') out.push(full);
        else await walk(h, full);
      }
    };
    const startParts = String(prefix).split('/').filter(Boolean);
    const start = await this.resolveDir(startParts);
    await walk(start, prefix.replace(/^\/+|\/+$/g, ''));
    return out.sort();
  },

  async listAll(prefix = '') {
    const out = [];
    const walk = async (dir, p) => {
      for await (const [n, h] of dir.entries()) {
        const full = p ? `${p}/${n}` : n;
        out.push({ path: full, kind: h.kind });
        if (h.kind === 'directory') await walk(h, full);
      }
    };
    const startParts = String(prefix).split('/').filter(Boolean);
    const start = await this.resolveDir(startParts);
    await walk(start, prefix.replace(/^\/+|\/+$/g, ''));
    return out;
  },
};

function joinPath(folder, name) {
  if (folder === '/' || folder === '') return '/' + name;
  return folder.replace(/\/$/, '') + '/' + name;
}

/* ---- storage persistence indicator -------------------------------------- */
const sandpiePersistence = {
  async check() {
    const banner = document.getElementById('persistBanner');
    const icon   = document.getElementById('persistIcon');
    const msg    = document.getElementById('persistMsg');
    const btn    = document.getElementById('persistBtn');
    if (!banner || !msg) return;

    let granted = false;
    try {
      if (navigator.storage && navigator.storage.persisted) {
        granted = await navigator.storage.persisted();
      }
    } catch (e) { console.error('persisted() error:', e); }

    if (granted) {
      banner.style.display = 'none';
      return;
    }

    icon.textContent = '\u26a0';
    msg.textContent = 'Files may be deleted by the browser';
    banner.className = 'persist-banner persist-denied';
    btn.style.display = '';
    btn.onclick = () => this.request();
    banner.style.display = '';
  },

  async request() {
    const btn = document.getElementById('persistBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Requesting\u2026'; }
    let granted = false;
    try {
      if (navigator.storage && navigator.storage.persist) {
        granted = await navigator.storage.persist();
      }
    } catch (e) {
      console.error('persist() error:', e);
      alert(_ctxT('Permission request failed: {x}', { x: e.message }));
    }
    if (btn) {
      btn.disabled = false;
      btn.textContent = granted ? 'Granted!' : 'Protect files';
    }
    await this.check();
    if (!granted) {
      alert(_ctxT('Persistence not granted. Browser may evict data under pressure.'));
    }
  }
};

sandpiePersistence.check();

/* ---------------------------------------------------------------------------
   File primitives extracted from sandpie-test.html
   --------------------------------------------------------------------------- */

/* metadata helpers */
// Per-sync stat bursts call lastModified for hundreds of paths in a handful of
// directories; the biggest cost was re-resolving the whole ancestor chain from
// the OPFS root every time. Cache the resolved directory handles (they stay
// valid for stat even across writes) keyed by parent path, capped.
const _opfsDirCache = new Map();
async function _opfsCachedDir(parts) {
  const key = parts.join('/');
  const hit = _opfsDirCache.get(key);
  if (hit) return hit;
  let dir = await navigator.storage.getDirectory();
  for (const p of parts) dir = await dir.getDirectoryHandle(p);
  if (_opfsDirCache.size > 256) _opfsDirCache.clear();
  _opfsDirCache.set(key, dir);
  return dir;
}
opfs.lastModified = async function(path) {
  try {
    const { parts, name } = splitPath(path);
    const dir = await _opfsCachedDir(parts);
    const handle = await dir.getFileHandle(name);
    const file = await handle.getFile();
    return file.lastModified;
  } catch (e) {
    return 0;
  }
};

opfs.getFileSize = async function(path) {
  if (opfs.located && opfs.located.is(path)) return -1;   // unknown without a download (thumbnails then reuse their cache)
  try {
    const parts = path.split('/').filter(Boolean);
    const name = parts.pop();
    const dir = await opfs.resolveDir(parts);
    const handle = await dir.getFileHandle(name);
    return (await handle.getFile()).size;
  } catch {}
  const s = (Sandpie.syncProvider()?.getState?.() || {})[path];
  return s && s.size || 0;
};

opfs.getFolderSize = async function(path) {
  // Report the EXPECTED (hydrated) size. In on-demand mode most files are cloud
  // placeholders with no local bytes, so summing OPFS + sync-state alone misses
  // them (they live only in the cloud index) and undercounts. Build a best-known
  // size per file from, in priority: local OPFS (real size of hydrated/local-only
  // files) → cloud index (expected size of un-hydrated placeholders) → sync state
  // (tracked files not in the index, e.g. exempt folders / non-dehydrated mode).
  const prefix = path ? path.toLowerCase() + '/' : '';
  const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
  const sizes = new Map();   // lowercased path -> size

  // 1) Local files — their on-disk size IS the hydrated size.
  try {
    for (const full of await opfs.list(path)) {   // opfs.list returns full paths under `path`
      try {
        const { parts, name } = splitPath(full);
        const dir = await opfs.resolveDir(parts);
        sizes.set(full.toLowerCase(), (await (await dir.getFileHandle(name)).getFile()).size);
      } catch {}
    }
  } catch {}

  // 2) Cloud listing (on-demand mode) — expected size for files not present locally.
  //    Live per-folder listing; throws on failure (no index fallback by design).
  let cidx = null;
  if (sp && sp.lsDir) cidx = await sp.lsDir(path, { recursive: true });   // throws on failure: no index fallback;
  if (cidx) {
    for (const k of Object.keys(cidx)) {
      const e = cidx[k];
      if (!e || e.kind !== 'file') continue;
      const kl = k.toLowerCase();
      if (prefix && !kl.startsWith(prefix)) continue;
      if (!sizes.has(kl)) sizes.set(kl, e.size || 0);
    }
  }

  // 3) Sync state — tracked files that are neither local nor in the index.
  const state = (sp && sp.getState) ? (sp.getState() || {}) : {};
  for (const k of Object.keys(state)) {
    const kl = k.toLowerCase();
    if (prefix && !kl.startsWith(prefix)) continue;
    if (!sizes.has(kl)) sizes.set(kl, state[k].size || 0);
  }

  let total = 0;
  for (const v of sizes.values()) total += v || 0;
  return total;
};

opfs.formatSize = function(bytes) {
  if (!bytes || bytes < 0) return '';
  const units = ['B', 'kB', 'MB', 'GB', 'TB'];
  let u = 0;
  while (bytes >= 1024 && u < units.length - 1) { bytes /= 1024; u++; }
  return (u === 0 ? bytes : bytes.toFixed(1).replace(/\.0$/, '')) + units[u];
};

// Lightweight transient toast (no CSS dependency) — reused for folder-zip progress.
opfs._toast = function(msg, ms, onCancel) {
  let root = document.getElementById('opfsToast');
  if (!root) {
    root = document.createElement('div');
    root.id = 'opfsToast';
    root.style.cssText = 'position:fixed;left:50%;bottom:1.3rem;transform:translateX(-50%);display:flex;align-items:center;gap:0.45rem;' +
      'background:var(--sp-surface,#1c2128);color:var(--sp-text,#e6edf3);' +
      'border:1px solid var(--sp-border,#30363d);border-radius:8px;padding:0.4rem 0.85rem;' +
      'font:0.84rem system-ui,sans-serif;z-index:4000;box-shadow:0 4px 16px rgba(0,0,0,0.45);' +
      'max-width:80vw;pointer-events:none;';
    document.body.appendChild(root);
  }
  let txt = root.querySelector('.opfs-toast-txt');
  if (!txt) {
    txt = document.createElement('span');
    txt.className = 'opfs-toast-txt';
    txt.style.cssText = 'flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    root.appendChild(txt);
  }
  txt.textContent = msg;
  const old = root.querySelector('.opfs-toast-cancel');
  if (old) old.remove();
  if (onCancel) {
    root.style.pointerEvents = 'auto';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'opfs-toast-cancel';
    b.textContent = '✕';
    b.setAttribute('aria-label', 'Cancel');
    b.title = 'Cancel';
    b.style.cssText = 'flex:none;border:none;background:transparent;color:var(--sp-text-dim,#9ca3af);' +
      'font-size:0.95rem;line-height:1;cursor:pointer;padding:0 0.15rem;border-radius:4px;';
    b.onclick = onCancel;
    root.appendChild(b);
  } else {
    root.style.pointerEvents = 'none';
  }
  root.style.display = 'flex';
  clearTimeout(root._t);
  if (ms) root._t = setTimeout(() => { root.style.display = 'none'; }, ms);
  return root;
};

// Download an entire OPFS folder as a .zip. Collects every file under the folder
// (local OPFS + any cloud-only files from the dehydrated index, hydrating those on
// demand), builds a DEFLATE zip with JSZip (lazy-loaded), and triggers a browser
// download. Read-only safe; works on dehydrated folders too.
opfs.downloadFolderZip = async function(folderKey) {
  const folderName = (folderKey.split('/').filter(Boolean).pop()) || 'folder';
  try {
    const fileSet = new Set();
    try { for (const f of await opfs.list(folderKey)) fileSet.add(f); } catch (_) {}
    const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
    let cidx = null;
    if (sp && sp.lsDir) cidx = await sp.lsDir(folderKey, { recursive: true });   // throws on failure: no index fallback
    if (cidx) {
      const pfx = folderKey + '/';
      for (const rel of Object.keys(cidx)) {
        const e = cidx[rel];
        if (e && e.kind === 'file' && rel.startsWith(pfx)) fileSet.add(rel);
      }
    }
    const files = [...fileSet].sort();
    if (!files.length) { opfs._toast(folderName + ' is empty — nothing to download', 3500); return; }

    opfs._zipCancel = false;
    const cancelZip = () => { opfs._zipCancel = true; opfs._toast('Cancelling ' + folderName + ' zip…', 2500); };

    if (!window.JSZip) {
      opfs._toast('Preparing…', 0, cancelZip);
      await opfs._loadScript('https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js');
    }
    if (!window.JSZip) throw new Error('zip library unavailable');
    const zip = new JSZip();

    let added = 0, skipped = 0;
    for (let i = 0; i < files.length; i++) {
      const rel = files[i];
      if (opfs._zipCancel) { console.warn('[opfs] zip cancelled:', folderKey); return; }
      if (files.length > 3 && i % 4 === 0) opfs._toast('Zipping ' + folderName + ' — ' + (i + 1) + '/' + files.length + '…', 0, cancelZip);
      let bytes = null;
      try { bytes = await opfs.readBytes(rel); } catch (_) {}
      if (bytes == null && sp && sp.hydrate) {   // cloud-only placeholder → fetch then read
        try { await sp.hydrate(rel); bytes = await opfs.readBytes(rel); } catch (_) {}
      }
      if (bytes == null) { skipped++; continue; }
      zip.file(folderName + '/' + rel.slice(folderKey.length + 1), bytes);
      added++;
    }
    if (!added) { opfs._toast('Could not read any files in ' + folderName, 4000); return; }

    opfs._toast('Compressing ' + folderName + '…', 0, cancelZip);
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    if (opfs._zipCancel) { console.warn('[opfs] zip cancelled during compression:', folderKey); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = folderName + '.zip';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    opfs._toast('Downloaded ' + folderName + '.zip' + (skipped ? ' (' + skipped + ' file' + (skipped > 1 ? 's' : '') + ' skipped)' : ''), 4000);
  } catch (e) {
    console.warn('[opfs] folder zip failed:', folderKey, e);
    opfs._toast('Download failed: ' + (e && e.message ? e.message : 'error'), 4500);
  }
};

opfs.currentPath = function() {
  // No file browser in this host (e.g. /walios/, which loads opfs.js only to run the
  // sync engine): the current path is the root, not a crash.
  const el = document.getElementById('opfsPath');
  return ((el && el.value) || '').trim().replace(/^\/+|\/+$/g, '');
};

/* Read-only fence. The sync provider MAY declare which paths are read-only; this
/* subscriptions removed - all paths are writeable */
opfs.isReadOnly = function() { return false; };

/* ---------------------------------------------------------------------------
   File browser, viewer, and editor — extracted from sandpie-test.html
   --------------------------------------------------------------------------- */

let _activeCtxMenu = null;

opfs.closeCtxMenu = function() {
  _activeCtxMenu?.remove();
  _activeCtxMenu = null;
};

opfs.showContextMenu = function(x, y, items) {
  opfs.closeCtxMenu();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.setAttribute('data-chrome', '');
  for (const item of items) {
    if (item.info) {                 // non-clickable display row (e.g. folder size)
      const info = document.createElement('div');
      info.className = 'ctx-info' + (item.className ? ' ' + item.className : '');
      info.textContent = item.label;
      menu.appendChild(info);
      continue;
    }
    const btn = document.createElement('button');
    btn.textContent = item.label;
    if (item.danger) btn.className = 'danger';
    btn.onclick = (e) => { e.stopPropagation(); opfs.closeCtxMenu(); item.action(); };
    menu.appendChild(btn);
  }
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  let left = x, top = y;
  if (left + r.width > window.innerWidth) left = window.innerWidth - r.width - 8;
  if (top + r.height > window.innerHeight) top = window.innerHeight - r.height - 8;
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  _activeCtxMenu = menu;
  return menu;
};

/* Open file viewer/editor */
// ── File viewer ──────────────────────────────────────────────────────────────
// The viewer proper lives in modules/file-viewer.js: ONE side pane, no modal.
// Office (docx/xlsx/…) render via our LibreOffice WASM (modules/libreoffice.js); text files get
// an editable pane. The old in-place modal viewer (~940 lines) was removed; this
// stub keeps the historical entry point and signature for callers (artifacts.js,
// conversations.js file chips).
opfs.openFile = async function(fullKey, name, opts = {}) {
  // A PC / cloud folder's file: the viewer shows it read-only from its bytes.
  if (window.SandpieFileViewer && opfs.located.is(fullKey)) {
    fullKey = opfs.located.normalize(fullKey);   // edit_document sends the worker's "pc:<abs>"
    const nm = opfs.located.parse(fullKey).name;
    try {
      const bytes = await opfs.located.bytes(fullKey, opts.convId);   // through the opening chat's folder
      const ext = (nm.split('.').pop() || '').toLowerCase();
      const MIME = { html: 'text/html', htm: 'text/html', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', csv: 'text/csv', json: 'application/json', txt: 'text/plain', md: 'text/markdown' };
      return SandpieFileViewer.open(nm, nm, Object.assign({}, opts, { file: new Blob([bytes], { type: MIME[ext] || 'application/octet-stream' }), title: opfs.located.where(fullKey), located: fullKey }));
    } catch (e) {
      try { Sandpie.addMsg('err', String((e && e.message) || e)); } catch (_) {}
      try { if (window.SandpieActivity && SandpieActivity.openFailed) SandpieActivity.openFailed(fullKey, e, { from: opts.from || 'located', clicked: opts.clicked }); } catch (_) {}
      return;
    }
  }
  if (window.SandpieFileViewer) return SandpieFileViewer.open(fullKey, name, opts);
  try { Sandpie.addMsg('err', 'file viewer module not loaded'); } catch (_) {}
};

opfs._isMobile = function() {
  try { return window.matchMedia('(max-width: 768px), (hover: none) and (pointer: coarse)').matches; }
  catch (_) { return false; }
};

opfs.closeFile = function() {
  window._openFilePath = null;
  // revoke any blob URLs (image/video/audio/pdf), modal or side
  document.querySelectorAll('.fv-panel[data-blob-url]').forEach(p => {
    try { URL.revokeObjectURL(p.dataset.blobUrl); } catch (_) {}
  });
  document.querySelectorAll('.file-viewer').forEach(el => el.remove());   // modal + side overlays
  const host = document.getElementById('messagesSide');
  if (host) host.classList.remove('viewer-mode');
  document.body.classList.remove('viewer-side-open');
};

opfs.getMarked = function() {
  if (!window.markedPromise) {
    window.markedPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/marked@13/marked.min.js';
      s.onload = () => resolve(window.marked);
      s.onerror = () => reject(new Error('failed to load marked'));
      document.head.appendChild(s);
    });
  }
  return window.markedPromise;
};

// Lazy-load pptx-viewer (MIT, ~110KB UMD, only dep is fflate for zip — bundled).
// Renders .pptx slides client-side as SVG with navigation controls. No server.
opfs.getPptxViewer = function() {
  if (!window._pptxViewerPromise) {
    window._pptxViewerPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/pptx-viewer@0.2.2/dist/pptx-viewer.umd.js';
      s.onload = () => resolve(window.PPTXViewer);
      s.onerror = () => reject(new Error('failed to load pptx-viewer from CDN'));
      document.head.appendChild(s);
    });
  }
  return window._pptxViewerPromise;
};

// Append a <script src> and resolve once it loads (shared by the docx/xlsx
// lazy-loaders below). Rejects on a network/CDN failure so callers can fall back.
opfs._loadScript = function(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('failed to load ' + src));
    document.head.appendChild(s);
  });
};

// Lazy-load docx-preview (Apache-2.0). Parses the OOXML zip and renders a .docx
// into styled HTML, client-side. Needs JSZip present as a global, so load that
// first. Exposes window.docx.renderAsync. No server. (.doc legacy binary isn't
// OOXML and won't render — the openFile branch falls back to a download link.)
opfs.getDocxPreview = function() {
  if (!window._docxPreviewPromise) {
    window._docxPreviewPromise = (async () => {
      if (!window.JSZip) {
        await opfs._loadScript('https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js');
      }
      await opfs._loadScript('https://cdn.jsdelivr.net/npm/docx-preview@0.3.5/dist/docx-preview.min.js');
      if (!window.docx || !window.docx.renderAsync) throw new Error('docx-preview failed to initialize');
      return window.docx;
    })();
  }
  return window._docxPreviewPromise;
};

// Hand a document off to the /convert/ popup through IndexedDB. The popup (which
// IS crossOriginIsolated, unlike this page) picks the job up by id from the URL
// hash, deletes it, and runs the LibreOffice WASM conversion there.
opfs._putConvertJob = function(job) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('sandpie-convert', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('jobs', { keyPath: 'id' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('jobs', 'readwrite');
      tx.objectStore('jobs').put(job);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
};

// pdf.js, for showing the PDFs LibreOffice renders (modules/libreoffice.js).
opfs._pdfjsReady = null;
opfs._ensurePdfjs = function () {
  if (!opfs._pdfjsReady) {
    opfs._pdfjsReady = opfs._loadScript('/modules/pdf.min.js').then(function () {
      if (!window.pdfjsLib) throw new Error('pdf.js failed to load');
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/modules/pdf.worker.min.js';
    });
  }
  return opfs._pdfjsReady;
};

// Render PDF bytes into `container` as stacked <canvas> pages via pdf.js. Native
// <iframe src="blob:...pdf"> works on desktop Chrome (PDFium) but Android Chrome
// has no inline PDF viewer and shows "refused to connect", so we rasterize here.
opfs._renderPdfInto = async function (bytes, container) {
  await opfs._ensurePdfjs();
  const data = (bytes instanceof Uint8Array) ? bytes : new Uint8Array(bytes);
  // disableFontFace: render glyphs as canvas vector paths via pdf.js's own font
  // parser instead of the browser @font-face engine. A PDF with a broken embedded
  // font (e.g. missing "glyf" table) gets "recovered" by pdf.js, but desktop
  // Chrome's OTS sanitizer rejects the recovered font -> blank text; mobile is
  // lenient. Path rendering sidesteps the browser font engine entirely, so text
  // renders identically on every device. Safe here: we only rasterize to canvas.
  const doc = await window.pdfjsLib.getDocument({ data: data.slice(0), disableFontFace: true }).promise;
  container.innerHTML = '';
  container.style.cssText = 'width:100%;height:70vh;overflow:auto;background:#525659;padding:8px 0;';
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = (container.clientWidth || container.offsetWidth || 800) - 16;
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.max(0.2, cw / base.width);
    const vp = page.getViewport({ scale: scale * dpr });
    const canvas = document.createElement('canvas');
    canvas.width = vp.width; canvas.height = vp.height;
    canvas.style.cssText = 'display:block;margin:0 auto 8px;width:' + Math.round(vp.width / dpr) + 'px;max-width:100%;box-shadow:0 1px 4px rgba(0,0,0,.4);background:#fff';
    container.appendChild(canvas);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  }
};

// Filenames of every font in sandpie/fonts/ — from BOTH the local OPFS listing
// AND the cloud cloud index. Under on-demand (dehydrated) sync the fonts are
// cloud-only: they show in the UI via the cloud index but are absent from OPFS,
// so opfs.listDir alone misses them (which is why hydration found nothing).
opfs._listFontFiles = async function() {
  const names = new Set();
  const isFont = n => /\.(ttf|otf|ttc)$/i.test(n);
  try { for (const e of await opfs.listDir('sandpie/fonts')) if (e.kind === 'file' && isFont(e.name)) names.add(e.name); } catch (_) {}
  try {
    const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
    let idx = null;
    if (sp && sp.lsDir) idx = await sp.lsDir('sandpie/fonts', { recursive: false });   // throws on failure: no index fallback
    if (idx) for (const key of Object.keys(idx)) {
      const rel = String(key).replace(/^\/+/, '').replace(/^files\//, '');
      const m = /^sandpie\/fonts\/([^/]+)$/.exec(rel);
      if (m && isFont(m[1]) && idx[key] && idx[key].kind === 'file') names.add(m[1]);
    }
  } catch (_) {}
  return [...names];
};

// The user's fonts (sandpie/fonts/*.ttf|otf|ttc) for LibreOffice: [{ name, bytes }], hydrated
// (a cloud-only font is pulled down first). modules/libreoffice.js hands them to every engine,
// which installs them before LibreOffice scans its fonts. Cached until the folder changes.
let _userFontsCache = null;
opfs.userFonts = async function() {
  const names = (await opfs._listFontFiles()).sort();
  const sig = names.join('|');
  if (_userFontsCache && _userFontsCache.sig === sig) return _userFontsCache.fonts;
  const fonts = [];
  for (const name of names) {
    try { const b = await opfs.readBytesHydrating('sandpie/fonts/' + name); if (b && b.byteLength) fonts.push({ name, bytes: b instanceof Uint8Array ? b : new Uint8Array(b) }); } catch (_) {}
  }
  fonts.sig = sig;
  _userFontsCache = { sig, fonts };
  return fonts;
};

/* ---- font availability check (for the office→PDF converter) ---------------- */
// Fonts our LibreOffice build (convert/lo) renders as intended: the families it bundles
// (instdir/share/fonts/truetype) + the MS-core fonts it maps to metric-compatible bundled
// substitutes (Calibri→Carlito, Cambria→Caladea, Arial/Times/Courier→Liberation, Symbol/
// Wingdings→OpenSymbol). Anything else has no good match → we warn. Names are normalized
// (lowercase, alnum-only).
const _normFont = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const _LO_KNOWN_FONTS = new Set([
  // bundled
  'alef', 'amiri', 'amiriquran', 'caladea', 'carlito', 'davidclm', 'davidlibre', 'dejavumathtexgyre',
  'dejavusans', 'dejavusanscondensed', 'dejavusanslight', 'dejavusansmono', 'dejavuserif', 'dejavuserifcondensed',
  'frankruehlclm', 'frankruhlhofshi', 'liberationmono', 'liberationsans', 'liberationsansnarrow', 'liberationserif',
  'linuxbiolinumg', 'linuxlibertinedisplayg', 'linuxlibertineg', 'miriamclm', 'miriamlibre', 'miriammonoclm', 'nachlieliclm',
  'notokufiarabic', 'notonaskharabic', 'notosans', 'notosansarabic', 'notosansarmenian', 'notosansgeorgian', 'notosanshebrew',
  'notosanslao', 'notosanslisu', 'notoserif', 'notoserifarmenian', 'notoserifgeorgian', 'notoserifhebrew', 'notoseriflao',
  'opensymbol', 'reemkufi', 'rubik',
  // MS-core names mapped to metric-compatible bundled fonts
  'calibri', 'calibrilight', 'cambria', 'cambriamath', 'arial', 'arialnarrow', 'helvetica', 'timesnewroman', 'times', 'couriernew', 'courier',
  'symbol', 'wingdings',
]);

opfs._ensureJSZip = async function() {
  if (!window.JSZip) await opfs._loadScript('https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js');
  if (!window.JSZip) throw new Error('zip library unavailable');
  return window.JSZip;
};

// Font family name(s) from an OpenType/TrueType file's `name` table (nameID 1 =
// family, 16 = typographic family), so we can tell whether a user-supplied font
// actually covers a referenced family — regardless of how the file is named.
opfs._fontFamilyNames = function(u8) {
  try {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let base = 0;
    if (dv.getUint32(0) === 0x74746366) base = dv.getUint32(12);   // 'ttcf' → first font
    const numTables = dv.getUint16(base + 4);
    let nameOff = 0;
    for (let i = 0; i < numTables; i++) {
      const rec = base + 12 + i * 16;
      if (dv.getUint32(rec) === 0x6e616d65) { nameOff = dv.getUint32(rec + 8); break; }   // 'name'
    }
    if (!nameOff) return [];
    const count = dv.getUint16(nameOff + 2);
    const strBase = nameOff + dv.getUint16(nameOff + 4);
    const out = new Set();
    for (let i = 0; i < count; i++) {
      const r = nameOff + 6 + i * 12;
      const platform = dv.getUint16(r), nameId = dv.getUint16(r + 6);
      if (nameId !== 1 && nameId !== 4 && nameId !== 16) continue;
      const len = dv.getUint16(r + 8), o = strBase + dv.getUint16(r + 10);
      let s = '';
      if (platform === 3 || platform === 0) { for (let j = 0; j + 1 < len; j += 2) s += String.fromCharCode(dv.getUint16(o + j)); }
      else { for (let j = 0; j < len; j++) s += String.fromCharCode(dv.getUint8(o + j)); }
      s = s.replace(/\0/g, '').trim();
      if (s) out.add(s);
    }
    return [...out];
  } catch (_) { return []; }
};

// Normalized family names of every font in sandpie/fonts/ (local + cloud-only).
opfs._fontFamiliesInFolder = async function() {
  const fams = new Set();
  for (const name of await opfs._listFontFiles()) {
    try {
      // Hydrate on read: under the cloud on-demand a font may be cloud-only, so
      // readBytes alone returns nothing and the name-table parse silently fails —
      // making a present-but-dehydrated font look missing.
      const bytes = await opfs.readBytesHydrating('sandpie/fonts/' + name);
      for (const f of opfs._fontFamilyNames(bytes)) fams.add(_normFont(f));
    } catch (_) {}

  }
  fams.delete('');
  return fams;
};

// Font family names referenced by an office file (parsed from its OOXML/ODF zip).
opfs._fontsReferenced = async function(bytes, ext) {
  const JSZip = await opfs._ensureJSZip();
  const zip = await JSZip.loadAsync(bytes);
  const names = new Set();
  const scan = (xml, re) => { let m; while ((m = re.exec(xml || ''))) { const v = (m[1] || '').trim(); if (v) names.add(v); } };
  const read = async p => { const f = zip.file(p); return f ? await f.async('string') : ''; };
  ext = String(ext || '').toLowerCase();
  if (/^doc[xm]$|^dot[xm]$/.test(ext)) {
    // the fonts the text USES (runs, styles, headers/footers, the theme's Latin fonts), not
    // fontTable.xml: that lists whatever the template declared (e.g. MS Mincho for East Asian
    // text the document never has) and may lack fonts that are used
    const parts = Object.keys(zip.files).filter((p) => /^word\/(document|styles|numbering|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(p));
    for (const p of parts) scan(await zip.file(p).async('string'), /w:(?:ascii|hAnsi|cs)="([^"]+)"/g);
    const theme = Object.keys(zip.files).find((p) => /^word\/theme\/theme\d*\.xml$/.test(p));
    if (theme) scan(await zip.file(theme).async('string'), /<a:latin typeface="([^"]+)"/g);
  } else if (/^xls[xm]$|^xlt[xm]$/.test(ext)) {
    scan(await read('xl/styles.xml'), /<name\s+val="([^"]+)"/g);
  } else if (/^ppt[xm]$|^pot[xm]$/.test(ext)) {
    for (const p of Object.keys(zip.files)) {
      if (/^ppt\/(theme|slides|slideLayouts|slideMasters)\/.*\.xml$/.test(p)) scan(await zip.file(p).async('string'), /typeface="([^"]+)"/g);
    }
  } else {
    for (const p of ['styles.xml', 'content.xml']) {
      const x = await read(p);
      scan(x, /style:font-name="([^"]+)"/g);
      scan(x, /svg:font-family="([^"]+)"/g);
    }
  }
  const out = [];
  for (let n of names) { n = n.replace(/^['"]+|['"]+$/g, '').trim(); if (n && !/^\+(mj|mn)-/.test(n)) out.push(n); }
  return out;
};

// Referenced fonts that LibreOffice can't match (not bundled, not a mapped MS-core
// font, not supplied in sandpie/fonts/). [] means "safe to convert as-is". Parse
// failures return [] — never block a conversion on our own inability to read fonts.
opfs._missingFonts = async function(bytes, ext) {
  let referenced;
  try { referenced = await opfs._fontsReferenced(new Uint8Array(bytes), ext); } catch (_) { return []; }
  if (!referenced.length) return [];
  const userFams = await opfs._fontFamiliesInFolder();
  const seen = new Set(), missing = [];
  for (const name of referenced) {
    const n = _normFont(name);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    if (_LO_KNOWN_FONTS.has(n)) continue;
    let covered = userFams.has(n);
    // prefix fallback removed - exact match only
    if (!userFams.has(n)) missing.push(name);
  }
  return missing;
};

// Ensure sandpie/fonts/ exists (with a short README) so the user has somewhere to
// drop the fonts we ask for, and it shows up in the Files sidebar.
opfs._ensureFontsFolder = async function() {
  try {
    await opfs.mkdir('sandpie/fonts');
    if (!(await opfs.exists('sandpie/fonts/README.txt'))) {
      await opfs.write('sandpie/fonts/README.txt',
        'Drop .ttf / .otf font files here.\n\nThe in-app document converter (docx / xlsx / pptx → PDF) loads these so files\n' +
        'render with their intended fonts instead of substitutes. After adding a font,\nclick "Retry" in the converter.\n');
    }
    try { opfs.refreshFileList && opfs.refreshFileList(); } catch (_) {}
    try { if (window.Sandpie && Sandpie.events) Sandpie.events.emit('file:changed', 'sandpie/fonts/README.txt'); } catch (_) {}
  } catch (_) {}
};

// A note about a document's fonts, shown ABOVE it (never instead of it): the fonts that
// could not be found on this device, in sandpie/fonts or on Google Fonts and are rendered
// with a similar one (modules/libreoffice.js fontsFor). It offers to use this device's fonts
// (Local Font Access asks the user once) and points at sandpie/fonts. retry() renders again.
// Inserted before `before` when given (the live editor), else at the top of `container`.
opfs._fontBanner = async function(container, info, retry, before) {
  const missing = (info && info.missing) || [];
  if (!missing.length || !container) return null;
  const T = (x) => (window.SandpieLanguage && SandpieLanguage.t) ? SandpieLanguage.t(x) : x;
  const bar = document.createElement('div');
  bar.className = 'fv-font-banner';
  bar.style.cssText = 'flex:none;display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;padding:6px 10px;font:12px/1.4 system-ui,sans-serif;background:var(--sp-panel,#1e1f22);color:var(--sp-text-dim,#a1a1a6);border-bottom:1px solid var(--sp-border,#3a3b3f);';
  const msg = document.createElement('span');
  msg.style.cssText = 'flex:1;min-width:12em;';
  msg.textContent = '⚠ ' + T(missing.length > 1 ? 'These fonts are not available here' : 'This font is not available here') + ': ' + missing.join(', ') + ' — ' + T('shown with a similar font. Add their .ttf/.otf files to sandpie/fonts to use them.');
  bar.appendChild(msg);
  const btn = (label, fn) => { const b = document.createElement('button'); b.className = 'fv-hbtn-text'; b.textContent = T(label); b.onclick = fn; bar.appendChild(b); return b; };
  const LF = window.SandpieLibreOffice && SandpieLibreOffice.fonts;
  if (LF && retry && (await LF.deviceState()) === 'prompt') {
    btn("Use this device's fonts", async () => { try { await LF.allowDevice(); } catch (_) {} if ((await LF.deviceState()) === 'granted') retry(); });
  }
  if (window.SandpieSettings && SandpieSettings.open) btn('Fonts…', () => SandpieSettings.open('fonts'));
  const x = btn('✕', () => bar.remove()); x.title = T('Dismiss');
  try { await opfs._ensureFontsFolder(); } catch (_) {}
  if (before && before.parentNode === container) container.insertBefore(bar, before); else container.prepend(bar);
  return bar;
};

// Try to render an office file faithfully by converting it to PDF in the engine
// and showing that PDF inline (reuses the same <iframe> display as native PDFs).
// Returns true on success, false to signal the caller to fall back to its
// lightweight viewer. `body` already shows a spinner and the panel is mounted.
opfs._renderOfficePdf = async function(file, ext, name, body, panel) {
  // Our LibreOffice build (modules/libreoffice.js); it needs no cross-origin isolation, only
  // WebAssembly JSPI (without it the caller falls back to its lightweight viewer).
  const lo = window.SandpieLibreOffice && SandpieLibreOffice.available() ? SandpieLibreOffice : null;
  if (!lo) return false;
  try {
    body.innerHTML = '<div class="sp-loading">Loading<div class="sp-bar"></div></div>';
    const bytes = await file.arrayBuffer();
    // fonts the document needs are found and installed by the engine call; the ones that
    // could not be found get a banner above the render (every conversion is a fresh engine,
    // so a retry after adding fonts just runs it again)
    const { pdf, fonts } = await lo.convertPdf(bytes, ext);
    const banner = () => opfs._fontBanner(body, fonts, () => opfs._renderOfficePdf(file, ext, name, body, panel));
    try {
      await opfs._renderPdfInto(pdf, body);
      await banner();
    } catch (_e) {
      const url = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
      if (panel) panel.dataset.blobUrl = url;
      body.innerHTML = '';
      const f = document.createElement('iframe');
      f.setAttribute('data-chrome', '');
      f.src = url;
      f.style.cssText = 'width:100%;height:70vh;border:0;background:#fff';
      body.appendChild(f);
      await banner();
    }
    return true;
  } catch (e) {
    console.warn('[opfs] faithful office render failed, falling back:', e && e.message || e);
    return false;
  }
};

opfs.up = function() {
  const $ = id => document.getElementById(id);
  const cur = ($('opfsPath').value || '').trim() || '/';
  if (cur === '/' || cur === '') return;
  $('opfsPath').value = cur.replace(/\/[^/]+\/?$/, '') || '/';
  if (typeof refreshFileList === 'function') refreshFileList();
};

opfs.createFolder = async function() {
  const $ = id => document.getElementById(id);
  const name = await sandpiePrompt('Folder name:');
  if (!name || !name.trim()) return;
  const clean = name.trim().replace(/[\\/:*?"<>|]/g, '_');
  if (!clean) return;
  const path = opfs.currentPath();
  const fullPath = window.opfsJoin(path, clean);
  try {
    await opfs.mkdir(fullPath);
    if (typeof Sandpie !== 'undefined') Sandpie.events.emit('file:changed', fullPath);
    if (typeof refreshFileList === 'function') await refreshFileList();
  } catch (e) {
    console.warn('mkdir failed:', fullPath, e);
    alert(_ctxT('Could not create folder: {x}', { x: e.message }));
  }
};

opfs.createFile = async function() {
  const $ = id => document.getElementById(id);
  const name = await sandpiePrompt('File name:');
  if (!name || !name.trim()) return;
  const clean = name.trim().replace(/[\\/:*?"<>|]/g, '_');
  if (!clean) return;
  const path = opfs.currentPath();
  const fullPath = window.opfsJoin(path, clean);
  try {
    await opfs.write(fullPath, '');
    if (typeof Sandpie !== 'undefined') Sandpie.events.emit('file:changed', fullPath);
    if (typeof refreshFileList === 'function') await refreshFileList();
  } catch (e) {
    console.warn('create file failed:', fullPath, e);
    alert(_ctxT('Could not create file: {x}', { x: e.message }));
  }
};

// Rename a file or folder. OPFS has no native rename, so this is copy-to-new +
// remove-old, driven through the same file:changed / file:deleted events the rest
// of the app uses (so the cloud sync uploads the new path and deletes the old). Pins
// pointing at a moved path are rewritten, and an open viewer follows the rename.
opfs.renameEntry = async function(fullKey, kind) {
  if (!fullKey) return;
  const base = fullKey.includes('/') ? fullKey.slice(0, fullKey.lastIndexOf('/')) : '';
  const cur = fullKey.split('/').pop();
  const input = await sandpiePrompt('Rename ' + (kind === 'folder' ? 'folder' : 'file') + ':', cur);
  if (input === null) return;                                  // cancelled
  const clean = input.trim().replace(/[\\/:*?"<>|]/g, '_');
  if (!clean || clean === cur) return;
  const newPath = base ? base + '/' + clean : clean;
  const movePin = (from, to) => { if (window.SandpiePins && SandpiePins.isPinned(from)) { SandpiePins.remove(from); SandpiePins.add(to); } };
  try {
    if (kind === 'folder') {
      const files = await opfs.list(fullKey);                  // recursive descendant file paths
      if (!files.length) { await opfs.mkdir(newPath); }
      for (const f of files) {
        const rel = f.slice(fullKey.length).replace(/^\/+/, '');
        const dest = rel ? newPath + '/' + rel : newPath;
        await opfs.write(dest, new Blob([await opfs.readBytes(f)]));
        if (window.Sandpie) Sandpie.events.emit('file:changed', dest);
        movePin(f, dest);
        if (window._openFilePath === f && opfs.openFile) { opfs.closeFile && opfs.closeFile(); opfs.openFile(dest, dest.split('/').pop()); }
      }
      await opfs.remove(fullKey);
      if (window.Sandpie) Sandpie.events.emit('file:deleted', fullKey);
    } else {
      // Guard against clobbering an existing file at the target name.
      let exists = false; try { await opfs.readBytes(newPath); exists = true; } catch (_) {}
      if (exists) { alert(_ctxT('A file named "{x}" already exists here.', { x: clean })); return; }
      await opfs.write(newPath, new Blob([await opfs.readBytes(fullKey)]));
      await opfs.remove(fullKey);
      if (window.Sandpie) { Sandpie.events.emit('file:changed', newPath); Sandpie.events.emit('file:deleted', fullKey); }
      movePin(fullKey, newPath);
      if (window._openFilePath === fullKey && opfs.openFile) { opfs.closeFile && opfs.closeFile(); opfs.openFile(newPath, clean); }
    }
    await opfs.refreshFileList();
  } catch (e) { console.warn('rename failed:', fullKey, '→', newPath, e); alert(_ctxT('Could not rename: {x}', { x: (e && e.message || e) })); }
};

// Announce a freshly uploaded/written OPFS file so it (a) shows up in the file
// sidebar and (b) is synced into the run_python (Pyodide) MEMFS mount at /files
// — so the model can read it the moment it replies. Every upload entry point
// (attach button, drag-and-drop, programmatic writes) routes through here. The
// SW only live-syncs once Pyodide has booted; before that the file is already in
// OPFS and gets picked up when the /files mount populates. The sidebar refresh
// Serve an OPFS file as a blob URL — replaces the /opfs/ SW fetch intercept.
// HTML files get the postMessage resize script injected so artifact iframes
// auto-size. Call URL.revokeObjectURL() on the returned URL when done.
// Page-side hydration for a dehydrated (cloud-only) file: pull its bytes down via
// the sync provider if they aren't local yet. No-op (returns false) when already
// local or no provider. Reusable — openFile/artifacts/toUrl all need it.
opfs.hydrate = async function(path) {
  const clean = String(path).replace(/^\/+/, '');
  const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
  if (sp && sp.hydrate) { try { return await sp.hydrate(clean); } catch (_) {} }
  return false;
};

// ── located paths: files of a conversation folder OUTSIDE the workspace ──────
// "pc:<deviceId>:<absolute path>" (a folder on a PC, desktop app) and
// "cloud:<home|team>:<absolute cloud path>" (a Dropbox folder). The Files dock keeps
// them in the conversation's touched-files list next to workspace paths; the reads
// below fetch their bytes from where they live, so cards, thumbnails, "open in new
// tab" and the viewer work unchanged. A PC file of another computer (or a cloud file
// while the cloud is disconnected) is listed but cannot be opened: unavailable().
opfs.located = (() => {
  const PC = /^pc:(d[0-9a-z]{4,16}):(.+)$/, CLOUD = /^cloud:(home|team):(\/.+)$/;
  const cache = new Map(), TTL = 60000;
  const devId = () => { try { return (window.SandpieFolders && SandpieFolders.deviceId) ? SandpieFolders.deviceId() : ''; } catch (_) { return ''; } };
  // This computer, under its current id or an older one (folders.js isMine).
  const mine = (id) => { try { return (window.SandpieFolders && SandpieFolders.isMine) ? SandpieFolders.isMine(id) : id === devId(); } catch (_) { return id === devId(); } };
  const base = (a) => String(a).replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  function parse(p) {
    const str = normalize(p);   // the worker's "pc:<abs>" (no computer id) is this computer's
    let m = CLOUD.exec(str); if (m) return { kind: 'cloud', team: m[1] === 'team', abs: m[2], name: base(m[2]) };
    m = PC.exec(str); if (m) return { kind: 'pc', device: m[1], abs: m[2], name: base(m[2]) };
    return null;
  }
  const is = (p) => /^(pc|cloud):/.test(String(p || ''));
  // The worker reports "pc:<abs>"; the list keeps which computer it is on.
  function normalize(p) { const str = String(p || ''); return /^pc:/.test(str) && !PC.test(str) ? 'pc:' + devId() + ':' + str.slice(3) : str; }
  function pcRoot(abs) {
    const d = (window.SandpieDesktop && SandpieDesktop.available && SandpieDesktop.available()) ? SandpieDesktop : null;
    if (!d) return null;
    const a = String(abs).toLowerCase().replace(/\\/g, '/');
    const under = (r) => { const x = String(r).toLowerCase().replace(/\\/g, '/').replace(/\/+$/, ''); return a === x || a.startsWith(x + '/'); };
    const hit = d.roots().find(under);
    if (hit) return hit;
    // A file in the Dropbox app's local copy (a chat whose workspace or Dropbox folder
    // works there, folders.js): its own folder, which bytes() registers with the bridge.
    const db = ((d.info && d.info()) || {}).dropbox || {};
    if ([db.home, db.team].some((b) => b && under(b))) return String(abs).replace(/[\\/][^\\/]*$/, '');
    return null;
  }
  const cloudP = () => { try { const sp = Sandpie.syncProvider && Sandpie.syncProvider(); return sp && sp.isConnected && sp.isConnected() && sp.cloudDownload ? sp : null; } catch (_) { return null; } };
  function deviceName(id) {
    try { const e = (window.SandpieFolders && SandpieFolders.registry ? SandpieFolders.registry() : []).find((x) => x.device && x.device.id === id); if (e) return e.device.name; } catch (_) {}
    return 'another computer';
  }
  // '' when this device can open it, else why not.
  const desk = () => !!(window.SandpieDesktop && SandpieDesktop.available && SandpieDesktop.available());
  function unavailable(p) {
    const l = parse(p); if (!l) return '';
    if (l.kind === 'cloud') return cloudP() ? '' : Sandpie.cloudName('Dropbox') + ' is not connected';
    if (!mine(l.device)) return 'on ' + deviceName(l.device);
    return pcRoot(l.abs) || desk() ? '' : 'only readable in the sandpie desktop app';
  }
  // Reading is allowed anywhere on this PC (the bridge's read-anywhere) as long as the call
  // names a folder the bridge knows: the file's own folder when it is in one (a picked
  // folder, or a local Dropbox copy, registered here), else the open chat's PC folder,
  // else any picked folder. → that root, or null.
  // convId: the chat reading it (its PC folder is one of the roots tried); none = skip that.
  async function readRoot(abs, convId) {
    if (!desk()) return null;
    const sd = window.sandpieDesktop, d = SandpieDesktop;
    const known = async (r) => { if (!r) return null; if (d.approved(r)) return d.approved(r); if (!sd.dropbox) return null; try { return await sd.dropbox.folder(r); } catch (_) { return null; } };
    let root = await known(pcRoot(abs));
    if (root) return root;
    try {
      const conv = convId || null;   // the reading chat, never the focused one
      const f = conv && window.SandpieFolders && SandpieFolders.runFolder ? SandpieFolders.runFolder(conv) : null;
      if (f && f.kind === 'pc') root = await known(f.path);
    } catch (_) {}
    return root || d.roots()[0] || null;
  }
  // A walios run that holds this folder's session (conversations.js 'pc-session'): its writes
  // are still in the folder's view, so reads go through the session (look, page, screenshot).
  // Keyed by folder + chat: only the reading chat's own run, never another chat's (audit W3).
  const liveSession = (root, convId) => { try { const id = convId && window.__pcSessions && window.__pcSessions.get(String(root || '').replace(/[\\/]+$/, '').toLowerCase() + '|' + convId); return id ? { session: id } : {}; } catch (_) { return {}; } };
  // Does this chat have a run in progress? Its reads then skip the shared cache both ways: it
  // must see its own unwritten files, and its run's bytes must not be served to other chats.
  const hasLive = (convId) => { try { if (!convId || !window.__pcSessions) return false; for (const k of window.__pcSessions.keys()) if (k.endsWith('|' + convId)) return true; } catch (_) {} return false; };
  // Does the file exist (and can this device read it)? Never throws.
  async function exists(p, convId) {
    const l = parse(p); if (!l || unavailable(p)) return false;
    try {
      if (l.kind === 'cloud') { const sp = cloudP(); const st = sp && sp.cloudStat ? await sp.cloudStat(l.abs, { team: l.team }) : null; return !!(st && st.kind === 'file'); }
      const root = await readRoot(l.abs, convId); if (!root) return false;
      const st = await window.sandpieDesktop.fs.stat(l.abs, Object.assign({ root, anywhere: true }, liveSession(root, convId)));
      return !!(st && st.type === 'file');
    } catch (_) { return false; }
  }
  async function bytes(p, convId) {
    const live = hasLive(convId);
    const hit = live ? null : cache.get(p);
    if (hit && Date.now() - hit.t < TTL) return hit.b;
    const l = parse(p); if (!l) throw new Error('not a located path: ' + p);
    // info() is asynchronous: early replay must not mistake 'not ready' for 'no desktop'.
    if (l.kind === 'pc' && mine(l.device) && window.SandpieDesktop && !desk() && SandpieDesktop.ready) await SandpieDesktop.ready;
    const why = unavailable(p); if (why) throw new Error(l.name + (/^on /.test(why) ? ' is ' : ': ') + why);
    let b;
    if (l.kind === 'cloud') b = await cloudP().cloudDownload(l.abs, { team: l.team });
    else {
      const root = await readRoot(l.abs, convId);
      if (!root) throw new Error(l.name + ': no folder on this PC to read it through (choose one with the folder button)');
      const b64 = await window.sandpieDesktop.fs.read(l.abs, Object.assign({ root, anywhere: true, encoding: 'base64' }, liveSession(root, convId)));
      const bin = atob(String(b64 || '')); b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
    }
    b = b instanceof Uint8Array ? b : new Uint8Array(b);
    if (!live) { cache.set(p, { t: Date.now(), b }); if (cache.size > 200) cache.delete(cache.keys().next().value); }
    return b;
  }
  // Write a located file back where it lives (the live LibreOffice editor's Save). A PC file
  // must be inside a folder the bridge approved.
  async function write(p, data) {
    const l = parse(p); if (!l) throw new Error('not a located path: ' + p);
    const why = unavailable(p); if (why) throw new Error(l.name + (/^on /.test(why) ? ' is ' : ': ') + why);
    const b = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (l.kind === 'cloud') await cloudP().cloudUpload(l.abs, b, { team: l.team });
    else {
      const root = pcRoot(l.abs);
      if (!root) throw new Error(l.name + ' is not in a folder sandpie may write to');
      let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
      await window.sandpieDesktop.fs.write(l.abs, btoa(bin), { root, encoding: 'base64', tool: 'edit', label: l.name });
    }
    invalidate(p);
  }
  const invalidate = (p) => { cache.delete(p); };
  const where = (p) => { const l = parse(p); return !l ? '' : l.kind === 'cloud' ? Sandpie.cloudName('Dropbox') + ': ' + l.abs : l.abs; };
  return { parse, is, normalize, unavailable, exists, bytes, write, invalidate, where, deviceName };
})();

// A located file's URL under sw.js's /located/ route (see there): siblings resolve by
// relative path, which a blob: URL can't do. Only while the SW controls the page.
// convId (optional): the chat opening it, as /located/c/<chat>/… (its reads go through that
// chat's own walios run, never another chat's; sw.js). Relative siblings keep the prefix.
opfs.locatedUrl = function(p, convId) {
  const l = opfs.located.parse(p);
  if (!l || !opfs.filesUrlReady()) return null;
  const segs = l.abs.split(/[\\/]+/).filter(Boolean).map(encodeURIComponent).join('/');
  const base = convId ? '/located/c/' + encodeURIComponent(String(convId)) + '/' : '/located/';
  if (l.kind === 'pc') { const m = /^pc:(d[0-9a-z]{4,16}):/.exec(p); return m ? base + 'pc/' + m[1] + '/' + segs : null; }
  return base + 'cloud/' + (l.team ? 'team' : 'home') + '/' + segs;
};
// The page side of /located/: read the bytes (desktop bridge / Dropbox) and hand them
// back on the SW's port. Documents are read fresh (the cache is 60 s).
if (typeof navigator !== 'undefined' && navigator.serviceWorker && typeof window !== 'undefined') {
  navigator.serviceWorker.addEventListener('message', (ev) => {
    const d = ev.data; const port = ev.ports && ev.ports[0];
    if (!d || d.type !== 'sw-located' || !port) return;
    (async () => {
      try {
        if (!opfs.located.is(d.key)) throw new Error('not located');
        if (d.fresh) opfs.located.invalidate(d.key);
        const b = await opfs.located.bytes(d.key, d.conv || undefined);
        const buf = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
        port.postMessage({ ok: true, buf }, [buf]);
      } catch (e) { try { port.postMessage({ ok: false, error: String((e && e.message) || e) }); } catch (_) {} }
    })();
  });
}

// Read bytes, hydrating first if the file is missing or a 0-byte cloud placeholder.
opfs.readBytesHydrating = async function(path, conv) {
  const clean = String(path).replace(/^\/+/, '');
  if (opfs.located.is(clean)) return opfs.located.bytes(clean, conv);   // a PC / cloud folder's file (conv: the reading chat)
  let bytes = null;
  try { bytes = await this.readBytes(clean); } catch (_) {}
  if (bytes == null || bytes.length === 0) {
    const ok = await opfs.hydrate(clean);
    if (ok || bytes == null) { try { bytes = await this.readBytes(clean); } catch (_) {} }
  }
  if (bytes == null) throw new Error('file not found: ' + clean);
  return bytes;
};

// ── clean, shareable URLs for OPFS files ────────────────────────────────────
// sw.js serves /files/<path> straight out of OPFS (hydrating a cloud-only file
// via a page round-trip), so anything we'd otherwise hand out as an opaque
// blob: URL can be a real https://<host>/files/sandpie/artifacts/x.html instead:
// readable, copy-pasteable, reloadable, and — being a real same-origin URL —
// able to resolve its own sibling assets (../img/foo.png) through the SW too.
// Each segment is encoded; sw.js decodeURIComponent-s them back.
opfs.filesUrl = function(path) {
  return '/files/' + String(path).split('/').filter(Boolean).map(encodeURIComponent).join('/');
};

// Only usable while sw.js is actually CONTROLLING this page — with no controller
// a /files/ URL goes to the server, which knows nothing about OPFS and 404s. So
// every caller keeps the blob: path as a fallback (first load before the SW
// activates, a hard-reloaded page, an insecure context, SW registration failed).
opfs.filesUrlReady = function() {
  try { return !!(navigator.serviceWorker && navigator.serviceWorker.controller); }
  catch (_) { return false; }
};

// Open an OPFS file in a new tab: the clean /files/ URL when the SW can serve
// it, otherwise a blob: URL from the bytes. opts.blobUrl() overrides how the
// fallback URL is built (used by the viewer, which serves unsaved edits).
opfs.openInNewTab = async function(path, opts = {}) {
  const clean = String(path).replace(/^\/+/, '');
  if (opfs.filesUrlReady()) {
    const url = opfs.located.is(clean) ? opfs.locatedUrl(clean) : opfs.filesUrl(clean);
    if (url) { window.open(url, '_blank'); return true; }
  }
  const url = opts.blobUrl ? await opts.blobUrl() : await opfs.toUrl(clean);
  window.open(url, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return false;
};

// A blob: document has no folder, and the service worker does not serve it (blob frames
// are not controlled), so its relative <img src="pic.png">, scripts and stylesheets
// resolved nowhere: screenshots said "could not be inlined" and artifact frames showed
// broken images, in every place a chat works. They are embedded as data: URIs, read
// where the page itself lives (workspace, PC folder or Dropbox folder: readBytesHydrating).
// CSS url() inside a stylesheet is not followed.
const INLINE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf' };
const INLINE_MAX = 25 * 1024 * 1024;
opfs.inlineRelativeAssets = async function(html, docPath) {
  // docPath = a workspace path, "pc:[<device>:]C:\dir\page.html" or "cloud:<ns>:/dir/page.html":
  // keep its root part, resolve the reference against the rest like a URL ("../x" included).
  const m = /^(pc:(?:d[0-9a-z]{4,16}:)?[A-Za-z]:[\\/]|cloud:(?:home|team):\/)?(.*)$/.exec(String(docPath));
  const root = m[1] || '', sep = /^pc:/.test(root) ? '\\' : '/';
  const resolve = (ref) => {
    const p = decodeURIComponent(new URL(ref, 'http://x/' + m[2].replace(/\\/g, '/')).pathname).replace(/^\/+/, '');
    return p ? root + p.split('/').join(sep) : null;
  };
  const relative = (u) => u && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(u) && !/^\s*$/.test(u);
  const refs = new Set();
  const rx = /<(?:img|script|source|video|audio|link|input|embed)\b[^>]*?\s(?:src|href)\s*=\s*(["'])([^"']+)\1/gi;
  for (const m of html.matchAll(rx)) if (relative(m[2])) refs.add(m[2]);
  if (!refs.size) return html;
  const map = new Map();
  await Promise.all([...refs].map(async (ref) => {
    const clean = ref.split(/[?#]/)[0];
    let target = null; try { target = resolve(clean); } catch (_) {}
    if (!target) return;
    try {
      const b = await opfs.readBytesHydrating(target);
      if (!b || b.length > INLINE_MAX) return;
      const ext = (clean.split('.').pop() || '').toLowerCase();
      let bin = ''; const CH = 0x8000;
      for (let i = 0; i < b.length; i += CH) bin += String.fromCharCode.apply(null, b.subarray(i, i + CH));
      map.set(ref, 'data:' + (INLINE_MIME[ext] || 'application/octet-stream') + ';base64,' + btoa(bin));
    } catch (_) { /* missing: the page shows it broken, as it is */ }
  }));
  if (!map.size) return html;
  return html.replace(rx, (m, q, u) => map.has(u) ? m.replace(q + u + q, q + map.get(u) + q) : m);
};

// o.conv: the chat reading (located files: through that chat's own walios run only).
opfs.toUrl = async function(path, o) {
  const clean = String(path).replace(/^\/+/, '');
  const ext = (clean.split('.').pop() || '').toLowerCase();
  const mimeMap = {
    html:'text/html', htm:'text/html', svg:'image/svg+xml',
    png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg',
    gif:'image/gif', webp:'image/webp', csv:'text/csv',
    json:'application/json', txt:'text/plain',
  };
  const mime = mimeMap[ext] || 'application/octet-stream';
  // Hydrate a cloud-only artifact on demand — a just-shown or reloaded artifact
  // may not be local yet; without this the render fails with "file not found".
  const bytes = await this.readBytesHydrating(clean, o && o.conv);
  if (ext === 'html' || ext === 'htm') {
    let text = new TextDecoder().decode(bytes);
    // Console capture bootstrap — must run BEFORE the artifact's own scripts so
    // load-time console calls / errors are caught too. Buffers into
    // window.__sandpieConsole (read by the html_console tool via the page).
    const cap = `<script>(function(){` +
      `if(window.__sandpieConsole)return;` +
      `var __b=[],__cap=200;` +
      `function __p(lvl,args){var parts=[];for(var i=0;i<args.length;i++){var a=args[i],s;` +
      `try{if(typeof a==='string')s=a;else if(a&&a.message&&a.stack)s=a.message;else s=JSON.stringify(a);}catch(_){s=String(a);}parts.push(s);}` +
      `var line=lvl+': '+parts.join(' ');if(__b.length>=__cap)__b.shift();__b.push(line);}` +
      `['log','info','warn','error','debug'].forEach(function(m){var o=console[m]&&console[m].bind(console);` +
      `console[m]=function(){__p(m.toUpperCase(),arguments);if(o)o.apply(null,arguments);};});` +
      `window.addEventListener('error',function(e){__p('ERROR',[(e.message||'')+(e.filename?(' @ '+e.filename.split('/').pop()+(e.lineno?(':'+e.lineno):'')):'')]);},true);` +
      `window.addEventListener('unhandledrejection',function(e){var r=e.reason;__p('UNHANDLED',[(r&&r.message)||String(r)]);});` +
      `window.__sandpieConsole=__b;` +
      `})();<\/script>`;
    const script = `<script>(function(){` +
      `function report(){var h=Math.max(document.body?document.body.scrollHeight:0,` +
      `document.documentElement?document.documentElement.scrollHeight:0,100);` +
      `parent.postMessage({type:'sandpie-artifact-resize',h:h},'*');}` +
      `var ro=new ResizeObserver(function(){requestAnimationFrame(report);});` +
      `if(document.body)ro.observe(document.body);` +
      `if(document.documentElement)ro.observe(document.documentElement);` +
      `window.addEventListener('load',report);` +
      `setTimeout(report,50);setTimeout(report,300);` +
      `})();<\/script>`;
    // Screenshot bootstrap (screenshot.js). The HEAD half patches getContext to
    // force preserveDrawingBuffer and MUST land before the artifact's own scripts,
    // or WebGL artifacts rasterize blank. The BODY half answers capture requests.
    const shotHead = (window.SandpieScreenshot && window.SandpieScreenshot.HEAD_BOOTSTRAP) || '';
    const shotBody = (window.SandpieScreenshot && window.SandpieScreenshot.BODY_BOOTSTRAP) || '';

    // console capture FIRST (before any artifact script), resize LAST (needs layout).
    // Function replacers, not string ones — a literal $& / $1 anywhere in an
    // injected script would otherwise be eaten as a replacement pattern.
    text = await opfs.inlineRelativeAssets(text, clean);
    const head = cap + shotHead;
    const tail = script + shotBody;
    if (/<head[^>]*>/i.test(text)) text = text.replace(/<head([^>]*)>/i, (m, attrs) => '<head' + attrs + '>' + head);
    else text = head + text;
    if (/<\/body>/i.test(text)) text = text.replace(/<\/body>/i, () => tail + '</body>');
    else text += tail;
    return URL.createObjectURL(new Blob([text], { type: 'text/html' }));
  }
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
};

// is debounced so a multi-file drop refreshes the list just once.
let _notifyRefreshT = null;
opfs.notifyUpload = function(path) {
  try { if (typeof Sandpie !== 'undefined') Sandpie.events.emit('file:changed', path); } catch (_) {}
  try {
    if (window._sandpieWorker) window._sandpieWorker.postMessage({ type: 'opfs-changed', paths: [path] });
  } catch (_) {}
  clearTimeout(_notifyRefreshT);
  _notifyRefreshT = setTimeout(() => { try { opfs.refreshFileList(); } catch (_) {} }, 60);
};

// Pick a non-colliding path under dir/ so an upload never clobbers an existing
// file of the same name (foo.txt → foo-2.txt → …).
opfs.uniquePath = async function(dir, name) {
  const safe = String(name).replace(/[\\/:*?"<>|]/g, '_') || 'file';
  const first = window.opfsJoin(dir, safe);
  if (!(await opfs.exists(first))) return first;
  const dot = safe.lastIndexOf('.');
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : '';
  for (let i = 2; i < 1000; i++) {
    const p = window.opfsJoin(dir, `${stem}-${i}${ext}`);
    if (!(await opfs.exists(p))) return p;
  }
  return window.opfsJoin(dir, `${stem}-${Date.now()}${ext}`);
};

// Open the OS file picker and upload the chosen file(s) straight into an OPFS
// folder (the file browser's "Upload files" action). Unlike the composer attach
// / drag-drop, this is a pure workspace upload — files land in dirPath, show in
// the sidebar, and sync into the run_python /files mount, without touching the
// message composer. A single reused hidden input avoids leaking nodes on cancel.
let _uploadInput = null;
opfs.promptUpload = function(dirPath) {
  if (!_uploadInput) {
    _uploadInput = document.createElement('input');
    _uploadInput.type = 'file';
    _uploadInput.multiple = true;
    _uploadInput.style.display = 'none';
    document.body.appendChild(_uploadInput);
  }
  _uploadInput.onchange = async () => {
    const files = Array.from(_uploadInput.files || []);
    _uploadInput.value = '';
    for (const f of files) {
      try {
        const dest = await opfs.uniquePath(dirPath, f.name);
        await opfs.write(dest, f);
        opfs.notifyUpload(dest);   // sidebar + run_python /files mount
      } catch (e) { console.warn('[sandpie] upload failed:', f.name, e); }
    }
  };
  _uploadInput.click();
};

opfs.uploadEntry = async function(entry, dirPath) {
  if (entry.isFile) {
    const file = await new Promise(r => entry.file(r));
    const destPath = window.opfsJoin(dirPath, entry.name);
    await opfs.write(destPath, file);
    opfs.notifyUpload(destPath);
  } else if (entry.isDirectory) {
    const sub = window.opfsJoin(dirPath, entry.name);
    await opfs.mkdir(sub);
    const batch = [];
    const reader = entry.createReader();
    while (true) {
      const entries = await new Promise(r => reader.readEntries(r));
      if (!entries.length) break;
      batch.push(...entries);
    }
    for (const child of batch) await opfs.uploadEntry(child, sub);
  }
};

// File-list sort mode (the right-click "Sort by" section). Folders always group
// first and sort by name; files sort by this mode. Persisted in localStorage.
const FILE_SORT_KEY = 'sandpie-files-sort';
// View mode for the files explorer modal: 'list' (rows) or 'grid' (icon tiles).
const FILE_VIEW_KEY = 'sandpie-files-view';
function fileViewMode() { return localStorage.getItem(FILE_VIEW_KEY) === 'grid' ? 'grid' : 'list'; }
function setFileViewMode(m) { localStorage.setItem(FILE_VIEW_KEY, m === 'grid' ? 'grid' : 'list'); opfs.refreshFileList(); }
function fileSortMode() { const m = localStorage.getItem(FILE_SORT_KEY); return (m === 'size' || m === 'mtime') ? m : 'name'; }
function setFileSortMode(m) { localStorage.setItem(FILE_SORT_KEY, (m === 'size' || m === 'mtime') ? m : 'name'); opfs.refreshFileList(); }

// ---- File-list multi-select (ported from the conversations list) -----------
// shift = range select, ctrl/cmd = toggle, plain click opens (or keeps the
// selection when it lands on a selected row). Right-clicking a row outside the
// selection collapses the selection to that row; right-clicking a selected row
// with 2+ selected shows the bulk menu (only multi-file actions).
const _selFiles = new Set();
let _selFilesAnchor = -1;
function _selFileRows() {
  const ul = document.getElementById('fileList');
  const out = [];
  if (ul) for (const li of ul.querySelectorAll('li[data-fkey]')) out.push(li.dataset.fkey);
  return out;
}
function _selFilesHighlight() {
  const ul = document.getElementById('fileList');
  if (ul) for (const li of ul.querySelectorAll('li[data-fkey]'))
    li.classList.toggle('selected', _selFiles.has(li.dataset.fkey));
}
function _selFilesClear() { _selFiles.clear(); _selFilesAnchor = -1; _selFilesHighlight(); }
function _selFilesRangeTo(i, j) {
  const rows = _selFileRows();
  const lo = Math.min(i, j), hi = Math.max(i, j);
  for (let k = lo; k <= hi; k++) if (rows[k]) _selFiles.add(rows[k]);
  _selFilesAnchor = hi;
  _selFilesHighlight();
}
// Bulk delete: same semantics as the single-file delete (drop local copy if any,
// ALWAYS emit file:deleted for the cloud handshake, forget from sync state).
opfs.bulkDeleteFiles = async function(keys) {
  for (const fullKey of keys) {
    try { await opfs.remove(fullKey); } catch (_) {}
    try { if (window.Sandpie) Sandpie.events.emit('file:deleted', fullKey); } catch (_) {}
    try { const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null; if (sp && sp.forget) sp.forget(fullKey); } catch (_) {}
  }
  _selFilesClear();
  await opfs.refreshFileList();
};
// Bulk download: one file per key (folders are skipped by the caller).
opfs.bulkDownloadFiles = async function(keys) {
  for (const fullKey of keys) {
    try {
      let bytes;
      try { bytes = await opfs.readBytes(fullKey); }
      catch (e) {
        if (e.name !== 'NotFoundError') throw e;
        const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
        if (sp && sp.hydrate) await sp.hydrate(fullKey);
        bytes = await opfs.readBytes(fullKey);
      }
      const name = fullKey.split('/').pop();
      const ext = (name.split('.').pop() || '').toLowerCase();
      const mime = ({html:'text/html', htm:'text/html', svg:'image/svg+xml',
        png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif',
        webp:'image/webp', csv:'text/csv', json:'application/json',
        txt:'text/plain'})[ext] || 'application/octet-stream';
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      const a = document.createElement('a');
      a.href = url; a.download = name; a.style.display = 'none';
      document.body.appendChild(a); a.click();
      requestAnimationFrame(() => { a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); });
    } catch (e) { console.error('[opfs] bulk download failed:', fullKey, e); }
  }
};
opfs.bulkCopyPaths = function(keys) {
  try { navigator.clipboard.writeText(keys.join('\n')).catch(() => {}); } catch (_) {}
};

opfs.refreshFileList = async function() {
  // While the search-native timeline is visible, refreshes update that inventory
  // instead of drawing the hidden classic list. Folder actions still use the
  // original renderer below as soon as the user switches back to Classic.
  if (window.SandpieFilesModal && SandpieFilesModal.isTimeline && SandpieFilesModal.isTimeline()) {
    return SandpieFilesModal.refreshTimeline();
  }
  const ul = document.getElementById('fileList');
  // Redrawing the file browser is meaningless without one. /walios/ loads opfs.js to
  // run the sync engine, and the sync provider calls this after its migrations and after a
  // sync; it used to throw there and abort the caller mid-way.
  if (!ul) return;
  const path = opfs.currentPath();
  const frag = document.createDocumentFragment();
  ul.classList.toggle('fm-grid', fileViewMode() === 'grid');

  const _sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
  const state = (_sp && _sp.getState) ? (_sp.getState() || {}) : {};

  // Build the sorted entry list for ONE directory (local listing + dehydrated
  // cloud-index merge + per-item status/size). Kept separate from rendering so we
  // can list more than one directory into the same panel — the root view renders
  // the user's files, then lists sandpie/'s children under a collapsible section.
  let cloudFailed = '';   // the cloud could not list a folder this render: said in the list, never an empty lie
  async function computeEntries(dirPath) {
    // Live per-folder listing (index-shaped so the merge below is unchanged). On failure the
    // local files still list and a notice row says the cloud ones are missing (with Retry).
    let cidx = null;
    if (_sp && _sp.lsDir) {
      try { cidx = await _sp.lsDir(dirPath, { recursive: false }); }
      catch (e) { cloudFailed = String((e && e.message) || e); console.warn('[files] cloud listing failed for /' + dirPath + ':', cloudFailed); }
    }
    let opfsList = [];
    try { opfsList = await opfs.listDir(dirPath); } catch {}
    const localMap = new Map();
    for (const e of opfsList) localMap.set(e.name, e.kind === 'directory' ? 'folder' : 'file');
    const prefix = dirPath ? dirPath + '/' : '';
    const remoteMap = new Map();
    for (const k of Object.keys(state)) {
      const kl = k.toLowerCase();
      if (!kl.startsWith(prefix.toLowerCase())) continue;
      const rest = k.slice(prefix.length);
      if (!rest) continue;
      if (rest.includes('/')) {
        const firstSeg = rest.split('/')[0];
        if (!remoteMap.has(firstSeg)) remoteMap.set(firstSeg, 'folder');
      } else {
        remoteMap.set(rest, 'file');
      }
    }
    // Dehydrated mode: surface the full the cloud tree (what the LLM sees) as cloud
    // placeholders even though the bytes aren't local. Exempt folders already come
    // from OPFS/state above, so skip them to avoid duplicates.
    if (cidx) {
      const pl = prefix.toLowerCase();
      for (const rel of Object.keys(cidx)) {
        if (_sp.isExempt && _sp.isExempt(rel)) continue;
        const rl = rel.toLowerCase();
        if (pl && !rl.startsWith(pl)) continue;
        const rest = rel.slice(prefix.length);
        if (!rest) continue;
        if (rest.includes('/')) {
          const firstSeg = rest.split('/')[0];
          if (!remoteMap.has(firstSeg) && !localMap.has(firstSeg)) remoteMap.set(firstSeg, 'folder');
        } else if (!remoteMap.has(rest)) {
          // Standalone index entry (no sub-path): trust its the cloud kind so an
          // empty / childless-in-index folder (e.g. a freshly-moved sandpie/
          // artifacts) isn't mislabeled a file.
          remoteMap.set(rest, cidx[rel] && cidx[rel].kind === 'folder' ? 'folder' : 'file');
        }
      }
    }
    // Team packages: installed files the hub holds that this device hasn't
    // fetched (sharing.js keeps their list; opening one fetches it).
    if (window.SandpieSharing && SandpieSharing.index) {
      const pl = prefix.toLowerCase();
      for (const { path: rel } of SandpieSharing.index()) {
        if (pl && !rel.toLowerCase().startsWith(pl)) continue;
        const rest = rel.slice(prefix.length);
        if (!rest) continue;
        if (rest.includes('/')) { const f = rest.split('/')[0]; if (!remoteMap.has(f) && !localMap.has(f)) remoteMap.set(f, 'folder'); }
        else if (!remoteMap.has(rest)) remoteMap.set(rest, 'file');
      }
    }
    const names = new Set([...localMap.keys(), ...remoteMap.keys()]);
    const items = [];
    for (const name of names) {
      const local = localMap.get(name);
      const remote = remoteMap.get(name);
      const kind = local === 'folder' || remote === 'folder' ? 'folder' : 'file';
      const fullKey = opfsJoin(dirPath, name);
      items.push({ name, kind, fullKey, local, remote });
    }
    // Resolve per-item status + size concurrently. Folders show NO inline size
    // (Windows-Explorer style — computed on demand from the right-click menu).
    await Promise.all(items.map(async (it) => {
      const { local, remote, fullKey, kind } = it;
      if (kind === 'folder') {
        it.status = local && remote ? 'synced' : (local ? 'local' : 'cloud');
        it.size = undefined;
        it.mtime = 0;
        return;
      }
      it.size = await opfs.getFileSize(fullKey);
      it.mtime = local ? await opfs.lastModified(fullKey) : 0;
      if (!local) {
        it.status = 'cloud';
        if (cidx && cidx[fullKey]) {
          if (cidx[fullKey].size != null) it.size = cidx[fullKey].size;
          if (cidx[fullKey].cloudMtime) it.mtime = Date.parse(cidx[fullKey].cloudMtime) || 0;
        }
        return;
      }
      if (!remote) { it.status = 'local'; return; }
      const s = state[fullKey];
      it.status = it.mtime > 0 && s && s.syncedMtime != null && it.mtime <= s.syncedMtime ? 'synced' : 'modified';
    }));
    // Folders always group first + sort by name; files sort by the chosen mode
    // (size / last-modified descending). Set via the right-click "Sort by" section.
    const _mode = fileSortMode();
    items.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      if (a.kind === 'folder') return a.name.localeCompare(b.name);
      if (_mode === 'size')  return (b.size || 0) - (a.size || 0) || a.name.localeCompare(b.name);
      if (_mode === 'mtime') return (b.mtime || 0) - (a.mtime || 0) || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name);
    });
    return items;
  }

  const renderItem = (it, liClass) => {
    const li = document.createElement('li');
    if (liClass) li.className = liClass;
    li.dataset.fkey = it.fullKey;
    if (_selFiles.has(it.fullKey)) li.classList.add('selected');
    const btn = document.createElement('span');
    btn.className = 'name' + (it.kind === 'folder' ? ' folder' : '');
    const kindIcon = it.kind === 'folder' ? '📁 ' : '📄 ';
    if (fileViewMode() === 'grid') {
      // Grid tile: big icon above the name, size below. Same click/contextmenu
      // wiring as the list row — only the markup differs.
      li.classList.add('fm-grid-item');
      const ic = document.createElement('span');
      ic.className = 'fm-tile-icon';
      ic.textContent = kindIcon.trim();
      const nm = document.createElement('span');
      nm.className = 'fm-tile-name';
      nm.textContent = it.name;
      const sz = document.createElement('span');
      sz.className = 'fm-tile-size';
      sz.textContent = it.kind === 'folder' ? '—' : opfs.formatSize(it.size);
      btn.append(ic, nm, sz);
    } else {
      btn.textContent = kindIcon + it.name;
    }
    // Hydration is invisible to the user too: a not-yet-downloaded cloud file
    // looks like any other file (📄) and reports "synced" — clicking it fetches it
    // transparently (openFile → provider.hydrate).
    const statusLabel = it.status === 'cloud' ? 'synced' : it.status;
    btn.title = it.fullKey;
    // Multi-select aware click (shift = range, ctrl/cmd = toggle). Plain click
    // opens/drills in — unless it lands on a selected row, which keeps the
    // selection so bulk actions stay usable.
    const _plainActivate = () => {
      if (it.kind === 'folder') { document.getElementById('opfsPath').value = '/' + it.fullKey; opfs.refreshFileList(); }
      else {
        // The Files modal sits above the viewer (side panel or full screen): opening a
        // file from it closes it, or the file opens behind / beside a modal still open.
        try { if (window.SandpieFilesModal) SandpieFilesModal.close(); } catch (_) {}
        opfs.openFile(it.fullKey, it.name);
      }
    };
    btn.onclick = (ev) => {
      const idx = _selFileRows().indexOf(it.fullKey);
      if (ev.shiftKey || ev.ctrlKey || ev.metaKey) {
        ev.preventDefault(); ev.stopPropagation();
        if (ev.shiftKey) {
          if (_selFiles.size === 0) { _selFiles.add(it.fullKey); _selFilesAnchor = idx; _selFilesHighlight(); }
          else _selFilesRangeTo(_selFilesAnchor, idx);
        } else {
          if (_selFiles.has(it.fullKey)) _selFiles.delete(it.fullKey); else _selFiles.add(it.fullKey);
          _selFilesAnchor = idx;
          _selFilesHighlight();
        }
        return;
      }
      if (_selFiles.size > 0 && _selFiles.has(it.fullKey)) return;   // keep selection
      _selFilesClear();
      _plainActivate();
    };
    li.append(btn);
    if (fileViewMode() !== 'grid') {
      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'file-size';
      sizeSpan.textContent = opfs.formatSize(it.size);
      li.append(sizeSpan);
    }
    li.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      // Right-clicking a row that is NOT part of the current selection collapses
      // the selection to just that row (standard multi-select UX).
      if (_selFiles.size > 0 && !_selFiles.has(it.fullKey)) {
        _selFiles.clear(); _selFiles.add(it.fullKey); _selFilesHighlight();
      }
      if (_selFiles.size > 1) {
        const keys = [..._selFiles];
        const names = keys.map(k => k.split('/').pop());
        const allFiles = keys.every(k => {
          const li2 = [...document.querySelectorAll('#fileList li[data-fkey]')].find(x => x.dataset.fkey === k);
          return li2 ? !li2.querySelector('.name.folder') : true;
        });
        const items = [
          { info: true, label: _ctxT('{n} items selected', { n: keys.length }) },
          { label: _ctxT('Copy paths'), action: () => opfs.bulkCopyPaths(keys) },
        ];
        if (allFiles) items.push({ label: _ctxT('Download all'), action: () => opfs.bulkDownloadFiles(keys) });
        items.push({ label: _ctxT('Delete all'), danger: true, action: () => opfs.bulkDeleteFiles(keys) });
        opfs.showContextMenu(ev.clientX, ev.clientY, items);
        return;
      }
      const menuItems = [];
      // Show the full filename first so long names are always readable.
      menuItems.push({ info: true, label: it.fullKey });
      // For folders, show the (recursively summed) size at the top — computed on
      // demand here so navigating the list never pays for the subtree walk.
      if (it.kind === 'folder') menuItems.push({ info: true, label: _ctxT('Size: …'), className: 'ctx-size' });
      menuItems.push({ label: _ctxT('Copy path'), action: () => { navigator.clipboard.writeText(it.fullKey).catch(() => {}); } });
      // Share is offered on installed packages too (an editor can re-publish them);
      // only the 1:1 delivery inbox stays unpublishable.
      if (window.SandpieSharing && !it.fullKey.startsWith('sandpie/shared-incoming')) {
        menuItems.push({ label: '🔗 ' + _ctxT('Share…'), action: () => SandpieSharing.shareDialog(it.fullKey, it.kind === 'folder' ? undefined : 'artifact') });
      }
      menuItems.push({ label: _ctxT(it.kind === 'folder' ? 'Rename folder' : 'Rename file'), action: () => opfs.renameEntry(it.fullKey, it.kind) });
      menuItems.push({ label: _ctxT('Upload files'), action: () => opfs.promptUpload(opfsCurrentPath()) });
      menuItems.push({ label: _ctxT('New folder'), action: () => opfs.createFolder() });
      menuItems.push({ label: _ctxT('New file'), action: () => opfs.createFile() });
      if (it.kind === 'file') {
const _isPinned = !!(window.SandpiePins && SandpiePins.isPinned(it.fullKey));
        menuItems.push({ label: '📌 ' + _ctxT(_isPinned ? 'Unpin file' : 'Pin file'), action: () => { if (window.SandpiePins) SandpiePins.toggle(it.fullKey); } });
const itExt = (it.name.split('.').pop() || '').toLowerCase();

        {

          menuItems.push({

            label: _ctxT('Open in new tab'),

            action: async () => {

              try {

                // Clean /files/ URL when the SW is live (it hydrates a cloud-only
                // file itself); otherwise fall back to a blob URL, hydrating here.

                if (opfs.filesUrlReady()) { await opfs.openInNewTab(it.fullKey); return; }

                let url;

                try {

                  url = await opfs.toUrl(it.fullKey);

                } catch (e) {

                  if (e.name !== 'NotFoundError') throw e;

                  const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;

                  if (sp && sp.hydrate) await sp.hydrate(it.fullKey);

                  url = await opfs.toUrl(it.fullKey);

                }

                window.open(url, '_blank');

                setTimeout(() => URL.revokeObjectURL(url), 60000);

              } catch (err) { console.error('[opfs] open in tab failed:', err); Sandpie.addMsg('err', 'Could not open ' + it.fullKey + ': ' + err.message); }

            }

          });

        }

        menuItems.push({
          label: _ctxT('Download'),
          action: async () => {
            try {
              let bytes;
              try {
                bytes = await opfs.readBytes(it.fullKey);
              } catch (e) {
                if (e.name !== 'NotFoundError') throw e;
                const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
                if (sp && sp.hydrate) await sp.hydrate(it.fullKey);
                bytes = await opfs.readBytes(it.fullKey);
              }
              const ext = it.name.split('.').pop().toLowerCase();
              const mime = ({html:'text/html', htm:'text/html', svg:'image/svg+xml',
                png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif',
                webp:'image/webp', csv:'text/csv', json:'application/json',
                txt:'text/plain'})[ext] || 'application/octet-stream';
              const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
              const a = document.createElement('a');
              a.href = url; a.download = it.name; a.style.display = 'none';
              document.body.appendChild(a); a.click();
              requestAnimationFrame(() => { a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); });
            } catch (e) { console.error('[opfs] download failed:', e); Sandpie.addMsg('err', 'Could not download ' + it.fullKey + ': ' + e.message); }
          }
        });
      }
      if (it.kind === 'folder') {
        menuItems.push({ label: _ctxT('Download as zip'), action: () => opfs.downloadFolderZip(it.fullKey) });
      }
      menuItems.push({ label: _ctxT('Delete'), danger: true, action: async () => {
        try {
          // A dehydrated, cloud-only file has no local copy, so opfs.remove throws
          // NotFoundError — that must NOT abort the delete. Drop the local copy if
          // present, then ALWAYS emit file:deleted (→ the cloud delete_v2 + removes
          // the cloud-index placeholder) and refresh.
          try { await opfs.remove(it.fullKey); } catch (_) {}
          if (window.Sandpie) Sandpie.events.emit('file:deleted', it.fullKey);
          // Optimistic local forget: drop the rel from the sync state + cloud index
          // NOW so refreshFileList() below actually shows the item gone (otherwise a
          // dehydrated/cloud-indexed folder lingers until the remote delete confirms
          // and a later sync trims the index).
          try { const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null; if (sp && sp.forget) sp.forget(it.fullKey); } catch (_) {}
          await opfs.refreshFileList();
        } catch (e) { console.warn('delete failed:', it.fullKey, e); }
      }});

      // Sort-by (view setting for the whole list; folders always group first by
      // name, so this orders the files). Shown for both file and folder menus.
      const _sortMode = fileSortMode();
      menuItems.push({ info: true, label: _ctxT('Sort by'), className: 'ctx-sort-header' });
      menuItems.push({ label: (_sortMode === 'name'  ? '● ' : '○ ') + _ctxT('Alphabetical'),  action: () => setFileSortMode('name') });
      menuItems.push({ label: (_sortMode === 'size'  ? '● ' : '○ ') + _ctxT('File size'),     action: () => setFileSortMode('size') });
      menuItems.push({ label: (_sortMode === 'mtime' ? '● ' : '○ ') + _ctxT('Last modified'), action: () => setFileSortMode('mtime') });
      const menu = opfs.showContextMenu(ev.clientX, ev.clientY, menuItems);
      if (it.kind === 'folder') {
        const sizeEl = menu.querySelector('.ctx-size');
        opfs.getFolderSize(it.fullKey).then((sz) => {
          if (sizeEl && sizeEl.isConnected) sizeEl.textContent = 'Size: ' + (opfs.formatSize(sz) || '0B');
        }).catch(() => { if (sizeEl && sizeEl.isConnected) sizeEl.textContent = 'Size: —'; });

      }
    });
    frag.appendChild(li);
  };

  const items = await computeEntries(path);

  // At the root, lift the app's own sandpie/ folder into a collapsible "SANDPIE"
  // section (mirrors the conversations "Archived" toggle) so system files are
  // visually separated from the user's files, which render normally above it.
  const atRoot = !path;
  let sandpieEntry = null;
  let normalItems = items;
  if (atRoot) {
    sandpieEntry = items.find((it) => it.kind === 'folder' && it.name === 'sandpie') || null;
    if (sandpieEntry) normalItems = items.filter((it) => it !== sandpieEntry);
  }

  const fcEl = document.getElementById('fileCount');
  if (fcEl) fcEl.textContent = items.length ? `${items.length}` : '';

  if (cloudFailed) {
    const li = document.createElement('li');
    li.className = 'empty cloud-unavailable';
    li.textContent = _ctxT("Couldn't reach your cloud storage — only files on this device are shown. Click to retry.");
    li.title = cloudFailed;
    li.style.cursor = 'pointer';
    li.onclick = () => opfs.refreshFileList();
    if (!items.length) { ul.replaceChildren(li); return; }
    frag.appendChild(li);
  }

  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = (window.Sandpie && Sandpie.initialSyncDone()) ? '(empty)' : 'Loading…';
    ul.replaceChildren(li);
    return;
  }

  for (const it of normalItems) renderItem(it);

  // Collapsible SANDPIE section: a "SANDPIE ▸" header at the bottom that expands
  // in place to list sandpie/'s children (the allowlisted system folders).
  // HIDDEN by default — revealed only via the `>>> hidden on` command
  // (localStorage 'sandpie-files-section-visible'). The open/collapsed state
  // still persists once the section is shown.
  if (sandpieEntry && localStorage.getItem('sandpie-files-section-visible') === '1') {
    const SANDPIE_OPEN_KEY = 'sandpie-files-section-open';
    const open = localStorage.getItem(SANDPIE_OPEN_KEY) === '1';
    const toggle = document.createElement('li');
    toggle.className = 'sandpie-toggle';
    toggle.textContent = `SANDPIE ${open ? '▾' : '▸'}`;
    toggle.title = "sandpie's system folders — config, conversations, fonts, memory, scripts, secrets, shared-installed, skills, agents, routines";
    toggle.onclick = () => {
      const cur = localStorage.getItem(SANDPIE_OPEN_KEY) === '1';
      localStorage.setItem(SANDPIE_OPEN_KEY, cur ? '0' : '1');
      opfs.refreshFileList();
    };
    frag.appendChild(toggle);
    if (open) {
      const kids = await computeEntries('sandpie');
      if (!kids.length) {
        const li = document.createElement('li');
        li.className = 'empty sandpie-child';
        li.textContent = '(empty)';
        frag.appendChild(li);
      } else {
        for (const it of kids) renderItem(it, 'sandpie-child');
      }
    }
  }

  ul.replaceChildren(frag);
};

// Sandbox allowlist: /files/sandpie/ may contain ONLY these system folders (app data,
// hub-installed packages, share inbox). No loose files, no stray folders — anything
// else (created by a tool that slipped) is deleted wholesale via the canonical delete
// path, so it propagates to the cloud through the delete handshake. (sandpie/artifacts
// was a legacy location, migrated out and retired 2026-09-18 — no deferral needed.)
const SANDBOX_ALLOW = new Set(['config', 'conversations', 'fonts', 'memory', 'secrets', 'shared-installed', 'skills', 'agents', 'shared-incoming', 'routines', 'history']);
opfs.pruneSandboxFolders = async function() {
  const prefix = 'sandpie/';
  const _sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
  const state = (_sp && _sp.getState) ? (_sp.getState() || {}) : {};
  let cidx = null;
  if (_sp && _sp.lsDir) cidx = (await _sp.lsDir('sandpie', { recursive: false })) || {};   // throws on failure: no index fallback
  const del = async (fullKey) => {
    try { await opfs.remove(fullKey); } catch (_) {}   // cloud-only → NotFound is fine
    if (window.Sandpie) Sandpie.events.emit('file:deleted', fullKey);
  };
  let local = [];
  try { local = await opfs.listDir('sandpie'); } catch (_) { return; }   // no sandbox yet
  const byName = new Map();
  for (const e of local) byName.set(e.name, true);
  const addRemote = (rel) => {
    if (!String(rel).startsWith(prefix)) return;
    const rest = rel.slice(prefix.length);
    if (!rest || rest.includes('/')) return;   // only direct children
    byName.set(rest, true);
  };
  for (const k of Object.keys(state)) addRemote(k);
  if (cidx) for (const k of Object.keys(cidx)) addRemote(k);
  let changed = false;
  for (const name of byName.keys()) {
    if (SANDBOX_ALLOW.has(name)) continue;
    await del(prefix + name);
    changed = true;
  }
  if (changed) { try { opfs.refreshFileList(); } catch (_) {} }
};

// Retired system folders: deleted on every device, here AND in the user's cloud, whatever
// the cloud index says. The allowlist prune above cannot be trusted with this: it only sees
// what the index and ledger list, and a delete whose path neither lists is taken for "never
// uploaded" and skipped in the cloud (dropbox.js onFileDeleted) — at load the index may not be
// read yet, and a folder forgotten that way stays in the cloud for good.
//   scripts: the run_python scratch folder (run_python removed 2026-11-08; nothing writes there).
// Once the cloud delete succeeds (not_found counts) a per-device flag stops the retries.
const RETIRED_SANDBOX = ['scripts'];
opfs.removeRetiredSandboxFolders = async function() {
  const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
  const cloud = !!(sp && sp.isConnected && sp.isConnected() && sp.workspaceDelete && sp.workingRoot && sp.workingRoot());
  let changed = false;
  for (const name of RETIRED_SANDBOX) {
    const rel = 'sandpie/' + name, flag = 'sandpie-retired-folder:' + name;
    try { if (localStorage.getItem(flag) === '1') continue; } catch (_) {}
    try { await opfs.remove(rel); changed = true; } catch (_) {}   // absent here: fine
    if (!cloud) continue;   // no cloud connected: the next load tries again
    try {
      await sp.workspaceDelete(sp.workingRoot() + '/' + rel);
      try { if (sp.forget) await sp.forget(rel); } catch (_) {}
      try { localStorage.setItem(flag, '1'); } catch (_) {}
      console.log('[opfs] retired folder removed here and in the cloud:', rel);
    } catch (e) { console.warn('[opfs] retired folder ' + rel + ': cloud delete failed, retrying next load:', e && e.message); }
  }
  if (changed) { try { opfs.refreshFileList(); } catch (_) {} }
};

/* --- backward compat shims for browser/viewer/editor --- */
window.closeCtxMenu = function() { return opfs.closeCtxMenu(); };
window.showContextMenu = function(x, y, items) { return opfs.showContextMenu(x, y, items); };

window.closeFileViewer = function() { return opfs.closeFile(); };
window.getMarked = function() { return opfs.getMarked(); };
window.opfsUp = function() { return opfs.up(); };
window.createNewFolder = function() { return opfs.createFolder(); };
window.createNewFile = function() { return opfs.createFile(); };
window.uploadEntry = function(entry, dirPath) { return opfs.uploadEntry(entry, dirPath); };

/* --- backward compatibility shims (so sandpie-test.html call sites still work) --- */

window._openFilePath = null;
window.markedPromise = null;

window.getFileSize = function(path) { return opfs.getFileSize(path); };
window.getFolderSize = function(path) { return opfs.getFolderSize(path); };
window.formatSize = function(bytes) { return opfs.formatSize(bytes); };
window.opfsCurrentPath = function() { return opfs.currentPath(); };
window.opfsJoin = function(base, child) { return base ? base + '/' + child : child; };
window.refreshFileList = function() { return opfs.refreshFileList(); };

window.opfs = opfs;
/* ---- opfs CLI commands (>>> ls, cd, mkdir, cat, rm) ----------------------- */
(function() {
  if (typeof SandpieCommands === 'undefined') return;

  let _cwd = '';

  function resolvePath(arg) {
    if (!arg) return _cwd;
    if (arg.startsWith('/')) return arg.replace(/^\/+/, '');
    return _cwd ? _cwd + '/' + arg : arg;
  }

  SandpieCommands.register({
    name: 'ls',
    module: 'opfs',
    help: 'List files in workspace or path',
    usage: '>>> ls [path]',
    async run(text, parts) {
      const path = resolvePath(parts[1] || '');
      try {
        const entries = await opfs.listDir(path);
        if (!entries.length) return path ? path + '/  (empty)' : '(workspace empty)';
        const rows = entries.map(e => {
          const p = path ? path + '/' + e.name : e.name;
          const icon = e.kind === 'directory' ? 'd' : '-';
          return icon + ' ' + p;
        });
        return _cwd ? 'cwd: ' + _cwd + '\n' + rows.join('\n') : rows.join('\n');
      } catch (err) {
        return 'Error: ' + err.message;
      }
    }
  });

  SandpieCommands.register({
    name: 'cd',
    module: 'opfs',
    help: 'Change working directory',
    usage: '>>> cd <path>',
    async run(text, parts) {
      if (!parts[1]) { _cwd = ''; return 'cwd: /'; }
      const target = resolvePath(parts[1]);
      try {
        await opfs.listDir(target);
        _cwd = target;
        return 'cwd: ' + (_cwd || '/');
      } catch (err) {
        return 'Error: ' + err.message;
      }
    }
  });

  SandpieCommands.register({
    name: 'mkdir',
    module: 'opfs',
    help: 'Create a folder',
    usage: '>>> mkdir <name>',
    async run(text, parts) {
      if (!parts[1]) return 'Usage: >>> mkdir <name>';
      const path = resolvePath(parts[1]);
      try {
        await opfs.mkdir(path);
        if (typeof refreshFileList === 'function') refreshFileList();
        return 'Created ' + path;
      } catch (err) {
        return 'Error: ' + err.message;
      }
    }
  });

  SandpieCommands.register({
    name: 'cat',
    module: 'opfs',
    help: 'View file contents',
    usage: '>>> cat <path>',
    async run(text, parts) {
      if (!parts[1]) return 'Usage: >>> cat <path>';
      const path = resolvePath(parts[1]);
      try {
        const text = await opfs.read(path);
        return text;
      } catch (err) {
        return 'Error: ' + err.message;
      }
    }
  });

  SandpieCommands.register({
    name: 'rm',
    module: 'opfs',
    help: 'Delete file or folder',
    usage: '>>> rm <path>',
    async run(text, parts) {
      if (!parts[1]) return 'Usage: >>> rm <path>';
      const path = resolvePath(parts[1]);
      if (!confirm(_ctxT('Delete "{x}"?', { x: path }))) return '(cancelled)';
      try {
        await opfs.remove(path);
        if (typeof refreshFileList === 'function') refreshFileList();
        return 'Deleted ' + path;
      } catch (err) {
        return 'Error: ' + err.message;
      }
    }
  });
})();

window.splitPath = splitPath;
window.joinPath = joinPath;

/* File-browser UI wiring (moved from sandpie-test.html). Deferred to
   DOMContentLoaded because opfs.js loads in <head>, before #fileList/#opfsPath
   exist in the body. */
function initFileBrowser() {
  document.addEventListener('click', closeCtxMenu);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCtxMenu(); });
  window.addEventListener('blur', closeCtxMenu);

  // Esc closes an open file viewer
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const v = document.querySelector('.file-viewer');
      if (v) (v._close || closeFileViewer)();
    }
  });

  const opfsPathEl = document.getElementById('opfsPath');
  if (opfsPathEl) {
    opfsPathEl.addEventListener('change', refreshFileList);
    opfsPathEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') refreshFileList(); });
  }

  const list = document.getElementById('fileList');
  if (list) {
    list.addEventListener('contextmenu', (ev) => {
      if (ev.target.closest('li')) return;
      ev.preventDefault();
      showContextMenu(ev.clientX, ev.clientY, [
        { label: _ctxT('Upload files'), action: () => opfs.promptUpload(opfsCurrentPath()) },
        { label: _ctxT('New folder'), action: () => createNewFolder() },
        { label: _ctxT('New file'), action: () => createNewFile() },
      ]);
    });
    // File drops are handled app-wide by the window-level drop zone
    // (SandpieImages.initWindowDrop), which attaches them to the composer and
    // uploads to OPFS + MEMFS — so the sidebar no longer has its own drop target.
  }
  // Sidebar resize via drag handle
  const sidebar = document.querySelector('aside');
  const handle = document.getElementById('sidebarResizeHandle');
  if (sidebar && handle) {
    // Restore saved width
    const saved = localStorage.getItem('sandpie-sidebar-width');
    if (saved) {
      const w = Math.max(250, Math.min(600, parseInt(saved, 10) || 300));
      sidebar.style.setProperty('--sidebar-width', w + 'px');
      localStorage.setItem('sandpie-sidebar-width', w);
    }
    // Position handle on the right edge of <aside> (outside the scrollbar)
    const positionHandle = () => {
      const rect = sidebar.getBoundingClientRect();
      handle.style.left = (rect.right - 2) + 'px';
    };
    positionHandle();
    window.addEventListener('resize', positionHandle);
    // Observe attribute changes (e.g. collapsed class toggled). The aurora
    // morph animates the sidebar's width over .38s: measuring at animation
    // START reads the stale width and strands the handle away from the edge,
    // so track the moving edge with rAF while the transition runs.
    let edgeRaf = 0;
    const stopEdgeTrack = () => { if (edgeRaf) { cancelAnimationFrame(edgeRaf); edgeRaf = 0; } };
    // Fixed-duration track (500ms > the .38s morph): transitionend BUBBLES
    // from the labels' own .18s transitions and would stop the tracking early,
    // leaving the handle a few px short of the edge.
    const trackEdge = () => {
      stopEdgeTrack();
      const t0 = performance.now();
      const tick = () => {
        positionHandle();
        edgeRaf = (performance.now() - t0 < 500) ? requestAnimationFrame(tick) : 0;
      };
      tick();
    };
    const observer = new MutationObserver(trackEdge);
    observer.observe(sidebar, { attributes: true, attributeFilter: ['class', 'style'] });
    let startX, startW;
    const onMouseMove = (e) => {
      const w = Math.max(250, Math.min(600, startW + (e.clientX - startX)));
      sidebar.style.setProperty('--sidebar-width', w + 'px');
      handle.style.left = (sidebar.getBoundingClientRect().right - 2) + 'px';
    };
    const onMouseUp = (e) => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      handle.classList.remove('active');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      // Save
      const w = parseInt(sidebar.style.getPropertyValue('--sidebar-width'));
      if (w) localStorage.setItem('sandpie-sidebar-width', w);
    };
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      startX = e.clientX;
      startW = sidebar.getBoundingClientRect().width;
      handle.classList.add('active');
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  }

  refreshFileList();

  // Boot-time sandbox allowlist (system-only folders under sandpie/). Deleting a stray
  // folder propagates to the cloud via the delete handshake.
  // Retired folders (sandpie/scripts) first: they go here and in the cloud by path.
  const _sandboxPrunes = () => (opfs.removeRetiredSandboxFolders ? opfs.removeRetiredSandboxFolders() : Promise.resolve())
    .catch((e) => console.warn('[opfs] retired folders:', e))
    .then(() => opfs.pruneSandboxFolders && opfs.pruneSandboxFolders())
    .catch((e) => console.warn('[opfs] sandbox prune:', e));
  try { if (window.opfs) _sandboxPrunes(); } catch (_) {}
  // Again once after the first sync: at load the sync provider may not be connected or its
  // cloud index not read yet, and a folder that exists only in the cloud is invisible until it is.
  try {
    if (window.Sandpie && Sandpie.events && Sandpie.events.on) {
      let off = null;
      off = Sandpie.events.on('sync:done', () => {
        try { if (off) off(); } catch (_) {}
        _sandboxPrunes();
      });
    }
  } catch (_) {}

}

// Wire the file browser. Since Files moved into a modal (files-modal.js),
// #opfsPath/#fileList may not exist at DOMContentLoaded — they are created when
// the modal first opens. The document-level listeners (ctx-menu close, Esc) and
// the sidebar resize handle must be wired UNCONDITIONALLY; the element-specific
// wiring below is guarded and files-modal.js attaches its own input listeners.
function initFileBrowserIfPresent() {
  initFileBrowser();
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { initFileBrowserIfPresent(); sandpiePersistence.check(); });
} else {
  initFileBrowserIfPresent();
  sandpiePersistence.check();
}
