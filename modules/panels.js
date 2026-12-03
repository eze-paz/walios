// sandpie /modules/panels.js — panels registered by modules.
//
// A module calls Sandpie.registerPanel({ id, title, icon, order, mount(el), unmount })
// (core.js); SandpiePanels.open(id) shows its panel in a modal
// of the Files/Apps family (.files-modal). mount(el) paints the modal body on
// every open; unmount() runs on close. Nothing here knows any specific panel.
//
// Optional, like every sandpie module: without it, registerPanel still succeeds
// and nothing shows. Rollback: localStorage 'sandpie-registries-off' = '1'.
//
// CLASSIC script (global window.SandpiePanels). Load after core.js.
(function () {
  'use strict';
  const el = (id) => document.getElementById(id);
  let openId = null;

  function ensureModal() {
    if (el('panelModal')) return;
    const wrap = document.createElement('div');
    wrap.className = 'files-modal panel-modal';
    wrap.id = 'panelModal';
    wrap.style.display = 'none';
    wrap.innerHTML =
      '<div class="fm-panel">' +
        '<div class="fm-title">' +
          '<span class="material-symbols-outlined" id="panelModalIcon" style="font-size:18px; color:var(--sp-text-dim);">extension</span>' +
          '<span class="fm-name" id="panelModalName"></span>' +
          '<button class="fm-close" title="Close (Esc)">✕</button>' +
        '</div>' +
        '<div class="fm-body" id="panelModalBody"></div>' +
      '</div>';
    document.body.appendChild(wrap);
    wrap.querySelector('.fm-close').onclick = close;
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && el('panelModal').style.display !== 'none') close();
    });
  }

  function open(id) {
    const p = Sandpie.panels().find(x => x.id === id);
    if (!p) return false;
    ensureModal();
    if (openId && openId !== id) close();
    el('panelModalIcon').textContent = p.icon;
    el('panelModalName').textContent = p.title;
    const body = el('panelModalBody');
    body.innerHTML = '';
    openId = id;
    el('panelModal').style.display = '';
    try { p.mount(body); } catch (e) { console.error('[panels] mount failed for', id, e); body.textContent = 'This panel failed to open: ' + ((e && e.message) || e); }
    return true;
  }
  function close() {
    const m = el('panelModal');
    if (m) m.style.display = 'none';
    if (openId) {
      const p = Sandpie.panels().find(x => x.id === openId);
      try { if (p && p.unmount) p.unmount(); } catch (e) { console.warn('[panels] unmount failed for', openId, e); }
      openId = null;
    }
  }

  // No buttons anywhere: a panel opens only through SandpiePanels.open(id), e.g. from a
  // >>> chat command the module registers (walios monitor: >>> monitor).

  window.SandpiePanels = { open, close, isOpen: () => openId };
})();
