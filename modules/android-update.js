// Native Android shell updates. Browser and desktop sessions never query the
// catalog or show this notice. The installed plugin, not the user-agent, is the
// authority: old shells report only a version name, new shells add versionCode
// and capabilities (including the verified in-app updater).
const SandpieAppUpdate = (() => {
  'use strict';
  const BUILD = 'diag-2026-11-15a';
  const dlog = (...a) => { try { console.log('[sp-update]', ...a); } catch (_) {} };
  dlog('module loaded', BUILD);
  const CATALOG = '/mobile/android-release.json';
  const DOWNLOAD = '/download/android';
  const VERSION_KEY = 'sp-android-update-dismissed-';
  const state = { native: false, info: null, manifest: null, phase: 'idle', message: '', busy: false, error: '' };
  let plugin = null, root = null, refreshPromise = null, lastChecked = 0, previousFocus = null, backgroundState = [];

  function isNative() {
    try { return !!(window.Capacitor && Capacitor.getPlatform() === 'android' && Capacitor.Plugins && Capacitor.Plugins.SandpieAndroid); }
    catch (_) { return false; }
  }
  function collect(name) {
    if (!root) return null;
    const node = document.createElement(name === 'title' ? 'h2' : name === 'message' ? 'p' : 'span');
    node.id = 'spAndroidUpdate-' + name;
    return node;
  }
  function makeDom() {
    if (root) return;
    root = document.createElement('div');
    root.id = 'spAndroidUpdate'; root.hidden = true;
    const panel = document.createElement('section');
    panel.id = 'spAndroidUpdate-panel'; panel.tabIndex = -1;
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'spAndroidUpdate-title');
    panel.setAttribute('aria-describedby', 'spAndroidUpdate-message');
    root.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !state.busy) { event.preventDefault(); dismiss(); return; }
      if (event.key !== 'Tab') return;
      const items = Array.from(panel.querySelectorAll('button:not([disabled]), a[href]')).filter(el => !el.hidden && el.getClientRects().length);
      if (!items.length) { event.preventDefault(); panel.focus({preventScroll:true}); return; }
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    });
    const icon = collect('icon'); icon.textContent = '↑'; icon.setAttribute('aria-hidden', 'true');
    const title = collect('title');
    const copy = document.createElement('div'); copy.className = 'sp-android-update-copy';
    const message = collect('message'); copy.append(title, message);
    const close = document.createElement('button'); close.type = 'button'; close.className = 'sp-android-update-close';
    close.id = 'spAndroidUpdate-dismiss'; close.title = 'Not now'; close.setAttribute('aria-label', 'Not now, dismiss Android update notice'); close.textContent = '×';
    close.addEventListener('click', dismiss);
    const actions = document.createElement('div'); actions.className = 'sp-android-update-actions';
    const button = document.createElement('a'); button.id = 'spAndroidUpdate-install'; button.className = 'sp-android-update-primary';
    button.addEventListener('click', event => {
      // A legacy shell needs a real top-level link activated by this tap.
      const link = event.currentTarget;
      dlog('install click', 'trusted=' + event.isTrusted, 'tag=' + link.tagName, 'target=' + link.target, 'href=' + link.getAttribute('href'), 'prevented=' + event.defaultPrevented);
      if (link.tagName === 'A' && link.target === '_top') {
        state.phase = 'idle'; state.busy = false;
        dlog('link branch: default top-level navigation allowed');
        setTimeout(() => dlog('post-click 3s', 'visible=' + document.visibilityState, 'focus=' + document.hasFocus()), 3000);
        // Let the activation finish before hiding its originating element.
        setTimeout(dismiss, 0);
        return;
      }
      dlog('native updater branch');
      event.preventDefault();
      void startUpdate();
    });
    const detail = collect('detail');
    const direct = document.createElement('a'); direct.id = 'spAndroidUpdate-direct'; direct.target = '_blank'; direct.rel = 'noopener noreferrer';
    direct.textContent = 'Open download page';
    actions.append(button);
    panel.append(icon, copy, close, detail, actions, direct);
    root.append(panel);
    document.body.appendChild(root);
  }
  function validManifest(data) {
    if (!data || typeof data !== 'object') throw new Error('Invalid update catalog');
    const code = Number(data.versionCode), minimum = Number(data.minimumMicrophoneVersionCode || 0);
    if (!Number.isSafeInteger(code) || code < 1 || typeof data.versionName !== 'string' || !data.versionName.trim()) throw new Error('Invalid update version');
    if (!/^[0-9a-f]{64}$/i.test(String(data.sha256 || ''))) throw new Error('Update checksum is missing');
    if (!Number.isSafeInteger(minimum) || minimum < 0 || minimum > code) throw new Error('Invalid microphone requirement');
    const target = new URL(data.url || DOWNLOAD, location.href);
    if (location.protocol === 'https:' && location.hostname !== 'localhost') {
      if (target.protocol !== 'https:' || target.hostname !== 'sandpie.app' || target.username || target.password || ![0, 443].includes(target.port ? Number(target.port) : 0)) throw new Error('Untrusted update location');
    }
    return { ...data, versionCode: code, versionName: data.versionName.trim(), minimumMicrophoneVersionCode: minimum, url: target.href, notes: String(data.notes || '') };
  }
  function compareNames(a, b) {
    const aa = String(a || '0').split(/[.-]/), bb = String(b || '0').split(/[.-]/);
    for (let i = 0; i < Math.max(aa.length, bb.length); i++) {
      const diff = (Number.parseInt(aa[i] || '0', 10) || 0) - (Number.parseInt(bb[i] || '0', 10) || 0);
      if (diff) return diff < 0 ? -1 : 1;
    }
    return 0;
  }
  function outdated() {
    if (!state.native || !state.manifest || !state.info) return false;
    const code = Number(state.info.versionCode);
    return Number.isSafeInteger(code) && code > 0 ? code < state.manifest.versionCode : compareNames(state.info.version, state.manifest.versionName) < 0;
  }
  function dictationUpdateRequired() {
    if (!state.native || !state.info) return false;
    const capabilities = Array.isArray(state.info.capabilities) ? state.info.capabilities : [];
    if (!capabilities.includes('microphone')) return true;
    const min = state.manifest ? state.manifest.minimumMicrophoneVersionCode : 0;
    const code = Number(state.info.versionCode);
    return !!(min && Number.isSafeInteger(code) && code > 0 && code < min);
  }
  function stale() {
    const text = dictationUpdateRequired() ? 'Microphone access requires a newer Android app shell.' : outdated() ? `Version ${state.manifest.versionName} is available. Your installed version is ${state.info.version || state.info.versionCode || 'unknown'}.` : '';
    return { dictation: dictationUpdateRequired(), available: outdated(), text };
  }
  function setBackgroundInert(disabled) {
    if (disabled) {
      if (backgroundState.length) return;
      backgroundState = Array.from(document.body.children)
        .filter(el => el !== root && el instanceof HTMLElement && !['SCRIPT', 'LINK', 'STYLE'].includes(el.tagName))
        .map(el => ({el, inert:el.inert}));
      for (const item of backgroundState) item.el.inert = true;
    } else {
      for (const item of backgroundState) if (item.el.isConnected) item.el.inert = item.inert;
      backgroundState = [];
    }
  }
  function show(required) {
    if (!state.native) return;
    makeDom();
    state.phase = required && !outdated() ? 'required' : 'available';
    state.error = '';
    render();
  }
  function dismiss() {
    if (state.busy) return;
    if (root) root.hidden = true;
    setBackgroundInert(false);
    if (previousFocus && previousFocus.isConnected) previousFocus.focus({preventScroll:true});
    previousFocus = null;
    if (state.manifest) {
      try { localStorage.setItem(VERSION_KEY + state.manifest.versionCode, String(Date.now())); }
      catch (_) {}
    }
  }
  function reminderDue() {
    if (!state.manifest) return true;
    try {
      const age = Date.now() - Number(localStorage.getItem(VERSION_KEY + state.manifest.versionCode) || 0);
      return age < 0 || age >= 86400000;
    } catch (_) { return true; }
  }
  function render() {
    if (!root) return;
    const wasHidden = root.hidden;
    root.hidden = false;
    setBackgroundInert(true);
    if (wasHidden) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      queueMicrotask(() => {
        const button = root && root.querySelector('#spAndroidUpdate-install');
        if (root && !root.hidden && button && !button.disabled) button.focus({preventScroll:true});
        else if (root && !root.hidden) root.querySelector('#spAndroidUpdate-panel').focus({preventScroll:true});
      });
    }
    const required = state.phase === 'required' || (state.phase === 'available' && dictationUpdateRequired());
    root.querySelector('#spAndroidUpdate-title').textContent = state.manifest ? `SandPie ${state.manifest.versionName} update` : 'SandPie update';
    let message = required ? 'A newer Android shell enables dictation and secure updates.' : `Your Android app can be updated to ${state.manifest ? state.manifest.versionName : 'the latest version'}.`;
    let detail = '';
    let label = 'Update';
    if (state.busy) { label = state.phase === 'checking' ? 'Checking…' : 'Downloading…'; detail = 'The update is checked before the Android installer opens.'; }
    if (state.phase === 'downloading') { label = `Downloading${Number.isFinite(state.progress) ? ' ' + state.progress + '%' : '…'}`; }
    if (state.phase === 'ready') { label = 'Install update'; detail = 'Download verified. Android will ask you to confirm the installation.'; }
    if (state.phase === 'needs-install-permission') { label = 'Continue update'; detail = 'Allow SandPie to install apps in Android settings, return here, and continue. Android will still ask you to confirm.'; }
    if (state.phase === 'install-started') { label = 'Installer opened'; detail = 'Tap Update in Android’s installer. Your existing chats and settings stay in place.'; }
    if (state.error) { message = 'The update could not be prepared'; detail = state.error; label = 'Try again'; }
    root.querySelector('#spAndroidUpdate-message').textContent = message;
    root.querySelector('#spAndroidUpdate-detail').textContent = detail;
    root.querySelector('#spAndroidUpdate-detail').hidden = !detail;
    const button = root.querySelector('#spAndroidUpdate-install');
    button.textContent = label;
    button.disabled = state.busy || state.phase === 'install-started';
    root.querySelector('#spAndroidUpdate-dismiss').disabled = state.busy;
    const capabilities = state.info && Array.isArray(state.info.capabilities) ? state.info.capabilities : [];
    if (button.tagName === 'A') {
      if (!capabilities.includes('updater') || typeof plugin.installUpdate !== 'function') {
        const target = new URL(DOWNLOAD, location.href);
        target.hostname = 'www.sandpie.app'; // external host: gasn2cloud.com is allowNavigation'd, so the WebView would load the APK itself and die silently
        target.searchParams.set('source', 'update');
        button.href = target.href;
        button.target = '_top';
        dlog('legacy link set', button.href);
      } else {
        button.removeAttribute('target');
      }
    }
    const direct = root.querySelector('#spAndroidUpdate-direct');
    direct.href = state.manifest ? state.manifest.url : DOWNLOAD;
    direct.hidden = !state.error;
  }
  async function refresh(force) {
    if (!state.native) return stale();
    if (refreshPromise) return refreshPromise;
    if (!force && state.info && Date.now() - lastChecked < 6 * 60 * 60 * 1000) return stale();
    refreshPromise = (async () => {
      state.info = await plugin.info().catch(error => ({ version: '', versionCode: 0, infoError: String(error && error.message || error) }));
      dlog('plugin.info', JSON.stringify(state.info));
      try {
        const response = await fetch(CATALOG, { cache: 'no-store', credentials: 'same-origin' });
        if (!response.ok) throw new Error('Update service HTTP ' + response.status);
        const data = validManifest(await response.json());
        state.manifest = data;
        dlog('catalog ok', data.versionName, 'code=' + data.versionCode, 'url=' + data.url);
      } catch (error) { state.catalogError = String(error && error.message || error); dlog('catalog error', state.catalogError); }
      lastChecked = Date.now();
      return stale();
    })().finally(() => { refreshPromise = null; });
    return refreshPromise;
  }
  function nativeStatus(next) {
    if (!next || typeof next !== 'object') return;
    state.phase = next.state || state.phase;
    state.progress = next.progress;
    state.busy = next.state === 'downloading' || next.state === 'checking';
    if (next.error) state.error = String(next.error);
    if (next.versionName) {
      state.manifest = { ...(state.manifest || {}), versionCode: Number(next.versionCode), versionName: String(next.versionName), notes: String(next.notes || ''), minimumMicrophoneVersionCode: Number(next.minimumMicrophoneVersionCode || 0), sha256: state.manifest ? state.manifest.sha256 : '', url: state.manifest ? state.manifest.url : DOWNLOAD };
    }
    render();
  }
  async function startUpdate() {
    if (state.busy) return;
    makeDom();
    if (outdated()) {
      state.phase = 'checking'; state.busy = true; state.error = '';
    }
    render();
    const capabilities = state.info && Array.isArray(state.info.capabilities) ? state.info.capabilities : [];
    if (!capabilities.includes('updater') || typeof plugin.installUpdate !== 'function') {
      // Legacy 1.3.1 has no callable external-browser method. The actual
      // top-level link prepared above preserves the user's navigation gesture.
      const link = root.querySelector('#spAndroidUpdate-install');
      if (link.tagName === 'A' && link.target === '_top') { dlog('startUpdate: legacy link already prepared'); return; }
      state.phase = 'idle'; state.busy = false;
      dismiss();
      return;
    }
    try { nativeStatus(await plugin.installUpdate()); }
    catch (error) { state.error = String(error && error.message || error); state.busy = false; render(); }
  }
  async function allowMicrophone() {
    if (!state.native) return true;
    await refresh(false);
    if (dictationUpdateRequired()) { show(true); return false; }
    return true;
  }
  async function boot() {
    state.native = isNative();
    dlog('boot', 'native=' + state.native);
    if (!state.native) return;
    plugin = Capacitor.Plugins.SandpieAndroid;
    dlog('plugin', 'info=' + typeof plugin.info, 'installUpdate=' + typeof plugin.installUpdate, 'addListener=' + typeof plugin.addListener);
    try {
      window.addEventListener('error', e => dlog('window.error', e.message, (e.filename || '') + ':' + e.lineno));
      window.addEventListener('unhandledrejection', e => dlog('unhandledrejection', String(e && e.reason || e)));
      document.addEventListener('visibilitychange', () => dlog('visibilitychange', document.visibilityState));
      window.addEventListener('blur', () => dlog('window.blur'));
      window.addEventListener('pagehide', () => dlog('pagehide'));
      document.addEventListener('click', e => dlog('doc click', e.target && (e.target.id || e.target.tagName), 'trusted=' + e.isTrusted), true);
    } catch (_) {}
    if (typeof plugin.addListener === 'function') Promise.resolve(plugin.addListener('updateStatus', nativeStatus)).catch(() => {});
    await refresh(false);
    const current = stale();
    if (current.available && reminderDue()) show(current.dictation && !current.available);
  }
  const api = {
    isNative, refresh, allowMicrophone, startUpdate, show, dismiss,
    getState: () => ({ native: state.native, info: state.info && { ...state.info }, manifest: state.manifest && { ...state.manifest }, phase: state.phase, busy: state.busy, error: state.error, updateAvailable: outdated(), dictationUpdateRequired: dictationUpdateRequired(), catalogError: state.catalogError || '' }),
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { void boot(); });
  else void boot();
  return api;
})();
window.SandpieAppUpdate = SandpieAppUpdate;


