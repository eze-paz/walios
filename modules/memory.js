/**
 * Memory module for Sandpie — durable, cross-conversation facts.
 *
 * One fact per `.md` file under sandpie/memory/, each with YAML-ish frontmatter
 * (name, description, type, created, last_verified, paths, project, supersedes).
 *
 *   - Capture: the `remember` tool (worker) writes a fact file (gated by its own
 *     description: durable + non-derivable + tool evidence for project/reference).
 *     Enabled by default; the remember/recall tools are the ONLY capture channel
 *     (the auto-harvester was eliminated 2026-08-07).
 *   - Injection (TIERED): systemBlock() injects Tier-0 user/feedback facts in full
 *     ("Standing"), promotes active-project facts in full up to TIER2_BUDGET chars,
 *     and lists the rest as a one-line index the model expands with recall().
 *     Project activation = recency-weighted path hits + keyword hits on the last
 *     user message (see _activeProjects). Legacy "inject everything" path survives
 *     behind localStorage 'sandpie-memory-tiered' = '0'.
 *   - Prune: DETERMINISTIC consolidation (no LLM) — explicit supersedes: execution
 *     plus Jaccard near-dup supersession within a project; archived facts go to
 *     sandpie/memory/.pruned/ (recoverable). Event-driven off memory writes.
 *   - Commands: >>> memory [show <name> | consolidate | restore <name>], >>> forget.
 *
 * Always on (the enable/disable switch was removed 2026-10-20). The "Memory"
 * section in the Settings modal is a BROWSER over the store: search/filter the
 * facts, read one in place, open it in the file viewer, forget it, restore an
 * archived one, run consolidation.
 */
