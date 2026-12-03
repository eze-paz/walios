/* ========== Themes ==========
   A theme is only a data-theme attribute on <html>. Every colour lives in
   sandpie.css (the ":root[data-theme]" palette blocks near the top). The
   user-editable colour pickers and the runtime palette injection were removed
   2026-11; any palettes still saved in config are ignored. */
const _THEMES = ['aurora', 'aurora-light'];

/* ─── persistence: route the theme choice through SandpieConfig's 'appearance'
   namespace when it's loaded (so it syncs across a user's devices via OPFS),
   falling back to the original localStorage key otherwise. ─── */
function _cfg() { return window.SandpieConfig || null; }
function getThemeName() {
  var c = _cfg();
  if (c) { var a = c.get('appearance'); if (a && a.theme) return a.theme; }
  return localStorage.getItem('sandpie-theme') || null;
}
function setThemeName(name) {
  var c = _cfg();
  if (c) c.set('appearance', Object.assign({}, c.get('appearance', {}) || {}, { theme: name }));
  else localStorage.setItem('sandpie-theme', name);
}
// One-time import of the legacy localStorage theme into config. Call only
// after SandpieConfig.ready() so it can't clobber a copy synced from elsewhere.
function _importLegacyAppearance() {
  var c = _cfg(); if (!c) return;
  var cur = c.get('appearance');
  if (cur && typeof cur === 'object') return;   // already present — nothing to import
  var t = localStorage.getItem('sandpie-theme');
  if (t) c.set('appearance', { theme: t });
}

// applyTheme — apply a theme to the DOM WITHOUT persisting. Used at boot and
// when reacting to a config change (e.g. one synced from another device), so it
// must NEVER write back to SandpieConfig — that would re-fire the 'appearance'
// subscriber and loop.
// Saved names that no longer exist (renamed, or retired themes: classic-dark,
// electric, olive-bold, olive and classic-light removed 2026-11 - olive users
// fall back to aurora, olive-light/classic-light to aurora-light) resolve here,
// at read time, without
// rewriting the saved setting; the next theme the user picks replaces it.
var _THEME_ALIASES = { 'midnight': 'aurora', 'classic-dark': 'aurora', 'cyberpunk': 'aurora', 'electric': 'aurora', 'olive-bold': 'aurora', 'olive': 'aurora', 'olive-light': 'aurora-light', 'classic-light': 'aurora-light', 'clear': 'aurora-light', 'light': 'aurora-light' };
function _resolveTheme(name) {
  name = _THEME_ALIASES[name] || name;
  return _THEMES.indexOf(name) >= 0 ? name : 'aurora';
}
function applyTheme(name) {
  name = _resolveTheme(name);
  document.documentElement.setAttribute('data-theme', name);
  _syncThemeChrome();
  updateThemeButtons();
}
// Browser/OS chrome follows the theme: <meta theme-color> takes the accent, and the
// Android app's status/navigation bars take the background (both read from CSS).
function _syncThemeChrome() {
  var cs = getComputedStyle(document.documentElement);
  var accent = cs.getPropertyValue('--sp-accent').trim();
  if (accent) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', accent);
  _syncSystemBars(cs.getPropertyValue('--sp-bg').trim());
}
// setTheme — user action: persist the choice, then apply it.
function setTheme(name) {
  var resolved = _resolveTheme(name);
  setThemeName(resolved);
  applyTheme(resolved);
  _reportTheme(resolved);
}

// _reportTheme — fire-and-forget push of the chosen theme to the server's
// per-user prefs (PATCH /prefs), so /admin "Others" can show which appearance
// each user runs. Never blocks or breaks the theme change.
function _reportTheme(name) {
  try {
    fetch('/prefs', {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appearance: { theme: name, updated_at: Math.floor(Date.now() / 1000) } })
    }).catch(function () {});
  } catch (e) {}
}

