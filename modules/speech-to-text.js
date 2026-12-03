// sandpie/modules/speech-to-text.js: Automatic browser-native/Cloud dictation.
// cloud (default): native MediaRecorder captures complete audio windows without a
// VAD; whole-buffer decoding/resampling preserves quiet onsets and the final tail;
// a single ordered queue replaces one interim tail, then commits each final phrase
// exactly once. webspeech: the browser's own recognizer with live interim text.
// Text-to-speech remains in tts.js and shares the Settings > Speech panel.

const SandpieSpeech = (function () {
  'use strict';

  // DIAGNOSTICS ONLY (APK investigation, 2026-11-16): no engine or language
  // decision is changed. This block is removed after the device trace is read.
  const STT_DIAG_REVISION = 'apk-2026-11-17b';
  let _sttDiagSession = 0;
  function sttDiag(event, fields) {
    try {
      const payload = Object.assign({ revision: STT_DIAG_REVISION, at: Math.round(performance.now()) }, fields || {});
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      let cap = null;
      try {
        cap = window.Capacitor;
        payload.runtime = cap && cap.getPlatform ? cap.getPlatform() : 'web';
        payload.nativeApp = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
        payload.recognitionConstructor = !!SR;
        payload.availableFunction = SR ? typeof SR.available : 'no-constructor';
      } catch (_) {}
      if (fields && fields.runtime === undefined && payload.runtime === undefined) payload.runtime = 'web';
      console.log('[stt-diag] ' + event, payload);
    } catch (_) { try { console.log('[stt-diag] ' + event); } catch (_) {} }
  }
  sttDiag('environment', {
    userAgent: navigator.userAgent,
    platform: navigator.platform || '',
    vendor: navigator.vendor || '',
    navigatorLanguage: navigator.language || '',
    navigatorLanguages: Array.from(navigator.languages || []),
    languageModule: !!(window.SandpieLanguage && SandpieLanguage.effective),
    mediaDevices: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
    audioContext: !!(window.AudioContext || window.webkitAudioContext),
    secureContext: window.isSecureContext,
    wasm: typeof WebAssembly,
    crossOriginIsolated: window.crossOriginIsolated,
  });

  const SR = 16000;
  const MAX_PHRASE_SEC = 24;
  const FIRST_REVISION_SEC = 3.0;
  const REVISION_INTERVAL_MS = 2400;
  const WAKE_SILENCE_MS = 1400;
  const WAKE_NO_SPEECH_MS = 8000;
  const WAKE_MAX_MS = 30000;
  // Dictation follows the Account > Reply language picker. Its System default
  // resolves through SandpieLanguage.effective(); there is no speech-specific
  // engine or language override. Native recognition is attempted only when its
  // availability check passes, with Cloud as the fallback.
  function dictationLanguage() {
    let lang = '';
    try { lang = window.SandpieLanguage && SandpieLanguage.effective ? SandpieLanguage.effective() : ''; } catch (_) {}
    lang = String(lang || navigator.language || 'en').replace(/_/g, '-');
    return { cloud: lang.split('-')[0].toLowerCase(), native: lang === 'zh-Hans' ? 'zh-CN' : lang === 'zh-Hant' ? 'zh-TW' : lang };
  }
  const MIC_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 11a7 7 0 0 1-14 0"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/></svg>';
  const STOP_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="3"/></svg>';
  const SPINNER_SVG = '<svg class="stt-spinner" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" opacity="0.25"/><path d="M21 12a9 9 0 0 0-9-9"/></svg>';

  let _state = 'idle', _btn = null, _status = null, _session = null, _lastDrain = Promise.resolve();
  let _recTimer = null, _analyser = null, _levelSrc = null, _meterTimer = null, _meterData = null;
  const _requests = new Map();
  let _btnDone = false, _panelDone = false, _frameId = 0, _levelTick = 0, _level = 0;

  function supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder
      && (window.AudioContext || window.webkitAudioContext)
      && (window.OfflineAudioContext || window.webkitOfflineAudioContext) && window.fetch);
  }
  function setState(next, message) {
    sttDiag('state', { next, message: message || '', session: _session && _session.diagId,
      engine: _session && _session.engine, active: _session && _session.active });
    _state = next;
    if (_btn) {
      _btn.disabled = next === 'busy';
      _btn.classList.toggle('recording', next === 'recording');
      _btn.classList.toggle('busy', next === 'busy' || next === 'starting');
      _btn.innerHTML = next === 'recording' ? STOP_SVG : next === 'starting' || next === 'busy' ? SPINNER_SVG : MIC_SVG;
      _btn.title = next === 'recording' ? 'Stop dictation' : next === 'starting' ? 'Opening microphone…'
        : next === 'busy' ? 'Finishing transcription…' : next === 'error' ? (message || 'Dictation failed') : 'Dictate by voice';
      _btn.setAttribute('aria-pressed', next === 'recording' || next === 'starting' ? 'true' : 'false');
      _btn.setAttribute('aria-label', next === 'recording' ? 'Stop dictation' : next === 'starting' ? 'Opening microphone' : next === 'busy' ? 'Finishing transcription' : 'Start dictation');
    }
    if (_status) {
      _status.textContent = message || (next === 'recording' ? 'Listening · click to finish'
        : next === 'starting' ? 'Opening microphone…' : next === 'busy' ? 'Finishing transcription…' : '');
      _status.dataset.state = next;
    }
    recSurface(next, message);
    recText(message);
    if (_btn) _btn.dataset.speechSource = (_session && _session.source) || '';
    updateMicMode();
    document.dispatchEvent(new CustomEvent('sandpie:speech-state', { detail: {
      state: next, message: message || '', source: (_session && _session.source) || 'manual',
    } }));
  }

  function composer() { return document.getElementById('input') || document.querySelector('textarea'); }
  function joined(base, text) {
    base = String(base || ''); text = String(text || '').replace(/\s+/g, ' ').trim();
    return base + (base && text && !/\s$/.test(base) ? ' ' : '') + text + (text ? ' ' : '');
  }
  // A live phrase replaces only its own previous rendering, never the prompt's
  // committed prefix. If the user edits elsewhere, preserve that edit and stop
  // drawing the stale interim tail rather than reverting their text.
  function drawTail(text) {
    const s = _session, ta = composer();
    if (!s || !ta) { sttDiag('draft:skipped', { session: s && s.diagId, composer: !!ta, text: String(text || '') }); return; }
    sttDiag('draft:draw', { session: s.diagId, engine: s.engine, text: String(text || ''),
      previousRendered: s.rendered || '', valueBefore: ta.value, lastValue: s.lastValue });
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    let cur = ta.value;
    if (s.lastValue != null && cur === s.lastValue) cur = s.base;
    else if (s.rendered && cur.endsWith(s.rendered)) cur = cur.slice(0, -s.rendered.length);
    else if (s.rendered) {
      // Do not destroy a manual edit made while a request was in flight.
      s.base = cur; s.rendered = ''; s.lastValue = cur;
      sttDiag('draft:manual-edit-preserved', { session: s.diagId, value: cur, text: String(text || '') });
      return;
    }
    s.base = cur;
    s.rendered = clean;
    const value = joined(cur, clean);
    s.lastValue = value;
    ta.value = value;
    sttDiag('draft:written', { session: s.diagId, value, rendered: s.rendered });
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    recText(clean);
    try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (_) {}
  }
  function commitTail(text) {
    const s = _session;
    if (!s) { sttDiag('commit:without-session', { text: String(text || '') }); return; }
    sttDiag('commit:before', { session: s.diagId, text: String(text || ''), baseBefore: s.base });
    // Once committed, the text belongs to base, not to another renderable tail.
    drawTail(text || '');
    const ta = composer();
    s.base = ta ? ta.value : s.lastValue;
    s.rendered = ''; s.lastValue = s.base;
    sttDiag('commit:after', { session: s.diagId, value: s.base });
    if (s.phrases && s.phrases[0]) s.phrases[0].finalized = true;
  }

  function resample(samples, rate) {
    if (!rate || rate === SR) return samples;
    const out = new Float32Array(Math.round(samples.length * SR / rate)), k = rate / SR;
    for (let i = 0; i < out.length; i++) {
      const x = i * k, i0 = Math.floor(x), i1 = Math.min(samples.length - 1, i0 + 1);
      out[i] = samples[i0] + (samples[i1] - samples[i0]) * (x - i0);
    }
    return out;
  }
  // Fallback when the wake engine could not cut the wake phrase from the audio: keep
  // the text after its last recognizable spelling.
  const WAKE_TEXT = /\b(?:o\.?\s?k\.?|okay)[\s,.!-]*(?:sand[\s-]*p(?:ie|ye|y|ai|ay|i)|sandy)\b[\s,.!?:;-]*/gi;
  function afterWakePhrase(text) {
    let end = -1, m;
    WAKE_TEXT.lastIndex = 0;
    while ((m = WAKE_TEXT.exec(String(text)))) end = m.index + m[0].length;
    if (end < 0) return text;
    const rest = String(text).slice(end).trim();
    return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : '';
  }
  function wavBase64(samples) {
    const buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
    const str = (p, x) => { for (let i = 0; i < x.length; i++) v.setUint8(p + i, x.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, SR, true); v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true);
    v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const x = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(44 + i * 2, x < 0 ? x * 32768 : x * 32767, true);
    }
    const bytes = new Uint8Array(buf), chunks = [];
    for (let i = 0; i < bytes.length; i += 0x8000) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
    return { audio: btoa(chunks.join('')), duration: samples.length / SR,
      level: samples.reduce((sum, x) => sum + x * x, 0) / (samples.length || 1) };
  }

  // The browser records the entire window, including quiet onsets and the tail.
  // Convert the whole recording at once: incremental per-frame resampling/gating
  // was producing incomplete WAVs and could not be fixed reliably by thresholds.
  async function encode(s, p, finalSnapshot) {
    if (p.prerollReady) await p.prerollReady;
    const blob = new Blob(p.chunks, { type: p.mimeType });
    if (!blob.size) return null;
    try {
      const decoded = await s.ctx.decodeAudioData(await blob.arrayBuffer());
      const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      const offline = new Offline(1, Math.max(1, Math.ceil(decoded.duration * SR)), SR);
      const src = offline.createBufferSource();
      src.buffer = decoded; src.connect(offline.destination); src.start();
      const rendered = await offline.startRendering();
      let samples = rendered.getChannelData(0);
      if (p.preroll && p.preroll.samples.length) {
        const pre = resample(p.preroll.samples, p.preroll.sampleRate);
        const joined = new Float32Array(pre.length + samples.length);
        joined.set(pre, 0); joined.set(samples, pre.length);
        samples = joined;
      }
      return { audio: wavBase64(samples).audio, duration: samples.length / SR };
    } catch (e) {
      // A growing WebM can briefly end inside an undecodable packet. More audio
      // resolves that. Once closed, however, it is a visible retryable failure.
      if (!finalSnapshot) return null;
      throw e;
    }
  }
  async function transcribe(audio, signal) {
    const language = dictationLanguage().cloud;
    sttDiag('cloud:request', { session: _session && _session.diagId, language, audioBase64Length: audio.length });
    const r = await fetch('/api/stt', {
      method: 'POST', credentials: 'include', signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio, lang: dictationLanguage().cloud }),
    });
    const j = await r.json().catch(() => null);
    sttDiag('cloud:response', { session: _session && _session.diagId, status: r.status,
      ok: r.ok, json: !!j, text: j && j.text ? String(j.text) : '', error: j && j.error ? String(j.error) : '' });
    if (!r.ok || !j) throw new Error((j && j.error) || ('Transcription HTTP ' + r.status));
    return String(j.text || '').replace(/\s+/g, ' ').trim();
  }
  function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

  // ── Engine: Web Speech API — the browser's native recognizer, live text ──
  // Desktop Chrome/Edge route audio through the browser's speech service;
  // Android Chrome runs it on-device. Unavailable on Firefox/Safari.
  function webspeechSupported() {
    return !!(window.SpeechRecognition || window.webkitSpeechRecognition) && supported();
  }
  async function webspeechAvailable() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    sttDiag('availability:begin', { constructor: !!SR, mediaVideoCapture: supported() });
    if (!SR || !supported()) return false;
    // Chromium's declared availability covers remote and local recognition.
    // Older implementations lack available(): try recognition, then use the
    // same Cloud fallback if its service rejects startup (as Electron does).
    if (typeof SR.available !== 'function') {
      sttDiag('availability:assumed', { native: dictationLanguage().native });
      return true;
    }
    const options = { langs: [dictationLanguage().native], processLocally: false, quality: 'dictation' };
    try {
      sttDiag('availability:query', { options });
      const value = await SR.available(options);
      sttDiag('availability:result', { options, value, usable: value === 'available' });
      return value === 'available';
    } catch (error) {
      sttDiag('availability:error', { options, name: error && error.name, message: error && error.message, error: String(error) });
      return false;
    }
  }
  let _recog = null, _recogActive = false, _lastFinal = '', _restartTimer = null;
  // Android Chrome re-delivers already-committed finals after an auto-restart;
  // skip a final that duplicates or is contained in what was just committed.
  function webspeechRedelivery(t) {
    const a = (t || '').trim(), b = _lastFinal.trim();
    if (!a || a === b) return true;
    return !!(b && (b.includes(a) || a.includes(b)));
  }
  // Web Speech owns its recognizer but exposes no samples. Open a local,
  // read-only microphone tap for the visualizer, just as Cloud capture does.
  function microphoneError(error) {
    const denied = error && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
    return denied ? 'Microphone permission was denied. Allow microphone access and try again.'
      : 'Could not open the microphone: ' + ((error && error.message) || 'no microphone stream is available');
  }
  async function openMeterAudio(s) {
    // SINGLE-VARIABLE APK EXPERIMENT: do not open the waveform's independent
    // getUserMedia/AudioContext graph during native recognition. This is not
    // an engine fallback: language, recognition and every lifecycle path stay
    // unchanged. The visible surface reports the temporary absence of a meter.
    s.nativeMeterIsolated = !!(window.Capacitor && window.Capacitor.isNativePlatform
      && window.Capacitor.isNativePlatform() && window.Capacitor.getPlatform
      && window.Capacitor.getPlatform() === 'android');
    if (s.nativeMeterIsolated) {
      sttDiag('meter:native-isolated', { session: s.diagId, waveformCapture: false, reason: 'simultaneous-microphone-capture-test' });
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Microphone capture is unavailable');
    if (!s.stream) {
      sttDiag('meter:request', { session: s.diagId });
      s.stream = await navigator.mediaDevices.getUserMedia({ audio: {
        echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1,
      } });
      s.meterCapture = true;
      sttDiag('meter:granted', { session: s.diagId, tracks: s.stream.getTracks().map(t => ({ kind: t.kind, label: t.label,
        readyState: t.readyState, enabled: t.enabled, muted: t.muted })), audioContextState: s.ctx && s.ctx.state });
    }
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) throw new Error('Web Audio is unavailable');
    if (!s.ctx) s.ctx = new Audio({ latencyHint: 'interactive' });
    if (!s.src) s.src = s.ctx.createMediaStreamSource(s.stream);
    sttDiag('meter:ready', { session: s.diagId, audioContextState: s.ctx.state,
      tracks: s.stream.getTracks().map(t => ({ readyState: t.readyState, enabled: t.enabled, muted: t.muted })) });
    if (s.ctx.state === 'suspended') await s.ctx.resume();
  }
  function closeMeterAudio(s) {
    if (!s || !s.meterCapture) return;
    s.meterCapture = false;
    stopLevelMeter();
    try { if (s.src) s.src.disconnect(); } catch (_) {}
    try { if (s.ctx) { const closing = s.ctx.close(); if (closing) closing.catch(() => {}); } } catch (_) {}
    try { if (s.stream) s.stream.getTracks().forEach(track => track.stop()); } catch (_) {}
    s.src = s.ctx = s.stream = null;
  }
  async function startWebspeech(source, existing) {
    sttDiag('native:session-enter', { session: existing && existing.diagId, source });
    const s = existing || {
      source: source || 'manual',
      active: true, finishing: false, aborted: false, abort: new AbortController(),
      engine: 'webspeech', phrases: [],
      pristine: composer() ? composer().value : '', base: composer() ? composer().value : '', rendered: '', error: '', startedAt: Date.now(),
    };
    _session = s;
    if (!s.done) s.done = new Promise(resolve => { s.resolveDone = resolve; });
    setState('starting');
    try {
      await openMeterAudio(s);
    } catch (error) {
      sttDiag('meter:error', { session: s.diagId, name: error && error.name, message: error && error.message, error: String(error) });
      closeMeterAudio(s);
      if (_session === s) {
        _session = null;
        setState(s.cancelled ? 'idle' : 'error', s.cancelled ? '' : microphoneError(error));
        s.resolveDone();
      }
      return s.done;
    }
    // Permission may still be pending when Stop, Cancel or a change of session
    // closes the UI. Never start recognition or retain that late microphone.
    if (_session !== s || s.finishing || s.cancelled) {
      closeMeterAudio(s);
      return s.done;
    }
    if (!wsStart(s)) return fallbackToCloud(s);
    setState('recording');
    return s.done;
  }
  function wsStart(s) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    sttDiag('native:configure', { session: s.diagId, constructor: !!SR });
    if (!SR) return false;
    const r = new SR();
    r.continuous = true;
    r.interimResults = true;
    r.lang = dictationLanguage().native;
    sttDiag('native:language', { session: s.diagId, language: dictationLanguage(),
      effective: (() => { try { return SandpieLanguage.effective(); } catch (error) { return 'ERROR: ' + error; } })(),
      navigatorLanguage: navigator.language, navigatorLanguages: Array.from(navigator.languages || []) });
    // Passive listeners observe the native service independently of SandPie's
    // assigned event properties below; nothing is stopped or prevented.
    if (typeof r.addEventListener === 'function') {
      ['start', 'audiostart', 'soundstart', 'speechstart', 'speechend', 'soundend', 'audioend', 'end', 'error', 'nomatch'].forEach(type => {
        r.addEventListener(type, event => sttDiag('native:event:' + type, {
          session: s.diagId, error: event.error || '', message: event.message || '',
          text: event.alternatives && event.alternatives[0] ? event.alternatives[0].transcript : '',
        }));
      });
    }
    r.onresult = (e) => {
      sttDiag('native:result:received', { session: s.diagId, resultIndex: e.resultIndex,
        resultCount: e.results.length,
        results: Array.from(e.results).map((item, index) => ({ index, final: item.isFinal,
          text: item[0] ? item[0].transcript : '', confidence: item[0] ? item[0].confidence : null })) });
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) {
          const t = res[0].transcript;
          if (webspeechRedelivery(t)) {
            sttDiag('native:result:redelivery-dropped', { session: s.diagId, text: t, lastFinal: _lastFinal });
            continue;
          }
          _lastFinal = t;
          commitTail(t);
        } else interim += res[0].transcript;
      }
      if (interim && _session === s) drawTail(interim);
      if (_session !== s) sttDiag('native:result:stale-session', { session: s.diagId, currentSession: _session && _session.diagId });
      if (_session === s && !s.finishing && _state !== 'recording') setState('recording');
    };
    r.onerror = (e) => {
      sttDiag('native:error', { session: s.diagId, error: e.error, message: e.message || '', timeStamp: e.timeStamp });
      if (e.error === 'no-speech' || e.error === 'aborted') return;   // benign
      // An interface may exist without a usable recognition backend (notably
      // Electron). Switch before showing an error, reusing our microphone tap.
      // A microphone denial stays a permission error, not a service fallback.
      if (['network', 'service-not-allowed', 'language-not-supported', 'audio-capture'].includes(e.error)) {
        sttDiag('fallback:error', { session: s.diagId, error: e.error });
        void fallbackToCloud(s);
        return;
      }
      s.error = 'Voice input error: ' + e.error;
    };
    r.onend = () => {
      sttDiag('native:end-handler', { session: s.diagId, active: _recogActive, finishing: s.finishing,
        currentSession: _session && _session.diagId, rendered: s.rendered || '', lastFinal: _lastFinal });
      // Chrome auto-stops after silence; restart while the user is still
      // recording. A stale interim tail never survives a restart.
      if (_session === s && s.rendered) drawTail('');
      if (_recogActive && !s.finishing) {
        if (_restartTimer) clearTimeout(_restartTimer);
        // start() right inside onend can throw InvalidStateError on mobile —
        // retry after a short delay instead of dying silently.
        _restartTimer = setTimeout(() => {
          _restartTimer = null;
          if (!_recogActive || s.finishing || _session !== s) return;
          sttDiag('native:restart', { session: s.diagId, lang: r.lang });
          try { r.start(); } catch (error) { sttDiag('native:restart-throw', { name: error && error.name, message: error && error.message, error: String(error) }); }
        }, 250);
      }
    };
    _recog = r;
    _recogActive = true;
    _lastFinal = '';
    if (_restartTimer) { clearTimeout(_restartTimer); _restartTimer = null; }
    try {
      sttDiag('native:start-call', { session: s.diagId, lang: r.lang });
      r.start();
      sttDiag('native:start-returned', { session: s.diagId, lang: r.lang });
    } catch (e) {
      sttDiag('native:start-threw', { session: s.diagId, lang: r.lang, name: e && e.name, message: e && e.message, error: String(e) });
      _recogActive = false;
      return false;
    }
    return true;
  }
  function finishWebspeech(s, error) {
    setState('busy');
    sttDiag('native:finish', { session: s.diagId, cancelled: s.cancelled, error: error || s.error || '', rendered: s.rendered || '', lastFinal: _lastFinal });
    // Promote the live tail only if it is still unconfirmed text at the end of
    // the composer; committed text after it means the tail is already stale.
    if (s.cancelled) revertTail(s);
    else if (s.rendered) {
      const ta = composer();
      if (ta && ta.value.endsWith(s.rendered)) commitTail(s.rendered);
      else s.rendered = '';
    }
    _recogActive = false;
    if (_restartTimer) { clearTimeout(_restartTimer); _restartTimer = null; }
    try { if (_recog) _recog.stop(); } catch (_) {}
    // onend may still be in flight; settle shortly, then close the session.
    setTimeout(() => {
      if (_session === s) {
        closeMeterAudio(s);
        _session = null;
        setState(error || s.error ? 'error' : 'idle', error || s.error || '');
        s.resolveDone();
      }
    }, 400);
    return s.done;
  }
  // Cloud audio windows retain the complete onset and final tail.
  function startWindow(s) {
    if (_session !== s || !s.active || !s.stream) return;
    const recorder = new MediaRecorder(s.stream, { mimeType: s.mimeType });
    const p = { id: ++s.phraseId, chunks: [], mimeType: recorder.mimeType,
      startedAt: performance.now(), seconds: 0, text: '', lastRequest: 0,
      lastEncodedAt: 0, requests: 0, duration: 0, attempts: 0, closed: false,
      recorder, finishing: null };
    p.finishing = new Promise(resolve => { p.resolveClosed = resolve; });
    recorder.ondataavailable = event => { if (event.data.size) p.chunks.push(event.data); };
    recorder.onerror = () => { if (_session === s) void finish(s, 'Audio recording failed'); };
    recorder.onstop = () => {
      clearTimeout(p.timer);
      p.closed = true; p.seconds = (performance.now() - p.startedAt) / 1000;
      p.resolveClosed();
      if (_session === s && s.active) startWindow(s); // next window starts immediately
      pump(s);
    };
    p.timer = setTimeout(() => { if (s.phrase === p) closePhrase(s); }, MAX_PHRASE_SEC * 1000);
    s.phrase = p; s.phrases.push(p);
    // The first window of a wake session starts with what the wake engine heard.
    if (s.takePreroll && p.id === 1) {
      // May be async: the wake engine cuts the wake phrase out of the audio first.
      const take = s.takePreroll;
      p.prerollReady = Promise.resolve().then(() => take()).then((pre) => {
        p.preroll = pre && pre.samples && pre.samples.length ? pre : null;
        sttDiag('wake:preroll', { session: s.diagId, seconds: p.preroll ? +(p.preroll.samples.length / p.preroll.sampleRate).toFixed(2) : 0,
          trimmed: !!(pre && pre.trimmed), cutAt: pre && pre.cutAt });
      }, (e) => { p.preroll = null; sttDiag('wake:preroll-failed', { session: s.diagId, error: String((e && e.message) || e) }); });
      s.takePreroll = null;
    }
    recorder.start(500);
    pump(s);
  }
  function closePhrase(s) {
    const p = s.phrase;
    if (!p) return Promise.resolve();
    s.phrase = null;
    if (p.recorder.state !== 'inactive') p.recorder.stop();
    else { p.closed = true; p.resolveClosed(); }
    return p.finishing;
  }
  function pump(s) {
    if (s.pumpRunning || s.aborted) return;
    s.pumpRunning = true;
    const loop = (async () => {
      while (_session === s && !s.aborted && (s.active || s.phrases.length)) {
        const p = s.phrases[0], now = performance.now();
        if (!p) { await sleep(120); continue; }
        p.seconds = Math.max(p.seconds, (now - p.startedAt) / 1000);
        if (p.closed && !p.chunks.length) { commitTail(p.text); s.phrases.shift(); continue; }
        const revised = p.seconds + (p.preroll ? p.preroll.samples.length / p.preroll.sampleRate : 0) >= FIRST_REVISION_SEC &&
          (p.lastRequest === 0 || now - p.lastRequest >= REVISION_INTERVAL_MS);
        if (!p.closed && !revised) { await sleep(180); continue; }
        if (now < p.retryAt) { await sleep(Math.min(300, p.retryAt - now)); continue; }

        // A final frame may already contain the newest complete recording. Do
        // not repeat an identical blob, but never overwrite a later interim.
        const blob = new Blob(p.chunks, { type: p.mimeType });
        p.lastRequest = now; p.lastBlobSize = blob.size; p.requests++;
        try {
          const encoded = await encode(s, p, p.closed);
          if (_session !== s || s.aborted) return;
          if (!encoded) { await sleep(300); continue; }
          p.duration = encoded.duration;
          let text = await transcribe(encoded.audio, s.abort.signal);
          if (_session !== s || s.aborted) return;
          if (p.preroll) {
            // The wake phrase was cut from the audio; only if that failed, drop it by text.
            if (!p.preroll.trimmed) text = afterWakePhrase(text);
            // Words said before dictation opened count as speech: the endpointer then
            // ends the session on the silence that follows instead of waiting for more.
            if (text && !s.heardSpeech) { s.heardSpeech = true; s.voiceAt = performance.now(); }
          }
          // Phrases are handled strictly one at a time. An older request can
          // never replace a newer version of this phrase or a completed one.
          p.text = text || p.text;
          if (p.closed) { commitTail(p.text); s.phrases.shift(); }
          else drawTail(p.text);
        } catch (e) {
          if (_session !== s || s.aborted) return;
          p.attempts++;
          if (p.attempts >= 3) {
            commitTail(p.text);
            s.phrases.shift();
            s.error = 'Some speech could not be transcribed: ' + ((e && e.message) || e);
            setState(s.active ? 'recording' : 'error', s.error);
            continue;
          }
          p.retryAt = performance.now() + 900 * p.attempts;
          if (_status) _status.textContent = 'Connection hiccup · retrying…';
        }
      }
    })();
    s.pumpPromise = loop.finally(() => {
      s.pumpRunning = false;
      if (_session === s && !s.aborted && (s.active || s.phrases.length) && !s.finishing) pump(s);
    });
  }
  function teardownCapture(s) {
    try { if (s.stream) s.stream.getTracks().forEach(track => track.stop()); } catch (_) {}
    s.stream = null;
  }
  async function startCloud(s) {
    sttDiag('cloud:begin', { session: s.diagId, existingStream: !!s.stream,
      tracks: s.stream ? s.stream.getTracks().map(t => ({ readyState: t.readyState, muted: t.muted, enabled: t.enabled })) : [] });
    try {
      if (s.stream && !s.ctx) {
        // Wake hand-over: the wake microphone's clone is already live.
        s.ctx = new (window.AudioContext || window.webkitAudioContext)();
        if (s.ctx.state === 'suspended') await s.ctx.resume();
      }
      if (!s.stream) {
        sttDiag('cloud:mic-request', { session: s.diagId });
        s.stream = await navigator.mediaDevices.getUserMedia({ audio: {
          echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1,
        } });
        s.ctx = new (window.AudioContext || window.webkitAudioContext)();
        if (s.ctx.state === 'suspended') await s.ctx.resume();
      }
      if (_session !== s || s.aborted || s.finishing) { teardownCapture(s); return; }
      s.mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
        .find(type => MediaRecorder.isTypeSupported(type));
      if (!s.mimeType) throw new Error('This browser has no supported audio recorder');
      for (const track of s.stream.getAudioTracks()) {
        track.onended = () => { if (_session === s && s.active) void finish(s, 'Microphone disconnected'); };
      }
      sttDiag('cloud:capture-started', { session: s.diagId, mimeType: s.mimeType, audioContextState: s.ctx && s.ctx.state });
      startWindow(s);
      setState('recording');
    } catch (e) {
      if (s.ctx) await s.ctx.close().catch(() => {});
      teardownCapture(s); s.active = false; s.aborted = true;
      if (_session === s) _session = null;
      stopLevelMeter();
      setState('error', 'Microphone unavailable: ' + ((e && e.message) || e));
      s.resolveDone();
    }
    return s.done;
  }
  function newSession(engine, source) {
    const s = {
      diagId: ++_sttDiagSession,
      active: true, finishing: false, aborted: false, abort: new AbortController(),
      engine, source, phrase: null, phrases: [], phraseId: 0, stream: null, ctx: null,
      pristine: composer() ? composer().value : '', base: composer() ? composer().value : '', rendered: '', error: '', pumpPromise: null, startedAt: Date.now(),
    };
    sttDiag('session:new', { session: s.diagId, engine, source });
    s.done = new Promise(resolve => { s.resolveDone = resolve; });
    return s;
  }
  async function fallbackToCloud(s) {
    if (_session !== s || s.cloudFallback || s.finishing || s.cancelled) return;
    sttDiag('fallback:begin', { session: s.diagId, rendered: s.rendered || '', lastFinal: _lastFinal });
    s.cloudFallback = true;
    const nativePhrase = s.rendered;
    _recogActive = false;
    if (_restartTimer) { clearTimeout(_restartTimer); _restartTimer = null; }
    if (_recog) { try { _recog.onend = null; _recog.onerror = null; _recog.abort(); } catch (_) {} }
    _recog = null;
    // Only native interim text may be replaced by Cloud. Do not lose a final
    // phrase that has already been committed to the composer.
    if (_session === s && nativePhrase && !s.finishing) drawTail('');
    s.engine = 'cloud';
    s.error = '';
    s.phrase = null; s.phrases = []; s.phraseId = 0; s.pumpPromise = null;
    setState('starting');
    return startCloud(s);
  }
  async function startRecording(options) {
    if (_session) return _state === 'idle' ? undefined : _session.done;
    const source = options && options.source === 'wake-word' ? 'wake-word' : 'manual';
    // Install the session before awaiting capability or permission checks, so
    // Stop/Cancel immediately owns and can finish every pending startup path.
    const s = newSession('webspeech', source);
    _session = s;
    if (source === 'wake-word' && options && options.stream) { s.stream = options.stream; s.handedOver = true; s.takePreroll = options.takePreroll || null; }
    // Dictating is intent to send: warm the provider prompt cache now (mic click
    // or wake phrase), exactly as focusing the composer does.
    try { if (window.SandpieCacheWarmer) SandpieCacheWarmer.onFocusIntent(composer()); } catch (_) {}
    // Wake-word commands are hands-free: once the endpointer below ends the
    // session after speech + silence, send through the real form. Never send
    // cancelled/failed sessions, no-speech sessions or an unchanged composer.
    if (source === 'wake-word') s.done.then(() => {
      const ta = composer();
      if (s.cancelled || s.error || !s.heardSpeech || _session || !ta || !ta.value.trim()
        || ta.value.trim() === s.pristine.trim() || !ta.form || typeof ta.form.requestSubmit !== 'function') return;
      sttDiag('wake:auto-submit', { session: s.diagId });
      try { document.dispatchEvent(new CustomEvent('sandpie:wake-submit')); } catch (_) {}
      ta.form.requestSubmit();
    }).catch(() => {});
    sttDiag('session:start', { session: s.diagId, source, language: dictationLanguage(), navigatorLanguage: navigator.language });
    setState('starting');
    // Cloud is the only dictation engine (2026-11-17): the native Web Speech
    // recognizer cannot coexist with the waveform capture on Android.
    const useNative = false;
    sttDiag('session:availability-decision', { session: s.diagId, useNative });
    if (_session !== s || s.finishing || s.cancelled || s.aborted) return s.done;
    sttDiag('permission:allow-microphone-query', { session: s.diagId, modulePresent: !!window.SandpieAppUpdate });
    const appPermission = window.SandpieAppUpdate ? await SandpieAppUpdate.allowMicrophone() : true;
    sttDiag('permission:allow-microphone-result', { session: s.diagId, allowed: !!appPermission });
    if (!appPermission) {
      if (_session === s) { _session = null; setState('idle'); s.active = false; s.resolveDone(); }
      return s.done;
    }
    if (_session !== s || s.finishing || s.cancelled || s.aborted) return s.done;
    if (useNative) return startWebspeech(source, s);
    s.engine = 'cloud';
    return startCloud(s);
  }
  async function finish(s, error) {
    if (!s || s.finishing) return s && s.done;
    s.finishing = true; s.active = false;
    if (s.engine === 'webspeech') return finishWebspeech(s, error);
    setState('busy');
    // Stop the recorder before stopping its tracks: its last data is essential.
    await closePhrase(s);
    teardownCapture(s);
    pump(s);
    while (!s.aborted && (s.phrases.length || s.pumpRunning)) await sleep(100);
    if (s.ctx) await s.ctx.close().catch(() => {});
    if (_session === s) {
      if (s.cancelled) revertTail(s);
      else if (s.rendered) commitTail(s.rendered);
      _session = null;
      setState(error || s.error ? 'error' : 'idle', error || s.error || '');
      s.resolveDone();
    }
  }
  function stopRecording() {
    if (!_session) return _lastDrain;
    const s = _session;
    _lastDrain = (async () => { await finish(s); await s.done; })();
    return _lastDrain;
  }
  async function onMicClick() {
    if (_session && (_state === 'recording' || _state === 'starting')) await stopRecording();
    else if (!_session) await startRecording();
  }

  function injectButton() {
    if (document.getElementById('micBtn')) {
      _btn = document.getElementById('micBtn');
      _status = document.getElementById('sttLiveStatus');
      buildRecBar(); updateMicMode(); return true;
    }
    const bar = document.querySelector('.input-bar');
    if (!bar) return false;
    bar.classList.add('stt-composer-actions');
    const btn = document.createElement('button');
    btn.type = 'button'; btn.id = 'micBtn'; btn.className = 'mic-btn';
    btn.title = 'Dictate by voice'; btn.setAttribute('aria-label', 'Start dictation');
    btn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = MIC_SVG; btn.addEventListener('click', onMicClick);
    // The terminal toolbar slot belongs to one action: Mic, Send or Stop.
    bar.appendChild(btn);
    const send = document.getElementById('sendBtn');
    const status = document.createElement('span');
    status.id = 'sttLiveStatus'; status.className = 'sm-sr-only stt-live-status';
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    bar.appendChild(status);
    _btn = btn; _status = status;
    buildRecBar();
    const ta = composer();
    if (ta) ta.addEventListener('input', updateMicMode);
    // conversations.js clears the textarea without an input event and switches
    // Send -> Stop -> Send through .sending. Follow that state transition so the
    // terminal action returns to Mic when an empty composing turn completes.
    if (send) {
      const observer = new MutationObserver(updateMicMode);
      observer.observe(send, { attributes: true, attributeFilter: ['class'], childList: true });
    }
    updateMicMode();
    return true;
  }

  // Concept C: the composer becomes the listening surface, not a second strip.
  function langLabel() {
    const lang = dictationLanguage().cloud;
    try { if (window.SandpieLanguage && SandpieLanguage.nativeName) return SandpieLanguage.name(SandpieLanguage.effective()); } catch (_) {}
    try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(lang); }
    catch (_) { return lang.toUpperCase(); }
  }
  function buildRecBar() {
    if (document.getElementById('sttRec')) return;
    const wrap = document.querySelector('.input-wrap');
    if (!wrap) return;
    const surface = document.createElement('div');
    surface.id = 'sttRec'; surface.className = 'stt-rec'; surface.hidden = true;
    // The transcript sits where typed text goes; cancel, timer and waveform
    // take over the toolbar row beside the fixed mic/stop button.
    surface.innerHTML = '<div class="stt-focus-transcript" id="sttRecTranscript"></div>';
    const toolbar = wrap.querySelector('.input-bar');
    wrap.insertBefore(surface, toolbar || null);
    const bar = document.createElement('div');
    bar.id = 'sttRecBar'; bar.className = 'stt-rec-bar'; bar.hidden = true;
    bar.innerHTML = '<button type="button" class="stt-cancel" id="sttRecCancel" title="Cancel dictation" aria-label="Cancel dictation">'
      + '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>'
      + '<span class="stt-time" id="sttRecTime">0:00</span>'
      + '<div class="stt-wave" aria-label="Live microphone waveform">' + '<i></i>'.repeat(160) + '</div>';
    bar.querySelector('#sttRecCancel').addEventListener('click', cancelRecording);
    if (toolbar) toolbar.insertBefore(bar, document.getElementById('micBtn'));
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && _session && !e.repeat) {
        e.preventDefault(); e.stopPropagation(); void cancelRecording();
      }
    });
  }
  function updateMicMode() {
    const bar = _btn ? _btn.parentNode : null;
    if (!bar || !_btn) return;
    const ta = composer();
    const active = ['starting', 'recording', 'busy'].includes(_state);
    const send = document.getElementById('sendBtn');
    const generating = !!(send && send.classList.contains('sending'));
    const hasText = !!(ta && ta.value.trim());
    // Generation owns the same terminal action: Stop while sending, then Mic
    // only when the composer is empty (Send if a new draft was typed).
    const mic = active || (!generating && !hasText);
    bar.classList.add('stt-composer-actions');
    bar.classList.toggle('stt-mic-mode', mic);
    _btn.setAttribute('aria-hidden', mic ? 'false' : 'true');
    _btn.tabIndex = mic ? 0 : -1;
    if (send) {
      send.setAttribute('aria-hidden', mic ? 'true' : 'false');
      send.tabIndex = mic ? -1 : 0;
    }
    if (!active) {
      _btn.setAttribute('aria-label', 'Start dictation');
      if (_state === 'idle') _btn.title = 'Dictate by voice';
    }
  }
  function updateRecClock() {
    const el = document.getElementById('sttRecTime');
    if (!el || !_session) return;
    const t = Math.max(0, Math.floor((Date.now() - (_session.startedAt || Date.now())) / 1000));
    el.textContent = Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
  }
  function recSurface(next) {
    const surface = document.getElementById('sttRec');
    const wrap = document.querySelector('.input-wrap');
    if (!surface || !wrap) return;
    const focused = ['starting', 'recording', 'busy'].includes(next);
    const bar = document.getElementById('sttRecBar');
    if (bar) bar.hidden = !focused;
    if (!focused) surface.hidden = true;
    wrap.classList.toggle('stt-listening', focused);
    wrap.dataset.dictationState = next;
    if (next === 'recording') {
      const time = document.getElementById('sttRecTime');
      if (time) time.textContent = '0:00';
      updateRecClock();
      startLevelMeter(_session);
      if (_recTimer) clearInterval(_recTimer);
      _recTimer = setInterval(updateRecClock, 250);
    } else if (next === 'starting' || next === 'busy') {
      stopLevelMeter();
      if (_recTimer) { clearInterval(_recTimer); _recTimer = null; }
    } else {
      stopLevelMeter();
      if (_recTimer) { clearInterval(_recTimer); _recTimer = null; }
    }
  }
  // Shows only what this session dictated (the composer past its prior draft);
  // status words live in the screen-reader status, never on the surface.
  function recText() {
    const line = document.getElementById('sttRecTranscript');
    if (!line) return;
    const s = _session, ta = composer();
    let text = '';
    if (s && ta) text = ta.value.startsWith(s.pristine) ? ta.value.slice(s.pristine.length) : ta.value;
    line.textContent = text.trim();
    line.scrollTop = line.scrollHeight;
    // Before any words, the composer is just the toolbar row.
    const surface = document.getElementById('sttRec');
    if (surface) surface.hidden = !line.textContent || !['starting', 'recording', 'busy'].includes(_state);
  }
  function startLevelMeter(s) {
    stopLevelMeter();
    const wave = document.querySelector('#sttRecBar .stt-wave');
    const bars = wave ? Array.from(wave.children) : [];
    if (!bars.length) return;
    if (s && s.nativeMeterIsolated) {
      wave.hidden = true;
      sttDiag('meter:isolated-surface', { session: s.diagId, visible: false });
      return;
    }
    if (!s || !s.ctx || !s.stream) {
      if (_session === s) setState('error', 'Live microphone visualization is unavailable');
      return;
    }
    try {
      const an = s.ctx.createAnalyser();
      an.fftSize = 1024;
      an.smoothingTimeConstant = 0;
      const src = s.src || s.ctx.createMediaStreamSource(s.stream);
      src.connect(an);
      _analyser = an; _levelSrc = src; _meterData = new Float32Array(an.fftSize);
      wave.dataset.audio = 'real';
    } catch (_) {
      _analyser = null;
      setState('error', 'Live microphone visualization is unavailable');
      return;
    }
    // A rolling 1.4-second envelope of the actual time-domain microphone
    // samples. No sine pattern, decay script or CSS animation invents motion.
    const analyser = _analyser, data = _meterData;
    const history = new Float32Array(bars.length);
    const startedAt = performance.now();
    let floor = 0.02, voiced = 0, lastVoiceAt = startedAt;
    const draw = () => {
      analyser.getFloatTimeDomainData(data);
      let peak = 0;
      for (let i = 0; i < data.length; i++) {
        const value = Math.abs(data[i]);
        if (Number.isFinite(value) && value > peak) peak = value;
      }
      if (s.source === 'wake-word' && _session === s && !s.finishing) endpoint(peak);
      history.copyWithin(0, 1);
      history[history.length - 1] = peak;
      bars.forEach((bar, i) => {
        bar.style.height = (3 + Math.min(1, history[i] * 3) * 21).toFixed(2) + 'px';
      });
    };
    // Wake-word endpointing on the same samples. Levels are relative to this
    // mic's own noise floor (phone mics with auto-gain off speak near 0.01):
    // the floor drops at once to the quietest real frame (pure-zero frames from
    // a stream that has not started yet are ignored), adapts within ~1 s to
    // steady noise, and creeps up only very slowly during speech.
    // Speech = several consecutive frames 3x above it, end = WAKE_SILENCE_MS of
    // quiet after speech. At WAKE_NO_SPEECH_MS without detected speech the
    // session ends without sending (STT can invent words from silence); any
    // transcribed text stays in the composer for the user to send or clear.
    function endpoint(peak) {
      const now = performance.now();
      if (peak >= 0.0005) {
        if (peak < floor) floor = peak;
        else if (peak <= floor * 3) floor += (peak - floor) * 0.05;
        else floor *= 1.001;
      }
      if (peak > Math.max(0.004, floor * 3)) {
        if (++voiced >= 3) { s.heardSpeech = true; lastVoiceAt = now; }
      } else voiced = 0;
      if (s.voiceAt > lastVoiceAt) lastVoiceAt = s.voiceAt;
      if (s.heardSpeech && (now - lastVoiceAt > WAKE_SILENCE_MS || now - startedAt > WAKE_MAX_MS)) {
        // WAKE_MAX_MS: a safety cap so a misjudged noise floor can never keep a
        // hands-free session open forever; what was said is still sent.
        sttDiag('wake:end-of-speech', { session: s.diagId, floor, peak, capped: now - lastVoiceAt <= WAKE_SILENCE_MS });
        void finish(s);
      } else if (!s.heardSpeech && now - startedAt > WAKE_NO_SPEECH_MS) {
        sttDiag('wake:no-speech', { session: s.diagId, floor, peak });
        void finish(s);
      }
    }
    draw();
    _meterTimer = setInterval(draw, 45);
  }
  function stopLevelMeter() {
    if (_meterTimer) { clearInterval(_meterTimer); _meterTimer = null; }
    try { if (_levelSrc && _analyser) _levelSrc.disconnect(_analyser); } catch (_) {}
    _levelSrc = null; _analyser = null; _meterData = null;
    const wave = document.querySelector('#sttRecBar .stt-wave');
    if (wave) { wave.hidden = false; delete wave.dataset.audio; Array.from(wave.children).forEach(bar => { bar.style.height = ''; }); }
  }
  function revertTail(s) {
    const ta = composer();
    if (ta) {
      ta.value = s.pristine || '';
      s.base = ta.value; s.rendered = ''; s.lastValue = ta.value;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
  async function cancelRecording() {
    const s = _session;
    if (!s) return;
    // Cancel is teardown, not Stop's finish-and-drain path. In particular, an
    // offline Cloud request must never keep the recording surface or mic open.
    s.cancelled = true;
    s.aborted = true;
    s.active = false;
    s.finishing = true;
    try { s.abort.abort(); } catch (_) {}
    if (_restartTimer) { clearTimeout(_restartTimer); _restartTimer = null; }
    _recogActive = false;
    try { if (_recog) { _recog.onend = null; _recog.onerror = null; _recog.abort(); } } catch (_) {}
    _recog = null;
    const phrase = s.phrase;
    s.phrase = null;
    s.phrases.length = 0;
    if (phrase) {
      clearTimeout(phrase.timer);
      try { phrase.recorder.onerror = null; } catch (_) {}
      try { if (phrase.recorder.state !== 'inactive') phrase.recorder.stop(); } catch (_) {}
    }
    stopLevelMeter();
    if (_recTimer) { clearInterval(_recTimer); _recTimer = null; }
    closeMeterAudio(s);
    teardownCapture(s);
    try { if (s.ctx) { const closing = s.ctx.close(); if (closing) closing.catch(() => {}); } } catch (_) {}
    s.src = s.ctx = s.stream = null;
    revertTail(s);
    _session = null;                 // all late recorder/response events are stale
    setState('idle');
    s.resolveDone();                 // wake sessions see cancelled and never submit
  }
  function renderPanel(panel) {
    // help text removed per owner request (2026-11-17): the section renders controls only
    panel.innerHTML = '';
  }
  function speechSection(panel, title, sub, first) {
    const sec = document.createElement('section');
    sec.style.cssText = first ? '' : 'margin-top:1.1rem;padding-top:0.9rem;border-top:1px solid var(--sp-border);';
    const head = document.createElement('div'); head.style.cssText = 'display:flex;align-items:baseline;gap:0.5rem;margin:0 0 0.5rem;';
    const h = document.createElement('span'); h.textContent = title;
    h.style.cssText = 'font-size:0.7rem;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:var(--sp-text);';
    const subEl = document.createElement('span'); subEl.textContent = sub; subEl.style.cssText = 'font-size:0.72rem;color:var(--sp-text-dim);';
    head.append(h, subEl);
    const body = document.createElement('div'); sec.append(head, body); panel.appendChild(sec); return body;
  }
  function renderSpeechTab(panel) {
    panel.innerHTML = '';
    const input = speechSection(panel, 'Input', 'Speech to text', true);
    if (supported() || webspeechSupported()) renderPanel(input);
    else { input.textContent = "Dictation isn't available in this browser."; input.style.cssText = 'font-size:0.75rem;color:var(--sp-text-dim);'; }
    const output = speechSection(panel, 'Output', 'Text to speech', false);
    if (window.SandpieWakeWord && window.SandpieWakeWord.available) window.SandpieWakeWord.renderPanel(input);
    if (window.SandpieTTS && SandpieTTS.renderPanel) SandpieTTS.renderPanel(output);
  }
  function init() {
    if (!_panelDone && window.SandpieSettings) {
      _panelDone = true; SandpieSettings.register({ id: 'speech', title: 'Speech', order: 35, render: renderSpeechTab });
    }
    if (!supported() && !webspeechSupported()) { if (!_panelDone) setTimeout(init, 500); return; }
    if (!_btnDone) _btnDone = injectButton();
    if (_btnDone && _panelDone) return;
    setTimeout(init, 500);
  }

  return {
    init, supported, startRecording, stopRecording, cancelRecording,
    getState: () => _state,
    isRecording: () => !!(_session && _session.active),
  };
})();

if (typeof window !== 'undefined') window.SandpieSpeech = SandpieSpeech;
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', SandpieSpeech.init);
else SandpieSpeech.init();

