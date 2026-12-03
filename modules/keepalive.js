/**
 * Keep-alive: background generation support. In the Android app (APK) a real
 * foreground service keeps the app running while a conversation generates and
 * the screen is locked. Browsers: no keep-alive mechanism (the silent-audio
 * hack was removed 2026-10-28). Desktop app: keeps the PC from sleeping
 * while a conversation generates (bridge keepAwake). iOS: no-op.
 *
 * Usage: <script src="modules/keepalive.js?v=1"></script>
 * Hooks: SandpieKeepAlive.start() / .stop() from setStreamSending.
 */
const SandpieKeepAlive = (function () {
  'use strict';


  function isAndroid() {
    return /Android/i.test(navigator.userAgent || '');
  }

  // sandpie Android app (mobile/, Capacitor): a real foreground service keeps
  // the app running while a conversation generates, with an ongoing notification.
  function nativeApp() {
    try { return (window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.SandpieAndroid) || null; } catch (_) { return null; }
  }
  let nativeOn = false, bgHinted = false;
  function setNative(app, on) {
    if (on === nativeOn) return;
    nativeOn = on;
    // Once (per device) on Xiaomi: the exemption is on (backgroundGate saw to it), but
    // HyperOS keeps a second per-app battery setting the app can't read; point at it.
    if (on && !bgHinted && app.requestBackground) {
      bgHinted = true;
      app.backgroundStatus().then((s) => {
        if (!s.xiaomi) return;
        try { if (localStorage.getItem('sandpie-xiaomi-hint')) return; localStorage.setItem('sandpie-xiaomi-hint', '1'); } catch (_) {}
        const t = window.opfs && opfs._toast;
        if (t) t.call(opfs, 'Xiaomi: if replies still pause when minimized, set Battery saver to "No restrictions" in Settings → Install.', 8000);
      }).catch(() => {});
    }
    app.setBusy({ busy: on, label: 'Generating a reply…' }).catch((e) => {
      console.warn('[sandpie] keepalive: native service refused:', e && e.message);
      nativeOn = false;
    });
  }

  // Android app: a turn may only start once sandpie is exempt from battery
  // optimization — otherwise Android (HyperOS above all) freezes it mid-reply the
  // moment it is minimized. Called by sendSingle before every turn. Resolves true
  // to go ahead. If not exempt it opens the system dialog itself and waits for
  // the user to come back from it: allowed → true (the send just continues),
  // declined → false (the caller refuses the turn). Browsers, the desktop app and
  // app builds without the check (< 1.1.2) always get true.
  let gateWait = null;
  async function backgroundGate() {
    const app = nativeApp();
    if (!app || !app.requestBackground) return true;
    const ok = async () => { try { return !!(await app.backgroundStatus()).unrestricted; } catch (_) { return true; } };
    if (await ok()) return true;
    if (gateWait) return gateWait;           // two panes sending at once: one dialog
    gateWait = (async () => {
      let opened = false;
      try { opened = !!(await app.requestBackground()).opened; } catch (_) {}
      if (opened) {
        // The dialog hides the page; the answer is known once it is visible again.
        await new Promise((res) => {
          let sawHidden = false, t = 0;
          const done = () => { document.removeEventListener('visibilitychange', on); clearTimeout(t); res(); };
          const arm = (ms) => { clearTimeout(t); t = setTimeout(done, ms); };
          const on = () => {
            if (document.hidden) { sawHidden = true; arm(120000); }   // dialog is up: give the user time
            else if (sawHidden) done();
          };
          document.addEventListener('visibilitychange', on);
          arm(3000);   // the dialog never covered the page: re-check soon
        });
      }
      return ok();
    })();
    try { return await gateWait; } finally { gateWait = null; }
  }

  // Multi-conv aware: caller passes whether ANY conversation is still
  // generating (anyStreamGenerating()). Idempotent — safe to call on every
  // turn start/end regardless of how many convs are active.
  function refresh(on) {
    const app = nativeApp();
    if (app) setNative(app, !!on);
    setDesktop(!!on);
  }

  // Desktop app: keep the PC from sleeping while a conversation generates
  // (bridge.js keepAwake, Electron powerSaveBlocker). Desktop builds without it: no-op.
  let deskOn = false;
  function setDesktop(on) {
    const sd = window.sandpieDesktop;
    if (!sd || typeof sd.keepAwake !== 'function' || on === deskOn) return;
    deskOn = on;
    sd.keepAwake(on).catch((e) => { console.warn('[sandpie] keepalive: desktop keepAwake failed:', e && e.message); deskOn = !on; });
  }

  // Back-compat single-conv helpers.
  function start() { refresh(true); }
  function stop() { refresh(false); }

  // ---- Turn-end chime -------------------------------------------------
  const SOUND_KEY = 'sandpie-turnsound';
  function soundEnabled() {
    try {
      const c = window.SandpieConfig;
      if (c) {
        const t = c.get('turnsound');
        if (t && typeof t.enabled === 'boolean') return t.enabled;
      }
    } catch (_) {}
    return localStorage.getItem(SOUND_KEY) !== '0'; // default ON
  }
  function setSoundEnabled(on) {
    try {
      const c = window.SandpieConfig;
      if (c) c.set('turnsound', Object.assign({}, c.get('turnsound', {}) || {}, { enabled: !!on }));
    } catch (_) {}
    if (on) localStorage.removeItem(SOUND_KEY);
    else localStorage.setItem(SOUND_KEY, '0');
  }
  let actx = null;
  // Short two-tone turn-end chime.
  function chime() {
    try {
      if (!soundEnabled()) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!actx) actx = new AC();
      if (actx.state === 'suspended') actx.resume();
      const t0 = actx.currentTime;
      [[880, 0, 0.12], [1318.5, 0.13, 0.2]].forEach(([f, at, dur]) => {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0 + at);
        g.gain.exponentialRampToValueAtTime(0.18, t0 + at + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
        o.connect(g); g.connect(actx.destination);
        o.start(t0 + at); o.stop(t0 + at + dur + 0.05);
      });
    } catch (e) { console.warn('[sandpie] keepalive: chime failed:', e); }
  }

  return { start, stop, refresh, backgroundGate, isAndroid, chime, soundEnabled, setSoundEnabled };
})();
window.SandpieKeepAlive = SandpieKeepAlive;
