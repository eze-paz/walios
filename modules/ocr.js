// sandpie /modules/ocr.js — SandpieOCR: the page engine behind the ocr() tool.
//
// The worker (sandpie-worker.js tool_ocr) reads the file's bytes from wherever it
// lives (workspace, PC folder, cloud folder) and posts an ocr-request here; this
// module renders PDF pages with pdf.js (which decodes JBIG2/CCITT/JPX scans that
// pypdf and walios can't) and reads them with tesseract.js, all on this device —
// document bytes never leave the page. It replies ocr-result with one entry per
// page: { n, kind: 'text'|'ocr'|'error', conf, text }.
//
// Pages that already carry a text layer are taken as they are (no OCR) unless the
// request says force. The engine choice (Settings → System → Tools → ocr) is read
// here too: when it is "walios" the reply only redirects the worker to its walios
// adapter.
//
// CLASSIC script (global window.SandpieOCR). Load after opfs.js (pdf.js loader).

const SandpieOCR = (() => {
  'use strict';

  const TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/';
  const CORE = 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1';
  const DPI = 300;
  const MAX_PIXELS = 12e6;           // per rendered page; larger pages render at a lower scale
  const TEXT_LAYER_MIN = 50;         // non-space chars that make a PDF page "already text"
  const PAGE_WATCHDOG_MS = 90000;    // one page that hangs is marked failed, the job goes on

  const engine = () => {
    try { const c = window.SandpieConfig && SandpieConfig.get('ocr', {}); return (c && c.engine) === 'walios' ? 'walios' : 'page'; } catch (_) { return 'page'; }
  };
  function setEngine(v) {
    try { if (window.SandpieConfig) SandpieConfig.set('ocr', Object.assign({}, SandpieConfig.get('ocr', {}) || {}, { engine: v === 'walios' ? 'walios' : 'page' })); } catch (_) {}
  }

  // ---- tesseract.js: one scheduler per language set, reused across requests ----
  let _tessScript = null;
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve();
    if (!_tessScript) _tessScript = new Promise((res, rej) => {
      const sc = document.createElement('script');
      sc.src = TESS + 'tesseract.min.js'; sc.crossOrigin = 'anonymous';
      sc.onload = res; sc.onerror = () => { _tessScript = null; rej(new Error('tesseract.js did not load (network?)')); };
      document.head.appendChild(sc);
    });
    return _tessScript;
  }
  const _schedulers = new Map();     // lang → Promise<scheduler>
  function scheduler(lang) {
    if (_schedulers.has(lang)) return _schedulers.get(lang);
    const p = (async () => {
      await loadTesseract();
      const n = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
      const s = Tesseract.createScheduler();
      // langPath unset: tesseract.js fetches each language from its own
      // @tesseract.js-data/<lang> package (jsDelivr sends CORP — works under COI).
      const ws = await Promise.all(Array.from({ length: n }, () =>
        Tesseract.createWorker(lang.split('+'), 1, { workerPath: TESS + 'worker.min.js', corePath: CORE, workerBlobURL: true })));
      for (const w of ws) s.addWorker(w);
      return s;
    })();
    _schedulers.set(lang, p);
    p.catch(() => _schedulers.delete(lang));
    return p;
  }

  const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' took longer than ' + (ms / 1000) + 's')), ms))]);

  async function recognize(lang, image) {
    const s = await withTimeout(scheduler(lang), 180000, 'loading the OCR engine');
    const { data } = await withTimeout(s.addJob('recognize', image), PAGE_WATCHDOG_MS, 'recognizing the page');
    return { text: String((data && data.text) || '').replace(/\s+$/, ''), conf: Math.round((data && data.confidence) || 0) };
  }

  // "1-5,8" → sorted unique page numbers within 1..total (empty spec → all).
  function parsePages(spec, total) {
    const out = new Set();
    const s = String(spec || '').trim();
    if (!s) { for (let i = 1; i <= total; i++) out.add(i); return [...out]; }
    for (const part of s.split(',')) {
      const m = part.trim().match(/^(\d+)\s*(?:-\s*(\d+))?$/);
      if (!m) throw new Error('bad pages "' + part.trim() + '" — use e.g. "1-5,8"');
      const a = +m[1], b = m[2] ? +m[2] : a;
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= total) out.add(i);
    }
    return [...out].sort((x, y) => x - y);
  }

  async function pdfPages(bytes, args, job) {
    await opfs._ensurePdfjs();
    let doc;
    try { doc = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise; }
    catch (e) {
      if (e && e.name === 'PasswordException') throw new Error('the PDF is password-protected');
      throw new Error('not a readable PDF (' + ((e && e.message) || e) + ')');
    }
    const total = doc.numPages;
    const wanted = parsePages(args.pages, total);
    const todo = wanted.slice(0, args.maxPages);
    job.total = todo.length;
    const pages = [];
    let done = 0;
    // Render one page at a time (canvases are big), recognize in the scheduler's
    // workers; a few pages in flight keep every worker busy.
    const inflight = new Set();
    const lang = args.lang;
    const finishOne = (rec) => { pages.push(rec); done++; job.progress(done, todo.length); };
    for (const n of todo) {
      if (job.cancelled) break;
      const page = await doc.getPage(n);
      let layer = '';
      if (!args.force) {
        try {
          const tc = await page.getTextContent();
          layer = tc.items.map(it => (it.str || '') + (it.hasEOL ? '\n' : '')).join('').replace(/[ \t]+\n/g, '\n').trim();
        } catch (_) {}
      }
      if (layer.replace(/\s/g, '').length >= TEXT_LAYER_MIN) { page.cleanup(); finishOne({ n, kind: 'text', conf: null, text: layer }); continue; }
      const vp0 = page.getViewport({ scale: 1 });
      let scale = DPI / 72;
      const px = vp0.width * vp0.height * scale * scale;
      if (px > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / px);
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      const g = canvas.getContext('2d', { willReadFrequently: true });
      g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
      try { await page.render({ canvasContext: g, viewport: vp, intent: 'print' }).promise; }
      catch (e) { page.cleanup(); finishOne({ n, kind: 'error', conf: null, text: 'could not render the page (' + ((e && e.message) || e) + ')' }); continue; }
      page.cleanup();
      const t = recognize(lang, canvas).then(
        (r) => finishOne({ n, kind: 'ocr', conf: r.conf, text: r.text }),
        (e) => finishOne({ n, kind: 'error', conf: null, text: String((e && e.message) || e) }),
      ).finally(() => { inflight.delete(t); canvas.width = canvas.height = 0; });
      inflight.add(t);
      while (inflight.size >= 3) await Promise.race(inflight);
    }
    await Promise.all(inflight);
    try { doc.destroy(); } catch (_) {}
    pages.sort((a, b) => a.n - b.n);
    return { pages, totalInFile: total, requested: wanted.length };
  }

  async function imagePages(bytes, args, job, ext) {
    job.total = 1;
    let image;
    if (ext === 'tif' || ext === 'tiff') image = bytes;   // leptonica decodes TIFF itself
    else {
      const bmp = await createImageBitmap(new Blob([bytes]));
      let w = bmp.width, h = bmp.height;
      const k = (w * h > MAX_PIXELS) ? Math.sqrt(MAX_PIXELS / (w * h)) : 1;
      w = Math.round(w * k); h = Math.round(h * k);
      image = document.createElement('canvas'); image.width = w; image.height = h;
      const g = image.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(bmp, 0, 0, w, h);
      if (bmp.close) bmp.close();
    }
    let rec;
    try { const r = await recognize(args.lang, image); rec = { n: 1, kind: 'ocr', conf: r.conf, text: r.text }; }
    catch (e) { rec = { n: 1, kind: 'error', conf: null, text: String((e && e.message) || e) }; }
    job.progress(1, 1);
    return { pages: [rec], totalInFile: 1, requested: 1 };
  }

  const _jobs = new Map();           // request id → job (for cancel)

  // Entry point for conversations.js. reply(result) once; progress(done, total) any number of times.
  async function handle(req, reply, progress) {
    if (engine() === 'walios' && !req.noRedirect) return reply({ ok: true, redirect: 'walios' });
    const job = { cancelled: false, total: 0, progress: (d, t) => { try { progress(d, t); } catch (_) {} } };
    _jobs.set(req.id, job);
    const t0 = Date.now();
    try {
      const a = req.args || {};
      const args = { pages: a.pages, lang: a.lang || 'spa+cat+eng', force: !!a.force, maxPages: a.maxPages || 40 };
      const bytes = req.bytes instanceof Uint8Array ? req.bytes : new Uint8Array(req.bytes);
      const ext = String(a.ext || '').toLowerCase();
      const isPdf = ext === 'pdf' || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
      const out = isPdf ? await pdfPages(bytes, args, job) : await imagePages(bytes, args, job, ext);
      reply({ ok: true, engine: 'page', ms: Date.now() - t0, cancelled: job.cancelled, ...out });
    } catch (e) {
      reply({ ok: false, engine: 'page', error: String((e && e.message) || e) });
    } finally { _jobs.delete(req.id); }
  }
  function cancel(id) { const j = _jobs.get(id); if (j) j.cancelled = true; }

  return { handle, cancel, engine, setEngine, parsePages };
})();
window.SandpieOCR = SandpieOCR;