function updateThemeButtons() {
  var name = _resolveTheme(getThemeName());
  document.querySelectorAll('.theme-btn[data-t]').forEach(function (b) {
    b.classList.toggle('active', b.dataset.t === name);
  });
  // Sun/moon toggle buttons: show the CURRENT mode (moon in dark, sun in
  // light), matching the foot pill.
  var modeIcon = name === 'aurora' ? 'dark_mode' : 'light_mode';
  document.querySelectorAll('.theme-mode-btn .material-symbols-outlined').forEach(function (s) {
    s.textContent = modeIcon;
  });
  // The foot toggle names the CURRENT mode:
  var isDark = name === 'aurora';
  // moon + "Dark" in dark mode, sun + "Light" in light mode.
  document.querySelectorAll('.au-foot-theme').forEach(function (b) {
    var ic = b.querySelector('.material-symbols-outlined'); if (ic) ic.textContent = isDark ? 'dark_mode' : 'light_mode';
    var lb = b.querySelector('.au-lbl'); if (lb) lb.textContent = isDark ? 'Dark' : 'Light';
  });
}
// toggleThemeMode - the sun/moon button: flip between the dark and light theme.
function toggleThemeMode() {
  var next = _resolveTheme(getThemeName()) === 'aurora' ? 'aurora-light' : 'aurora';
  if (!document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    setTheme(next);
    return;
  }
  var root = document.documentElement;
  if (root.dataset.themeTransitionBusy === '1') return;
  root.dataset.themeTransitionBusy = '1';
  var transition = document.startViewTransition(function () { setTheme(next); });
  transition.finished.catch(function () {}).finally(function () {
    delete root.dataset.themeTransitionBusy;
  });
}
window.toggleThemeMode = toggleThemeMode;

function applySavedCustom() {
  applyTheme(_resolveTheme(getThemeName()));
  _reportTheme(_resolveTheme(getThemeName()));   // also report users who never change theme
}

