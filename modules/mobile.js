// Mobile UI and touch interactions for sandpie
function toggleSidebar() {
  const open = document.body.classList.toggle('sidebar-open');
  const btn = document.querySelector('.hamburger');
  if (btn) btn.textContent = open ? '✕' : '☰';
}
function toggleSidebarCollapse() {
  if (isMobileViewport()) { toggleSidebar(); return; }   // mobile: "collapse" == close the drawer

  const aside = document.querySelector('aside');
  if (!aside) return;
  clearTimeout(aside._morphTimer);
  aside._morphTimer = null;

  const morph = document.documentElement.matches(':is([data-theme="aurora"], [data-theme="aurora-light"])')
    && window.matchMedia('(min-width: 769px) and (hover: hover), (min-width: 769px) and (pointer: fine)').matches;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isCollapsed = aside.classList.contains('morph-collapsing')
    ? false : !aside.classList.contains('collapsed');

  if (morph && isCollapsed && !reduced) {
    // Reverse the established expansion. Keep the expanded layout while the
    // panel and labels reverse, then commit the rail geometry at the end.
    aside.classList.add('morph-collapsing');
    document.body.classList.remove('sidebar-collapsed');
    localStorage.setItem('sandpie-sidebar-collapsed', '1');
    aside._morphTimer = setTimeout(() => {
      aside.classList.add('collapsed');
      aside.classList.remove('morph-collapsing');
      document.body.classList.add('sidebar-collapsed');
      aside._morphTimer = null;
    }, 380);
    return;
  }

  // Expansion, interruption, reduced motion and non-Aurora layouts share this
  // path, so the accepted expansion animation remains unchanged.
  aside.classList.remove('morph-collapsing');
  aside.classList.toggle('collapsed', isCollapsed);
  document.body.classList.toggle('sidebar-collapsed', isCollapsed);
  localStorage.setItem('sandpie-sidebar-collapsed', isCollapsed ? '1' : '');
}
// Ctrl/Cmd+B toggles the sidebar morph (desktop only; skipped while typing).
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'b') return;
  if (isMobileViewport()) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  e.preventDefault();
  toggleSidebarCollapse();
});

// Rail tooltips + accessible names: collapsed icons must name themselves.
// Also restores the persisted collapse state on desktop.
function bootRailMeta() {
  document.querySelectorAll('aside .au-row, aside .au-hide, aside .au-me').forEach((el) => {
    const lbl = el.querySelector('.au-lbl');
    const tip = (lbl && lbl.textContent.trim()) || el.getAttribute('title') || '';
    if (tip) {
      el.setAttribute('data-tip', tip);
      if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', tip);
    }
  });
  try {
    if (localStorage.getItem('sandpie-sidebar-collapsed') === '1' && !isMobileViewport()) {
      const aside = document.querySelector('aside');
      if (aside) aside.classList.add('collapsed');
      document.body.classList.add('sidebar-collapsed');
    }
  } catch (err) {}
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootRailMeta);
else bootRailMeta();

document.addEventListener('submit', () => {
  document.body.classList.remove('sidebar-open');
  const btn = document.querySelector('.hamburger');
  if (btn) btn.textContent = '☰';
});

// On mobile, tapping "+ New chat" should also dismiss the sidebar so the user
// lands straight on the fresh conversation. Desktop keeps the sidebar open.
document.addEventListener('click', (e) => {
  if (!e.target.closest || !e.target.closest('#newChatBtn')) return;
  if (!isMobileViewport()) return;
  document.body.classList.remove('sidebar-open');
  const btn = document.querySelector('.hamburger');
  if (btn) btn.textContent = '☰';
});

function isMobileViewport() {
  return window.matchMedia && window.matchMedia('(max-width: 768px)').matches;
}

let wakeLock = null;
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch (e) {  }
}
function releaseWakeLock() {
  if (wakeLock) {
    try { wakeLock.release(); } catch (e) {}
    wakeLock = null;
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  for (const s of convStreams.values()) {
    if (s.generating) { requestWakeLock(); break; }
  }
});

const LP_DELAY = 500;
const LP_SLOP = 30;
function attachLongPress(el, handler) {
  el.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    el._lp = {
      timer: setTimeout(() => {
        el._lp.timer = null;
        el.classList.remove('lp-active');
        handler({
          currentTarget: el, target: el,
          clientX: el._lp.x, clientY: el._lp.y,
          preventDefault() {}, stopPropagation() {}
        });

        const swallow = (ce) => { ce.stopPropagation(); ce.preventDefault(); };
        document.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => document.removeEventListener('click', swallow, { capture: true }), 350);
      }, LP_DELAY),
      x: t.clientX,
      y: t.clientY,
    };
    el.classList.add('lp-active');
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (!el._lp || !el._lp.timer) return;
    const t = e.touches[0];
    if (Math.abs(t.clientX - el._lp.x) > LP_SLOP || Math.abs(t.clientY - el._lp.y) > LP_SLOP) {
      clearTimeout(el._lp.timer);
      el._lp = null;
      el.classList.remove('lp-active');
    }
  }, { passive: true });
  el.addEventListener('touchend', () => {
    if (el._lp) {
      if (el._lp.timer) clearTimeout(el._lp.timer);
      el._lp = null;
    }
    el.classList.remove('lp-active');
  });
  el.addEventListener('touchcancel', () => {
    if (el._lp) {
      if (el._lp.timer) clearTimeout(el._lp.timer);
      el._lp = null;
    }
    el.classList.remove('lp-active');
  });
}

// Android back button (mobile/ MainActivity asks this first, 1.3.1+): close the
// topmost thing that is open and return true; false lets the app go to the background.
function sandpieBack() {
  const v = document.querySelector('.file-viewer');
  if (v) { (v._close || window.closeFileViewer)(); return true; }
  if (document.body.classList.contains('sidebar-open')) { toggleSidebar(); return true; }
  return false;
}

window.sandpieBack = sandpieBack;
window.toggleSidebar = toggleSidebar;
window.toggleSidebarCollapse = toggleSidebarCollapse;
window.isMobileViewport = isMobileViewport;
window.requestWakeLock = requestWakeLock;
window.releaseWakeLock = releaseWakeLock;
window.attachLongPress = attachLongPress;
window.LP_DELAY = LP_DELAY;
window.LP_SLOP = LP_SLOP;

export {
  toggleSidebar, toggleSidebarCollapse, isMobileViewport,
  requestWakeLock, releaseWakeLock, attachLongPress,
  LP_DELAY, LP_SLOP
};
