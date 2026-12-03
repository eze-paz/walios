// tts-piper-worker.js — Piper text to speech off the page's main thread (module worker).
// Loading a voice (~4 s of WebAssembly compile + model setup) and synthesizing (~1 s a
// sentence) used to run on the page and froze it: during wake-word dictation that stalled
// the microphone recorder, and the UI hitched while a reply was spoken. tts.js talks to
// this worker; audio playback stays on the page.
//
// Pieces of @mintplex-labs/piper-tts-web: its voice list (PATH_MAP) and espeak phonemizer
// (jsDelivr +esm); the ONNX model runs here on onnxruntime-web 1.27.0 (the version that
// build pins). The package's own TtsSession never loaded in browsers (bare
// 'onnxruntime-web/wasm' import) and cached voices in a root OPFS folder (the user's file
// space); voices live in Cache Storage instead.
//
// Requests {id, op, ...} → replies {id, ok, result | error}; prefetch also posts
// {id, progress: 0..1} while downloading.
const PIPER_PKG = 'https://cdn.jsdelivr.net/npm/@mintplex-labs/piper-tts-web@1.0.5';
const PIPER_ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.27.0';
const PIPER_PHONEMIZE = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';
const PIPER_CACHE = 'sandpie-piper-voices';
// Hand-picked default per language/region; other languages take their best Piper voice.
const PIPER_PICKS = {
  en: 'en_US-lessac-medium', 'en-GB': 'en_GB-alba-medium', es: 'es_ES-davefx-medium', 'es-MX': 'es_MX-claude-high',
  'es-419': 'es_MX-claude-high', ca: 'ca_ES-upc_ona-medium', fr: 'fr_FR-siwis-medium', de: 'de_DE-thorsten-medium',
  it: 'it_IT-paola-medium', pt: 'pt_BR-faber-medium', nl: 'nl_NL-mls-medium', pl: 'pl_PL-gosia-medium',
  ru: 'ru_RU-irina-medium', uk: 'uk_UA-ukrainian_tts-medium', zh: 'zh_CN-huayan-medium',
};
const PIPER_QUALITY = { medium: 0, high: 1, low: 2, x_low: 3 };
const langBase = (l) => String(l || '').toLowerCase().replace(/_/g, '-').split('-')[0];

function voiceFor(lang, pathMap) {
  const tag = String(lang || 'en').replace(/_/g, '-');
  const base = langBase(tag), region = tag.split('-')[1] || '';
  const has = (id) => !!id && Object.prototype.hasOwnProperty.call(pathMap, id);
  const pick = PIPER_PICKS[base + '-' + region] || PIPER_PICKS[base];
  if (has(pick)) return pick;
  const reg = region.toUpperCase();
  const score = (id) => (id.split('-')[0].endsWith('_' + reg) ? 0 : 10) + (PIPER_QUALITY[id.split('-').pop()] ?? 5);
  const ids = Object.keys(pathMap).filter((id) => id.toLowerCase().startsWith(base + '_')).sort((a, b) => score(a) - score(b));
  return ids[0] || null;
}

let _lib = null;
function lib() {
  if (!_lib) {
    _lib = Promise.all([
      import(PIPER_PKG + '/+esm'),
      import(PIPER_PKG + '/dist/piper-o91UDS6e.js/+esm'),
      import(PIPER_ORT + '/wasm/+esm'),
    ]).then(([pkg, phon, ortMod]) => {
      const ort = ortMod.default || ortMod;
      if (!pkg.PATH_MAP || !pkg.HF_BASE || typeof phon.createPiperPhonemize !== 'function' || !ort.InferenceSession) throw new Error('unexpected Piper package layout');
      ort.env.wasm.wasmPaths = PIPER_ORT + '/dist/';
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
      return { pathMap: pkg.PATH_MAP, hfBase: pkg.HF_BASE, phonemize: phon.createPiperPhonemize, ort };
    });
    _lib.catch(() => { _lib = null; });
  }
  return _lib;
}

// Voice files: Cache Storage first, then the network (with progress), then cached.
async function file(url, onProgress) {
  let cache = null;
  try { cache = await caches.open(PIPER_CACHE); const hit = await cache.match(url); if (hit) return hit.blob(); } catch (_) {}
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error('voice download failed (' + res.status + ')');
  const total = +(res.headers.get('Content-Length') || 0);
  const reader = res.body.getReader(), parts = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); loaded += value.length;
    if (onProgress && total) onProgress(loaded / total);
  }
  const blob = new Blob(parts);
  try { if (cache) await cache.put(url, new Response(blob, { headers: { 'Content-Type': 'application/octet-stream' } })); } catch (_) {}
  return blob;
}
async function cached(L, id) {
  try { return !!(await (await caches.open(PIPER_CACHE)).match(L.hfBase + '/' + L.pathMap[id])); } catch (_) { return false; }
}