// Android app (Capacitor): the status and navigation bars take the theme's background
// (SandpieAndroid.setSystemBarColors, app 1.2.1+). Any CSS color → #rrggbb (the native
// side parses only hex); icons dark on a light background, by its luminance.
function _syncSystemBars(bg) {
  try {
    var cap = window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.SandpieAndroid;
    if (!cap || !cap.setSystemBarColors || !bg) return;
    var hex = /^#[0-9a-f]{6}$/i.test(bg) ? bg : null;
    if (!hex) {
      var probe = document.createElement('span');
      probe.style.color = bg; document.documentElement.appendChild(probe);
      hex = rgbaToHex(getComputedStyle(probe).color || ''); probe.remove();
    }
    if (!hex) return;
    var c = [1, 3, 5].map(function (i) { var v = parseInt(hex.substr(i, 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    var lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    cap.setSystemBarColors({ status: hex, nav: hex, iconsDark: lum > 0.4 });
  } catch (e) {}
}

function rgbaToHex(rgba) {
  var m = rgba.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (!m) return null;
  return '#' + [+m[1], +m[2], +m[3]].map(function (x) { return x.toString(16).padStart(2, '0'); }).join('');
}


/* ─── Chat column width ──────────────────────────────────────────────────────
   Deliberately NOT routed through SandpieConfig: a phone, a laptop and a 4K
   monitor want different widths, so this stays a per-device localStorage pref.
   0 / missing = fill the pane (the historical behaviour). */
var _CHAT_WIDTH_KEY = 'sandpie-chat-max-w';
var _CHAT_W_MIN = 560, _CHAT_W_MAX = 1600, _CHAT_W_STEP = 20;   // slider range; at MAX = fill the pane
var _CHAT_W_DEFAULT = 900;   // used when the device has never set a width
// Storage: missing key = default (1240); "0" = user explicitly chose Full; else px.
function getChatWidth() {
  try {
    var raw = localStorage.getItem(_CHAT_WIDTH_KEY);
    if (raw === null || raw === '') return _CHAT_W_DEFAULT;
    var v = parseInt(raw, 10); return v > 0 ? v : 0;
  } catch (e) { return _CHAT_W_DEFAULT; }
}
function _chatWidthLabel(w) { return w ? w + 'px' : 'Full'; }
function applyChatWidth() {
  var w = getChatWidth();
  document.documentElement.style.setProperty('--sp-chat-max-w', w ? w + 'px' : '100%');
  var r = document.getElementById('chatWidthRange'); if (r) r.value = w || _CHAT_W_MAX;
  var v = document.getElementById('chatWidthVal'); if (v) v.textContent = _chatWidthLabel(w);
}
function setChatWidth(px) {
  px = parseInt(px, 10) || 0;
  if (px >= _CHAT_W_MAX) px = 0;   // slider parked at the right end = no cap
  try { localStorage.setItem(_CHAT_WIDTH_KEY, String(px)); } catch (e) {}   // "0" is stored on purpose (explicit Full)
  applyChatWidth();
}
window.setChatWidth = setChatWidth;

/* ─── Settings UI: Appearance lives in the gear modal (SandpieSettings). ─── */
var _CHAT_WIDTH_HTML = '<div style="margin-top:0.75rem;padding-top:0.5rem;border-top:1px solid var(--sp-border);">' +
  '<div style="font-size:0.72rem;color:var(--sp-text-dim);margin-bottom:0.35rem;">Chat width <span style="opacity:0.7">(this device only)</span></div>' +
  '<div class="chat-width-row">' +
  '<input type="range" id="chatWidthRange" min="' + _CHAT_W_MIN + '" max="' + _CHAT_W_MAX + '" step="' + _CHAT_W_STEP + '" ' +
  'oninput="setChatWidth(this.value)" title="Drag right to the end for full width">' +
  '<span class="chat-width-val" id="chatWidthVal"></span>' +
  '</div></div>';
var _APPEARANCE_HTML = `
    <div style="display:flex;gap:0.35rem;flex-wrap:wrap;">
      <button class="ghost theme-btn" data-t="aurora" onclick="setTheme('aurora')" title="Dark theme"><span class="material-symbols-outlined" style="font-size:16px;vertical-align:-3px;margin-right:4px;">dark_mode</span>Dark</button>
      <button class="ghost theme-btn" data-t="aurora-light" onclick="setTheme('aurora-light')" title="Light theme"><span class="material-symbols-outlined" style="font-size:16px;vertical-align:-3px;margin-right:4px;">light_mode</span>Light</button>
    </div>
    </div>` + _CHAT_WIDTH_HTML;
function _setupAppearancePanel() {
  applyChatWidth();   // highlight the active width button
  updateThemeButtons();
}
function injectAppearanceUI() {
  if (window.SandpieSettings) {
    SandpieSettings.register({
      id: 'appearance', title: 'Appearance', order: 20,
      render: function(panel) { panel.innerHTML = _APPEARANCE_HTML; _setupAppearancePanel(); },
    });
    return;
  }
  setTimeout(injectAppearanceUI, 50);   // neither host ready yet — retry
}

function _refreshAppearancePanel() {
  updateThemeButtons();
}
function _bootThemes() {
  applySavedCustom();            // apply the theme immediately from the local mirror
  applyChatWidth();              // per-device chat column width (localStorage)
  injectAppearanceUI();          // register the gear panel (or sidebar fallback)
  var c = window.SandpieConfig;
  if (c) {
    // Once the durable/synced config has been reconciled, migrate any legacy
    // localStorage theme settings (once), then re-apply — a theme synced from
    // another device wins. Also re-apply on any later 'appearance' change.
    c.ready().then(function() { _importLegacyAppearance(); applySavedCustom(); _refreshAppearancePanel(); });
    c.subscribe('appearance', function() { applySavedCustom(); _refreshAppearancePanel(); });
  }
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _bootThemes);
} else {
  _bootThemes();
}
