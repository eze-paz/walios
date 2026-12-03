// search-modal.js — unified local search (Ctrl/Cmd+K, sidebar/rail search).
// Titles, message content, touched files, settings panels, and live memories run
// concurrently. Chat hits merge by id. No cloud hydration: content/files read
// only metadata and conversation bodies already present in OPFS.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const SOURCES = ['chats', 'files', 'memories', 'settings'];
  const PREVIEW_LIMITS = { chats: 2, files: 1, memories: 1, settings: 1 };
  const CONV_DIR = 'sandpie/conversations';
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const matches = (text, tokens) => { const n = norm(text); return tokens.every((t) => n.includes(t)); };
  const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

  let generation = 0;
  let debounceTimer = 0;
  let renderFrame = 0;
  let tokens = [];
  let chatParts = 0;
  let pending = new Set();
  let results = freshResults();
  let metaCache = new Map();
  let items = [];
  let selectedKey = '';
  const expanded = { chats: false, files: false, memories: false, settings: false };
  let previousFocus = null;
  let abortArchive = null;

  function freshResults() {
    return { chats: new Map(), files: new Map(), settings: new Map(), memories: new Map() };
  }
  function isCurrent(id) { return id === generation && isOpen(); }

  // Ranges are found in normalized text but sliced from the original, preserving
  // diacritics and escaping all user/document text before adding <mark>.
  function markHtml(text) {
    text = String(text || '');
    const n = norm(text), ranges = [];
    for (const t of tokens) {
      let i = 0;
      while (t && (i = n.indexOf(t, i)) !== -1) { ranges.push([i, i + t.length]); i += t.length; }
    }
    if (!ranges.length) return esc(text);
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const r of ranges) {
      const last = merged[merged.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push(r.slice());
    }
    let html = '', pos = 0;
    for (const [a, b] of merged) {
      html += esc(text.slice(pos, a)) + '<mark>' + esc(text.slice(a, b)) + '</mark>';
      pos = b;
    }
    return html + esc(text.slice(pos));
  }

  function snippet(text) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    const n = norm(clean);
    let first = -1;
    for (const t of tokens) {
      const i = n.indexOf(t);
      if (i >= 0 && (first < 0 || i < first)) first = i;
    }
    if (first < 0) first = 0;
    const start = Math.max(0, first - 72);
    const end = Math.min(clean.length, Math.max(first + 170, start + 220));
    return (start ? '…' : '') + clean.slice(start, end).trim() + (end < clean.length ? '…' : '');
  }

  // Last activity is shown in the same local-time style as the approved mock.
  // Legacy archive fallbacks may carry only an id with an embedded timestamp.
  function chatActivity(value) {
    const raw = String(value || '');
    let date = new Date(raw);
    if (!Number.isFinite(date.getTime())) {
      const match = raw.match(/(\d{4}-\d{2}-\d{2})(?:[T ](\d{2})-(\d{2})(?:-(\d{2}))?)?/);
      if (!match) return null;
      date = new Date(match[1] + 'T' + (match[2] || '00') + ':' + (match[3] || '00') + ':' + (match[4] || '00'));
    }
    if (!Number.isFinite(date.getTime())) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const daysAgo = Math.round((today - day) / 86400000);
    const time = String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
    const shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const longMonths = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const label = daysAgo === 0 ? 'Today · ' + time : daysAgo === 1 ? 'Yesterday · ' + time :
      date.getDate() + ' ' + shortMonths[date.getMonth()] + ' ' + date.getFullYear();
    return {
      label,
      datetime: date.toISOString(),
      title: 'Last activity: ' + date.getDate() + ' ' + longMonths[date.getMonth()] + ' ' + date.getFullYear() + ', ' + time,
    };
  }

  function messageText(message) {
    const c = message && message.content;
    if (typeof c === 'string') return c;
    if (!Array.isArray(c)) return '';
    return c.filter((p) => p && (p.type === 'text' || p.type == null) && typeof p.text === 'string')
      .map((p) => p.text).join('\n');
  }
  function firstTextHit(texts) {
    for (const text of texts) if (matches(text, tokens)) return snippet(text);
    return null;
  }

  async function loadChats() {
    if (typeof window.listConversations === 'function') {
      try { return await window.listConversations(); } catch (_) { /* DOM fallback below */ }
    }
    const ul = $('convList');
    if (!ul) return [];
    return [...ul.querySelectorAll('li[data-cid]')].map((li) => ({
      id: li.dataset.cid,
      title: ((li.querySelector('.name') || {}).textContent || '(no title)').replace(/^>\s*/, ''),
      updated: '', pinned: false, archived: false,
    }));
  }
  function readMeta(id) {
    if (!metaCache.has(id)) {
      metaCache.set(id, (async () => {
        // an active chat's meta is in sandpie/config/chats; the old folder covers one not moved over yet
        for (const p of ['sandpie/config/chats/' + id + '.meta.json', CONV_DIR + '/' + id + '.meta.json']) {
          try { return JSON.parse(await window.opfs.read(p)); } catch (_) {}
        }
        return null;
      })());
    }
    return metaCache.get(id);
  }
  async function firstContentHit(chat) {
    if (!window.opfs || typeof window.opfs.read !== 'function') return null;
    const meta = await readMeta(chat.id);
    if (meta && meta.compaction && matches(meta.compaction.summary, tokens)) {
      const hit = snippet(meta.compaction.summary);
      return hit ? 'In summary: ' + hit : null;
    }
    // Missing/dehydrated files simply fail this local read. Never call hydrate,
    // ensureLocalConvFile, Dropbox, or the sync provider from search.
    if (meta) {
      let text;
      try { text = await window.opfs.read(CONV_DIR + '/' + chat.id + '.jsonl'); } catch (_) { return null; }
      for (const line of String(text).split('\n')) {
        if (!line.trim()) continue;
        let message;
        try { message = JSON.parse(line); } catch (_) { continue; }
        const hit = firstTextHit([messageText(message)]);
        if (hit) return hit;
      }
      return null;
    }
    // Legacy monolith fallback: only for chats without a meta sidecar. listConversations
    // has already established that this legacy conversation exists locally.
    try {
      const data = JSON.parse(await window.opfs.read(CONV_DIR + '/' + chat.id + '.json'));
      return firstTextHit((data.messages || []).map(messageText));
    } catch (_) { return null; }
  }

  function mergeChat(chat, sub) {
    const old = results.chats.get(chat.id);
    results.chats.set(chat.id, {
      key: 'chat:' + chat.id, kind: 'chats', id: chat.id,
      title: chat.title || '(no title)', sub: sub || (old && old.sub) || '',
      updated: chat.updated || (old && old.updated) || '',
    });
    scheduleRender();
  }
  function finish(source, id) {
    if (!isCurrent(id)) return;
    if (source === 'chats') {
      chatParts = Math.max(0, chatParts - 1);
      if (chatParts) { scheduleRender(); return; }
    }
    pending.delete(source);
    scheduleRender();
    const announce = $('searchAnnounce');
    if (announce) announce.textContent = pending.size ? source + ' search complete' : 'All searches complete';
  }

  async function searchTitles(id, chatsPromise) {
    const chats = await chatsPromise;
    if (!isCurrent(id)) return;
    for (const chat of chats) if (matches(chat.title, tokens)) mergeChat(chat, '');
    finish('chats', id);
  }
  // opfs.listDir/read are raw OPFS: unlike archive-management helpers, they never
  // consult the cloud index or hydrate a dehydrated body or sidecar. Enumerate only
  // the bodies present locally (JSONL or legacy JSON), not .txt on-Dropbox records.
  async function searchLocalArchived({ signal } = {}) {
    const store = window.opfs;
    if (!store || typeof store.listDir !== 'function' || typeof store.read !== 'function') return [];
    const check = () => { if (signal && signal.aborted) throw new DOMException('Search cancelled', 'AbortError'); };
    let entries;
    try { entries = await store.listDir(CONV_DIR + '/archived'); } catch (_) { return []; }
    const bodies = new Map();
    for (const e of entries) {
      if (e.kind !== 'file' || e.name.endsWith('.meta.json')) continue;
      const match = /^(.+)\.(jsonl|json)$/i.exec(e.name);
      if (!match) continue;
      const old = bodies.get(match[1]);
      if (!old || match[2].toLowerCase() === 'jsonl') bodies.set(match[1], match[2].toLowerCase());
    }
    const found = [], files = [...bodies.entries()];
    let next = 0;
    const worker = async () => {
      while (next < files.length) {
        check();
        const [id, extension] = files[next++];
        const dir = CONV_DIR + '/archived/' + id;
        let meta = null;
        try { meta = JSON.parse(await store.read(dir + '.meta.json')); } catch (_) { /* legacy files may not have a sidecar */ }
        check();
        let title = (meta && meta.title) || '';
        // A title/summary hit needs no body I/O. Otherwise stop at the first message
        // hit in this file, just like active-chat content search.
        if (matches(title, tokens)) {
          found.push({ id, title, archived: true, updated: (meta && meta.updated) || id, sub: 'Archived · Local' });
          continue;
        }
        if (meta && meta.compaction && matches(meta.compaction.summary, tokens)) {
          const hit = snippet(meta.compaction.summary);
          if (hit) { found.push({ id, title, archived: true, updated: meta.updated || id, sub: 'In summary: ' + hit }); continue; }
        }
        let text;
        try { text = await store.read(dir + '.' + extension); } catch (_) { continue; }
        check();
        let texts = [];
        if (extension === 'json') {
          try { const data = JSON.parse(text); texts = (data.messages || []).map(messageText); title = title || data.title; } catch (_) { continue; }
        } else {
          for (const line of String(text).split('\n')) {
            if (!line.trim()) continue;
            try { texts.push(messageText(JSON.parse(line))); } catch (_) { /* skip malformed lines */ }
          }
        }
        const hit = firstTextHit(texts);
        if (hit) found.push({ id, title: title || '(archived conversation)', archived: true, updated: (meta && meta.updated) || id, sub: hit });
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, files.length) }, worker));
    check();
    return found.sort((a, b) => String(b.updated || b.id).localeCompare(String(a.updated || a.id)));
  }

  async function searchArchived(id) {
    // Local archives must work without Dropbox. Search them in parallel with
    // cloud records and merge by conversation id; open alone may hydrate a body.
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const signal = controller && controller.signal;
    const stop = () => controller && controller.abort();
    abortArchive = stop;
    try {
      const localPromise = searchLocalArchived({ signal });
      const cloudPromise = window.SandpieArchivedSearch
        ? window.SandpieArchivedSearch.search($('searchInput').value.trim(), { signal }).catch(() => [])
        : Promise.resolve([]);
      const [localRows, cloudRows] = await Promise.all([localPromise, cloudPromise]);
      if (!isCurrent(id)) return;
      const seen = new Set();
      for (const chat of [...localRows, ...cloudRows]) {
        if (seen.has(chat.id)) continue;
        seen.add(chat.id);
        mergeChat(chat, chat.sub);
      }
    } finally {
      if (abortArchive === stop) abortArchive = null;
    }
    finish('chats', id);
  }
  async function searchContent(id, chatsPromise) {
    const chats = await chatsPromise;
    if (!isCurrent(id)) return;
    for (const chat of chats) {
      if (!isCurrent(id)) return;
      const sub = await firstContentHit(chat);
      if (!isCurrent(id)) return;
      if (sub) mergeChat(chat, sub);
      await nextTask();
    }
    finish('chats', id);
  }
  async function searchFiles(id, chatsPromise) {
    const chats = await chatsPromise;
    if (!isCurrent(id)) return;
    const found = new Map();
    for (const chat of chats) {
      if (!isCurrent(id)) return;
      const meta = await readMeta(chat.id);
      for (const file of (meta && Array.isArray(meta.filesTouched) ? meta.filesTouched : [])) {
        if (!file || !file.path || !matches(file.path, tokens)) continue;
        const path = String(file.path), key = path.replace(/\\/g, '/').toLowerCase();
        const old = found.get(key);
        if (!old || String(file.ts || '') > String(old.ts || '')) {
          found.set(key, { key: 'file:' + key, kind: 'files', path, ts: file.ts || '',
            title: path.split(/[\\/]/).pop(), sub: 'Touched in: ' + (chat.title || '(no title)') });
        }
      }
      await nextTask();
    }
    if (!isCurrent(id)) return;
    // A chat remembers every file it touched, also scratch files it deleted later and files
    // that never reached the cloud: opening those failed ("Could not open …: not found").
    // Only files that still exist are listed; one this device can't check (another PC's
    // folder, a cloud folder while offline) stays listed.
    const list = [...found.values()].sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
    const live = [];
    for (let i = 0; i < list.length; i += 8) {
      const part = list.slice(i, i + 8);
      const gone = await Promise.all(part.map((x) => isGone(x.path)));
      if (!isCurrent(id)) return;
      part.forEach((x, j) => { if (!gone[j]) live.push(x); });
    }
    results.files = new Map(live.map((x) => [x.key, x]));
    finish('files', id);
  }
  // true only when this device can tell the file is not there; cached for the modal session.
  const _gone = new Map();
  function isGone(path) {
    const k = String(path);
    if (!_gone.has(k)) _gone.set(k, (async () => {
      try {
        const L = window.opfs && opfs.located;
        if (L && L.is(k)) {
          if (L.unavailable(k)) return false;   // another computer's file, no desktop app here…: can't tell
          return !(await L.exists(k));
        }
        if (await opfs.exists(k)) return false;
        const sp = window.Sandpie && Sandpie.syncProvider && Sandpie.syncProvider();
        if (sp && sp.isConnected && sp.isConnected()) {
          const e = sp.cloudStat ? await sp.cloudStat(k.replace(/^\/+/, '')) : null;
          return !(e && e.kind === 'file');
        }
        return true;                           // no cloud: this device's workspace is all there is
      } catch (_) { return false; }
    })());
    return _gone.get(k);
  }
  async function searchSettings(id) {
    await nextTask();
    if (!isCurrent(id)) return;
    if (window.SandpieSettings) {
      const panels = typeof SandpieSettings.panels === 'function' ? SandpieSettings.panels() : [];
      for (const p of panels) {
        if (!matches(p.title + ' ' + p.id, tokens)) continue;
        results.settings.set(p.id, { key: 'setting:' + p.id, kind: 'settings', id: p.id,
          title: p.title, sub: 'Settings → ' + p.title });
      }
    }
    finish('settings', id);
  }
  async function searchMemories(id) {
    let facts = [];
    try { facts = window.SandpieMemory ? await SandpieMemory.list() : []; } catch (_) { /* live store unavailable */ }
    if (!isCurrent(id)) return;
    for (const fact of facts) {
      const description = fact.description || '', body = fact.body || '', project = fact.project || '';
      if (!matches([fact.name, description, body, project].join('\n'), tokens)) continue;
      const sub = matches(description, tokens) ? snippet(description) : snippet(body || description);
      results.memories.set(fact.file || fact.name, {
        key: 'memory:' + (fact.file || fact.name), kind: 'memories', path: 'sandpie/memory/' + (fact.file || fact.name + '.md'),
        title: fact.name || fact.file, sub,
      });
    }
    finish('memories', id);
  }

  function fileType(name) {
    const ext = (String(name).split('.').pop() || 'FILE').toUpperCase();
    return ext.length > 5 ? ext.slice(0, 5) : ext;
  }
  function scheduleRender() {
    if (renderFrame) return;
    renderFrame = requestAnimationFrame(() => { renderFrame = 0; render(); });
  }
  function sectionState(source) {
    if (!pending.has(source)) return '';
    const label = source === 'chats' ? (chatParts === 3 ? 'titles + messages + archive' : chatParts === 2 ? 'messages + archive' : 'scanning archive') : 'searching';
    return '<span class="sm-spinner" aria-hidden="true"></span><span>' + label + '</span>';
  }
  function render() {
    const res = $('searchResults'), empty = $('searchEmpty');
    if (!res || !empty) return;
    items = [];
    let total = 0;
    for (const source of SOURCES) {
      const values = [...results[source].values()];
      total += values.length;
      const sec = $('smSection' + source);
      if (sec) {
        sec.hidden = !pending.has(source) && !values.length;
        sec.setAttribute('aria-busy', pending.has(source) ? 'true' : 'false');
        const state = sec.querySelector('.sm-group-state');
        if (state) state.innerHTML = sectionState(source);
        if (!values.length) { const more = sec.querySelector('.sm-more'); if (more) more.hidden = true; }
      }
      if (!values.length) {
        if (sec) {
          sec.querySelector('.sm-rows').replaceChildren();
          const more = sec.querySelector('.sm-more'); if (more) more.hidden = true;
        }
        continue;
      }
      const limit = PREVIEW_LIMITS[source];
      const visible = expanded[source] ? values : values.slice(0, limit);
      const more = sec && sec.querySelector('.sm-more');
      if (more) {
        more.hidden = !expanded[source] && values.length <= limit;
        more.textContent = expanded[source] ? 'Show fewer' : values.length - limit + ' more ' + source;
        more.setAttribute('aria-expanded', String(expanded[source]));
      }
      let rowsHtml = '';
      for (const item of visible) {
        const index = items.push(item) - 1;
        const selected = item.key === selectedKey;
        const activity = item.kind === 'chats' ? chatActivity(item.updated) : null;
        const title = item.kind === 'chats'
          ? '<div class="sm-heading"><div class="sm-title">' + markHtml(item.title) + '</div>' +
            (activity ? '<time class="sm-date" datetime="' + esc(activity.datetime) + '" title="' + esc(activity.title) + '">' + esc(activity.label) + '</time>' : '') + '</div>'
          : '<div class="sm-title">' + markHtml(item.title) + '</div>';
        rowsHtml += '<div class="sm-item' + (selected ? ' sel' : '') + '" data-i="' + index + '" data-kind="' + item.kind + '" role="option" aria-selected="' + selected + '">' +
          (item.kind === 'files' ? '<span class="sm-filetype" aria-hidden="true">' + esc(fileType(item.title)) + '</span>' : '') +
          '<div class="sm-main">' + title +
          (item.sub ? '<div class="sm-sub">' + (item.kind === 'chats' && item.sub.startsWith('In summary: ')
            ? '<span class="sm-summary">In summary:</span>' + markHtml(item.sub.slice(12))
            : markHtml(item.sub)) + '</div>' : '') + '</div></div>';
      }
      if (sec) sec.querySelector('.sm-rows').innerHTML = rowsHtml;
    }
    const noResults = !pending.size && !total;
    empty.hidden = !!tokens.length && (!noResults || !!pending.size || !!total);
    empty.textContent = tokens.length ? 'No results for “' + $('searchInput').value.trim() + '”' : 'Search everything at once.';
    res.hidden = !tokens.length || noResults;
    if (items.length && !items.some((x) => x.key === selectedKey)) selectedKey = items[0].key;
    if (!items.length) selectedKey = '';
    // Apply the selection selected above without rebuilding asynchronous rows.
    res.querySelectorAll('.sm-item').forEach((el) => {
      const on = items[Number(el.dataset.i)] && items[Number(el.dataset.i)].key === selectedKey;
      el.classList.toggle('sel', on); el.setAttribute('aria-selected', String(on));
      if (on) $('searchInput').setAttribute('aria-activedescendant', 'smOption' + el.dataset.i);
      el.id = 'smOption' + el.dataset.i;
    });
    if (!items.length) $('searchInput').removeAttribute('aria-activedescendant');
  }

  function toggleSource(source) {
    expanded[source] = !expanded[source];
    render();
  }

  function resetView() {
    const empty = $('searchEmpty'), res = $('searchResults');
    if (empty) { empty.hidden = false; empty.textContent = 'Search everything at once.'; }
    if (res) res.hidden = true;
    for (const source of SOURCES) {
      const sec = $('smSection' + source);
      if (!sec) continue;
      sec.hidden = false;
      const rowsEl = sec.querySelector('.sm-rows'); if (rowsEl) rowsEl.replaceChildren();
      const state = sec.querySelector('.sm-group-state'); if (state) state.replaceChildren();
    }
  }
  function cancel() {
    generation++;
    clearTimeout(debounceTimer); debounceTimer = 0;
    if (renderFrame) { cancelAnimationFrame(renderFrame); renderFrame = 0; }
    if (abortArchive) abortArchive();
    pending = new Set(); chatParts = 0; results = freshResults(); metaCache = new Map();
    items = []; selectedKey = ''; tokens = [];
    for (const source of SOURCES) expanded[source] = false;
  }
  function run(immediate = false) {
    const box = $('searchInput');
    if (!box || !isOpen()) return;
    clearTimeout(debounceTimer);
    if (abortArchive) abortArchive();
    abortArchive = null;
    const q = box.value.trim();
    if (!q) { cancel(); resetView(); return; }
    const id = ++generation;
    if (renderFrame) { cancelAnimationFrame(renderFrame); renderFrame = 0; }
    tokens = norm(q).split(/\s+/).filter(Boolean);
    results = freshResults(); metaCache = new Map(); selectedKey = ''; items = [];
    for (const source of SOURCES) expanded[source] = false;
    pending = new Set(SOURCES); chatParts = 3;
    const chatsPromise = loadChats();
    render();
    const start = () => {
      if (!isCurrent(id)) return;
      searchTitles(id, chatsPromise).catch(() => finish('chats', id));
      searchContent(id, chatsPromise).catch(() => finish('chats', id));
      searchArchived(id).catch(() => finish('chats', id));
      searchFiles(id, chatsPromise).catch(() => finish('files', id));
      searchSettings(id).catch(() => finish('settings', id));
      searchMemories(id).catch(() => finish('memories', id));
    };
    if (immediate) start(); else debounceTimer = setTimeout(start, 1000);
  }

  function paint(itemsEls, index) {
    if (!items.length) return;
    index = (index + items.length) % items.length;
    selectedKey = items[index].key;
    itemsEls.forEach((el, i) => {
      const on = i === index; el.classList.toggle('sel', on); el.setAttribute('aria-selected', String(on));
      if (on) { el.scrollIntoView({ block: 'nearest' }); $('searchInput').setAttribute('aria-activedescendant', el.id); }
    });
  }
  function openItem(index) {
    const item = items[index];
    if (!item) return;
    close();
    if (item.kind === 'chats') {
      if (window.SandpieConv && typeof SandpieConv.open === 'function') SandpieConv.open(item.id);
      else { const li = document.querySelector('li[data-cid="' + CSS.escape(item.id) + '"]'); if (li) li.click(); }
    } else if (item.kind === 'settings') {
      if (window.SandpieSettings) SandpieSettings.open(item.id);
    } else if (window.opfs && typeof opfs.openFile === 'function') {
      opfs.openFile(item.path, item.title || item.path.split('/').pop());
    }
  }
  function isOpen() { const m = $('searchModal'); return !!m && m.style.display !== 'none'; }
  function open() {
    const m = $('searchModal');
    if (!m || isOpen()) return;
    previousFocus = document.activeElement;
    _gone.clear();   // a file may have been created or deleted since the last search
    cancel(); resetView();
    const box = $('searchInput'); if (box) box.value = '';
    m.style.display = 'flex';
    requestAnimationFrame(() => { if (box) box.focus(); });
  }
  function close() {
    if (!isOpen()) return;
    cancel();
    const m = $('searchModal'); if (m) m.style.display = 'none';
    const box = $('searchInput'); if (box) box.value = '';
    resetView();
    if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') previousFocus.focus();
    previousFocus = null;
  }
  function toggle() { if (isOpen()) close(); else open(); }

  function boot() {
    const box = $('searchInput'), res = $('searchResults');
    if (box) box.addEventListener('input', () => run(false));
    if (res) {
      res.addEventListener('click', (e) => {
        const more = e.target.closest('.sm-more');
        if (more) { toggleSource(more.dataset.source); return; }
        const it = e.target.closest('.sm-item'); if (it) openItem(Number(it.dataset.i));
      });
      res.addEventListener('mousemove', (e) => {
        const it = e.target.closest('.sm-item'); if (!it) return;
        const current = [...res.querySelectorAll('.sm-item')];
        paint(current, current.indexOf(it));
      });
    }
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault(); toggle(); return;
      }
      if (!isOpen() || e.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      // Let a focused expansion button handle Enter/Space and tab normally.
      if (e.target.closest && e.target.closest('.sm-more') && (e.key === 'Enter' || e.key === ' ' || e.key === 'Tab')) return;
      const current = [...document.querySelectorAll('#searchResults .sm-item')];
      const index = current.findIndex((el) => el.classList.contains('sel'));
      if (e.key === 'ArrowDown') { e.preventDefault(); $('searchInput').focus(); paint(current, index + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); $('searchInput').focus(); paint(current, index < 0 ? items.length - 1 : index - 1); }
      else if (e.key === 'Enter') { e.preventDefault(); if (index >= 0) openItem(index); }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  window.SandpieSearchModal = { open, close, toggle, isOpen, refresh: () => run(true) };
})();
