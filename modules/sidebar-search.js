// sidebar-search.js — the Aurora theme's sidebar Search box (and its footer avatar).
//
// Front-end only, no server: typing filters the chat list by title on this
// device; the date / project group headings hide while a query is active.
// The list re-renders often (new turns, renames, sync), so the filter is
// re-applied whenever #convList's children change.
// Ctrl/Cmd+K and the rail search button open the search modal (search-modal.js).
// The box and the rail's search button only exist on screen in Aurora (.au-only).
//
// CLASSIC script (no globals besides window.SandpieSidebarSearch).
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const isAurora = () => /^aurora(-light)?$/.test(document.documentElement.getAttribute('data-theme') || '');

  function apply() {
    const box = $('auSearch'), list = $('convList');
    if (!list) return;
    const q = (box && isAurora() ? box.value : '').trim().toLowerCase();
    for (const li of list.children) {
      let show = true;
      if (q) {
        if (li.classList.contains('conv-group')) show = false;
        else {
          const name = (li.querySelector('.name') || li).textContent.toLowerCase();
          show = name.includes(q);
        }
      }
      const want = show ? '' : 'none';
      if (li.style.display !== want) li.style.display = want;
    }
  }

  function focusBox() {
    const box = $('auSearch');
    if (!box) return;
    if (document.body.classList.contains('sidebar-collapsed') && typeof window.toggleSidebarCollapse === 'function') {
      window.toggleSidebarCollapse();
    }
    requestAnimationFrame(() => { box.focus(); box.select(); });
  }

  function boot() {
    const box = $('auSearch'), list = $('convList');
    if (box) {
      box.addEventListener('input', apply);
      box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { box.value = ''; apply(); box.blur(); } });
    }
    if (list) new MutationObserver(apply).observe(list, { childList: true });
    const rb = $('railSearchBtn');
    if (rb) rb.addEventListener('click', () => { if (window.SandpieSearchModal) window.SandpieSearchModal.open(); else focusBox(); });    // Collapsed rail: the search icon acts as a button - click expands + focuses.
    const srow = document.querySelector('.au-search');
    if (srow) srow.addEventListener('click', (e) => {
      if (document.body.classList.contains('sidebar-collapsed')) { e.preventDefault(); focusBox(); }
    });

    // Leaving Aurora clears the filter so the other themes always show every chat.
    new MutationObserver(() => { if (!isAurora() && box && box.value) { box.value = ''; apply(); } })
      .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  window.SandpieSidebarSearch = { apply, focus: focusBox };
})();
