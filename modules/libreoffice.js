// sandpie /modules/libreoffice.js — the `libreoffice` tool: LibreOffice's own command
// line (soffice --headless --convert-to ...) on this device, on our LibreOffice WASM
// build (convert/lo/). One module, registered through core.js like scratch.js, loaded
// in BOTH scopes:
//   worker — reads the input files from wherever the conversation works (workspace,
//            PC folder, cloud folder), asks the page to run soffice, saves the outputs
//            next to their sources (or in `outdir`).
//   page   — runs each job in a fresh hidden iframe (convert/lo/engine.html), one at a
//            time. The engine needs no cross-origin isolation (cooperative threads on
//            JSPI), so the tool is the same in the browser, the desktop app and Android.
(function (root) {
  'use strict';
  const NAME = 'libreoffice';

  // ======================================================================= worker
  if (typeof window === 'undefined') {
    const MAX_FILES = 20, MAX_BYTES = 200 * 1024 * 1024;
    const wait = new Map(); let seq = 0;
    root.addEventListener('message', (e) => {
      const d = e.data;
      if (d && d.type === 'libreoffice-reply') { const w = wait.get(d.id); if (w) { wait.delete(d.id); w(d); } }
    });
    const runOnPage = (job, transfer, ctx) => new Promise((resolve) => {
      const id = 'lo' + (++seq);
      const sig = ctx && ctx.signal;
      const onAbort = () => { if (wait.delete(id)) { try { root.postMessage({ type: 'libreoffice-cancel', id }); } catch (_) {} resolve({ code: -1, files: [], log: ['stopped (turn aborted)'] }); } };
      if (sig) { if (sig.aborted) { resolve({ code: -1, files: [], log: ['stopped (turn aborted)'] }); return; } sig.addEventListener('abort', onAbort, { once: true }); }
      wait.set(id, (d) => { if (sig) sig.removeEventListener('abort', onAbort); resolve(d); });
      try { root.postMessage(Object.assign({ type: 'libreoffice-request', id }, job), transfer); }
      catch (e) { wait.delete(id); resolve({ code: -1, files: [], log: ['could not reach the page: ' + ((e && e.message) || e)] }); }
    });
    const dirOf = (p) => { const i = String(p).lastIndexOf('/'); return i < 0 ? '' : String(p).slice(0, i); };
    const stemOf = (n) => String(n).replace(/\.[^.]*$/, '');
    const shownLog = (log) => (log || []).filter((l) => l && !/unsupported syscall|^Thread name/i.test(l)).slice(-25).join('\n');

    root.Sandpie.registerTool({
      name: NAME,
      handler: async (args, ctx) => {
        const a = args || {};
        let files = a.files;
        if (typeof files === 'string') files = files.trim().startsWith('[') ? (() => { try { return JSON.parse(files); } catch (_) { return [files]; } })() : [files];
        if (!Array.isArray(files) || !files.length) return { result: 'Error: "files" is required: the document(s) to convert, e.g. ["report.docx"].' };
        if (files.length > MAX_FILES) return { result: 'Error: at most ' + MAX_FILES + ' files per call.' };
        const to = String(a.convert_to || '').trim();
        if (!to) return { result: 'Error: "convert_to" is required, e.g. "pdf", "docx", "xlsx", "csv", "html", "txt" or "pdf:writer_pdf_Export:{...}".' };
        let opts = a.options == null ? [] : a.options;
        if (typeof opts === 'string') opts = opts.trim() ? [opts] : [];
        if (!Array.isArray(opts)) return { result: 'Error: "options" must be a list of extra soffice arguments, e.g. ["--infilter=CSV:59,34,UTF8"].' };
        opts = opts.map(String);
        const bad = opts.find((o) => !/^--?[A-Za-z]/.test(o) || /^--(outdir|convert-to)\b/.test(o));
        if (bad) return { result: 'Error: option ' + JSON.stringify(bad) + ' is not allowed here (options are soffice flags like --infilter=...; files, convert_to and outdir have their own arguments).' };

        // read every input; the name inside the engine must be unique
        const srcs = [], used = new Set(); let total = 0;
        for (const f of files) {
          const src = await _ocrSource(String(f), ctx, '');
          if (src.error) return { result: src.error };
          let name = String(src.shown).split(/[\\/]/).pop() || 'document';
          for (let n = 2; used.has(name.toLowerCase()); n++) name = stemOf(name) + '-' + n + (name.includes('.') ? '.' + name.split('.').pop() : '');
          used.add(name.toLowerCase());
          total += src.bytes.byteLength;
          if (total > MAX_BYTES) return { result: 'Error: the inputs add up to more than ' + (MAX_BYTES >> 20) + ' MB; convert them in smaller batches.' };
          srcs.push({ name, src });
        }
        const outdir = a.outdir != null && String(a.outdir).trim() ? String(a.outdir).trim().replace(/\\/g, '/').replace(/\/+$/, '') : null;

        const argv = ['--headless', '--norestore', '--convert-to', to, '--outdir', '/tmp/out', ...opts, ...srcs.map((s) => '/tmp/in/' + s.name)];
        const bufs = srcs.map((s) => s.src.bytes.buffer.slice(s.src.bytes.byteOffset, s.src.bytes.byteOffset + s.src.bytes.byteLength));
        const t0 = Date.now();
        const say = (m) => { try { ctx && ctx.emit && ctx.emit({ type: 'info', message: m }); } catch (_) {} };
        const r = await runOnPage({ args: argv, files: srcs.map((s, i) => ({ name: s.name, bytes: bufs[i] })) }, bufs, ctx);
        say(null);
        const secs = Math.round((Date.now() - t0) / 100) / 10;
        const outs = Array.isArray(r.files) ? r.files : [];
        if (!outs.length) {
          return { result: 'Error: LibreOffice produced no output (exit ' + r.code + ', ' + secs + 's).' + (shownLog(r.log) ? '\nsoffice said:\n' + shownLog(r.log) : '') };
        }

        // each output goes next to the input it came from (same stem), or into outdir
        const saved = [], failed = [];
        for (const o of outs) {
          const from = srcs.find((s) => stemOf(s.name) === stemOf(o.name.split('/').pop())) || srcs[0];
          const dir = outdir != null ? outdir : dirOf(from.src.out);
          let rel = (dir ? dir + '/' : '') + o.name;
          if (!_pcFolder(ctx) && !_cfFolder(ctx)) {
            const c = _wsContain('write_file', { path: rel }, ctx);
            if (c.error) { failed.push(o.name + ': ' + c.error); continue; }
            rel = c.args.path;
          }
          const w = await _diagramWriteBytes(rel, new Uint8Array(o.bytes), ctx);
          const msg = String((w && w.result) || '');
          if (/^(Error|Refused|Write failed)/.test(msg)) { failed.push(rel + ': ' + msg.slice(0, 200)); continue; }
          if (!_pcFolder(ctx) && !_cfFolder(ctx) && ctx && ctx._filesTouched) ctx._filesTouched.set(rel, Date.now());
          saved.push(msg.replace(/^Created /, '') + ' (' + Math.max(1, Math.round(o.bytes.byteLength / 1024)) + ' KB)');
        }
        // a CSV of every sheet (filter option 12 = -1) comes out as <stem>-<Sheet>.csv, one per sheet
        const missing = srcs.filter((s) => !outs.some((o) => { const n = stemOf(o.name.split('/').pop()); return n === stemOf(s.name) || n.startsWith(stemOf(s.name) + '-'); })).map((s) => s.src.shown);
        let txt = 'LibreOffice converted ' + (srcs.length - missing.length) + ' of ' + srcs.length + ' to ' + to + ' in ' + secs + 's.';
        if (saved.length) txt += '\nSaved:\n' + saved.map((s) => '  ' + s).join('\n');
        if (missing.length) txt += '\nNo output for: ' + missing.join(', ');
        if (failed.length) txt += '\nCould not save:\n' + failed.map((s) => '  ' + s).join('\n');
        if (r.fontNote) txt += '\n' + r.fontNote;
        if (missing.length || failed.length || r.code) { const l = shownLog(r.log); if (l) txt += '\nsoffice said:\n' + l; }
        return { result: txt };
      },
    });

    // ---- edit_document: the live editor next to the chat (page: SandpieLiveOffice) ----
    const LIVE_ACTIONS = new Set(['open', 'read', 'replace', 'insert', 'set_cells', 'command', 'save']);
    const OFFICE = /\.(docx|doc|odt|rtf|xlsx|xls|ods|csv|pptx|ppt|odp)$/i;
    const NEW_DOC = /\.(docx|odt|xlsx|ods|csv|pptx|odp)$/i;
    const liveWait = new Map(); let liveSeq = 0;
    root.addEventListener('message', (e) => {
      const d = e.data;
      if (d && d.type === 'lo-live-reply') { const w = liveWait.get(d.id); if (w) { liveWait.delete(d.id); w(d); } }
    });
    const askLive = (msg, transfer, ctx) => new Promise((resolve) => {
      const id = 'live' + (++liveSeq);
      const sig = ctx && ctx.signal;
      const onAbort = () => { if (liveWait.delete(id)) resolve({ ok: false, error: 'stopped (turn aborted)' }); };
      if (sig) { if (sig.aborted) { resolve({ ok: false, error: 'stopped (turn aborted)' }); return; } sig.addEventListener('abort', onAbort, { once: true }); }
      liveWait.set(id, (d) => { if (sig) sig.removeEventListener('abort', onAbort); resolve(d); });
      try { root.postMessage(Object.assign({ type: 'lo-live-request', id }, msg), transfer); }
      catch (e) { liveWait.delete(id); resolve({ ok: false, error: 'could not reach the page: ' + ((e && e.message) || e) }); }
    });
    root.Sandpie.registerTool({
      name: 'edit_document',
      handler: async (args, ctx) => {
        const a = args || {};
        const file = String(a.file || a.path || '').trim();
        if (!file) return { result: 'Error: "file" is required: the document to edit, e.g. "report.docx".' };
        const action = String(a.action || 'open').trim().toLowerCase();
        if (!LIVE_ACTIONS.has(action)) return { result: 'Error: "action" must be one of ' + [...LIVE_ACTIONS].join(', ') + '.' };
        if (!OFFICE.test(file)) return { result: 'Error: edit_document edits Office documents (docx, odt, rtf, xlsx, ods, csv, pptx, odp); ' + file + ' is not one.' };
        let src = await _ocrSource(file, ctx, '');
        // A path that does not exist yet: LibreOffice opens an empty file as a new blank
        // document of its extension's type, so write 0 bytes there and open that.
        let created = false;
        if (src.error && NEW_DOC.test(file) && action !== 'read' && action !== 'save' && /not found|no such file|ENOENT|cannot find|does not exist/i.test(src.error)) {
          let rel = file;
          if (!_pcFolder(ctx) && !_cfFolder(ctx)) {
            const c = _wsContain('write_file', { path: rel }, ctx);
            if (c.error) return { result: c.error };
            rel = c.args.path;
          }
          const w = await _diagramWriteBytes(rel, new Uint8Array(0), ctx);
          if (/^(Error|Refused|Write failed)/.test(String((w && w.result) || ''))) return { result: w.result };
          src = await _ocrSource(rel, ctx, '');
          created = true;
        }
        if (src.error) return { result: src.error };
        // the same key the file viewer uses for this file (sandpie-worker.js _ocrSource → _locKey rules)
        const key = src.key || src.shown, located = /^(pc|cloud):/.test(key);
        const name = String(src.shown).split(/[\\/]/).pop();
        const bytes = src.bytes.buffer.slice(src.bytes.byteOffset, src.bytes.byteOffset + src.bytes.byteLength);
        const say = (m) => { try { ctx && ctx.emit && ctx.emit({ type: 'info', message: m }); } catch (_) {} };
        const r = await askLive({ key, name, action, args: a, bytes }, [bytes], ctx);
        say(null);
        if (!r.ok) return { result: 'Error: ' + (r.error || 'the editor did not answer') };
        if (action === 'save') {
          if (located) _ftLoc(ctx, key, false);
          else if (ctx && ctx._filesTouched) ctx._filesTouched.set(key, Date.now());
        }
        return { result: (created ? 'Created ' + src.shown + ' as a new blank document (it is saved there on "save").\n' : '') + String(r.text || '') };
      },
    });

    return;
  }

  // ========================================================================= page
  Sandpie.registerWorkerModule();
  // Bump when convert/lo/bin changes (the engine page passes it on as ?v= to the binaries).
  const BIN_V = '12';
  const ENGINE = '/convert/lo/engine.html?v=11&bin=' + BIN_V;
  // The engine runs ALL of LibreOffice on its document's thread (coop.js: even its pthreads are
  // same-site iframes), and a same-site iframe shares the page's thread: a conversion froze the
  // UI in 0.5-0.9 s bursts, ~5 s per job (profiled 2026-11-10). A CROSS-SITE iframe gets its own
  // process (Chromium site isolation), so the engine is loaded from the app's other site --
  // both are this server. If it does not come up there, the job retries on this origin.
  // localStorage 'sandpie-lo-same-origin' = '1' forces this origin.
  const ENGINE_SITE = (() => {
    try { if (localStorage.getItem('sandpie-lo-same-origin') === '1') return ''; } catch (_) {}
    const h = location.hostname, port = location.port ? ':' + location.port : '';
    if (h === 'sandpie.app') return 'https://sandpie.gasn2cloud.com';
    if (h === 'sandpie.gasn2cloud.com') return 'https://sandpie.app';
    if (h === '127.0.0.1') return location.protocol + '//localhost' + port;   // local dev / test rig
    if (h === 'localhost') return location.protocol + '//127.0.0.1' + port;
    return '';
  })();
  let crossSiteBroken = false;          // the other site failed once: this origin from then on
  const READY_MS = 20000;               // no lo-ready from the other site in this long: fall back
  const JOB_TIMEOUT = 10 * 60 * 1000;
  const available = () => typeof WebAssembly === 'object' && typeof WebAssembly.Suspending === 'function';



  // ---- fonts ------------------------------------------------------------------------
  // A document may use fonts our build does not bundle (opfs._missingFonts knows which are
  // bundled or mapped to metric-compatible ones). For each, in order:
  //   1. the user's sandpie/fonts folder (opfs.userFonts; always installed)
  //   2. the fonts installed on this device (Local Font Access, after the user allows it;
  //      the desktop app allows it) -- kept in this browser's cache only, never copied into
  //      the synced sandpie/fonts (system fonts' licences rarely allow redistribution)
  //   3. open-licence fonts online -- Google Fonts and other OFL / Apache families, as static
  //      TTFs from Fontsource (api.fontsource.org + its jsDelivr CDN: CORS, no rate-limited
  //      lookup API, licence stated per family), cached
  // Whatever is left is rendered with LibreOffice's substitute and reported to the caller
  // (the viewer shows a banner, the tools mention it) -- never a reason to block.
  const FONT_CACHE = 'sandpie-fonts-v2', NEG_TTL = 7 * 86400e3, FONT_BUDGET = 10000, MAX_FONT_BYTES = 30 * 1024 * 1024;
  const normFont = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const fontKey = (fam, file) => '/sandpie-font-cache/' + normFont(fam) + '/' + (file || 'index.json');
  async function cachedFamily(fam) {
    try {
      const c = await caches.open(FONT_CACHE), r = await c.match(fontKey(fam));
      if (!r) return null;
      const idx = await r.json();
      if (idx.none) return Date.now() - idx.at < NEG_TTL ? idx : null;
      const files = [];
      for (const n of idx.files) { const x = await c.match(fontKey(fam, n)); if (!x) return null; files.push({ name: n, bytes: new Uint8Array(await x.arrayBuffer()) }); }
      return { source: idx.source, files };
    } catch (_) { return null; }
  }
  async function cacheFamily(fam, r, deviceChecked) {
    try {
      const c = await caches.open(FONT_CACHE);
      if (r) for (const x of r.files) await c.put(fontKey(fam, x.name), new Response(x.bytes));
      await c.put(fontKey(fam), new Response(JSON.stringify(r ? { source: r.source, files: r.files.map((x) => x.name) } : { none: true, at: Date.now(), deviceChecked })));
    } catch (_) {}
  }
  async function deviceFontsState() {
    if (typeof window.queryLocalFonts !== 'function') return 'unsupported';
    try { return (await navigator.permissions.query({ name: 'local-fonts' })).state; } catch (_) { return 'prompt'; }
  }
  let deviceList = null;
  const deviceFonts = () => (deviceList = deviceList || window.queryLocalFonts().catch((e) => { deviceList = null; throw e; }));
  async function fromDevice(fam) {
    if (await deviceFontsState() !== 'granted') return null;
    const n = normFont(fam), hits = (await deviceFonts()).filter((x) => normFont(x.family) === n);
    const files = []; let size = 0;
    for (const x of hits.slice(0, 24)) {
      try { const b = new Uint8Array(await (await x.blob()).arrayBuffer()); if ((size += b.byteLength) > MAX_FONT_BYTES) break; files.push({ name: String(x.postscriptName).replace(/[^A-Za-z0-9._-]/g, '_') + '.ttf', bytes: b }); } catch (_) {}
    }
    return files.length ? { source: 'this device', files } : null;
  }
  // Fontsource: a family's metadata (null when it has none; throws when unreachable, which
  // is not remembered as "no such font"), then every weight/style it has as TTF, for its
  // default subset (latin) and latin-ext
  const OPEN_LICENCE = /OFL|Apache|UFL|MIT|CC0|Bitstream|GPL/i;
  async function fromOnline(fam) {
    const id = String(fam).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!id) return null;
    const r = await fetch('https://api.fontsource.org/v1/fonts/' + encodeURIComponent(id));
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('Fontsource ' + r.status);
    const j = await r.json();
    if (normFont(j.family) !== normFont(fam) || !OPEN_LICENCE.test(String(j.license || ''))) return null;
    const subsets = [j.defSubset || 'latin', 'latin-ext'].filter((x, i, all) => all.indexOf(x) === i);
    const urls = [];
    for (const [weight, byStyle] of Object.entries(j.variants || {})) for (const [style, bySubset] of Object.entries(byStyle || {})) {
      for (const sub of subsets) { const u = bySubset && bySubset[sub] && bySubset[sub].url && bySubset[sub].url.ttf; if (u) urls.push({ u, name: id + '-' + sub + '-' + weight + '-' + style + '.ttf' }); }
    }
    const files = []; let size = 0;
    for (const x of urls.slice(0, 40)) {
      const fr = await fetch(x.u);
      if (!fr.ok) continue;
      const bytes = new Uint8Array(await fr.arrayBuffer());
      if ((size += bytes.byteLength) > MAX_FONT_BYTES) break;
      files.push({ name: x.name, bytes });
    }
    return files.length ? { source: j.type === 'google' ? 'Google Fonts' : 'Fontsource', files } : null;
  }
  const resolving = new Map();
  function resolveFamily(fam) {
    const k = normFont(fam);
    if (resolving.has(k)) return resolving.get(k);
    const p = (async () => {
      const dev = await deviceFontsState();
      const hit = await cachedFamily(fam);
      if (hit && !hit.none) return hit;
      if (hit && hit.none && !(dev === 'granted' && !hit.deviceChecked)) return null;
      let r = null, transient = false;
      try { r = await fromDevice(fam); } catch (_) {}
      if (!r) { try { r = await fromOnline(fam); } catch (_) { transient = true; } }
      if (r || !transient) await cacheFamily(fam, r, dev === 'granted');
      return r;
    })().finally(() => resolving.delete(k));
    resolving.set(k, p);
    return p;
  }
  // Fonts for these documents ([{bytes, ext}]) → { fonts: [{name, bytes}] (sandpie/fonts + the
  // ones found), found: {family: source}, missing: [family] }. Waits FONT_BUDGET at most; a
  // font still downloading then counts as missing this time (it is cached for the next).
  async function fontsFor(docs) {
    const user = (window.opfs && opfs.userFonts) ? await opfs.userFonts().catch(() => []) : [];
    const need = new Map();
    for (const d of docs) {
      let miss = [];
      try { if (opfs._missingFonts) miss = await opfs._missingFonts(d.bytes, d.ext); } catch (_) {}
      for (const m of miss) need.set(normFont(m), m);
    }
    const found = {}, extra = [];
    const work = Promise.all([...need.values()].map(async (fam) => {
      const r = await resolveFamily(fam).catch(() => null);
      if (r) { found[fam] = r.source; extra.push(...r.files); }
    }));
    await Promise.race([work, new Promise((r) => setTimeout(r, FONT_BUDGET))]);
    const missing = [...need.values()].filter((fam) => !found[fam]);
    return { fonts: user.concat(extra), found, missing };
  }
  // A line for the agent: which fonts were brought in, which are substituted.
  function fontNote(fi) {
    if (!fi) return '';
    const got = Object.entries(fi.found || {}), out = [];
    if (got.length) out.push('Fonts loaded for this document: ' + got.map(([n, src]) => n + ' (' + src + ')').join(', ') + '.');
    if ((fi.missing || []).length) out.push('Not available, rendered with a similar font: ' + fi.missing.join(', ') + ' (the user can add them to sandpie/fonts).');
    return out.join(' ');
  }

  // ---- jobs: one fresh engine iframe each, one at a time ------------------------
  let chain = Promise.resolve();
  const live = new Map();   // job id -> { cancel }
  function runJob(d, site) {
    if (site === undefined) site = crossSiteBroken ? '' : ENGINE_SITE;
    return new Promise((resolve) => {
      const f = document.createElement('iframe');
      f.style.cssText = 'position:fixed; width:1px; height:1px; left:-10px; top:-10px; border:0; opacity:0; pointer-events:none;';
      f.setAttribute('aria-hidden', 'true');
      let settled = false, ready = false;
      const end = (r) => {
        if (settled) return; settled = true;
        clearTimeout(timer); clearTimeout(readyTimer); window.removeEventListener('message', onMsg); live.delete(d.id);
        try { f.remove(); } catch (_) {}
        resolve(r);
      };
      const timer = setTimeout(() => end({ code: -1, files: [], log: ['LibreOffice did not finish within ' + (JOB_TIMEOUT / 60000) + ' minutes'] }), JOB_TIMEOUT);
      // the other site never answered (blocked, offline, an app that only allows its own host):
      // run this job, and every later one, on this origin
      const readyTimer = site ? setTimeout(() => {
        if (ready || settled) return;
        crossSiteBroken = true; console.warn('[libreoffice] engine on ' + site + ' did not start; using this origin');
        settled = true; clearTimeout(timer); window.removeEventListener('message', onMsg); live.delete(d.id);
        try { f.remove(); } catch (_) {}
        resolve(runJob(d, ''));
      }, READY_MS) : 0;
      const onMsg = (e) => {
        if (e.source !== f.contentWindow || !e.data) return;
        if (e.data.type === 'lo-ready') {
          ready = true; clearTimeout(readyTimer);
          f.contentWindow.postMessage({ type: 'lo-run', id: d.id, args: d.args, files: d.files, fonts: d.fonts || [] }, '*', (d.files || []).map((x) => x.bytes));
        } else if (e.data.type === 'lo-done') {
          end({ code: e.data.code, files: e.data.files || [], log: e.data.log || [] });
        }
      };
      window.addEventListener('message', onMsg);
      live.set(d.id, { cancel: () => end({ code: -1, files: [], log: ['stopped'] }) });
      f.src = site + ENGINE;
      document.body.appendChild(f);
    });
  }

  const _attached = new WeakSet();
  function attachWorker(w) {
    if (!w || _attached.has(w)) return;
    _attached.add(w);
    w.addEventListener('message', (e) => {
      const d = e.data;
      if (!d) return;
      if (d.type === 'libreoffice-cancel') { const j = live.get(d.id); if (j) j.cancel(); else live.set(d.id, { cancelled: true }); return; }
      if (d.type === 'lo-live-request') {
        liveRequest(d).then((res) => w.postMessage({ type: 'lo-live-reply', id: d.id, ok: true, text: typeof res === 'string' ? res : res.text, checks: res && res.checks, book: res && res.book }),
          (err) => w.postMessage({ type: 'lo-live-reply', id: d.id, ok: false, error: String((err && err.message) || err) }));
        return;
      }
      if (d.type !== 'libreoffice-request') return;
      chain = chain.then(async () => {
        const pre = live.get(d.id);
        let fi = null;
        if (!(pre && pre.cancelled) && available()) { try { fi = await fontsFor((d.files || []).map((x) => ({ bytes: x.bytes, ext: String(x.name).split('.').pop() }))); } catch (_) {} }
        const r = pre && pre.cancelled ? { code: -1, files: [], log: ['stopped'] }
          : !available() ? { code: -1, files: [], log: ['this browser has no WebAssembly JSPI, which the LibreOffice engine needs'] }
          : await runJob(Object.assign({}, d, { fonts: fi ? fi.fonts : [] }));
        live.delete(d.id);
        w.postMessage({ type: 'libreoffice-reply', id: d.id, code: r.code, files: r.files, log: r.log, fontNote: fontNote(fi) }, r.files.map((x) => x.bytes));
      });
    });
  }

  // Office → PDF for other callers (the file viewer, walios `soffice` / `import soffice`
  // through conversations.js), in the same one-at-a-time line as the tool's jobs.
  // → { pdf: ArrayBuffer, fonts: { found, missing } }
  async function convertPdf(bytes, ext) {
    const name = 'input.' + String(ext || 'docx').toLowerCase().replace(/[^a-z0-9]/g, '');
    let fi = { fonts: [], found: {}, missing: [] };
    try { fi = await fontsFor([{ bytes, ext }]); } catch (_) {}
    const job = { id: 'pdf' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), args: ['--headless', '--norestore', '--convert-to', 'pdf', '--outdir', '/tmp/out', '/tmp/in/' + name], files: [{ name, bytes }], fonts: fi.fonts };
    const p = chain.then(() => runJob(job));
    chain = p.catch(() => {});
    const r = await p;
    const f = (r.files || []).find((x) => /\.pdf$/i.test(x.name));
    if (!f) throw new Error('LibreOffice produced no PDF' + (r.log && r.log.length ? ': ' + r.log.slice(-3).join(' | ') : ''));
    return { pdf: f.bytes, fonts: { found: fi.found, missing: fi.missing } };
  }
  const toPdf = (bytes, ext) => convertPdf(bytes, ext).then((r) => r.pdf);

  // ---- live documents: the interactive editor (convert/lo/lok/editor.html) ------------
  // The file viewer's ✎ Edit (or the agent's edit_document) mounts the editor for one file;
  // the user types into it while the agent edits the same document through UNO; Save
  // writes it back where it came from (workspace, PC, Dropbox).
  // ONE engine serves the whole page: booting one costs seconds and ~1 GB of wasm memory,
  // so between documents the editor iframe is parked off-screen and moved into the next
  // viewer with Element.moveBefore (which keeps an iframe running; every browser with
  // JSPI has it). Without moveBefore each document gets a fresh engine.
  const EDITOR = '/convert/lo/lok/editor.html?v=24&bin=' + BIN_V;
  const SHARE = typeof Element.prototype.moveBefore === 'function';
  const keyOf = (k) => (opfs.located && opfs.located.is(k) ? opfs.located.normalize(k) : String(k || '').replace(/^\/+/, ''));
  let current = null;       // the live doc (the viewer shows one file at a time)
  let shared = null;        // the page's engine (SHARE)
  let parkTimer = 0;        // a parked engine is dropped after PARK_MS without a document
  const PARK_MS = 2 * 60 * 1000;
  let docSeq = 0;
  const liveDoc = (k) => (current && !current.closed && current.key === keyOf(k) && (!current.engine || current.engine.frame.isConnected) ? current : null);

  async function saveToKey(key, bytes) {
    if (opfs.located && opfs.located.is(key)) return opfs.located.write(key, bytes);
    return opfs.write(key, bytes);
  }

  function parking() {
    let p = document.getElementById('sp-lo-park');
    if (!p) {
      p = document.createElement('div'); p.id = 'sp-lo-park'; p.setAttribute('aria-hidden', 'true');
      p.style.cssText = 'position:fixed;left:-20000px;top:0;width:800px;height:600px;overflow:hidden;pointer-events:none;';
      document.body.appendChild(p);
    }
    return p;
  }
  function newEngine(fresh) {
    const frame = document.createElement('iframe');
    // from the app's other site, so the editor's LibreOffice runs in its own process (ENGINE_SITE);
    // the same frame is pointed back at this origin if it does not come up there
    const path = EDITOR + (fresh ? '&snap=0' : '');   // fresh: LibreOffice's own start, no snapshot
    const site = crossSiteBroken ? '' : ENGINE_SITE;
    frame.src = site + path;
    frame.setAttribute('allow', 'clipboard-read; clipboard-write');
    frame.style.cssText = 'width:100%;height:100%;border:0;display:block;';
    let loadedRes, isReady = false; const eng = { frame, loaded: new Promise((r) => { loadedRes = r; }) };
    const readyTimer = site ? setTimeout(() => {
      if (isReady || !frame.isConnected) return;
      crossSiteBroken = true; console.warn('[libreoffice] editor on ' + site + ' did not start; using this origin');
      frame.src = path;
    }, READY_MS * 3) : 0;   // the editor boots a whole office (and may restore a snapshot): give it longer
    eng.onMsg = (e) => {
      if (e.source !== frame.contentWindow || !e.data) return;
      if (e.data.type === 'lok-ready') { isReady = true; clearTimeout(readyTimer); loadedRes(); return; }
      const doc = current;
      if (doc && doc.engine === eng && (e.data.docId == null || e.data.docId === doc.id)) doc.onEngine(e.data);
    };
    eng.dispose = () => { window.removeEventListener('message', eng.onMsg); try { frame.remove(); } catch (_) {} if (shared === eng) shared = null; };
    window.addEventListener('message', eng.onMsg);
    return eng;
  }
  // The viewer removes its pane when it closes or opens another file: park the engine first.
  if (SHARE && opfs.closeFile) {
    const closeFile = opfs.closeFile;
    opfs.closeFile = function () { if (current) current.close(); return closeFile.apply(this, arguments); };
  }

  // Mount the editor for `key` in `el`. → the live doc: { key, name, ready, call(op, args),
  // save(), modified, onModified, close() }
  function mount(el, { key, name, bytes }) {
    key = keyOf(key);
    if (current) current.close();
    clearTimeout(parkTimer);
    const pending = new Map(); let seq = 0;
    let readyRes, readyRej, eng = null;
    const doc = { id: ++docSeq, key, name, engine: null, frame: null, modified: false, onModified: null, docType: null, parts: 1, closed: false, fonts: null };
    doc.ready = new Promise((res, rej) => { readyRes = res; readyRej = rej; });
    doc.ready.catch(() => {});
    doc.onEngine = (d) => {
      if (d.type === 'lok-opened') { doc.docType = d.docType; doc.parts = d.parts; readyRes(d); }
      // an engine that could not resume from its saved snapshot is lost: one fresh engine
      else if (d.type === 'lok-failed' && d.retry && !doc.retried && !doc.closed) { doc.retried = true; restart(); }
      else if (d.type === 'lok-failed') readyRej(new Error(d.error));
      else if (d.type === 'lok-modified') { doc.modified = !!d.modified; if (doc.onModified) try { doc.onModified(doc.modified); } catch (_) {} }
      else if (d.type === 'lok-save-request') doc.save().catch((err) => Sandpie.addMsg('err', 'Could not save ' + name + ': ' + ((err && err.message) || err)));
      else if (d.type === 'lok-reply') { const p = pending.get(d.id); if (p) { pending.delete(d.id); d.ok ? p.res(d) : p.rej(new Error(d.error)); } }
    };
    doc.call = (op, args) => new Promise((res, rej) => {
      if (doc.closed || !eng || !eng.frame.isConnected) { rej(new Error('the editor was closed')); return; }
      const id = ++seq; pending.set(id, { res, rej });
      eng.frame.contentWindow.postMessage({ type: 'lok-call', id, op, args: args || {} }, '*');
    });
    doc.save = async () => {
      const r = await doc.call('save', {});
      await saveToKey(key, new Uint8Array(r.bytes));
      if (window.SandpieActivity) try { SandpieActivity.fire('file_edit', 'edit', key); } catch (_) {}
      doc.modified = false; doc.savedAt = Date.now(); if (doc.onModified) try { doc.onModified(false); } catch (_) {}
      return key;
    };
    // the iframe left the page some other way (its pane was removed): this document is gone
    const gone = new MutationObserver(() => { if (eng && !eng.frame.isConnected) doc.close(); });
    doc.close = () => {
      if (doc.closed) return;
      doc.closed = true; gone.disconnect();
      for (const p of pending.values()) p.rej(new Error('the editor was closed')); pending.clear();
      readyRej(new Error('the editor was closed'));
      if (current === doc) current = null;
      if (!eng) return;                                               // still choosing its engine
      if (eng !== shared) { eng.dispose(); return; }
      if (!eng.frame.isConnected) { eng.dispose(); return; }        // lost with its pane
      parking().moveBefore(eng.frame, null);                          // keep the engine for the next document
      try { eng.frame.contentWindow.postMessage({ type: 'lok-close' }, '*'); } catch (_) {}
      // ...for a while: an idle engine still holds ~1 GB of wasm memory
      clearTimeout(parkTimer);
      parkTimer = setTimeout(() => { if (!current && shared === eng) eng.dispose(); }, PARK_MS);
    };
    let fi = { fonts: [], found: {}, missing: [] };
    const open = async () => {
      await eng.loaded;
      if (doc.closed) return;
      const first = !eng.fontNames;
      if (first) eng.fontNames = new Set(fi.fonts.map((x) => x.name));
      const b = bytes.slice(0);
      eng.frame.contentWindow.postMessage({ type: 'lok-open', docId: doc.id, name, bytes: b, fonts: first ? fi.fonts : [] }, '*', [b]);
    };
    const restart = () => {
      const old = eng, fresh = newEngine(true);
      eng = fresh; doc.engine = eng; doc.frame = eng.frame;
      if (old.frame.parentNode) old.frame.parentNode.insertBefore(fresh.frame, old.frame);
      old.dispose();
      if (SHARE) shared = fresh;
      open();
    };
    current = doc;
    const hold = document.createElement('div');
    hold.style.cssText = 'padding:2rem;text-align:center;color:var(--sp-text-dim,#8b949e);';
    hold.textContent = 'Opening…';
    el.appendChild(hold);
    (async () => {
      // the fonts this document needs (sandpie/fonts + device / Google Fonts finds), looked up
      // WHILE a new engine loads its runtime: an engine only takes fonts when LibreOffice
      // starts (or resumes), at its first document, so it can be made before they are known
      const ext = String(name).split('.').pop();
      const fontsP = fontsFor([{ bytes, ext }]).catch(() => fi);
      const take = (e) => { eng = e; doc.engine = e; doc.frame = e.frame; };
      if (SHARE) {
        if (!shared || !shared.frame.isConnected) { if (shared) shared.dispose(); shared = newEngine(); parking().appendChild(shared.frame); }
        take(shared);
      } else { take(newEngine()); hold.remove(); el.appendChild(eng.frame); }
      fi = await fontsP;
      doc.fonts = { found: fi.found, missing: fi.missing };
      if (doc.closed) return;
      // an engine keeps the fonts it booted with: a running one without some of these is replaced
      const names = fi.fonts.map((x) => x.name);
      if (SHARE) {
        const usable = shared === eng && eng.frame.isConnected && !(eng.fontNames && !names.every((n) => eng.fontNames.has(n)));
        if (!usable) { if (shared) shared.dispose(); shared = newEngine(); parking().appendChild(shared.frame); take(shared); }
        hold.remove();
        el.moveBefore(eng.frame, null);
      }
      gone.observe(document.body, { childList: true, subtree: true });
      await open();
    })();
    return doc;
  }

  // The agent's edit_document: find the open editor for the file, or open the file in the
  // viewer's edit mode, then run the action on the live document.
  async function editorFor(key, name) {
    let d = liveDoc(key);
    if (!d) {
      if (!window.opfs || !opfs.openFile) throw new Error('the file viewer is not available');
      await opfs.openFile(key, name, { edit: true, from: 'agent' });
      for (let i = 0; i < 100 && !(d = liveDoc(key)); i++) await new Promise((r) => setTimeout(r, 100));
      if (!d) throw new Error('could not open ' + name + ' in the editor');
    }
    await d.ready;
    return d;
  }
  async function liveRequest(q) {
    const a = q.args || {};
    if (q.action === 'save') { const d = await editorFor(q.key, q.name); const k = await d.save(); return 'Saved ' + (opfs.located && opfs.located.is(k) ? opfs.located.where(k) : k) + '.'; }
    const d = await editorFor(q.key, q.name);
    if (q.action === 'open') {
      const outline = (await d.call('read', { max_chars: 4000 })).value;
      const fn = fontNote(d.fonts);
      return 'Opened ' + q.name + ' (' + d.docType + (d.parts > 1 ? ', ' + d.parts + (d.docType === 'presentation' ? ' slides' : ' sheets') : '') + ') in the editor next to the chat; the user sees it and can edit it too. Edits are not written to the file until you (or the user) save.' + (fn ? ' ' + fn : '') + '\n' + outline;
    }
    const r = await d.call(q.action, a), v = r.value;
    if (q.action === 'read') return v;
    return liveText(q.action, v) + knockText(r.knock);
  }
  function liveText(action, v) {
    if (action === 'replace') return 'Replaced ' + v + ' occurrence' + (v === 1 ? '' : 's') + '.' + (v ? ' (not saved yet)' : '');
    if (action === 'insert') return 'Inserted ' + v + ' paragraph' + (v === 1 ? '' : 's') + ' (not saved yet).';
    if (action === 'set_cells') return 'Set ' + v.cells + ' cell' + (v.cells === 1 ? '' : 's') + ' on sheet "' + v.sheet + '" (not saved yet).' + (v.results && v.results.length ? '\nFormula results:\n' + v.results.map((s) => '  ' + s).join('\n') : '');
    return String(v);
  }
  // What a spreadsheet edit did beyond its own cells (editor.html knockOn): formulas it
  // overwrote, and formulas elsewhere whose result moved (a moved row or a re-pointed
  // reference shows up here instead of silently).
  function knockText(k) {
    if (!k) return '';
    const MAX = 40, list = (a) => a.slice(0, MAX).map((s) => '  ' + s).join('\n') + (a.length > MAX ? '\n  … ' + (a.length - MAX) + ' more' : '');
    let t = '';
    if (k.replaced && k.replaced.length) t += '\nThis edit REPLACED existing formulas (make sure the user meant to lose them, or move them elsewhere):\n' + list(k.replaced);
    if (k.changed && k.changed.length) t += '\nOther formulas whose result CHANGED with this edit (' + k.changed.length + '; check each one is intended, a big jump usually means a reference now points at the wrong cell):\n' + list(k.changed);
    return t;
  }



  window.SandpieLiveOffice = { available, mount, get: liveDoc, request: liveRequest };
  window.SandpieLibreOffice = { attachWorker, runJob, toPdf, convertPdf, available, fonts: { forDocs: fontsFor, deviceState: deviceFontsState, allowDevice: async () => { await window.queryLocalFonts(); deviceList = null; } } };
  if (window._sandpieWorker) attachWorker(window._sandpieWorker);
})(typeof self !== 'undefined' ? self : this);
