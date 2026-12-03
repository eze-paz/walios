/* =============================================================================
   files-modal.js — search-native recent timeline + classic Files explorer.
   The timeline is the default. It reads local OPFS metadata and merges cloud
   placeholders without downloading file bodies; the existing explorer remains
   available for folder navigation, grid view, multi-select, and file actions.
   ============================================================================= */
(function () {
  'use strict';
  const _ctxT = (s, v) => (window.SandpieLanguage && SandpieLanguage.t) ? SandpieLanguage.t(s, v) : s;
  const MODE_KEY = 'sandpie-files-mode';
  const GROUP_PREVIEW = 2;
  const TYPES = [
    ['all', 'All files'],
    ['docx', 'DOCX'],
    ['pptx', 'PPTX'],
    ['xlsx', 'XLSX'],
    ['pdf', 'PDF'],
    ['html', 'HTML'],
    ['images', 'Images'],
    ['code', 'Code'],
    ['other', 'OTHER'],
  ];
  const EXT_TYPES = {
    docx: 'doc docx odt'.split(' '),
    pptx: 'ppt pptx odp'.split(' '),
    xlsx: 'xls xlsx xlsm ods numbers'.split(' '),
    pdf: 'pdf'.split(' '),
    html: 'html htm'.split(' '),
    images: 'png jpg jpeg gif webp svg bmp ico avif'.split(' '),
    other: 'txt md markdown rtf csv json jsonl xml yaml yml toml log sql db sqlite sqlite3 parquet'.split(' '),
    code: 'js mjs cjs ts jsx tsx py css scss java c h cpp hpp cs go rs rb php sh bat ps1 project st'.split(' '),
  };
  const EXT_LOOKUP = new Map();
  for (const [type, exts] of Object.entries(EXT_TYPES)) for (const ext of exts) EXT_LOOKUP.set(ext, type);
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
  const dayYearFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const timeFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

  let allFiles = [];
  let items = [];
  let selectedKey = '';
  let query = '';
  let type = 'all';
  let generation = 0;
  let previousFocus = null;
  const expanded = new Set();

  function el(id) { return document.getElementById(id); }
  function mode() { return localStorage.getItem(MODE_KEY) === 'classic' ? 'classic' : 'recent'; }
  function isOpen() { const m = el('filesModal'); return !!m && m.style.display !== 'none'; }
  function isTimeline() { return isOpen() && mode() === 'recent'; }
  function extOf(name) {
    const base = String(name || '').split('/').pop();
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  }
  function fileType(file) { return EXT_LOOKUP.get(file.ext) || 'other'; }
  function typeBadge(file) { const ext = (file.ext || 'FILE').toUpperCase(); return ext.length > 5 ? ext.slice(0, 5) : ext; }
  function folderOf(path) {
    const parts = String(path).split('/'); parts.pop();
    return '/' + parts.join('/');
  }
  function visiblePath(path) {
    const parts = String(path).replace(/^\/+/, '').split('/');
    if (!parts[0] || parts.some((p) => p.startsWith('.'))) return false;
    // The classic explorer still exposes Sandpie's system area when requested.
    // The recent view is for user work, not conversations, memories, or secrets.
    if (parts[0] === 'sandpie') return parts[1] === 'artifacts';
    return true;
  }

  function ensureDom() {
    if (el('filesModal')) return;
    const wrap = document.createElement('div');
    wrap.className = 'files-modal';
    wrap.id = 'filesModal';
    wrap.style.display = 'none';
    wrap.innerHTML =
      '<div class="fm-panel" role="dialog" aria-modal="true" aria-label="Files">' +
        '<div class="fm-recent-view" id="fmRecentView">' +
          '<div class="sm-srow fm-searchrow">' +
            '<svg class="sm-mag" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
            '<input id="fmSearch" type="search" placeholder="Search files by name, folder, or type…" aria-label="Search files" aria-controls="fmResults" aria-autocomplete="list" autocomplete="off" spellcheck="false">' +
            '<span class="fm-viewlabel">Recent</span>' +
            '<button class="fm-close-btn" id="fmRecentClose" title="Close (Esc)" aria-label="Close files">✕</button>' +
          '</div>' +
          '<div class="fm-filterbar" id="fmFilters" aria-label="Filter by file type"></div>' +
          '<div class="sm-results fm-results" id="fmResults" role="listbox" aria-label="Recently edited files"></div>' +
          '<div class="fm-recent-foot fm-foot">' +
            '<span id="fmCount"></span><span class="fm-sp"></span>' +
            '<button id="fmUpload">Upload</button><button id="fmNewFile">New file</button>' +
          '</div>' +
        '</div>' +
        '<div class="fm-classic-view" id="fmClassicView" hidden>' +
          '<div class="fm-title">' +
            '<button class="fm-back-recent" id="fmBackRecent" title="Back to recent files"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span><span>Back to recent files</span></button>' +
            '<button class="fm-close-btn" id="fmClassicClose" title="Close (Esc)" aria-label="Close files">✕</button>' +
          '</div>' +
          '<div class="fm-nav">' +
            '<button class="fm-ic" id="fmUp" title="Up"><span class="material-symbols-outlined">arrow_upward</span></button>' +
            '<input id="opfsPath" value="/" spellcheck="false" aria-label="Folder path">' +
            '<button class="fm-ic" id="fmViewList" title="List view"><span class="material-symbols-outlined">view_list</span></button>' +
            '<button class="fm-ic" id="fmViewGrid" title="Grid view"><span class="material-symbols-outlined">grid_view</span></button>' +
          '</div>' +
          '<div class="fm-body"><ul class="fs-list" id="fileList"></ul></div>' +
          '<div class="fm-foot">' +
            '<span>Classic explorer · folders first</span><span class="fm-sp"></span>' +
            '<button id="fmClassicUpload">Upload</button><button id="fmNewFolder">New folder</button><button id="fmClassicNewFile">New file</button>' +
          '</div>' +
        '</div>' +
        '<div id="persistBanner" class="persist-banner" style="display:none">' +
          '<span class="persist-icon" id="persistIcon"></span><span class="persist-msg" id="persistMsg"></span>' +
          '<button class="persist-btn ghost" id="persistBtn" style="display:none">Protect files</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);

    el('fmRecentClose').onclick = close;
    el('fmClassicClose').onclick = close;
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
    el('fmUp').onclick = () => window.opfsUp();
    el('fmBackRecent').onclick = () => setMode('recent');
    const syncViewBtns = () => {
      const grid = localStorage.getItem('sandpie-files-view') === 'grid';
      el('fmViewList').classList.toggle('fm-view-on', !grid);
      el('fmViewGrid').classList.toggle('fm-view-on', grid);
    };
    el('fmViewList').onclick = () => { localStorage.setItem('sandpie-files-view', 'list'); syncViewBtns(); opfs.refreshFileList(); };
    el('fmViewGrid').onclick = () => { localStorage.setItem('sandpie-files-view', 'grid'); syncViewBtns(); opfs.refreshFileList(); };
    el('fmUpload').onclick = el('fmClassicUpload').onclick = () => opfs.promptUpload(window.opfsCurrentPath());
    el('fmNewFolder').onclick = () => opfs.createFolder();
    el('fmNewFile').onclick = el('fmClassicNewFile').onclick = () => opfs.createFile();

    const pathEl = el('opfsPath');
    pathEl.addEventListener('change', () => opfs.refreshFileList());
    pathEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') opfs.refreshFileList(); });
    el('fileList').addEventListener('contextmenu', (ev) => {
      if (ev.target.closest('li')) return;
      ev.preventDefault();
      opfs.showContextMenu(ev.clientX, ev.clientY, [
        { label: _ctxT('Upload files'), action: () => opfs.promptUpload(window.opfsCurrentPath()) },
        { label: _ctxT('New folder'), action: () => opfs.createFolder() },
        { label: _ctxT('New file'), action: () => opfs.createFile() },
      ]);
    });

    el('fmSearch').addEventListener('input', () => {
      query = el('fmSearch').value;
      selectedKey = '';
      renderTimeline();
    });
    el('fmSearch').addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter') return;
      const index = items.findIndex((item) => item.key === selectedKey);
      if (e.key === 'Enter') { e.preventDefault(); if (index >= 0) openItem(items[index]); return; }
      e.preventDefault();
      if (!items.length) return;
      const next = e.key === 'ArrowDown' ? (index + 1 + items.length) % items.length : (index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length);
      selectedKey = items[next].key;
      applySelection(true);
    });
    el('fmResults').addEventListener('click', (e) => {
      const classic = e.target.closest('[data-fm-classic]');
      if (classic) { setMode('classic'); return; }
      const clear = e.target.closest('[data-fm-clear]');
      if (clear) { clearFilters(); return; }
      const more = e.target.closest('.fm-more');
      if (more) {
        const group = more.dataset.group;
        if (expanded.has(group)) expanded.delete(group); else expanded.add(group);
        selectedKey = ''; renderTimeline(); return;
      }
      const row = e.target.closest('.fm-file-row');
      if (row) openItem(items[Number(row.dataset.i)]);
    });
    el('fmResults').addEventListener('mousemove', (e) => {
      const row = e.target.closest('.fm-file-row');
      if (!row) return;
      const item = items[Number(row.dataset.i)];
      if (item && selectedKey !== item.key) { selectedKey = item.key; applySelection(false); }
    });
    el('fmResults').addEventListener('contextmenu', (e) => {
      const row = e.target.closest('.fm-file-row');
      if (!row) return;
      e.preventDefault();
      const item = items[Number(row.dataset.i)];
      if (item) { selectedKey = item.key; applySelection(false); showFileMenu(e, item); }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isOpen()) { e.preventDefault(); e.stopPropagation(); close(); }
    });
  }

  async function collectFiles(id) {
    const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
    const state = sp && sp.getState ? (sp.getState() || {}) : {};
    // Local files + the workspace's top level from the cloud; deeper cloud-only files show
    // in the explorer when their folder is opened (never a walk of the whole workspace).
    let cloud = {};
    try { cloud = (sp && sp.lsDir ? await sp.lsDir('', { recursive: false }) : null) || {}; }
    catch (e) {
      console.warn('[files] cloud listing failed:', e && e.message);
      try { window.opfs && opfs._toast && opfs._toast(_ctxT("Couldn't reach your cloud storage — only files on this device are shown."), 5000); } catch (_) {}
    }
    const found = new Map();
    const add = (path, local, handle, remoteMeta) => {
      path = String(path || '').replace(/^\/+/, '');
      if (!visiblePath(path)) return;
      const key = path.toLowerCase();
      let item = found.get(key);
      if (!item) {
        const name = path.split('/').pop();
        item = { key, path, name, ext: extOf(name), local: false, handle: null, mtime: 0, size: 0 };
        found.set(key, item);
      }
      if (local) { item.local = true; item.handle = handle || item.handle; item.path = path; item.name = path.split('/').pop(); }
      if (remoteMeta) {
        const cloudTime = Date.parse(remoteMeta.cloudMtime || remoteMeta.serverModified || remoteMeta.modified || '') || 0;
        item.mtime = Math.max(item.mtime, cloudTime);
        if (remoteMeta.size != null && Number.isFinite(Number(remoteMeta.size))) item.size = Number(remoteMeta.size);
      }
    };

    const walk = async (dirPath) => {
      let dir;
      try { dir = await opfs.resolveDir(String(dirPath).split('/').filter(Boolean)); }
      catch (_) { return; }
      for await (const [name, handle] of dir.entries()) {
        if (id !== generation) return;
        const full = dirPath ? dirPath + '/' + name : name;
        if (handle.kind === 'directory') {
          if (visiblePath(full + '/x')) await walk(full);
        } else add(full, true, handle, null);
      }
    };
    await walk('');
    for (const [path, meta] of Object.entries(state)) add(path, false, null, meta);
    for (const [path, meta] of Object.entries(cloud)) {
      if (!meta || meta.kind === 'folder') continue;
      add(path, false, null, meta);
    }
    if (window.SandpieSharing && SandpieSharing.index) {
      try { for (const entry of SandpieSharing.index()) add(entry.path, false, null, entry); } catch (_) {}
    }

    const localItems = [...found.values()].filter((item) => item.handle);
    let cursor = 0;
    const statWorker = async () => {
      while (cursor < localItems.length && id === generation) {
        const item = localItems[cursor++];
        try {
          const file = await item.handle.getFile();
          item.size = file.size;
          item.mtime = Math.max(item.mtime, file.lastModified || 0);
        } catch (_) { /* cloud metadata, if any, remains visible */ }
        delete item.handle;
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, localItems.length) }, statWorker));
    if (id !== generation) return null;
    return [...found.values()].map((item) => { delete item.handle; return item; })
      .sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  }

  async function refreshTimeline() {
    ensureDom();
    if (mode() !== 'recent') return opfs.refreshFileList();
    const id = ++generation;
    items = []; selectedKey = '';
    el('fmResults').innerHTML = '<div class="fm-empty"><span class="sm-spinner" aria-hidden="true"></span><span>Finding recently edited files…</span></div>';
    el('fmCount').textContent = 'Scanning files…';
    try {
      const files = await collectFiles(id);
      if (id !== generation) return;
      allFiles = files || [];
      renderFilters();
      renderTimeline();
    } catch (error) {
      if (id !== generation) return;
      allFiles = []; items = [];
      el('fmResults').innerHTML = '<div class="fm-empty"><strong>Could not read file dates</strong><span>' + esc(error.message || error) + '</span><button data-fm-classic>Classic explorer</button></div>';
      el('fmCount').textContent = '';
    }
  }

  function queryTokens() { return norm(query).split(/\s+/).filter(Boolean); }
  function matchesQuery(file, tokens) {
    if (!tokens.length) return true;
    const haystack = norm(file.path + ' ' + file.ext + ' ' + fileType(file));
    return tokens.every((token) => haystack.includes(token));
  }
  function visibleFiles() {
    const tokens = queryTokens();
    return allFiles.filter((file) => (type === 'all' || fileType(file) === type) && matchesQuery(file, tokens));
  }
  function renderFilters() {
    const counts = new Map(TYPES.map(([id]) => [id, 0]));
    const tokens = queryTokens();
    for (const file of allFiles) if (matchesQuery(file, tokens)) {
      counts.set('all', counts.get('all') + 1);
      const fileTypeValue = fileType(file);
      if (counts.has(fileTypeValue)) counts.set(fileTypeValue, counts.get(fileTypeValue) + 1);
    }
    el('fmFilters').innerHTML = TYPES.map(([id, label]) =>
      '<button class="fm-chip' + (type === id ? ' active' : '') + '" data-type="' + id + '" aria-pressed="' + (type === id) + '">' + esc(_ctxT(label)) +
      (id === 'all' ? '<span class="fm-chip-count">' + counts.get('all') + '</span>' : '') + '</button>'
    ).join('') + '<span class="fm-filter-sp"></span><button class="fm-classic-btn" id="fmClassicBtn">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 7.5h6l2-2h10v13H3z"/></svg>Classic explorer</button>';
    el('fmFilters').querySelectorAll('[data-type]').forEach((button) => {
      button.onclick = () => { type = button.dataset.type; selectedKey = ''; expanded.clear(); renderFilters(); renderTimeline(); };
    });
    el('fmClassicBtn').onclick = () => setMode('classic');
  }
  function markHtml(text) {
    text = String(text || '');
    const normalized = norm(text), ranges = [];
    for (const token of queryTokens()) {
      let i = 0;
      while (token && (i = normalized.indexOf(token, i)) !== -1) { ranges.push([i, i + token.length]); i += token.length; }
    }
    if (!ranges.length) return esc(text);
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const range of ranges) {
      const last = merged[merged.length - 1];
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]); else merged.push(range.slice());
    }
    let html = '', pos = 0;
    for (const [a, b] of merged) { html += esc(text.slice(pos, a)) + '<mark>' + esc(text.slice(a, b)) + '</mark>'; pos = b; }
    return html + esc(text.slice(pos));
  }
  function fileGroups(files) {
    const now = new Date();
    const today = new Date(now); today.setHours(0, 0, 0, 0);
    const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
    const week = new Date(today); week.setDate(week.getDate() - ((week.getDay() + 6) % 7));
    const weekEnd = new Date(week); weekEnd.setDate(weekEnd.getDate() + 6);
    const buckets = { today: [], yesterday: [], week: [], earlier: [] };
    for (const file of files) {
      if (file.mtime >= today.getTime()) buckets.today.push(file);
      else if (file.mtime >= yesterday.getTime()) buckets.yesterday.push(file);
      else if (file.mtime >= week.getTime()) buckets.week.push(file);
      else buckets.earlier.push(file);
    }
    return [
      ['today', 'Today', dayFmt.format(today), buckets.today],
      ['yesterday', 'Yesterday', dayFmt.format(yesterday), buckets.yesterday],
      ['week', 'This week', dayFmt.format(week) + '–' + dayFmt.format(weekEnd), buckets.week],
      ['earlier', 'Earlier', 'Older activity', buckets.earlier],
    ];
  }
  function itemTime(file, group) {
    if (!file.mtime) return '—';
    const date = new Date(file.mtime);
    if (group === 'today' || group === 'yesterday') return timeFmt.format(date);
    return (date.getFullYear() === new Date().getFullYear() ? dayFmt : dayYearFmt).format(date);
  }
  function renderTimeline() {
    const results = el('fmResults');
    if (!results || mode() !== 'recent') return;
    const files = visibleFiles();
    const filtering = !!query.trim() || type !== 'all';
    items = [];
    let html = '';
    for (const [group, label, sublabel, values] of fileGroups(files)) {
      if (!values.length) continue;
      const capped = !filtering && !expanded.has(group) && values.length > GROUP_PREVIEW;
      const rows = capped ? values.slice(0, GROUP_PREVIEW) : values;
      let rowsHtml = '';
      for (const file of rows) {
        const index = items.push(file) - 1;
        rowsHtml += '<div class="fm-file-row" data-i="' + index + '" role="option" aria-selected="false" title="' + esc(file.path) + '">' +
          '<span class="fm-type-badge" aria-hidden="true">' + esc(typeBadge(file)) + '</span>' +
          '<span class="fm-file-main"><span class="fm-file-title">' + markHtml(file.name) + '</span>' +
          '<span class="fm-file-path">' + markHtml(folderOf(file.path)) + '</span></span>' +
          '<span class="fm-file-time">' + esc(itemTime(file, group)) + '<span class="fm-file-size">' + esc(opfs.formatSize(file.size) || '0B') + '</span></span></div>';
      }
      html += '<section class="fm-time-section"><div class="fm-time-label">' + esc(label) + '<span>' + esc(sublabel) + ' · ' + values.length + '</span></div>' +
        '<div class="fm-file-rows" role="group" aria-label="' + esc(label) + ' files">' + rowsHtml + '</div>';
      if (!filtering && values.length > GROUP_PREVIEW) {
        const isExpanded = expanded.has(group);
        html += '<button class="fm-more" data-group="' + group + '" aria-expanded="' + isExpanded + '">' + (isExpanded ? 'Show fewer' : 'Show ' + (values.length - GROUP_PREVIEW) + ' more') + '</button>';
      }
      html += '</section>';
    }
    if (!files.length) {
      html = '<div class="fm-empty"><strong>' + (allFiles.length ? 'No files match' : 'No files yet') + '</strong><span>' +
        (allFiles.length ? 'Try a different name or file type.' : 'Upload or create a file to start your timeline.') + '</span>' +
        (allFiles.length ? '<button data-fm-clear>Clear filters</button>' : '') + '</div>';
    }
    results.innerHTML = html;
    el('fmCount').textContent = files.length + ' ' + (files.length === 1 ? 'file' : 'files') + ' · last edited first';
    renderFilters();
    if (items.length && !items.some((item) => item.key === selectedKey)) selectedKey = items[0].key;
    if (!items.length) selectedKey = '';
    applySelection(false);
  }
  function applySelection(scroll) {
    const rows = [...el('fmResults').querySelectorAll('.fm-file-row')];
    for (const row of rows) {
      const on = items[Number(row.dataset.i)] && items[Number(row.dataset.i)].key === selectedKey;
      row.classList.toggle('sel', on);
      row.setAttribute('aria-selected', String(on));
      row.id = 'fmOption' + row.dataset.i;
      if (on) {
        el('fmSearch').setAttribute('aria-activedescendant', row.id);
        if (scroll) row.scrollIntoView({ block: 'nearest' });
      }
    }
    if (!selectedKey) el('fmSearch').removeAttribute('aria-activedescendant');
  }
  function clearFilters() {
    query = ''; type = 'all'; expanded.clear(); selectedKey = '';
    el('fmSearch').value = '';
    renderFilters(); renderTimeline(); el('fmSearch').focus();
  }
  function openItem(item) {
    if (!item) return;
    close();
    opfs.openFile(item.path, item.name);
  }
  function showInClassic(path) {
    const parent = folderOf(path).replace(/^\/+/, '');
    el('opfsPath').value = '/' + parent;
    setMode('classic');
  }
  function showFileMenu(event, item) {
    const menu = [
      { info: true, label: item.path },
      { label: _ctxT('Open'), action: () => openItem(item) },
      { label: _ctxT('Show in classic explorer'), action: () => showInClassic(item.path) },
      { label: _ctxT('Copy path'), action: () => { navigator.clipboard.writeText(item.path).catch(() => {}); } },
    ];
    if (window.SandpieSharing && !item.path.startsWith('sandpie/shared-incoming')) {
      menu.push({ label: '🔗 ' + _ctxT('Share…'), action: () => SandpieSharing.shareDialog(item.path, 'artifact') });
    }
    menu.push({ label: _ctxT('Rename file'), action: () => opfs.renameEntry(item.path, 'file') });
    if (window.SandpiePins) {
      const pinned = SandpiePins.isPinned(item.path);
      menu.push({ label: '📌 ' + _ctxT(pinned ? 'Unpin file' : 'Pin file'), action: () => SandpiePins.toggle(item.path) });
    }
    menu.push({ label: _ctxT('Download'), action: async () => {
      try {
        let bytes;
        try { bytes = await opfs.readBytes(item.path); }
        catch (error) {
          if (error.name !== 'NotFoundError') throw error;
          const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
          if (sp && sp.hydrate) await sp.hydrate(item.path);
          bytes = await opfs.readBytes(item.path);
        }
        const url = URL.createObjectURL(new Blob([bytes]));
        const a = document.createElement('a'); a.href = url; a.download = item.name; a.style.display = 'none';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (error) { console.error('[files] download failed:', error); }
    } });
    menu.push({ label: _ctxT('Delete'), danger: true, action: async () => {
      try { await opfs.remove(item.path); } catch (_) {}
      if (window.Sandpie) Sandpie.events.emit('file:deleted', item.path);
      try { const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null; if (sp && sp.forget) sp.forget(item.path); } catch (_) {}
      await refreshTimeline();
    } });
    opfs.showContextMenu(event.clientX, event.clientY, menu);
  }

  function syncMode() {
    const recent = mode() === 'recent';
    el('fmRecentView').hidden = !recent;
    el('fmClassicView').hidden = recent;
    el('filesModal').classList.toggle('fm-is-classic', !recent);
    if (!recent) {
      const grid = localStorage.getItem('sandpie-files-view') === 'grid';
      el('fmViewList').classList.toggle('fm-view-on', !grid);
      el('fmViewGrid').classList.toggle('fm-view-on', grid);
    }
  }
  function setMode(next) {
    localStorage.setItem(MODE_KEY, next === 'classic' ? 'classic' : 'recent');
    generation++;
    syncMode();
    if (mode() === 'recent') { renderFilters(); refreshTimeline(); requestAnimationFrame(() => el('fmSearch').focus()); }
    else opfs.refreshFileList();
  }
  function open() {
    ensureDom();
    if (isOpen()) return;
    previousFocus = document.activeElement;
    query = ''; type = 'all'; selectedKey = ''; expanded.clear();
    el('fmSearch').value = '';
    el('filesModal').style.display = 'flex';
    syncMode();
    if (mode() === 'recent') { renderFilters(); refreshTimeline(); requestAnimationFrame(() => el('fmSearch').focus()); }
    else opfs.refreshFileList();
    try { if (window.sandpiePersistence && sandpiePersistence.check) sandpiePersistence.check(); } catch (_) {}
  }
  function close() {
    const modal = el('filesModal');
    if (!modal || !isOpen()) return;
    generation++;
    modal.style.display = 'none';
    if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') previousFocus.focus();
    previousFocus = null;
  }

  window.SandpieFilesModal = { open, close, refresh: refreshTimeline, refreshTimeline, isTimeline };
})();
