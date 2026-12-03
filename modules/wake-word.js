// Shared "OK SandPie" wake-word lifecycle. Detection always runs the shared
// on-device Vosk WASM engine; there is no native Android fallback.
(function () {
  'use strict';
  const LS_ENABLED = 'sandpie-wake-word';
  const LEGACY_ENABLED = 'sandpie-android-wake-word';
  const ACTIVE_SPEECH = new Set(['starting', 'recording', 'busy']);
  let _enabled = false;
  let _state = 'idle', _detail = '', _progress = -1;
  let _speechState = 'idle', _ttsActive = false, _wakeStarting = false;
  let _pageHidden = false, _requested = null, _queue = Promise.resolve();
  let _syncTimer = null, _statusEl = null, _toggleEl = null, _actionEl = null;
  let _backend = null, _ready = false;
  // Where the app runs: 'mobile' (the Android app), 'desktop' (the Electron app) or 'browser'.
  function appPlatform() {
    try { if (window.Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform()) return 'mobile'; } catch (_) {}
    return window.sandpieDesktop ? 'desktop' : 'browser';
  }
  // Default until the user flips the switch: on in the mobile app, off in the desktop
  // app and in a browser tab.
  try {
    const saved = localStorage.getItem(LS_ENABLED);
    const legacy = localStorage.getItem(LEGACY_ENABLED);
    _enabled = saved != null ? saved === '1' : legacy != null ? legacy === '1' : appPlatform() === 'mobile';
  } catch (_) {}
  function setState(state, detail, progress) {
    _state = state || 'idle'; _detail = detail || '';
    if (typeof progress === 'number') _progress = progress;
    paint();
  }
  function statusText() {
    if (!_backend) return 'Requires a supported browser or the SandPie app, a secure connection and microphone access.';
    const progress = _state === 'downloading' && _progress >= 0 ? ' ' + _progress + '%' : '';
    if (_detail) return _detail + progress;
    if (!_enabled) return 'Off.';
    return {
      idle: 'Off.', paused: 'Paused while the microphone or speaker is busy.',
      starting: 'Preparing offline detection…', downloading: 'Downloading the offline English model…',
      listening: 'Listening for “OK SandPie”.', triggered: 'Wake word heard — opening dictation…',
    }[_state] || _state || 'Waiting to start…';
  }
  function paint() {
    const listening = !!(_enabled && _state === 'listening' && document.visibilityState !== 'hidden');
    for (const button of document.querySelectorAll('#micBtn, #voiceBtn')) {
      button.dataset.wakeListening = String(listening);
      button.title = listening ? 'Listening for “OK SandPie” (on-device)'
        : (button.id === 'micBtn' ? 'Dictate' : 'Voice mode');
      if (listening) button.setAttribute('aria-label', 'Dictate. On-device OK SandPie listening is active');
      else if (button.id === 'micBtn') button.setAttribute('aria-label', 'Dictate');
    }
    if (_toggleEl) {
      _toggleEl.checked = _enabled; _toggleEl.disabled = !_backend;
      _toggleEl.setAttribute('aria-checked', String(_enabled));
    }
    if (_statusEl) { _statusEl.textContent = statusText(); _statusEl.dataset.state = _state; }
    if (_actionEl) {
      const cancel = _enabled && (_state === 'downloading' || _state === 'starting');
      const retry = _enabled && _state === 'error';
      _actionEl.textContent = cancel ? (_state === 'starting' ? 'Cancel setup' : 'Cancel download') : 'Retry wake word';
      _actionEl.hidden = !(cancel || retry); _actionEl.disabled = !(cancel || retry);
    }
  }
  function enqueue(operation) {
    const result = _queue.then(operation, operation);
    _queue = result.catch(error => setState('error', error && error.message || String(error)));
    return result;
  }
  function makeBackend() {
    const factory = window.SandpieWakeEngineFactory
      || (window.SandpieWakeEngine && window.SandpieWakeEngine.supported() && window.SandpieWakeEngine.create);
    if (factory) {
      let engine;
      const api = {
        kind: 'web',
        start: () => {
          // Construction is lazy: no script, model, worker or microphone is used
          // until the user has opted in and the page is allowed to listen.
          if (!engine) engine = factory({ onState: event => setState(event.state, event.detail, event.progress), onWake });
          return engine.start();
        },
        pause: () => engine ? engine.stop('paused') : Promise.resolve(),
        disable: () => { if (!engine) return Promise.resolve(); const current = engine; engine = null; current.stop('idle'); return current.dispose(); },
        get microphoneActive() { return !!(engine && engine.microphoneActive); },
        get engine() { return engine; },
      };
      _backend = api; return api;
    }
    return null;
  }
  function shouldListen() {
    return !!(_enabled && _backend && !_pageHidden && document.visibilityState !== 'hidden'
      && !ACTIVE_SPEECH.has(_speechState) && !_ttsActive && !_wakeStarting);
  }
  function syncNow() {
    if (!_backend) return Promise.resolve();
    const desired = shouldListen();
    if (_requested === desired) return Promise.resolve();
    _requested = desired;
    if (!desired && _backend.pause) {
      // Invalidate a pending web start before acknowledging microphone release.
      try { void _backend.pause().catch(() => {}); } catch (_) {}
    }
    return enqueue(() => desired === shouldListen()
      ? (desired ? _backend.start() : _backend.pause()) : Promise.resolve());
  }
  function scheduleSync(delay) {
    clearTimeout(_syncTimer);
    _syncTimer = setTimeout(() => { void syncNow().catch(() => {}); }, delay == null ? 70 : delay);
  }
  function acknowledge() {
    try { if (navigator.vibrate) navigator.vibrate(45); } catch (_) {}
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return;
      const ctx = new Audio(); const osc = ctx.createOscillator(); const gain = ctx.createGain();
      osc.type = 'sine'; osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.11);
      osc.connect(gain); gain.connect(ctx.destination); osc.start(); osc.stop(ctx.currentTime + 0.12);
      osc.onended = () => { void ctx.close(); };
    } catch (_) {}
  }
  async function onWake(handoff) {
    if (!_enabled || _wakeStarting || ACTIVE_SPEECH.has(_speechState) || _ttsActive || document.visibilityState === 'hidden') return;
    _wakeStarting = true; _requested = false;
    acknowledge();
    setState('triggered', 'OK SandPie detected, starting dictation');
    try {
      if (!window.SandpieSpeech || typeof window.SandpieSpeech.startRecording !== 'function') throw new Error('Dictation is not ready yet');
      if (handoff && handoff.stream) {
        // Web engine: the wake capture lets go of its audio pipeline first (a recorder
        // started while it tears down stalls and loses audio), then dictation records
        // the same open microphone with the audio heard since just before the phrase.
        await _backend.pause();
        if (!_enabled || document.visibilityState === 'hidden') { handoff.stream.getTracks().forEach((t) => t.stop()); return; }
        await window.SandpieSpeech.startRecording({ source: 'wake-word', stream: handoff.stream, takePreroll: handoff.takePreroll });
        return;
      }
      // No stream handoff (rare web-engine failure): dictation opens its own microphone.
      await _backend.pause();
      if (!_enabled || ACTIVE_SPEECH.has(_speechState) || _ttsActive || document.visibilityState === 'hidden') return;
      await window.SandpieSpeech.startRecording({ source: 'wake-word' });
    } catch (error) {
      setState('error', error && error.message || String(error));
    } finally {
      _wakeStarting = false; _requested = false;
      await syncNow();
    }
  }
  function setEnabled(value) {
    if (value && !_backend) return Promise.reject(new Error('On-device wake listening is unavailable in this browser'));
    _enabled = !!value;
    try { localStorage.setItem(LS_ENABLED, _enabled ? '1' : '0'); } catch (_) {}
    paint();
    if (!_enabled) {
      _wakeStarting = false; _requested = false;
      return Promise.resolve(_backend ? _backend.disable() : null);
    }
    _requested = null; return syncNow();
  }
  function renderPanel(panel) {
    if (!panel || panel.querySelector('#wakeWordRow')) return;
    if (!_backend) makeBackend();
    const wrap = document.createElement('div'); wrap.id = 'wakeWordRow';
    wrap.style.cssText = 'margin-top:0.9rem;padding-top:0.8rem;border-top:1px solid var(--sp-border);';
    const label = document.createElement('label');
    label.style.cssText = 'display:flex;align-items:center;gap:0.55rem;font-size:0.8rem;color:var(--sp-text);cursor:pointer;';
    const toggle = document.createElement('input'); toggle.type = 'checkbox'; toggle.id = 'wakeWordToggle';
    toggle.checked = _enabled; toggle.setAttribute('aria-label', 'Listen for OK SandPie');
    const text = document.createElement('span'); text.textContent = 'Listen for “OK SandPie”';
    label.append(toggle, text);
    const note = document.createElement('p');
    note.style.cssText = 'font-size:0.68rem;color:var(--sp-text-dim);margin:0.4rem 0;line-height:1.45;';
    note.textContent = 'On-device detection while SandPie is visible. Works on web, desktop and Android. A 40 MB English model downloads once. Say your request after it; it is sent when you stop speaking.';
    const status = document.createElement('p'); status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.style.cssText = 'font-size:0.7rem;color:var(--sp-text-dim);margin:0.35rem 0 0;min-height:1.1em;';
    const retry = document.createElement('button'); retry.type = 'button'; retry.id = 'wakeWordCancel'; retry.className = 'ghost';
    retry.textContent = 'Retry wake word'; retry.hidden = true; retry.style.cssText = 'margin-top:0.45rem;';
    wrap.append(label, note, retry, status); panel.appendChild(wrap);
    _statusEl = status; _toggleEl = toggle; _actionEl = retry;
    toggle.addEventListener('change', async () => {
      try { await setEnabled(toggle.checked); }
      catch (error) {
        _enabled = false;
        try { localStorage.setItem(LS_ENABLED, '0'); } catch (_) {}
        _requested = false;
        if (_backend) { try { await _backend.pause(); } catch (_) {} }
        setState('error', error && error.message || String(error));
      } finally { toggle.disabled = !_backend; paint(); }
    });
    retry.addEventListener('click', () => {
      if (_enabled && (_state === 'downloading' || _state === 'starting')) { void setEnabled(false); return; }
      _requested = null; setState('starting', ''); scheduleSync(0); });
    paint();
  }
  function init() {
    if (_ready) return; _ready = true;
    makeBackend();
    document.addEventListener('sandpie:speech-state', event => {
      _speechState = event && event.detail && event.detail.state || 'idle';
      if (ACTIVE_SPEECH.has(_speechState)) _wakeStarting = false;
      scheduleSync();
    });
    document.addEventListener('sandpie:tts-state', event => {
      _ttsActive = !!(event && event.detail && event.detail.active);
      // Pause requests are microphone-safety operations, not cosmetic debounce.
      void syncNow().catch(() => {});
    });
    document.addEventListener('visibilitychange', () => { _pageHidden = document.visibilityState === 'hidden'; paint(); scheduleSync(0); });
    window.addEventListener('pagehide', () => { _pageHidden = true; if (_backend) void _backend.pause().catch(() => {}); });
    window.addEventListener('pageshow', () => { _pageHidden = document.visibilityState === 'hidden'; scheduleSync(0); });
    _ttsActive = !!(window.SandpieTTS && SandpieTTS.isSpeaking && SandpieTTS.isSpeaking());
    _speechState = window.SandpieSpeech && SandpieSpeech.getState ? SandpieSpeech.getState() : 'idle';
    scheduleSync(600);
  }
  window.SandpieWakeWord = {
    init, renderPanel, setEnabled, sync: syncNow,
    get enabled() { return _enabled; }, get state() { return _state; },
    get available() { return !!_backend; }, get engineKind() { return _backend && _backend.kind || null; },
    get microphoneActive() { return !!(_backend && _backend.microphoneActive); },
    get backend() { return _backend; },
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
