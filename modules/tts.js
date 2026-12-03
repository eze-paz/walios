// tts.js — Text to speech for Sandpie (client-only, no server, no keys).
// Engines:
//   1. webspeech — Web Speech API (voices installed on the user's OS; includes
//      Catalan ca-ES on Windows/macOS). Instant, zero download.
//   2. piper — Piper VITS voice running fully in the tab via WASM
//      (@diffusion-studio/vits-web, dynamic import from CDN). Catalan voices
//      ca_ES upc_ona / upc_pau (UPC). ~15-60 MB downloaded once, cached by the
//      browser's Cache API.
// Settings: the Output half of the gear modal's "Speech" tab. speech-to-text.js
// registers that tab and calls SandpieTTS.renderPanel for this half.
// Prefs live in the SandpieConfig 'tts' namespace (localStorage fallback).
(function () {
  'use strict';
  if (typeof window === 'undefined') return;

  const NS = 'tts';
  const LS_KEY = 'sandpie-tts';
  // Where the app runs: 'mobile' (the Android app), 'desktop' (the Electron app) or 'browser'.
  function appPlatform() {
    try { if (window.Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform()) return 'mobile'; } catch (_) {}
    return window.sandpieDesktop ? 'desktop' : 'browser';
  }
  // "Speak replies after OK SandPie": on by default in the mobile app only, like the
  // wake phrase.
  const DEFAULTS = { voiceURI: '', rate: 1, wakeSpeak: appPlatform() === 'mobile' };   // voice: the account language's (Piper)

  // ── Prefs ──
  function cfgAll() {
    try {
      const c = window.SandpieConfig && window.SandpieConfig.get(NS);
      if (c && typeof c === 'object') return Object.assign({}, DEFAULTS, c);
    } catch (_) {}
    try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(LS_KEY) || '{}')); }
    catch (_) { return Object.assign({}, DEFAULTS); }
  }
  function setCfg(patch) {
    const next = Object.assign(cfgAll(), patch);
    try {
      if (window.SandpieConfig && window.SandpieConfig.set) window.SandpieConfig.set(NS, next);
      else localStorage.setItem(LS_KEY, JSON.stringify(next));
    } catch (_) { try { localStorage.setItem(LS_KEY, JSON.stringify(next)); } catch (_) {} }
  }
  const cfgEngine = () => 'piper';
  const cfgVoiceURI = () => cfgAll().voiceURI;
  const cfgRate = () => { const r = Number(cfgAll().rate); return (r > 0.3 && r < 3.5) ? r : 1; };

  // ── Engine 1: Web Speech API ──
  function webspeechSupported() { return typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined'; }
  function listVoices() {
    if (!webspeechSupported()) return [];
    let v = [];
    try { v = window.speechSynthesis.getVoices() || []; } catch (_) { v = []; }
    return v;
  }
  const langBase = (l) => String(l || '').toLowerCase().replace(/_/g, '-').split('-')[0];
  function pickVoice(lang) {
    const voices = listVoices();
    if (!voices.length) return null;
    const uri = cfgVoiceURI();
    const exact = voices.find(v => v.voiceURI === uri || v.name === uri);
    const want = langBase(lang);
    if (exact && (!want || langBase(exact.lang) === want)) return exact;
    if (want) {
      const same = voices.filter(v => langBase(v.lang) === want);
      const hit = same.find(v => v.default) || same.find(v => v.localService) || same[0];
      if (hit) return hit;
    }
    if (exact) return exact;
    // Sensible default: a Catalan voice if present, else any Spanish, else default.
    return voices.find(v => /^ca/i.test(v.lang)) || voices.find(v => /^es/i.test(v.lang)) || voices[0];
  }
  function speakWebspeech(text, onEnd, onError, lang) {
    if (!webspeechSupported()) { if (onError) onError('This browser has no Web Speech API.'); return; }
    try { window.speechSynthesis.cancel(); } catch (_) {}
    const u = new window.SpeechSynthesisUtterance(text);
    const v = pickVoice(lang);
    if (v) { u.voice = v; u.lang = v.lang; } else if (lang) u.lang = lang;
    u.rate = cfgRate();
    u.onend = () => { if (onEnd) onEnd(); };
    u.onerror = (e) => { if (onError) onError((e && e.error) || 'speech error'); };
    window.speechSynthesis.speak(u);
  }

  // -- Engine: Piper, one voice per account language, in a worker --
  // modules/tts-piper-worker.js loads voices and synthesizes off the main thread (on the
  // page it froze the UI and stalled wake-word dictation's recorder for seconds). Voices
  // are cached in Cache Storage, downloaded when the language is chosen (and at start-up
  // if missing), never while a reply is waiting. Playback stays here.
  const PIPER_WORKER = 'modules/tts-piper-worker.js?v=1';
  let _pw = null, _pwSeq = 0;
  const _pwCalls = new Map();
  function piper(op, args, onProgress) {
    if (!_pw) {
      _pw = new Worker(new URL(PIPER_WORKER, document.baseURI), { type: 'module' });
      _pw.onmessage = (e) => {
        const d = e.data || {}, c = _pwCalls.get(d.id);
        if (!c) return;
        if (d.progress !== undefined) { if (c.onProgress) c.onProgress(d.progress); return; }
        _pwCalls.delete(d.id);
        if (d.ok) c.resolve(d.result); else c.reject(new Error(d.error || 'Piper failed'));
      };
      _pw.onerror = (e) => {
        const err = new Error('the voice engine could not start' + (e && e.message ? ': ' + e.message : ''));
        for (const c of _pwCalls.values()) c.reject(err);
        _pwCalls.clear(); _pw = null;
      };
    }
    const id = ++_pwSeq;
    return new Promise((resolve, reject) => {
      _pwCalls.set(id, { resolve, reject, onProgress });
      _pw.postMessage(Object.assign({ id, op }, args || {}));
    });
  }
  const piperVoiceId = (lang) => piper('voiceFor', { lang });
  const piperCached = (voiceId) => piper('cached', { voiceId }).catch(() => false);
  // Download the account language's voice ahead of time (files only, into the cache):
  // when the language is chosen, and at start-up if it is missing.
  async function prefetchVoice(lang) {
    lang = lang || accountLang();
    const label = 'Downloading the ' + langName(lang) + ' voice';
    try {
      return await piper('prefetch', { lang }, (f) => ttsNote(label + '… ' + Math.round(f * 100) + '%', f >= 1 ? 2500 : 0));
    } catch (e) { console.warn('[tts] voice download failed:', e && e.message || e); return null; }
  }
  // Load the account language's voice into the worker's memory now, so a reply about to
  // be spoken does not wait ~4 s for it. Only from the cache: never downloads.
  function warmVoice(lang) { return piper('warm', { lang: lang || accountLang() }).catch(() => false); }
  const piperSynth = (voiceId, text) => piper('synth', { voiceId, text }).then((buf) => new Blob([buf], { type: 'audio/wav' }));
  // Sentence-sized pieces: the first one plays while the next is synthesized.
  function speechChunks(text) {
    // A sentence ends at punctuation followed by a space: '3.14', 'v1.2.3' stay whole.
    const parts = String(text).replace(/\s+/g, ' ').trim().split(/(?<=[.!?;])\s+/).filter(Boolean).map((p) => p + ' ');
    const out = [];
    let cur = '';
    for (const p of parts) { cur += p; if (cur.trim().length >= 40) { out.push(cur.trim()); cur = ''; } }
    if (cur.trim()) { if (out.length && cur.trim().length < 20) out[out.length - 1] += ' ' + cur.trim(); else out.push(cur.trim()); }
    return out;
  }
  let _piperAudio = null;
  function playWav(wav, alive) {
    return new Promise((resolve, reject) => {
      if (!alive()) { resolve(); return; }
      const url = URL.createObjectURL(wav), a = new Audio(url);
      _piperAudio = a;
      a.playbackRate = cfgRate();
      let settled = false;
      const fin = (err) => { if (settled) return; settled = true; URL.revokeObjectURL(url); if (_piperAudio === a) _piperAudio = null; if (err) reject(err); else resolve(); };
      a.onended = () => fin();
      a.onpause = () => { if (!alive()) fin(); };
      a.onerror = () => fin(new Error('audio playback failed'));
      a.play().catch(fin);
    });
  }
  async function speakPiper(text, voiceId, alive, onEnd, onError) {
    const chunks = speechChunks(String(text).slice(0, 4000));
    if (!chunks.length) { onEnd(); return; }
    try {
      let next = piperSynth(voiceId, chunks[0]);
      for (let i = 0; i < chunks.length; i++) {
        const wav = await next;
        if (!alive()) return;
        next = i + 1 < chunks.length ? piperSynth(voiceId, chunks[i + 1]) : null;
        if (next) next.catch(() => {});
        await playWav(wav, alive);
        if (!alive()) return;
      }
      onEnd();
    } catch (e) { if (alive()) onError((e && e.message) || 'Piper failed'); }
  }

  // Small non-blocking toast so TTS errors are visible in the UI,
  // not only in the console.
  function ttsToast(msg) {
    try {
      let t = document.getElementById('ttsToast');
      if (!t) {
        t = document.createElement('div');
        t.id = 'ttsToast';
        t.style.cssText = 'position:fixed;bottom:18px;left:50%;transform:translateX(-50%);'
          + 'background:var(--sp-danger,#c0392b);color:#fff;padding:8px 14px;border-radius:8px;'
          + 'font-size:0.78rem;z-index:99999;max-width:80vw;box-shadow:0 4px 14px rgba(0,0,0,.35);';
        document.body.appendChild(t);
      }
      t.textContent = 'TTS: ' + msg;
      t.style.display = 'block';
      clearTimeout(t._hide);
      t._hide = setTimeout(() => { t.style.display = 'none'; }, 6000);
    } catch (_) {}
  }

  // Neutral status note (voice downloads): hideAfter ms, 0 = stays until replaced.
  function ttsNote(msg, hideAfter) {
    try {
      let t = document.getElementById('ttsNote');
      if (!t) {
        t = document.createElement('div');
        t.id = 'ttsNote'; t.setAttribute('role', 'status');
        t.style.cssText = 'position:fixed;bottom:18px;left:50%;transform:translateX(-50%);'
          + 'background:var(--sp-panel,#222);color:var(--sp-text,#eee);border:1px solid var(--sp-border,#444);padding:8px 14px;border-radius:8px;'
          + 'font-size:0.78rem;z-index:99999;max-width:80vw;box-shadow:0 4px 14px rgba(0,0,0,.35);';
        document.body.appendChild(t);
      }
      t.textContent = msg;
      t.style.display = 'block';
      clearTimeout(t._hide);
      if (hideAfter) t._hide = setTimeout(() => { t.style.display = 'none'; }, hideAfter);
    } catch (_) {}
  }
  function accountLang() {
    try { return (window.SandpieLanguage && SandpieLanguage.effective && SandpieLanguage.effective()) || navigator.language || 'en'; } catch (_) { return 'en'; }
  }
  function langName(code) {
    try { return (window.SandpieLanguage && SandpieLanguage.name && SandpieLanguage.name(code)) || code; } catch (_) { return code; }
  }

  // ── Public API ──
  let _activeBtn = null, _speaking = false, _speakingToken = 0;
  function emitSpeaking(active) {
    if (_speaking === active) return;
    _speaking = active;
    document.dispatchEvent(new CustomEvent('sandpie:tts-state', { detail: { active } }));
  }
  function stop() {
    ++_speakingToken;
    try { if (webspeechSupported()) window.speechSynthesis.cancel(); } catch (_) {}
    try { if (_piperAudio) _piperAudio.pause(); } catch (_) {}
    document.querySelectorAll('button.act-tts.playing').forEach(b => b.classList.remove('playing'));
    _activeBtn = null;
    emitSpeaking(false);
  }
  // Speaks in the account language (or opts.lang) with its Piper voice; a language
  // Piper has no voice for falls back to a browser voice where one exists.
  function speak(text, btn, onEnd, opts) {
    const lang = (opts && opts.lang) || accountLang();
    if (!text || !text.trim()) return;
    stop();
    if (btn) { btn.classList.add('playing'); _activeBtn = btn; }
    const speakingToken = _speakingToken;
    const alive = () => speakingToken === _speakingToken;
    emitSpeaking(true);
    try { document.dispatchEvent(new CustomEvent('sandpie:tts-speak', { detail: { text, lang } })); } catch (_) {}
    const done = () => { if (alive()) emitSpeaking(false); if (btn) btn.classList.remove('playing'); if (_activeBtn === btn) _activeBtn = null; if (onEnd) { try { onEnd(); } catch (_) {} } };
    const fail = (msg) => { done(); console.warn('[tts]', msg); ttsToast(String(msg)); };
    const viaBrowser = (why) => {
      if (!webspeechSupported()) { fail(why); return; }
      console.info('[tts] ' + why + '; using a browser voice');
      speakWebspeech(text, done, fail, lang);
    };
    piperVoiceId(lang).then((id) => {
      if (!alive()) return;
      if (!id) { viaBrowser('No on-device voice for ' + langName(lang)); return; }
      speakPiper(text, id, alive, done, fail);
    }, (e) => { if (alive()) viaBrowser('Could not load the voice engine: ' + ((e && e.message) || e)); });
  }


  // ── Settings panel ──
  const PANEL_HTML = `
    <p style="font-size:0.75rem; color:var(--sp-text-dim); margin:0 0 0.6rem;">
      Replies are read aloud by an on-device voice in your account language. It downloads once when the language is chosen, then works offline.
    </p>
    <p id="ttsVoiceStatus" style="font-size:0.68rem; color:var(--sp-text-dim); margin:0 0 0.7rem; min-height:1.1em;"></p>
    <label style="display:block; font-size:0.72rem; color:var(--sp-text-dim); margin:0 0 0.2rem;">Speed — <span id="ttsRateVal"></span></label>
    <input id="ttsRate" type="range" min="0.6" max="1.6" step="0.05" style="width:100%; margin-bottom:0.7rem;">
    <button type="button" class="ghost" id="ttsTest">Test voice</button>
    <div style="margin-top:0.9rem; padding-top:0.8rem; border-top:1px solid var(--sp-border);">
      <label style="display:flex; align-items:center; gap:0.55rem; font-size:0.8rem; color:var(--sp-text); cursor:pointer;">
        <input type="checkbox" id="ttsWakeSpeak"><span>Speak replies after &ldquo;OK SandPie&rdquo;</span>
      </label>
      <p style="font-size:0.68rem; color:var(--sp-text-dim); margin:0.4rem 0 0; line-height:1.45;">On this device, replies to a request started with the wake phrase are read aloud, and so are later ones in that chat. Tapping the page or typing stops it; scrolling does not.</p>
    </div>
  `;
  const TEST_SAMPLES = {
    en: 'Hello, this is how replies will sound.', es: 'Hola, así sonarán las respuestas.', ca: 'Hola, així sonaran les respostes.',
    fr: 'Bonjour, voici comment les réponses vont sonner.', de: 'Hallo, so werden die Antworten klingen.',
    it: 'Ciao, così suoneranno le risposte.', pt: 'Olá, é assim que as respostas vão soar.', nl: 'Hallo, zo gaan de antwoorden klinken.',
  };
  function renderPanel(panel) {
    panel.innerHTML = PANEL_HTML;
    const lang = accountLang();
    const rateIn = panel.querySelector('#ttsRate'), rateVal = panel.querySelector('#ttsRateVal');
    const status = panel.querySelector('#ttsVoiceStatus'), wakeSpeak = panel.querySelector('#ttsWakeSpeak');
    status.textContent = 'Checking the voice…';
    piperVoiceId(lang).then(async (id) => {
      status.textContent = !id ? 'No on-device voice for this language yet; a browser voice is used where the device has one.'
        : (await piperCached(id)) ? 'Voice ' + id + ' is downloaded.' : 'Voice ' + id + ' is downloading or will download shortly.';
    }, () => { status.textContent = 'The voice engine could not load (offline?).'; });
    rateIn.value = String(cfgRate());
    rateVal.textContent = Number(cfgRate()).toFixed(2) + 'x';
    rateIn.addEventListener('input', () => { rateVal.textContent = Number(rateIn.value).toFixed(2) + 'x'; setCfg({ rate: Number(rateIn.value) }); });
    wakeSpeak.checked = cfgAll().wakeSpeak !== false;
    wakeSpeak.addEventListener('change', () => { setCfg({ wakeSpeak: wakeSpeak.checked }); if (!wakeSpeak.checked) hfDisarm('setting'); });
    panel.querySelector('#ttsTest').addEventListener('click', () => {
      let nativeName = '';
      try { nativeName = SandpieLanguage.nativeName(lang); } catch (_) {}
      speak(TEST_SAMPLES[langBase(lang)] || nativeName || TEST_SAMPLES.en, null);
    });
  }

  // ── Voice loop: dictate → 4 s silence → auto-send → read reply → dictate again ──
  // While voice mode is ON and the mic is recording, watch the composer text:
  // when it has been unchanged for VOICE_SILENCE_MS (user went quiet), stop the
  // dictation — wireAutoSend() then submits it. When the reply has been read
  // aloud (speak onEnd), dictation restarts automatically. Loop continues until
  // the user presses the voice button again.
  const VOICE_SILENCE_MS = 4000;
  let _loopText = '', _loopChange = 0;
  function voiceLoopTick() {
    if (!_voiceOn) return;
    const mic = document.getElementById('micBtn');
    const ta = document.getElementById('input');
    if (!mic || !ta) return;
    const dictating = mic.classList.contains('recording') || mic.classList.contains('busy');
    if (!dictating) return;
    const txt = ta.value.trim();
    const now = Date.now();
    if (txt !== _loopText) { _loopText = txt; _loopChange = now; }
    if (txt && now - _loopChange >= VOICE_SILENCE_MS) {
      _loopText = ''; _loopChange = 0;
      try { mic.click(); } catch (_) {}   // stop dictation → wireAutoSend submits
    }
  }
  function voiceLoopRestartDictation() {
    if (!_voiceOn) return;
    const mic = document.getElementById('micBtn');
    if (!mic) return;
    const dictating = mic.classList.contains('recording') || mic.classList.contains('busy');
    if (!dictating && window.SandpieSpeech && window.SandpieSpeech.startRecording) {
      _loopText = ''; _loopChange = Date.now();
      try { window.SandpieSpeech.startRecording(); } catch (_) {}
    }
  }
  setInterval(() => { try { voiceLoopTick(); } catch (_) {} }, 500);

  // ── Init ── (no tab of its own any more: see the Settings note at the top)
  function init() {}

  // ── Speakable text: expand symbols/units so TTS reads them naturally ──
  // The model writes for the EYE (%, °C, kW, 3.5, "kg/h", markdown...). The
  // voice engine reads for the EAR: "%" becomes "por ciento", "°C" becomes
  // "grados", "kW" becomes "kilovatios", "3.5" becomes "3 coma 5", etc.
  function ttsSpeakable(raw, lang) {
    let t = String(raw);
    const spanish = !lang || /^(es|ca)$/.test(langBase(lang));
    // Markdown / UI noise: never spoken
    t = t.replace(/```[\s\S]*?```/g, spanish ? ' (bloque de código omitido) ' : ' ');
    t = t.replace(/`([^`]+)`/g, '$1');
    t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
    t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    t = t.replace(/^#{1,6}\s+/gm, '');
    t = t.replace(/(\*\*|__|\*|_|~~)/g, '');
    t = t.replace(/^\s*[-*+]\s+/gm, '');
    t = t.replace(/^\s*>\s?/gm, '');
    t = t.replace(/\|/g, ' ');
    t = t.replace(/https?:\/\/\S+/g, spanish ? ' (enlace) ' : ' ');
    // Emojis and misc symbols
    t = t.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2190}-\u{21FF}\u{2500}-\u{25FF}]/gu, ' ');
    // Units and symbols (order matters: longest first)
    const MAP = [
      [/\b(\d+(?:[.,]\d+)?)\s*%/g, '$1 por ciento'],
      [/\b(\d+(?:[.,]\d+)?)\s*º\s*C\b/gi, '$1 grados'],
      [/\b(\d+(?:[.,]\d+)?)\s*°C\b/g, '$1 grados'],
      [/\b(\d+(?:[.,]\d+)?)\s*oC\b/g, '$1 grados'],
      [/\b(\d+(?:[.,]\d+)?)\s*kW\b/g, '$1 kilovatios'],
      [/\b(\d+(?:[.,]\d+)?)\s*W\b/g, '$1 vatios'],
      [/\b(\d+(?:[.,]\d+)?)\s*kWh\b/g, '$1 kilovatios hora'],
      [/\b(\d+(?:[.,]\d+)?)\s*kg\/h\b/gi, '$1 kilogramos por hora'],
      [/\b(\d+(?:[.,]\d+)?)\s*kg\b/g, '$1 kilogramos'],
      [/\b(\d+(?:[.,]\d+)?)\s*g\b/g, '$1 gramos'],
      [/\b(\d+(?:[.,]\d+)?)\s*t\b/g, '$1 toneladas'],
      [/\b(\d+(?:[.,]\d+)?)\s*L\/min\b/gi, '$1 litros por minuto'],
      [/\b(\d+(?:[.,]\d+)?)\s*m3\/h\b/gi, '$1 metros cúbicos por hora'],
      [/\b(\d+(?:[.,]\d+)?)\s*m³\/h\b/gi, '$1 metros cúbicos por hora'],
      [/\b(\d+(?:[.,]\d+)?)\s*Nm3\/h\b/gi, '$1 metros cúbicos normales por hora'],
      [/\b(\d+(?:[.,]\d+)?)\s*Nm³\/h\b/gi, '$1 metros cúbicos normales por hora'],
      [/\b(\d+(?:[.,]\d+)?)\s*m3\b/g, '$1 metros cúbicos'],
      [/\b(\d+(?:[.,]\d+)?)\s*m³\b/g, '$1 metros cúbicos'],
      [/\b(\d+(?:[.,]\d+)?)\s*m2\b/g, '$1 metros cuadrados'],
      [/\b(\d+(?:[.,]\d+)?)\s*m²\b/g, '$1 metros cuadrados'],
      [/\b(\d+(?:[.,]\d+)?)\s*km\/h\b/g, '$1 kilómetros por hora'],
      [/\b(\d+(?:[.,]\d+)?)\s*km\b/g, '$1 kilómetros'],
      [/\b(\d+(?:[.,]\d+)?)\s*mm\b/g, '$1 milímetros'],
      [/\b(\d+(?:[.,]\d+)?)\s*cm\b/g, '$1 centímetros'],
      [/\b(\d+(?:[.,]\d+)?)\s*m\b/g, '$1 metros'],
      [/\b(\d+(?:[.,]\d+)?)\s*bar\b/gi, '$1 bares'],
      [/\b(\d+(?:[.,]\d+)?)\s*MPa\b/g, '$1 megapascales'],
      [/\b(\d+(?:[.,]\d+)?)\s*kPa\b/g, '$1 kilopascales'],
      [/\b(\d+(?:[.,]\d+)?)\s*Pa\b/g, '$1 pascales'],
      [/\b(\d+(?:[.,]\d+)?)\s*ppm\b/gi, '$1 partes por millón'],
      [/\b(\d+(?:[.,]\d+)?)\s*Hz\b/g, '$1 hercios'],
      [/\b(\d+(?:[.,]\d+)?)\s*kHz\b/g, '$1 kilohercios'],
      [/\b(\d+(?:[.,]\d+)?)\s*MHz\b/g, '$1 megahercios'],
      [/\b(\d+(?:[.,]\d+)?)\s*GHz\b/g, '$1 gigahercios'],
      [/\b(\d+(?:[.,]\d+)?)\s*ms\b/g, '$1 milisegundos'],
      [/\b(\d+(?:[.,]\d+)?)\s*s\b/g, '$1 segundos'],
      [/\b(\d+(?:[.,]\d+)?)\s*min\b/g, '$1 minutos'],
      [/\b(\d+(?:[.,]\d+)?)\s*h\b/g, '$1 horas'],
      [/\b(\d+(?:[.,]\d+)?)\s*\xe2��/g, '$1 euros'],
      [/\b(\d+(?:[.,]\d+)?)\s*\$/g, '$1 dólares'],
      [/\b(\d+(?:[.,]\d+)?)\s*K\b/g, '$1 kelvin'],
      [/\b(\d+(?:[.,]\d+)?)\s*dB\b/gi, '$1 decibelios'],
      [/\b(\d+(?:[.,]\d+)?)\s*rpm\b/gi, '$1 revoluciones por minuto'],
      [/\b(\d+(?:[.,]\d+)?)\s*V\b/g, '$1 voltios'],
      [/\b(\d+(?:[.,]\d+)?)\s*mV\b/g, '$1 milivoltios'],
      [/\b(\d+(?:[.,]\d+)?)\s*kV\b/g, '$1 kilovoltios'],
      [/\b(\d+(?:[.,]\d+)?)\s*A\b/g, '$1 amperios'],
      [/\b(\d+(?:[.,]\d+)?)\s*mA\b/g, '$1 miliamperios'],
      [/\b(\d+(?:[.,]\d+)?)\s*\xc2�/g, '$1 grados'],
      [/\b(\d+)\.(\d+)\b/g, '$1 coma $2'],
      [/\b(\d+),(\d+)\b/g, '$1 coma $2'],
      [/\b(\d+)\/(\d+)\b/g, '$1 entre $2'],
      [/\b(\d+):(\d+)\b/g, '$1 con $2'],
      [/\bCOP\b/g, 'C.O.P.'],
      [/\bPSA\b/g, 'P.S.A.'],
      [/\bVPSA\b/g, 'V.P.S.A.'],
      [/\bTSA\b/g, 'T.S.A.'],
      [/\bSAT\b/g, 'S.A.T.'],
      [/\bPLC\b/g, 'P.L.C.'],
      [/\bSCADA\b/g, 'E.S.C.A.D.A.'],
      [/\bESP32\b/g, 'E.S.P. treinta y dos'],
      [/\bIA\b/g, 'I.A.'],
      [/\bAPI\b/g, 'A.P.I.'],
      [/\bURL\b/g, 'U.R.L.'],
      [/\bID\b/g, 'I.D.'],
      [/\bN2\b/g, 'nitrógeno'],
      [/\bO2\b/g, 'oxígeno'],
      [/\bCO2\b/g, 'C.O. dos'],
      [/\bCO\b/g, 'C.O.'],
      [/\bH2O\b/g, 'agua'],
      [/\bNH3\b/g, 'amoniaco'],
      [/&/g, ' y '],
      [/@/g, ' arroba '],
      [/\+/g, ' más '],
      [/(\s)\-(\s)/g, '$1 menos $2'],
      [/=/g, ' igual a '],
      [/<\s*(\d+)/g, 'menos de $1'],
      [/>\s*(\d+)/g, 'más de $1'],
      [/\b(\d+)\s*x\s*(\d+)/g, '$1 por $2'],
      [/\bc\.?\s*(\d+)/g, 'aproximadamente $1'],
      [/\b(\d+)\s*\xe2��\s*(\d+)\b/g, '$1 a $2'],
      [/\b(\d+)\s*-\s*(\d+)\b/g, '$1 a $2'],
    ];
    if (spanish) for (const [re, rep] of MAP) t = t.replace(re, rep);
    // Collapse whitespace left by removals
    t = t.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n');
    return t.trim();
  }

  // ── Voice mode: dictate -> send -> read the reply aloud ──
  // A toggle button in the composer's .input-bar. When ON: pressing it starts
  // dictation (SandpieSpeech); when dictation ends the composer auto-sends;
  // while the reply streams, a MutationObserver waits until the last assistant
  // bubble stops growing (~1.2s quiet) and reads it aloud with the TTS engine
  // chosen in Settings > Speech (Output).
  const VOICE_QUIET_MS = 1200;
  let _voiceOn = false, _obs = null, _quietTimer = null, _lastSpoken = '';
  // Voice mode belongs to the MAIN composer: its chat (asked of the pane manager) and
  // that chat's own last reply — never a bubble from whatever else is in the page.
  const mainConvId = () => { try { return (window.SandpieComposerConv && SandpieComposerConv('main')) || null; } catch (_) { return null; } };
  function lastAssistantBubble() {
    const id = mainConvId();
    const s = id && typeof convStreams !== 'undefined' ? convStreams.get(String(id)) : null;
    const msgs = s && s.host ? s.host.querySelectorAll(':scope > .msg.assistant') : [];
    return msgs.length ? msgs[msgs.length - 1] : null;
  }
  function speakWhenQuiet(bubble) {
    clearTimeout(_quietTimer);
    _quietTimer = setTimeout(() => {
      if (!_voiceOn) return;
      const bub = bubble.querySelector(':scope > .bubble');
      const raw = (bub ? bub.innerText : bubble.innerText).trim();
      const text = ttsSpeakable(raw);
      if (text && raw !== _lastSpoken) {
        _lastSpoken = raw;
        speak(text, null, voiceLoopRestartDictation);
      }
    }, VOICE_QUIET_MS);
  }
  function startObserver() {
    if (_obs) return;
    _obs = new MutationObserver(() => {
      if (!_voiceOn) return;
      const b = lastAssistantBubble();
      if (b) speakWhenQuiet(b);
    });
    const pane = window.SandpiePaneEl ? SandpiePaneEl('main') : null;   // watch the main pane (whichever chat it shows)
    if (pane) _obs.observe(pane, { childList: true, subtree: true, characterData: true });
  }
  // Voice mode (dictate, auto-send, read the reply aloud). Its composer button is
  // removed for now (2026-11-17); the mode stays available via SandpieVoice.setActive.
  function setVoiceMode(on) {
    on = !!on;
    if (on === _voiceOn) return true;
    _voiceOn = on;
    if (_voiceOn) {
      startObserver();
      if (window.SandpieSpeech && window.SandpieSpeech.startRecording) window.SandpieSpeech.startRecording();
    } else {
      stop();
      clearTimeout(_quietTimer);
    }
    return true;
  }

  // Auto-send when dictation ends while voice mode is ON: watch the mic
  // button's state classes; when dictation finishes (mic back to idle) and the
  // composer holds text, submit it once.
  let _wasDictating = false;
  function wireAutoSend() {
    setInterval(() => {
      const mic = document.getElementById('micBtn');
      if (!_voiceOn || !mic) { _wasDictating = false; return; }
      const wakeDictation = mic.dataset.speechSource === 'wake-word';
      const dictating = (mic.classList.contains('recording') || mic.classList.contains('busy')) && !wakeDictation;
      if (wakeDictation) { _wasDictating = false; return; }
      if (dictating) { _wasDictating = true; return; }
      if (_wasDictating) {
        _wasDictating = false;
        const ta = document.getElementById('input');
        if (ta && ta.value.trim() && typeof window.handleSubmit === 'function') {
          setTimeout(() => { try { window.handleSubmit('main'); } catch (_) {} }, 250);
        }
      }
    }, 400);
  }

  // -- Hands-free replies: answer an "OK SandPie" request out loud --
  // A wake-phrase send arms hands-free for that chat: its reply is read aloud,
  // and so are later replies there (a mic-button send while driving too). Any
  // typing or a tap/click outside the mic/send slot stops the speech and
  // disarms it: someone touching the screen is reading. Per-device opt-out:
  // Settings > Speech > "Speak replies after OK SandPie".
  let _hf = null, _hfSpeaking = false;
  const currentConvId = () => mainConvId();   // hands-free runs in the main composer's chat
  const replyLang = accountLang;
  function hfDisarm(reason) {
    if (!_hf && !_hfSpeaking) return;
    _hf = null;
    if (_hfSpeaking) { _hfSpeaking = false; stop(); }
    try { console.info('[tts] hands-free off: ' + reason); } catch (_) {}
  }
  function hfInteraction(ev) {
    if (!_hf && !_hfSpeaking) return;
    if (ev.isTrusted === false) return;
    const t = ev.target;
    if (t && t.closest && t.closest('#micBtn, #sendBtn, #sttRecBar')) return;
    if (ev.type === 'keydown' && !(ev.key && (ev.key.length === 1 || ev.key === 'Enter' || ev.key === 'Backspace' || ev.key === 'Delete'))) return;
    const where = t && t.nodeType === 1 ? t.tagName.toLowerCase() + (t.id ? '#' + t.id : '') + (t.className && typeof t.className === 'string' ? '.' + t.className.trim().split(/\s+/)[0] : '') : '';
    hfDisarm(ev.type + (ev.type === 'keydown' ? ' "' + ev.key + '"' : '') + (where ? ' on ' + where : ''));
  }
  function hfReply(p) {
    if (!_hf || !p || _voiceOn) return;
    const convId = p.convId;
    if (!convId || convId !== currentConvId()) { console.info('[tts] hands-free: reply for a chat that is not open, not spoken'); return; }
    if (_hf.convId && _hf.convId !== convId) { console.info('[tts] hands-free off: reply in another chat'); _hf = null; return; }
    _hf.convId = convId;
    if (p.aborted) return;
    const b = lastAssistantBubble();
    const bub = b && b.querySelector(':scope > .bubble');
    const el = bub || b;
    const raw = el ? el.innerText.trim() : '';
    const lang = replyLang();
    const text = raw && spokenPart(ttsSpeakable(firstParagraph(raw), lang));
    if (!text) { console.info('[tts] hands-free: reply has no speakable text'); return; }
    console.info('[tts] hands-free: speaking the reply (' + text.split(/\s+/).length + ' words)');
    _hfSpeaking = true;
    speak(text, null, () => { _hfSpeaking = false; }, { lang });
  }
  // Hands-free turns ask the model to open with the spoken answer (sandpie-worker
  // HANDS_FREE_NOTE): read the first paragraph only (a heading-sized first block
  // takes the next one with it), capped at a sentence boundary.
  const SPOKEN_MAX_WORDS = 60;
  function firstParagraph(raw) {
    const parts = String(raw).split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
    let out = parts[0] || '';
    if (parts.length > 1 && out.split(/\s+/).length < 4 && !/[.!?]$/.test(out)) out += '. ' + parts[1];
    return out;
  }
  function spokenPart(text) {
    const t = String(text).replace(/\s+/g, ' ').trim();
    const words = t.split(' ');
    if (words.length <= SPOKEN_MAX_WORDS) return t;
    const cut = words.slice(0, SPOKEN_MAX_WORDS).join(' ');
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    return end > 40 ? cut.slice(0, end + 1) : cut + '.';
  }
  function initHandsFree() {
    document.addEventListener('sandpie:wake-submit', () => {
      if (cfgAll().wakeSpeak === false) return;
      if (!_hf) _hf = { convId: currentConvId() };
    });
    // A click/tap or typing a character ends it. Scrolling does not (reading along or the
    // phone moving in a mount), nor do media/volume keys (car Bluetooth buttons arrive as keys).
    for (const type of ['keydown', 'click']) {
      document.addEventListener(type, hfInteraction, { capture: true, passive: true });
    }
    try { Sandpie.events.on('generation:complete', hfReply); } catch (_) {}
  }

  window.SandpieTTS = { speak, stop, prefetchVoice, warmVoice, get handsFree() { return !!_hf; }, handsFreeFor: (id) => !!_hf && (!_hf.convId || String(_hf.convId) === String(id)), cfgEngine, webspeechSupported, listVoices, renderPanel, isSpeaking: () => _speaking };
  // Voice-mode init: no composer button; the auto-send watcher idles until set active.
  let _voiceInit = false;
  function initVoice() {
    if (_voiceInit) return;
    _voiceInit = true;
    try { wireAutoSend(); } catch (_) {}
    try { initHandsFree(); } catch (_) {}
    document.addEventListener('sandpie:language', (e) => { void prefetchVoice(e && e.detail && e.detail.code); });
    document.addEventListener('sandpie:speech-state', (e) => {
      const d = (e && e.detail) || {};
      if (d.state === 'recording' && (d.source === 'wake-word' || _hf) && cfgAll().wakeSpeak !== false) void warmVoice();
    });
    setTimeout(() => { void prefetchVoice(); }, 8000);
  }
  window.SandpieVoice = { get active() { return _voiceOn; }, setActive: setVoiceMode };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initVoice);
  else initVoice();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