// One loaded voice at a time (a model is 20-110 MB in memory).
let _voice = null;   // { id, ready: Promise<{ session, config }> }
function voice(L, id) {
  if (_voice && _voice.id === id) return _voice.ready;
  const v = { id };
  v.ready = (async () => {
    const path = L.hfBase + '/' + L.pathMap[id];
    const config = JSON.parse(await (await file(path + '.json')).text());
    const model = await file(path);
    const session = await L.ort.InferenceSession.create(await model.arrayBuffer(), { executionProviders: ['wasm'] });
    return { session, config };
  })();
  v.ready.catch(() => { if (_voice === v) _voice = null; });
  _voice = v;
  return v.ready;
}

// espeak phonemizer (WASM): built once and reused (~25 ms a sentence instead of ~0.7 s).
let _phon = null, _phonOut = null;
async function phonemes(L, espeakVoice, text) {
  if (!_phon) {
    _phon = L.phonemize({
      print: (data) => { try { _phonOut = JSON.parse(data).phoneme_ids; } catch (_) {} },
      printErr: () => {},
      locateFile: (u) => u.endsWith('.wasm') ? PIPER_PHONEMIZE + '.wasm' : u.endsWith('.data') ? PIPER_PHONEMIZE + '.data' : u,
    });
    _phon.catch(() => { _phon = null; });
  }
  const mod = await _phon;
  _phonOut = null;
  try { mod.callMain(['-l', espeakVoice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']); }
  catch (e) { _phon = null; throw e; }
  if (!_phonOut || !_phonOut.length) { _phon = null; throw new Error('phonemizer returned nothing'); }
  return _phonOut;
}

function wav(pcm, rate) {
  const buf = new ArrayBuffer(44 + pcm.length * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) { const s = Math.max(-1, Math.min(1, pcm[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return buf;
}

const ops = {
  // → voice id for a language, or null (no Piper voice)
  async voiceFor({ lang }) { return voiceFor(lang, (await lib()).pathMap); },
  async cached({ voiceId }) { return cached(await lib(), voiceId); },
  // Download a voice's files into the cache (no model load). → voice id or null
  async prefetch({ lang }, progress) {
    const L = await lib();
    const id = voiceFor(lang, L.pathMap);
    if (!id || await cached(L, id)) return id;
    const path = L.hfBase + '/' + L.pathMap[id];
    await file(path + '.json');
    await file(path, progress);
    fetch(PIPER_PHONEMIZE + '.wasm').catch(() => {}); fetch(PIPER_PHONEMIZE + '.data').catch(() => {});
    return id;
  },
  // Load a cached voice and the phonemizer into memory; never downloads. → loaded?
  async warm({ lang }) {
    const L = await lib();
    const id = voiceFor(lang, L.pathMap);
    if (!id || !(await cached(L, id))) return false;
    const { config } = await voice(L, id);
    await phonemes(L, config.espeak.voice, 'ok');
    return true;
  },
  // → WAV ArrayBuffer (transferred)
  async synth({ voiceId, text }) {
    const L = await lib();
    const { session, config } = await voice(L, voiceId);
    const ids = await phonemes(L, config.espeak.voice, String(text).trim());
    const T = L.ort.Tensor, inf = config.inference || {};
    const feeds = {
      input: new T('int64', ids, [1, ids.length]),
      input_lengths: new T('int64', [ids.length]),
      scales: new T('float32', [inf.noise_scale ?? 0.667, inf.length_scale ?? 1, inf.noise_w ?? 0.8]),
    };
    if (config.speaker_id_map && Object.keys(config.speaker_id_map).length) feeds.sid = new T('int64', [0]);
    const out = await session.run(feeds);
    return wav(out.output.data, config.audio.sample_rate);
  },
};

// One request at a time: a voice load or synthesis is never interleaved with another.
let _queue = Promise.resolve();
self.onmessage = (e) => {
  const { id, op } = e.data || {};
  const fn = ops[op];
  if (!fn) { self.postMessage({ id, ok: false, error: 'unknown op ' + op }); return; }
  let last = -1;
  const progress = (f) => { const pct = Math.floor(f * 20) * 5; if (pct !== last) { last = pct; self.postMessage({ id, progress: pct / 100 }); } };
  const run = _queue.then(() => fn(e.data, progress));
  _queue = run.catch(() => {});
  run.then(
    (result) => self.postMessage({ id, ok: true, result }, result instanceof ArrayBuffer ? [result] : []),
    (err) => self.postMessage({ id, ok: false, error: (err && err.message) || String(err) }),
  );
};
