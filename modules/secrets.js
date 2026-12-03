// sandpie /modules/secrets.js — SandpieSecrets: the user's secrets vault (page side).
//
// Design: docs/plans/projects-memory-secrets.md, section 3. In short:
//   - A secret's value never reaches the model. Wherever one appears it becomes a
//     placeholder {{secret:NAME}} (modules/secrets-scan.js names and finds them).
//   - The model USES a secret by writing the placeholder into shell / run_python /
//     run_walios; the tools worker swaps the value in at run time and scrubs it out
//     of every tool result (modules/secrets-worker.js).
//   - Records live in sandpie/secrets/vault/<NAME>.json, one file each, AES-GCM
//     encrypted with a per-user key from sandpie-server (GET /api/vault/key), so the
//     Dropbox copy alone is useless. The key is cached in IndexedDB as a
//     non-extractable CryptoKey for offline use. Only names, kinds and where a secret
//     was found are in the clear.
//   - Secrets found in a file are recorded with that file's location and the file is
//     left alone: nothing is moved or edited (a token in a PC Downloads folder stays
//     there). The vault keeps an encrypted copy of the value so it can be scrubbed
//     and used everywhere.
//
// Where values are caught (all deterministic, see secrets-scan.js):
//   redactOutgoing  — a message the user sends (conversations.js sendSingle), before
//                     it is shown, stored or sent.
//   redactForModel  — everything that goes to the model each turn (the system prompt,
//                     the history, inlined attachments), so an old message or a memory
//                     note holding a value is never sent again.
//   the worker      — every tool result.
//
// CLASSIC script, after secrets-scan.js, settings.js, opfs.js and dropbox.js.
const SandpieSecrets = (() => {
  'use strict';
  const SCAN = window.SandpieSecretScan;
  const DIR = 'sandpie/secrets/vault';
  const IGNORE_FILE = DIR + '/ignored.json';
  const IMPORT_FILE = DIR + '/imported.json';
  const IMPORT_FROM = ['.tokens', 'sandpie/secrets'];   // where secrets were kept before the vault
  const REC_RE = /^[A-Z0-9_]{2,80}\.json$/;

  const recs = new Map();     // name → { meta…, value|null, _locked? }
  let ignore = new Set();      // fingerprints marked "not a secret"
  let key = null;              // CryptoKey (AES-GCM), or null
  let keyState = 'loading';    // 'loading' | 'ready' | 'unavailable'
  let ver = 0;                 // bumps on every change (drops the redaction cache)
  let ready = null;            // Promise: first load done
  let _chain = Promise.resolve();   // serialises record writes
  const pending = new Map();   // name → record waiting for a key to be saved

  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const enc = new TextEncoder(), dec = new TextDecoder();
  const emit = (n, d) => { try { Sandpie.events.emit(n, d || {}); } catch (_) {} };
  function deviceId() {
    let id = null;
    try { id = localStorage.getItem('sandpie-device-id'); } catch (_) {}
    if (!id) { id = 'd' + Math.random().toString(36).slice(2, 10); try { localStorage.setItem('sandpie-device-id', id); } catch (_) {} }
    return id;
  }
  // This computer under its current id or an older one (folders.js isMine).
  function isMyDevice(id) { try { if (window.SandpieFolders && SandpieFolders.isMine) return SandpieFolders.isMine(id); } catch (_) {} return id === deviceId(); }
  function owner() { try { const u = window.SandpieAccount && SandpieAccount.current(); return (u && (u.email || u.sub)) ? String(u.email || u.sub).toLowerCase() : ''; } catch (_) { return ''; } }

  // ---- the key -------------------------------------------------------------------
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('sandpie-secrets', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('keys');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function idbDo(mode, fn) {
    const db = await idb();
    try {
      return await new Promise((res, rej) => {
        const tx = db.transaction('keys', mode); const req = fn(tx.objectStore('keys'));
        tx.oncomplete = () => res(req && req.result); tx.onerror = () => rej(tx.error);
      });
    } finally { db.close(); }
  }
  async function loadKey() {
    // The server is the source of truth (it knows who is signed in); IndexedDB is the
    // offline copy, used only for the same account.
    try {
      const r = await fetch(new URL('/api/vault/key', location.href).href, { credentials: 'same-origin', cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        const k = await crypto.subtle.importKey('raw', unb64(j.key), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
        try { await idbDo('readwrite', (s) => s.put({ key: k, owner: owner(), at: Date.now() }, 'vault')); } catch (_) {}
        return k;
      }
    } catch (_) {}
    try {
      const c = await idbDo('readonly', (s) => s.get('vault'));
      const me = owner();
      if (c && c.key && (!me || !c.owner || c.owner === me)) return c.key;
    } catch (_) {}
    return null;
  }
  // The value AND its fingerprint are sealed: a plain SHA-256 of a short password in
  // the Dropbox copy would let anyone holding it guess the password offline.
  async function seal(name, value, fingerprint) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(name) }, key, enc.encode(JSON.stringify({ value, fingerprint: fingerprint || '' }))));
    return { iv: b64(iv), ct: b64(ct) };
  }
  async function open(rec) {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(rec.iv), additionalData: enc.encode(rec.name) }, key, unb64(rec.ct));
    const o = JSON.parse(dec.decode(pt));
    return { value: o.value, fingerprint: o.fingerprint || (o.value != null ? await SCAN.fingerprint(o.value) : '') };
  }
  async function decode(r) {
    let value = null, fingerprint = '';
    if (key) { try { const o = await open(r); value = o.value; fingerprint = o.fingerprint; } catch (_) { value = null; } }
    const out = Object.assign({}, r, { value, fingerprint, _locked: value == null });
    return out;
  }

  // ---- files ---------------------------------------------------------------------
  async function readText(path) {
    try { return await opfs.read(path); } catch (_) {}
    try { if (opfs.hydrate && await opfs.hydrate(path)) return await opfs.read(path); } catch (_) {}
    return null;
  }
  async function cloudNames(prefix, recursive) {
    const out = [];
    if (prefix === DIR) return out;   // the vault is always local (synced like memory)
    try {
      const sp = Sandpie.syncProvider && Sandpie.syncProvider();
      if (!sp || !sp.lsDir) return out;
      const idx2 = await sp.lsDir(prefix, { recursive: !!recursive });
      if (idx2) for (const rel of Object.keys(idx2)) if (rel.startsWith(prefix + '/') && idx2[rel] && idx2[rel].kind === 'file') out.push(rel);
    } catch (_) {}
    return out;
  }
  async function listFiles(prefix, recursive) {
    const out = new Set();
    const walk = async (dir) => {
      let es = []; try { es = await opfs.listDir(dir); } catch (_) { return; }
      for (const e of es) {
        const p = dir + '/' + e.name;
        if (e.kind === 'file') out.add(p); else if (recursive) await walk(p);
      }
    };
    await walk(prefix);
    for (const p of (await cloudNames(prefix, recursive))) if (recursive || !p.slice(prefix.length + 1).includes('/')) out.add(p);
    return [...out];
  }

  // ---- load ----------------------------------------------------------------------
  async function load() {
    key = await loadKey();
    keyState = key ? 'ready' : 'unavailable';
    const files = (await listFiles(DIR, false)).filter(p => REC_RE.test(p.split('/').pop()));
    for (const p of files) {
      const t = await readText(p); if (!t) continue;
      let r; try { r = JSON.parse(t); } catch (_) { continue; }
      if (!r || !r.name || !r.ct) continue;
      recs.set(r.name, await decode(r));
    }
    try { const t = await readText(IGNORE_FILE); const j = t ? JSON.parse(t) : null; ignore = new Set((j && j.fingerprints) || []); } catch (_) {}
    for (const [n, r] of pending) { if (!recs.has(n)) recs.set(n, r); }
    if (key && pending.size) { const p = [...pending.values()]; pending.clear(); for (const r of p) await save(r); }
    ver++;
    push();
    emit('secrets:changed');
    if (key) afterUnlock();
    else scheduleUnlock();
  }
  // No key yet (offline on a device that never had one, or the server was down): keep
  // trying, then decrypt what's on disk and save what was caught in the meantime.
  let _unlockT = null;
  async function tryUnlock() {
    clearTimeout(_unlockT); _unlockT = null;
    if (key) return true;
    const k = await loadKey();
    if (!k) { scheduleUnlock(); return false; }
    key = k; keyState = 'ready';
    for (const [n, r] of [...recs]) if (r._locked && r.ct) recs.set(n, await decode(r));
    const p = [...pending.values()]; pending.clear();
    for (const r of p) await save(r);
    ver++; push(); emit('secrets:changed');
    afterUnlock();
    return true;
  }
  // Once the vault is readable: import + move the old token folders, then (when the app
  // has settled) clean stored history and ask the server to clean its transcripts.
  function afterUnlock() {
    (async () => {
      try { await purgeLapsed(); } catch (e) { console.warn('[secrets] purge failed:', e && e.message); }
      try { await importOld(); } catch (e) { console.warn('[secrets] import failed:', e && e.message); }
      try { await moveTokens(); } catch (e) { console.warn('[secrets] .tokens move failed:', e && e.message); }
      try { await sshSync(); emit('secrets:changed'); } catch (e) { console.warn('[secrets] ~/.ssh sync failed:', e && e.message); }
    })();
    setTimeout(() => { sweepHistory().catch((e) => console.warn('[secrets] history sweep failed:', e && e.message)); serverScrub().catch(() => {}); }, 15000);
  }
  // A new value may also sit in older conversations and in the server's transcripts.
  // The sweep runs at the end of the next turn (generation:complete), not mid-turn:
  // what reaches the model is already guarded per round (redactForModel) and per tool
  // result (worker). With no turn coming it still runs, after a quiet minute.
  let _sweepWanted = false, _sweepT = null;
  function requestSweep() {
    _sweepWanted = true;
    clearTimeout(_sweepT); _sweepT = setTimeout(runWantedSweep, 60000);
  }
  function runWantedSweep() {
    clearTimeout(_sweepT); _sweepT = null;
    if (!_sweepWanted) return;
    try { if (Sandpie.isGenerating()) return; } catch (_) {}   // generation:complete runs it
    _sweepWanted = false;
    sweepHistory().catch((e) => console.warn('[secrets] history sweep failed:', e && e.message));
    serverScrub().catch(() => {});
  }
  let _onlineHooked = false;
  function scheduleUnlock() {
    if (_unlockT || key) return;
    _unlockT = setTimeout(() => { tryUnlock().catch(() => {}); }, 60000);
    if (!_onlineHooked) { _onlineHooked = true; try { window.addEventListener('online', () => { if (!key) tryUnlock().catch(() => {}); }); } catch (_) {} }
  }


  function save(rec) {
    _chain = _chain.then(async () => {
      if (!key) { pending.set(rec.name, rec); return; }
      if (rec.value == null) return;   // a locked record (other key): never overwrite it
      const { value, _locked, fingerprint, ...meta } = rec;
      const sealed = await seal(rec.name, value, fingerprint);
      const out = Object.assign({ v: 1 }, meta, sealed, { updated: Date.now() });
      await opfs.write(DIR + '/' + rec.name + '.json', JSON.stringify(out, null, 1));
      Object.assign(rec, sealed, { updated: out.updated });   // reloadFromDisk sees our own write as current
    }).catch((e) => console.warn('[secrets] save failed:', rec.name, e && e.message));
    return _chain;
  }
  function saveIgnore() {
    _chain = _chain.then(() => opfs.write(IGNORE_FILE, JSON.stringify({ v: 1, fingerprints: [...ignore] }, null, 1))).catch(() => {});
    return _chain;
  }

  // ---- registering ---------------------------------------------------------------
  // items: [{ name, kind?, value?, fingerprint?, hosts?, key?, source? }] — new finds
  // carry a value; an item without one only adds a place the secret was seen.
  function register(items) {
    let changed = false, fresh = false;
    for (const it of items || []) {
      if (!it || !it.name || !/^[A-Z0-9_]{2,80}$/.test(it.name)) continue;
      const src = it.source ? Object.assign({}, it.source) : null;
      if (src && src.loc && String(src.loc).startsWith('pc:')) { src.device = deviceId(); src.deviceName = deviceLabel(); }
      let r = recs.get(it.name);
      if (it.remove) { if (r) remove(it.name); continue; }   // secrets({action:'delete'})
      if (r && it.status && !it.value && !src) {           // the worker saw it accepted / rejected
        if (r.status !== it.status && !(it.status === 'ok' && !r.status)) { r.status = it.status === 'ok' ? '' : it.status; r.statusAt = Date.now(); if (!r._locked) save(r); changed = true; }
        continue;
      }
      if (r && it.dropLoc) {                                 // secrets({action:'strip'}): no longer in that file
        const before = (r.sources || []).length;
        r.sources = (r.sources || []).filter(x => x.loc !== it.dropLoc);
        if (r.sources.length !== before) { if (!r._locked) save(r); changed = true; }
        continue;
      }
      if (!r) {
        if (!it.value) continue;
        if (/\{\{(?:secret|redacted):/.test(String(it.value))) continue;   // a placeholder is never a value (see ALIAS_RE)
        if (SCAN.notASecret(it)) continue;                                  // nor a secret's name (see _junk)
        if (it.fingerprint && ignore.has(it.fingerprint)) continue;
        r = { name: it.name, kind: it.kind || 'secret', hosts: it.hosts || [], fingerprint: it.fingerprint || '', created: Date.now(), sources: [], value: it.value };
        if (it.key) r.key = it.key;
        if (r.kind === 'jwt') { const exp = SCAN.jwtExpiry(it.value); if (exp) r.expires = exp; }
        const lapse = SCAN.lapsesAt(r);
        if (lapse && lapse <= Date.now()) continue;   // an already-expired session token: redacted in the text, not kept
        recs.set(r.name, r);
        if (src) r.sources.push(src);
        save(r); changed = true; fresh = true;
        continue;
      }
      if (src && !(r.sources || []).some(s => s.via === src.via && (s.loc || '') === (src.loc || '') && (src.loc || s.conv === src.conv))) {
        r.sources = (r.sources || []).concat([src]).slice(-20);
        if (!r._locked) save(r);
        changed = true;
      }
    }
    if (changed) { ver++; push(); emit('secrets:changed'); }
    // A new value may also sit in older conversations and in the server's transcripts.
    if (fresh) requestSweep();
  }
  function statusOf(r) { if (r.expires && Date.now() > r.expires) return 'expired'; return r.status || ''; }
  function deviceLabel() {
    try { const i = window.SandpieDesktop && SandpieDesktop.available() && SandpieDesktop.info(); if (i && i.hostname) return String(i.hostname); } catch (_) {}
    return 'this device';
  }
  // Rebuilt only when the vault changes: SCAN caches each value's encodings (_variants,
  // _mlre) on these objects, and recomputing them per string made a history sweep cost
  // ~50s of main thread with ~90 secrets. valSig changes only when values/ignore do
  // (not on a new sighting or status), so the scrub cache survives those.
  let _known = null, _knownVer = -1, valSig = '', _aliases = new Map(), _junk = new Map();
  function known() {
    if (_knownVer !== ver) {
      _aliases = new Map(); _junk = new Map();
      for (const r of recs.values()) {
        if (isAliasRec(r)) { const root = resolveAlias(r.name); _aliases.set(r.name, root ? root.name : null); }
        else if (r.junk || SCAN.notASecret(r) || unkeptGuess(r)) _junk.set(r.name, String(r.value));
      }
      _known = [...recs.values()].filter(r => r.value != null && !_aliases.has(r.name) && !_junk.has(r.name) && !String(r.value).includes('{{redacted:'))
        .map(r => ({ name: r.name, value: r.value, fingerprint: r.fingerprint }));
      _knownVer = ver;
      valSig = _known.map(k => k.name + ':' + k.fingerprint).sort().join(',') + '|' + [...ignore].sort().join(',');
    }
    return _known;
  }
  // Aliases: before the scanner learned that a placeholder is never a value, a scrubbed
  // `https://user:{{secret:X}}@host` was saved as a new URL password whose value was the
  // placeholder, then wrapped again on every pass (chains of URL_PASSWORD_* records).
  // They stay, so old text holding their names still fills in (with the root's value),
  // but they never redact, are hidden in Settings, and history is rewritten to the root.
  const ALIAS_RE = /^\s*\{\{secret:([A-Z0-9_]{2,80})\}\}\s*$/;
  const isAliasRec = (r) => !!(r && r.value != null && ALIAS_RE.test(String(r.value)));
  function resolveAlias(name) {
    let r = recs.get(name);
    for (let i = 0; r && isAliasRec(r) && i < 500; i++) r = recs.get(ALIAS_RE.exec(String(r.value))[1]);
    return r && !isAliasRec(r) && r.value != null ? r : null;
  }
  // A KEY=VALUE guess an older build saved that today's would only hide (SCAN.process
  // guesses): every place it was seen is code, a log, command output or an old chat —
  // never a paste, an import, secrets add, or a credentials file. Kept: no recorded
  // source (can't tell), or a full source list (the first sightings may have rotated out).
  function unkeptGuess(r) {
    if (!SCAN.GUESS_KINDS.has(r.kind)) return false;
    const src = r.sources || [];
    if (!src.length || src.length >= 20) return false;
    return !src.some(s => {
      if (!s) return false;
      if (s.via === 'paste' || s.via === 'import' || s.via === 'ssh' || s.via === 'materialize' || s.tool === 'secrets') return true;
      const p = String(s.loc || '').replace(/^(?:ws|pc|cloud:(?:home|team)):/, '');
      return !!p && SCAN.isCredFile(p);
    });
  }
  // Junk: records an older scanner saved that are not secrets (SCAN.notASecret, unkeptGuess): a
  // secret's NAME saved as a value (`tokens: GITHUB_TOKEN_855D` → TOKENS_A653), or a
  // public .NET PublicKeyToken. They stay in the vault but never redact, are not sent
  // to the worker, are hidden in Settings, and their placeholders get the text back.
  //
  // {{secret:ALIAS}} → {{secret:ROOT}} (an alias with no root is left as it is);
  // {{secret:JUNK}} → its text; then {{secret:{{secret:X}}}} (a placeholder whose name
  // was itself redacted) → {{secret:X}}.
  const NESTED_RE = /\{\{secret:\{\{secret:([A-Z0-9_]{2,80})\}\}\}\}/g;

  // ---- orphans: placeholders whose record was deleted --------------------------------------
  // Before "Not a secret" kept the record (as junk), it DELETED it: the text that record had
  // replaced (a file path saved as PWD_3E95, say) stayed {{secret:PWD_3E95}} in every chat
  // and touched-files list, with nothing left to fill it in (2026-11-19: ~13.8K such
  // placeholders, opening files from search failed). The cloud keeps the deleted record's
  // revisions: fetch the newest one this key can open, and if it was never a secret (today's
  // rules call it junk, or the user marked it not a secret) bring it back as a junk record —
  // hidden, never redacting — so the history sweep gives the text back. A real secret that
  // was deleted stays deleted, and its placeholders stay.
  const _orphans = new Set();
  const ORPHANS_TRIED = 'sandpie-secrets-orphans-tried';
  function noteOrphans(s) {
    SCAN.PLACEHOLDER_RE.lastIndex = 0;
    for (const n of SCAN.placeholders(s)) if (!recs.has(n) && !pending.has(n)) _orphans.add(n);
  }
  async function recoverOrphans() {
    if (!key || !_orphans.size) return 0;
    let h = null; try { const sp = Sandpie.syncProvider && Sandpie.syncProvider(); h = sp && sp.history; } catch (_) {}
    if (!h || !h.revisions || !h.downloadRev) return 0;
    let tried = {}; try { tried = JSON.parse(localStorage.getItem(ORPHANS_TRIED) || '{}') || {}; } catch (_) {}
    const names = [..._orphans]; _orphans.clear();
    let back = 0;
    for (const name of names) {
      if (recs.has(name) || tried[name] || !/^[A-Z0-9_]{2,80}$/.test(name)) continue;
      const rel = DIR + '/' + name + '.json';
      let revs;
      try { revs = await h.revisions(rel); }
      catch (e) { if (/not_found|path\/not_found|409/i.test(String(e && e.message))) tried[name] = Date.now(); continue; }   // offline: retry next sweep
      tried[name] = Date.now();
      for (const rv of revs || []) {
        let r = null;
        try { r = JSON.parse(new TextDecoder().decode(await h.downloadRev(rel, rv.rev))); } catch (_) { continue; }
        if (!r || r.name !== name || !r.ct) continue;
        const d = await decode(r);
        if (d.value == null) continue;   // sealed with another key
        if (!(d.junk || SCAN.notASecret(d) || unkeptGuess(d) || (d.fingerprint && ignore.has(d.fingerprint)))) break;   // a real secret: stays deleted
        delete d._locked; d.junk = true;
        recs.set(name, d); await save(d); back++;
        break;
      }
    }
    try { localStorage.setItem(ORPHANS_TRIED, JSON.stringify(tried)); } catch (_) {}
    if (back) {
      console.info('[secrets] brought back ' + back + ' deleted non-secret record(s); restoring their text in history');
      ver++; push(); emit('secrets:changed');
      _swept = null; try { localStorage.removeItem(SWEEP_KEY); } catch (_) {}   // files already checked must be read again
      requestSweep();
    }
    return back;
  }
  function collapseAliases(s) {
    known();
    if (!s.includes('{{secret:')) return s;
    noteOrphans(s);
    if (!_aliases.size && !_junk.size) return s;
    let out = s.replace(SCAN.PLACEHOLDER_RE, (m, n) => {
      if (_junk.has(n)) return _junk.get(n);
      const root = _aliases.get(n); return root ? SCAN.placeholder(root) : m;
    });
    for (let i = 0; i < 5 && out.includes('{{secret:{{secret:'); i++) out = out.replace(NESTED_RE, '{{secret:$1}}');
    return out;
  }
  // Long scans hand the main thread back every ~25ms (MessageChannel: not throttled
  // in a background tab the way setTimeout is). Only after 25ms of CONTINUOUS
  // scanning: a new burst (nothing scanned in the last 25ms) starts its own clock.
  // Yielding on a burst's first call made every send wait ~60ms behind the page's
  // rendering for a scan that takes well under 1ms.
  let _lastBreath = 0, _lastWork = 0;
  function breathe() {
    const now = performance.now();
    if (now - _lastWork > 25) _lastBreath = now;
    _lastWork = now;
    if (now - _lastBreath < 25) return null;
    return new Promise((r) => {
      if (window.scheduler && scheduler.yield) { scheduler.yield().then(r); return; }
      const ch = new MessageChannel(); ch.port1.onmessage = () => r(); ch.port2.postMessage(0);
    }).then(() => { _lastBreath = performance.now(); });
  }

  // ---- the worker ------------------------------------------------------------------
  const _attached = new WeakSet();
  function attachWorker(w) {
    if (!w || _attached.has(w)) return;
    _attached.add(w);
    w.addEventListener('message', (e) => {
      const d = e.data;
      if (d && d.type === 'secrets-register') register(d.items);
      if (d && d.type === 'forward-to-page' && d.payload && d.payload.type === 'sw-opfs-changed' && Array.isArray(d.payload.paths)) {
        const ssh = d.payload.paths.map(x => String(x).replace(/^\/+/, '')).filter(x => /^\.ssh\/[^/]+$/.test(x));
        if (ssh.length) { for (const x of ssh) _sshDirty.add(x); clearTimeout(_sshT); _sshT = setTimeout(() => { const ps = [..._sshDirty]; _sshDirty.clear(); sshCapture(ps).catch(() => {}); }, 800); }
      }
      if (d && d.type === 'secrets-ocr-request') {
        redactImageDataUrl(d.dataUrl).then((out) => w.postMessage({ type: 'secrets-ocr-reply', id: d.id, dataUrl: out.dataUrl, names: out.names }),
          () => w.postMessage({ type: 'secrets-ocr-reply', id: d.id, dataUrl: d.dataUrl, names: [] }));
      }
    });
    push(w);
  }
  function push(w) {
    w = w || window._sandpieWorker; if (!w) return;
    const me = deviceId();
    known();
    const secrets = [];
    for (const r of recs.values()) {
      if (r.value == null || _junk.has(r.name)) continue;
      if (_aliases.has(r.name)) {   // fills in as its root, never redacts
        const root = resolveAlias(r.name); if (!root) continue;
        secrets.push({ name: r.name, alias: true, value: root.value, fingerprint: root.fingerprint, kind: root.kind, hosts: root.hosts || [], status: statusOf(root), created: r.created || 0, locs: [] });
        continue;
      }
      secrets.push({
        name: r.name, value: r.value, fingerprint: r.fingerprint, kind: r.kind, hosts: r.hosts || [], status: statusOf(r), created: r.created || 0,
        ephemeral: SCAN.isEphemeral(r.kind),   // fills in and redacts, but secrets({action:'list'}) leaves it out
        // a PC location only means something on that PC
        locs: (r.sources || []).filter(s => s.loc && (!String(s.loc).startsWith('pc:') || s.device === me || isMyDevice(s.device))).map(s => s.loc),
      });
    }
    try { w.postMessage({ type: 'secrets-config', secrets, ignore: [...ignore] }); } catch (_) {}
  }

  // ---- redaction (page side) -------------------------------------------------------
  async function whenReady(ms) { if (!ready) return; await Promise.race([ready, new Promise(r => setTimeout(r, ms || 3000))]); }
  // save: KEY=VALUE guesses are saved too (the user's own message); otherwise only hidden.
  async function redactText(text, source, save) {
    const r = await SCAN.process(collapseAliases(text), known(), { ignore, guesses: save ? 'save' : 'hide' });
    if (r.found.length) register(r.found.map(f => Object.assign({}, f, { source: Object.assign({ at: Date.now() }, source) })));
    return { text: r.text, found: r.found };
  }
  // A message the user is sending: string, or content parts (text parts redacted).
  async function redactOutgoing(content, opts) {
    await whenReady();
    const source = { via: 'paste', conv: (opts && opts.conv) || '' };
    if (typeof content === 'string') return redactText(content, source, true).then(r => ({ content: r.text, found: r.found }));
    if (!Array.isArray(content)) return { content, found: [] };
    const found = []; const out = [];
    for (const p of content) {
      if (p && p.type === 'text' && typeof p.text === 'string') { const r = await redactText(p.text, source, true); found.push(...r.found); out.push(Object.assign({}, p, { text: r.text })); }
      else if (p && p.type === 'image_url' && p.image_url && /^opfs:\/\//.test(p.image_url.url || '')) {
        // A screenshot of a token: OCR it and black out what matches (sandpie's own copy
        // of the attachment is rewritten). Best effort: if OCR can't run, the image goes as is.
        try { const names = await redactImageFile(p.image_url.url.slice(7)); for (const n of names) found.push({ name: n, image: true }); } catch (e) { console.warn('[secrets] image check skipped:', e && e.message); }
        out.push(p);
      }
      else out.push(p);
    }
    return { content: out, found };
  }

  // Everything sent to the model this turn. Cached per string (and per vault version),
  // so a long history costs a full scan once, not every turn.
  const cache = new Map(); let cacheSig = null;
  async function scrub(s, source) {
    if (typeof s !== 'string' || s.length < 6) return s;
    known(); if (cacheSig !== valSig) { cache.clear(); cacheSig = valSig; }
    const hit = cache.get(s); if (hit !== undefined) return hit;
    const b = breathe(); if (b) await b;
    const r = await redactText(s, source);
    known(); if (cacheSig !== valSig) { cache.clear(); cacheSig = valSig; }   // a find registered → values moved
    if (cache.size > 4000) cache.clear();
    cache.set(s, r.text);
    return r.text;
  }
  async function redactForModel(messages, systemPrompt, conv) {
    await whenReady();
    const source = { via: 'history', conv: conv || '' };
    const out = [];
    for (const m of messages || []) {
      if (!m || typeof m !== 'object') { out.push(m); continue; }
      let c = m.content, changed = false;
      if (typeof c === 'string') { const t = await scrub(c, source); if (t !== c) { c = t; changed = true; } }
      else if (Array.isArray(c)) {
        const parts = [];
        for (const p of c) {
          if (p && p.type === 'text' && typeof p.text === 'string') { const t = await scrub(p.text, source); if (t !== p.text) changed = true; parts.push(t === p.text ? p : Object.assign({}, p, { text: t })); }
          else parts.push(p);
        }
        if (changed) c = parts;
      }
      let tcs = m.tool_calls;
      if (Array.isArray(tcs)) {
        let tcChanged = false;
        const next = [];
        for (const tc of tcs) {
          const a = tc && tc.function && tc.function.arguments;
          if (typeof a === 'string') { const t = await scrub(a, source); if (t !== a) { tcChanged = true; next.push(Object.assign({}, tc, { function: Object.assign({}, tc.function, { arguments: t }) })); continue; } }
          next.push(tc);
        }
        if (tcChanged) { tcs = next; changed = true; }
      }
      out.push(changed ? Object.assign({}, m, { content: c }, tcs ? { tool_calls: tcs } : {}) : m);
    }
    const sp = typeof systemPrompt === 'string' ? await scrub(systemPrompt, source) : systemPrompt;
    return { messages: out, systemPrompt: sp };
  }

  // ---- one-time import of where secrets used to be kept -------------------------
  // .tokens/* and sandpie/secrets/* (outside vault/): each file is recorded with its
  // location; the files themselves stay exactly where they are. Once per workspace.
  async function importOld() {
    if (await readText(IMPORT_FILE)) return;
    let n = 0;
    for (const base of IMPORT_FROM) {
      for (const p of await listFiles(base, true)) {
        if (p.startsWith(DIR + '/')) continue;
        const t = await readText(p);
        if (t == null || t.length > 65536 || /\x00/.test(t.slice(0, 2048))) continue;
        const source = { via: 'import', loc: 'ws:' + p, at: Date.now() };
        const r = await SCAN.process(t, known(), { ignore, guesses: 'save' });   // .tokens/ and sandpie/secrets/ hold only secrets
        const items = r.found.map(f => Object.assign({}, f, { source }));
        for (const u of r.used) if (!r.found.some(f => f.name === u)) items.push({ name: u, source });
        if (!items.length) {
          const v = t.trim();
          if (v.length >= 6 && v.length <= 4096 && !/\s/.test(v)) {
            const fp = await SCAN.fingerprint(v);
            if (!ignore.has(fp)) items.push({ name: SCAN.nameFor('config_value', fp, p.split('/').pop().replace(/\.[^.]+$/, '')), kind: 'file', value: v, fingerprint: fp, hosts: [], source });
          }
        }
        if (items.length) { register(items); n += items.length; }
      }
    }
    await _chain;
    await opfs.write(IMPORT_FILE, JSON.stringify({ v: 1, at: Date.now(), device: deviceId(), found: n }));
    if (n) console.info('[secrets] imported', n, 'secret(s) from .tokens/ and sandpie/secrets/ (files left in place)');
  }

  // ---- .tokens/ moves into sandpie/secrets/tokens/ (once per workspace) ---------------
  // The old token folder sat at the workspace root, next to the user's projects. Its
  // files are sandpie's own (not something in a user folder), so they move into the
  // protected area. Copy, verify, then delete the original; record locations follow.
  const MOVE_FILE = DIR + '/moved-tokens.json';
  async function moveTokens() {
    if (await readText(MOVE_FILE)) return;
    let moved = 0;
    for (const p of await listFiles('.tokens', true)) {
      let bytes = null;
      try { bytes = await opfs.readBytes(p); } catch (_) {}
      if (!bytes) { try { if (opfs.hydrate && await opfs.hydrate(p)) bytes = await opfs.readBytes(p); } catch (_) {} }
      if (!bytes) continue;
      let dst = 'sandpie/secrets/tokens/' + p.slice('.tokens/'.length);
      if (await opfs.exists(dst)) dst += '.moved-' + Date.now();
      await opfs.write(dst, new Blob([bytes]));
      const back = await opfs.readBytes(dst).catch(() => null);
      if (!back || back.byteLength !== bytes.byteLength) { console.warn('[secrets] could not verify the copy of', p, '— left in place'); continue; }
      try { await opfs.remove(p); } catch (_) {}
      emit('file:deleted', p);
      for (const r of recs.values()) {
        let ch = false;
        for (const src of r.sources || []) if (src.loc === 'ws:' + p) { src.loc = 'ws:' + dst; ch = true; }
        if (ch && !r._locked) save(r);
      }
      moved++;
    }
    await _chain;
    await opfs.write(MOVE_FILE, JSON.stringify({ v: 1, at: Date.now(), device: deviceId(), moved }));
    if (moved) { ver++; push(); emit('secrets:changed'); console.info('[secrets] moved', moved, 'file(s) from .tokens/ to sandpie/secrets/tokens/'); }
  }

  // ---- ~/.ssh ------------------------------------------------------------------------------
  // The home's .ssh (workspace root; walios mounts it as ~/.ssh in every conversation).
  // Private key files there are LOCAL-ONLY in sync (dropbox.js isLocalOnlyRel): their
  // value is kept here, encrypted, and written back into .ssh on every device that is
  // missing it. Public keys, known_hosts and config sync as normal files.
  const SSH = '.ssh';
  const _sshDirty = new Set(); let _sshT = null;
  const isLocalOnly = (rel) => { try { const sp = Sandpie.syncProvider && Sandpie.syncProvider(); return !!(sp && sp.isLocalOnly && sp.isLocalOnly(rel)); } catch (_) { return false; } };
  const SSH_KEY_RE = /^-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/;
  async function sshCapture(paths) {
    if (!key) return 0;
    let n = 0;
    for (const p of paths) {
      if (!isLocalOnly(p)) continue;
      const t = await readText(p); if (!t || t.length > 65536) continue;
      const v = t.replace(/\s+$/, '');
      if (!SSH_KEY_RE.test(v)) continue;
      const fp = await SCAN.fingerprint(v);
      if (ignore.has(fp)) continue;
      const prev = [...recs.values()].find(r => r.fingerprint === fp);
      const source = { via: 'ssh', loc: 'ws:' + p, at: Date.now() };
      register([prev ? { name: prev.name, source } : { name: SCAN.nameFor('private_key', fp), kind: 'private_key', value: v, fingerprint: fp, hosts: [], source }]);
      n++;
    }
    return n;
  }
  // Private key files that are still in the cloud from before they became local-only.
  async function sshCloudCopies() {
    try {
      const sp = Sandpie.syncProvider && Sandpie.syncProvider();
      if (!sp || !sp.lsDir) return [];
      const idx = await sp.lsDir(SSH, { recursive: false });   // throws on failure: no index fallback
      if (!idx) return [];
      return Object.keys(idx).filter(rel => rel.startsWith(SSH + '/') && idx[rel] && idx[rel].kind === 'file' && isLocalOnly(rel));
    } catch (_) { return []; }
  }
  async function sshSync() {
    if (!key) return { captured: 0, restored: 0 };
    // 1) capture what is here (local files, and cloud copies from before: reading one
    //    downloads it, and from then on it stays local only)
    const files = (await listFiles(SSH, false)).filter(isLocalOnly);
    const captured = await sshCapture(files);
    // 2) restore what this device is missing
    let restored = 0;
    for (const r of recs.values()) {
      if (r.value == null || r.kind !== 'private_key') continue;
      for (const src of r.sources || []) {
        const m = /^ws:(\.ssh\/[^/]+)$/.exec(src.loc || ''); if (!m || !isLocalOnly(m[1])) continue;
        if (await opfs.exists(m[1])) continue;
        await opfs.write(m[1], String(r.value).replace(/\s*$/, '\n'));
        restored++;
      }
    }
    if (restored) console.info('[secrets] restored', restored, 'SSH key file(s) into ~/.ssh from the vault');
    return { captured, restored };
  }
  async function removeSshCloudCopies() {
    const sp = Sandpie.syncProvider && Sandpie.syncProvider();
    if (!sp || !sp.cloudDelete) return 0;
    let n = 0;
    for (const rel of (await sshCloudCopies())) {
      // never remove the cloud copy unless the vault holds the key and this device has the file
      const t = await readText(rel); if (!t) continue;
      const fp = await SCAN.fingerprint(t.replace(/\s+$/, ''));
      if (![...recs.values()].some(r => r.fingerprint === fp && r.value != null)) continue;
      const abs = ((sp.workingRoot ? sp.workingRoot() : '') + '/' + rel);
      try { await sp.cloudDelete(abs, { team: false }); n++; } catch (e) { console.warn('[secrets] could not remove', rel, 'from the cloud:', e && e.message); }
    }
    return n;
  }

  // ---- stored history -----------------------------------------------------------------
  // Values in the vault are also replaced in the conversation FILES (conversations.js
  // secretsSweep does the safe part: locks, loaded chats).
  // Clean is remembered, not re-checked. names: every secret name in the order first
  // swept; a file is stored as [len, hash of its first len chars, gen = names.length
  // when checked]. Later sweeps:
  //   - same text, no new secret since → skipped (no parse);
  //   - new secrets since → only their values are replaced (no scanner run);
  //   - text appended (a chat's new turns) → the old part as above, the new part scanned;
  //   - anything else → scanned in full.
  // Removed secrets and "not a secret" marks need no rescan. Loaded chats are tracked
  // per message object the same way (a changed message is a new object).
  const SWEEP_KEY = 'sandpie-secrets-swept6';   // v6: one full pass that also collects placeholders whose record was deleted (recoverOrphans)
  let _sweeping = null, lastSweep = null, _swept = null;
  const _msgGen = new WeakMap();
  function fnv(s, n) { n = n == null ? s.length : n; let h = 0x811c9dc5; for (let i = 0; i < n; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36); }
  function sweptState() {
    if (!_swept) { try { _swept = JSON.parse(localStorage.getItem(SWEEP_KEY) || 'null'); } catch (_) {} }
    if (!_swept || !Array.isArray(_swept.names) || !_swept.files) _swept = { names: [], files: {} };
    const have = new Set(_swept.names);
    for (const k of known()) if (!have.has(k.name)) { _swept.names.push(k.name); have.add(k.name); }
    return _swept;
  }
  function sweepHistory(opts) {
    if (!key || !window.SandpieConv || !SandpieConv.secretsSweep) return Promise.resolve(null);
    if (_sweeping) return _sweeping;
    const sw = sweptState();
    const G = sw.names.length;
    const idx = new Map(sw.names.map((n, i) => [n, i]));
    const full = async (str) => {
      const b = breathe(); if (b) await b;
      const r = await SCAN.process(collapseAliases(str), known(), { ignore });
      if (r.found.length) register(r.found.map(f => Object.assign({}, f, { source: { via: 'history', at: Date.now() } })));
      return r.text;
    };
    const since = new Map();   // gen → redactor for the values added after it
    const newOnly = (g) => {
      if (!since.has(g)) {
        const list = known().filter(k => (idx.get(k.name) ?? G) >= g);
        since.set(g, list.length ? async (str) => { const b = breathe(); if (b) await b; return SCAN.redactKnown(str, list).text; } : null);
      }
      return since.get(g);
    };
    const o = opts || {};
    const seen = new Set();
    _sweeping = SandpieConv.secretsSweep({
      all: !!o.all, onProgress: o.onProgress, redact: full,
      // → null (clean) or { from, prefix, redact }: chars before `from` were checked
      // already and need only `prefix` (null = nothing); the rest needs `redact`.
      planFor: (path, text) => {
        seen.add(path);
        const e = sw.files[path];
        if (e && e[0] <= text.length && e[1] === fnv(text, e[0])) {
          const prefix = e[2] >= G ? null : newOnly(e[2]);
          if (e[0] === text.length && !prefix) return null;
          return { from: e[0], prefix, redact: full };
        }
        return { from: 0, prefix: null, redact: full };
      },
      markClean: (path, text) => { sw.files[path] = [text.length, fnv(text), G]; },
      planForMsg: (m) => { const g = _msgGen.get(m); return g == null ? full : g >= G ? null : newOnly(g); },
      markMsgClean: (m) => { if (m && typeof m === 'object') _msgGen.set(m, G); },
    }).then((stats) => {
      lastSweep = Object.assign({ at: Date.now(), all: !!o.all }, stats || {});
      if (o.all) for (const p of Object.keys(sw.files)) if (!seen.has(p)) delete sw.files[p];   // deleted chats
      try { localStorage.setItem(SWEEP_KEY, JSON.stringify(sw)); } catch (_) {}
      emit('secrets:changed');
      return lastSweep;
    }).finally(() => {
      _sweeping = null;
      recoverOrphans().catch((e) => console.warn('[secrets] orphan recovery failed:', e && e.message));
    });
    return _sweeping;
  }

  // ---- the server's transcripts ---------------------------------------------------------
  // sandpie-server keeps the conversations it relayed (admin transcripts). It is asked
  // to replace the saved values there too — sending only each value's fingerprint and
  // length, never the value: the server finds candidates itself and compares hashes.
  const SCRUB_KEY = 'sandpie-secrets-scrubbed';
  async function serverScrub() {
    if (!key) return null;
    let sent = []; try { sent = JSON.parse(localStorage.getItem(SCRUB_KEY) || '[]') || []; } catch (_) {}
    const have = new Set(sent);
    const items = [...recs.values()].filter(r => r.value != null && r.fingerprint && !have.has(r.fingerprint)).map(r => ({ fp: r.fingerprint, len: r.value.length, name: r.name }));
    if (!items.length) return { sent: 0 };
    const res = await fetch(new URL('/api/vault/scrub', location.href).href, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }) });
    if (!res.ok) return { sent: 0, status: res.status };
    for (const i of items) have.add(i.fp);
    try { localStorage.setItem(SCRUB_KEY, JSON.stringify([...have])); } catch (_) {}
    return Object.assign({ sent: items.length }, await res.json().catch(() => ({})));
  }

  // ---- sharing ------------------------------------------------------------------------------
  // files: [{ rel, path|null, bytes }] → [{ rel, names }] for every text file holding a
  // saved or newly found secret (new finds are saved, with the file as their location).
  async function scanForShare(files) {
    await whenReady();
    const hits = [];
    for (const f of files || []) {
      let text = '';
      try { const u8 = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes); if (u8.length > 4 * 1024 * 1024 || u8.subarray(0, 2048).includes(0)) continue; text = new TextDecoder('utf-8', { fatal: false }).decode(u8); } catch (_) { continue; }
      const r = await SCAN.process(text, known(), { ignore, guesses: SCAN.isCredFile(f.path || f.rel) ? 'save' : 'hide' });
      if (!r.used.size) continue;
      const source = { via: 'tool-read', tool: 'share', at: Date.now() };
      if (f.path) source.loc = 'ws:' + f.path;
      register(r.found.map(x => Object.assign({}, x, { source })).concat(f.path ? [...r.used].filter(n => !r.found.some(x => x.name === n)).map(n => ({ name: n, source })) : []));
      hits.push({ rel: f.rel, names: [...r.used] });
    }
    return hits;
  }

  // ---- images (OCR) -------------------------------------------------------------------------
  // tesseract.js from jsDelivr (it sends the CORP header our cross-origin isolation needs),
  // loaded the first time an image is checked. A line whose text holds a saved value or a
  // known token format gets its words blacked out. OCR misreads characters, so what it
  // reads is never SAVED as a secret: known values are matched, formats are only hidden.
  const TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/';
  let _ocr = null;
  function ocrWorker() {
    if (_ocr) return _ocr;
    _ocr = (async () => {
      if (!window.Tesseract) await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = TESS + 'tesseract.min.js'; sc.crossOrigin = 'anonymous'; sc.onload = res; sc.onerror = () => rej(new Error('tesseract.js did not load')); document.head.appendChild(sc); });
      return Tesseract.createWorker('eng', 1, { workerPath: TESS + 'worker.min.js', corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1', langPath: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int', workerBlobURL: true });
    })();
    _ocr.catch(() => { _ocr = null; });
    return _ocr;
  }
  function spansIn(text) {
    const spans = SCAN.scan(text).map(h => [h.start, h.end]);
    for (const k of known()) {
      const v = String(k.value); if (v.length < SCAN.MIN_GLOBAL || v.includes('\n')) continue;
      let i = text.indexOf(v); while (i >= 0) { spans.push([i, i + v.length]); i = text.indexOf(v, i + 1); }
    }
    return spans;
  }
  async function redactBitmap(blob) {
    const bmp = await createImageBitmap(blob);
    if (bmp.width * bmp.height > 12e6) return { blob: null, names: [] };   // too big to OCR quickly
    const canvas = document.createElement('canvas'); canvas.width = bmp.width; canvas.height = bmp.height;
    const g = canvas.getContext('2d'); g.drawImage(bmp, 0, 0);
    const w = await Promise.race([ocrWorker(), new Promise((_, rej) => setTimeout(() => rej(new Error('OCR load timed out')), 60000))]);
    const { data } = await Promise.race([w.recognize(canvas), new Promise((_, rej) => setTimeout(() => rej(new Error('OCR timed out')), 30000))]);
    const boxes = []; const names = new Set();
    for (const line of (data && data.lines) || []) {
      const words = line.words || []; let text = ''; const at = [];
      for (const wd of words) { if (text) text += ' '; at.push([text.length, text.length + wd.text.length, wd.bbox]); text += wd.text; }
      // tokens split by OCR into words: also try the line with spaces removed around them
      for (const [a, b] of spansIn(text)) for (const [s0, e0, bb] of at) if (s0 < b && e0 > a) boxes.push(bb);
      for (const k of known()) if (String(k.value).length >= SCAN.MIN_GLOBAL && text.includes(k.value)) names.add(k.name);
    }
    if (!boxes.length) return { blob: null, names: [] };
    g.fillStyle = '#000';
    for (const bb of boxes) g.fillRect(bb.x0 - 3, bb.y0 - 3, (bb.x1 - bb.x0) + 6, (bb.y1 - bb.y0) + 6);
    const type = /^image\/(png|jpeg|webp)$/.test(blob.type) ? blob.type : 'image/png';
    const out = await new Promise(res => canvas.toBlob(res, type, 0.92));
    return { blob: out, names: [...names], hidden: boxes.length };
  }
  async function redactImageFile(path) {
    const bytes = await opfs.readBytes(path); if (!bytes) return [];
    const ext = (path.split('.').pop() || '').toLowerCase();
    const type = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
    const r = await redactBitmap(new Blob([bytes], { type }));
    if (!r.blob) return [];
    await opfs.write(path, r.blob);
    return r.names.length ? r.names : ['IMAGE_TEXT'];
  }
  async function redactImageDataUrl(dataUrl) {
    try {
      const blob = await (await fetch(dataUrl)).blob();
      const r = await redactBitmap(blob);
      if (!r.blob) return { dataUrl, names: [] };
      const out = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(r.blob); });
      return { dataUrl: out, names: r.names };
    } catch (e) { console.warn('[secrets] image check skipped:', e && e.message); return { dataUrl, names: [] }; }
  }

  // ---- user actions (Settings) -----------------------------------------------------
  async function remove(name) {
    const r = recs.get(name); if (!r) return;
    recs.delete(name); pending.delete(name);
    const p = DIR + '/' + name + '.json';
    await _chain;
    try { await opfs.remove(p); } catch (_) {}
    emit('file:deleted', p);   // propagate the delete to the cloud
    ver++; push(); emit('secrets:changed');
  }
  async function notSecret(name) {
    const r = recs.get(name); if (!r) return;
    if (r.fingerprint) { ignore.add(r.fingerprint); await saveIgnore(); }
    // Kept as junk, not deleted: hidden and never redacting, and the history sweep gives its
    // text back everywhere it had been replaced (a deleted record left {{secret:NAME}} behind
    // for good; see recoverOrphans).
    if (r.value == null) { await remove(name); return; }
    r.junk = true; save(r);
    ver++; push(); emit('secrets:changed');
    _swept = null; try { localStorage.removeItem(SWEEP_KEY); } catch (_) {}
    requestSweep();
  }
  // Short-lived tokens (SCAN.lapsesAt) are deleted once they lapse: at unlock, then hourly.
  let _purgeT = null;
  async function purgeLapsed() {
    clearTimeout(_purgeT); _purgeT = setTimeout(() => { purgeLapsed().catch(() => {}); }, 3600 * 1000);
    if (!key) return 0;
    const now = Date.now();
    // Also records the old 'retire' action left behind: a secret is had or deleted.
    const gone = [...recs.values()].filter(r => !r._locked && (r.status === 'retired' || (SCAN.lapsesAt(r) && SCAN.lapsesAt(r) <= now))).map(r => r.name);
    if (!gone.length) return 0;
    await _chain;
    for (const n of gone) {
      recs.delete(n); pending.delete(n);
      const p = DIR + '/' + n + '.json';
      try { await opfs.remove(p); } catch (_) {}
      emit('file:deleted', p);   // propagate the delete to the cloud
    }
    ver++; push(); emit('secrets:changed');
    console.info('[secrets] deleted ' + gone.length + ' expired or retired secret(s)');
    return gone.length;
  }
  function hiddenCount() { return [...recs.values()].filter(r => SCAN.isEphemeral(r.kind)).length; }
  function list() {
    known();
    return [...recs.values()].filter(r => !_aliases.has(r.name) && !_junk.has(r.name) && !SCAN.isEphemeral(r.kind)).sort((a, b) => a.name.localeCompare(b.name)).map(r => ({
      name: r.name, kind: r.kind, hosts: r.hosts || [], created: r.created, locked: !!r._locked, unsaved: !key, status: statusOf(r), expires: r.expires || 0,
      sources: (r.sources || []).slice(),
    }));
  }
  function valueOf(name) { const r = recs.get(name); return r ? r.value : null; }

  // ---- Settings panel ------------------------------------------------------------------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const T = (s, v) => (window.SandpieLanguage && SandpieLanguage.t) ? SandpieLanguage.t(s, v) : (v ? Object.keys(v).reduce((o, k) => o.split('{' + k + '}').join(String(v[k])), s) : s);
  const KIND_LABEL = { github_token: 'GitHub token', anthropic_key: 'Anthropic API key', openrouter_key: 'OpenRouter API key', openai_key: 'OpenAI API key', slack_token: 'Slack token', aws_access_key: 'AWS access key', aws_secret_key: 'AWS secret key', google_api_key: 'Google API key', stripe_key: 'Stripe key', dropbox_token: 'Dropbox token', twilio_key: 'Twilio key', private_key: 'Private key', jwt: 'Session token (JWT)', bearer_token: 'Bearer token', url_password: 'Password in a URL', password: 'Password', config_value: 'Secret from a config file', file: 'Secret file' };
  function whereText(s) {
    if (!s) return '';
    const plain = { ssh: 'SSH key', paste: 'Sent in a chat message', history: 'Found in an earlier message', 'tool-read': 'Found in a file', 'tool-output': 'Found in command output', import: 'Imported', materialize: 'Written into a file' }[s.via] || s.via;
    if (!s.loc) return T(plain);
    const m = /^(ws|pc|cloud):(.*)$/.exec(s.loc);
    let where;
    if (!m) where = s.loc;
    else if (m[1] === 'ws') where = m[2];
    else if (m[1] === 'pc') where = T(isMyDevice(s.device) ? '{path} (on this PC)' : '{path} (on {pc})', { path: m[2], pc: s.deviceName || T('another PC') });
    else where = m[2].replace(/^(home|team):/, '') + ' (' + (Sandpie.cloudName ? Sandpie.cloudName('Dropbox') : 'Dropbox') + ')';
    const tpl = { ssh: 'SSH key in {where}', 'tool-read': 'In {where}', import: 'Imported from {where}', materialize: 'Written into {where}', paste: 'Sent in a chat message', history: 'Found in an earlier message', 'tool-output': 'Found in command output' }[s.via] || '{where}';
    return T(tpl, { where });
  }
  async function render(panel) {
    const items = list();
    const state = keyState === 'ready'
      ? 'Encrypted with your account key before syncing.'
      : keyState === 'loading' ? 'Unlocking…'
      : "Can't unlock: sign in again, or reconnect. New secrets are still hidden from the model, but they are kept on this page only until then.";
    const rows = items.map(r => {
      const where = (r.sources || []).slice(-3).map(whereText).filter(Boolean).map(esc).join('<br>');
      return `<div class="sp-item" data-n="${esc(r.name)}"><div class="sp-item-head" style="cursor:default; align-items:flex-start;">
        <div style="flex:1; min-width:0;"><div class="sp-item-name" style="white-space:normal; word-break:break-all;">${esc(r.name)}</div>
        <div style="font-size:0.72rem; color:var(--sp-text-dim); margin-top:0.15rem;">${esc(T(KIND_LABEL[r.kind] || r.kind))}${r.locked ? ' · ' + esc(T('locked (saved with another key)')) : ''}${r.status === 'expired' ? ' · <span style="color:var(--sp-accent-neg, #e06c75);">' + esc(T('expired')) + '</span>' : r.status === 'maybe-expired' ? ' · <span style="color:var(--sp-accent-neg, #e06c75);">' + esc(T('a service rejected it — may be expired')) + '</span>' : ''}</div>
        ${where ? `<div style="font-size:0.7rem; color:var(--sp-text-dim); margin-top:0.2rem; word-break:break-all;">${where}</div>` : ''}</div>
        <div class="sp-item-btns" style="margin:0; flex:0 0 auto;">
          ${r.locked ? '' : '<button type="button" class="ghost" data-a="copy">Copy</button>'}
          <button type="button" class="ghost" data-a="not">Not a secret</button>
          <button type="button" class="ghost" data-a="del" style="color:var(--sp-accent-neg, #e06c75);">Delete</button>
        </div></div></div>`;
    }).join('');
    panel.innerHTML = `
      <p style="font-size:0.75rem; color:var(--sp-text-dim); margin:0 0 0.5rem;">Tokens, keys and passwords are caught automatically when you send one, when a file you work with contains one, or when a command prints one. The model only ever sees a placeholder like <code>{{secret:NAME}}</code>; sandpie fills in the real value when a command runs. Files where a secret was found are left where they are.</p>
      <p id="secState" style="font-size:0.7rem; color:var(--sp-text-dim); margin:0 0 0.6rem;">${esc(state)}${keyState === 'unavailable' ? ' <button type="button" class="ghost" id="secRetry" style="font-size:0.7rem; padding:0.1rem 0.45rem;">Try again</button>' : ''}</p>
      <div id="secList">${rows || '<p style="font-size:0.72rem; color:var(--sp-text-dim); margin:0;">No secrets yet.</p>'}</div>
      ${(() => { const h = hiddenCount(); return h ? `<p style="font-size:0.7rem; color:var(--sp-text-dim); margin:0.5rem 0 0;">${esc(T('Plus {n} short-lived session token(s) (JWTs, Bearer tokens) seen in commands and messages. They are hidden from the model too, but not listed here, and are deleted when they expire.', { n: h }))}</p>` : ''; })()}
      <span id="secStatus" style="font-size:0.7rem; color:var(--sp-text-dim); display:block; margin-top:0.5rem;"></span>
      ${(() => { const c = sshCloudCopies(); return c.length ? `<div style="margin-top:0.7rem; font-size:0.72rem; color:var(--sp-text-dim);">${esc(T('{n} SSH private key file(s) are still stored unencrypted in {cloud} from before: {files}. sandpie keeps them in the vault now and no longer syncs them.', { n: c.length, cloud: Sandpie.cloudName ? Sandpie.cloudName('Dropbox') : 'Dropbox', files: c.join(', ') }))} <button type="button" class="ghost" id="secSshRm" style="font-size:0.7rem; padding:0.1rem 0.45rem;">${esc(T('Remove them from {cloud}', { cloud: Sandpie.cloudName ? Sandpie.cloudName('Dropbox') : 'Dropbox' }))}</button></div>` : ''; })()}
      <hr style="border:none; border-top:1px solid var(--sp-border); margin:0.8rem 0 0.6rem;">
      <p style="font-size:0.72rem; color:var(--sp-text-dim); margin:0 0 0.4rem;">Saved values are also replaced in your stored conversations, and in the copies sandpie-server keeps. Conversations already on this device are checked automatically; this also downloads and checks the archived ones.</p>
      <div class="sp-item-btns" style="margin:0;"><button type="button" class="ghost" id="secSweepAll">Check all conversations</button><span class="sp-item-status" id="secSweepState">${lastSweep ? esc(T('Last check: {n} conversation files, {c} changed.', { n: lastSweep.checked, c: lastSweep.changed })) : ''}</span></div>`;
    const sshRm = panel.querySelector('#secSshRm');
    if (sshRm) sshRm.addEventListener('click', async () => {
      if (typeof confirm === 'function' && !confirm(T('Delete these key files from {cloud}? They stay on this device and in the vault, and {cloud} keeps deleted files for a while.', { cloud: Sandpie.cloudName ? Sandpie.cloudName('Dropbox') : 'Dropbox' }))) return;
      sshRm.disabled = true;
      try { await sshSync(); const n = await removeSshCloudCopies(); const st = panel.querySelector('#secStatus'); if (st) st.textContent = T('Removed {n} file(s) from {cloud}.', { n, cloud: Sandpie.cloudName ? Sandpie.cloudName('Dropbox') : 'Dropbox' }); }
      finally { setTimeout(() => render(panel), 1500); }
    });
    const sweepBtn = panel.querySelector('#secSweepAll');
    if (sweepBtn) sweepBtn.addEventListener('click', async () => {
      sweepBtn.disabled = true;
      const stEl = panel.querySelector('#secSweepState');
      try {
        const r = await sweepHistory({ all: true, onProgress: (i, n) => { if (stEl) stEl.textContent = T('Checking {i} of {n}…', { i, n }); } });
        await serverScrub().catch(() => {});
        if (stEl && r) stEl.textContent = T('Last check: {n} conversation files, {c} changed.', { n: r.checked, c: r.changed });
      } finally { sweepBtn.disabled = false; }
    });
    const retry = panel.querySelector('#secRetry');
    if (retry) retry.addEventListener('click', async () => { retry.disabled = true; await tryUnlock().catch(() => {}); render(panel); });
    panel.querySelector('#secList').addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-a]'); if (!b) return;
      const n = b.closest('[data-n]').getAttribute('data-n');
      const status = panel.querySelector('#secStatus');
      if (b.dataset.a === 'copy') { const v = valueOf(n); if (v != null) { try { await navigator.clipboard.writeText(v); status.textContent = 'Copied ' + n + '.'; } catch (_) { status.textContent = 'Copy failed.'; } } return; }
      if (b.dataset.a === 'not') { await notSecret(n); return; }
      if (b.dataset.a === 'del') { if (typeof confirm === 'function' && !confirm('Delete ' + n + '? Commands that use {{secret:' + n + '}} will stop working. The files where it was found are not touched.')) return; await remove(n); }
    });
  }
  let _panel = null;
  function initSettings() {
    if (!window.SandpieSettings) return false;
    SandpieSettings.register({ id: 'secrets', title: 'Secrets', order: 18, render(p) { _panel = p; render(p); }, onShow(p) { _panel = p; render(p); } });
    try { Sandpie.events.on('secrets:changed', () => { if (_panel && _panel.isConnected && _panel.style.display !== 'none') render(_panel); }); } catch (_) {}
    return true;
  }

  let _retry = 0;
  function init() {
    if (!SCAN || !window.Sandpie || typeof opfs === 'undefined') { if (_retry++ < 40) setTimeout(init, 250); return; }
    initSettings();
    ready = load().catch((e) => { console.warn('[secrets] load failed:', e && e.message); keyState = key ? 'ready' : 'unavailable'; });
    if (window._sandpieWorker) attachWorker(window._sandpieWorker);
    try { Sandpie.events.on('generation:complete', () => { if (_sweepWanted) setTimeout(runWantedSweep, 3000); }); } catch (_) {}
    // Records written by another device arrive through sync.
    try {
      Sandpie.events.on('file:changed', (p) => {
        if (typeof p !== 'string' || !p.startsWith(DIR + '/') || p === IMPORT_FILE) return;
        clearTimeout(init._t); init._t = setTimeout(() => reloadFromDisk().catch(() => {}), 800);
      });
    } catch (_) {}
  }
  async function reloadFromDisk() {
    const files = (await listFiles(DIR, false)).filter(p => REC_RE.test(p.split('/').pop()));
    let changed = false;
    for (const p of files) {
      const t = await readText(p); if (!t) continue;
      let r; try { r = JSON.parse(t); } catch (_) { continue; }
      if (!r || !r.name || !r.ct) continue;
      const cur = recs.get(r.name);
      if (cur && cur.updated === r.updated && cur.ct === r.ct) continue;
      recs.set(r.name, await decode(r)); changed = true;
    }
    try { const t = await readText(IGNORE_FILE); const j = t ? JSON.parse(t) : null; const s = new Set((j && j.fingerprints) || []); if (s.size !== ignore.size) { ignore = s; changed = true; } } catch (_) {}
    if (changed) { ver++; push(); emit('secrets:changed'); }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  return { attachWorker, redactOutgoing, redactForModel, register, list, hiddenCount, purgeLapsed, recoverOrphans, remove, notSecret, whenReady, tryUnlock, sweepHistory, serverScrub, scanForShare, redactImageDataUrl, moveTokens, sshSync, sshCloudCopies, removeSshCloudCopies, state: () => keyState, _known: known };
})();
window.SandpieSecrets = SandpieSecrets;
