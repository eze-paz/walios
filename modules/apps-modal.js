/* =============================================================================
   apps-modal.js — the Applications workspace.
   Real installed shared packages from sharing.js; pins.js supplies thumbnails.
   The hub still owns app content and departments; only the user's visual layout
   (favourites, groups, collapsed sections) is stored as personal configuration.
   ============================================================================= */
(function () {
  'use strict';
  const el = (id) => document.getElementById(id);
  const LS_KEY = 'sandpie-apps-panel-v1';
  const NS = 'appsPanel';
  const defaults = () => ({ version: 1, favorites: [], sections: [], unsectioned: [], collapsed: {}, customized: false });
  let state = defaults(), raw = [], visible = false, customizing = false;
  let query = '', ownerFilter = '', loading = false, pending = false, appsSeq = 0, previousFocus = null, dragKey = null;
  let dragTarget = null, dragOrigin = null, layoutReady = false, searchTimer = null, accessKey = null, accessReturnFocus = null;
  let removalObserver = null, focusFrame = 0;
  let _renderSig = null;   // sigMap() of the last board paint

  function t(s, v) { return window.SandpieLanguage && SandpieLanguage.t ? SandpieLanguage.t(s, v) : s; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function icon(name, cls) { return '<span class="material-symbols-outlined' + (cls ? ' ' + cls : '') + '" aria-hidden="true">' + name + '</span>'; }
  function localRead() {
    try { const v = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); return v && v.version === 1 ? v : defaults(); }
    catch (_) { return defaults(); }
  }
  function localWrite() { try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (_) {} }
  function readConfig(ns) {
    try { if (window.SandpieConfig && SandpieConfig.get) return SandpieConfig.get(NS, null); } catch (_) {}
    return null;
  }
  function normalizeState(v) {
    const base = defaults(), seen = new Set();
    base.favorites = [...new Set(Array.isArray(v && v.favorites) ? v.favorites.filter(x => typeof x === 'string') : [])];
    base.collapsed = {};
    if (v && v.collapsed && typeof v.collapsed === 'object') for (const k of Object.keys(v.collapsed)) if (v.collapsed[k]) base.collapsed[k] = true;
    base.customized = !!(v && v.customized);
    if (Array.isArray(v && v.sections)) for (const s of v.sections) {
      if (!s || typeof s.id !== 'string' || !s.id || seen.has(s.id)) continue;
      seen.add(s.id);
      base.sections.push({ id: s.id, title: String(s.title || s.id), source: typeof s.source === 'string' ? s.source : null,
        apps: [...new Set(Array.isArray(s.apps) ? s.apps.filter(x => typeof x === 'string') : [])] });
    }
    base.unsectioned = [...new Set(Array.isArray(v && v.unsectioned) ? v.unsectioned.filter(x => typeof x === 'string') : [])];
    return base;
  }
  state = normalizeState(readConfig() || localRead());
  function save() {
    localWrite();
    // SandpieConfig stores object references and compares JSON before writing.
    // A detached snapshot is essential: mutating state after the previous save
    // must not mutate the store's previous value and make this save look unchanged.
    try { if (window.SandpieConfig && SandpieConfig.set) Promise.resolve(SandpieConfig.set(NS, JSON.parse(JSON.stringify(state)))).catch(() => {}); } catch (_) {}
  }
  function hydrateLayout() {
    const cfg = readConfig();
    if (!cfg || cfg.version !== 1 || layoutReady) return;
    state = normalizeState(cfg);
    localWrite();
    if (visible) refresh();
  }
  function isMobile() {
    try { return window.opfs && opfs._isMobile ? opfs._isMobile() : window.matchMedia('(max-width: 768px), (hover: none) and (pointer: coarse)').matches; }
    catch (_) { return false; }
  }
  function watchRemoval() {
    if (removalObserver) return;
    // opfs.closeFile() owns the shared file/conversation side-pane teardown.
    // Observe that removal so our public isOpen state cannot become stale.
    removalObserver = new MutationObserver(() => {
      if (!visible || (el('appsModal') && el('appsModal').isConnected)) return;
      visible = false; appsSeq++; clearTimeout(searchTimer); cancelAnimationFrame(focusFrame); focusFrame = 0; customizing = false;
      accessKey = null; accessReturnFocus = null; dragKey = null; dragTarget = null; dragOrigin = null;
      document.body.classList.remove('apps-panel-open');
    });
    removalObserver.observe(document.body, { childList: true, subtree: true });
  }
  function ensureDom() {
    if (el('appsModal')) return;
    const wrap = document.createElement('div');
    // The same .file-viewer.side contract used by file-viewer.js makes
    // #messagesSide.viewer-mode show this pane beside the conversation.
    wrap.className = 'file-viewer fv-panel apps-modal apps-side-panel'; wrap.id = 'appsModal'; wrap.style.display = 'none';
    const mobile = isMobile();
    wrap.classList.toggle('side', !mobile); wrap.classList.toggle('apps-fullscreen', mobile);
    wrap.setAttribute('role', mobile ? 'dialog' : 'region'); wrap.setAttribute('aria-modal', String(mobile)); wrap.setAttribute('aria-labelledby', 'appsTitle');
    wrap.innerHTML =
      '<section class="fm-panel apps-panel">' +
        '<div class="apps-board">' +
          '<header class="apps-header"><h1 id="appsTitle">' + esc(t('Sandpie Mini Apps')) + '</h1>' +
          '<button class="apps-close" type="button" title="Close (Esc)" aria-label="Close">' + icon('close') + '</button></header>' +
          '<div class="apps-tools"><label class="apps-search" for="appsSearchInput">' + icon('search') +
            '<input id="appsSearchInput" type="search" autocomplete="off" placeholder="' + esc(t('Search')) + '">' +
            '<button type="button" class="apps-search-clear" title="Clear search" aria-label="Clear search" hidden>' + icon('close') + '</button><kbd>Ctrl K</kbd></label>' +
            '<label class="apps-owner" title="' + esc(t('Filter by owner')) + '">' + icon('person') +
            '<select id="appsOwnerFilter" aria-label="' + esc(t('Filter by owner')) + '"></select></label>' +
            '<button class="apps-customize" id="appsCustomize" type="button">' + icon('settings') + '<span class="apps-customize-label">Customize</span></button></div>' +
          '<div class="apps-sections" id="appsSections" tabindex="-1"></div>' +
          '<div class="apps-group-zones" id="appsGroupZones"></div>' +
        '</div>' +
        '<div class="apps-access-scrim" id="appsAccessScrim" hidden></div><div class="apps-access" id="appsAccess" role="region" aria-labelledby="appsAccessTitle" hidden><button class="apps-access-close" type="button" title="Close access details" aria-label="Close access details">' + icon('close') + '</button><div class="apps-access-hero"><span class="apps-eyebrow">Application access</span><div class="apps-access-app" id="appsAccessApp"></div></div><div class="apps-access-content" id="appsAccessContent"></div></div>' +
      '</section><div id="appsModalBody" hidden></div>';
    if (mobile) {
      // Match file-viewer.js: mobile has no split pane, so use a fullscreen
      // panel with the same safe-area treatment instead of leaving a blank rail.
      wrap.style.cssText += 'position:fixed;inset:0;z-index:1000;background:var(--sp-bg);box-sizing:border-box;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);';
      document.body.appendChild(wrap);
    } else {
      const host = el('messagesSide');
      (host || document.body).appendChild(wrap);
    }
    watchRemoval();
    wrap.querySelector('.apps-close').onclick = close;
    wrap.querySelector('.apps-access-close').onclick = closeAccess; el('appsAccessScrim').onclick = closeAccess; el('appsAccess').addEventListener('click', onAction); el('appsAccess').addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAccess(); } });
    wrap.querySelector('.apps-search-clear').onclick = () => { getSearch().value = ''; onSearch(); getSearch().focus(); };
    el('appsSearchInput').addEventListener('input', onSearch);
    el('appsOwnerFilter').addEventListener('change', onOwnerFilter);
    el('appsSearchInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') { const a = el('appsSections').querySelector('.apps-card-open'); if (a) { e.preventDefault(); a.click(); } }
      if (e.key === 'ArrowDown') { e.preventDefault(); focusCard(el('appsSections').querySelector('.apps-card-open'), true); }
      if (e.key === 'Escape') { e.stopPropagation(); if (getSearch().value) { getSearch().value = ''; onSearch(); } else close(); }
    });
    el('appsCustomize').onclick = toggleCustomize;
    el('appsSections').addEventListener('click', onAction);
    el('appsSections').addEventListener('keydown', onKeys);
    el('appsModal').addEventListener('dragstart', onDragStart);
    el('appsModal').addEventListener('dragover', onDragOver);
    el('appsSections').addEventListener('dragleave', e => { const g = e.target.closest('.apps-grid'); if (g && !g.contains(e.relatedTarget)) g.classList.remove('apps-drop-target'); });
    el('appsModal').addEventListener('drop', onDrop);
    el('appsModal').addEventListener('dragend', clearDrag);
    document.addEventListener('keydown', onGlobalKey);
  }
  function onGlobalKey(e) {
    if (!visible) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (accessKey) closeAccess(); else close(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault(); e.stopImmediatePropagation(); getSearch().focus(); getSearch().select(); return;
    }
    // A docked pane participates in the page's normal tab order. Only the
    // mobile fullscreen presentation is modal and needs a focus trap.
    if (e.key !== 'Tab' || !isMobile()) return;
    const focusable = [...el('appsModal').querySelectorAll('button:not([hidden]), input:not([hidden]), select:not([hidden]), [tabindex="0"]')].filter(x => x.offsetParent !== null && !x.disabled);
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (!el('appsModal').contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  function getSearch() { return el('appsSearchInput'); }
  function filterActive() { return !!(query || ownerFilter); }
  function syncOwnerFilter() {
    const sel = el('appsOwnerFilter'); if (!sel) return;
    const owners = [...new Set(raw.map(a => a.owner).filter(Boolean))].sort();
    const current = ownerFilter && owners.includes(ownerFilter) ? ownerFilter : 'all';
    sel.innerHTML = '<option value="all">' + esc(t('All owners')) + '</option>' + owners.map(o => '<option value="' + esc(o) + '">' + esc(o) + '</option>').join('');
    sel.value = current; ownerFilter = current === 'all' ? '' : current;
  }
  function onOwnerFilter() { const sel = el('appsOwnerFilter'); ownerFilter = sel && sel.value !== 'all' ? sel.value : ''; render(); }
  function onSearch() {
    query = getSearch().value.trim().toLowerCase();
    document.querySelector('.apps-search-clear').hidden = !query;
    clearTimeout(searchTimer); searchTimer = setTimeout(() => { el('appsSearchInput').focus({ preventScroll: true }); render(); }, 0);
  }
  function matches(item) {
    if (!query) return true;
    return (item.title + ' ' + item.team + ' ' + (item.owner || '') + ' app').toLowerCase().includes(query);
  }
  function matchesSection(items, title) {
    if (!query) return items;
    if (t(title).toLowerCase().includes(query)) return items;
    return items.filter(matches);
  }
  function defaultLayout(shared) {
    const groups = [];
    const teams = [...new Set(shared.map(a => a.team || 'Team apps'))].sort();
    for (const team of teams) groups.push({ id: 'team:' + team, title: team, source: team, items: shared.filter(a => (a.team || 'Team apps') === team) });
    return groups;
  }
  function customLayout(shared) {
    const groups = [], used = new Set(), allItems = shared;
    const addItems = ids => ids.map(key => allItems.find(a => a.key === key)).filter(Boolean).filter(item => {
      if (used.has(item.key)) return false;
      used.add(item.key); return true;
    });
    for (const s of state.sections) groups.push({ id: s.id, title: s.title, source: s.source || s.title, items: addItems(s.apps) });
    const unfiledItems = addItems(state.unsectioned);
    for (const item of shared) {
      if (used.has(item.key)) continue;
      used.add(item.key);
      const preferred = state.sections.find(s => s.source === (item.team || 'Team apps'));
      if (preferred) { const g = groups.find(x => x.id === preferred.id); if (g) g.items.push(item); }
      else if (!filterActive()) { state.unsectioned.push(item.key); unfiledItems.push(item); }
    }
    if (state.unsectioned.length || (customizing && !filterActive())) {
      if (unfiledItems.length || !query) groups.push({ id: 'unsectioned', title: 'Unfiled', source: null, items: unfiledItems, unfiled: true });
    }
    return groups;
  }
  function miniRow(items) {
    const list = (items || []).slice(0, 8);
    if (!list.length) return '';
    let html = '<span class="apps-mini-row" aria-hidden="true">' + list.map(a =>
      '<span class="apps-mini-thumb" style="--apps-tint:' + appTint(a) + '" data-thumb-path="' + esc(a.path) + '" data-thumb-title="' + esc(a.title) + '">' + thumbMarkup(a) + '</span>').join('');
    if ((items || []).length > list.length) html += '<span class="apps-mini-more">+' + (items.length - list.length) + '</span>';
    return html + '</span>';
  }
  function sectionHeader(g, count, items) {
    const collapsed = !filterActive() && !!state.collapsed[g.id];
    const mini = collapsed ? miniRow(items) : '';
    const reorder = customizing && !['favourites', 'unsectioned'].includes(g.id);
    const rename = customizing && g.id.startsWith('custom:');
    const title = ['favourites', 'unsectioned'].includes(g.id) ? t(g.title) : g.title;
    const header = rename ? 'apps-section-head apps-group-drag' : 'apps-section-head';
    return '<div class="' + header + '"' + (rename ? ' draggable="true" data-group-target="' + esc(g.id) + '"' : '') + '><button type="button" class="apps-collapse' + (reorder && !rename ? ' apps-group-drag' : '') + '" data-apps-action="collapse" data-group-id="' + esc(g.id) + '"' +
      (reorder && !rename ? ' draggable="true" data-group-target="' + esc(g.id) + '"' : '') + ' aria-expanded="' + !collapsed + '" title="' + esc(t('Collapse / expand')) + '">' + icon('chevron_right') +
      (rename ? '</button><h2 class="apps-group-title"><button type="button" class="apps-rename-title" data-apps-action="rename-group" data-group-id="' + esc(g.id) + '" title="' + esc(t('Rename group')) + '" aria-label="' + esc(t('Rename group')) + '">' + esc(title) + '<span class="apps-section-count">' + count + '</span></button><button type="button" class="apps-delete-group" data-apps-action="delete-group" data-group-id="' + esc(g.id) + '" title="' + esc(t('Delete group')) + '" aria-label="' + esc(t('Delete group')) + '">' + icon('delete') + '</button></h2>' + mini + '</div>'
        : '<h2>' + esc(title) + '<span class="apps-section-count">' + count + '</span></h2>' + mini + '</button></div>');
  }
  function renameGroup(groupId) {
    if (!customizing || !groupId.startsWith('custom:')) return;
    const section = state.sections.find(s => s.id === groupId);
    const heading = el('appsSections').querySelector('[data-group="' + groupId + '"] .apps-group-title');
    if (!section || !heading || heading.querySelector('input')) return;
    const original = section.title, input = document.createElement('input');
    input.type = 'text'; input.className = 'apps-rename-input'; input.value = original; input.maxLength = 80;
    input.setAttribute('aria-label', t('Group name'));
    heading.replaceChildren(input); input.focus(); input.select();
    let settled = false;
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    function finish(commit) {
      if (settled) return;
      settled = true;
      if (commit && input.value.trim()) section.title = input.value.trim();
      state.customized = true; save(); render();
      const title = el('appsSections').querySelector('.apps-rename-title[data-group-id="' + groupId + '"]');
      if (title) title.focus({ preventScroll: true });
    }
  }
  function deleteGroup(groupId) {
    if (!customizing || !groupId.startsWith('custom:')) return;
    const btn = el('appsSections').querySelector('[data-group="' + groupId + '"] .apps-delete-group');
    if (!btn) return;
    for (const other of el('appsModal').querySelectorAll('.apps-delete-group')) if (other !== btn) disarmDelete(other);
    if (btn.dataset.armed !== '1') {
      btn.dataset.armed = '1'; btn.classList.add('apps-delete-armed');
      btn.title = t('Click again to delete'); btn.setAttribute('aria-label', t('Click again to delete'));
      return;
    }
    const idx = state.sections.findIndex(s => s.id === groupId);
    if (idx >= 0) {
      state.unsectioned = state.unsectioned.concat(state.sections[idx].apps);
      state.sections.splice(idx, 1);
      state.customized = true; save();
    }
    render();
  }
  function disarmDelete(btn) {
    btn.dataset.armed = ''; btn.classList.remove('apps-delete-armed');
    btn.title = t('Delete group'); btn.setAttribute('aria-label', t('Delete group'));
  }
  function render() {
    if (!visible) return;
    el('appsTitle').textContent = t('Sandpie Mini Apps');
    getSearch().placeholder = t('Search');
    el('appsCustomize').innerHTML = icon(customizing ? 'check' : 'settings') + '<span class="apps-customize-label">' + esc(t(customizing ? 'Done' : 'Customize')) + '</span>';
    syncOwnerFilter();
    const shared = ownerFilter ? raw.filter(a => a.owner === ownerFilter) : raw;
    const groups = state.customized ? customLayout(shared) : defaultLayout(shared);
    const favourites = shared.filter(item => state.favorites.includes(item.key) && matches(item));
    if (favourites.length || (customizing && !filterActive())) groups.unshift({ id: 'favourites', title: 'Favourites', source: null, items: favourites, favourite: true });
    el('appsGroupZones').innerHTML = customizing && !filterActive() ? '<div class="apps-new-group" data-apps-new-group>' + icon('add') + '<strong>' + esc(t('New group')) + '</strong><span>' + esc(t('Drop an app here to create a group')) + '</span></div>' : '';
    const host = el('appsSections');
    const html = groups.map(g => sectionHtml(g)).join('');
    host.innerHTML = html || emptyState();
    decorateThumbnails();
  }
  function emptyState() {
    if (filterActive()) return '<div class="apps-empty">' + icon('search_off') + '<strong>No matches</strong><span>Try an app name, team folder or owner.</span><button type="button" data-apps-action="clear-search">Clear search</button></div>';
    return '<div class="apps-empty apps-loading">' + icon('progress_activity') + '</div>';
  }
  // Collapse/expand ONE section in place: the board is not re-rendered, so no other
  // card or thumbnail is rebuilt (a full render() made every icon flash on each toggle).
  // The mini icon row is inserted/removed at the same spot sectionHeader renders it
  // (right after the <h2>), and the chevron keeps its DOM node so its CSS
  // transition actually animates instead of snapping.
  function toggleCollapse(groupId) {
    if (!groupId) return;
    state.collapsed[groupId] = !state.collapsed[groupId];
    save();
    if (filterActive()) { render(); return; }     // sections are force-expanded while filtering
    const section = Array.prototype.find.call(el('appsSections').querySelectorAll('section[data-group]'), s => s.getAttribute('data-group') === groupId);
    const shared = ownerFilter ? raw.filter(a => a.owner === ownerFilter) : raw;
    const groups = state.customized ? customLayout(shared) : defaultLayout(shared);
    if (groupId === 'favourites') groups.unshift({ id: 'favourites', title: 'Favourites', source: null, items: shared.filter(item => state.favorites.includes(item.key) && matches(item)), favourite: true });
    const g = groups.find(x => x.id === groupId);
    const head = section && section.querySelector('.apps-section-head');
    if (!section || !g || !head || !head.querySelector('[data-apps-action="collapse"]')) { render(); return; }
    const collapsed = !!state.collapsed[groupId];
    section.classList.toggle('apps-collapsed', collapsed);
    head.querySelector('[data-apps-action="collapse"]').setAttribute('aria-expanded', String(!collapsed));
    let mini = head.querySelector('.apps-mini-row');
    if (collapsed && !mini) {
      const items = matchesSection(g.items, g.title);
      const h2 = head.querySelector('h2');
      if (h2) h2.insertAdjacentHTML('afterend', miniRow(items));
      for (const node of head.querySelectorAll('.apps-mini-row [data-thumb-path]')) { try { SandpiePins.thumbInto(node, node.dataset.thumbPath, node.dataset.thumbTitle); } catch (_) {} }
    } else if (!collapsed && mini) {
      mini.remove();
    }
  }
  function sectionHtml(g) {
    const shown = matchesSection(g.items, g.title);
    if (filterActive() && !shown.length) return '';
    const collapsed = !filterActive() && !!state.collapsed[g.id];
    return '<section class="apps-section' + (g.favourite ? ' apps-favourites' : '') + (g.unfiled ? ' apps-unfiled' : '') + (collapsed ? ' apps-collapsed' : '') + '" data-group="' + esc(g.id) + '">' +
      sectionHeader(g, shown.length, shown) + '<div class="apps-grid" data-group-grid="' + esc(g.id) + '">' +
        (shown.length ? shown.map(a => cardHtml(a, g)).join('') :
          '<div class="apps-empty-group">' + (query ? 'No matching apps in this folder.' : customizing ? (g.favourite ? esc(t('Drop apps here to pin them.')) : esc(t('Drop apps here to reorganize your workspace.'))) : 'No apps here yet.') + '</div>') +
      '</div></section>';
  }
  function cleanAppName(name) {
    const raw = String(name || '');
    const stem = raw.length > 1 && /\.[a-z0-9]{1,8}$/i.test(raw) ? raw.slice(0, raw.lastIndexOf('.')) : raw;
    return stem.replace(/_/g, ' ').trim() || raw;
  }
  function appTint(a) {
    const palette = ['#168a72', '#347bb8', '#7567b8', '#b56c3e', '#aa5775', '#247f96', '#687d43', '#98702d'];
    let hash = 0;
    for (const char of String(a.key || a.path || a.title)) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
    return palette[Math.abs(hash) % palette.length];
  }
  function thumbMarkup(a) {
    return window.SandpiePins && SandpiePins.thumbMarkup ? SandpiePins.thumbMarkup(a.path, a.title) : icon('stacked_line_chart');
  }
  function cardHtml(a, g) {
    const label = a.team;
    const favourite = state.favorites.includes(a.key);
    const content = '<span class="apps-thumb" style="--apps-tint:' + appTint(a) + '" data-thumb-path="' + esc(a.path) + '" data-thumb-title="' + esc(a.title) + '">' + thumbMarkup(a) + '</span>' +
      '<span class="apps-card-copy"><strong>' + esc(a.title) + '</strong><small>' + esc(label) + '</small></span>';
    return '<article class="apps-card' + (dragKey === a.key ? ' apps-dragging' : '') + '" data-app-key="' + esc(a.key) + '" data-app-group="' + esc(g.id) + '"' + (customizing ? ' draggable="true"' : '') + '>' +
      (customizing ? '<div class="apps-card-open">' + content + '</div>' :
        '<button type="button" class="apps-card-open" data-apps-action="open" data-key="' + esc(a.key) + '" title="Open ' + esc(a.title) + '">' + content + '</button>') + '<div class="apps-card-actions"><button type="button" class="apps-card-action' + (favourite ? ' apps-starred' : '') + '" data-apps-action="favourite" data-key="' + esc(a.key) + '" aria-pressed="' + favourite + '" title="' + esc(t(favourite ? 'Remove from favourites' : 'Add to favourites')) + '" aria-label="' + esc(t(favourite ? 'Remove from favourites' : 'Add to favourites')) + '">' + icon('star') + '</button><button type="button" class="apps-card-action" data-apps-action="access" data-key="' + esc(a.key) + '" title="' + esc(t('View access')) + '" aria-label="' + esc(t('View access')) + '">' + icon('group') + '</button></div></article>';
  }
  function decorateThumbnails() {
    if (!window.SandpiePins || !SandpiePins.thumbInto) return;
    for (const node of el('appsSections').querySelectorAll('[data-thumb-path]')) {
      try { SandpiePins.thumbInto(node, node.dataset.thumbPath, node.dataset.thumbTitle); } catch (_) {}
    }
  }
  function focusCard(node, focus) {
    if (!node) return; node.tabIndex = -1; if (focus) node.focus({ preventScroll: true });
  }
  function onKeys(e) {
    if (customizing) return;
    const current = e.target.closest('.apps-card-open'); if (!current) return;
    const cards = [...el('appsSections').querySelectorAll('.apps-card-open')], at = cards.indexOf(current);
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); focusCard(cards[at + 1], true); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); if (at > 0) focusCard(cards[at - 1], true); else getSearch().focus(); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openItem(current.dataset.key); }
  }
  function itemByKey(key) { return raw.find(a => a.key === key); }
  function openItem(key) {
    const item = itemByKey(key); if (!item || !window.opfs || !opfs.openFile) return;
    close(); opfs.openFile(item.path, item.entry || item.path.split('/').pop());
  }
  function showAccess(key) {
    const item = itemByKey(key); if (!item) return;
    accessKey = key; accessReturnFocus = document.activeElement;
    el('appsAccessApp').innerHTML = '<span class="apps-access-title-row"><span class="apps-thumb" style="--apps-tint:' + appTint(item) + '" data-thumb-path="' + esc(item.path) + '" data-thumb-title="' + esc(item.title) + '">' + thumbMarkup(item) + '</span><h2 id="appsAccessTitle">' + esc(item.title) + '</h2></span><p>' + esc(t('App · {x}', { x: item.team })) + '</p>';
    const access = t('{x} team', { x: item.team });
    el('appsAccessContent').innerHTML = '<span class="apps-access-label">' + esc(t('Origin')) + '</span><div class="apps-access-row">' + icon('folder') + '<span>' + esc(item.team) + '</span></div><span class="apps-access-label">' + esc(t('Who has access')) + '</span><div class="apps-access-row">' + icon('group') + '<strong>' + esc(access) + '</strong></div>' + (item.owner ? '<div class="apps-access-row">' + icon('person') + '<strong>' + esc(item.owner) + '</strong></div>' : '') + '<button class="apps-access-open" data-apps-action="open" data-key="' + esc(item.key) + '">' + icon('open_in_new') + esc(t('Open')) + '</button>';
    el('appsAccessScrim').hidden = false; el('appsAccess').hidden = false;
    for (const node of el('appsAccessApp').querySelectorAll('[data-thumb-path]')) { try { if (window.SandpiePins && SandpiePins.thumbInto) SandpiePins.thumbInto(node, node.dataset.thumbPath, node.dataset.thumbTitle); } catch (_) {} }
    el('appsModal').classList.add('apps-access-open'); wrapFocusTrapAccess(); el('appsAccess').querySelector('.apps-access-close').focus();
  }
  function wrapFocusTrapAccess() { /* The outer dialog's focus trap includes these standard controls. */ }
  function closeAccess() {
    accessKey = null; if (!el('appsAccess')) return;
    el('appsAccessScrim').hidden = true; el('appsAccess').hidden = true; el('appsModal').classList.remove('apps-access-open');
    if (accessReturnFocus && accessReturnFocus.isConnected) accessReturnFocus.focus(); accessReturnFocus = null;
  }
  function toggleCustomize() {
    if (!visible) return;
    clearDrag(); closeAccess();
    customizing = !customizing;
    if (customizing && !state.customized) initializeCustom();
    el('appsModal').classList.toggle('apps-customizing', customizing);
    el('appsCustomize').classList.toggle('apps-active', customizing);
    el('appsCustomize').setAttribute('aria-pressed', customizing);
    el('appsCustomize').querySelector('.apps-customize-label').textContent = customizing ? t('Done') : t('Customize'); el('appsCustomize').innerHTML = icon(customizing ? 'check' : 'settings') + '<span class="apps-customize-label">' + (customizing ? t('Done') : t('Customize')) + '</span>';
    render();
  }
  function initializeCustom() {
    const grouped = new Map();
    for (const a of raw) {
      const team = a.team || 'Team apps'; if (!grouped.has(team)) grouped.set(team, []);
      grouped.get(team).push(a.key);
    }
    state.sections = [...grouped.keys()].sort().map(team => ({ id: 'team:' + team, title: team, source: team, apps: grouped.get(team) }));
    state.unsectioned = [];
    state.customized = true;
    save();
  }
  async function onAction(e) {
    const btn = e.target.closest('[data-apps-action]'); if (!btn) return;
    const action = btn.dataset.appsAction;
    if (action === 'open' && !customizing) { openItem(btn.dataset.key); return; }
    if (action === 'favourite') { const key = btn.dataset.key; state.favorites = state.favorites.includes(key) ? state.favorites.filter(k => k !== key) : state.favorites.concat(key); save(); closeAccess(); render(); return; }
    if (action === 'access') { showAccess(btn.dataset.key); return; }
    if (action === 'customize') { toggleCustomize(); return; }
    if (action === 'rename-group') { renameGroup(btn.dataset.groupId); return; }
    if (action === 'delete-group') { deleteGroup(btn.dataset.groupId); return; }
    if (action === 'collapse') { toggleCollapse(btn.dataset.groupId); return; }
    const acc = el('appsAccess'); if (acc && !acc.hidden && !['access', 'open', 'favourite'].includes(action)) return;
    if (action === 'clear-search') { getSearch().value = ''; onSearch(); getSearch().focus(); }
    if (action === 'files') { close(); if (window.SandpieFilesModal) SandpieFilesModal.open(); }
  }
  function onDragStart(e) {
    if (!customizing) { e.preventDefault(); return; }
    const card = e.target.closest('.apps-card');
    if (card && card.draggable) {
      dragKey = card.dataset.appKey; dragOrigin = card.dataset.appGroup; dragTarget = null;
      e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragKey);
      el('appsModal').classList.add('apps-is-dragging');
      requestAnimationFrame(() => card.classList.add('apps-dragging')); return;
    }
    const handle = e.target.closest('.apps-group-drag'), groupId = handle && (handle.dataset.groupTarget || (handle.closest('.apps-section') || {}).dataset.group);
    if (groupId) {
      dragKey = 'group:' + groupId; dragOrigin = 'group'; dragTarget = null;
      e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragKey);
      el('appsModal').classList.add('apps-is-dragging'); return;
    }
    e.preventDefault();
  }
  function clearDropTargets() {
    for (const node of el('appsModal').querySelectorAll('.apps-drop-target, .apps-group-drop-target')) node.classList.remove('apps-drop-target', 'apps-group-drop-target');
  }
  function onDragOver(e) {
    if (!customizing || !dragKey) return;
    dragTarget = null; clearDropTargets();
    const section = e.target.closest('.apps-section'), grid = e.target.closest('.apps-grid'), nav = e.target.closest('[data-group-target]');
    const newZone = e.target.closest('[data-apps-new-group]');
    if (dragKey.startsWith('group:') && section) {
      const sectionId = section.dataset.group;
      if (sectionId === dragKey.slice(6) || !state.sections.some(s => s.id === sectionId)) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'move'; section.classList.add('apps-group-drop-target');
      dragTarget = { sectionId, after: e.clientY > section.getBoundingClientRect().top + section.offsetHeight / 2 }; return;
    }
    if (newZone && !dragKey.startsWith('group:') && dragOrigin !== 'favourites' && itemByKey(dragKey)) {
      e.preventDefault(); e.dataTransfer.dropEffect = 'move'; newZone.classList.add('apps-drop-target');
      dragTarget = { newZone }; return;
    }
    if (nav && !dragKey.startsWith('group:')) {
      const groupId = nav.dataset.groupTarget, item = itemByKey(dragKey);
      if (!item || (groupId === 'favourites' && dragOrigin === 'favourites')) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'move'; nav.classList.add('apps-group-drop-target');
      dragTarget = { nav, groupId }; return;
    }
    if (!grid || grid.dataset.groupGrid === 'all' || dragKey.startsWith('group:')) return;
    const groupId = grid.dataset.groupGrid, item = itemByKey(dragKey);
    if (!item || (groupId === 'favourites' && dragOrigin === 'favourites')) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move'; grid.classList.add('apps-drop-target');
    const card = e.target.closest('.apps-card');
    dragTarget = { grid, key: card && card.dataset.appKey !== dragKey ? card.dataset.appKey : null,
      after: !!(card && e.clientX > card.getBoundingClientRect().left + card.offsetWidth / 2) };
  }
  function onDrop(e) {
    if (!customizing || !dragKey || !dragTarget) return;
    e.preventDefault();
    if (dragKey.startsWith('group:')) {
      const id = dragKey.slice(6), target = dragTarget.sectionId;
      const from = state.sections.findIndex(s => s.id === id), to = state.sections.findIndex(s => s.id === target);
      if (from < 0 || to < 0) { clearDrag(); render(); return; }
      const group = state.sections.splice(from, 1)[0];
      let at = state.sections.findIndex(s => s.id === target); if (dragTarget.after) at++;
      state.sections.splice(at, 0, group);
    } else {
      const key = dragKey, item = itemByKey(key);
      if (!item) { clearDrag(); render(); return; }
      if (dragOrigin === 'favourites') {
        if ((dragTarget.groupId || (dragTarget.grid && dragTarget.grid.dataset.groupGrid)) !== 'favourites') state.favorites = state.favorites.filter(k => k !== key);
      } else if (dragTarget.newZone) {
        for (const s of state.sections) s.apps = s.apps.filter(k => k !== key);
        state.unsectioned = state.unsectioned.filter(k => k !== key);
        let n = 1, title = t('New group');
        while (state.sections.some(s => s.title === title)) title = t('New group') + ' ' + (++n);
        const newId = 'custom:' + Date.now().toString(36);
        state.sections.push({ id: newId, title, source: null, apps: [key] });
      } else {
        const group = dragTarget.groupId || (dragTarget.grid && dragTarget.grid.dataset.groupGrid);
        if (group === 'favourites') {
          if (!state.favorites.includes(key)) state.favorites.push(key);
        } else {
          for (const s of state.sections) s.apps = s.apps.filter(k => k !== key);
          state.unsectioned = state.unsectioned.filter(k => k !== key);
          const section = state.sections.find(s => s.id === group);
          const dest = group === 'unsectioned' ? state.unsectioned : section && section.apps;
          if (!dest) { clearDrag(); render(); return; }
          const ref = dragTarget.key;
          let at = ref ? dest.indexOf(ref) : dest.length;
          if (at < 0) at = dest.length;
          if (dragTarget.after && ref) at++;
          dest.splice(at, 0, key);
        }
      }
      state.sections = state.sections.filter(s => !s.id.startsWith('custom:') || s.apps.length);
    }
    state.customized = true; save(); clearDrag(); render();
  }
  function clearDrag() {
    dragKey = null; dragOrigin = null; dragTarget = null;
    if (el('appsModal')) el('appsModal').classList.remove('apps-is-dragging');
    if (!el('appsSections')) return;
    clearDropTargets();
    for (const c of el('appsModal').querySelectorAll('.apps-dragging')) c.classList.remove('apps-dragging');
  }
  // What the board shows, for incremental repaints: per-app content (title,
  // team, owner, main file, thumbnail revision) plus the layout (favourites,
  // groups, unfiled). Every sync pass fires sandpie-shares-changed even when
  // only metadata changed; comparing this snapshot avoids rebuilding the whole
  // grid (and re-running every card's thumbnail) when nothing visible changed.
  function sigMap() {
    const apps = {};
    for (const a of raw) {
      const rev = (window.SandpieSharing && SandpieSharing.thumbRevFor) ? SandpieSharing.thumbRevFor(a.path) : null;
      apps[a.key] = [a.title, a.team, a.owner || '', a.entry || '', rev];
    }
    const layout = { favourites: state.favorites, sections: state.sections.map((s) => [s.id, s.title, s.apps]), unsectioned: state.unsectioned };
    return { apps, layout };
  }
  async function refresh() {
    if (!visible) return;
    if (loading) { pending = true; return; }
    const seq = ++appsSeq; loading = true;
    try {
      const list = window.SandpieSharing && SandpieSharing.acceptedList ? await SandpieSharing.acceptedList() : [];
      if (seq !== appsSeq) { if (visible) refresh(); return; }
      raw = list.filter(a => a && a.entry && (a.kind || '').toLowerCase() !== 'skill').map(a => ({ key: 'shared:' + a.id, id: a.id, title: cleanAppName(a.title || a.id), team: a.team || 'Team apps',
        kind: a.kind, entry: a.entry, owner: a.owner, path: 'sandpie/shared-installed/' + a.id + '/' + a.entry }));
      const keys = new Set(raw.map(a => a.key));
      state.favorites = state.favorites.filter(k => keys.has(k));
      for (const s of state.sections) s.apps = s.apps.filter(k => keys.has(k));
      state.unsectioned = state.unsectioned.filter(k => keys.has(k));

      // Repaint only what changed (see sigMap): nothing visible -> nothing to
      // do; a metadata change of existing apps swaps just those cards in place,
      // keeping every other card's DOM (and loaded thumbnail) untouched; a new
      // or removed app, a layout change, search or customize mode repaints fully.
      const sig = sigMap();
      if (_renderSig && JSON.stringify(sig) === JSON.stringify(_renderSig)) return;
      const prev = _renderSig; _renderSig = sig;
      if (!prev || filterActive() || customizing || JSON.stringify(prev.layout) !== JSON.stringify(sig.layout)) { render(); return; }
      let inPlace = true;
      for (const key of Object.keys(sig.apps)) {
        if (JSON.stringify(prev.apps[key]) === JSON.stringify(sig.apps[key])) continue;
        const card = [...el('appsSections').querySelectorAll('.apps-card')].find((c) => c.getAttribute('data-app-key') === key);
        if (!card) { inPlace = false; break; }
        const tpl = document.createElement('template');
        tpl.innerHTML = cardHtml(itemByKey(key), { id: card.getAttribute('data-app-group') });
        const fresh = tpl.content.firstElementChild;
        card.replaceWith(fresh);
        for (const node of fresh.querySelectorAll('[data-thumb-path]')) { try { SandpiePins.thumbInto(node, node.dataset.thumbPath, node.dataset.thumbTitle); } catch (_) {} }
        if (accessKey === key) showAccess(key);
      }
      if (!inPlace) render();
    } catch (e) { console.warn('[apps] failed to load installed apps:', e); el('appsSections').innerHTML = '<div class="apps-empty"><strong>Apps could not be loaded</strong><span>Close the panel and try again.</span></div>'; }
    finally { loading = false; if (pending) { pending = false; refresh(); } }
  }
  function open() {
    if (visible) return;
    if (window.sidePanel && sidePanel.isOpen) sidePanel.close();
    if (window.opfs && opfs.closeFile) opfs.closeFile();
    ensureDom();
    previousFocus = document.activeElement;
    visible = true; el('appsModal').style.display = 'flex';
    if (!isMobile()) {
      const host = el('messagesSide');
      if (host) host.classList.add('viewer-mode');
      document.body.classList.add('viewer-side-open');
    }
    document.body.classList.add('apps-panel-open');
    getSearch().value = ''; query = ''; document.querySelector('.apps-search-clear').hidden = true;
    ownerFilter = ''; const ownerSel = el('appsOwnerFilter'); if (ownerSel) ownerSel.value = 'all';
    el('appsSections').innerHTML = '<div class="apps-empty apps-loading">' + icon('progress_activity') + '<strong>Loading your applications…</strong></div>';
    _renderSig = null;   // the sections host was rebuilt from scratch: always paint once
    refresh();           // what this device listed last time, at once
    // The one moment the team hub is listed (sharing.js does no other listing): its
    // pass fires sandpie-shares-changed, which repaints just what changed.
    try { if (window.SandpieSharing && SandpieSharing.refreshHub) SandpieSharing.refreshHub(); } catch (_) {}
  }
  function close() {
    if (!visible) return;
    visible = false; appsSeq++; clearTimeout(searchTimer); cancelAnimationFrame(focusFrame); focusFrame = 0; closeAccess(); clearDrag();
    const wrap = el('appsModal'); if (wrap) wrap.remove();
    // The side pane comes from the pane manager (conversations.js), not a global lookup.
    const host = window.SandpiePaneEl ? SandpiePaneEl('side') : null;
    const viewerOpen = !!(host && host.querySelector(':scope > .file-viewer'));
    if (host && !viewerOpen) host.classList.remove('viewer-mode');
    if (!viewerOpen) document.body.classList.remove('viewer-side-open');
    document.body.classList.remove('apps-panel-open');
    if (previousFocus && previousFocus.isConnected) previousFocus.focus();
  }
  function later() { if (visible) refresh(); }
  window.addEventListener('sandpie-shares-changed', later);
  try { if (window.SandpieConfig && SandpieConfig.subscribe) SandpieConfig.subscribe(NS, v => {
    // SandpieConfig.set() synchronously notifies our own subscription. Comparing
    // snapshots avoids an async reload immediately after every local layout
    // change, which would otherwise interrupt an active customization flow.
    if (!v || v.version !== 1 || JSON.stringify(v) === JSON.stringify(state)) return;
    state = normalizeState(v); localWrite(); if (visible) refresh();
  }); } catch (_) {}
  document.addEventListener('sandpie:language', () => { if (visible) render(); });
  try { if (window.SandpieConfig && SandpieConfig.ready) SandpieConfig.ready.then(hydrateLayout); } catch (_) {}
  // Compatibility: pins.js used to paint its tile grid into this element. The
  // board owns its own cards now; returning the hidden host prevents it falling
  // back to #homeCenter, while the old API stays intact for other modules.
  function host() { ensureDom(); return el('appsModalBody'); }
  window.SandpieAppsModal = { open, close, host, refresh, isBoard: true, isOpen: () => visible,
    _getState: () => JSON.parse(JSON.stringify({ state, raw, customizing, visible })) };
})();
