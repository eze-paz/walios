// "OK SandPie" detection shared by the web app, desktop and Android WebView.
// Vosk WASM runs locally. No wake audio is sent to the server or an online API.
(function () {
  'use strict';
  const scriptUrl = document.currentScript.src;
  const DEFAULTS = {
    vendorUrl: new URL('../vendor/vosk/vosk.js', scriptUrl).href,
    modelUrl: new URL('../vendor/vosk/vosk-model-small-en-us-0.15.zip', scriptUrl).href,
    modelSha256: '30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498',
    modelBytes: 41205931,
    grammar: ['ok sand pie', 'okay sand pie', '[unk]'],
  };
  const MAX_BYTES = 45 * 1024 * 1024;
  const VERIFIED_KEY = 'sandpie-wake-model-verified-v1';
  const WAKE = /\b(?:ok|okay)\s+sand\s*pie\b/i;
  let vendorTask = null;
  function supported() {
    const Audio = window.AudioContext || window.webkitAudioContext;
    return !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia
      && Audio && window.AudioWorkletNode && window.Worker && window.WebAssembly
      && window.Blob && window.URL && window.crypto && window.crypto.subtle);
  }
  function errorMessage(error) {
    const text = error && error.message || String(error);
    if (error && (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError')) {
      return 'Microphone permission is required for "OK SandPie"';
    }
    return text;
  }
  function loadVendor(url) {
    if (window.Vosk && typeof window.Vosk.createModel === 'function') return Promise.resolve(window.Vosk);
    if (!vendorTask) vendorTask = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = url; el.async = true;
      el.onload = () => window.Vosk && window.Vosk.createModel ? resolve(window.Vosk)
        : reject(new Error('Vosk did not expose its browser API'));
      el.onerror = () => reject(new Error('Could not load the on-device speech engine'));
      document.head.appendChild(el);
    }).catch(error => { vendorTask = null; throw error; });
    return vendorTask;
  }
  function markVerified(value) {
    try { value ? localStorage.setItem(VERIFIED_KEY, value) : localStorage.removeItem(VERIFIED_KEY); } catch (_) {}
  }
  function isVerified(sha) {
    try { return localStorage.getItem(VERIFIED_KEY) === sha; } catch (_) { return false; }
  }
  async function verifiedDownload(options, signal, progress) {
    const response = await fetch(options.modelUrl, { signal, credentials: 'same-origin' });
    if (!response.ok) throw new Error('Speech model download failed (HTTP ' + response.status + ')');
    if (!response.body || !crypto.subtle) throw new Error('Secure model verification is unavailable');
    const announced = Number(response.headers.get('content-length')) || options.modelBytes;
    if (announced > MAX_BYTES) throw new Error('The speech model exceeds its download limit');
    const reader = response.body.getReader();
    const chunks = []; let length = 0; let lastStep = -1;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_BYTES) throw new Error('The speech model exceeds its download limit');
        chunks.push(value);
        const step = Math.min(99, Math.floor(length * 100 / announced));
        if (step !== lastStep && (step % 5 === 0 || step === 99)) { lastStep = step; progress(step); }
      }
      if (options.modelBytes && options.modelBytes !== length) throw new Error('The speech model was truncated');
      const bytes = new Uint8Array(length); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const sha = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      if (sha !== options.modelSha256.toLowerCase()) throw new Error('The speech model failed its SHA-256 verification');
      return new Blob(chunks, { type: 'application/zip' });
    } finally {
      try { await reader.cancel(); } catch (_) {}
      reader.releaseLock();
    }
  }
  function releaseCapture(capture) {
    if (!capture) return Promise.resolve();
    if (capture.releaseTask) return capture.releaseTask;
    capture.releasing = true;
    if (capture.processor) {
      capture.processor.port.onmessage = null;
      try { capture.processor.port.close(); } catch (_) {}
      try { capture.processor.disconnect(); } catch (_) {}
    }
    try { if (capture.source) capture.source.disconnect(); } catch (_) {}
    try { if (capture.sink) capture.sink.disconnect(); } catch (_) {}
    if (capture.stream && !capture.handedOver) {   // a handed-over stream now belongs to dictation
      for (const track of capture.stream.getTracks()) {
        track.onended = null;
        try { track.stop(); } catch (_) {}
      }
    }
    let closing;
    try { closing = capture.context && capture.context.state !== 'closed'
      ? capture.context.close() : Promise.resolve(); }
    catch (_) { closing = Promise.resolve(); }
    capture.releaseTask = Promise.resolve(closing).catch(() => {}).then(() => { capture.released = true; });
    return capture.releaseTask;
  }
  // Detection lands ~2-3 s after "OK SandPie" ends (Vosk), and reopening a microphone
  // costs ~1 s more: speech said right after the phrase was lost. The engine keeps
  // the last PREROLL_SEC of what it heard and, on wake, hands dictation that audio and
  // its open microphone stream (no release-and-reopen gap).
  const PREROLL_SEC = 4;
  function prerollRing(rate) {
    const max = Math.round(PREROLL_SEC * rate), chunks = [];
    let total = 0;
    return {
      push(chunk) { chunks.push(chunk); total += chunk.length; while (total - chunks[0].length >= max) total -= chunks.shift().length; },
      take() {
        const out = new Float32Array(Math.min(total, max));
        let at = out.length;
        for (let i = chunks.length - 1; i >= 0 && at > 0; i--) {
          const c = chunks[i], n = Math.min(c.length, at);
          for (let j = 0; j < n; j++) out[at - n + j] = c[c.length - n + j] / 32768;
          at -= n;
        }
        return { samples: out, sampleRate: rate };
      },
    };
  }
  class VoskWakeEngine {
    constructor(options) {
      this.options = Object.assign({}, DEFAULTS, options || {});
      this.onState = this.options.onState || function () {};
      this.onWake = this.options.onWake || function () {};
      this.generation = 0;
      this.capture = null; this.recognizer = null;
      this.model = null; this.modelTask = null; this.startTask = null;
      this.abortDownload = null; this.workletUrl = null;
    }
    state(state, detail, progress) {
      this.onState({ state, detail: detail || '', progress: typeof progress === 'number' ? progress : -1 });
    }
    async createModel() {
      const Vosk = await loadVendor(this.options.vendorUrl);
      const cacheKey = 'sandpie-wake-' + this.options.modelSha256.slice(0, 16);
      // After one verified download the Vosk worker reads its IndexedDB model
      // using this stable key instead of a new temporary-blob cache each time.
      if (isVerified(this.options.modelSha256)) {
        try {
          const model = await Vosk.createModel(this.options.modelUrl, -1, { cacheKey });
          if (model.ready) return model;
          model.terminate();
        } catch (_) { /* A cleared cache recovers through a fresh download. */ }
        markVerified('');
      }
      this.state('downloading', 'Downloading the offline English model…', 0);
      this.abortDownload = new AbortController();
      let blob;
      try {
        blob = await verifiedDownload(this.options, this.abortDownload.signal,
          progress => this.state('downloading', 'Downloading the offline English model…', progress));
      } finally { this.abortDownload = null; }
      const url = URL.createObjectURL(blob);
      try {
        const model = await Vosk.createModel(url, -1, { cacheKey });
        if (!model.ready || !model.KaldiRecognizer) { model.terminate(); throw new Error('Vosk could not load the model'); }
        markVerified(this.options.modelSha256);
        return model;
      } finally { URL.revokeObjectURL(url); }
    }
    prepareModel() {
      if (this.model) return Promise.resolve(this.model);
      if (!this.modelTask) {
        const token = this.generation;
        const task = this.createModel(); this.modelTask = task;
        task.then(model => {
          if (token !== this.generation) {
            try { model.terminate(); } catch (_) {}
            throw new Error('Wake-model initialization was cancelled');
          }
          this.model = model;
        }).finally(() => { if (this.modelTask === task) this.modelTask = null; }).catch(() => {});
      }
      return this.modelTask;
    }
    async start() {
      if (this.startTask) return this.startTask;
      if (!supported()) throw new Error('This browser does not support on-device wake listening');
      await this.stop(false);
      const token = this.generation;
      const task = this.run(token); this.startTask = task;
      try { await task; } finally { if (this.startTask === task) this.startTask = null; }
    }
    async run(token) {
      const Audio = window.AudioContext || window.webkitAudioContext;
      const capture = this.capture = { releasing: false, wake: false };
      const active = () => token === this.generation && !capture.releasing;
      try {
        this.state('starting', 'Allow the microphone to listen for "OK SandPie"');
        const stream = await navigator.mediaDevices.getUserMedia({ video: false,
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true,
            channelCount: { ideal: 1 }, sampleRate: { ideal: 16000 } } });
        if (!active()) { for (const track of stream.getTracks()) track.stop(); return; }
        capture.stream = stream;
        for (const track of stream.getTracks()) track.onended = () => {
          if (!capture.wake && !capture.releasing) this.state('error', 'The wake-listening microphone was disconnected');
        };
        capture.context = new Audio({ latencyHint: 'interactive', sampleRate: 16000 });
        if (capture.context.state === 'suspended') await capture.context.resume();
        if (!active()) return void releaseCapture(capture);
        if (!this.workletUrl) {
          // Integer PCM16 in a transferable buffer preserves low-memory mobile capture.
          const code = 'class SandpieWakeCapture extends AudioWorkletProcessor{' +
            'process(inputs){const a=inputs[0]&&inputs[0][0];if(a&&a.length){const b=new Int16Array(a.length);' +
            'for(let i=0;i<a.length;i++)b[i]=Math.max(-32768,Math.min(32767,Math.round(a[i]*32768)));' +
            'this.port.postMessage(b,[b.buffer]);}return true;}}' +
            'registerProcessor("sandpie-wake-capture",SandpieWakeCapture);';
          this.workletUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        }
        await capture.context.audioWorklet.addModule(this.workletUrl);
        if (!active()) return void releaseCapture(capture);
        const model = await this.prepareModel();
        if (!active()) return void releaseCapture(capture);
        this.state('starting', 'Preparing offline wake-word detection…');
        const rec = this.recognizer = new model.KaldiRecognizer(capture.context.sampleRate, JSON.stringify(this.options.grammar));
        let onReady;
        const ready = new Promise((resolve, reject) => {
          onReady = resolve;
          rec.on('error', event => reject(new Error(event && event.error || 'Vosk recognition failed')));
        });
        const inspect = event => {
          if (!active()) return;
          const data = event && event.result || {};
          const text = data.partial || data.text || '';
          if (onReady) { const resolve = onReady; onReady = null; resolve(); }
          if (!capture.wake && WAKE.test(text)) {
            capture.wake = true;
            this.state('triggered', '"OK SandPie" detected — starting dictation');
            let handoff = null;
            try {
              const track = capture.stream && capture.stream.getAudioTracks()[0];
              if (track && track.readyState === 'live' && capture.ring) {
                // The open stream itself (a clone dies once the original track is
                // stopped); releasing the wake capture then leaves its tracks running.
                // The ring keeps filling until that release, so a take() when dictation
                // starts recording covers everything up to then.
                capture.handedOver = true;
                handoff = { stream: capture.stream, takePreroll: () => this.afterWake(capture.ring.take(), model) };
              }
            } catch (_) { handoff = null; }
            Promise.resolve(this.onWake(handoff)).catch(error => this.state('error', errorMessage(error)));
          }
        };
        rec.on('partialresult', inspect); rec.on('result', inspect);
        // Vosk 0.0.8 has no created event; one silent frame orders recognition
        // after its create command and acknowledges the worker before listening.
        rec.acceptWaveformFloat(new Float32Array(1600), capture.context.sampleRate);
        await Promise.race([ready, new Promise((_, reject) => setTimeout(() => reject(new Error('Vosk recognizer did not start')), 15000))]);
        if (!active()) { try { rec.remove(); } catch (_) {} return void releaseCapture(capture); }
        capture.processor = new AudioWorkletNode(capture.context, 'sandpie-wake-capture', {
          numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1,
        });
        capture.ring = prerollRing(capture.context.sampleRate);
        capture.processor.port.onmessage = event => {
          if (event.data instanceof Int16Array && capture.ring && !capture.released) capture.ring.push(event.data);
          if (active() && event.data instanceof Int16Array) {
            try {
              const floats = new Float32Array(event.data.length);
              for (let i = 0; i < floats.length; i++) floats[i] = event.data[i] / 32768;
              rec.acceptWaveformFloat(floats, capture.context.sampleRate);
            } catch (error) { this.state('error', errorMessage(error)); }
          }
        };
        capture.source = capture.context.createMediaStreamSource(stream);
        capture.sink = capture.context.createGain(); capture.sink.gain.value = 0;
        capture.source.connect(capture.processor);
        capture.processor.connect(capture.sink); capture.sink.connect(capture.context.destination);
        this.state('listening', 'Listening for "OK SandPie"');
      } catch (error) {
        if (!active()) { await releaseCapture(capture); return; }
        await releaseCapture(capture);
        this.state('error', errorMessage(error));
        throw new Error(errorMessage(error));
      }
    }
    // The pre-roll holds the wake phrase itself (STT has never heard of "SandPie" and
    // writes it as "Sampaio", "somebody"...). Re-read the pre-roll with the wake grammar
    // and word timestamps and keep only the audio after "pie". If the phrase cannot be
    // found, the whole pre-roll is returned (trimmed: false).
    async afterWake(snap, running) {
      // The model this capture ran with (this.model can be unset when a load was restarted).
      const model = running || this.model;
      if (!model || !snap || !snap.samples.length) return Object.assign({ trimmed: false }, snap);
      let rec = null;
      try {
        rec = new model.KaldiRecognizer(snap.sampleRate, JSON.stringify(this.options.grammar));
        if (typeof rec.setWords === 'function') rec.setWords(true);
        const words = [];
        const hasWake = () => words.some((w, i) => i > 0 && /^pie$/i.test(w.word) && /^sand$/i.test(words[i - 1].word));
        const done = new Promise((resolve) => {
          // Results can arrive in pieces (an early one for the noise before the phrase):
          // wait until one holds "sand pie", or give up after 3 s.
          rec.on('result', (event) => {
            const r = (event && event.result) || {};
            if (Array.isArray(r.result)) words.push(...r.result);
            if (hasWake()) resolve(words);
          });
          setTimeout(() => resolve(words), 3000);
        });
        const LEAD = 1600;   // one silent frame first orders recognition after creation (see run())
        rec.acceptWaveformFloat(new Float32Array(LEAD), snap.sampleRate);
        for (let i = 0; i < snap.samples.length; i += 4000) rec.acceptWaveformFloat(snap.samples.subarray(i, i + 4000), snap.sampleRate);
        rec.retrieveFinalResult();
        const got = await done;
        try { console.info('[wake] pre-roll words', JSON.stringify(got.map((w) => w.word + '@' + w.start + '-' + w.end))); } catch (_) {}
        let end = -1;
        for (let i = got.length - 1; i >= 1; i--) {
          if (/^pie$/i.test(got[i].word) && /^sand$/i.test(got[i - 1].word)) { end = got[i].end; break; }
        }
        if (end < 0) return Object.assign({ trimmed: false, words: got.length }, snap);
        const cut = Math.max(0, Math.min(snap.samples.length, Math.round((end - LEAD / snap.sampleRate + 0.06) * snap.sampleRate)));
        return { samples: snap.samples.subarray(cut), sampleRate: snap.sampleRate, trimmed: true, cutAt: +(cut / snap.sampleRate).toFixed(2) };
      } catch (e) {
        console.warn('[wake] pre-roll trim failed:', (e && e.message) || e);
        return Object.assign({ trimmed: false }, snap);
      } finally {
        if (rec) { try { rec.remove(); } catch (_) {} }
      }
    }
    stop(report) {
      ++this.generation; this.startTask = null;
      if (this.abortDownload) { this.abortDownload.abort(); this.abortDownload = null; }
      const capture = this.capture; this.capture = null;
      const rec = this.recognizer; this.recognizer = null;
      if (rec) { try { rec.remove(); } catch (_) {} }
      const released = releaseCapture(capture);
      if (report !== false) this.state(report || 'paused', '');
      return released;
    }
    dispose() {
      const released = this.stop(false);
      if (this.model) { try { this.model.terminate(); } catch (_) {} this.model = null; }
      if (this.abortDownload) { this.abortDownload.abort(); this.abortDownload = null; }
      if (this.workletUrl) { URL.revokeObjectURL(this.workletUrl); this.workletUrl = null; }
      return released;
    }
    get microphoneActive() {
      return !!(this.capture && this.capture.stream && !this.capture.released
        && this.capture.stream.getTracks().some(track => track.readyState !== 'ended'));
    }
  }
  window.SandpieWakeEngine = {
    create: options => new VoskWakeEngine(options),
    supported, containsWakePhrase: text => WAKE.test(String(text || '').toLowerCase()),
    defaults: DEFAULTS,
  };
})();