const SandpieMemory = (function () {
  'use strict';

  const DIR = 'sandpie/memory';
  const PRUNED = DIR + '/.pruned';
  const VALID_TYPES = ['user', 'feedback', 'project', 'reference'];

  // ---- USER.md is gone (2026-11-18) ---------------------------------------------------
  // Facts about the user used to be lines of one USER.md file: a second home for the same
  // facts as user/feedback notes, never seen by the memory doctor. They are notes now
  // (type: user / feedback), and the doctor puts the ones that apply everywhere in Always.
  // A USER.md left on a device is converted once: every line becomes a type: user note
  // (an existing note with that name is left alone), and the file moves to .pruned/.
  const USER_PATH = DIR + '/USER.md';
  const _SKIP_FILES = new Set(['MEMORY.md', 'USER.md']);
  let _userMigration = null;
  function migrateUserMd() { return _userMigration || (_userMigration = _migrateUserMd().catch((e) => { console.warn('[memory] USER.md migration:', e); _userMigration = null; })); }
  async function _migrateUserMd() {
    if (typeof opfs === 'undefined') return 0;
    let text = null;
    try { text = await opfs.read(USER_PATH); } catch (_) {}
    if (text == null) { try { if (opfs.hydrate && await opfs.hydrate(USER_PATH)) text = await opfs.read(USER_PATH); } catch (_) {} }
    if (text == null) return 0;
    const emit = (ev, p) => { try { if (typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.emit(ev, p); } catch (_) {} };
    const used = new Set();
    let n = 0;
    for (const raw of String(text).split(/\r?\n/)) {
      let line = raw.trim();
      if (!line || /^<!--[^>]*-->$/.test(line.replace(/^﻿/, '')) || /^#/.test(line)) continue;
      line = line.replace(/^[-*+]\s+/, '');
      const tag = /<!--\s*([a-z0-9][a-z0-9-]*)\s*-->\s*$/i.exec(line);
      line = line.replace(/\s*<!--[^>]*-->\s*$/, '');
      const dm = /\s*\((\d{4}-\d{2}-\d{2})\)\s*$/.exec(line);
      const date = dm ? dm[1] : _today();
      const fact = (dm ? line.slice(0, dm.index) : line).trim();
      if (!fact) continue;
      let name = tag ? _slug(tag[1]) : 'user-' + _slug(fact.split(/\s+/).slice(0, 6).join(' '));
      for (let k = 2; used.has(name); k++) name = name.replace(/-\d+$/, '') + '-' + k;
      used.add(name);
      const path = DIR + '/' + name + '.md';
      let exists = false; try { exists = (await opfs.read(path)) != null; } catch (_) {}
      if (exists) continue;
      const desc = fact.length <= 150 ? fact : fact.slice(0, 149).replace(/\s+\S*$/, '') + '…';
      await opfs.write(path, ['---', 'name: ' + name, 'description: ' + desc, 'type: user', 'created: ' + date, 'last_verified: ' + date, 'migrated_from: USER.md', '---', fact, ''].join('\n'));
      emit('file:changed', path); n++;
    }
    await opfs.write(PRUNED + '/USER.md', text); emit('file:changed', PRUNED + '/USER.md');
    try { await opfs.remove(USER_PATH); emit('file:deleted', USER_PATH); } catch (_) {}
    notify();
    console.log('[memory] USER.md converted into ' + n + ' user notes; the file is in .pruned/');
    return n;
  }

  // ---- store ----------------------------------------------------------------
  const estTokens = (s) => Math.ceil((s || '').length / 4);
  const _today = () => new Date().toISOString().slice(0, 10);
  function _slug(s) { return String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'note'; }

  // ---- clustering (shared by injection + graph) -----------------------------
  // Canonical path identity via SUFFIX-UNION with a bare-basename guard (see the
  // graph section for the rationale). Facts are grouped into components by shared
  // canonical path (present in >=2 facts) OR identical stored `project` label.
  function _parsePaths(f) { return String(f.paths || '').split(',').map(s => s.trim()).filter(Boolean); }
  function _canonMap(all) {
    const uniq = [...new Set(all)]; const nseg = p => p.split('/').filter(Boolean).length; const map = {};
    for (const p of uniq) { let best = p, bl = nseg(p); if (nseg(p) >= 2) for (const q of uniq) if (q !== p && q.endsWith('/' + p) && nseg(q) > bl) { best = q; bl = nseg(q); } map[p] = best; }
    return map;
  }
  // Deterministic project label from a canonical path → one of the real repos.
  // STRONG = explicit repo roots; WEAK = generic files that tend to belong to a repo.
  // (The stored `project` frontmatter always wins over this; it's only the fallback
  // for a cluster with no stored label. Keep in sync with the worker's _projFromPath.)
  function _pathRepoStrong(p) {
    if (/(^|\/)(crates|riscv-core|riscv-supervisor|riscv-harness|riscv-devices|riscv-test-harness)(\/|$)|(^|\/)riscv-vm(\/|$)|vmlinuz|oneshot_alpine|(^|\/)kernels\/|gen_dtb/i.test(p)) return 'riscv-vm';
    if (/(^|\/)(opt\/)?sandpie-server(\/|$)/.test(p)) return 'sandpie-server';
    let m = /(^|\/)skills\/([^/]+)/.exec(p); if (m) return m[2];
    m = /(^|\/)files\/projects\/([^/]+)/.exec(p); if (m) return /impag/i.test(m[2]) ? 'impagados' : m[2];
    return '';
  }
  function _pathRepoWeak(p) {
    if (/(^|\/)modules\//.test(p) || /^[^/]+\.(js|css|wasm)$/.test(p) || /coiserver|(^|\/)sandpie\.(html|css)|(^|\/)sw\.js|(^|\/)opfs\.js|univer\.js|file-viewer\.js/.test(p)) return 'sandpie';
    if (/aging_|dashboard_live|slartran|IONAPI/i.test(p)) return 'impagados';
    return '';
  }
  function _projLabel(path) { return _pathRepoStrong(path) || _pathRepoWeak(path) || (String(path).split('/').filter(Boolean)[0] || ''); }
  function _clusterFacts(facts) {
    const canon = _canonMap(facts.flatMap(_parsePaths));
    const canByFact = facts.map(f => [...new Set(_parsePaths(f).map(p => canon[p]))]);
    const freq = {}; for (const cs of canByFact) for (const c of cs) freq[c] = (freq[c] || 0) + 1;
    const par = facts.map((_, i) => i); const find = x => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
    const edges = [];
    for (let i = 0; i < facts.length; i++) for (let j = i + 1; j < facts.length; j++) {
      const shared = canByFact[i].filter(c => freq[c] >= 2 && canByFact[j].includes(c));
      if (shared.length) { edges.push([i, j, shared.length]); par[find(i)] = find(j); }
    }
    // stored `project` is a first-class grouping key: union facts sharing one
    const seenProj = {};
    facts.forEach((f, i) => { const p = (f.project || '').trim(); if (p) { if (seenProj[p] !== undefined) par[find(i)] = find(seenProj[p]); else seenProj[p] = i; } });
    const comp = {}; for (let i = 0; i < facts.length; i++) { const r = find(i); (comp[r] = comp[r] || []).push(i); }
    const comps = Object.values(comp).sort((a, b) => b.length - a.length);
    const compOf = [], labelOf = [];
    comps.forEach((g, ci) => {
      const cf = {}; const pf = {};
      for (const i of g) { compOf[i] = ci; const sp = (facts[i].project || '').trim(); if (sp) pf[sp] = (pf[sp] || 0) + 1; for (const c of canByFact[i]) if (freq[c] >= 2) cf[c] = (cf[c] || 0) + 1; }
      const topProj = Object.entries(pf).sort((a, b) => b[1] - a[1])[0];
      const topPath = Object.entries(cf).sort((a, b) => b[1] - a[1])[0];
      labelOf[ci] = topProj ? topProj[0] : (topPath ? _projLabel(topPath[0]) : '');
    });
    const projectOf = facts.map((f, i) => (f.project && f.project.trim()) ? f.project.trim() : (labelOf[compOf[i]] || ''));
    return { canon, canByFact, freq, edges, comps, compOf, labelOf, projectOf };
  }
  // Which project(s) the current turn is "in". SCORE every project by relevance —
  // recency-weighted recent-path hits + keyword hits — then activate only the TOP
  // one or two (leader + anything within 60% of it, hard cap 2). Binary "any match →
  // active" over-fired: a global recent-path list spanning scattered work, plus a big
  // message, lit up every project at once. Ranking keeps it to the project(s) actually
  // in focus; the rest stay in the one-line index (recall() pulls them on demand).
  function _activeProjects(facts, cl, ctx) {
    const base = p => String(p).split('/').filter(Boolean).pop() || p;
    const score = {};
    const bump = (i, w) => { const p = cl.projectOf[i]; if (p) score[p] = (score[p] || 0) + w; };
    // Recent paths: freshest first; weight newest higher; only the freshest ~12 (the
    // list is a long global accumulator — stale cross-project paths shouldn't activate).
    const recent = ((ctx && ctx.paths) || []).slice(0, 12);
    recent.forEach((rp, idx) => {
      const w = 2 - idx / 12;
      for (let i = 0; i < facts.length; i++)
        if (cl.canByFact[i].some(c => c === rp || c.endsWith('/' + rp) || rp.endsWith('/' + c) || base(c) === base(rp))) bump(i, w);
    });
    // Keyword match on the current user message (cap the term set so a pasted wall of
    // text can't match everything); a fact needs ≥2 distinct term hits to count.
    const terms = [...new Set((String((ctx && ctx.message) || '').toLowerCase().match(/[a-z0-9][a-z0-9_-]{3,}/g) || []))].slice(0, 40);
    for (let i = 0; i < facts.length; i++) {
      const hay = (facts[i].name + ' ' + facts[i].description + ' ' + facts[i].paths).toLowerCase();
      let hits = 0; for (const t of terms) if (hay.includes(t)) hits++;
      if (hits >= 2) bump(i, 1);
    }
    delete score[''];
    const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
    if (!ranked.length) return new Set();
    const max = ranked[0][1];
    return new Set(ranked.filter(([, s]) => s >= max * 0.6).slice(0, 2).map(([p]) => p));
  }
  const FM_RE = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

  function _parse(text, file) {
    const fm = {}; let body = text;
    const m = FM_RE.exec(text);
    if (m) {
      for (const line of m[1].split(/\r?\n/)) {
        const kv = /^([A-Za-z][\w-]*)[ \t]*:[ \t]*(.*)$/.exec(line);
        if (kv) { let v = kv[2].trim(); if ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'"))) v = v.slice(1, -1); fm[kv[1].toLowerCase()] = v; }
      }
      body = text.slice(m[0].length);
    }
    body = body.trim();
    const name = fm.name || (file ? file.replace(/\.md$/, '') : 'note');
    const description = fm.description || (body.split(/\r?\n/)[0] || '').slice(0, 120);
    const type = VALID_TYPES.includes(fm.type) ? fm.type : 'reference';
    return { name, description, type, created: fm.created || '', last_verified: fm.last_verified || '', body, file: file || (name + '.md'), conversation: fm.conversation || '', tool_calls: fm.tool_calls || '', paths: fm.paths || '', project: fm.project || '', supersedes: fm.supersedes || '' };
  }

  // ---- The note cache ---------------------------------------------------------------------
  // Every top-level .md of sandpie/memory (notes, MEMORY.md, the doctor's pages) kept in memory
  // and in IndexedDB, so the send path never opens the folder. Reading 572 files one by one took
  // 1.9-3.8 s on the desktop app (5-26 s with the app busy), and the send path did it whenever the
  // old 60 s list cache had expired: before every message after a minute idle.
  //   - Loaded from IndexedDB at start (one record, a few ms). Until the first load or build
  //     finishes, list() reads the folder as before.
  //   - Kept current by events: a page write (file:changed / file:deleted with its path) re-reads
  //     that one file; a sync pull (sync:done.downloaded) re-reads the pulled ones; a worker write
  //     (memory:changed, no path) checks the whole folder.
  //   - Checked against the folder in the BACKGROUND (file dates and sizes; only changed files are
  //     read): at start, after each sync, after a worker write, and when a send finds the last
  //     check older than 5 min. Only a check started by a write is waited for (at most 4 s), so the
  //     turn that just saved a note sees it.
  const NOTE_FILE = /^[^/]+\.md$/;
  const IDB_NAME = 'sandpie-memory-cache', IDB_STORE = 'kv', IDB_KEY = 'notes-v1';
  const STALE_MS = 5 * 60 * 1000, WRITE_WAIT_MS = 4000;
  const _cache = { files: null, checkedAt: 0, checking: null, writeCheck: null, again: false, saveTimer: 0, refreshing: new Set(), queued: new Set() };
  function _idb() {
    return new Promise((ok, no) => {
      try { const r = indexedDB.open(IDB_NAME, 1); r.onupgradeneeded = () => r.result.createObjectStore(IDB_STORE); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }
      catch (e) { no(e); }
    });
  }
  async function _idbGet() {
    const db = await _idb();
    try { return await new Promise((ok, no) => { const q = db.transaction(IDB_STORE).objectStore(IDB_STORE).get(IDB_KEY); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); }); }
    finally { try { db.close(); } catch (_) {} }
  }
  async function _idbPut(v) {
    const db = await _idb();
    try { await new Promise((ok, no) => { const t = db.transaction(IDB_STORE, 'readwrite'); t.objectStore(IDB_STORE).put(v, IDB_KEY); t.oncomplete = () => ok(); t.onerror = () => no(t.error); }); }
    finally { try { db.close(); } catch (_) {} }
  }
  function _saveSoon() {
    clearTimeout(_cache.saveTimer);
    _cache.saveTimer = setTimeout(() => {
      if (!_cache.files) return;
      const files = {}; for (const [n, e] of _cache.files) files[n] = { m: e.m, s: e.s, t: e.t };
      _idbPut({ at: Date.now(), files }).catch((e) => console.warn('[memory] note cache save:', e && e.message));
    }, 1500);
  }
  // the file name under sandpie/memory for an event path ('/files/sandpie/memory/x.md' too), or ''
  function _noteName(p) { const i = String(p || '').indexOf(DIR + '/'); if (i < 0) return ''; const n = String(p).slice(i + DIR.length + 1); return NOTE_FILE.test(n) ? n : ''; }
  async function _dirHandle() { return opfs.resolveDir(DIR.split('/')); }
  // parsed note, computed once per file version (null for MEMORY.md, USER.md, lessons and pages)
  function _withParsed(e, name) {
    e.note = (_SKIP_FILES.has(name) || name.endsWith('.lessons.md') || /^type:[ \t]*page[ \t]*$/m.test(e.t.slice(0, 600))) ? null : _parse(e.t, name);
    return e;
  }
  // One file changed or went: update just that entry.
  function _refreshOne(name) {
    if (!name) return;
    if (!_cache.files) { _cache.queued.add(name); return; }   // applied once the stored copy is loaded
    const p = _refreshOneNow(name).finally(() => _cache.refreshing.delete(p));
    _cache.refreshing.add(p);
  }
  async function _refreshOneNow(name) {
    try {
      const dir = await _dirHandle();
      const f = await (await dir.getFileHandle(name)).getFile();
      _cache.files.set(name, _withParsed({ m: f.lastModified, s: f.size, t: await f.text() }, name));
    } catch (_) { _cache.files.delete(name); }
    _saveSoon();
  }
  // The whole folder against the cache: dates and sizes for all, a read only for what changed.
  function _check() {
    if (_cache.checking) { _cache.again = true; return _cache.checking; }
    _cache.checking = (async () => {
      const files = _cache.files || new Map();
      let changed = !_cache.files;
      let dir = null; try { dir = await _dirHandle(); } catch (_) {}
      const seen = new Set();
      if (dir) {
        for await (const [name, h] of dir.entries()) {
          if (h.kind !== 'file' || !NOTE_FILE.test(name)) continue;
          seen.add(name);
          try {
            const f = await h.getFile(), cur = files.get(name);
            if (cur && cur.m === f.lastModified && cur.s === f.size) continue;
            files.set(name, _withParsed({ m: f.lastModified, s: f.size, t: await f.text() }, name)); changed = true;
          } catch (_) {}
        }
      }
      for (const n of [...files.keys()]) if (!seen.has(n)) { files.delete(n); changed = true; }
      _cache.files = files; _cache.checkedAt = Date.now();
      if (changed) _saveSoon();
    })().catch((e) => console.warn('[memory] note cache check:', e && e.message)).finally(() => {
      _cache.checking = null;
      if (_cache.files && _cache.queued.size) { const q = [..._cache.queued]; _cache.queued.clear(); for (const n of q) _refreshOne(n); }   // written during a first build
      if (_cache.again) { _cache.again = false; _check(); }
    });
    return _cache.checking;
  }
  let _cacheLoad = null;
  function _loadCache() {
    return _cacheLoad || (_cacheLoad = (async () => {
      try {
        const v = await _idbGet();
        if (v && v.files && !_cache.files) {
          const m = new Map();
          for (const n of Object.keys(v.files)) { const e = v.files[n]; if (e && typeof e.t === 'string') m.set(n, _withParsed({ m: e.m, s: e.s, t: e.t }, n)); }
          _cache.files = m; _cache.from = "idb"; _cache.checkedAt = Date.now();   // its check is the one scheduled below
          for (const n of _cache.queued) _refreshOne(n);
        }
        _cache.queued.clear();
      } catch (e) { console.warn('[memory] note cache load:', e && e.message); }
      // background: brings the stored copy up to date, 5 s after start so it does not compete
      // with the app's start and a first send; the first time on a device it builds the copy now
      if (_cache.files) setTimeout(_check, 5000); else _check();
    })());
  }
  try {
    if (typeof Sandpie !== 'undefined' && Sandpie.events) {
      Sandpie.events.on('file:changed', (p) => { const n = _noteName(p); if (n) _refreshOne(n); });
      Sandpie.events.on('file:deleted', (p) => { const n = _noteName(p); if (n) _refreshOne(n); else if (/(^|\/)sandpie\/memory\/?$/.test(String(p || ''))) _cache.writeCheck = _check(); });
      // a worker write (remember, run_walios) arrives without a path: check the folder, and let
      // the next send wait for it
      Sandpie.events.on('memory:changed', () => { _cache.writeCheck = _check(); });
      Sandpie.events.on('sync:done', (d) => {
        const names = ((d && d.downloaded) || []).concat((d && d.deletions) || []).map(_noteName).filter(Boolean);
        for (const n of names) _refreshOne(n);
        _check();
      });
    }
  } catch (_) {}
  // The cached files ({name -> {m, s, t, note}}) for the send path, or null when there is no
  // cache to use. Never waits on a background check, except one started by a write and the very
  // first build on a device.
  async function _cachedFiles() {
    if (typeof opfs === 'undefined' || typeof indexedDB === 'undefined') return null;
    await _loadCache();
    if (_cache.refreshing.size) await Promise.all([..._cache.refreshing]);   // single files just written: a few ms
    if (_cache.writeCheck) {
      const w = _cache.writeCheck;
      await Promise.race([w, new Promise((r) => setTimeout(r, WRITE_WAIT_MS))]);
      if (_cache.writeCheck === w) _cache.writeCheck = null;
    }
    if (!_cache.files && _cache.checking) await _cache.checking;
    if (_cache.files && Date.now() - _cache.checkedAt > STALE_MS) _check();
    return _cache.files;
  }
  async function _cachedText(name) { const fs = await _cachedFiles(); const e = fs && fs.get(name); return e ? e.t : null; }
  async function list() {
    const fs = await _cachedFiles();
    if (!fs) return _listUncached();
    const out = [];
    for (const e of fs.values()) if (e.note) out.push(e.note);
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }
  async function _listUncached() {
    if (typeof opfs === 'undefined') return [];
    let entries = [];
    try { entries = await opfs.listDir(DIR); } catch (_) { return []; }   // dir absent ⇒ empty
    const out = [];
    for (const e of entries) {
      // memory facts only: skip MEMORY.md and the augmentations lessons files
      // (<project>.lessons.md) that also live in this folder and end in .md.
      if (e.kind !== 'file' || !e.name.endsWith('.md') || _SKIP_FILES.has(e.name) || e.name.endsWith('.lessons.md')) continue;
      // the memory doctor's wiki pages (page-*.md, type: page) index the notes; they are not notes
      try { const t = await opfs.read(DIR + '/' + e.name); if (/^type:[ \t]*page[ \t]*$/m.test(t.slice(0, 600))) continue; out.push(_parse(t, e.name)); } catch (_) {}
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  // ---- Per-message recall -----------------------------------------------------------------
  // The prompt shows Always + one line per page; every other note costs the model a search it
  // may not think to make. recallFor scores the notes against the user's message and returns
  // the best few, which conversations.js attaches to that message (stable: computed once per
  // message, so the prompt cache holds). Lexical, multilingual by stems: words are accent-folded
  // and cut to 5 letters, so pressió/pressure, auditoría/audit, compresores/compressors meet;
  // rarer words weigh more (idf), so a client's name beats "project".
  const _RECALL_STOP = new Set(('the and for with that this from have will what which when where who how are was were not but you your our they them their its into about there than then also only some more most other such '
    + 'que per amb els les una uns unes del dels als com quan quin quina quins quines qui hem han has heu teu seu seva nostre nostra som son està estan fer fem fes pot cal molt més tot tots totes aquest aquesta això aquí allà '
    + 'para con los las una unos unas del por como cuando cual cuál cuales quien quién hemos han has tiene tienen esta este esto estos estas son está están hacer hace puede muy más todo todos todas aquí allí nos nuestro nuestra '
    + 'respon responde breument brevemente dime digues sabes saps recorda recuerda').split(' '));
  function _recallKeys(text) {
    const out = new Set();
    for (const w of String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().match(/[a-z0-9]+/g) || []) {
      if (w.length < 3 || _RECALL_STOP.has(w)) continue;
      out.add(w.length > 5 ? w.slice(0, 5) : w);
    }
    return out;
  }
  // a note's recall keys, computed once per note version (the note cache keeps the same object)
  const _recallDocs = new WeakMap();
  function _recallDoc(f) {
    let d = _recallDocs.get(f);
    if (!d) {
      d = { f, head: _recallKeys(f.name.replace(/-/g, ' ') + ' ' + f.description + ' ' + (f.project || '').replace(/-/g, ' ')), all: _recallKeys(f.name.replace(/-/g, ' ') + ' ' + f.description + ' ' + f.body) };
      _recallDocs.set(f, d);
    }
    return d;
  }
  async function recallFor(message, opts) {
    const k = (opts && opts.k) || 3;
    const q = _recallKeys(message);
    if (!q.size) return [];
    let facts = await list();
    // Already in the prompt: the Always lines of MEMORY.md.
    try {
      const mt = await readMemoryMd();
      const always = (/##\s*Always[^\n]*\n([\s\S]*?)(\n##\s|$)/.exec(mt) || [])[1] || '';
      const shown = new Set([...always.matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1].trim()));
      facts = facts.filter((f) => !shown.has(f.name) && !shown.has(f.file.replace(/\.md$/, '')));
    } catch (_) {}
    // Notes the use grader flagged (two failed grades in a row) are not attached.
    try { if (window.SandpieUseGrader) { const fl = await SandpieUseGrader.flagged(); facts = facts.filter((f) => !fl.has('note:' + f.name)); } } catch (_) {}
    if (!facts.length) return [];
    const docs = facts.map(_recallDoc);
    const df = new Map();
    for (const d of docs) for (const w of d.all) df.set(w, (df.get(w) || 0) + 1);
    const N = docs.length;
    const scored = [];
    for (const d of docs) {
      let s = 0, hits = 0;
      for (const w of q) {
        if (!d.all.has(w)) continue;
        const idf = Math.log(1 + N / df.get(w));
        s += idf * (d.head.has(w) ? 1.5 : 1); hits++;
      }
      if (hits) scored.push({ f: d.f, s, hits });
    }
    scored.sort((a, b) => b.s - a.s);
    if (!scored.length) return [];
    // Only notes close to the best match, and above a floor: a weak single-word hit is noise.
    const top = scored[0].s, floor = Math.max(1.6, top * 0.45);
    return scored.filter((x) => x.s >= floor).slice(0, k).map((x) => ({ name: x.f.name, file: x.f.file, type: x.f.type, project: x.f.project, description: x.f.description, body: x.f.body, score: +x.s.toFixed(2) }));
  }

  function _usedTokens(facts) { return facts.reduce((s, f) => s + estTokens(f.body) + estTokens(f.description), 0); }

  function notify() { try { if (typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.emit('memory:changed', {}); } catch (_) {} }

  async function _tombstone(f) {
    const src = DIR + '/' + f.file;
    _restored.delete(f.file);
    try { await opfs.write(PRUNED + '/' + f.file, await opfs.read(src)); } catch (_) {}   // recovery copy (syncs; on-demand on other devices)
    try { await opfs.remove(src); } catch (_) {}
    // Propagate the delete to the cloud — opfs.remove is OPFS-only, so without this
    // the file stays in the cloud and re-downloads on the next sync (prunes and
    // >>> forget would silently un-delete). file:deleted → onFileDeleted → del().
    try { if (typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.emit('file:deleted', src); } catch (_) {}
  }

  // ---- injection ------------------------------------------------------------
  // Char budget for Tier-2 promoted bodies (~5K tokens). Beyond this, active-project
  // memories that don't fit drop to the index and the cluster is flagged to consolidate.
  const TIER2_BUDGET = 20000;
  const _INSTRUCTION = "Durable facts you've saved with the remember tool. Treat them as true unless the current conversation contradicts them. Each fact shows the date it was last verified (verified YYYY-MM-DD) — judge staleness yourself against today's date; when a tool observation CONFIRMS an aging fact, re-save it (same name) to bump the date; when one CONTRADICTS it, update or forget it. As soon as you learn something durable and non-derivable — a user preference, standing feedback on how to work, or lasting project context — SAVE IT with remember right then. Memories for your CURRENT work are shown in full below; the rest are listed in the index by name — call recall(\"keywords\") to pull any of them in full. [[name]] links a related fact.";
  function _badge(f, now) {
    const ref = Date.parse(f.last_verified || f.created || '');
    if (!Number.isFinite(ref)) return ' · unverified';
    // An absolute date, never "N days ago" / "today": this text is frozen into the
    // system prompt for the whole conversation (prompt-cache stability), so a relative
    // age would be wrong by the next day and an absolute one never is.
    return ' · verified ' + new Date(ref).toISOString().slice(0, 10);
  }
  // ctx (optional): { message: <latest user text>, paths: [recent file paths] } — drives
  // which project's memories are promoted to full this turn. Absent ctx (cold) = index only.
  // MEMORY.md written by the memory doctor (memory-doctor.js): the always-loaded core of working
  // practices plus one index line per project page. Once it carries the doctor's mark it is the
  // memory injected; pages and notes are opened on demand. A note that neither MEMORY.md nor a
  // page links yet (saved since the doctor's last run) starts the doctor in the background, so
  // it lands in Always or on its page: every earlier answer is cached, so that costs only the
  // new note's few model calls. At most once per 10 minutes per tab; one doctor at a time.
  const MEMORY_PATH = DIR + '/MEMORY.md';
  const _DOCTOR_MARK_RE = /^﻿?<!-- sandpie memory \(memory doctor\)/;
  const _MEMORY_INSTRUCTION = "Your memory about this user, sorted by the memory doctor. \"Always\" lines apply in every conversation; follow them unless the current conversation contradicts them. \"Pages\" lists one wiki page per project: when you work on one of those projects, first read its page with recall(\"page-<project>\"), then the notes it links that matter for the task with recall(\"<name>\") ([[name]] is the note sandpie/memory/<name>.md). As soon as you learn something durable and non-derivable, SAVE IT with remember right then.";
  async function readMemoryMd() {
    if (typeof opfs === 'undefined') return '';
    try { const t = await _cachedText('MEMORY.md'); if (t != null) return t; } catch (_) {}
    try { return await opfs.read(MEMORY_PATH); } catch (_) {}
    try { if (opfs.hydrate && await opfs.hydrate(MEMORY_PATH)) return await opfs.read(MEMORY_PATH); } catch (_) {}
    return '';
  }
  // The doctor runs for everyone, by itself: whenever there are notes it has not filed yet (all of
  // them before its first run), at most every 10 minutes per tab. autoStart skips it while a run is
  // going anywhere or for 6 hours after a failed one.
  let _doctorKickAt = 0;
  function _kickDoctor() {
    const D = window.SandpieMemoryDoctor;
    if (!D || !(D.autoStart || D.start) || (D.status && D.status().running) || Date.now() - _doctorKickAt < 10 * 60 * 1000) return;
    _doctorKickAt = Date.now();
    setTimeout(() => { try { (D.autoStart || D.start)(); } catch (_) {} }, 0);
  }
  async function systemBlock(ctx) {
    await migrateUserMd();
    const memText = await readMemoryMd();
    if (_DOCTOR_MARK_RE.test(memText)) {
      const body = memText.replace(/^[^\n]*\n/, '').replace(/^# Memory[ \t]*\r?\n/, '').trim();
      const lines = ['', '', '# Memory', _MEMORY_INSTRUCTION, '', body];
      try {
        const linked = new Set([...memText.matchAll(/\[\[([^\]|#]+)/g)].map((m) => m[1].trim()));
        const cached = await _cachedFiles();
        const pages = [];
        if (cached) { for (const [n, e] of cached) if (/^page-.*\.md$/.test(n)) pages.push(e.t); }
        else for (const e of await opfs.listDir(DIR)) {
          if (e.kind !== 'file' || !/^page-.*\.md$/.test(e.name)) continue;
          try { pages.push(await opfs.read(DIR + '/' + e.name)); } catch (_) {}
        }
        for (const t of pages) for (const m of String(t).matchAll(/\[\[([^\]|#]+)/g)) linked.add(m[1].trim());
        const unsorted = (await list()).filter((f) => !linked.has(f.file.replace(/\.md$/, '')));
        // unsorted notes, or a store sorted under an older doctor (its rules changed): sort again
        const Dr = window.SandpieMemoryDoctor;
        if (unsorted.length || (Dr && Dr.outdated && await Dr.outdated())) _kickDoctor();
      } catch (_) {}
      return lines.join('\n');
    }
    const facts = await list();
    if (facts.length) _kickDoctor();   // notes the doctor has never sorted: its first run
    const lines = ['', '', '# Memory', _INSTRUCTION];
    if (!facts.length) {
      lines.push('', '_(No memories saved yet. Save the first durable, non-derivable fact you learn this session.)_');
      return lines.join('\n');
    }
    const now = Date.now();
    const full = f => `\n## ${f.description} _(${f.type}${_badge(f, now)})_\n${f.body}`;
    // Legacy path (flag off): inject every body in full, as before.
    if (localStorage.getItem('sandpie-memory-tiered') === '0') {
      for (const f of facts) lines.push('', `## ${f.description} _(${f.type}${_badge(f, now)})_`, f.body);
      return lines.join('\n');
    }
    // TIERED. Tier 0: user/feedback always full (identity + how-to-work).
    const cl = _clusterFacts(facts);
    const always = [], contextual = [];
    facts.forEach((f, i) => { (f.type === 'user' || f.type === 'feedback') ? always.push(f) : contextual.push({ f, i }); });
    if (always.length) { lines.push('', '## Standing — always applies'); for (const f of always) lines.push(full(f)); }
    // Tier 2: promote contextual memories whose project is active this turn, newest first, until budget.
    const active = _activeProjects(facts, cl, ctx);
    const activeFacts = contextual.filter(x => active.has(cl.projectOf[x.i]))
      .sort((a, b) => (Date.parse(b.f.last_verified || b.f.created || 0) || 0) - (Date.parse(a.f.last_verified || a.f.created || 0) || 0));
    const promoted = new Set(); let used = 0, overflow = 0;
    const promotedLines = [];
    for (const x of activeFacts) { const t = full(x.f); if (used + t.length <= TIER2_BUDGET) { promotedLines.push(t); promoted.add(x.i); used += t.length; } else overflow++; }
    if (promotedLines.length) { lines.push('', `## Active project${active.size > 1 ? 's' : ''}: ${[...active].join(', ')}`); for (const t of promotedLines) lines.push(t); }
    // Tier 1: everything else as a 1-line index, grouped by project.
    const idx = contextual.filter(x => !promoted.has(x.i));
    if (idx.length) {
      lines.push('', '## Index — other memories (recall("keywords") to load in full)');
      const byProj = {};
      for (const x of idx) { const p = cl.projectOf[x.i] || 'misc'; (byProj[p] = byProj[p] || []).push(x.f); }
      for (const p of Object.keys(byProj).sort()) { lines.push('', `### ${p}`); for (const f of byProj[p]) lines.push(`- ${f.name}: ${f.description}`); }
      if (overflow) lines.push('', `_(+${overflow} active-project memories over budget — recall() to load; consider consolidating this project)_`);
    }
    return lines.join('\n');
  }

  // ---- deterministic consolidation (supersede near-duplicates) --------------
  // NO LLM rewrite (the model can't be trusted to prune memory automatically).
  // Reduction is by SUPERSESSION: within one project, if two memories are near-identical
  // (Jaccard token overlap), the older is archived to .pruned/ (recoverable). The AUTO
  // threshold is deliberately HIGH — a dry-run over the real store showed lower thresholds
  // archive DISTINCT facts (similarity ≠ supersession). Pairs in the mid band are only
  // REPORTED as candidates, never auto-archived. user/feedback are never superseded.
  const AUTO_TH = 0.65;   // >= this → auto-archive the older (zero false positives measured)
  const CAND_TH = 0.4;    // [CAND_TH, AUTO_TH) → surface as a review candidate only
  const LAST_KEY = 'sandpie-memory-consolidate-ts';
  const _MEM_STOP = new Set('the a an of to in on for and or is are was be it this that with at by from as into not no you your can will has have not are'.split(' '));
  function _memTokens(f) { return new Set((`${f.name} ${f.description} ${f.body}`.toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) || []).filter(w => !_MEM_STOP.has(w))); }
  function _jaccard(a, b) { let inter = 0; for (const x of a) if (b.has(x)) inter++; const uni = a.size + b.size - inter; return uni ? inter / uni : 0; }
  let _lastReport = null;

  // Run the deterministic pass. opts.dryRun => detect only, archive nothing.
  async function consolidate(facts, opts) {
    opts = opts || {};
    facts = facts || await list();
    if (facts.length < 2) return { ok: false, reason: 'nothing to consolidate', archived: [], candidates: [] };
    const cl = _clusterFacts(facts);
    const proj = cl.projectOf;
    const tok = facts.map(_memTokens);
    const dateOf = f => Date.parse(f.last_verified || f.created || '') || 0;
    const archived = [], candidates = [], gone = new Set();
    // (1) EXPLICIT supersession the model declared via remember(supersedes: [...]).
    // Any confidence — the model understood the semantics; we just execute it.
    for (let i = 0; i < facts.length; i++) {
      if (!facts[i].supersedes) continue;
      for (const on of String(facts[i].supersedes).split(',').map(s => s.trim()).filter(Boolean)) {
        const oi = facts.findIndex((x, k) => k !== i && !gone.has(k) && x.name === on);
        if (oi < 0) continue;
        archived.push({ name: facts[oi].name, by: facts[i].name, sim: 'explicit' });
        gone.add(oi);
        if (!opts.dryRun) { try { await _tombstone(facts[oi]); } catch (_) {} }
      }
    }
    // (2) AUTOMATIC supersession of near-identical same-project pairs.
    const pairs = [];
    for (let i = 0; i < facts.length; i++) for (let j = i + 1; j < facts.length; j++) {
      if (gone.has(i) || gone.has(j)) continue;
      if (!proj[i] || proj[i] !== proj[j]) continue;                       // same project only
      if (/^(user|feedback)$/.test(facts[i].type) || /^(user|feedback)$/.test(facts[j].type)) continue;
      const s = _jaccard(tok[i], tok[j]);
      if (s >= CAND_TH) pairs.push({ i, j, s });
    }
    pairs.sort((a, b) => b.s - a.s);
    for (const p of pairs) {
      if (gone.has(p.i) || gone.has(p.j)) continue;
      const older = dateOf(facts[p.i]) <= dateOf(facts[p.j]) ? p.i : p.j;
      const newer = older === p.i ? p.j : p.i;
      if (p.s >= AUTO_TH) {
        archived.push({ name: facts[older].name, by: facts[newer].name, sim: +p.s.toFixed(2) });
        gone.add(older);
        if (!opts.dryRun) { try { await _tombstone(facts[older]); } catch (_) {} }
      } else {
        candidates.push({ older: facts[older].name, newer: facts[newer].name, sim: +p.s.toFixed(2) });
      }
    }
    if (archived.length && !opts.dryRun) notify();
    _lastReport = { at: Date.now(), archived, candidates, before: facts.length, after: facts.length - archived.length };
    return { ok: true, ...(_lastReport) };
  }

  // Restore an auto-archived memory from .pruned/ back into the live store.
  async function restore(name) {
    const slug = _slug(name);
    const src = PRUNED + '/' + slug + '.md';
    const text = await _readPruned(slug + '.md');
    if (text == null) return { ok: false, reason: 'no archived memory "' + slug + '"' };
    const dst = DIR + '/' + slug + '.md';
    _restored.add(slug + '.md');
    await opfs.write(dst, text);
    try { await opfs.remove(src); } catch (_) {}
    // Delete the archived copy in the cloud too (opfs.remove is local-only): the
    // copy is on-demand, so a leftover cloud file would keep listing as archived.
    try { if (typeof Sandpie !== 'undefined' && Sandpie.events) { Sandpie.events.emit('file:deleted', src); Sandpie.events.emit('file:changed', dst); } } catch (_) {}
    notify();
    return { ok: true, name: slug };
  }

  // EVENT-DRIVEN: consolidation runs a few seconds after a memory is WRITTEN — the
  // only moment a new near-duplicate / supersession can appear — coalescing bursts.
  // No clock, no per-turn cost. A run that archives something re-emits memory:changed,
  // which schedules one more pass that finds nothing new and stops (self-terminating).
  let _consTimer = null, _consolidating = false;
  function scheduleConsolidate() {
    clearTimeout(_consTimer);
    _consTimer = setTimeout(runAutoConsolidate, 4000);
  }
  async function runAutoConsolidate() {
    if (_consolidating) return;
    _consolidating = true;
    try { const r = await consolidate(); if (r.archived && r.archived.length) console.log('[sandpie memory] auto-superseded:', r.archived); }
    catch (e) { console.warn('[sandpie] consolidate failed', e); }
    finally { _consolidating = false; }
  }
  // Subscribe once to every memory-write signal (save/forget/restore/consolidate emit
  // memory:changed via notify(); the harvester's save() emits file:changed; a worker
  // remember() surfaces as memory:changed via the conversations.js relay).
  function _wireAutoConsolidate() {
    if (typeof Sandpie === 'undefined' || !Sandpie.events) return;
    Sandpie.events.on('memory:changed', scheduleConsolidate);
    Sandpie.events.on('file:changed', (p) => { if (typeof p === 'string' && /(^|\/)sandpie\/memory\/[^/]+\.md$/.test(p) && !p.includes('/.pruned/')) scheduleConsolidate(); });
  }
  // ---- commands -------------------------------------------------------------
  function registerCommands() {
    if (typeof SandpieCommands === 'undefined') return;
    SandpieCommands.register({
      name: 'memory', module: 'core',
      help: 'List memories; "show <name>", "consolidate" (supersede near-dupes), "restore <name>"',
      usage: '>>> memory [show <name> | consolidate | restore <name>]',
      async run(text, parts) {
        if (parts[1] === 'consolidate' || parts[1] === 'cluster' || parts[1] === 'dedup') {
          const dry = parts[2] === 'dry' || parts[2] === '--dry';
          const r = await consolidate(null, { dryRun: dry });
          if (!r.ok) return 'Consolidate: ' + (r.reason || 'failed') + '.';
          const a = (r.archived || []).map(x => `  • ${x.name} → superseded by ${x.by} (${x.sim})`).join('\n');
          const c = (r.candidates || []).map(x => `  • ${x.older} ~ ${x.newer} (${x.sim})`).join('\n');
          return `${dry ? 'DRY RUN — ' : ''}${r.before}→${r.after} memories.\n`
            + (a ? `Archived (recoverable via >>> memory restore <name>):\n${a}\n` : 'Nothing auto-archived.\n')
            + (c ? `Review candidates (not archived; supersede manually if right):\n${c}` : 'No review candidates.');
        }
        if (parts[1] === 'restore') { const r = await restore(parts[2] || ''); return r.ok ? `Restored "${r.name}".` : (r.reason || 'restore failed') + '.'; }
        if (parts[1] === 'show') { const f = (await list()).find(x => x.name === parts[2]); return f ? f.body : 'No memory named "' + (parts[2] || '') + '".'; }
        // Default: DIAGNOSE + simulate the real system-prompt injection, so what you
        // see here is exactly what the model gets (systemBlock) — and when it's empty
        // you can tell WHY (no local files / parse failure).
        let entries = null;                       // null = folder not present locally
        try { if (typeof opfs !== 'undefined') entries = await opfs.listDir(DIR); } catch (_) { entries = null; }
        const mdFiles = Array.isArray(entries) ? entries.filter(e => e.kind === 'file' && e.name.endsWith('.md') && e.name !== 'MEMORY.md' && !e.name.endsWith('.lessons.md')) : [];
        const facts = await list();
        const used = _usedTokens(facts);
        const header =
          `Memory  ·  dir "${DIR}": ` +
          (entries === null ? 'not present locally' : `${mdFiles.length} fact file(s)`) +
          `  ·  ${facts.length} parsed  ·  ~${used} tokens`;
        const block = await systemBlock();        // the ACTUAL injected text
        let injected;
        if (!facts.length) injected = entries === null
          ? `\n\n(nothing injected — "${DIR}" has no local files. If ${Sandpie.cloudName()} is connected they re-download on sync; otherwise none saved yet.)`
          : '\n\n(nothing injected — files present but none parsed as facts)';
        else injected = '\n\n──────── injected into system prompt ────────' + block;
        // Legacy *.lessons.md leftovers (inert since the harvester was
        // eliminated 2026-08-07 — safe to delete) are surfaced as inert.
        let aux = '';
        if (Array.isArray(entries)) {
          for (const e of entries) {
            if (e.kind !== 'file') continue;
            try {
              if (e.name.endsWith('.lessons.md')) {
                aux += `\n\n(${e.name}: legacy lessons file — NO LONGER injected; safe to delete)`;
              }
            } catch (_) {}
          }
        }
        return header + injected + aux;
      },
    });
    SandpieCommands.register({
      name: 'forget', module: 'core',
      help: 'Delete a remembered fact by name',
      usage: '>>> forget <name>',
      async run(text, parts) {
        const name = parts[1];
        if (!name) return 'Usage: >>> forget <name> — see names with >>> memory.';
        const f = (await list()).find(x => x.name === name);
        if (!f) return 'No memory named "' + name + '".';
        const ask = (window.SandpieLanguage && SandpieLanguage.t) ? SandpieLanguage.t('Delete memory "{name}"?', { name }) : 'Delete memory "' + name + '"?';
        if (typeof confirm === 'function' && !confirm(ask)) return '(cancelled)';
        await _tombstone(f); notify();
        return 'Forgot "' + name + '".';
      },
    });
  }

  // ---- archived (.pruned/) ---------------------------------------------------
  // The archived copies are ON-DEMAND in sync (not exempt like the live store):
  // a device may hold none of them locally. Names come from the local folder plus
  // the cloud index (no download); a copy's bytes are fetched only when read.
  // Copies restored this session: their cloud delete is async, so the cloud index
  // may still list them for a while. Never list or re-fetch those (a re-fetch would
  // leave a stray local copy behind once the cloud delete lands).
  const _restored = new Set();
  async function listArchivedNames() {
    const names = new Set();
    if (typeof opfs !== 'undefined') {
      try { for (const e of await opfs.listDir(PRUNED)) if (e.kind === 'file' && e.name.endsWith('.md')) names.add(e.name); } catch (_) {}
    }
    try {
      const sp = (typeof Sandpie !== 'undefined' && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
      let idx = null;
      if (sp && sp.lsDir) idx = await sp.lsDir(PRUNED, { recursive: false });   // throws on failure: no index fallback
      if (idx) {
        const pre = PRUNED + '/';
        for (const rel of Object.keys(idx)) {
          if (!rel.startsWith(pre) || !idx[rel] || idx[rel].kind !== 'file') continue;
          const n = rel.slice(pre.length);
          if (n && !n.includes('/') && n.endsWith('.md')) names.add(n);
        }
      }
    } catch (_) {}
    return [...names].filter(n => !_restored.has(n)).sort();
  }
  // One archived copy's text: local if present, else fetched from the cloud. null = gone.
  async function _readPruned(file) {
    if (typeof opfs === 'undefined') return null;
    const p = PRUNED + '/' + file;
    if (_restored.has(file)) return null;
    try { return await opfs.read(p); } catch (_) {}
    try { if (opfs.hydrate && await opfs.hydrate(p)) return await opfs.read(p); } catch (_) {}
    return null;
  }
  // Full parse of every archived copy — fetches the cloud-only ones. Only call
  // only when archived memory copies are explicitly requested.
  async function listArchived() {
    const out = [];
    for (const file of await listArchivedNames()) {
      const text = await _readPruned(file);
      if (text != null) { try { out.push(_parse(text, file)); } catch (_) {} }
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }
  // Delete a live memory by name (tombstone → .pruned/, cloud delete propagated).
  async function forget(name) {
    const f = (await list()).find(x => x.name === name);
    if (!f) return { ok: false, reason: 'no memory named "' + name + '"' };
    await _tombstone(f); notify();
    return { ok: true, name };
  }

  function init() {
    registerCommands();
    _wireAutoConsolidate();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  return { list, listArchived, listArchivedNames, forget, systemBlock, consolidate, restore, notify, init, migrateUserMd, recallFor, _cacheInfo: () => ({ from: _cache.from || "", files: _cache.files ? _cache.files.size : null, checkedAt: _cache.checkedAt, checking: !!_cache.checking }) };
})();
window.SandpieMemory = SandpieMemory;

