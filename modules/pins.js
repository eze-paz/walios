// pins.js — "pin any file" feature.
//
// A pinned file is a user-chosen shortcut, surfaced on the home screen (the
// #welcome empty state the user sees on "+ New chat"). Pin state is small,
// per-device UI state → stored in SandpieConfig (localStorage) under the
// 'pinnedFiles' namespace, with a raw-localStorage fallback (same convention as
// notifications.js). Paths are OPFS-root-relative with leading slashes stripped —
// the exact form opfs.openFile / the file-viewer / show_artifact already use.
//
// Public API (window.SandpiePins):
//   list()            -> string[]        pinned paths, in pin order
//   isPinned(path)    -> boolean
//   add(path) / remove(path) / toggle(path)
//   subscribe(cb)     -> unsubscribe fn  (cb receives the new list)
//   bindButton(btn, path)                wire an existing button as a pin toggle
//
// Any surface that pins a file only needs window.SandpiePins.bindButton(btn, path)
// (buttons) or .toggle(path) (menu items). The home-screen list re-renders itself
// on every change via the 'sandpie-pins-changed' event.
(function () {
  'use strict';
  const LS_KEY = 'sandpie-pinned-files';           // instant-boot mirror + offline fallback
  const LEGACY_NS = 'pinnedFiles';                  // pre-sync SandpieConfig namespace (migrated once)
  const OPFS_PATH = 'sandpie/config/pins.json';     // synced source of truth (eager: the sync provider's exempt prefixes)

  // Canonical path form: strip leading slashes only. We deliberately do NOT strip a
  // 'files/' prefix — front-end paths (it.fullKey / artifact clean / _openFilePath)
  // are already OPFS-root-relative without it, and stripping it could corrupt a real
  // top-level 'files' folder path.
  function norm(p) { return String(p == null ? '' : p).replace(/^\/+/, '').trim(); }
  function uniqNorm(list) {
    const seen = new Set(), out = [];
    for (const p of (list || [])) { const n = norm(p); if (n && !seen.has(n)) { seen.add(n); out.push(n); } }
    return out;
  }
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  // The in-memory cache is the SYNCHRONOUS source for list()/isPinned() (those can't await).
  // Seeded from the localStorage mirror at boot for instant paint, then reconciled with the
  // synced OPFS file (sandpie/config/pins.json) which is authoritative across devices.
  let cache = (() => {
    try { const raw = localStorage.getItem(LS_KEY); if (raw) { const a = JSON.parse(raw); if (Array.isArray(a)) return uniqNorm(a); } } catch (_) {}
    const c = window.SandpieConfig; if (c) { const v = c.get(LEGACY_NS, null); if (Array.isArray(v)) return uniqNorm(v); }  // migrate old local-only pins
    return [];
  })();

  function mirrorLocal(list) { try { localStorage.setItem(LS_KEY, JSON.stringify(list)); } catch (_) {} }
  function fire(list) { try { window.dispatchEvent(new CustomEvent('sandpie-pins-changed', { detail: list })); } catch (_) {} }

  // Write the synced OPFS file and flag it dirty so the cloud uploads it (file:changed is the
  // same signal createFile/renameEntry use). Fire-and-forget; UI already updated from cache.
  async function writeDisk(list) {
    if (!(window.opfs && opfs.write)) return;
    try {
      await opfs.write(OPFS_PATH, new Blob([JSON.stringify(list)], { type: 'application/json' }));
      if (window.Sandpie && Sandpie.events) Sandpie.events.emit('file:changed', OPFS_PATH);
    } catch (e) { console.warn('[pins] OPFS write failed:', e); }
  }

  // Read the synced OPFS file. null = absent/unreadable → keep the current cache.
  async function readDisk() {
    if (!(window.opfs && opfs.readBytes)) return null;
    try {
      const arr = JSON.parse(new TextDecoder().decode(await opfs.readBytes(OPFS_PATH)));
      return Array.isArray(arr) ? uniqNorm(arr) : null;
    } catch (_) { return null; }   // NotFound / parse error
  }

  // Persist a new list: cache + local mirror + change event synchronously, then the OPFS file.
  function persist(list) {
    cache = uniqNorm(list);
    mirrorLocal(cache);
    fire(cache);
    writeDisk(cache);
    return cache;
  }

  // Reconcile the cache with the synced OPFS file — at boot and on window focus (the cloud may
  // have pulled a newer pins.json from another device). OPFS is authoritative; last-write-wins.
  let seeded = false;
  async function refreshFromDisk() {
    const disk = await readDisk();
    if (disk === null) {
      // No synced file yet: one-time seed from the pins we booted with, so existing
      // localStorage-only pins start syncing across devices.
      if (!seeded) { seeded = true; if (cache.length) await writeDisk(cache); }
      return;
    }
    seeded = true;
    if (!same(disk, cache)) { cache = disk; mirrorLocal(cache); fire(cache); }
  }

  const Pins = {
    list() { return cache.slice(); },
    isPinned(p) { const n = norm(p); return n ? cache.indexOf(n) !== -1 : false; },
    add(p) { const n = norm(p); if (n && cache.indexOf(n) === -1) persist(cache.concat(n)); return true; },
    remove(p) { const n = norm(p); persist(cache.filter(x => x !== n)); return false; },
    toggle(p) { return this.isPinned(p) ? this.remove(p) : this.add(p); },
    // Reorder to exactly `order`. Only a PERMUTATION of what is already pinned is
    // accepted — a drag that raced an unpin (or a stale DOM read) must not be able
    // to drop or resurrect pins. Anything the caller missed keeps its place at the
    // end rather than vanishing.
    reorder(order) {
      const want = uniqNorm(order).filter(p => cache.indexOf(p) !== -1);
      const rest = cache.filter(p => want.indexOf(p) === -1);
      const next = want.concat(rest);
      if (same(next, cache)) return cache.slice();
      return persist(next).slice();
    },
    refresh() { return refreshFromDisk(); },
    subscribe(cb) {
      const h = (e) => cb((e && e.detail) || cache.slice());
      window.addEventListener('sandpie-pins-changed', h);
      return () => window.removeEventListener('sandpie-pins-changed', h);
    },
    // Wire an already-styled button (any class) as a self-updating pin toggle for `path`.
    // Reflects current state (📌 + .pinned class + title), toggles on click, and stays in
    // sync with other surfaces via a self-cleaning subscription (drops itself once the
    // button leaves the DOM).
    bindButton(btn, path) {
      if (!btn) return btn;
      btn.classList.add('pin-toggle');   // drives the grayscale→accent icon-state CSS
      const refresh = () => {
        const on = Pins.isPinned(path);
        btn.textContent = '📌';
        btn.title = on ? 'Unpin file' : 'Pin file';
        btn.classList.toggle('pinned', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      };
      btn.onclick = (e) => { if (e) { e.preventDefault(); e.stopPropagation(); } Pins.toggle(path); refresh(); };
      refresh();
      const unsub = Pins.subscribe(() => { if (!btn.isConnected) { unsub(); return; } refresh(); });
      return btn;
    },
  };
  Pins.refreshFromDisk = refreshFromDisk;   // launcher re-syncs pins.json on open
  window.SandpiePins = Pins;

  /* ─────────────── thumbnails ─────────────── */
  // Best-effort, offline, per-file thumbnails for the home grid:
  //   • image files  → the image itself
  //   • HTML         → og:image / apple-touch-icon / favicon declared in <head>, whether
  //                    embedded (data:) or a sibling OPFS file; else the theme-color tint
  //   • everything else → the typed extension badge (handled inline in renderHome)
  // Nothing is fetched from the network and no page is executed/rendered — we only read OPFS
  // bytes and parse declared metadata with a DETACHED DOMParser (runs no scripts, loads nothing).
  // Thematic SVG icons — automatic fallback when a file declares no thumbnail
  // (no og:image / apple-touch-icon / favicon in its <head>). Chosen by keywords
  // in the pin's path/title, then by extension. Stroke uses currentColor so the
  // icons follow the theme; the tile's tint (theme-color meta) still applies.
  // App-icon style: bold duotone shapes (solid form + line detail), designed to
  // read at 30px on the tile's gradient. White via currentColor (CSS sets it).
  const THEME_ICONS = {
    chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="17" height="17" rx="3.5" fill="currentColor" stroke="none" opacity=".28"/><path d="M7 16.5v-4" stroke-width="2.6"/><path d="M12 16.5V8" stroke-width="2.6"/><path d="M17 16.5v-6.5" stroke-width="2.6"/><path d="M6.5 7.5 10 10.5l4-3.5 3.5 2.5" stroke-width="1.6"/></svg>',
    doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h7.5L18 8v12.5H6z" fill="currentColor" stroke="none" opacity=".28"/><path d="M6 3.5h7.5L18 8v12.5H6z"/><path d="M13.5 3.5V8H18"/><path d="M9 12.5h6" stroke-width="1.8"/><path d="M9 16h6" stroke-width="1.8"/></svg>',
    calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="3" fill="currentColor" stroke="none" opacity=".28"/><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 9.5h17" stroke-width="1.8"/><path d="M8 3v3.5" stroke-width="2.4"/><path d="M16 3v3.5" stroke-width="2.4"/><path d="M8 13.5h3" stroke-width="1.8"/><path d="M8 16.8h6" stroke-width="1.8"/></svg>',
    map: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.8c-3.6 0-6.5 2.9-6.5 6.5 0 4.9 6.5 11.9 6.5 11.9s6.5-7 6.5-11.9c0-3.6-2.9-6.5-6.5-6.5z" fill="currentColor" stroke="none" opacity=".28"/><path d="M12 2.8c-3.6 0-6.5 2.9-6.5 6.5 0 4.9 6.5 11.9 6.5 11.9s6.5-7 6.5-11.9c0-3.6-2.9-6.5-6.5-6.5z"/><circle cx="12" cy="9.3" r="2.4"/></svg>',
    data: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5.5" rx="8" ry="3" fill="currentColor" stroke="none" opacity=".28"/><ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" stroke-width="1.8"/></svg>',
    offer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 12.5 12.5 20.5a2 2 0 0 1-2.8 0l-6.2-6.2V3.5h10.8l6.2 6.2a2 2 0 0 1 0 2.8z" fill="currentColor" stroke="none" opacity=".28"/><path d="M20.5 12.5 12.5 20.5a2 2 0 0 1-2.8 0l-6.2-6.2V3.5h10.8l6.2 6.2a2 2 0 0 1 0 2.8z"/><circle cx="8.5" cy="8.5" r="1.6" fill="currentColor" stroke="none"/></svg>',
    tool: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4.8 4.8 0 0 0-6.4 6.4L3 18l3 3 5.3-5.3a4.8 4.8 0 0 0 6.4-6.4L14.5 12.5l-3-3z" fill="currentColor" stroke="none" opacity=".28"/><path d="M14.7 6.3a4.8 4.8 0 0 0-6.4 6.4L3 18l3 3 5.3-5.3a4.8 4.8 0 0 0 6.4-6.4L14.5 12.5l-3-3z"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" fill="currentColor" stroke="none" opacity=".28"/><circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l6-3.5z" fill="currentColor" stroke="none"/></svg>',
    generic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h7.5L18 8v12.5H6z" fill="currentColor" stroke="none" opacity=".28"/><path d="M6 3.5h7.5L18 8v12.5H6z"/><path d="M13.5 3.5V8H18"/></svg>',
  };
  // Keyword → icon. Matched (case-insensitive) against the pin's full path and,
  // for installed packages, its display title. First match wins, in this order.
  const THEME_KEYWORDS = [
    ['kpi', 'chart'], ['dashboard', 'chart'], ['comparativa', 'chart'], ['seguiment', 'chart'],
    ['business', 'offer'], ['oferta', 'offer'], ['propuesta', 'offer'], ['pressupost', 'offer'], ['presupuesto', 'offer'],
    ['map', 'map'], ['garriga', 'map'],
    ['plan', 'calendar'], ['agenda', 'calendar'], ['cronograma', 'calendar'], ['calendari', 'calendar'],
    ['json', 'data'], ['csv', 'data'], ['datos', 'data'], ['dades', 'data'],
    ['tool', 'tool'], ['eina', 'tool'], ['herramienta', 'tool'],
    ['gif', 'play'], ['video', 'play'], ['demo', 'play'],
  ];
  const EXT_ICONS = { html: 'doc', htm: 'doc', md: 'doc', docx: 'doc', doc: 'doc', odt: 'doc', txt: 'doc',
    json: 'data', csv: 'data', xlsx: 'data', xls: 'data', gif: 'play', mp4: 'play', webm: 'play' };
  // Pick the thematic icon for a pin: keywords in path/title first, then extension,
  // then the generic document icon.
  function iconFor(path, ext, title) {
    const hay = ((path || '') + ' ' + (title || '')).toLowerCase();
    for (const [kw, icon] of THEME_KEYWORDS) { if (hay.indexOf(kw) !== -1) return THEME_ICONS[icon]; }
    return THEME_ICONS[EXT_ICONS[ext] || 'generic'];
  }
  // App-icon tile (option A): big thematic SVG + short type tag + brand-colour
  // band (theme-color) at the bottom of the tile. Recognizable at a glance:
  // shape + colour + word. Pure markup — nothing is executed.
  function escHtml(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  // Keyword → { icon, tag }. Same matching order as iconFor.
  const TYPE_KEYWORDS = [
    ['kpi', 'chart', 'KPI'], ['dashboard', 'chart', 'KPI'], ['comparativa', 'chart', 'KPI'], ['seguiment', 'chart', 'KPI'],
    ['business', 'offer', 'OFERTA'], ['oferta', 'offer', 'OFERTA'], ['propuesta', 'offer', 'OFERTA'], ['pressupost', 'offer', 'OFERTA'], ['presupuesto', 'offer', 'OFERTA'],
    ['map', 'map', 'MAPA'], ['garriga', 'map', 'MAPA'],
    ['plan', 'calendar', 'PLAN'], ['agenda', 'calendar', 'PLAN'], ['cronograma', 'calendar', 'PLAN'], ['calendari', 'calendar', 'PLAN'],
    ['json', 'data', 'DATOS'], ['csv', 'data', 'DATOS'], ['datos', 'data', 'DATOS'], ['dades', 'data', 'DATOS'],
    ['tool', 'tool', 'TOOL'], ['eina', 'tool', 'TOOL'], ['herramienta', 'tool', 'TOOL'],
    ['gif', 'play', 'DEMO'], ['video', 'play', 'DEMO'], ['demo', 'play', 'DEMO'],
  ];
  const EXT_TYPES = { html: ['doc', 'DOC'], htm: ['doc', 'DOC'], md: ['doc', 'DOC'], docx: ['doc', 'DOC'], doc: ['doc', 'DOC'], odt: ['doc', 'DOC'], txt: ['doc', 'DOC'],
    json: ['data', 'DATOS'], csv: ['data', 'DATOS'], xlsx: ['data', 'DATOS'], xls: ['data', 'DATOS'], gif: ['play', 'DEMO'], mp4: ['play', 'DEMO'], webm: ['play', 'DEMO'] };
  function typeFor(path, ext, title) {
    const hay = ((path || '') + ' ' + (title || '')).toLowerCase();
    for (const [kw, icon, tag] of TYPE_KEYWORDS) { if (hay.indexOf(kw) !== -1) return { icon: THEME_ICONS[icon], tag }; }
    const e = EXT_TYPES[ext] || ['generic', 'DOC'];
    return { icon: THEME_ICONS[e[0]], tag: e[1] };
  }
  function tileThumbFor(path, ext, title, tint) {
    const t = typeFor(path, ext, title);
    const band = tint || 'var(--sp-accent, #93a332)';
    return '<div class="pin-app">'
      + '<span class="pin-app-ic">' + t.icon + '</span>'
      + '<span class="pin-app-tag">' + escHtml(t.tag) + '</span>'
      + '<i class="pin-app-band" style="background:' + escHtml(band) + '"></i>'
      + '</div>';
  }
  const THUMB_IMG_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg', 'ico']);
  const THUMB_MAX_BYTES = 8 * 1024 * 1024;     // don't inline a huge image for a 60px tile
  const HTML_HEAD_BYTES = 1 * 1024 * 1024;     // only <head> is needed; cap the read
  let _lastGridSig = null;                        // renderHome(): signature of the last grid paint

  function mimeForExt(ext) {
    return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
      bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon' })[ext] || 'application/octet-stream';
  }
  async function getFile(path) {
    const parts = path.split('/').filter(Boolean); const name = parts.pop();
    const dir = await opfs.resolveDir(parts);
    return (await dir.getFileHandle(name)).getFile();
  }
  // Object URL for an image File. OPFS Files often have an empty type, which breaks SVG (and
  // strict image decoders), so re-wrap in a Blob with the extension's MIME when type is missing.
  async function urlForImageFile(f, ext) {
    if (f.type) return URL.createObjectURL(f);
    return URL.createObjectURL(new Blob([await f.arrayBuffer()], { type: mimeForExt(ext) }));
  }
  // Best thumbnail source declared in an HTML <head>: og/twitter image, then apple-touch-icon,
  // then the largest favicon.
  function pickHtmlThumbHref(doc) {
    const meta = doc.querySelector('meta[property="og:image"], meta[name="og:image"], meta[name="twitter:image"], meta[property="twitter:image"]');
    const mc = meta && meta.getAttribute('content');
    if (mc && mc.trim()) return mc.trim();
    const apple = doc.querySelector('link[rel~="apple-touch-icon"]');
    const ah = apple && apple.getAttribute('href');
    if (ah && ah.trim()) return ah.trim();
    const icons = Array.prototype.filter.call(doc.querySelectorAll('link[rel]'),
      l => /(^|\s)(shortcut\s+)?icon(\s|$)/i.test(l.getAttribute('rel') || ''));
    icons.sort((a, b) => (parseInt(b.getAttribute('sizes')) || 0) - (parseInt(a.getAttribute('sizes')) || 0));
    const ih = icons[0] && icons[0].getAttribute('href');
    return (ih && ih.trim()) || null;
  }
  // Resolve an href from an HTML file → { data } (inline), { path } (sibling OPFS file), or
  // null (external URL, skipped to stay offline). Relative paths resolve against the file's dir.
  function resolveHref(basePath, href) {
    if (/^data:/i.test(href)) return { data: href };
    if (/^[a-z][a-z0-9+.\-]*:/i.test(href) || href.startsWith('//')) return null;   // http(s):/mailto:/protocol-relative → external
    let rel;
    if (href[0] === '/') rel = href.replace(/^\/+/, '');
    else {
      const segs = basePath.includes('/') ? basePath.slice(0, basePath.lastIndexOf('/')).split('/').filter(Boolean) : [];
      for (const s of href.split('/')) { if (s === '' || s === '.') continue; if (s === '..') segs.pop(); else segs.push(s); }
      rel = segs.join('/');
    }
    return { path: rel.replace(/[?#].*$/, '') };
  }
  // Icon metadata from an HTML file's <head> text, for sharing.js, which reads only
  // the first KB of a team-hub file (installed packages aren't kept on disk).
  // → { tint, data? | path? } (path relative to basePath's folder) or null.
  Pins.thumbFromHtml = (text, basePath) => {
    try {
      const doc = new DOMParser().parseFromString(text, 'text/html');
      const tint = (doc.querySelector('meta[name="theme-color"]') || {}).content || null;
      const href = pickHtmlThumbHref(doc);
      const r = href ? resolveHref(basePath, href) : null;
      return { tint, data: (r && r.data) || null, path: (r && r.path) || null };
    } catch (_) { return null; }
  };
  // Resolve a thumbnail for `path`. Returns { url?, src?, tint? } or null (→ keep the badge).
  // Results are cached per path|ext and validated against the file's size+mtime stamp, so
  // re-renders (collapse toggles, search keystrokes, sync repaints) paint instantly from
  // the cache instead of flashing placeholder→image on every pass. Cached object URLs are
  // owned by the cache and revoked only on eviction/replacement, never per render.
  const thumbCache = new Map();                    // 'path|ext' → { stamp, res|null }
  const THUMB_CACHE_MAX = 240;
  function cacheGet(key) {
    const e = thumbCache.get(key);
    if (e) { thumbCache.delete(key); thumbCache.set(key, e); }    // LRU refresh
    return e;
  }
  function cacheDrop(e) { if (e && e.res && e.res.url) { try { URL.revokeObjectURL(e.res.url); } catch (_) {} } }
  function cachePut(key, stamp, res) {
    const old = thumbCache.get(key);
    thumbCache.delete(key); thumbCache.set(key, { stamp: stamp, res: res });
    if (old && old.res && old.res.url && !(res && res.url === old.res.url)) cacheDrop(old);
    while (thumbCache.size > THUMB_CACHE_MAX) {
      const oldest = thumbCache.keys().next().value;
      cacheDrop(thumbCache.get(oldest));
      thumbCache.delete(oldest);
    }
  }
  async function loadThumb(path, ext, known) {
    if (!(window.opfs && opfs.resolveDir)) return null;
    // An installed team package isn't on disk until opened: use the icon its
    // metadata recorded (sharing.js) instead of downloading the file for a tile.
    if (path.startsWith('sandpie/shared-installed/') && window.SandpieSharing && SandpieSharing.thumbFor) {
      let local = false;
      try { await getFile(path); local = true; } catch (_) {}
      if (!local) { const t = SandpieSharing.thumbFor(path); return t ? { src: t.src || undefined, tint: t.tint || null } : null; }
    }
    const key = path + '|' + ext;
    try {
      const f = await getFile(path);
      const stamp = f.size + '|' + f.lastModified;
      if (known && known.stamp === stamp) return known.res;       // unchanged since the cached paint
      let res = null;
      if (THUMB_IMG_EXTS.has(ext)) {
        if (f.size <= THUMB_MAX_BYTES) res = { url: await urlForImageFile(f, ext) };
      } else if (ext === 'html' || ext === 'htm') {
        const head = await f.slice(0, Math.min(f.size, HTML_HEAD_BYTES)).text();
        const doc = new DOMParser().parseFromString(head, 'text/html');
        const tint = (doc.querySelector('meta[name="theme-color"]') || {}).content || null;
        const href = pickHtmlThumbHref(doc);
        if (!href) res = { tint };
        else {
          const r = resolveHref(path, href);
          if (!r) res = { tint };                                 // external → badge (+tint), no image
          else if (r.data) res = { src: r.data, tint };
          else {
            const f2 = await getFile(r.path);
            res = f2.size > THUMB_MAX_BYTES ? { tint } : { url: await urlForImageFile(f2, (r.path.split('.').pop() || '').toLowerCase()), tint };
          }
        }
      }
      cachePut(key, stamp, res);
      return res;
    } catch (_) {}
    return null;
  }
  // Apply a resolved thumbnail to a tile's .pin-thumb — swaps the badge for an <img> once it
  // decodes. Safe against stale re-renders (checks isConnected; revokes orphaned object URLs).
  // Lightweight adapter for the Applications board: same offline thumbnail
  // pipeline as the old tile grid, without rendering or executing app content.
  Pins.thumbMarkup = function (path, title) {
    const fname = String(path || '').split('/').pop() || '';
    const ext = fname.includes('.') ? fname.split('.').pop().toLowerCase() : '';
    return tileThumbFor(path, ext, title || fname, null);
  };
  Pins.thumbInto = function (node, path) {
    if (!node) return;
    const fname = String(path || '').split('/').pop() || '';
    const ext = fname.includes('.') ? fname.split('.').pop().toLowerCase() : '';
    applyThumb(node, path, ext);
  };
  function paintThumb(thumbEl, res) {
    if (!thumbEl.isConnected) return;
    // No image resolved: keep the app-icon tile and tint its brand band with the
    // doc's theme-color (instead of flooding the whole tile).
    if (res.tint && !(res.url || res.src)) {
      const band = thumbEl.querySelector('.pin-app-band');
      if (band) band.style.background = res.tint;
      return;
    }
    if (res.tint) thumbEl.style.background = res.tint;
    const src = res.url || res.src;
    if (!src) return;
    const img = document.createElement('img');
    img.className = 'pin-thumb-img'; img.alt = '';
    // An <img> is natively draggable, and Chromium puts 'Files' in the dataTransfer
    // for one it can materialise — so pressing a thumbnail to reorder started a
    // real file drag and raised the "Drop files to attach" overlay instead.
    img.draggable = false;
    img.onload = () => { if (thumbEl.isConnected) { thumbEl.textContent = ''; thumbEl.appendChild(img); thumbEl.classList.add('has-thumb'); } };
    img.src = src;                                // cache-owned URL: never revoked per render
  }
  async function applyThumb(thumbEl, path, ext) {
    const hit = cacheGet(path + '|' + ext);       // instant paint on re-renders: no flash
    if (hit && hit.res) paintThumb(thumbEl, hit.res);
    const res = await loadThumb(path, ext, hit);
    if (!res || !thumbEl.isConnected) return;
    if (!hit || res !== hit.res) paintThumb(thumbEl, res);        // file changed since the cached paint
  }

  /* ── always-present "+Add" tile (opens Settings → Sharing) ───────────── */
  function buildAddTile() {
    const tile = document.createElement('div');
    tile.className = 'pin-tile add-tile';
    tile.title = 'Apps from the team hub';
    const icon = document.createElement('div');
    icon.className = 'add-icon';
    icon.innerHTML = '+<span class="add-count" id="addCount">0</span>';
    const label = document.createElement('div');
    label.className = 'add-label'; label.textContent = 'Add';
    tile.append(icon, label);
    tile.onclick = () => { try { if (window.SandpieSettings) SandpieSettings.open('sharing'); } catch (_) {} };
    return tile;
  }
  async function refreshAddCount() {
    const el = document.getElementById('addCount');
    if (!el) return;
    try {
      if (window.SandpieSharing && SandpieSharing.acceptedList) {
        // Skills aren't pinnable — they live in Settings → Sharing as installed
        // skills — so they don't count toward the +Add (pinnable apps) badge.
        const n = (await SandpieSharing.acceptedList()).filter(g => g.kind !== 'skill').length;
        el.textContent = n;
      }
    } catch (_) {}
  }

  /* ─────────────── home-screen "Pinned" list (rendered into #welcome) ─────────────── */
  function renderHome() {
    // The grid lives in the Apps launcher modal (rail "apps" button →
    // SandpieAppsModal); #homeCenter is only the fallback if that module is
    // missing, so a fresh chat's pane stays empty.
    const host = (window.SandpieAppsModal && SandpieAppsModal.host && SandpieAppsModal.host())
      || document.getElementById('homeCenter') || document.getElementById('messages');
    if (!host) return;
    let box = document.getElementById('pinnedHome');
    if (!box) {
      box = document.createElement('div');
      box.id = 'pinnedHome';
      box.className = 'pinned-home';
      // #messages fallback: its last children are the command panel + sticky
      // composer, so a bare appendChild would put the grid BELOW them.
      if (typeof window.appendContent === 'function') window.appendContent(host, box);
      else host.appendChild(box);
    }
    // A pinned shared app is shown only while the team hub lists it (the hub is the one
    // source of truth; pins are synced config and can name an app deleted long ago).
    const S = window.SandpieSharing;
    const list = Pins.list().filter((p) => !(S && S.isLive && p.startsWith('sandpie/shared-installed/'))
      || S.isLive((/^sandpie\/shared-installed\/([^\/]+)/.exec(p) || [])[1]));
    let installedTitles = null;
    try { installedTitles = JSON.parse(localStorage.getItem('sharing-installed-cache') || 'null'); } catch (_) {}
    const titleFor = (path) => {
      const m = /^sandpie\/shared-installed\/([^\/]+)\//.exec(path);
      if (m && window.SandpieSharing && SandpieSharing.titleOf) { const t = SandpieSharing.titleOf(m[1]); if (t) return t; }
      if (m && Array.isArray(installedTitles)) {
        const hit = installedTitles.find(x => x && x.id === m[1]);
        if (hit && hit.title) return hit.title;
      }
      return null;
    };

    // The grid repaints on every sync pass, longpoll wake and focus. Skip the
    // rebuild when nothing this grid shows has changed: revoking and recreating
    // the thumbnails made every tile flash on each pass. thumbRevFor is the
    // cheap identity of a team app's thumbnail (its hub revision); local pins
    // are covered by the pin list itself.
    const thumbRevOf = (p) => {
      const m = /^sandpie\/shared-installed\/([^\/]+)\//.exec(p);
      return (m && window.SandpieSharing && SandpieSharing.thumbRevFor) ? SandpieSharing.thumbRevFor(p) : null;
    };
    let gridSig = '';
    try { gridSig = JSON.stringify([list, list.map((p) => [titleFor(p) || '', thumbRevOf(p)])]); } catch (_) {}
    if (gridSig && gridSig === _lastGridSig && box.querySelector('.pin-grid')) return;
    _lastGridSig = gridSig;
    box.textContent = '';
    box.style.display = '';
    const addTile = buildAddTile();
    // ALWAYS render a .pin-grid — the +Add tile must have a grid parent even
    // when it is the only item (zero pins), so it lays out like a real tile.
    const grid = document.createElement('div');
    grid.className = 'pin-grid';
    if (!list.length) {
      grid.appendChild(addTile);
      box.appendChild(grid);
      wireReorder(grid);
      refreshAddCount();
      return;
    }

    // App-style grid of tiles (phone home-screen feel): thumbnail placeholder +
    // short label (filename, no path, no extension). Click a tile → open in viewer.
    // Shared/team pins point at a file inside the package
    // (sandpie/shared-installed/<id>/<file>). Show the FOLDER name instead of the
    // file basename — consistent with the Shared with me / Team artifacts lists.
    // The installed mirror (written by sharing.js renderHome) maps id → title.
    for (const path of list) {
      const fname = path.split('/').pop();
      const dot = fname.lastIndexOf('.');
      const folderTitle = titleFor(path);
      const shortName = folderTitle || (dot > 0 ? fname.slice(0, dot) : fname);   // folder name, else basename minus ext
      const ext = dot > 0 ? fname.slice(dot + 1).toLowerCase() : '';

      const tile = document.createElement('div');
      tile.className = 'pin-tile';
      tile.title = path;

      const open = document.createElement('button');
      open.className = 'pin-tile-btn';
      open.onclick = () => { try { if (window.opfs && opfs.openFile) opfs.openFile(path, fname); } catch (_) {} };

      // Thumbnail PLACEHOLDER — real per-file thumbnails are TODO. For now a rounded
      // "app icon" tile showing the file's extension; data-ext lets a future
      // thumbnailer target it, and .has-thumb (unused yet) will swap in an <img>.
      const thumb = document.createElement('div');
      thumb.className = 'pin-thumb';
      thumb.dataset.ext = ext;
      // App-icon tile (option A): thematic SVG + type tag + brand band.
      // applyThumb swaps in a real thumbnail (og:image / favicon / image file)
      // when one resolves, and otherwise tints the band with theme-color.
      thumb.innerHTML = tileThumbFor(path, ext, folderTitle || shortName, null);
      open.appendChild(thumb);
      applyThumb(thumb, path, ext);   // async: swaps in a real thumbnail if one can be resolved

      const label = document.createElement('div');
      label.className = 'pin-tile-label';
      label.textContent = shortName;

      const unpin = document.createElement('button');
      unpin.className = 'pin-tile-unpin';
      unpin.title = 'Unpin';
      unpin.textContent = '✕';
      unpin.onclick = (e) => { e.stopPropagation(); Pins.remove(path); };

      tile.append(open, label, unpin);
      tile.dataset.path = path;
      grid.appendChild(tile);
    }
    grid.appendChild(buildAddTile());
    box.appendChild(grid);
    wireReorder(grid);
    refreshAddCount();
  }

  /* ─────────────── drag to reorder ───────────────
     Pointer Events rather than HTML5 drag-and-drop, because DnD does not fire on
     touch and the grid is used on phones. Mouse starts dragging after a few pixels
     of movement; touch requires a short hold first, so an ordinary swipe still
     scrolls the page. While dragging we preventDefault on touchmove (needs a
     non-passive listener) — that is what actually stops the scroll, since changing
     touch-action mid-gesture has no effect. */
  const DRAG_SLOP = 6;        // px before a mouse press counts as a drag
  const TOUCH_HOLD = 220;     // ms to hold before a touch starts dragging
  function wireReorder(grid) {
    let tile = null, dragging = false, holdTimer = null, startX = 0, startY = 0, moved = false;

    const cleanup = () => {
      clearTimeout(holdTimer); holdTimer = null;
      if (tile) tile.classList.remove('pin-dragging');
      grid.classList.remove('pin-reordering');
      tile = null; dragging = false; moved = false;
    };
    const begin = (pointerId) => {
      if (!tile || dragging) return;
      dragging = true;
      // Capture only NOW, never on pointerdown. While the grid holds the capture,
      // pointerdown and pointerup both target the grid, so the browser fires click
      // on the grid instead of the tile's button — which silently killed opening a
      // pinned file by clicking it.
      if (pointerId != null) { try { grid.setPointerCapture(pointerId); } catch (_) {} }
      tile.classList.add('pin-dragging');
      grid.classList.add('pin-reordering');
    };
    // Insert the dragged tile before or after whichever tile the pointer is over,
    // picking the side by the midpoint so the swap feels like it follows the cursor.
    const moveOver = (x, y) => {
      const el = document.elementFromPoint(x, y);
      const over = el && el.closest ? el.closest('.pin-tile') : null;
      if (!over || over === tile || over.parentNode !== grid) return;
      const r = over.getBoundingClientRect();
      const after = (x - r.left) > r.width / 2;
      grid.insertBefore(tile, after ? over.nextSibling : over);
    };
    // `click` fires AFTER pointerup, by which point cleanup() has reset state — so
    // the suppression flag has to outlive it. Cleared on the next task.
    let suppressClick = false;
    const commit = () => {
      if (dragging) {
        const order = [...grid.querySelectorAll('.pin-tile')].map(t => t.dataset.path).filter(Boolean);
        Pins.reorder(order);   // fires sandpie-pins-changed → renderHome repaints from the new order
      }
      if (moved) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
      cleanup();
    };
    grid.addEventListener('click', (e) => { if (suppressClick) { e.preventDefault(); e.stopPropagation(); } }, true);

    // Belt and braces for the same problem: anything inside the grid that the
    // browser considers draggable (a thumbnail, a selected label) must never start
    // a native HTML5 drag. One suppressed dragstart covers every such element,
    // including ones added later by the async thumbnailer.
    grid.addEventListener('dragstart', (e) => { e.preventDefault(); e.stopPropagation(); });
    grid.addEventListener('pointerdown', (e) => {
      if (e.button != null && e.button !== 0) return;
      const t = e.target.closest ? e.target.closest('.pin-tile') : null;
      if (!t || (e.target.closest && e.target.closest('.pin-tile-unpin'))) return;
      tile = t; startX = e.clientX; startY = e.clientY; moved = false;
      // No pointer capture here — see begin(). A plain click must reach the tile.
      if (e.pointerType === 'touch') { const id = e.pointerId; holdTimer = setTimeout(() => begin(id), TOUCH_HOLD); }
    });
    grid.addEventListener('pointermove', (e) => {
      if (!tile) return;
      if (Math.abs(e.clientX - startX) > DRAG_SLOP || Math.abs(e.clientY - startY) > DRAG_SLOP) {
        moved = true;
        if (!dragging && e.pointerType !== 'touch') begin(e.pointerId);
        // A touch that moves before the hold elapses is a scroll, not a drag.
        if (!dragging && e.pointerType === 'touch') { clearTimeout(holdTimer); cleanup(); return; }
      }
      if (dragging) moveOver(e.clientX, e.clientY);
    });
    // Non-passive: preventDefault here is what keeps the page still mid-drag.
    grid.addEventListener('touchmove', (e) => { if (dragging) e.preventDefault(); }, { passive: false });
    grid.addEventListener('pointerup', commit);
    grid.addEventListener('pointercancel', cleanup);
  }

  function init() {
    renderHome();
    Pins.subscribe(renderHome);
    refreshFromDisk();                                  // reconcile with the synced OPFS file at boot
    window.addEventListener('focus', refreshFromDisk);  // pick up pins.json pulled from another device
    // The +Add badge follows the team hub (sharing.js dispatches on change).
    window.addEventListener('sandpie-shares-changed', refreshAddCount);
    window.addEventListener('sandpie-shares-changed', renderHome);   // a shared app's tile follows the hub listing
    try { if (window.Sandpie && Sandpie.events && Sandpie.events.on) Sandpie.events.on('sync:done', refreshAddCount); } catch (_) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
