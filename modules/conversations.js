/* ---- Panes and their widgets ------------------------------------------------
   A pane (#messages, #messagesSide) shows ONE conversation (its .conv-host) plus
   widgets that sit outside the host and are shared by every conversation that
   passes through the pane: the timer bar, the model picker.
   The rule that keeps one conversation's data out of another's widgets:
     - a widget is bound to a conversation ONLY here, by _syncPane, which runs
       from the two places a host enters or leaves a pane (_mountInPane,
       _unmountHost). No switch / side-panel / swap path binds a widget itself.
     - conversation (turn) code never touches a shared widget: it updates its
       own stream record (lastRate, lastUsage, _thinking, lastTurn, …) and calls
       _convChanged(stream, aspect); the widgets of the pane showing that
       conversation repaint from the record, and nothing happens when no pane
       shows it.
   A new per-pane widget = one registerPaneWidget() entry; SandpiePanes.check()
   (and desktop/test/tokrate-pane-e2e.mjs through it) then covers it. */
const _PANES = [
  { key: 'main', paneId: 'messages',     timerId: 'msgTimerMain', pickerId: 'modelPicker' },
  { key: 'side', paneId: 'messagesSide', timerId: 'msgTimerSide', pickerId: 'modelPickerSide' },
];
function _paneDef(pane) { return pane ? (_PANES.find(d => d.paneId === pane.id) || null) : null; }
// The id on the mounted host, straight from the DOM ('' = no conversation).
function _paneMountedId(pane) {
  const host = pane && pane.querySelector ? pane.querySelector(':scope > .conv-host') : null;
  return (host && host.dataset && host.dataset.convId) || '';
}
// The conversation an element on screen belongs to: the .conv-host it sits in,
// else the conversation mounted in its pane (timer row, dock), else '' (none).
// Use this — not activeConvId — for anything started from a rendered element:
// the focused conversation is only a guess at whose element it is.
function _convOfEl(el) {
  if (!el || !el.closest) return '';
  const h = el.closest('.conv-host');
  if (h && h.dataset.convId) return h.dataset.convId;
  const pane = el.closest('#messages, #messagesSide');
  return pane ? _paneMountedId(pane) : '';
}
const _paneWidgets = [];   // { name, boundId(def, pane) -> string, bind(def, pane, convId, stream) }
function registerPaneWidget(w) { _paneWidgets.push(w); }
// Bind every widget of a pane to the conversation mounted in it. Idempotent: a
// widget already bound to that conversation is left alone.
function _syncPane(pane) {
  const def = _paneDef(pane);
  if (!def) return;
  const id = _paneMountedId(pane);
  const s = id ? (convStreams.get(id) || null) : null;
  for (const w of _paneWidgets) {
    try { if (w.boundId(def, pane) !== id) w.bind(def, pane, id, s); }
    catch (e) { console.warn('[sandpie] pane widget ' + w.name + ' failed to bind:', e); }
  }
}
// A conversation's record changed: repaint it in the pane that shows it (none,
// when it is off screen). `aspect` says what changed so a widget can repaint
// just that: 'tick' | 'rate' | 'ctx' | 'thinking' | 'project' | 'generating' | 'turnEnd'.
function _convChanged(s, aspect) {
  if (!s) return;
  const id = '' + (s.id || '');
  if (!id) return;
  for (const def of _PANES) {
    const pane = document.getElementById(def.paneId);
    if (!pane || _paneMountedId(pane) !== id) continue;
    for (const w of _paneWidgets) {
      if (!w.update) continue;
      try { w.update(def, pane, s, aspect); }
      catch (e) { console.warn('[sandpie] pane widget ' + w.name + ' failed to update:', e); }
    }
  }
}
// Timer bar (time · tok/s · ctx · chips): the live ticking line while the
// conversation's turn is being timed, else its settled line or the resting placeholder.
registerPaneWidget({
  name: 'timer',
  slot(def) { const w = document.getElementById(def.timerId); return w ? w.querySelector('.msg-timer') : null; },
  boundId(def) { const sl = this.slot(def); return sl ? (sl.dataset.convId || '') : ''; },
  bind(def, pane, id, s) {
    const slot = this.slot(def);
    if (!slot) return;
    if (!s) { _fillPlaceholderTimer(slot, null); return; }
    if (s._turnTimed) _paintLiveTimer(slot, s);
    else if (s.generating) _fillPlaceholderTimer(slot, id);   // sending, timer not started yet: its first tick takes over
    else _paintSettledTimer(slot, s);
  },
  update(def, pane, s, aspect) {
    const slot = this.slot(def);
    if (!slot) return;
    const id = '' + s.id;
    // Not this conversation's line yet (should not happen: _syncPane binds on mount) → bind it whole.
    if ((slot.dataset.convId || '') !== id) { this.bind(def, pane, id, s); return; }
    if (aspect === 'turnEnd') {
      if (s._turnBlank) _fillPlaceholderTimer(slot, id);   // cancelled with nothing to show
      else _paintSettledTimer(slot, s);
      return;
    }
    if (aspect === 'tick') { if (s._turnTimed) _paintLiveTimer(slot, s); return; }
    if (aspect === 'ctx') { _paintCtxCounter(slot, id); return; }
    if (aspect === 'project') { _paintProjChip(slot, id); return; }
    const live = !slot.classList.contains('done');
    if (aspect === 'rate') { if (live && s._turnTimed) _paintRate(slot, _rateNow(s), id); return; }
    if (aspect === 'thinking') { const nn = live ? slot.querySelector('.mt-nn') : null; if (nn) nn.classList.toggle('thinking', !!s._thinking); }
  },
});
// Artifact dock (the files drawer + its chip in the timer row). Every timer-row
// repaint stamps it (_paintDockChip), so it normally arrives already bound; this
// entry catches a repaint that skipped it and puts it under SandpiePanes.check().
registerPaneWidget({
  name: 'dock',
  boundId(def, pane) { return pane.dataset.dockConv || ''; },
  bind(def, pane, id, s) {
    const w = document.getElementById(def.timerId);
    const slot = w ? w.querySelector('.msg-timer') : null;
    if (slot) _paintDockChip(slot, s || null);
  },
});
// Title bar above the pane: the conversation's title ('New chat' when empty).
registerPaneWidget({
  name: 'titleBar',
  boundId(def, pane) { const bar = _paneBarEl(pane); return bar ? (bar.dataset.convId || '') : _paneMountedId(pane); },
  bind(def, pane) { refreshPaneBar(pane); },
  update(def, pane, s, aspect) { if (aspect === 'title') refreshPaneBar(pane); },
});
// Send / Stop button of the pane's composer: Stop while ITS conversation generates.
registerPaneWidget({
  name: 'sendButton',
  btn(def) { return document.getElementById(def.key === 'side' ? 'sendBtnSide' : 'sendBtn'); },
  boundId(def) { const b = this.btn(def); return b ? (b.dataset.convId || '') : ''; },
  bind(def, pane, id) {
    const b = this.btn(def);
    if (!b) return;
    b.dataset.convId = id;
    refreshSendButtonFor(def.key);
  },
  update(def, pane, s, aspect) { if (aspect === 'generating') refreshSendButtonFor(def.key); },
});
// Model picker: providers.js reads data-conv-id to resolve AND set that
// conversation's model and reasoning level, so a stale id edits another chat.
registerPaneWidget({
  name: 'modelPicker',
  boundId(def) { const h = document.getElementById(def.pickerId); return h ? (h.dataset.convId || '') : ''; },
  bind(def, pane, id) {
    const h = document.getElementById(def.pickerId);
    if (!h) return;
    h.dataset.convId = id;
    if (window.SandpieProviders && SandpieProviders.refreshPickers) SandpieProviders.refreshPickers();
  },
});
// Take a conversation host out of whatever pane shows it, and rebind that
// pane's widgets (to nothing, until the next mount). The ONLY way a host leaves
// a pane; the home lists riding in it are evacuated first.
function _unmountHost(host) {
  const pane = host && host.parentNode;
  if (!pane) return;
  _evacuateHome(host);
  pane.removeChild(host);
  _syncPane(pane);
}
// Debug/test handle: every widget of every pane next to the conversation mounted there.
window.SandpiePanes = {
  check() {
    const wrong = [];
    let widgets = 0;
    for (const def of _PANES) {
      const pane = document.getElementById(def.paneId);
      if (!pane) continue;
      const mounted = _paneMountedId(pane);
      for (const w of _paneWidgets) {
        widgets++;
        const bound = w.boundId(def, pane);
        if (bound !== mounted) wrong.push({ pane: def.key, widget: w.name, bound, mounted });
      }
    }
    return { widgets, wrong };
  },
  sync() { for (const def of _PANES) _syncPane(document.getElementById(def.paneId)); },
};

// ---- streamDiff (was streamdiff.js) — minimal DOM diff/patch for preserving
// selection during streaming. Receives a live DOM element and a new HTML string.
// Parses the HTML into a temp fragment, then walks both trees to apply only the
// minimal set of attribute/child mutations needed. Text nodes that haven't
// changed are left untouched, so any active user text selection survives.
// ---------------------------------------------------------------------------
const _SD_DIV = document.createElement('div');

function _sdPatchAttrs(el, ref) {
  const keep = new Set();
  for (const a of ref.attributes || []) {
    keep.add(a.name);
    if (el.getAttribute(a.name) !== a.value) el.setAttribute(a.name, a.value);
  }
  for (const a of Array.from(el.attributes)) {
    if (!keep.has(a.name)) el.removeAttribute(a.name);
  }
}

function _sdPatchKids(el, ref) {
  const oldN = el.childNodes.length;
  const newN = ref.childNodes.length;
  const min = Math.min(oldN, newN);

  for (let i = 0; i < min; i++) {
    const o = el.childNodes[i];
    const n = ref.childNodes[i];
    const sameType = o.nodeType === n.nodeType;

    if (sameType && o.nodeType === Node.TEXT_NODE) {
      if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue;
      continue;
    }

    if (sameType && o.nodeType === Node.ELEMENT_NODE && o.tagName === n.tagName) {
      _sdPatchAttrs(o, n);
      _sdPatchKids(o, n);
      continue;
    }

    el.replaceChild(n.cloneNode(true), o);
  }

  while (el.childNodes.length > min) el.removeChild(el.lastChild);

  for (let i = min; i < newN; i++) {
    el.appendChild(ref.childNodes[i].cloneNode(true));
  }
}

function streamDiff(rootEl, html) {
  _SD_DIV.innerHTML = html;
  _sdPatchKids(rootEl, _SD_DIV);
}
const CONV_DIR = 'sandpie/conversations';
const ARCHIVED_DIR = 'sandpie/conversations/archived';
function newConvId() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}
// The id a chat not created yet WILL get: typing its first message reserves one so the
// prompt-cache warm-up can carry that chat's real session id ('<random>-<convId>', which
// the server maps back to the chat), and ensureActiveConv takes it at the first send.
let _reservedConvId = null;
function _reserveConvId() {
  if (!_reservedConvId || convStreams.has(_reservedConvId)) _reservedConvId = newConvId();
  return _reservedConvId;
}
function _takeReservedConvId() {
  const id = _reservedConvId; _reservedConvId = null;
  return (id && !convStreams.has(id)) ? id : null;
}
function convPath(id, archived = false) {
  return archived ? `${ARCHIVED_DIR}/${id}.json` : `${CONV_DIR}/${id}.json`;
}

/* ===========================================================================
   Conversation storage — meta sidecar + append-only JSONL.

   Each conversation is TWO files:
     <id>.meta.json  — small, mutable metadata (title/updated/pinned/compaction/…)
     <id>.jsonl      — append-only message log, one message object per line
   Rename/pin/archive/compaction rewrite only the tiny meta; appending a message
   appends one line (O(new bytes)) instead of re-serializing the whole chat; and
   the sidebar list reads only the tiny meta files instead of every chat in full.

   Legacy monolithic <id>.json files are still READ (fallback), and MIGRATED on
   first save (a new pair is written alongside) but are NEVER deleted — they remain
   as frozen backups. convLocation() prefers the new format when both exist.
   =========================================================================== */
const META_SUFFIX = '.meta.json';
// WHERE AN ACTIVE CHAT'S META LIVES: sandpie/config/chats/<id>.meta.json (2026-11-23).
// It used to sit next to the body in sandpie/conversations/. The metas are the only files
// of that folder every device must hold (the sidebar reads them all); the bodies are on
// demand. sandpie/config is already kept whole on every device and pulled as one zip
// (dropbox.js pullFiles), so there the metas of a new device arrive in that zip instead of
// two requests each. An ARCHIVED chat's meta stays beside its body in conversations/archived
// (on demand, like the body).
// A meta still in the old place (this device has not moved it yet, or a device running
// older code wrote it) is moved over the moment it is seen: adoptOldMetas / adoptOldMeta.
const META_DIR = 'sandpie/config/chats';
function metaPath(id, archived = false) { return `${archived ? ARCHIVED_DIR : META_DIR}/${id}${META_SUFFIX}`; }
function oldMetaPath(id) { return `${CONV_DIR}/${id}${META_SUFFIX}`; }
// A chat's meta or legacy .json, wherever it is kept (file events arrive with or without a leading /files/).
function _isConvJsonPath(p) { p = String(p || ''); return p.endsWith('.json') && (p.includes('/conversations/') || p.includes('sandpie/config/chats/')); }
// Move one active chat's meta from the old place to the new one. When both exist (a device
// on older code saved the chat after it was moved) the copy with the later `updated` stays.
// Returns true when the chat now has its meta in the new place.
const _adopting = new Map();   // id -> Promise: two callers never move the same meta twice
function adoptOldMeta(id) {
  if (_adopting.has(id)) return _adopting.get(id);
  const job = (async () => {
    const from = oldMetaPath(id), to = metaPath(id, false);
    let oldText; try { oldText = await opfs.read(from); } catch (_) { return await opfs.exists(to).catch(() => false); }
    let newText = null; try { if (await opfs.exists(to)) newText = await opfs.read(to); } catch (_) {}
    let take = newText == null;
    if (!take && newText !== oldText) {
      // A meta in the old place next to one in the new place was written AFTER the move
      // (by a device on older code, or by code that listed the folder before the move), so
      // with the same `updated` it is the later write and wins; only a new-place copy that
      // is strictly newer is kept.
      const upd = (t) => { try { return String(JSON.parse(t).updated || ''); } catch (_) { return ''; } };
      take = upd(oldText) >= upd(newText);
    }
    if (take) {
      try { JSON.parse(oldText); } catch (_) { return newText != null; }   // an unreadable meta is never moved over a place; it stays where it is
      await opfs.write(to, oldText);
      try { Sandpie.events.emit('file:changed', to); } catch (_) {}
    }
    try { await opfs.remove(from); Sandpie.events.emit('file:deleted', from); } catch (_) {}
    return true;
  })().finally(() => { _adopting.delete(id); });
  _adopting.set(id, job);
  return job;
}
// Every meta still in the old place. Cheap when there is none (one directory listing).
async function adoptOldMetas() {
  let entries = [];
  try { entries = await opfs.listDir(CONV_DIR); } catch (_) { return 0; }
  let n = 0;
  for (const e of entries) {
    if (e.kind !== 'file' || !e.name.endsWith(META_SUFFIX)) continue;
    try { if (await adoptOldMeta(e.name.slice(0, -META_SUFFIX.length))) n++; } catch (err) { console.warn('[conv] could not move the meta of', e.name, (err && err.message) || err); }
  }
  if (n) console.info('[conv] moved ' + n + ' chat meta file(s) to ' + META_DIR);
  return n;
}
function jsonlPath(id, archived = false) { return `${archived ? ARCHIVED_DIR : CONV_DIR}/${id}.jsonl`; }
// the sync provider's cleanup of idle on-demand files asks this: a chat loaded in this
// tab keeps its body local, so a save never has to re-fetch it mid-session.
window.SandpieConvFileInUse = (rel) => {
  const m = /^sandpie\/conversations\/(?:archived\/)?([^/]+)\.jsonl$/i.exec(String(rel || '').replace(/^\/+/, ''));
  if (!m) return false;
  const id = m[1].toLowerCase();
  for (const k of convStreams.keys()) if (String(k).toLowerCase() === id) return true;
  return false;
};

function _convText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter(p => p && p.type === 'text').map(p => p.text || '').join(' ');
  return '';
}
function _parseJsonl(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const t = line.trim(); if (!t) continue;
    try { out.push(JSON.parse(t)); } catch (_) { /* tolerate a torn trailing line (crash mid-append) */ }
  }
  return out;
}
// Read + parse a conversation JSONL, retrying once when a line fails to parse.
// Incremental saves append every ~1.2s DURING a turn, so a load that races an
// in-flight append can read a torn trailing line. _parseJsonl silently DROPS
// such a line — and the last message of a round is often the write_todos tool
// result carrying the checklist JSON — so the box rendered empty "sometimes"
// (same file, different timing). Retry after the append settles, then degrade
// gracefully exactly as before.
async function readConvJsonl(path) {
  let text = '', torn = true;
  for (let attempt = 0; attempt < 2 && torn; attempt++) {
    try { text = await opfs.read(path); } catch (_) { return []; }
    torn = false;
    for (const line of String(text).split('\n')) {
      const t = line.trim(); if (!t) continue;
      try { JSON.parse(t); } catch (_) { torn = true; }
    }
    if (torn && attempt === 0) await new Promise(r => setTimeout(r, 300));
  }
  const msgs = [];
  for (const line of String(text).split('\n')) {
    const t = line.trim(); if (!t) continue;
    try { msgs.push(JSON.parse(t)); } catch (_) { /* tolerate a torn trailing line */ }
  }
  return msgs;
}
function _serializeJsonl(msgs) { return msgs.length ? msgs.map(m => JSON.stringify(m)).join('\n') + '\n' : ''; }

function _deriveTitle(msgs) {
  const firstUser = (msgs || []).find(m => m.role === 'user');
  if (firstUser && firstUser.content) return (_convText(firstUser.content).slice(0, 60)) || 'Untitled';
  return 'Untitled';
}

// Where a conversation lives + its format. Prefers the new meta format; falls back
// to a legacy .json. Returns { archived, format: 'new' | 'old' | null }.
async function convLocation(id) {
  if (await opfs.exists(metaPath(id, false))) return { archived: false, format: 'new' };
  // still in the old place (sandpie/conversations): move it over, then it is found as usual
  if (await opfs.exists(oldMetaPath(id)).catch(() => false)) { if (await adoptOldMeta(id)) return { archived: false, format: 'new' }; }
  if (await opfs.exists(metaPath(id, true)))  return { archived: true,  format: 'new' };
  if (await opfs.exists(convPath(id, false))) return { archived: false, format: 'old' };
  if (await opfs.exists(convPath(id, true)))  return { archived: true,  format: 'old' };
  // Archived files are on-demand: a conversation archived on another device (or
  // purged here) is only in the cloud. Fetch its meta so open/unarchive work.
  if (await ensureLocalConvFile(metaPath(id, true))) return { archived: true, format: 'new' };
  if (await ensureLocalConvFile(convPath(id, true))) return { archived: true, format: 'old' };
  return { archived: false, format: null };
}

// Just the metadata object, whichever format the conversation is stored in — no
// messages read (a legacy .json carries both, the new format keeps meta tiny).
// null when the conversation isn't on disk yet or the file is unreadable.
async function readConvMeta(id) {
  const loc = await convLocation(id);
  if (!loc.format) return null;
  const p = loc.format === 'new' ? metaPath(id, loc.archived) : convPath(id, loc.archived);
  try { return JSON.parse(await opfs.read(p)); } catch (_) { return null; }
}
// The conversation's stored title ('' when unknown) — for callers that only need
// the name, e.g. the completion notification.
async function convTitle(id) { const m = await readConvMeta(id); return (m && m.title) || ''; }

// Unified loader → { id, title, updated, pinned, archived, compaction, todos,
// usage, messages, _format } or null. Callers don't care about on-disk format.
async function readConvData(id) {
  const loc = await convLocation(id);
  await ensureLocalConvFile(loc.format === 'new' ? jsonlPath(id, loc.archived) : convPath(id, loc.archived));
  if (loc.format === 'new') {
    let meta = {}; try { meta = JSON.parse(await opfs.read(metaPath(id, loc.archived))); } catch {}
    let messages = []; try { messages = await readConvJsonl(jsonlPath(id, loc.archived)); } catch {}
    return { ...meta, id, archived: loc.archived, messages, _format: 'new' };
  }
  if (loc.format === 'old') {
    let data; try { data = JSON.parse(await opfs.read(convPath(id, loc.archived))); } catch { return null; }
    migrateCompactionData(data);
    data.id = id; data.archived = loc.archived; data._format = 'old';
    if (!Array.isArray(data.messages)) data.messages = [];
    return data;
  }
  return null;
}

// Per-conversation prompt-cache key (OpenRouter session_id). Generated once as
// <random>-<convId> and persisted in the conversation meta so it stays stable
// across turns, refreshes, and devices — without it, every send regenerates
// the id and the cached system+history prefix is recomputed from scratch.
// Duplicates/rewinds behave correctly for free: duplicateConv writes a clean
// meta (no session_id) so the copy gets its own key; rewind keeps the same
// conversation's meta, so it reuses the same key.
function newSessionId(convId) {
  return (Math.random().toString(36).slice(2, 10)) + '-' + (convId || 'unknown');
}
async function ensureSessionId(convId) {
  if (!convId) return null;
  // OPFS can be BLOCKED by the browser (Firefox SecurityError on getDirectory
  // with strict cookie/tracking settings). session_id is only the OpenRouter
  // prompt-cache key - losing its persistence must never kill the send, so any
  // storage failure degrades to an in-memory sid for this session.
  // Held on the stream once known: saveConv writes it into the meta (it runs
  // concurrently with the send's config build, so a separate meta write here could
  // race it and lose the id).
  const _st0 = convStreams.get(convId);
  if (_st0 && _st0._sessionId) return _st0._sessionId;
  try {
    const loc = await convLocation(convId);
    const mp = metaPath(convId, loc.archived);
    let meta = null;
    try { meta = JSON.parse(await opfs.read(mp)); } catch {}
    if (meta && meta.session_id) { if (_st0) _st0._sessionId = meta.session_id; return meta.session_id; }
    const sid = newSessionId(convId);
    if (_st0) {
      // The stream's save chain persists it (and a pending lite flag) — no direct write.
      _st0._sessionId = sid;
      // Mid-send the turn's own save follows and carries it; otherwise save it now.
      if (_st0.messages.length && !_st0.generating) saveConv(convId, { touchUpdated: false }).catch(() => {});
      return sid;
    }
    // Defer stub-meta creation: if the conversation has no meta yet AND no
    // persisted messages, don't write a meta-only stub (it can outlive the body
    // and leave an orphan meta invisible/rotten in the sidebar). Return the
    // in-memory sid; the first real saveConv persists it.
    const st = convStreams.get(convId);
    const hasBody = st ? st.messages.length > 0 : false;
    if (!meta && !hasBody) return sid;
    const updated = Object.assign({}, meta || {}, { id: convId, session_id: sid });
    // A >>> lite toggle on a brand-new conversation (no meta yet) is honored here:
    if (liteMetaCache.get(convId) === true) updated.lite = true;
    await opfs.write(mp, JSON.stringify(updated));
    Sandpie.events.emit('file:changed', mp);
    return sid;
  } catch (e) {
    console.warn('[sandpie] OPFS unavailable for session_id (storage blocked?):', e && e.name, e && e.message);
    return newSessionId(convId);
  }
}

// Lightweight list row. New format → read only the tiny meta file. Legacy → read
// the whole .json (unavoidable until it migrates).
async function readConvMetaRow(id, archived, format) {
  try {
    if (format === 'new') {
      const meta = JSON.parse(await opfs.read(metaPath(id, archived)));
      return { id: meta.id || id, title: meta.title || '(no title)', updated: meta.updated || '', pinned: !!meta.pinned, archived, projectId: meta.projectId || null, projectRoot: meta.projectRoot || null, folder: meta.folder || null, pcFolder: meta.pcFolder || null, routine: meta.routine || null, routineLastRun: meta.routineLastRun || null };
    }
    const data = JSON.parse(await opfs.read(convPath(id, archived)));
    return { id: data.id || id, title: data.title || '(no title)', updated: data.updated || '', pinned: !!data.pinned, archived, projectId: data.projectId || null, projectRoot: data.projectRoot || null, folder: data.folder || null, pcFolder: data.pcFolder || null };
  } catch { return null; }
}

// Hydrate-then-read support (archive-dehydration step 3): conversation files may
// exist only in the cloud (body purged locally). Fetch one into OPFS; false when
// it isn't local AND isn't in the cloud (or the cloud is unreachable) —
// callers degrade to today's behavior, never lose data.
async function ensureLocalConvFile(p) {
  try { if (await opfs.exists(p)) return true; } catch {}
  try {
    const sp = window.Sandpie && Sandpie.syncProvider && Sandpie.syncProvider();
    if (!sp || !sp.hydrate) return false;
    // Ask for the file itself (false = not in the cloud either); no folder listing first.
    return !!(await sp.hydrate(p));
  } catch (_) { return false; }
}

// Is a conversation body in the cloud? true = it is there, or the cloud could not be asked
// (so a missing local copy is only not downloaded yet); false = nowhere (no cloud, or not in it).
async function _convBodyInCloud(p) {
  try {
    const sp = window.Sandpie && Sandpie.syncProvider && Sandpie.syncProvider();
    if (!sp || !sp.cloudStat) return false;
    const e = await sp.cloudStat(p);
    return !!(e && e.kind === 'file');
  } catch (_) {
    // The cloud could not be asked (offline, an error): unsure must read as "it is there",
    // so the callers refuse to write instead of replacing a history they cannot see.
    return true;
  }
}
// ---- Secrets: rewrite stored history (modules/secrets.js drives it) ---------------
// Values saved in the vault are replaced by {{secret:NAME}} in the conversation FILES
// too, not only in what is sent each turn. Every string in every message (and in the
// meta: title, preview) goes through opts.redact. Rules:
//   - a conversation that is generating, or that another tab owns (writer lock), is
//     skipped and retried on the next sweep;
//   - one loaded in this tab is redacted IN MEMORY and rewritten from there (so a
//     later full save can't put the value back);
//   - the rest are rewritten at the file level, under the writer lock;
//   - opts.planFor/markClean (files) and planForMsg/markMsgClean (loaded messages) let
//     the caller skip what it already checked, or check only part of it;
//   - opts.all also downloads conversations that are only in the cloud (archived ones).
async function _secDeep(v, redact) {
  if (typeof v === 'string') return v.length >= 6 ? await redact(v) : v;
  if (Array.isArray(v)) { let ch = false; const out = []; for (const x of v) { const y = await _secDeep(x, redact); if (y !== x) ch = true; out.push(y); } return ch ? out : v; }
  if (v && typeof v === 'object') { let ch = false; const out = {}; for (const k of Object.keys(v)) { const y = await _secDeep(v[k], redact); if (y !== v[k]) ch = true; out[k] = y; } return ch ? out : v; }
  return v;
}
async function secretsSweep(opts) {
  const o = opts || {};
  const redact = o.redact;
  const stats = { checked: 0, changed: 0, skipped: 0 };
  if (typeof redact !== 'function') return stats;
  const groups = new Map();   // id -> { archived, files: Set(path) }
  const add = (dir, archived, name) => {
    const m = /^(.+?)(\.jsonl|\.meta\.json)$/.exec(name); if (!m) return;
    const g = groups.get(m[1]) || { archived, files: new Set() }; g.files.add(dir + '/' + name); groups.set(m[1], g);
  };
  // Metas still in the old place move first: the paths collected below are then final, and
  // no rewrite here can land on a file the chat list is moving at the same moment.
  try { await adoptOldMetas(); } catch (_) {}
  for (const [dir, archived] of [[CONV_DIR, false], [META_DIR, false], [ARCHIVED_DIR, true]]) {
    let es = []; try { es = await opfs.listDir(dir); } catch (_) {}
    for (const e of es) if (e.kind === 'file') add(dir, archived, e.name);
    if (o.all) {
      try {
        const sp = Sandpie.syncProvider && Sandpie.syncProvider();
        let idx = null;
        if (sp && sp.lsDir) idx = await sp.lsDir(dir, { recursive: false });   // throws on failure: no index fallback
        if (idx) for (const rel of Object.keys(idx)) if (rel.startsWith(dir + '/') && !rel.slice(dir.length + 1).includes('/') && idx[rel].kind === 'file') add(dir, archived, rel.slice(dir.length + 1));
      } catch (_) {}
    }
  }
  let n = 0;
  for (const [id, g] of groups) {
    n++; if (o.onProgress) { try { o.onProgress(n, groups.size); } catch (_) {} }
    const s = convStreams.get(id);
    if (s && (s.generating || s._bodyUnavailable)) { stats.skipped++; continue; }
    const held = _convWriterLocks.has(id);
    if (!(await acquireConvWriterLock(id))) { stats.skipped++; continue; }
    try {
      if (s && Array.isArray(s.messages) && s.messages.length) {
        stats.checked++;
        let changed = false;
        for (let i = 0; i < s.messages.length; i++) {
          const red = o.planForMsg ? o.planForMsg(s.messages[i]) : redact;   // null = checked already
          if (!red) continue;
          const m2 = await _secDeep(s.messages[i], red);
          if (m2 !== s.messages[i]) { s.messages[i] = m2; changed = true; }
          if (o.markMsgClean) o.markMsgClean(s.messages[i]);
        }
        // Its meta is rebuilt from the stream on every save, so the stream's own copies of
        // meta fields must be swept too (an open chat kept writing `{{secret:PWD_3E95}}
        // Dropbox\…` back into its touched-files list after the file on disk was fixed).
        let metaChanged = false;
        for (const f of ['filesTouched', 'pcFolder', 'folder']) {
          if (s[f] == null) continue;
          const v2 = await _secDeep(s[f], redact);
          if (v2 !== s[f]) { s[f] = v2; metaChanged = true; }
        }
        if (changed) await rewriteConvJsonl(id, g.archived, s.messages);
        if (changed || metaChanged) { await saveConv(id, { touchUpdated: false }).catch(() => {}); stats.changed++; }
        continue;
      }
      for (const path of g.files) {
        let text = null;
        try { text = await opfs.read(path); } catch (_) { if (o.all && await ensureLocalConvFile(path)) { try { text = await opfs.read(path); } catch (_) {} } }
        if (text == null) continue;
        stats.checked++;
        // plan: null = clean; else chars before `from` need only `prefix` (null = none)
        const plan = o.planFor ? o.planFor(path, text) : { from: 0, prefix: null, redact };
        if (!plan) continue;
        let out = text;
        if (path.endsWith('.jsonl')) {
          const lines = text.split('\n'); let ch = false, pos = 0;
          for (let i = 0; i < lines.length; i++) {
            const end = pos + lines[i].length; pos = end + 1;
            const red = end <= plan.from ? plan.prefix : plan.redact;
            if (!red) continue;
            const t = lines[i].trim(); if (!t) continue;
            let obj; try { obj = JSON.parse(t); } catch (_) { continue; }
            const o2 = await _secDeep(obj, red);
            if (o2 !== obj) { lines[i] = JSON.stringify(o2); ch = true; }
          }
          if (ch) out = lines.join('\n');
        } else {
          const red = text.length <= plan.from ? plan.prefix : plan.redact;
          let obj = null; if (red) { try { obj = JSON.parse(text); } catch (_) {} }
          if (obj) { const o2 = await _secDeep(obj, red); if (o2 !== obj) out = JSON.stringify(o2); }
        }
        if (out !== text) {
          await opfs.write(path, out);
          Sandpie.events.emit('file:changed', path);
          stats.changed++;
        }
        if (o.markClean) o.markClean(path, out);
      }
    } catch (e) { console.warn('[secrets] history sweep failed for', id, e && e.message); stats.skipped++; }
    finally { if (!held && !convStreams.has(id)) releaseConvWriterLock(id); }
  }
  return stats;
}

async function rewriteConvJsonl(id, archived, messages) {
  const p = jsonlPath(id, archived);
  await opfs.write(p, _serializeJsonl(messages || []));
  Sandpie.events.emit('file:changed', p);
}
// `persisted` = lines that should already be in the file. Conversation bodies
// are on-demand, so the local copy may have been cleaned up while the chat sat
// open: fetch it first. Appending to a missing file would create one holding
// only the tail, and sync would upload it over the full history — so when the
// fetch fails, throw (the save is skipped; the messages stay in memory and the
// next save retries).
async function appendConvMessages(id, archived, msgs, persisted = 0) {
  if (!msgs || !msgs.length) return;
  const p = jsonlPath(id, archived);
  if (persisted > 0 && !(await opfs.exists(p)) && !(await ensureLocalConvFile(p))) {
    throw new Error('conversation file not on this device and could not be fetched: ' + p);
  }
  await opfs.append(p, _serializeJsonl(msgs));
  Sandpie.events.emit('file:changed', p);
}
// ---- Pane manager: the ONLY code that knows which chat is on screen ----------------
// (desktop/test/screen-chat-meter.mjs counts reads of the screen anywhere else.)
// The pane element of a composer: 'main' -> #messages, 'side' -> #messagesSide.
function _paneEl(which) { return which === 'side' ? $('messagesSide') : $('messages'); }
// Is this chat the focused one? For display only (sidebar highlight, menu wording).
function _isFocusedConv(id) { return !!id && id === activeConvId; }
// The chat for a composer's pane, created when the pane is empty. handleSubmit focuses
// that pane before sending, so a new chat is created for (and focused in) that pane.
async function _ensurePaneConv(pane) {
  const id = pane ? paneConvId(pane) : '';
  if (id) return id;
  await ensureActiveConv();
  return activeConvId;
}
async function ensureActiveConv() {
  if (activeConvId) return;
  activeConvId = _takeReservedConvId() || newConvId();
  localStorage.setItem('sandpie-active-conv', activeConvId);
}
async function saveActiveConv() { return saveConv(activeConvId, { touchUpdated: false }); }
// Throttled mid-turn persistence. The final saveConv only runs when a turn ends,
// so a crash/tab-close mid-turn used to lose every round streamed since the last
// user message. Persist committed rounds as they arrive (bindMessage → here),
// coalesced to at most one write per conversation per ~1.2s. touchUpdated:false
// keeps the sidebar timestamp stable until the turn actually completes; the
// byte-identical no-op guard in saveConv absorbs redundant ticks.
const _incSaveTimers = new Map();
function scheduleIncrementalSave(convId) {
  if (!convId || _incSaveTimers.has(convId)) return;
  _incSaveTimers.set(convId, setTimeout(() => {
    _incSaveTimers.delete(convId);
    saveConv(convId, { touchUpdated: false }).catch(() => {});
  }, 1200));
}
function flushIncrementalSave(convId) {
  const t = _incSaveTimers.get(convId);
  if (t) { clearTimeout(t); _incSaveTimers.delete(convId); }
}
// ── Cross-TAB single-writer lock per conversation ───────────────────────────
// The save chain below serializes saves within ONE tab, but two tabs (or a
// reload racing a not-yet-dead tab) each hold their own persistedCount and both
// append — duplicating whole history blocks in the JSONL (seen in the wild:
// ptruyol 2026-08-28, 42% of a 446-message conversation was byte-identical
// duplicates). Web Locks arbitrate: the first tab to mount or save a
// conversation becomes its writer for the tab's lifetime (locks auto-release on
// tab close); other tabs view read-only — sends are refused and saves skipped.
// Fail-open when the API is missing so a single-tab session never regresses.
const _convWriterLocks = new Map();   // convId → release() while this tab holds the lock
const _convLockAcquiring = new Map(); // convId → in-flight acquisition Promise<bool> (single-flight)
function _convLockName(id) { return 'sandpie-conv-writer:' + id; }
async function acquireConvWriterLock(convId) {
  if (!convId || typeof navigator === 'undefined' || !navigator.locks || !navigator.locks.request) return true;
  if (_convWriterLocks.has(convId)) return true;
  // SINGLE-FLIGHT: one tab calls this from mount, send, AND save, often before
  // the first call's lock callback has populated _convWriterLocks. Without
  // coalescing, each call issues its OWN navigator.locks.request with
  // ifAvailable:true; the first grabs the (tab-lifetime) lock and every later
  // concurrent request sees it as unavailable → resolves FALSE → the tab wrongly
  // decides "another tab owns this", skips the save / refuses the send, and the
  // just-generated reply is never persisted (vanishes on the next render). Share
  // ONE acquisition across all concurrent callers so the whole tab agrees.
  if (_convLockAcquiring.has(convId)) return _convLockAcquiring.get(convId);
  const p = (async () => {
    try {
      return await new Promise((resolve) => {
        navigator.locks.request(_convLockName(convId), { ifAvailable: true }, (lock) => {
          if (!lock) { resolve(false); return; }
          resolve(true);
          // Returned promise keeps the lock held until releaseConvWriterLock().
          return new Promise((release) => { _convWriterLocks.set(convId, release); });
        }).catch(() => resolve(true));   // request itself failed → fail open
      });
    } catch (_) { return true; }
  })().finally(() => _convLockAcquiring.delete(convId));
  _convLockAcquiring.set(convId, p);
  return p;
}
function releaseConvWriterLock(convId) {
  const release = _convWriterLocks.get(convId);
  if (release) { _convWriterLocks.delete(convId); try { release(); } catch (_) {} }
}
// Read-only notice. DOM-guarded (not flag-guarded): the cold-load path calls
// renderConversation AFTER the mount-time acquire resolves, wiping the host —
// so the notice must be re-assertable and idempotent against what's on screen.
function _notifyReadOnlyConv(s) {
  if (!s || !s.host) return;
  if (s.host.querySelector('.conv-readonly-note')) return;
  const el = addMsg('err', 'This conversation is owned by another open tab or window — viewing read-only here. Close it there (or close that tab) and try again.', s.host);
  if (el && el.classList) el.classList.add('conv-readonly-note');
}

// Serialize saves per conversation. saveConv is async (convLocation + opfs
// append), and two concurrent calls — the ~1.2s incremental timer racing the
// turn-end save in sendSingle's finally — could BOTH read the same
// persistedCount and append the same tail, duplicating a whole round in the
// JSONL (seen in the wild: identical tool_call ids, same [rN] results twice).
// Chaining per conv makes each save see the previous one's persistedCount.
const _saveChains = new Map();
function saveConv(convId, opts = {}) {
  const prev = _saveChains.get(convId) || Promise.resolve();
  const next = prev.then(() => _saveConv(convId, opts)).catch((e) => console.warn('[sandpie] saveConv failed:', e && e.message));
  _saveChains.set(convId, next);
  return next;
}
async function _saveConv(convId, { touchUpdated = true } = {}) {
  if (!convId) return;
  const s = convStreams.get(convId);
  const msgs = s ? s.messages : null;   // this chat's own list only
  if (!msgs) return;
  // Empty: nothing to save for a new chat, but a chat rewound to nothing must write
  // that (its file still holds what was rewound, and a reload brought it back).
  if (!msgs.length && !(s && s.persistedCount > 0)) return;

  // Another tab owns this conversation: writing would append our (stale) tail
  // after its rounds, duplicating history — the exact corruption the writer
  // lock exists to stop. Skip; the owner tab is persisting its own copy.
  if (!(await acquireConvWriterLock(convId))) {
    console.warn('[sandpie] save skipped — conversation is owned by another tab:', convId);
    if (s) _notifyReadOnlyConv(s);
    return;
  }

  const loc = await convLocation(convId);
  const archived = loc.archived;

  // Previous metadata + the raw meta bytes (for a no-op guard). For a legacy conv
  // we read its .json ONCE here to carry title/created/usage forward; the write
  // below migrates it to the new pair (the old .json is left as a frozen backup).
  let prevMeta = null, prevMetaRaw = null;
  if (loc.format === 'new') { try { prevMetaRaw = await opfs.read(metaPath(convId, archived)); prevMeta = JSON.parse(prevMetaRaw); } catch {} }
  else if (loc.format === 'old') { try { prevMeta = JSON.parse(await opfs.read(convPath(convId, archived))); } catch {} }

  // How many messages are already in the JSONL on disk. null on a freshly-created
  // or legacy-loaded stream → treat as 0 so the first save writes them all.
  if (s && s.persistedCount == null) s.persistedCount = (loc.format === 'new') ? msgs.length : 0;
  const persisted = s ? s.persistedCount : (loc.format === 'new' ? msgs.length : 0);

  // Append the new tail, or rewrite when history was truncated (rewind) or a full
  // rewrite was requested. A legacy conv (persisted 0, no jsonl) migrates via the
  // append-from-0 path, which creates the .jsonl with every message.
  // History that could not be downloaded when the chat opened: the stream holds
  // none of it, so any write here would replace it. Save nothing until a reopen
  // loads it (loadConv clears the flag).
  if (s && s._bodyUnavailable) throw new Error('conversation history not downloaded; not saving: ' + convId);
  // Body missing locally but messages were already persisted. Conversation bodies
  // are on demand, so usually it is only in the cloud: fetch it, then append as
  // usual (a rewrite from memory would drop lines another device appended). Only
  // a true orphan — a meta whose body exists nowhere — is rewritten from memory,
  // which self-heals it into a visible conversation.
  let forceRewrite = !!(s && s._forceJsonlRewrite);
  const jp = jsonlPath(convId, archived);
  if (!forceRewrite && persisted > 0 && loc.format === 'new' && !(await opfs.exists(jp)) && !(await ensureLocalConvFile(jp))) {
    if (await _convBodyInCloud(jp)) throw new Error('conversation file not on this device and could not be fetched: ' + jp);
    forceRewrite = true;
  }
  if (forceRewrite || persisted > msgs.length) {
    await rewriteConvJsonl(convId, archived, msgs);
  } else if (persisted < msgs.length) {
    await appendConvMessages(convId, archived, msgs.slice(persisted), persisted);
  }
  if (s) { s.persistedCount = msgs.length; s._forceJsonlRewrite = false; }

  // Build + write the (tiny) meta. Guarded so a no-op save (e.g. saveActiveConv on
  // focus switch) writes nothing and emits no spurious file:changed → no the cloud churn.
  // A routine's conversation (routines.js) is born named after the routine.
  const rInit = !prevMeta && s && s._routineInit;
  const meta = {
    id: convId,
    title: (prevMeta && prevMeta.title) || (rInit && rInit.title) || _deriveTitle(msgs),
    created: (prevMeta && (prevMeta.created || prevMeta.updated)) || new Date().toISOString(),
    updated: touchUpdated ? new Date().toISOString() : ((prevMeta && prevMeta.updated) || new Date().toISOString()),
    pinned: prevMeta ? !!prevMeta.pinned : false,
    msgCount: msgs.length,
  };
  const comp = s ? s.compaction : (prevMeta && prevMeta.compaction);
  const todos = s ? s.todos : (prevMeta && prevMeta.todos);
  if (comp) meta.compaction = comp;
  if (todos) meta.todos = todos;
  // the fold ladder's sticky folds + tokens-per-char ratio (sandpie-worker.js _ladderClimb)
  const lad = s ? s.ladder : (prevMeta && prevMeta.ladder);
  if (lad && ((lad.folds && lad.folds.length) || lad.ratio)) meta.ladder = lad;
  const filesT = s ? s.filesTouched : (prevMeta && prevMeta.filesTouched);
  if (filesT && filesT.length) meta.filesTouched = filesT;
  // Artifact thumbnails (captured HTML previews) live in the conv meta so they
  // travel/sync with the conversation and replay without re-capturing.
  const thumbs = s ? s.artifactThumbs : (prevMeta && prevMeta.artifactThumbs);
  if (thumbs && Object.keys(thumbs).length) meta.artifactThumbs = thumbs;
  if (prevMeta && prevMeta.usage) meta.usage = prevMeta.usage;
  // Persist the last-turn timer snapshot so it survives refresh and can be
  // rebuilt by rebuildSettledTimer on cold load.
  if (s && s.lastTurn) meta.lastTurn = s.lastTurn;
  // Keep the stable cache key across saves; otherwise the first save after
  // ensureSessionId() rewrites meta and would drop session_id.
  if (prevMeta && prevMeta.session_id) { meta.session_id = prevMeta.session_id; if (s && !s._sessionId) s._sessionId = prevMeta.session_id; }
  else if (s && s._sessionId) meta.session_id = s._sessionId;   // minted by ensureSessionId, not yet stored
  // Fast mode chosen on a chat before it existed (liteMetaCache) — or stored earlier.
  { const lt = liteMetaCache.has(convId) ? liteMetaCache.get(convId) : (prevMeta && prevMeta.lite); if (lt) meta.lite = true; }
  // Same reason: meta is rebuilt from scratch here, so the "this title is real,
  // don't auto-title over it" flag (set by renameConv / maybeAutoTitle) has to be
  // carried forward — otherwise every save would make the conversation eligible
  // for auto-titling again.
  if (prevMeta && prevMeta.titleLocked) meta.titleLocked = true;
  // Routine link (routines.js): which routine this conversation belongs to and when it
  // last ran. Carried forward like titleLocked; unregistering removes it via updateConvFile.
  if (prevMeta && prevMeta.routine) { meta.routine = prevMeta.routine; if (prevMeta.routineLastRun) meta.routineLastRun = prevMeta.routineLastRun; }
  else if (rInit) { meta.routine = rInit.routine; meta.routineLastRun = rInit.lastRun; meta.titleLocked = true; }
  // The conversation's project folder (absolute cloud path + namespace): meta is
  // rebuilt from scratch here, so carry it forward, preferring a warm stream's value.
  const projRoot = (s && s.projectRoot) || (prevMeta && prevMeta.projectRoot);
  if (projRoot) {
    meta.projectRoot = projRoot;
    meta.projectNs = (s && s.projectNs) || (prevMeta && prevMeta.projectNs) || 'home';
  }
  // The conversation's folder in the workspace ("projects/acme", folders.js): synced
  // with the conversation, unlike a folder on the PC. An explicit pick in this tab
  // (s._folderSet, including "no folder") wins over the stored value.
  const wsFolder = (s && s._folderSet) ? (s.folder || null) : ((s && s.folder) || (prevMeta && prevMeta.folder) || null);
  if (wsFolder) meta.folder = wsFolder;
  // …and its folder on a PC ({ device, path }): only that PC works in it, but every device
  // groups the chat under that project. Same precedence as meta.folder.
  const pcFolder = (s && s._folderSet) ? (s.pcFolder || null) : ((s && s.pcFolder) || (prevMeta && prevMeta.pcFolder) || null);
  if (pcFolder) meta.pcFolder = pcFolder;
  // PER-CONVERSATION provider: carried forward like projectRoot (meta is rebuilt
  // from scratch on every save). null → the catalog default applies.
  // Stale-save guard: the stream value only wins when THIS tab explicitly picked
  // it (setProviderId sets _provDirty). Otherwise another tab/browser may have
  // written a fresher providerId to meta.json since our stream loaded — the fresh
  // meta value must win, so a background save can't silently revert that change.
  let provId;
  if (s && s._provDirty) { provId = s.providerId || null; s._provDirty = false; }
  else provId = (prevMeta && prevMeta.providerId) || (s && s.providerId) || null;
  if (provId) meta.providerId = provId;
  // PER-CONVERSATION project: carried forward like providerId (meta is rebuilt
  // from scratch on every save). null → projectless.
  let projId;
  if (s && s._projDirty) { projId = s.projectId || null; s._projDirty = false; }
  else projId = (prevMeta && prevMeta.projectId) || (s && s.projectId) || null;
  if (projId) meta.projectId = projId;
  // PER-CONVERSATION reasoning effort: carried forward like providerId (meta is
  // rebuilt from scratch on every save). null → the app default applies.
  let rsnLvl;
  if (s && s._rsnDirty) { rsnLvl = s.reasoningLevel || null; s._rsnDirty = false; }
  else rsnLvl = (prevMeta && prevMeta.reasoningLevel) || (s && s.reasoningLevel) || null;
  if (rsnLvl) meta.reasoningLevel = rsnLvl;
  // Artifact-dock round watermark: carried forward like reasoningLevel.
  if (s && s.dockRoundStart) meta.dockRoundStart = s.dockRoundStart;
  // Paths touched by tools in this conversation (from augmentations.js)
  const convPaths = (typeof SandpieAugmentations !== 'undefined' && SandpieAugmentations.getConvPaths)
    ? SandpieAugmentations.getConvPaths(convId)
    : (prevMeta && prevMeta.paths) || [];
  if (convPaths && convPaths.length) meta.paths = convPaths;

  const metaStr = JSON.stringify(meta);
  if (metaStr !== prevMetaRaw) {
    await opfs.write(metaPath(convId, archived), metaStr);
    Sandpie.events.emit('file:changed', metaPath(convId, archived));
  }

  await refreshConversationList();
  refreshPaneBars();
}
// show_artifact calls seen during history replay, keyed by tool-call id; the
// matching tool RESULT decides whether the artifact actually renders (a
// blocked call renders nothing — same contract as the live path).
const _histArtifacts = new Map();

// ---- Local-file references in replies --------------------------------------
// A reply's file references become links ONLY when the file is found and exists — a
// broken link is never shown. Found means: wherever it can be opened from here, in order
//   1) the chat's touched files (cards), 2) the chat's folder (PC / workspace / Dropbox),
//   3) the workspace (local or in the cloud index), 4) an absolute path (C:\…, or /… in
//   Dropbox), 5) an absolute path that appeared in the chat's tool calls or results
//   (e.g. a temporary clone the model worked in), 6) a unique match in the workspace.
// Each candidate is checked to exist before it counts. Nothing found → the text stays
// plain (code stays code; a relative <a href> loses its href). Re-checked at click: a
// file deleted since then is looked for again, and the link goes away if it is gone.
//   <img src="…">  (markdown ![](path)) → loads the real file, same search
//   <a href="…">, <code>…</code>        → click opens it in the viewer
// Idempotent (data-lr-done) so the streaming repaint can call it every tick.
const _lrBlobUrls = new Map();   // resolved key → blob URL (session cache)
const _LR_PATHISH = /^[\p{L}\p{N}._\-][\p{L}\p{N}._\- ()]*(?:\/[\p{L}\p{N}._\- ()]+)*\.[A-Za-z0-9]{1,8}$/u;   // rel path or bare name.ext
const _LR_WINABS = /^[A-Za-z]:[\\/](?:[^\\/:*?"<>|\r\n]+[\\/])*[^\\/:*?"<>|\r\n]+\.[A-Za-z0-9]{1,8}$/;
const _LR_IMG_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon' };
function _lrNorm(p) {
  p = String(p || '').trim();
  try { p = decodeURIComponent(p); } catch (_) {}
  return p.replace(/^\.\//, '').replace(/^\/?files\//, '').replace(/^opfs:\/\//, '').replace(/^\/+/, '');
}
// Command-like code spans (python3 x.py, cd dir, git status...) are NOT file
// references — the old regex happily matched them and the viewer then errored.
const _LR_CMDISH = /^(?:python3?|pip3?|node|npm|npx|git|cd|ls|cat|head|tail|grep|sed|awk|curl|wget|ssh|scp|cp|mv|rm|mkdir|touch|chmod|bash|sh|source|export|echo|sudo|make|cargo|docker)\b|\s(?:--?[A-Za-z]|&&|\|\||\|)/;
// Is this text a file reference worth looking for?
function _lrEligible(raw) {
  const t = String(raw || '').trim();
  if (!t || t.length > 400 || _LR_CMDISH.test(t)) return false;
  return _LR_WINABS.test(t) || _LR_PATHISH.test(_lrNorm(t));
}
// Does a workspace path exist (on this device, or in the cloud of an on-demand workspace)?
async function _lrWsExists(p) {
  try { if (await opfs.exists(p)) return true; } catch (_) {}
  try { const sp = Sandpie.syncProvider && Sandpie.syncProvider(); if (!sp || !sp.cloudStat) return false; const e = await sp.cloudStat(p); return !!(e && e.kind === 'file'); } catch (_) { return false; }
}
const _lrExists = (key, conv) => (opfs.located && opfs.located.is(key)) ? opfs.located.exists(key, conv) : _lrWsExists(key);   // conv: the link's chat (its PC folder)
// Absolute paths that appeared in the chat's tool traffic, ending in `rel` (either slash
// style) — e.g. a file the model edited in a clone outside the chat folder.
function _lrSeenPaths(s, rel) {
  const out = new Set();
  if (!s || !Array.isArray(s.messages) || !rel) return [];
  const vs = [rel.replace(/\\/g, '/'), rel.replace(/\//g, '\\')];
  for (let i = s.messages.length - 1; i >= 0 && out.size < 6; i--) {
    const m = s.messages[i];
    const parts = [];
    if (m && m.role === 'tool') parts.push(typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''));
    for (const tc of (m && m.tool_calls) || []) parts.push(String((tc.function && tc.function.arguments) || '').replace(/\\\\/g, '\\'));
    for (const text of parts) for (const v of vs) {
      let at = text.indexOf(v);
      while (at >= 0 && out.size < 6) {
        const end = at + v.length;
        const lineStart = text.lastIndexOf('\n', at) + 1;
        const seg = text.slice(Math.max(lineStart, at - 400), end);
        const mm = /[A-Za-z]:[\\/](?:(?![A-Za-z]:[\\/]).)*$/.exec(seg);
        const before = text[at - 1];
        if (mm && (before === '\\' || before === '/') && !/[\r\n]/.test(mm[0])) out.add(mm[0].replace(/\//g, '\\'));
        at = text.indexOf(v, end);
      }
    }
  }
  return [...out];
}
// raw reference → the key it opens from ("pc:<dev>:<abs>", "cloud:<ns>:<abs>" or a
// workspace path), checked to exist; null when it can't be found anywhere.
const _lrFound = new Map();   // conv|raw → { t, p } (short cache: streaming repaints ask often)
// `conv` = the conversation the reference is written in (its touched files and
// folder are searched first). Callers pass the element's own conversation; the
// focused one is only the fallback for a caller with no element.
function _lrFind(raw, conv) {
  conv = conv ? '' + conv : '';   // the link's own chat; no chat = no chat folder to look in
  const ck = conv + '|' + String(raw || '').trim();
  const hit = _lrFound.get(ck);
  if (hit && Date.now() - hit.t < 20000) return hit.p;
  const p = _lrSearch(String(raw || '').trim(), conv).catch(() => null);
  _lrFound.set(ck, { t: Date.now(), p });
  if (_lrFound.size > 500) _lrFound.delete(_lrFound.keys().next().value);
  return p;
}
async function _lrSearch(raw, conv) {
  // A path that was scrubbed ({{secret:NAME}} inside it — pre-guard transcripts) must
  // still resolve: expand placeholders with the page vault before anything keys off
  // the raw. Unknown or retired names stay literal, so the open fails as a plain
  // not-found instead of a mangled path. (The worker's prepare() covers tool calls;
  // this covers the click path, which never goes through the worker.)
  if (raw.includes('{{secret:')) {
    try {
      const K = (window.SandpieSecrets && SandpieSecrets._known) ? SandpieSecrets._known() : [];
      if (K.length) {
        const byName = new Map(K.map((k) => [k.name, k.value]));
        raw = raw.replace(/\{\{secret:([A-Z0-9_]{2,80})\}\}/g, (m, n) => byName.get(n) || m);
      }
    } catch (_) {}
  }
  const s = conv ? (convStreams.get(conv) || null) : null;
  const dev = (window.SandpieFolders && SandpieFolders.deviceId) ? SandpieFolders.deviceId() : '';
  const desk = !!(window.SandpieDesktop && SandpieDesktop.available && SandpieDesktop.available());
  const winAbs = _LR_WINABS.test(raw);
  const rel = winAbs ? '' : _lrNorm(raw);
  const want = (winAbs ? raw : rel).replace(/\\/g, '/');
  const tried = new Set();
  const ok = async (key) => { if (!key || tried.has(key)) return false; tried.add(key); return _lrExists(key, conv); };
  const joinWin = (base, r) => String(base).replace(/[\\/]+$/, '') + '\\' + r.split('/').join('\\');
  // 1) the chat's touched files, newest first
  const ft = s && Array.isArray(s.filesTouched) ? s.filesTouched : [];
  for (let i = ft.length - 1; i >= 0; i--) {
    const fp = ft[i] && ft[i].path; if (!fp) continue;
    const fpn = String(fp).replace(/\\/g, '/');
    if ((fpn === want || fpn.endsWith('/' + want) || fpn.endsWith(':' + want)) && await ok(fp)) return fp;
  }
  if (winAbs) {
    // 4) an absolute PC path
    const k = 'pc:' + dev + ':' + raw.replace(/\//g, '\\');
    return desk && await ok(k) ? k : null;
  }
  // 2) the chat's folder
  let f = null;
  try { f = conv && window.SandpieFolders ? (SandpieFolders.runFolder || SandpieFolders.folderFor)(conv) : null; } catch (_) {}
  if (f && f.kind === 'pc' && desk) { const k = 'pc:' + dev + ':' + joinWin(f.path, rel); if (await ok(k)) return k; }
  if (f && f.kind === 'ws') { const k = String(f.path).replace(/\/+$/, '') + '/' + rel; if (await ok(k)) return k; }
  if (f && f.kind === 'cloud') { const k = 'cloud:' + (f.team ? 'team' : 'home') + ':' + String(f.path).replace(/\/+$/, '') + '/' + rel; if (await ok(k)) return k; }
  // 3) the workspace
  const root = s && s.projectRoot ? String(s.projectRoot).replace(/^\/+|\/+$/g, '') : '';
  for (const k of [root ? root + '/' + rel : '', rel, rel.startsWith('sandpie/') ? '' : 'sandpie/' + rel]) if (k && await ok(k)) return k;
  // 4) an absolute Dropbox path (/Member/sandpie/…, /R+D+I/…)
  if (/^\//.test(String(raw).trim()) && rel.includes('/')) {
    try { const sp = Sandpie.syncProvider && Sandpie.syncProvider(); if (sp && sp.isConnected && sp.isConnected()) for (const ns of ['team', 'home']) { const k = 'cloud:' + ns + ':/' + rel; if (await ok(k)) return k; } } catch (_) {}
  }
  // 5) an absolute path from the chat's tool traffic
  if (desk) for (const abs of _lrSeenPaths(s, rel)) { const k = 'pc:' + dev + ':' + abs; if (await ok(k)) return k; }
  // 6) a unique match in the workspace listing
  if (rel.includes('/')) {
    try {
      const all = opfs.listAll ? await opfs.listAll() : null;
      if (Array.isArray(all)) { const suf = all.filter((p) => p === rel || p.endsWith('/' + rel)); if (suf.length === 1 && await ok(suf[0])) return suf[0]; }
    } catch (_) {}
  }
  return null;
}
// Back-compat handle (tests): the key a reference opens from, or the reference itself.
async function _lrResolve(path) { return (await _lrFind(path)) || path; }
async function _lrBlobUrl(key) {
  if (_lrBlobUrls.has(key)) return _lrBlobUrls.get(key);
  const mime = _LR_IMG_MIME[String(key).split('.').pop().toLowerCase()];
  if (!mime) return null;
  try {
    const bytes = opfs.readBytesHydrating ? await opfs.readBytesHydrating(key) : await opfs.readBytes(key);
    const url = URL.createObjectURL(new Blob([bytes], { type: mime })); _lrBlobUrls.set(key, url); return url;
  } catch (_) { return null; }
}
// Take a reference's link away: code stays code, an <a> keeps its text without a target.
function _lrDemote(el) {
  el.classList.remove('lr-file'); el.removeAttribute('title');
  if (el.tagName === 'A') { el.removeAttribute('href'); el.classList.add('lr-plain'); }
}
async function _lrOpen(el, raw) {
  const how = { from: 'reply-link', clicked: String(raw).slice(0, 200) };
  let key = el.dataset.lrKey || null;
  try {
    // Still there? A file deleted or moved since the reply painted is looked for again.
    if (!key || !(await _lrExists(key, _convOfEl(el)))) {
      const conv = _convOfEl(el);   // the reply's own chat
      _lrFound.delete(conv + '|' + String(raw).trim());
      key = await _lrFind(raw, conv);
      if (!key) {
        _lrDemote(el);
        try { if (opfs._toast) opfs._toast('That file no longer exists', 3500); } catch (_) {}
        if (window.SandpieActivity && SandpieActivity.openFailed) SandpieActivity.openFailed(el.dataset.lrKey || raw, 'gone since the reply was shown', how);
        return;
      }
      el.dataset.lrKey = key;
    }
    try {
      if (window.opfs && opfs.located && opfs.located.is(key)) { await opfs.openFile(key, undefined, Object.assign({}, how, { convId: _convOfEl(el) })); return; }   // reads it from where it lives, through this chat's folder
      await SandpieFileViewer.open(key, undefined, how);
    } catch (e) {
      // A raw Node ENOENT from the bridge reads as a crash; say what it means.
      if (/ENOENT|no such file/i.test(String((e && e.message) || e))) { try { if (opfs._toast) opfs._toast('That file no longer exists where the chat recorded it', 3500); } catch (_) {} return; }
      throw e;
    }
  } catch (e) {
    try { if (window.SandpieActivity && SandpieActivity.openFailed) SandpieActivity.openFailed(key || raw, e, how); } catch (_) {}
  }
}
function hydrateLocalRefs(root) {
  if (!root || !root.querySelectorAll) return;
  const conv = _convOfEl(root);   // the reply's own conversation, not the focused one
  for (const img of root.querySelectorAll('img[src]')) {
    if (img.dataset.lrDone) continue;
    const raw = img.getAttribute('src') || '';
    img.dataset.lrDone = '1';
    if (/^(https?:|data:|blob:)/i.test(raw)) continue;
    if (!_lrEligible(raw) || !_LR_IMG_MIME[_lrNorm(raw).split('.').pop().toLowerCase()]) continue;
    img.removeAttribute('src');   // never let the browser fetch a relative URL
    img.style.maxWidth = 'min(320px, 100%)';
    img.style.maxHeight = '240px';
    _lrFind(raw, conv).then((key) => key ? _lrBlobUrl(key).then((u) => ({ key, u })) : null).then((r) => {
      if (r && r.u) {
        img.src = r.u; img.title = _lrNorm(raw); img.style.cursor = 'pointer'; img.dataset.lrKey = r.key;
        img.onclick = () => _lrOpen(img, raw);
      } else {
        img.alt = '(image not found: ' + _lrNorm(raw) + ')';
      }
    });
  }
  for (const el of root.querySelectorAll('a[href], code')) {
    if (el.dataset.lrDone) continue;
    const isA = el.tagName === 'A';
    if (!isA && el.parentElement && el.parentElement.tagName === 'PRE') continue;   // fenced blocks: leave alone
    const raw = (isA ? (el.getAttribute('href') || '') : (el.textContent || '')).trim();
    if (isA && /^(https?:|mailto:|data:|blob:|#)/i.test(raw)) { el.dataset.lrDone = '1'; continue; }
    if (!_lrEligible(raw)) { if (isA) { el.dataset.lrDone = '1'; _lrDemote(el); } continue; }
    el.dataset.lrDone = '1';
    // A relative <a> must never navigate sandpie away, even before the search answers.
    el.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      if (el.classList.contains('lr-file')) _lrOpen(el, raw);
    });
    _lrFind(raw, conv).then((key) => {
      if (!key) { if (isA) _lrDemote(el); return; }
      el.dataset.lrKey = key;
      el.classList.add('lr-file');
      el.title = 'Open ' + ((opfs.located && opfs.located.is(key)) ? opfs.located.where(key) : key);
    });
  }
}
// A web link in the chat always opens in a new tab: following it in place would navigate
// away from sandpie. Delegated, so links from every render path (streaming, replay) count.
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0) return;
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a || !a.closest('#messages, #messagesSide')) return;
  const href = a.getAttribute('href') || '';
  if (!/^https?:/i.test(href)) return;
  e.preventDefault();
  window.open(a.href, '_blank', 'noopener,noreferrer');
});
/* ---- selection-triggered toolbar on user bubbles ------------------------ */
function getSelectionTextIn(el) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return '';
  const r = sel.getRangeAt(0);
  if (el.contains(r.commonAncestorContainer)) return sel.toString();
  return '';
}
function hideUserSelToolbar(acts) {
  acts.classList.remove('show');
  const sel = window.getSelection();
  if (sel && sel.rangeCount && acts.parentNode && acts.parentNode.contains(sel.getRangeAt(0).commonAncestorContainer)) sel.removeAllRanges();
}
function rewindToUserMessage(div) {
  // Rewind so THIS user message is the last one kept: drop everything after
  // it (its own assistant reply included) and restore its text in the
  // composer — the same end state as ">>> rewind N" from the bottom.
  // The conversation the clicked bubble is in — which may be the pane that does
  // not have the focus — never the focused one.
  const s = convStreams.get(_convOfEl(div));
  if (!s) return;
  const messages = s.messages;   // this conversation's own array (shadows the focused pane's global)
  if (!messages || !messages.length) return;
  const host = div.closest('.conv-host') || s.host;
  if (!host || !host.contains(div)) return;
  // Map the clicked div to its message via the _msg ref bindBubble stamped on
  // every rendered bubble — NOT by counting user divs in the DOM: tool-only
  // turns, hidden images and skipped renders make the DOM order diverge from
  // the messages array, and a miscount truncated the WRONG end (chat wiped).
  let idx = -1;
  const ref = div._msg;
  if (ref) { idx = messages.indexOf(ref); }
  if (idx < 0) {
    // Fallback: last user message (same end state as >>> rewind from the bottom).
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') { idx = i; break; }
    }
  }
  if (idx < 0) return;
  const m = messages[idx];
  let txt = '';
  if (typeof m.content === 'string') txt = m.content;
  else if (Array.isArray(m.content)) txt = m.content
    .filter(p => p && p.type === 'text' && p.text).map(p => p.text).join('\n');
  const removed = messages.length - idx;
  if (!confirm(`Remove the last ${removed} message(s)?`)) return;
  if (s.abort) s.abort.abort();
  messages.length = idx;
  if (s.compaction && idx <= s.compaction.boundary) s.compaction = null;
  if (s.ladder && s.ladder.folds) s.ladder = { ...s.ladder, folds: s.ladder.folds.filter((k) => +k.split(':')[1] < idx) };
  if (s.host) s.host.innerHTML = '';
  renderConversation(messages, s.compaction, s.host);
  const messagesEl = s.host;
  if (messagesEl && shouldAutoScroll(messagesEl)) messagesEl.scrollTop = messagesEl.scrollHeight;
  saveConv(s.id, { touchUpdated: false }).catch(() => {});
  if (txt.trim()) {
    const ta = (s.host && s.host.parentNode && s.host.parentNode.id === 'messagesSide') ? $('inputSide') : $('input');   // the composer of the pane showing this chat
    if (ta) {
      ta.value = txt.trim();
      ta.style.height = 'auto';
      ta.style.height = ta.scrollHeight + 'px';
      ta.focus();
    }
  }
}
document.addEventListener('selectionchange', () => {
  const sel = window.getSelection();
  // Only HIDE when a real (non-collapsed) selection exists somewhere else —
  // a collapsed selection must never close a toolbar that a tap/click opened
  // (this was breaking mobile: the tap's selection collapse fired
  // selectionchange and instantly hid the just-opened toolbar).
  document.querySelectorAll('.msg.user > .msg-actions.show').forEach(acts => {
    const bubble = acts.parentNode.querySelector(':scope > .bubble');
    if (!bubble) { acts.classList.remove('show'); return; }
    if (sel && sel.rangeCount && !sel.isCollapsed && !bubble.contains(sel.getRangeAt(0).commonAncestorContainer)) acts.classList.remove('show');
  });
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
  const node = sel.getRangeAt(0).commonAncestorContainer;
  const bubble = (node.nodeType === 1 ? node : node.parentNode)?.closest?.('.msg.user > .bubble');
  if (!bubble) return;
  const acts = bubble.parentNode.querySelector(':scope > .msg-actions');
  if (acts) acts.classList.add('show');
});

// Click/tap-to-open: a plain click (no text selection) on a message toggles
// its toolbar, so the actions are reachable without selecting text (this is
// the primary path on touch devices, where there is no hover). Only one
// toolbar is open at a time; clicking anywhere else closes it. A click that
// ends a drag-selection is ignored — selectionchange already handled it.
document.addEventListener('click', (e) => {
  if (e.target.closest?.('.msg-actions')) return;
  const msg = e.target.closest?.('.msg.user');
  const openActs = document.querySelectorAll('.msg.user > .msg-actions.show');
  if (!msg) {
    openActs.forEach(a => a.classList.remove('show'));
    return;
  }
  const sel = window.getSelection();
  if (sel && sel.rangeCount && !sel.isCollapsed && msg.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
  const acts = msg.querySelector(':scope > .msg-actions');
  if (!acts) return;
  const wasOpen = acts.classList.contains('show');
  openActs.forEach(a => a.classList.remove('show'));
  if (!wasOpen) acts.classList.add('show');
});

// A routine run (routines.js) opens with a dated divider instead of a user bubble:
// the prompt is the same every run, so it stays folded under the date.
// "20/10/2026 5:17 PM" — the format the user asked for, on every locale.
function _routineStamp(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const p2 = (n) => String(n).padStart(2, '0');
  const h = d.getHours() % 12 || 12;
  return p2(d.getDate()) + '/' + p2(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + h + ':' + p2(d.getMinutes()) + ' ' + (d.getHours() < 12 ? 'AM' : 'PM');
}
function renderRoutineSep(m, host) {
  const r = m._routine || {};
  const det = document.createElement('details');
  det.className = 'msg routine-sep';
  const sum = document.createElement('summary');
  sum.innerHTML = '<span class="rs-line"></span><span class="rs-at"></span><span class="rs-line"></span>';
  sum.querySelector('.rs-at').textContent = _routineStamp(r.at) + (r.changed ? ' · ' + _rT('routine updated') : '');
  sum.title = _rT('Routine run — click to see its instructions');
  const body = document.createElement('div');
  body.className = 'rs-body';
  body.textContent = _convText(m.content);
  det.append(sum, body);
  tgBreak(host);
  appendContent(host, det);
  return det;
}

function renderHistoricalMessage(m, host = null) {
  if (!host) throw new Error('renderHistoricalMessage: no conversation host');
  // STRICT parentage (2026-09-13 follow-up): every caller passes a real host
  // (a conv-host or a detached fragment). A null host used to fall back to the
  // MAIN pane's mounted conversation, so a background conv's replayed history —
  // including its show_artifact cards — spawned inside whatever conv was on
  // screen. Refuse to render without an explicit host instead of misrouting.
  if (!host) return;
  if (m.role === 'user') {
    if (m._loadedImage) return;   // model-only image (load_image); shown in its tool-call box, not as a bubble
    if (m._routine) { renderRoutineSep(m, host); return; }
    const el = addMsg('user', m.content, host);
    // Presentation only: steers precede this turn's already-anchored response.
    // Persisted message order and worker history stay unchanged.
    if (m._steer) {
      const liveReply = host.querySelector(':scope > .msg.assistant.gen-awaiting');
      if (liveReply) host.insertBefore(el, liveReply);
      el._liveBubbleSteer = true;
    }
    bindBubble(el, m);
  } else if (m.role === 'assistant') {
    const contentStr = typeof m.content === 'string' ? m.content :
      m.content.filter(p => p.type === 'text').map(p => p.text).join('');
    // A working round's text is the progress note: a timeline node, never the reply.
    const _working = Array.isArray(m.tool_calls) && m.tool_calls.some(tc => tc && tc.function && tc.function.name !== 'respond');
    if (_working && contentStr && contentStr.trim()) {
      const pe = lpProseEl(host, false);
      (pe.querySelector(':scope > .bubble') || pe).innerHTML = renderMd(contentStr.trim());   // notes carry inline markdown (**bold**, `code`)
      bindBubble(pe, m);
    } else if (contentStr && contentStr.trim() && !(m.finish_reason === 'length' && /^\[reasoning cut at the output cap/.test(contentStr))) {
      // (The worker's own marker for a round whose reasoning hit the output cap is
      // history for the model, not a reply: live turns never paint it either.)
      const div = addMsg('assistant', '', host);
      // Render INTO the bubble span addMsg left empty, so the hover copy
      // strip it appended stays a sibling — historical and live replies
      // keep the same DOM shape (.bubble + .msg-actions).
      const bub = div.querySelector(':scope > .bubble') || div;
      bub.innerHTML = renderMd(contentStr);
      hydrateLocalRefs(div);
      bindBubble(div, m);
    }
    // Saved reasoning (chain of thought) — cloud tool-call turns persist it as
    // m.reasoning. Render it as a collapsed thinking block matching the live
    // <details class="msg think"> shape, so a reloaded conversation reads the
    // same as it streamed.
    if (m.reasoning && m.reasoning.trim()) {
      const det = document.createElement('details');
      det.className = 'msg think done';
      det.open = false;
      const sum = document.createElement('summary');
      sum.textContent = 'Thought';
      const body = document.createElement('div');
      body.className = 'think-body';
      body.textContent = m.reasoning;
      det.append(sum, body);
      appendContent(host, det);
    }
    if (m.tool_calls) {
      for (const tc of m.tool_calls) {
        if (tc.function.name === 'show_artifact') {
          // Defer to the tool RESULT (below) — same contract as the live path,
          // which renders only on the 'artifact:' sentinel. Rendering from the
          // call's args here made a BLOCKED show_artifact (plan-first gate)
          // appear on reload despite never showing live.
          try {
            const { path } = JSON.parse(tc.function.arguments || '{}');
            if (path && tc.id) _histArtifacts.set(tc.id, path);
          } catch (_) {}
        } else if (tc.function.name === 'respond') {
          /* respond(): its text is rendered as the assistant reply bubble from
             m.content above — never as a tool box. */
        } else {
          const tcDiv = addMsg('tool-call', '', host);
          tcDiv.dataset.fname = tc.function.name;
          tcDiv.dataset.tcId = tc.id;
          const box = buildToolBox(tc.function.arguments || '{}', tc.function.name);
          const expanded = tcDiv.querySelector('.tc-expanded');
          if (expanded) {
            expanded.innerHTML = '';
            expanded.appendChild(box);
          }
          renderTcDone(tcDiv, tc.function.name, tc.function.arguments);
          bindBubble(tcDiv, m);
        }
      }
    }
  } else if (m.role === 'tool') {
    const content = String(m.content || '');
    // respond()'s tool ack carries no user-visible output (the reply was rendered
    // from the assistant content) — skip it so it doesn't staple onto another box.
    if (content === '[respond delivered]') return;
    const target = host;
    // show_artifact settles here, exactly like live: render only when the call
    // actually succeeded (a 'Blocked:' result renders nothing).
    if (m.tool_call_id && _histArtifacts.has(m.tool_call_id)) {
      const apath = _histArtifacts.get(m.tool_call_id);
      _histArtifacts.delete(m.tool_call_id);
      if (!content.replace(/^\[r\d+\]\s*/, '').startsWith('Blocked:')) {
        const existing = target.querySelector && target.querySelector('.artifact-wrap[data-artifact-path="' + apath + '"]');
        if (!existing) renderArtifact(host, apath);
      }
      return;
    }
    const toolCalls = target.querySelectorAll('.msg.tool-call');
    // Attach this result to ITS OWN tool call, matched by tool_call_id. The old
    // code matched positionally to the LAST rendered box, so in a turn with
    // several tool calls every result but the last landed on the wrong box (and
    // overwrote it) — e.g. multi-call agent turns like the sandpie_ssh skill,
    // where all but the final call then showed no output. Fall back to the last
    // box only when the id is missing/unmatched (older saved data).
    let tcId = m.tool_call_id || '';
    if (tcId) {
      let ok = false;
      for (const div of toolCalls) if (div.dataset.tcId === tcId) { ok = true; break; }
      if (!ok) tcId = '';
    }
    if (!tcId && toolCalls.length > 0) tcId = toolCalls[toolCalls.length - 1].dataset.tcId;
    // Sentinel checks ignore the citable result-id tag ("[rN] ") the worker
    // prepends to tool results — it lands BEFORE "artifact:"/"image:".
    const sent = content.replace(/^\[r\d+\]\s*/, '');
    if (tcId) {
      if (sent.startsWith('image:')) {
        // Path = everything after 'image:' up to the first newline — caption
        // branches append the caption on following lines after the bare path.
        const path = sent.slice('image:'.length).split('\n')[0].trim();
        if (path) appendToolResultImage(tcId, path, target);
      } else if (sent.startsWith('todos:')) {
        const nl = sent.indexOf('\n');
        const json = sent.slice('todos:'.length, nl < 0 ? undefined : nl);
        let todos = null;
        try { todos = JSON.parse(json); } catch (_) {}
        // Fallback: the persisted 'todos:' JSON may be missing/truncated (a torn
        // JSONL read mid-append, or a pre-fix result cut past 30kB). Render the
        // conversation's restored checklist (meta.todos -> stream.todos) instead
        // of an empty box; resolve from the host's own convId so a side-panel /
        // background load never staples the ACTIVE conv's checklist on.
        if (!(todos && todos.length)) {
          const s = convStreams.get(target && target.dataset ? target.dataset.convId : '');
          if (s && Array.isArray(s.todos) && s.todos.length) todos = s.todos;
        }
        const box = _toolBoxEl(tcId, target);
        if (todos) {
          if (box) { renderTodos(tcId, todos, target); }
          else { target.appendChild(buildTodosView(todos)); }
          tgOnTodos(target, todos);
        }
      } else if (sent.startsWith('answers:')) {
        // Tool result: answered questions. The box already shows the human-readable
        // summary (markToolDone for live turns); here we REMOVE the standalone
        // question card and, for historical replays (no markToolDone), render the
        // summary into the box.
        const nl = sent.indexOf('\n');
        const json = sent.slice('answers:'.length, nl < 0 ? undefined : nl);
        let answers = null;
        try { answers = JSON.parse(json); } catch (_) {}
        const card = target.querySelector('.ask-card[data-ask-tc-id="' + tcId + '"]') || target.querySelector('.ask-card');
        if (card) card.remove();
        if (Array.isArray(answers) && answers.length) renderAnswers(tcId, answers, target);
        else appendToolResult(tcId, content, target);
      } else if (!sent.startsWith('artifact:')) {
        // Full result, untruncated — the user sees exactly what the model sees.
        appendToolResult(tcId, content, target);
        if (m._shot) appendToolResultShot(tcId, m._shot, target);   // a screenshot's saved picture
      }
    }
  }
}
// Render a whole conversation into `host` (default: the active stream's host), every
// message (`compaction`, an old conversation's summary boundary, is ignored).
// After a reload or an aborted turn, an ask() that was never answered leaves a
// dangling empty tool-box (the worker died, the card is gone). Mark those boxes
// with a stale notice so the conversation doesn't look broken, and disable any
// live question card that survived an abort (its worker round-trip is dead).
// Detect an unanswered ask() at the END of a conversation: the newest assistant
// message's last tool call is 'ask' and no tool result followed it. Walks back
// past trailing user messages (a steer typed while the question was pending),
// stops at the first tool result (already answered) or a final assistant text
// (turn completed). The questions come from the tool call's own arguments.
function findPendingAsk(msgs) {
  if (!Array.isArray(msgs) || !msgs.length) return null;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'tool') return null;                        // answered already
    if (m.role === 'user') continue;                           // steer typed while pending
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const last = m.tool_calls[m.tool_calls.length - 1];
      if (last && last.function && last.function.name === 'ask') {
        let questions = null;
        try { questions = JSON.parse(last.function.arguments || '{}').questions; } catch (_) {}
        if (Array.isArray(questions) && questions.length) return { tcId: last.id || '', questions };
      }
      return null;                                             // last tool call wasn't ask
    }
    if (m.role === 'assistant') return null;                   // final text → turn done
  }
  return null;
}

// Answer a question whose original turn died (reload / abort): append the tool
// result to the conversation, persist + render it into the ask box, then RESUME
// the agent loop — the model sees a complete exchange and continues the work.
async function resolveStoredAsk(convId, tcId, answers) {
  if (!convId || !tcId) return;
  const s = ensureStream(convId);
  const toolMsg = { role: 'tool', tool_call_id: tcId, content: 'answers:' + JSON.stringify(answers) };
  s.messages.push(toolMsg);
  await saveConv(convId);
  // Render the result into the DOM (the worker won't re-emit this synthetic
  // message): renderHistoricalMessage's 'answers:' branch removes the card and
  // draws the Q → A summary into the ask box.
  renderHistoricalMessage(toolMsg, s.host);
  _askingConvs.delete(convId);
  refreshConversationList();
  await sendSingle('', s, { resume: true });
}

// Fallback ONLY for genuinely unrecoverable asks (no detectable pending tool_call
// and no card): label the empty box. Surviving cards are re-wired to
// resolveStoredAsk instead of being disabled.
function markStaleAsks(host) {
  const root = host || document;
  for (const box of root.querySelectorAll('.msg.tool-call')) {
    if ((box.dataset.fname || '') !== 'ask') continue;
    const inner = box.querySelector('.tool-box');
    if (!inner) continue;
    if (inner.querySelector('.ask-answered, .tool-result')) continue;   // has a result
    if (root.querySelector('.ask-card')) continue;                       // card still live
    if (inner.querySelector('.ask-stale')) continue;
    const stale = document.createElement('div');
    stale.className = 'ask-stale';
    stale.textContent = '\u2753 Pregunta no respondida \u2014 la generaci\u00f3n se interrumpi\u00f3.';
    inner.appendChild(stale);
  }
}

function renderConversation(msgs, compaction, host = null) {
  if (!host) throw new Error('renderConversation: no conversation host');
  // Tool-call ids → artifact paths are this replay's only: a leftover from another chat's replay
  // could put that chat's card in this one when ids collide ("call_1") (audit P8).
  _histArtifacts.clear();
  // Fresh replay: drop any Task Register state left from a previous render of
  // this target — groups AND the replayed-todos snapshot that titles them.
  const rhost = _tgResolveTarget(host);
  tgReset(rhost);
  // A full replay must start from a CLEAN host. Every caller is a
  // load/rewind/compaction replay of the whole message list, but some reach
  // here racing another load of the same conversation (boot-restore vs a
  // sidebar click, side-pane open vs loadConv) — appending onto the earlier
  // render showed the conversation twice. Only conv hosts are wiped, and the
  // home lists are evacuated first (they can live inside the main-pane host).
  if (rhost && rhost.dataset && rhost.dataset.convId && rhost.firstChild) {
    _evacuateHome(rhost);
    rhost.innerHTML = '';
    // _evacuateHome APPENDS the home lists to the pane (below the host); re-tuck
    // them as the host's first child now so they sit above the replayed messages,
    // not stranded at the bottom of the conversation.
    _placeHome();
  }
  // Resilient replay: the host was ALREADY wiped above, so a throw mid-replay
  // (one malformed message, a renderer edge case) would leave the conversation
  // visually empty — the "rewind wiped the chat" bug. Skip the offending
  // message and keep painting the rest.
  const _replay = (m) => { try { renderHistoricalMessage(m, host); } catch (e) { console.warn('[sandpie] replay skipped a message:', e); } };
  // Every message, always: summaries (compaction) are gone since 2026-11-23, and an old
  // conversation's boundary no longer hides turns: they are all sent again (folded).
  // _bulkReplay: no per-message scroll/layout reads while the history is rebuilt.
  _bulkReplay++;
  try { for (const m of msgs) _replay(m); } finally { _bulkReplay--; }
  // If the stream carries saved todos that never attached to a tool-call box
  // (orphaned by tcId mismatch on replay), append them as a standalone card.
  // Resolve the stream from the conversation being RENDERED (its host carries
  // dataset.convId), not activeStream() — otherwise rendering a non-active conv
  // (side panel, or mid-switch) staples the active conv's checklist onto it.
  const target = host;
  const s = convStreams.get(target.dataset && target.dataset.convId) || null;
  // Persistent pending question: if the newest exchange is an unanswered ask()
  // tool call (survived a reload/abort), re-render the LIVE card so the user can
  // answer hours later. Only when it's unrecoverable does markStaleAsks label
  // the empty box.
  const targetConvId = (target && target.dataset && target.dataset.convId) || (s && s.id) || '';
  const pending = findPendingAsk(s ? s.messages : msgs);
  if (pending && pending.tcId && targetConvId) {
    _askingConvs.add(targetConvId);   // open-then-badge: '?' in the sidebar for this conv
    if (!target.querySelector('.ask-card[data-ask-tc-id="' + pending.tcId + '"]')) {
      renderQuestions(pending.tcId, pending.questions, (result) => {
        let answers = [];
        try { answers = JSON.parse(String(result || '').replace(/^answers:/, '')); } catch (_) {}
        resolveStoredAsk(targetConvId, pending.tcId, answers);
      }, targetConvId);
    }
  } else {
    markStaleAsks(target);
  }
  // Touched-files cards (replaces show_artifact): re-render the conversation's
  // deduped file list at the bottom — newest last, .html/images expanded, the
  // rest collapsed clickable cards. Cards rendered from legacy persisted
  // 'artifact:' results earlier in the replay are deduped away here.
  // Artifact dock: repopulate from the persisted list (closed by default).
  // ALWAYS stamps the chip, even for a conversation with 0 files.
  try { const _pane = target.closest('#messages, #messagesSide');
    if (_pane) { const _slot = _pane.querySelector(':scope > .msg-timer-slot .msg-timer'); _paintDockChip(_slot, s); }
  } catch (_) {}
  if (s && Array.isArray(s.filesTouched) && s.filesTouched.length) {
    try { renderFilesTouched(target, s.filesTouched); } catch (_) {}
  }
  // A caller that wiped the host (clearActiveConvUI — rewind / compaction
  // re-render) destroyed the settled .msg-timer line, and nothing re-creates it:
  // endTotalTimer only fixes the DOM while the tick interval is alive, then nulls
  // stream.timerEl. But the data that built it (timerStart, lastUsage, todos)
  // survives on the stream, so rebuild the ~same .done line here. Skip when a
  // timer already exists (live or settled) — it's only ever needed after a wipe.
  rebuildSettledTimer(target, s);
  // Apply Live Bubble presentation to answers restored from disk as well as
  // newly generated ones. This changes only the DOM; saved content is untouched.
  syncHistoricalLiveBubbles(target);
}

// ── Touched-files surfacing (replaces show_artifact) ───────────────────────
// The worker emits 'files_touched' at turn end: every file the turn wrote,
// deduped, oldest-first. One artifact card per file; only .html and images
// auto-expand inline, everything else starts as the collapsed clickable card.
// Conversation-wide dedupe: a re-touched file's old card is removed and the
// fresh one lands at the bottom (most recently edited last).
const FT_AUTO_EXPAND = new Set(['html', 'htm', 'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp']);
// Files that stay as their own artifact card — the "interesting" deliverables:
// HTML + images auto-expand inline, office/docs render as a collapsed card.
// EVERYTHING ELSE (code, data, csv, json, logs, …) folds into ONE shared bundle
// card (renderFileBundle), from the very first file — see _ftIndividual.
const FT_OFFICE = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf']);
const _ftIndividual = ext => FT_AUTO_EXPAND.has(ext) || FT_OFFICE.has(ext);
// Human-readable label for a bundled file's extension in the bundle's type line.
const _CODE_FILE_LABELS = {
  py: 'Python', js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  ts: 'TypeScript', tsx: 'TypeScript', jsx: 'JavaScript',
  json: 'JSON', jsonl: 'JSONL', md: 'Markdown', markdown: 'Markdown',
  txt: 'text', csv: 'CSV', tsv: 'TSV', yaml: 'YAML', yml: 'YAML',
  toml: 'TOML', ini: 'INI', cfg: 'config', sh: 'shell', bash: 'shell',
  zsh: 'shell', ps1: 'PowerShell', bat: 'batch', css: 'CSS', scss: 'SCSS',
  less: 'LESS', xml: 'XML', c: 'C', h: 'C header', cpp: 'C++', cc: 'C++',
  hpp: 'C++ header', rs: 'Rust', go: 'Go', java: 'Java', rb: 'Ruby',
  php: 'PHP', lua: 'Lua', sql: 'SQL', r: 'R',
  gz: 'gzip', zip: 'zip', tar: 'tar', parquet: 'Parquet', log: 'log',
  bin: 'binary', npy: 'NumPy', npz: 'NumPy', pkl: 'pickle', pickle: 'pickle',
  ipynb: 'notebook', xml2: 'XML',
};
function _codeFileLabel(ext) {
  const e = String(ext || '').toLowerCase();
  return _CODE_FILE_LABELS[e] || (e ? e.toUpperCase() + ' file' : 'file');
}
function mergeFilesTouched(stream, files) {
  if (!stream || !Array.isArray(files) || !files.length) return [];
  const cur = new Map((stream.filesTouched || []).map(f => [f.path, f.ts || 0]));
  for (const f of files) { if (f && f.path) cur.set(f.path, f.ts || Date.now()); }
  stream.filesTouched = [...cur.entries()].sort((a, b) => a[1] - b[1]).map(([path, ts]) => ({ path, ts }));
  return files;
}
// ── Artifact thumbnail provider ────────────────────────────────────────────
// Captured HTML previews cached in the CONVERSATION metadata (stream.artifactThumbs
// → meta.artifactThumbs), keyed by path and file size so a byte change misses and
// re-captures. artifacts.js cards call SandpieArtifactThumbs.hydrate(img, path);
// images/SVG never reach here (they point straight at the file). Captures are
// serialized (one offscreen render at a time) and a debounced meta save persists
// them so they survive reload + sync with the conversation.
const _thumbNorm = (p) => String(p || '').replace(/^\/+/, '').replace(/^files\//, '').replace(/^sandpie\//, '');
let _thumbQueue = Promise.resolve();
function _enqueueThumbCapture(fn) { const r = _thumbQueue.then(fn, fn); _thumbQueue = r.catch(() => {}); return r; }
let _thumbSaveT = null;
// The chats whose thumbnails changed are saved — not the focused one (a card captured
// in a chat that is off screen used to save the focused chat and lose its thumbnail).
const _thumbSaveIds = new Set();
function _scheduleThumbSave(convId) {
  if (convId) _thumbSaveIds.add(String(convId));
  clearTimeout(_thumbSaveT);
  _thumbSaveT = setTimeout(() => {
    const ids = [..._thumbSaveIds]; _thumbSaveIds.clear();
    for (const id of ids) saveConv(id, { touchUpdated: false }).catch(() => {});
  }, 1500);
}
function _downscaleDataUrl(dataUrl, maxW) {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => {
      try {
        const iw = im.naturalWidth || maxW, ih = im.naturalHeight || maxW;
        const scale = Math.min(1, maxW / iw);
        const w = Math.max(1, Math.round(iw * scale)), h = Math.max(1, Math.round(ih * scale));
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(im, 0, 0, w, h);
        resolve(c.toDataURL('image/jpeg', 0.72));
      } catch (_) { resolve(dataUrl); }
    };
    im.onerror = () => resolve(dataUrl);
    im.src = dataUrl;
  });
}
window.SandpieArtifactThumbs = {
  async hydrate(img, path) {
    try {
      // The conversation the card is in, fixed for the whole capture (the focus may
      // move to another conversation while the screenshot is being taken).
      const stream = convStreams.get(_convOfEl(img)); if (!stream) return;
      const key = _thumbNorm(path);
      let size = -1;
      try { const rp = window.resolveArtifactPath ? await window.resolveArtifactPath(key) : key; size = await opfs.getFileSize(rp); } catch (_) {}
      const store = stream.artifactThumbs || (stream.artifactThumbs = {});
      const hit = store[key];
      const same = (h) => h && (size < 0 || h.s === size);
      if (same(hit) && hit.d) { window._applyArtifactShot(img, hit.d); return; }
      if (same(hit) && hit.f) return;   // this version could not be captured: keep the faux page, don't rerun it
      if (!(window.SandpieScreenshot && window.SandpieScreenshot.capture)) return;
      await _enqueueThumbCapture(async () => {
        const st = stream; const cur = (st && st.artifactThumbs && st.artifactThumbs[key]);
        if (same(cur) && cur.d) { window._applyArtifactShot(img, cur.d); return; }
        if (same(cur) && cur.f) return;
        let shot = null;
        // sandbox: a thumbnail only looks at the page; it must not act as the app (storage, sync)
        try { shot = await window.SandpieScreenshot.capture(key, { width: 1200, height: 800, wait_ms: 500, exact_width: true, sandbox: true }); } catch (_) {}
        const s2 = stream;
        if (shot && shot.dataUrl) {
          const small = await _downscaleDataUrl(shot.dataUrl, 600);
          if (s2) { (s2.artifactThumbs || (s2.artifactThumbs = {}))[key] = { s: size, d: small }; _scheduleThumbSave(s2.id); }
          window._applyArtifactShot(img, small);
        } else if (s2) { (s2.artifactThumbs || (s2.artifactThumbs = {}))[key] = { s: size, f: 1 }; _scheduleThumbSave(s2.id); }
      });
    } catch (_) {}
  },
  // A file changed: drop its thumbnail in EVERY open conversation that holds one
  // (the caller knows the path, not which conversations show it).
  invalidate(path) { try { const k = _thumbNorm(path); for (const st of convStreams.values()) if (st && st.artifactThumbs) delete st.artifactThumbs[k]; } catch (_) {} },
};

// A file was deleted (delete_file tool or python os.remove): reflect it everywhere
// so nothing 404s — remove its card(s) and drop it from the conversation's tracking
// (filesTouched) + cached thumbnail, persisting affected conversations.
function reflectFileDeletes(paths) {
  if (!Array.isArray(paths) || !paths.length) return;
  const norm = (p) => String(p || '').replace(/^\/+/, '').replace(/^files\//, '').replace(/^sandpie\//, '');
  const wants = new Set(paths.map(norm).filter(Boolean));
  if (!wants.size) return;
  const match = (p) => wants.has(norm(p));
  try { if (typeof window.removeArtifactByPath === 'function') window.removeArtifactByPath(paths); } catch (_) {}
  // A deletion changed grid membership — recompute the +N overflow on any grid.
  try { for (const g of document.querySelectorAll('.artifact-grid')) applyGridFolding(g); } catch (_) {}
  try {
    for (const [cid, stream] of convStreams) {
      if (!stream) continue;
      let changed = false;
      if (Array.isArray(stream.filesTouched)) {
        const before = stream.filesTouched.length;
        stream.filesTouched = stream.filesTouched.filter(f => !match(f && f.path));
        if (stream.filesTouched.length !== before) changed = true;
      }
      if (stream.artifactThumbs) {
        for (const k of Object.keys(stream.artifactThumbs)) { if (match(k)) { delete stream.artifactThumbs[k]; changed = true; } }
      }
      if (changed) {
        saveConv(cid, { touchUpdated: false });
        // Repaint the dock if this conversation is mounted in a pane.
        try {
          const st2 = _dockState.get('' + cid);
          const pane = stream.host && stream.host.closest && stream.host.closest('#messages, #messagesSide');
          if (pane && stream.host.isConnected) {
            const slot = pane.querySelector(':scope > .msg-timer-slot .msg-timer');
            _paintDockChip(slot, stream);
          }
        } catch (_) {}
      }
    }
  } catch (_) {}
}

// The single "open" per-turn artifact grid in a pane (create if absent, placed
// composer-safe). Closed by clearing data-ft-open at the turn's final emit.
function _ftOpenGrid(target) {
  let g = target.querySelector('.artifact-grid[data-ft-open="1"]');
  if (g) return g;
  g = document.createElement('div');
  g.className = 'artifact-grid';
  g.dataset.ftOpen = '1';
  appendContent(target, g);
  return g;
}

// Overflow cap: a turn that drops a flood of deliverables would otherwise fill the
// transcript with cards. Show the first GRID_CAP and fold the rest behind a "+N"
// tile in the next cell; clicking it expands (and offers "Show less"). State lives
// on grid.dataset.expanded so re-renders/deletes preserve it. Re-run after any
// change to a grid's membership (via applyGridFolding, which stacks images first;
// cards folded into the image stack don't count toward the cap).
const GRID_CAP = 7;
function applyGridOverflow(grid) {
  if (!grid || !grid.isConnected) return;
  const cards = [...grid.querySelectorAll(':scope > .artifact-wrap:not(.ac-stacked)')];
  let more = grid.querySelector(':scope > .ac-more');
  const expanded = grid.dataset.expanded === '1';
  const overflow = cards.length > GRID_CAP;
  cards.forEach((c, i) => c.classList.toggle('ac-hidden', overflow && !expanded && i >= GRID_CAP));
  if (!overflow) { if (more) more.remove(); return; }
  if (!more) {
    more = document.createElement('div');
    more.className = 'ac-more';
    more.tabIndex = 0;
    more.setAttribute('role', 'button');
    more.addEventListener('click', () => {
      grid.dataset.expanded = grid.dataset.expanded === '1' ? '' : '1';
      applyGridOverflow(grid);
    });
    more.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); more.click(); } });
  }
  grid.appendChild(more);   // always the last cell (after the visible cards)
  const hidden = cards.length - GRID_CAP;
  more.innerHTML = expanded
    ? '<span class="ac-more-n">‹</span><span class="ac-more-lbl">Show less</span>'
    : '<span class="ac-more-n">+' + hidden + '</span><span class="ac-more-lbl">more</span>';
  more.title = expanded ? 'Show fewer' : hidden + ' more file' + (hidden !== 1 ? 's' : '');
}
// Image stack: a turn (or a replayed conversation) that wrote a pile of images —
// screenshots, crops, probes — used to put one auto-expanded card per image in
// the grid, so a conversation opened later was mostly visual noise. When a grid
// holds more than two image cards they fold into ONE "N images" tile showing a
// mosaic of the newest four; clicking it unfolds the individual cards (and offers
// "Collapse"). The cards stay in the DOM (class ac-stacked hides them), so the
// re-touch dedupe, delete reflection and side-panel open paths are unchanged.
// State lives on grid.dataset.stackOpen, like the "+N" tile's dataset.expanded.
const IMAGE_STACK_MIN = 3;
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);
const _isImageCard = w => IMAGE_EXTS.has(String(w.dataset.artifactPath || '').split('.').pop().toLowerCase());
const IMG_STACK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>';
function applyImageStack(grid) {
  if (!grid || !grid.isConnected) return;
  const imgs = [...grid.querySelectorAll(':scope > .artifact-wrap')].filter(_isImageCard);
  let tile = grid.querySelector(':scope > .ac-stack');
  const open = grid.dataset.stackOpen === '1';
  if (imgs.length < IMAGE_STACK_MIN) {
    imgs.forEach(w => w.classList.remove('ac-stacked'));
    if (tile) tile.remove();
    return;
  }
  imgs.forEach(w => w.classList.toggle('ac-stacked', !open));
  if (!tile) {
    tile = document.createElement('div');
    tile.className = 'ac-stack';
    tile.tabIndex = 0;
    tile.setAttribute('role', 'button');
    tile.innerHTML = '<div class="ac-stack-mosaic"></div>' +
      '<div class="ac-ft"><div class="ac-ic ac-t-img">' + IMG_STACK_SVG + '</div><span class="ac-sub"></span><span class="ac-go">›</span></div>';
    tile.addEventListener('click', () => {
      grid.dataset.stackOpen = grid.dataset.stackOpen === '1' ? '' : '1';
      applyGridFolding(grid);
    });
    tile.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tile.click(); } });
  }
  // The tile sits where the first image card is; the cards follow it when open.
  if (imgs[0].previousElementSibling !== tile) grid.insertBefore(tile, imgs[0]);
  tile.classList.toggle('ac-stack-open', open);
  const n = imgs.length;
  tile.querySelector('.ac-sub').textContent = open ? 'Collapse ' + n + ' images' : n + ' images';
  tile.title = open ? 'Fold the images back into one tile' : 'Show all ' + n + ' images';
  // Mosaic of the newest four — rebuilt only when membership changes.
  const newest = imgs.slice(-4).map(w => w.dataset.artifactPath);
  const mosaic = tile.querySelector('.ac-stack-mosaic');
  const key = newest.join('|') + '#' + n;
  if (mosaic.dataset.key !== key) {
    mosaic.dataset.key = key;
    mosaic.innerHTML = '';
    for (const clean of newest) {
      const cell = document.createElement('div');
      cell.className = 'ac-stack-cell';
      const img = document.createElement('img');
      img.alt = ''; img.hidden = true;
      cell.appendChild(img);
      mosaic.appendChild(cell);
      (async () => {
        try {
          const rp = await resolveArtifactPath(clean);
          const url = (opfs.filesUrlReady && opfs.filesUrlReady() && !(opfs.located && opfs.located.is(rp))) ? opfs.filesUrl(rp) : await opfs.toUrl(rp);
          if (window._applyArtifactShot) window._applyArtifactShot(img, url);
        } catch (_) {}
      })();
    }
    if (n > 4) {
      const badge = document.createElement('span');
      badge.className = 'ac-stack-n';
      badge.textContent = '+' + (n - 4);
      mosaic.lastElementChild.appendChild(badge);
    }
  }
}
// Every fold a grid needs, in order: images into their stack first, then the
// "+N more" cap over whatever is still individually visible.
function applyGridFolding(grid) {
  applyImageStack(grid);
  applyGridOverflow(grid);
}
function renderFilesTouched(host, files, opts) {
  // RETIRED (2026-09-16, option a): artifact cards now live ONLY in the
  // artifact dock (the drawer off the timer row) — the inline transcript grid
  // is gone. This stub remains for legacy replay callers; the data still
  // merges + persists via mergeFilesTouched and feeds the dock through
  // _dockFilesLanded / _paintDockChip.
  return;
  // RETIRED (2026-09-16, option a): artifact cards now live ONLY in the
  // artifact dock (the drawer off the timer row) — the inline transcript grid
  // is gone. This stub remains for legacy replay callers; the data still
  // merges + persists via mergeFilesTouched and feeds the dock through
  // _dockFilesLanded / _paintDockChip.
  return;
  if (!Array.isArray(files) || !files.length) return;
  const partial = !!(opts && opts.partial);
  const target = host;   // the conversation's own host only
  try { const _ch = target && target.closest ? target.closest('.conv-host') : null;
    console.debug('[artifact-trace] renderFilesTouched -> conv',
      (_ch && _ch.dataset.convId) || (target && target.id) || 'null/detached',
      'hostParam=', !!host, JSON.stringify((files||[]).map(f => f && f.path)), new Error().stack); } catch (_) {}
  if (!target) return;
  tgBreak(target);   // file cards end the current tool-group run
  // Individual cards = HTML / images / office (the deliverables). Everything else
  // (code, data, csv, json, logs, …) folds into ONE shared bundle card.
  const bundleFiles = [];
  const individualFiles = [];
  for (const f of files) {
    const clean = String((f && f.path) || '').replace(/^\/+/, '');
    if (!clean) continue;
    const ext = clean.split('.').pop().toLowerCase();
    if (_ftIndividual(ext)) { individualFiles.push(f); }
    else { bundleFiles.push(f); }
  }
  // Render the individual deliverable cards into a per-turn WRAPPING grid: several
  // HTML/image cards flow side by side instead of a tall column. One grid stays
  // "open" across this turn's partial emits; the final (non-partial) emit closes it
  // so the next turn starts fresh. A single card fills the row (auto-fit 1fr).
  let grid = individualFiles.length ? _ftOpenGrid(target) : null;
  for (const f of individualFiles) {
    const clean = String((f && f.path) || '').replace(/^\/+/, '');
    if (!clean) continue;
    const olds = [...target.querySelectorAll('.artifact-wrap')].filter(old => {
      const p = old.dataset && old.dataset.artifactPath;
      return p && (p === clean || p.replace(/^sandpie\//, '') === clean || 'sandpie/' + clean === p);
    });
    for (const old of olds) { const g = old.closest('.artifact-grid'); old.remove(); if (g && g !== grid && !g.querySelector('.artifact-wrap')) g.remove(); }
    const ext = clean.split('.').pop().toLowerCase();
    if (!grid) grid = _ftOpenGrid(target);
    try { renderArtifact(grid, clean, { collapsed: !FT_AUTO_EXPAND.has(ext) }); } catch (_) {}
  }
  if (!partial && grid) grid.removeAttribute('data-ft-open');
  if (grid && !grid.querySelector('.artifact-wrap')) grid.remove();
  else if (grid) applyGridFolding(grid);
  // Fold code + data + everything else into ONE shared bundle (from the 1st file).
  // Rebuilt only on the final (non-partial) emit so it doesn't churn mid-turn.
  if (bundleFiles.length) {
    if (partial) return;
    // Dedupe any legacy individual card for a now-bundled path (a pre-bundle
    // conversation that surfaced a data/code file as its own `artifact:` card on
    // replay) so it doesn't double-render alongside its bundle row.
    for (const f of bundleFiles) {
      const clean = String((f && f.path) || '').replace(/^\/+/, '');
      if (!clean) continue;
      for (const old of [...target.querySelectorAll('.artifact-wrap')]) {
        const p = old.dataset && old.dataset.artifactPath;
        if (p && (p === clean || p.replace(/^sandpie\//, '') === clean || 'sandpie/' + clean === p)) old.remove();
      }
    }
    const oldGroup = target.querySelector('.file-bundle');
    if (oldGroup) oldGroup.remove();
    renderFileBundle(target, bundleFiles);
  }
}


// ── Shared file bundle card (Option C: stacked pile + count badge) ──────────────
// Every touched file that ISN'T a standalone deliverable (HTML/images/office) —
// i.e. all code + data + logs + everything else — folds into ONE collapsible
// "N other files" pile, from the first file. Keeps the boring stuff out of the
// transcript while one click reveals the full list (name · size · open).
function renderFileBundle(target, bundleFiles) {
  const count = bundleFiles.length;
  const extMap = {};
  for (const f of bundleFiles) {
    const clean = String((f && f.path) || '').replace(/^\/+/, '');
    const ext = clean.split('.').pop().toLowerCase();
    extMap[ext] = (extMap[ext] || 0) + 1;
  }
  // Distinct human type labels for the subtitle, most-common first, capped at 4.
  const seen = new Set(); const distinct = [];
  for (const [e] of Object.entries(extMap).sort((a, b) => b[1] - a[1])) {
    const label = _codeFileLabel(e);
    if (!seen.has(label)) { seen.add(label); distinct.push(label); }
  }
  const badge = count > 99 ? '99+' : String(count);

  const wrap = document.createElement('div');
  wrap.className = 'file-bundle';
  wrap.dataset.fileBundle = '1';

  // Header / toggle — layered pile + count badge, title, size·types, Show all
  const header = document.createElement('div');
  header.className = 'fb-head';
  header.innerHTML =
    '<span class="fb-pile"><b></b><b></b><b><span class="fb-num">' + badge + '</span></b></span>' +
    '<span class="fb-body">' +
      '<span class="fb-title"><b>' + count + ' other file' + (count !== 1 ? 's' : '') + '</b> created or edited</span>' +
      '<span class="fb-sub"><span class="fb-size"></span></span>' +
    '</span>' +
    '<span class="fb-cta"><span class="fb-lbl-hide">Hide</span>' +
      '<span class="fb-chevron"><svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M4.5 2.5L8 6L4.5 9.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></span></span>';
  wrap.appendChild(header);

  // File list (hidden by default)
  const list = document.createElement('div');
  list.className = 'fb-list';
  list.style.display = 'none';

  let totalBytes = 0, sizedCount = 0;
  const sizeEl = header.querySelector('.fb-size');
  for (const f of bundleFiles) {
    const clean = String((f && f.path) || '').replace(/^\/+/, '');
    if (!clean) continue;
    const ext = clean.split('.').pop().toLowerCase();
    const name = clean.split('/').pop();
    const labelUC = ext.toUpperCase().slice(0, 4);

    const row = document.createElement('div');
    row.className = 'fb-row';
    row.dataset.artifactPath = clean;
    row.dataset.artifactCreated = String(f && f.ts ? f.ts : Date.now());
    row.innerHTML =
      '<span class="fb-row-icon">' + labelUC + '</span>' +
      '<span class="fb-row-name">' + name + '</span>' +
      '<span class="fb-row-size"></span>' +
      '<button class="fb-row-expand" title="Open">↗</button>';
    list.appendChild(row);

    // Fetch size asynchronously; accumulate into the header total as sizes land.
    (async () => {
      try {
        const { parts, name: fname } = splitPath(await resolveArtifactPath(clean));
        const dir = await opfs.resolveDir(parts);
        const file = await (await dir.getFileHandle(fname)).getFile();
        const szEl = row.querySelector('.fb-row-size');
        if (szEl && file.size > 0) szEl.textContent = formatArtifactBytes(file.size);
        if (file.size > 0) { totalBytes += file.size; sizedCount++; if (sizeEl) sizeEl.textContent = formatArtifactBytes(totalBytes) + ' · '; }
      } catch (_) {}
    })();

    // Open in new tab
    const expandBtn = row.querySelector('.fb-row-expand');
    expandBtn.onclick = async (e) => {
      e.stopPropagation();
      try {
        const resolved = await resolveArtifactPath(clean);
        const bytes = await opfs.readBytes(resolved);
        const url = URL.createObjectURL(new Blob([bytes], { type: 'text/plain' }));
        window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } catch (_) {}
    };
    // Make row clickable
    row.onclick = (e) => { if (e.target !== expandBtn) expandBtn.click(); };
    row.style.cursor = 'pointer';
  }
  wrap.appendChild(list);

  // Toggle expand/collapse
  header.onclick = () => {
    const open = list.style.display !== 'none';
    list.style.display = open ? 'none' : '';
    wrap.classList.toggle('fb-open', !open);
  };

  appendContent(target, wrap);
}

// ===================== Project selector (UI only) =====================
// A quiet chip at the far right of the msg-timer row, aligned with the
// composer's right edge. UI-only for now: the list is a static stub and the
// selection is kept in-memory (per conversation id) until the backend lands.
// No colors, no search, no keyboard hints - plain names, dashed ghost when
// the conversation has no project.
// Registry-backed (sandpie/config/projects.json via SandpieProjects, the
// projects.js module). Conversations bind by STABLE project id (meta.projectId /
// stream.projectId, providerId pattern) — never by root or name, so renaming or
// re-pointing a project never orphans them.
let _projPanelEl = null;              // singleton picker panel
let _projPanelFor = null;             // convId the panel was opened for
const _projById = (id) => { try { return (window.SandpieProjects && SandpieProjects.byId(id)) || null; } catch { return null; } };
const _projName = (id) => { const p = _projById(id); return p ? p.name : ''; };
// byId() reads projects.js's in-memory cache, which is only filled by an async
// OPFS read (loadRegistry/list) — so before the picker has ever been opened a
// bound project id resolves to nothing and the chip silently reads as the
// default project. Warm the registry once per session; callers repaint when it
// lands. cached() === null is the "never loaded" sentinel (an empty registry
// caches as []).
let _projWarming = null;
function _warmProjRegistry() {
  if (_projWarming) return _projWarming;
  if (!window.SandpieProjects) return null;
  _projWarming = SandpieProjects.loadRegistry().catch((e) => { console.warn('[projects] registry warm failed:', e); return null; });
  return _projWarming;
}

const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const escAttr = escHtml;
// Bind/unbind a conversation's project (stable project id). Same contract as the
// provider bridge: convId null → home-state default in localStorage, which new
// chats inherit. touch() refreshes the registry MRU so the picker lists the
// most recently used project first.
function _setProjBinding(convId, projectId) {
  // No chat (a new-chat slot): the pick becomes the default project, never the focused
  // chat's binding — the focused chat can be the other pane's.
  const id = '' + (convId == null ? '' : convId);
  if (!id) {
    try {
      if (projectId) localStorage.setItem('sandpie-default-project', projectId);
      else localStorage.removeItem('sandpie-default-project');
    } catch (_) {}
    return;
  }
  const s = ensureStream(id);
  s.projectId = projectId || null;
  s._projDirty = true;   // stale-save guard: this tab's explicit pick wins the next _saveConv
  saveConv(id, { touchUpdated: false }).catch(() => {});
  if (projectId && window.SandpieProjects) SandpieProjects.touch(projectId).catch(() => {});
}

function _projChipHtml(convId) {
  const s = convStreams.get('' + (convId == null ? '' : convId));
  // No explicit project → the DEFAULT project (the sync workspace root, e.g.
  // "sandpie"). There is no "no project" state anymore.
  const p = (s && s.projectId && _projById(s.projectId)) || (window.SandpieProjects ? SandpieProjects.defaultProject() : null);
  const name = p ? p.name : '';
  return '<span class="mt-proj" title="Project">' + escHtml(name) + '</span>';
}
// Append (or refresh) the project chip on a timer slot. The timer row is ONE
// persistent element per pane, rebuilt wholesale by every paint path - so the
// chip is re-stamped after each rebuild instead of being a separate node.
// HIDDEN (2026-09-16): the project chip has no user-facing behavior yet, so it
// is removed from the timer row. The project SYSTEM underneath (bindings,
// registry, panel) is untouched; flip _PROJ_CHIP_HIDDEN to false to restore.
const _PROJ_CHIP_HIDDEN = true;
function _paintProjChip(slot, convId) {
  if (!slot) return;
  if (_PROJ_CHIP_HIDDEN) {
    const stale = slot.querySelector('.mt-proj');
    if (stale) stale.remove();
    return;
  }
  let chip = slot.querySelector('.mt-proj');
  const html = _projChipHtml(convId);
  if (!chip) {
    slot.insertAdjacentHTML('beforeend', html);
    chip = slot.querySelector('.mt-proj');
    if (chip) chip.addEventListener('click', (e) => { e.stopPropagation(); _toggleProjPanel(chip, convId); });
  } else {
    const open = chip.classList.contains('open');
    chip.outerHTML = open ? html.replace('"mt-proj', '"mt-proj open') : html;
    const fresh = slot.querySelector('.mt-proj');
    if (fresh && !fresh._wired) {
      fresh._wired = true;
      fresh.addEventListener('click', (e) => { e.stopPropagation(); _toggleProjPanel(fresh, convId); });
    }
  }
  // This conversation is bound to a project the registry hasn't produced yet:
  // load it once, then repaint with the real name. After the warm, cached() is
  // non-null, so this never loops (an id that is genuinely gone keeps the
  // default-project fallback).
  const s = convStreams.get('' + (convId == null ? '' : convId));
  const pid = s && s.projectId;
  if (pid && !_projById(pid) && window.SandpieProjects && SandpieProjects.cached() === null) {
    const w = _warmProjRegistry();
    if (w) w.then(() => { if (slot.isConnected) _paintProjChip(slot, convId); });
  }
}
function _closeProjPanel() {
  if (_projPanelEl) { _projPanelEl.remove(); _projPanelEl = null; _projPanelFor = null; }
  document.querySelectorAll('.mt-proj.open').forEach(el => el.classList.remove('open'));
}
function _toggleProjPanel(chip, convId) {
  if (_projPanelFor === '' + (convId == null ? '' : convId)) { _closeProjPanel(); return; }
  _closeProjPanel();
  const r = chip.getBoundingClientRect();
  const panel = document.createElement('div');
  panel.className = 'proj-panel mp-panel visible';
  panel.innerHTML = '<div class="proj-item" style="opacity:.5"><span class="nm">Loading…</span></div>';
  const s = convStreams.get('' + (convId == null ? '' : convId));
  const current = (s && s.projectId) || '';
  const fill = (reg) => {
    if (_projPanelEl !== panel) return;   // panel was closed/reopened while loading
    let html = '';
    for (const p of reg) {
      const isDefault = p.id === 'default';
      html += '<div class="proj-item' + (p.id === current ? ' sel' : '') + '" data-proj="' + escAttr(p.id) + '" title="' + escAttr(p.root || '') + '">' +
        '<span class="nm">' + escHtml(p.name) + '</span>' +
        (isDefault ? '' : '<button class="proj-del" data-del="' + escAttr(p.id) + '" title="Remove from list">✕</button>') +
        '</div>';
    }
    html += '<div class="proj-add" title="Pick a ' + escAttr(Sandpie.cloudName()) + ' folder"><span class="plus">＋</span> New project</div>';
    panel.innerHTML = html;
  };
  panel.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (e.target.closest('.proj-add')) {
      // Real creation flow (projects.js): cloud folder picker → name → registry.
      if (!window.SandpieProjects) { console.warn('[projects] module not loaded'); return; }
      const created = await SandpieProjects.newProjectFlow();
      if (created) {
        _setProjBinding(convId, created.id);
        _closeProjPanel();
        const slot = chip.closest('.msg-timer');
        if (slot) _paintProjChip(slot, convId);
      }
      return;
    }
    const del = e.target.closest('.proj-del');
    if (del) {
      const id = del.dataset.del;
      if (id && id !== 'default' && confirm('Remove this project from the list? (Conversations stay; they fall back to the default project.)')) {
        await SandpieProjects.remove(id);
        const reg = await SandpieProjects.list();
        fill(reg); place();
      }
      return;
    }
    const item = e.target.closest('.proj-item');
    if (!item) return;
    _setProjBinding(convId, item.dataset.proj || '');
    _closeProjPanel();
    const slot = chip.closest('.msg-timer');
    if (slot) _paintProjChip(slot, convId);
  });
  document.body.appendChild(panel);
  // Fixed-position, right-aligned under the chip (escapes the timer row's overflow).
  const place = () => {
    const pw = panel.offsetWidth, ph = panel.offsetHeight;
    let left = r.right - pw;
    left = Math.max(8, Math.min(left, window.innerWidth - pw - 8));
    let top = r.bottom + 4;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 4);
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
  };
  place();
  chip.classList.add('open');
  _projPanelEl = panel; _projPanelFor = '' + (convId == null ? '' : convId);
  // Registry is async (OPFS read) — fill when it lands, re-place, and cache for
  // the chip's name lookup.
  (async () => {
    try {
      if (!window.SandpieProjects) { fill([]); place(); return; }
      const reg = await SandpieProjects.list();
      fill(reg); place();
    } catch (e) { console.warn('[projects] registry load failed:', e); fill([]); place(); }
  })();
}
document.addEventListener('click', (e) => {
  if (_projPanelEl && !_projPanelEl.contains(e.target) && !(e.target.closest && e.target.closest('.mt-proj'))) _closeProjPanel();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') _closeProjPanel(); });
// =================== end project selector (UI only) ===================
// Rebuild a settled (.done) msg-timer line into `target` from the stream's
// surviving post-turn data. Mirrors the label/elapsed/[tok/s]/ctx/todos layout
// endTotalTimer builds, minus the "stopped" variant (the label is not persisted
// on the stream, so a rebuilt line reads "done" — the distinction is cosmetic).
// No-op when the stream has no completed turn (timerStart/lastUsage unset) or a
// timer is already mounted.
// The thoughts-toggle button — shared by the live line, the settled line, and the
// placeholder so every timer state carries the same leading icon.
function _timerNnBtn(svg) {
  if (document.documentElement.hasAttribute('data-gen-chat')) return '';  // compact activity replaces the timer shortcut
  const nnCls = 'mt-nn' + (svg ? ' tick' : '') + (thoughtsVisible ? ' on' : '');
  const nnTitle = thoughtsVisible ? 'Hide thoughts' : 'Show thoughts';
  return `<button class="${nnCls}" title="${nnTitle}" onclick="toggleThoughts()">${svg || NN_SVG_INLINE}</button>`;
}
// Tick mark shown in place of the ripple icon once a turn settles (done/stopped).
const TICK_SVG_INLINE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg>';
// ── Artifact dock (drawer variant) ──────────────────────────────────────────
// Collapsed = a chip in the timer row (right-aligned, the old project-chip
// spot). Open = a grid of the EXISTING artifact cards (renderArtifact →
// buildArtifactCard, thumbnails via SandpieArtifactThumbs) dropping down
// between the timer slot and the composer. Data source is the conversation's
// deduped filesTouched list — the dock is a new SURFACE for it, not a new
// store. Replaces the inline transcript artifact grid (option a, 2026-09-16).
const DOCK_CAP = 12;                       // the Recent tab's cards; the rest are in Older
const _dockState = new Map();              // convId -> { open, manual, tab }  per-conversation drawer state
// The dock opens from the folder chip (folders.js) as a drawer under the conversation.
function _dockSt(convId) {
  const id = '' + (convId == null ? '' : convId);
  let st = _dockState.get(id);
  if (!st) { st = { open: false, manual: false, tab: 'recent' }; _dockState.set(id, st); }
  return st;
}
function _dockPane(stream) {
  // The pane whose timer slot this stream owns — never activeStream(): a side-
  // pane stream must paint its own dock (same parentage trap as renderArtifact).
  if (!stream || !stream.host) return null;
  return stream.host.closest('#messages, #messagesSide');
}
function _dockBodyFor(pane) {
  return pane ? pane.querySelector(':scope > .dock-body') : null;
}
function _dockEnsureBody(pane) {
  if (!pane) return null;
  let body = _dockBodyFor(pane);
  if (!body) {
    body = document.createElement('div');
    body.className = 'dock-body';
    body.innerHTML = '<div class="inner"><div class="dock-in"></div></div>';
    const slotWrap = pane.querySelector(':scope > .msg-timer-slot');
    if (slotWrap && slotWrap.nextSibling) pane.insertBefore(body, slotWrap.nextSibling);
    else if (slotWrap) slotWrap.after(body);
    else pane.appendChild(body);
  }
  return body;
}
// A file opened from the side dock replaces it in the column; when that viewer closes, the dock
// comes back (if it is still open for the conversation on screen).
(function _dockWrapCloseFile() {
  try {
    if (!window.opfs || !opfs.closeFile || opfs.closeFile._dockWrapped) return;
    const orig = opfs.closeFile;
    opfs.closeFile = function () {
      const r = orig.apply(this, arguments);
      setTimeout(() => { try { if (!document.querySelector('.file-viewer')) _dockRepaintMain(); } catch (_) {} }, 0);
      return r;
    };
    opfs.closeFile._dockWrapped = true;
  } catch (_) {}
})();
function _dockRepaintMain() {
  const pane = document.getElementById('messages');
  const slot = pane && pane.querySelector(':scope > .msg-timer-slot .msg-timer');
  if (!slot) return;
  const id = slot.dataset.convId || '';
  // The MAIN pane's own conversation only — never activeStream(), which is the side
  // pane's conversation while the focus is there.
  _paintDockChip(slot, (id && convStreams.get(id)) || null);
}
// Stamp the timer row (called after EVERY timer-row rebuild — the row is one persistent element
// repainted wholesale). The row's only file control is the folder chip (folders.js), which
// toggles this dock; there is no separate Files chip any more.
function _paintDockChip(slot, stream) {
  if (!slot) return;
  const pane = slot.closest('#messages, #messagesSide');
  if (!pane) return;
  const convId = '' + ((stream && stream.id) || slot.dataset.convId || '');
  const stale = pane.querySelector(':scope > .msg-timer-slot .dock');
  if (stale) stale.remove();
  const st = _dockSt(convId);
  pane.dataset.dockConv = convId;   // which conversation this pane's dock shows (pane widget 'dock')
  pane.classList.toggle('dock-slot', true);
  pane.classList.toggle('open', !!st.open);
  _dockRenderItems(pane, stream, st);
  // After the render: the chip lights up only when the dock is actually on screen.
  if (window.SandpieFolders) { try { SandpieFolders.paintFolderChip(slot, convId); } catch (_) {} }
}
// Is the dock on screen for this pane?
function _dockVisible(pane, convId) {
  const st = _dockState.get('' + (convId == null ? '' : convId));
  return !!(st && st.open);
}
const _DOCK_SVG = {
  close: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" fill="none"/></svg>',
};
// Fill the dock: one header row (the folder ▾ — changes it; the tabs; the file count;
// close) and the active tab's content. Recent = the newest deliverable
// cards (HTML/images/office), Older = the deliverables past DOCK_CAP, Other = code/data as
// the file-bundle table, Memories = a placeholder for now.
function _dockRenderItems(pane, stream, st) {
  const body = _dockEnsureBody(pane);
  if (!body) return;
  const convId = '' + ((stream && stream.id) || '');
  const files = (stream && Array.isArray(stream.filesTouched)) ? stream.filesTouched.slice() : [];
  const individual = [], bundle = [];
  for (const f of files) {
    const clean = String((f && f.path) || '').replace(/^\/+/, '');
    if (!clean || /(^|[\\/:])\.git[\\/]/.test(clean)) continue;   // git's own files (older lists may hold them)
    const ext = clean.split('.').pop().toLowerCase();
    if (_ftIndividual(ext)) individual.push(clean); else bundle.push(clean);
  }
  const recent = individual.slice(-DOCK_CAP).reverse();                         // newest first
  const older = individual.slice(0, Math.max(0, individual.length - DOCK_CAP)).reverse();
  const tabs = [['recent', 'Recent', recent.length]];
  if (bundle.length) tabs.push(['other', 'Other', bundle.length]);
  if (older.length) tabs.push(['older', 'Older', older.length]);
  tabs.push(['memories', 'Memories', null]);
  // Until the user picks a tab, open on the first one that has something (e.g. Other when the
  // turn wrote only code/data); a picked tab sticks while it exists.
  if (!st.tabPicked || !tabs.some((t) => t[0] === st.tab)) st.tab = (tabs.find((t) => t[2] > 0) || tabs[0])[0];
  // Repaint guard: the dock repaints on EVERY chip paint - open AND close - and rebuilding the
  // grid re-fires every thumbnail load. Skip the rebuild when nothing visible changed: open/close
  // only toggles the pane's .open class (under) or the side host (side). A changed file list,
  // tab, placement or round watermark busts the signature.
  const sig = [convId, st.tab, (stream && stream.dockRoundStart) || 0, individual.join(','), bundle.join(',')].join('|');
  const host = body.querySelector('.dock-in');
  if (body.dataset.dockSig === sig && host && host.querySelector('.dk-hd')) return;   // already painted - only visibility changed
  body.dataset.dockSig = sig;
  host.innerHTML = '';
  const rerender = () => _dockRenderItems(pane, stream, st);
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // ---- header ----
  const hd = mk('div', 'dk-hd');
  const fl = window.SandpieFolders && SandpieFolders.labelFor ? SandpieFolders.labelFor(convId) : { name: 'Folder', title: '' };
  const fb = mk('button', 'dk-folder');
  fb.type = 'button';
  fb.innerHTML = '<span class="nm"></span><span class="car">\u25be</span>';
  fb.querySelector('.nm').textContent = fl.name;
  fb.title = fl.title || '';
  fb.dataset.convId = convId;   // folders.js repaintAll renames it when the folder changes
  fb.addEventListener('click', (e) => { e.stopPropagation(); if (window.SandpieFolders && SandpieFolders.openPicker) SandpieFolders.openPicker(fb, convId); });
  hd.appendChild(fb);
  const seg = mk('div', 'dk-seg');
  for (const [key, label, n] of tabs) {
    const t = mk('button', 'dk-tab' + (st.tab === key ? ' on' : ''));
    t.type = 'button';
    t.dataset.tab = key;
    t.appendChild(mk('span', 'lb', label));
    if (n != null) t.appendChild(mk('span', 'c', String(n)));
    t.addEventListener('click', (e) => { e.stopPropagation(); st.tab = key; st.tabPicked = true; rerender(); });
    seg.appendChild(t);
  }
  hd.appendChild(seg);
  hd.appendChild(mk('span', 'dk-sp'));
  hd.appendChild(mk('span', 'dk-count', files.length === 1 ? '1 file' : files.length + ' files'));
  const cl = mk('button', 'dk-ic dk-close');
  cl.type = 'button';
  cl.innerHTML = _DOCK_SVG.close;
  cl.title = 'Close';
  cl.addEventListener('click', (e) => { e.stopPropagation(); st.open = false; st.manual = true; const slot = pane.querySelector(':scope > .msg-timer-slot .msg-timer'); _paintDockChip(slot, stream); });
  hd.appendChild(cl);
  host.appendChild(hd);

  // ---- content ----
  const content = mk('div', 'dk-body');
  host.appendChild(content);
  if (st.tab === 'memories') {
    const m = mk('div', 'dk-memo');
    m.appendChild(mk('div', 'a', 'Memories this conversation uses will be listed here.'));
    m.appendChild(mk('div', 'b', 'Coming soon.'));
    content.appendChild(m);
    return;
  }
  const grid = mk('div', 'grid');
  content.appendChild(grid);
  if (st.tab === 'other') {
    const table = mk('div', 'file-bundle dock-fb');
    const list = mk('div', 'fb-list');
    table.appendChild(list);
    for (const clean of bundle.slice().reverse()) if (clean) list.appendChild(_fbRowFor(clean));
    grid.appendChild(table);
    return;
  }
  const show = st.tab === 'older' ? older : recent;
  if (!show.length) { grid.appendChild(mk('div', 'dock-empty', 'empty')); return; }
  // LAST-ROUND MARKERS: a file is 'new this round' when its touch ts is at or after the round
  // watermark stamped at turn start (ts is stamped in mergeFilesTouched as the touch lands).
  const roundStart = (stream && stream.dockRoundStart) || 0;
  const tsByPath = new Map();
  for (const f of files) { if (f && f.path) tsByPath.set(String(f.path).replace(/^\/+/, ''), f.ts || 0); }
  for (const clean of show) {
    try {
      renderArtifact(grid, clean);
      if (roundStart && (tsByPath.get(clean) || 0) >= roundStart) {
        const wrap = grid.lastElementChild;
        if (wrap && wrap.classList && wrap.classList.contains('artifact-wrap')) wrap.classList.add('dock-new');
      }
    } catch (_) {}
  }
}
// A chat's files moved (folders.js: its auto folder was moved to the folder the titler picked):
// point its touched-file list and cached thumbnails at the new paths, save, repaint the dock.
window.SandpieConvFiles = {
  retarget(convId, moved) {
    const s = convStreams.get('' + convId);
    if (!s || !Array.isArray(moved) || !moved.length) return 0;
    const n = (p) => String(p || '').replace(/^\/+/, '');
    const map = new Map(moved.map(([a, b]) => [n(a), b]));
    let hit = 0;
    if (Array.isArray(s.filesTouched)) {
      const seen = new Set();
      s.filesTouched = s.filesTouched.map((f) => { const to = f && map.get(n(f.path)); if (to) { hit++; return { path: to, ts: f.ts }; } return f; })
        .filter((f) => f && f.path && !seen.has(f.path) && seen.add(f.path));
    }
    if (s.artifactThumbs) for (const k of Object.keys(s.artifactThumbs)) { const to = map.get(n(k)); if (to) { s.artifactThumbs[to] = s.artifactThumbs[k]; delete s.artifactThumbs[k]; } }
    if (hit) {
      try { saveConv('' + convId, { touchUpdated: false }); } catch (_) {}
      try { const pane = _dockPane(s); if (pane) _paintDockChip(pane.querySelector(':scope > .msg-timer-slot .msg-timer'), s); } catch (_) {}
    }
    return hit;
  },
};
// The folder chip's click (folders.js) and its state.
window.SandpieDock = {
  toggle(convId, slot) {
    const pane = slot && slot.closest ? slot.closest('#messages, #messagesSide') : document.getElementById('messages');
    const timer = pane && pane.querySelector(':scope > .msg-timer-slot .msg-timer');
    const id = '' + (convId || (timer && timer.dataset.convId) || '');
    const st = _dockSt(id);
    const show = !(pane && _dockVisible(pane, id));
    st.open = show; st.manual = true;
    _paintDockChip(timer, (id && convStreams.get(id)) || null);   // this pane's conversation, never the focused one
  },
  isOpen(convId, pane) { return _dockVisible(pane || _paneEl('main'), convId); },
};
// One file-bundle table row (the old fb-row: ext icon · name · size · ↗).
// Shared by the dock's "+N other files" table; same async size fetch + open
// behaviour the transcript bundle card used.
function _fbRowFor(clean, ts) {
  const ext = clean.split('.').pop().toLowerCase();
  // A PC / cloud folder's file (opfs.located): its name, opened in the viewer from where it
  // lives; greyed when this device cannot reach it.
  const loc = (window.opfs && opfs.located && opfs.located.is(clean)) ? opfs.located : null;
  const name = loc ? loc.parse(clean).name : clean.split('/').pop();
  const labelUC = ext.toUpperCase().slice(0, 4);
  const row = document.createElement('div');
  row.className = 'fb-row';
  row.dataset.artifactPath = clean;
  row.dataset.artifactCreated = String(ts || Date.now());
  row.innerHTML =
    '<span class="fb-row-icon">' + labelUC + '</span>' +
    '<span class="fb-row-name"></span>' +
    '<span class="fb-row-size"></span>' +
    '<button class="fb-row-expand" title="Open">\u2197</button>';
  row.querySelector('.fb-row-name').textContent = name;
  if (loc) {
    const away = loc.unavailable(clean);
    row.title = away ? name + ' — ' + away : loc.where(clean);
    if (away) { row.classList.add('fb-away'); row.style.opacity = '.45'; return row; }
    const expand = row.querySelector('.fb-row-expand');
    expand.onclick = (e) => { e.stopPropagation(); try { opfs.openFile(clean, name, { prefer: 'side' }); } catch (_) {} };
    row.onclick = (e) => { if (e.target !== expand) expand.click(); };
    row.style.cursor = 'pointer';
    return row;
  }
  (async () => {
    try {
      const { parts, name: fname } = splitPath(await resolveArtifactPath(clean));
      const dir = await opfs.resolveDir(parts);
      const file = await (await dir.getFileHandle(fname)).getFile();
      const szEl = row.querySelector('.fb-row-size');
      if (szEl && file.size > 0) szEl.textContent = formatArtifactBytes(file.size);
    } catch (_) {}
  })();
  const expandBtn = row.querySelector('.fb-row-expand');
  expandBtn.onclick = async (e) => {
    e.stopPropagation();
    try {
      const resolved = await resolveArtifactPath(clean);
      const bytes = await opfs.readBytes(resolved);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'text/plain' }));
      window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (_) {}
  };
  row.onclick = (e) => { if (e.target !== expandBtn) expandBtn.click(); };
  row.style.cursor = 'pointer';
  return row;
}

// Hook: files landed mid-turn (partial) or at turn end. Adds items + ticks the
// count; the drawer stays collapsed while generating unless already open.
function _dockFilesLanded(stream, files, partial) {
  if (!stream || !Array.isArray(files) || !files.length) return;
  const pane = _dockPane(stream);
  if (!pane) return;
  const slot = pane.querySelector(':scope > .msg-timer-slot .msg-timer');
  _paintDockChip(slot, stream);
}
// Hook: turn starts → collapse the drawer (unconditional on a new round).
function _dockTurnStart(stream) {
  if (!stream) return;
  // Round watermark: files touched at/after this instant are 'this round'
  // (accent border + dot). Persisted via meta.dockRoundStart so a reload
  // mid-round keeps the markers stable.
  stream.dockRoundStart = Date.now();
  const convId = '' + (stream.id || '');
  // New round → the drawer ALWAYS closes (Enter starts a round: collapse is
  // unconditional — a manually-opened drawer does not survive the send).
  const st = _dockState.get(convId) || { open: false };
  _dockState.set(convId, st);
  const pane = _dockPane(stream);
  st.open = false;
  if (pane) pane.classList.remove('open');
}
// Hook: turn ends (natural, error, or abort — hangs off the turn-end teardown,
// not respond()) → consolidate + auto-open unless the user toggled mid-turn.
function _dockTurnEnd(stream, opts) {
  if (!stream) return;
  const convId = '' + (stream.id || '');
  const st = _dockState.get(convId) || { open: false, manual: false };
  _dockState.set(convId, st);
  const pane = _dockPane(stream);
  if (!pane) return;
  // Auto-open gate (singular): the round must have created or edited a
  // deliverable — a file whose touch ts is at/after the round watermark — AND
  // the turn must have ended in respond(). An explicit Stop never reaches
  // respond(), so an aborted round never opens the drawer (the chip still
  // repaints; the drawer keeps whatever open/closed state it had). A round
  // that touched no files (pure Q&A) stays closed too.
  const roundStart = stream.dockRoundStart || 0;
  const touchedThisRound = !!(roundStart && (stream.filesTouched || []).some(
    (f) => f && f.path && (f.ts || 0) >= roundStart));
  if (!(opts && opts.aborted) && touchedThisRound) {
    st.open = true;
    pane.classList.add('open');
  }
  const slot = pane.querySelector(':scope > .msg-timer-slot .msg-timer');
  _paintDockChip(slot, stream);
}
window._paintDockChip = _paintDockChip;   // debug/test handle
window._lrResolve = _lrResolve;         // debug/test handle (a reply's relative file link -> its path)

// Resting placeholder for a slot with no live/finished turn to show. Mirrors the
// settled timer's shape (nn icon · idle · 0s · – ctx) and dims via .done, so an
// idle conversation shows a real-looking bar — never a bare "· idle ·".
function _fillPlaceholderTimer(slot, convId) {
  if (!slot) return;
  slot.classList.add('done');
  slot.dataset.convId = convId == null ? '' : '' + convId;
  slot.innerHTML =
    _timerNnBtn() +
    '<span class="mt-ctx">– ctx</span>' +
    '<span class="mt-sep">·</span><span class="mt-time">0s</span>' +
    '<span class="mt-sep">·</span><span class="mt-rate">0 tok/s</span>';
  _wireCtxCounter(slot, convId);
  _paintProjChip(slot, convId);
  _paintDockChip(slot, convStreams.get('' + (convId == null ? '' : convId)));
}
// Seed both pane timer slots with the resting placeholder when empty, so the bar
// is present in the DOM from first paint — not only once a conversation mounts.
function _ensureTimerPlaceholders() {
  for (const id of ['msgTimerMain', 'msgTimerSide']) {
    const wrap = document.getElementById(id);
    const slot = wrap && wrap.querySelector('.msg-timer');
    if (slot && !slot.innerHTML.trim()) _fillPlaceholderTimer(slot, null);
  }
}
// Re-stamp a conversation's settled line after its host was re-rendered (load,
// rewind, compaction). Only when that conversation is the one its pane shows —
// a conversation re-rendered off screen must not paint a pane's bar — and never
// over a live turn.
function rebuildSettledTimer(target, s) {
  if (!s || s.generating || s._turnTimed) return;
  const slot = _streamOwnsPaneSlot(s) ? _timerSlotFor(s) : null;
  if (slot) _paintSettledTimer(slot, s);
}
// The settled line (tick · elapsed · tok/s · ctx · todos) of a conversation's
// last finished turn, or the resting placeholder when it has none.
function _paintSettledTimer(slot, s) {
  // No finished turn to show (brand-new chat, or a conv that never ran this
  // session) → resting placeholder, not a blank slot.
  if (!s.lastTurn && !(s.timerStart && s.lastUsage)) {
    _fillPlaceholderTimer(slot, s.id);
    return;
  }
  let sec = null, comp = null, label = 'done';
  // Persisted lastTurn is authoritative for a finished turn; timerStart/lastUsage
  // is the warm-stream fallback (its sec would otherwise keep growing post-turn).
  if (s.lastTurn) {
    sec = s.lastTurn.sec;
    comp = s.lastTurn.completionTokens || 0;
    label = s.lastTurn.label || 'done';
  } else {
    sec = (Date.now() - s.timerStart) / 1000;
    const u = s.lastUsage;
    comp = u && typeof u.completion_tokens === 'number' ? u.completion_tokens : 0;
  }
  const rate = (s.lastTurn && s.lastTurn.rate > 0) ? s.lastTurn.rate
    : ((comp > 0 && sec > 0.05) ? comp / sec : 0);
  // Cold rebuild: the live stream's _turnProfile is gone, but the profile was
  // persisted inside lastTurn — restore it so the popup works after a reload.
  if (!s._turnProfile && s.lastTurn && s.lastTurn.profile) s._turnProfile = s.lastTurn.profile;
  const parts = [
    _timerNnBtn(TICK_SVG_INLINE),   // settled: tick mark replaces the ripple icon (still toggles thoughts)
    '<span class="mt-ctx">– ctx</span>',
    `<span class="mt-sep">·</span><span class="mt-time">${sec == null ? '–' : fmtElapsed(sec, true)}</span>`,
    `<span class="mt-sep">·</span><span class="mt-rate">${RATE_FMT(rate > 0 ? rate : 0)}</span>`,
  ];
  if (s.todos && s.todos.length) {
    const cur = s.todos.filter(t => t && t.status === 'completed').length;   // completed only — match the checklist card; an active task is not "done"
    parts.push(`<span class="mt-sep">·</span><span class="mt-todos">${cur}/${s.todos.length}</span>`);
  }
  // Fill the persistent per-pane slot (never create a timer element).
  slot.classList.add('done');
  slot.dataset.convId = '' + s.id;
  slot.innerHTML = parts.join('');
  _wireCtxCounter(slot, s.id);
  _paintProjChip(slot, s.id);
  _paintDockChip(slot, s);
  _wireRateClick(slot, s.id);
  if (s.todos && s.todos.length) {
    const badge = slot.querySelector('.mt-todos');
    if (badge) {
      const snapshot = s.todos.slice();
      badge.onclick = () => {
        toggleCmdPanelForEl(badge, buildTodosView(snapshot), 'Checklist');
      };
    }
  }
}

// Migrate the OLD compaction format (a data.compactions[] stack of removed heads,
// with data.messages already spliced down to [summary, …tail]) to the new one
// (data.messages = the FULL conversation + a single data.compaction {boundary,
// summary}). In-memory only; the next saveConv persists the new shape.
function migrateCompactionData(data) {
  if (!data || data.compaction || !Array.isArray(data.compactions) || !data.compactions.length) return data;
  const msgs = Array.isArray(data.messages) ? data.messages : [];
  const isSummary = (m) => m && typeof m.content === 'string' && m.content.startsWith(SP_SUMMARY_MARKER);
  const originals = [];
  for (const c of data.compactions) {
    if (!c || !Array.isArray(c.removed)) continue;
    for (const m of c.removed) if (!isSummary(m)) originals.push(m);
  }
  const headSummary = isSummary(msgs[0]);
  const summary = headSummary ? msgs[0].content.slice(SP_SUMMARY_MARKER.length).replace(/^\s+/, '') : '';
  const tail = headSummary ? msgs.slice(1) : msgs.slice();
  data.messages = [...originals, ...tail];
  data.compaction = summary ? { boundary: originals.length, summary } : null;
  delete data.compactions;
  return data;
}

// ── Duplicate-history repair (runs on every conversation load) ──────────────
// Before the cross-tab writer lock existed, two tabs on the same conversation
// each appended their own stale tail to the JSONL, duplicating whole history
// blocks (ptruyol 2026-08-28: 171 of 446 messages were byte-identical copies,
// 42% of a 260k-token context). Repair in place:
//   1. an assistant message whose tool_call ids ALL appeared earlier is a
//      duplicate by construction (ids are unique per generation);
//   2. a second tool RESULT for an already-answered tool_call_id likewise;
//   3. any run of ≥3 consecutive messages byte-identical to an earlier
//      consecutive window (catches user/plain-assistant blocks — the length
//      floor keeps legitimate small repeats like a user typing "ok" twice).
// compaction.boundary counts messages before the summary cut, so it shifts down
// by the number of drops that fell before it. Returns the number removed; the
// caller persists via _forceJsonlRewrite so the repair sticks on disk.
function repairDuplicateHistory(msgs, compaction) {
  if (!Array.isArray(msgs) || msgs.length < 4) return 0;
  let keys;
  try { keys = msgs.map((m) => JSON.stringify(m)); } catch (_) { return 0; }
  const drop = new Array(msgs.length).fill(false);

  // 1 + 2: tool-call-id based (sharpest signal, catches single duplicated rounds)
  const seenCallIds = new Set(), seenResultIds = new Set();
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m && m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const ids = m.tool_calls.map((tc) => tc && tc.id).filter(Boolean);
      if (ids.length && ids.every((id) => seenCallIds.has(id))) { drop[i] = true; continue; }
      for (const id of ids) seenCallIds.add(id);
    } else if (m && m.role === 'tool' && m.tool_call_id) {
      if (seenResultIds.has(m.tool_call_id)) { drop[i] = true; continue; }
      seenResultIds.add(m.tool_call_id);
    }
  }

  // 3: consecutive runs identical to an earlier window
  const firstAt = new Map();
  for (let i = 0; i < msgs.length; i++) {
    if (drop[i]) continue;
    const k = keys[i];
    if (!firstAt.has(k)) { firstAt.set(k, i); continue; }
    const j = firstAt.get(k);
    let len = 0;
    while (i + len < msgs.length && j + len < i && keys[i + len] === keys[j + len]) len++;
    if (len >= 3) { for (let d = 0; d < len; d++) drop[i + d] = true; i += len - 1; }
  }

  let removed = 0, beforeBoundary = 0;
  const boundary = (compaction && typeof compaction.boundary === 'number') ? compaction.boundary : -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (!drop[i]) continue;
    msgs.splice(i, 1); removed++;
    if (boundary >= 0 && i < boundary) beforeBoundary++;
  }
  if (removed && boundary >= 0) compaction.boundary = Math.max(0, boundary - beforeBoundary);
  return removed;
}

// Load a conversation file's messages + compaction state onto a stream (with
// migration). Used by every load path so compaction always survives a reload.
function hydrateStreamFromData(s, data) {
  migrateCompactionData(data);
  s.messages = (data.messages || []).slice();
  s.compaction = data.compaction || null;
  s.ladder = data.ladder || null;
  s.todos = data.todos || null;
  s.filesTouched = data.filesTouched || null;
  s.artifactThumbs = data.artifactThumbs || null;
  s.lastTurn = data.lastTurn || null;
  if ('projectRoot' in data) s.projectRoot = data.projectRoot || null;
  if ('projectNs' in data) s.projectNs = data.projectNs || null;
  if ('folder' in data && !s._folderSet) s.folder = data.folder || null;
  if ('pcFolder' in data && !s._folderSet) s.pcFolder = data.pcFolder || null;
  // Messages loaded from the new JSONL are already persisted; those from a legacy
  // .json are NOT in a .jsonl yet (persistedCount 0 → first save migrates them).
  s.persistedCount = (data && data._format === 'new') ? s.messages.length : 0;
  s._forceJsonlRewrite = false;
  // Repair duplicated history blocks (see repairDuplicateHistory). Force a full
  // JSONL rewrite on the next save so the repaired shape is what's on disk.
  const removed = repairDuplicateHistory(s.messages, s.compaction);
  if (removed) {
    console.warn('[sandpie] repaired conversation', s.id, '— removed', removed, 'duplicated messages');
    s.persistedCount = s.messages.length;
    s._forceJsonlRewrite = true;
  }
}

function parkActiveConv() {
  const s = activeStream();
  if (!s) return;
  if (s.host && s.host.parentNode) {
    _unmountHost(s.host);
    _placeHome();
  }
}
// Unmount whatever conversation a pane is showing, saving its messages first.
// Used by "+ New chat", which must clear the MAIN pane specifically rather than
// "the focused conversation" — the latter would unmount a docked side panel conv.
function parkPaneConv(pane) {
  const id = paneConvId(pane);
  if (!id) return;
  const s = convStreams.get(id);
  if (!s) return;
  if (s.host && s.host.parentNode) {
    _unmountHost(s.host);
    _placeHome();
  }
}
function mountConv(convId, pane = null) {
  // Leaving a conversation: it was on screen, so whatever it finished meanwhile has been
  // seen — it must not light up as unseen in the list once it stops being the active one.
  if (activeConvId && activeConvId !== convId) convLastViewed.set(activeConvId, new Date().toISOString());
  activeConvId = convId;
  if (convId) {
    _loadLiteFlag(convId).catch(() => {});   // preload lite flag for the next turn
    localStorage.setItem('sandpie-active-conv', convId);
    const s = ensureStream(convId);
    // Claim (or learn we can't claim) writership now, so the read-only notice
    // shows on open rather than only when a send bounces. Fire-and-forget —
    // mountConv must stay synchronous for the instant panel switch.
    acquireConvWriterLock(convId).then((ok) => {
      s.readOnlyViewer = !ok;
      if (!ok) _notifyReadOnlyConv(s);
    }).catch(() => {});

    const target = pane || (sidePanel ? sidePanel.activeMountTarget() : $('messages'));
    // Mounting binds the pane's widgets (timer bar, model picker) — see _syncPane.
    _mountInPane(s.host, target);
  } else {
    localStorage.removeItem('sandpie-active-conv');
    // No conversation (home): the main pane's widgets go back to rest.
    _syncPane($('messages'));
  }
  refreshSendButtonForActive();
  if (typeof SandpieTokens !== 'undefined') SandpieTokens.notify();
}
/* ---- harness-reminder note visibility (drift / no-plan / stop guard) ----- */
// The agentic loop emits `reminder` events when its guards fire. They are never
// stored or sent; this just controls whether they're drawn in the transcript.
// Hidden by default (debug-only); toggle with the `>>> drift` command.
function _reminderNotesVisible() {
  try { return localStorage.getItem('sandpie-show-reminders') === '1'; } catch (_) { return false; }
}
/* ---- sandpie folder visibility in the file viewer (>>> hidden) ----------- */
// The SANDPIE section in the sidebar Files list is hidden by default; reveal it
// with `>>> hidden on` (hide again with `>>> hidden off`, or toggle with no arg).
function _sandpieSectionVisible() {
  try { return localStorage.getItem('sandpie-files-section-visible') === '1'; } catch (_) { return false; }
}
function registerHiddenCommand() {
  if (typeof SandpieCommands === 'undefined') return;
  SandpieCommands.register({
    name: 'hidden',
    module: 'core',
    help: 'Show/hide the sandpie/ system-folder section in the sidebar file viewer',
    usage: '>>> hidden [on|off]',
    run(text, parts) {
      let on;
      if (parts.length > 1) on = /^(on|1|true|yes|show)$/i.test(parts[1]);
      else on = !_sandpieSectionVisible();   // no arg → toggle
      try { localStorage.setItem('sandpie-files-section-visible', on ? '1' : '0'); } catch (_) {}
      if (window.opfs && opfs.refreshFileList) opfs.refreshFileList().catch(() => {});
      return 'sandpie/ system folders are now ' + (on ? 'VISIBLE' : 'hidden')
        + ' in the file viewer.\n(' + (on
          ? 'The SANDPIE section appears at the bottom of the Files list.'
          : 'The SANDPIE section is hidden again — reveal it anytime with `>>> hidden on`.') + ')';
    }
  });
}

function registerDriftCommand() {
  if (typeof SandpieCommands === 'undefined') return;
  SandpieCommands.register({
    name: 'drift',
    module: 'core',
    help: 'Toggle visibility of harness reminder notes (drift / no-plan / stop guard)',
    usage: '>>> drift [on|off]',
    run(text, parts) {
      let on;
      if (parts.length > 1) on = /^(on|1|true|yes|show)$/i.test(parts[1]);
      else on = !_reminderNotesVisible();   // no arg → toggle
      try { localStorage.setItem('sandpie-show-reminders', on ? '1' : '0'); } catch (_) {}
      return 'Harness reminder notes are now ' + (on ? 'VISIBLE' : 'hidden')
        + '.\n(drift / no-plan / stop-guard events. They still fire and log to the console either way;'
        + ' this only controls whether they appear in the transcript. Applies to reminders from here on.)';
    }
  });
}

/* ---- developer mode (per device, off by default) ------------------------- */
// Shows the developer-only Settings tabs (AI provider: add your own providers;
// System: the system prompt and skills) — SandpieSettings.developer() reads it.
function registerDeveloperCommand() {
  if (typeof SandpieCommands === 'undefined') return;
  SandpieCommands.register({
    name: 'developer',
    module: 'core',
    help: 'Developer mode on/off: show the AI provider and System settings and allow your own AI providers (this device)',
    usage: '>>> developer [on|off]',
    run(text, parts) {
      const S = window.SandpieSettings;
      if (!S || !S.setDeveloper) return 'Settings are not loaded yet; try again in a moment.';
      let on;
      if (parts.length > 1) on = /^(on|1|true|yes)$/i.test(parts[1]);
      else on = !S.developer();   // toggle
      S.setDeveloper(on);
      return 'Developer mode is now ' + (on ? 'ON' : 'OFF') + ' on this device.\n'
        + (on ? 'Settings now show AI provider (you can add your own providers) and System.'
              : 'AI provider and System are hidden in Settings, and you cannot add new providers. Providers you already added keep working.');
    }
  });
}

/* ---- screen() may use the real mouse and keyboard (desktop, per device) --- */
// Off by default: screen() sees the screen and acts through accessibility only, so the user
// keeps their mouse and keyboard (desktop/bridge.js accessAct). localStorage
// sandpie-screen-mouse = '1' lets it use them; read per call (desktop.js) and per turn (tools.js).
function registerMouseCommand() {
  if (typeof SandpieCommands === 'undefined') return;
  SandpieCommands.register({
    name: 'mouse',
    module: 'core',
    help: 'Let screen() use your real mouse and keyboard (off by default: accessibility only) — this device',
    usage: '>>> mouse [on|off]',
    run(text, parts) {
      let on;
      if (parts.length > 1) on = /^(on|1|true|yes)$/i.test(parts[1]);
      else { try { on = localStorage.getItem('sandpie-screen-mouse') !== '1'; } catch (_) { on = true; } }   // toggle
      try { if (on) localStorage.setItem('sandpie-screen-mouse', '1'); else localStorage.removeItem('sandpie-screen-mouse'); } catch (_) {}
      return 'screen() mouse and keyboard: ' + (on ? 'ON' : 'OFF') + ' on this device.\n'
        + (on ? 'The AI may now click, type and press keys with your real mouse and keyboard (you will be asked once per conversation). Moving the mouse stops it.\n'
              : 'The AI sees your screen and presses buttons, fills fields and scrolls through accessibility only; it never touches your mouse or keyboard.\n')
        + 'Takes effect on the next turn.';
    }
  });
}

/* ---- LITE MODE (per-conversation fast path) ------------------------------ */
// >>> lite toggles a per-conversation flag stored in <id>.meta.json. When ON,
// the turn is sent WITHOUT the tool schema, skills block and memory block, and
// with a minimal system prompt — cutting the request from ~30-60K tokens to
// ~1-2K so simple queries (translations, quick questions) answer in seconds.
// Tools are unavailable while lite is on; turn it off to restore full power.
function _liteOn(id) {
  try { const m = liteMetaCache.get(id); return m === true; } catch (_) { return false; }
}
const liteMetaCache = new Map();   // convId -> boolean (best-effort read cache)
async function _loadLiteFlag(id) {
  if (liteMetaCache.has(id)) return liteMetaCache.get(id);
  let on = false;
  try { const m = await readConvMeta(id); on = !!(m && m.lite); } catch (_) {}
  liteMetaCache.set(id, on);
  return on;
}
async function _setLite(id, on) {
  const loc = await convLocation(id);
  if (!loc.format) { liteMetaCache.set(id, !!on); return; }   // brand-new conv: cache only (ensureSessionId persists it on first send)
  if (loc.format === 'old') {
    // Legacy single-file format: readConvMeta() reads the .json for these, so
    // the flag must live inside it (a sidecar meta would never be read back).
    const cp = convPath(id, loc.archived);
    let data = null; try { data = JSON.parse(await opfs.read(cp)); } catch (_) {}
    if (data) {
      data.lite = !!on;
      await opfs.write(cp, JSON.stringify(data));
      try { Sandpie.events.emit('file:changed', cp); } catch (_) {}
    }
    liteMetaCache.set(id, !!on);
    return;
  }
  const mp = metaPath(id, loc.archived);
  let meta = null; try { meta = JSON.parse(await opfs.read(mp)); } catch (_) {}
  const updated = Object.assign({}, meta || {}, { id, lite: !!on });
  await opfs.write(mp, JSON.stringify(updated));
  try { Sandpie.events.emit('file:changed', mp); } catch (_) {}
  liteMetaCache.set(id, !!on);
}
function registerLiteCommand() {
  if (typeof SandpieCommands === 'undefined') return;
  SandpieCommands.register({
    name: 'fast',
    module: 'core',
    help: 'Toggle FAST mode for this conversation (no tools/skills/memories - fast answers)',
    usage: '>>> fast [on|off]',
    run(text, parts, ctx) {
      const cid = ctx && ctx.convId;   // the chat it was typed in
      if (!cid) return 'FAST mode applies per conversation - open (or start) a conversation first, then run >>> fast.';
      let on;
      if (parts.length > 1) on = /^(on|1|true|yes)$/i.test(parts[1]);
      else on = !_liteOn(cid);   // no arg -> toggle
      const apply = () => _setLite(cid, on).then(() =>
        'FAST mode is now ' + (on ? 'ON' : 'OFF') + ' for this conversation.'
        + '\n(' + (on
          ? 'No tools, skills or memories are sent - simple queries answer in seconds. Turn it off with >>> fast off when you need files, Python or search.'
          : 'Full power restored: tools, skills and memories are back on the next turn.') + ')');
      // New conversation (no meta yet): flush the pending conv creation first if needed.
      return _loadLiteFlag(cid).then(() => apply());
    }
  });
}

/* ---- command registration: rewind -------------------------------------- */
function registerRewindCommand() {
  if (typeof SandpieCommands === 'undefined') return;
  SandpieCommands.register({
    name: 'rewind',
    module: 'core',
    help: 'Rewind conversation N turns back',
    usage: '>>> rewind [N]',
    run(text, parts, ctx) {
      const n = parts.length > 1 ? parseInt(parts[1], 10) : 1;
      if (Number.isNaN(n) || n < 1) {
        return 'Usage: >>> rewind [N] — removes the last N user-assistant pairs.';
      }

      // The chat the command came from, and only its own message list: it is truncated,
      // re-rendered and saved; no other chat is touched.
      const s = ctx && ctx.convId ? convStreams.get(ctx.convId) : null;
      const msgs = s && Array.isArray(s.messages) ? s.messages : [];
      if (!s || !msgs.length) return 'Nothing to rewind.';

      // The rewound conversation lives in whichever pane its stream host is
      // mounted in (#messages left / #messagesSide right). Capture it BEFORE
      // the re-render wipes the host, so the restored text lands in THAT
      // pane's composer instead of always the left one.
      const rewindPane = s.host ? s.host.parentNode : null;

      let userCount = 0;
      let idx = msgs.length;
      while (idx > 0 && userCount < n) {
        idx--;
        if (msgs[idx].role === 'user') userCount++;
      }
      if (userCount === 0) return 'No user messages found to rewind.';

      const removed = msgs.length - idx;
      if (!confirm(`Remove the last ${removed} message(s)?`)) return '(cancelled)';

      // Collect user messages that are about to be removed for restoration
      const rewindTexts = [];
      if (idx < msgs.length) {
        for (let i = msgs.length - 1; i >= idx; i--) {
          const m = msgs[i];
          if (m.role !== 'user' || !m.content) continue;
          let txt = '';
          if (typeof m.content === 'string') {
            txt = m.content;
          } else if (Array.isArray(m.content)) {
            txt = m.content
              .filter(p => p && p.type === 'text' && p.text)
              .map(p => p.text)
              .join('\n');
          }
          if (txt.trim()) rewindTexts.unshift(txt.trim());
        }
      }

      if (s) {
        if (s.abort) { s.abort.abort(); }
      }
      msgs.length = idx;
      if (s && s.compaction && idx <= s.compaction.boundary) s.compaction = null;
      if (s && s.ladder && s.ladder.folds) s.ladder = { ...s.ladder, folds: s.ladder.folds.filter((k) => +k.split(':')[1] < idx) };
      renderConversation(msgs, s.compaction, s.host);   // wipes and replays this chat's host only

      if (shouldAutoScroll(s.host)) s.host.scrollTop = s.host.scrollHeight;
      saveConv(s.id, { touchUpdated: false }).catch(() => {});

      if (rewindTexts.length) {
        const ta = (rewindPane && rewindPane.id === 'messagesSide') ? $('inputSide') : $('input');   // the composer of the pane showing it
        if (ta) {
          const combined = rewindTexts.join('\n\n');
          ta.value = combined;
          ta.style.height = 'auto';
          ta.style.height = ta.scrollHeight + 'px';
          ta.select();
          ta.focus();
        }
      }
      return removed > 1 ? `Removed ${removed} messages.` : 'Removed last turn.';
    }
  });
}
registerRewindCommand();
registerDriftCommand();
registerHiddenCommand();
registerDeveloperCommand();
registerMouseCommand();
registerLiteCommand();

/* ---- Cache warmer (input-intent pre-send) ------------------------------- */
// Fires a 1-token completion carrying the stable prefix (system prompt + tool
// schema) when the user shows input intent after a quiet period, so the
// provider's prompt cache is warm before the real turn (cache-warmer-plan.md).
// The prefix is conversation-independent, so one warm-up serves every chat on
// the model. Skip with localStorage sandpie-cache-warmer = '0'.
const SandpieCacheWarmer = (function () {
  const TTL_MS = 25 * 60 * 1000;   // measured: NPAW cache full at +30min; 25 is conservative
  function enabled() { try { return localStorage.getItem('sandpie-cache-warmer') !== '0'; } catch (_) { return true; } }
  // ONE gate, per conversation: sp-cw-<convId> = last time this conv was warmed or sent.
  // Typing into a conv whose timer is stale fires ONE warm-up and stamps it; anything
  // within the TTL window (typing more, sending, other convs) never re-fires.
  function lastTouch(cid) { try { return +localStorage.getItem('sp-cw-' + cid) || 0; } catch (_) { return 0; } }
  function touch(cid) { try { localStorage.setItem('sp-cw-' + cid, String(Date.now())); } catch (_) {} }
  function isCold(cid) { return Date.now() - lastTouch(cid) > TTL_MS; }
  let inFlight = null;
  // Network warm-up (TTL-gated per conversation): the frozen prompt the send will
  // reuse, so the warmed prefix is the real one.
  // The tool definitions the next send needs, built now (rewording ~30 tools is the
  // costliest part of a send's config) and kept on the entry while their inputs hold
  // (_toolsFor). Resolves the chat id the tools are for: a chat not created yet (the
  // commonest first message) gets the id its first send will take, and that chat's
  // session id. A chat with no folder bound yet (not created, or still empty) has its
  // tools worded for the folder it WILL get — none is bound or created here.
  async function readyTools(cid, entry) {
    if (!entry) return null;
    if (!cid) {
      cid = _reserveConvId();
      if (entry.reservedId !== cid || !entry.sessionId) { entry.reservedId = cid; entry.sessionId = newSessionId(cid); }
    }
    const st = convStreams.get(cid);
    if (!(st && st.messages && st.messages.length)) { try { if (window.SandpieFolders && SandpieFolders.previewRunFolder) await SandpieFolders.previewRunFolder(cid); } catch (_) {} }
    try { _toolsFor(cid, entry); } catch (_) {}
    return cid;
  }
  async function warm(cid, entry) {
    if (!cid || !entry) return;
    if (typeof _liteOn === 'function' && _liteOn(cid)) return;
    if (!isCold(cid)) return;
    touch(cid);   // stamp the conv: one attempt per TTL window, success or not
    try {
      const t = _requestTarget(cid, entry);
      if (!t) return;
      const sp0 = (entry.systemPrompt && typeof entry.systemPrompt === 'object') ? entry.systemPrompt : { role: 'system', content: String(entry.systemPrompt || '') };
      const sp = _harnessPrompt(sp0);   // the lean notes a real turn appends (buildAgentConfig)
      // Built and sent by the worker, through the same tool/prompt transforms as a
      // real turn — a page-built body warmed a prefix no real request ever sent.
      getSandpieWorker().postMessage({ type: 'warmup', config: {
        url: t.url, headers: t.headers, model: t.model, tools: t.tools, layout: t.layout, systemPrompt: sp,
        session_id: entry.sessionId || null,   // same upstream routing as the real turn
      } });
      inFlight = true; setTimeout(() => { inFlight = null; }, 3000);
    } catch (_) {}
  }
  // Trigger: the user puts the cursor in the composer — a click / tap / keyboard focus
  // (desktop and mobile alike), well before the first word is typed. Every such
  // intent may prepare (it returns at once when the config is already built): the
  // LOCAL build is not TTL-gated — only the network warm-up is. Focus the app gives
  // the box by itself (page load, after a send) is not intent: a focus event counts
  // only with user activation (navigator.userActivation; absent API → counts).
  let lastPrep = 0;
  function onFocusIntent(el, ev) {
    if (!enabled()) return;
    if (ev && ev.type === 'focus') {
      try { if (navigator.userActivation && !navigator.userActivation.isActive) return; } catch (_) {}
    }
    const v = el && el.value != null ? el.value : '';
    if (v.startsWith('>>>')) return;   // command mode
    const now = Date.now();
    if (now - lastPrep < 1500) return;
    lastPrep = now;
    let cid = null;
    try { cid = _composerConv(el && el.id === 'inputSide' ? 'side' : 'main') || null; } catch (_) {}
    prepareStableConfig(cid, v).then(async (e) => {
      if (!e) return;
      const rc = await readyTools(cid, e);
      if (rc && !inFlight) warm(rc, e);
    }).catch(() => {});
  }
  function noteSend(cid) { if (cid) touch(cid); }
  return { onFocusIntent, noteSend, warm, isCold };
})();
window.SandpieCacheWarmer = SandpieCacheWarmer;   // module scope: expose for the composer listener + noteSend call sites
// Scroll a conversation's host to its end. The host is the scroll container, so
// this targets the pane the conversation was actually mounted in (main OR side)
// — loadConv used to scroll #messages unconditionally and left a conversation
// mounted into the focused right pane sitting at the top. Images render with no
// reserved height and fill in asynchronously, so re-pin when one loads if the
// view is still at the bottom (within that image's own height — i.e. the growth
// came from the image, not from the user scrolling up to read).
function scrollConvToEnd(s) {
  const host = s && s.host;
  if (!host || !host.parentNode) return;
  host.scrollTop = host.scrollHeight;
  host.querySelectorAll('img').forEach(img => {
    img.addEventListener('load', () => {
      const gap = host.scrollHeight - host.scrollTop - host.clientHeight;
      if (gap <= img.getBoundingClientRect().height + 2) host.scrollTop = host.scrollHeight;
    }, { once: true });
  });
}
function _finishProviderLoad(s) {
  if (!s || !s._providerLoading) return;
  s._providerLoading = false;
  if (window.SandpieProviders && SandpieProviders.refreshPickers) SandpieProviders.refreshPickers();
}

async function loadConv(id) {
  if (id === activeConvId) return;

  if (sidePanel?.isOpen && id === sidePanel.sideId) { sidePanel.flip(); return; }

  const prevId = activeConvId;

  // ── INSTANT UI SWITCH: all synchronous, no awaits before the panel changes.
  parkActiveConv();
  const s = ensureStream(id);
  const warm = !!s.messages.length;
  // Mark the provider unresolved BEFORE the synchronous mount repaints the chip.
  // If this stream is already loading, preserve its current phase: its meta may
  // have landed already while the (possibly large) transcript is still reading.
  if (!warm && !s._loading) s._providerLoading = true;
  mountConv(id);                       // sets activeConvId, mounts the (possibly empty) host
  localStorage.setItem('sandpie-active-conv', id);
  convLastViewed.set(id, new Date().toISOString());
  document.body.classList.remove('sidebar-open');
  const btn = document.querySelector('.hamburger');
  if (btn) btn.textContent = '☰';

  if (warm) {
    // Warm — content already loaded; just scroll + refresh the sidebar.
    // Remounts do not replay messages, so restore their Live Bubble DOM here too.
    syncHistoricalLiveBubbles(s.host);
    scrollConvToEnd(s);
    await refreshConversationList();
    return;
  }

  // ── COLD: load in the background — the panel has already switched. ──
  if (s._loading) return;   // a load for this conv is already in flight — it will render when done
  s._loading = true;
  (async () => {
    try {
      // Save the PREVIOUS conversation in the background (its data is still in
      // its stream); no longer blocks the switch.
      if (prevId) { try { await saveConv(prevId, { touchUpdated: false }); } catch (_) {} }

      const loc = await convLocation(id);
      if (!loc.format) {
        Sandpie.banner.show('Could not open that conversation.');
        if (prevId) mountConv(prevId);
        return;
      }
      // Dehydrated archive: fetch the body from the cloud before the size probe
      // (getFileSize returns 0 for a missing file → would render as empty).
      await ensureLocalConvFile(loc.format === 'new' ? jsonlPath(id, loc.archived) : convPath(id, loc.archived));

      // Read the tiny meta file first (title, compaction, msgCount, etc.)
      let meta = {};
      if (loc.format === 'new') {
        try { meta = JSON.parse(await opfs.read(metaPath(id, loc.archived))); } catch {}
      } else {
        // Legacy .json: no incremental path — fall back to full load
        const data = await readConvData(id);
        if (!data) { Sandpie.banner.show('Could not open that conversation.'); if (prevId) mountConv(prevId); return; }
        hydrateStreamFromData(s, data);
        s.providerId = data.providerId || null;
        _finishProviderLoad(s);
        renderConversation(s.messages, s.compaction, s.host);
        if (s.readOnlyViewer) _notifyReadOnlyConv(s);   // render wiped the mount-time notice
        scrollConvToEnd(s);
        await refreshConversationList();
        return;
      }

      // ── Incremental load: read the END of the JSONL first ──
      const jp = jsonlPath(id, loc.archived);
      s.compaction = meta.compaction || null;
      s.ladder = meta.ladder || null;
      s.todos = meta.todos || null;
      s.filesTouched = meta.filesTouched || null;
      // The conversation's folder (folders.js; meta.folder: a browser folder or a cloud folder ref).
      // Missing here, a cold-opened chat showed "Auto folder" and its next message bound a NEW auto
      // folder over the real one — the same line hydrateStreamFromData has for the full-load path.
      if ('folder' in meta && !s._folderSet) s.folder = meta.folder || null;
      if ('pcFolder' in meta && !s._folderSet) s.pcFolder = meta.pcFolder || null;
      s.artifactThumbs = meta.artifactThumbs || null;
      s.lastTurn = meta.lastTurn || null;
      s.projectId = meta.projectId || null;
      s.providerId = meta.providerId || null;
      s.reasoningLevel = meta.reasoningLevel || null;
      s.dockRoundStart = meta.dockRoundStart || null;
      // The tiny meta carries everything the picker needs. Show the real model
      // now; the transcript read below can be much slower (or cloud-hydrated).
      _finishProviderLoad(s);
      const fileSize = await opfs.getFileSize(jp);

      if (!fileSize) {
        // Empty conversation (no messages yet) — UNLESS the meta says there should
        // be a body (meta-without-body orphan): keep the conv loadable and flag a
        // full rewrite so the next save regenerates the .jsonl from memory/cloud.
        if ((meta.msgCount || 0) > 0 && (await _convBodyInCloud(jp))) {
          // The body is in the cloud but could not be downloaded (offline?). Don't
          // treat it as empty: a save would replace the real history.
          s.messages = [];
          s.persistedCount = meta.msgCount;
          s._forceJsonlRewrite = false;
          s._bodyUnavailable = true;
          console.warn('[sandpie] conversation history could not be downloaded:', id);
        } else if ((meta.msgCount || 0) > 0) {
          s.messages = [];
          s.persistedCount = 0;
          s._forceJsonlRewrite = true;
          console.warn('[sandpie] conversation meta without body — will rewrite on next save:', id);
        } else {
          s.messages = [];
          s.persistedCount = 0;
          s._forceJsonlRewrite = false;
        }
        renderConversation(s.messages, s.compaction, s.host);
        if (s.readOnlyViewer) _notifyReadOnlyConv(s);   // render wiped the mount-time notice
        if (s._bodyUnavailable) addMsg('err', "This conversation's history couldn't be downloaded (are you offline?). Open it again to retry — nothing is saved to it until then.", s.host);
        await refreshConversationList();
        return;
      }
      s._bodyUnavailable = false;

      // Atomic load: read the WHOLE JSONL and render it in one pass, then scroll to
      // the bottom. No progressive chunking / prepends — that caused a load-time
      // jiggle that couldn't be fully tamed. Mirrors the legacy .json full-load
      // path above; renderConversation handles compaction + pending asks + timer.
      let text = '';
      try { text = await opfs.read(jp); } catch (_) {}
      const allMsgs = [];   // chronological (oldest→newest), as stored
      for (const line of text.split('\n')) {
        const t = line.trim();
        if (!t) continue;
        try { allMsgs.push(JSON.parse(t)); } catch (_) { /* tolerate a torn trailing line */ }
      }
      s.messages = allMsgs;
      s.persistedCount = meta.msgCount || allMsgs.length;
      s._forceJsonlRewrite = false;
      // Repair duplicated history blocks and persist the repair right away (the
      // save chain keeps it ordered before any subsequent turn's writes).
      const dupRemoved = repairDuplicateHistory(allMsgs, s.compaction);
      if (dupRemoved) {
        console.warn('[sandpie] repaired conversation', id, '— removed', dupRemoved, 'duplicated messages');
        s.persistedCount = allMsgs.length;
        s._forceJsonlRewrite = true;
        saveConv(id, { touchUpdated: false }).catch(() => {});
      }
      renderConversation(allMsgs, s.compaction, s.host);
      if (s.readOnlyViewer) _notifyReadOnlyConv(s);   // render wiped the mount-time notice
      scrollConvToEnd(s);
      await refreshConversationList();
    } finally {
      // Every exit (including a missing/corrupt file) leaves the loading state.
      _finishProviderLoad(s);
      s._loading = false;
    }
  })();
}

// Load a conversation into its stream WITHOUT mounting it (a routine run in the
// background). Same rules as the side panel's _lazyLoad: the stream is registered
// before any await, and a failed load leaves no empty stream behind.
async function _loadStreamDetached(id) {
  if (convStreams.has(id)) {
    const s = convStreams.get(id);
    while (s._loading) await new Promise(r => setTimeout(r, 100));
    return s;
  }
  const s = ensureStream(id);
  s._loading = true;
  try {
    const data = await readConvData(id);
    if (!data || !data._format) throw new Error('conversation not found: ' + id);
    hydrateStreamFromData(s, data);
    s.providerId = data.providerId || null;
    s.reasoningLevel = data.reasoningLevel || null;
    s.projectId = data.projectId || null;
    renderConversation(s.messages, s.compaction, s.host);
    return s;
  } catch (e) {
    if (!s.messages.length) convStreams.delete(id);
    throw e;
  } finally {
    s._loading = false;
  }
}
// One run of a routine (routines.js): a new turn in the routine's conversation,
// created on the first run. Resolves when the turn ends. { deferred: true } when the
// conversation is busy (the user is chatting in it): the scheduler tries again later.
const _routineIdsTaken = new Set();
async function runRoutineTurn(r) {
  const at = new Date().toISOString();
  let id = r.convId || null;
  let s = null;
  if (id) {
    try { s = await _loadStreamDetached(id); }
    catch (e) { console.warn('[sandpie] routine conversation unavailable, starting a new one:', id, e); id = null; }
  }
  if (s && (s.generating || s._bodyUnavailable)) return { deferred: true };
  if (!id) {
    // newConvId() is per second: two routines due in the same tick need distinct ids. The id
    // is reserved before the await, or both runs see it free and share one conversation.
    let base = newConvId(), n = 1;
    id = base;
    for (;;) {
      if (!convStreams.has(id) && !_routineIdsTaken.has(id)) {
        _routineIdsTaken.add(id);
        const free = !(await convLocation(id)).format;
        if (free) break;
        _routineIdsTaken.delete(id);
      }
      id = base + '-' + (++n);
    }
    s = ensureStream(id);
    _routineIdsTaken.delete(id);
    s._routineInit = { routine: r.name, title: r.title, lastRun: at };
  } else {
    await updateConvFile(id, { routine: r.name, routineLastRun: at });
  }
  // Same instructions as last time? The divider says so when they changed.
  let changed = false;
  for (let i = s.messages.length - 1; i >= 0; i--) {
    const m = s.messages[i];
    if (m && m._routine) { changed = !!r.hash && m._routine.v !== r.hash; break; }
  }
  const when = new Date(at).toLocaleString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const text = `[Routine "${r.title}" (${r.schedule}) — scheduled run, ${when}. Earlier runs, if any, are above in this conversation.]\n\n${r.body}`;
  await sendSingle(text, s, { routine: { name: r.name, at, v: r.hash || '', changed } });
  return { ok: true, convId: id };
}

async function newConversation() {
  await saveActiveConv();
  // "+ New chat" always opens in the MAIN pane and leaves the side panel alone.
  // It used to mount into the FOCUSED pane, so with the focus on the right it
  // silently unmounted the conversation the user had docked there.
  const main = $('messages');
  parkPaneConv(main);
  const id = newConvId();
  const s = ensureStream(id);
  // Show the last-used folder as already selected the moment a new chat opens
  // (mt-folder chip + home picker), not only after the first message binds it.
  try { if (window.SandpieFolders) SandpieFolders.seedLast(id); } catch (_) {}
  mountConv(id, main);
  if (sidePanel?.isOpen && sidePanel.activeIsRight) sidePanel.focusPane(false);
  convLastViewed.set(id, new Date().toISOString());
  await refreshConversationList();
}
// Conversation-list row cache (see listConversations). Rows are keyed by
// archived-state + id and invalidated by file:changed/file:deleted on
// conversation meta paths (registered in bootConversations). JSONL appends are
// filtered out — they fire constantly during a turn but never change a row.
const _convRowCache = new Map();

// --- Archived content search via the sync provider (archive-dehydration step 1) ---
// Archived conversations are matched by CLOUD content search (provider cloudSearch
// scoped to the archived folder) instead of reading every archived .jsonl from
// OPFS. Used by the unified Search modal (the sidebar never lists
// archived rows). Results are cached per query string (invalidated by any
// file:changed/file:deleted under the archived dir). Returns a Set of
// conversation ids whose content matched the query.
const _archSearchCache = new Map();
function _archSearchInvalidate() { _archSearchCache.clear(); }
// Search Dropbox metadata, not archives' bytes. Cache a few completed queries;
// never replace another query's result when an older request settles late.
// Only body files directly inside ARCHIVED_DIR count; a title-sidecar filename
// hit must not be mislabelled as cloud content. Cursor pagination is bounded
// by the provider, so a large archive never has to be downloaded or scanned.
async function searchArchivedCloud(q) {
  const rows = await searchArchivedCloudMatches(q);
  return new Set(rows.map(x => x.id));
}
async function searchArchivedCloudMatches(q, { signal } = {}) {
  q = String(q || '').trim();
  if (!q) return [];
  const key = q.toLowerCase() + (signal ? ' |modal' : ' |archive');
  const cached = _archSearchCache.get(key);
  if (cached) return cached;
  const promise = (async () => {
    const found = new Map();
    const sp = window.Sandpie && Sandpie.syncProvider && Sandpie.syncProvider();
    if (!sp || !sp.cloudConnected || !sp.cloudConnected() || !sp.cloudSearch || !sp.workingRoot) return [];
    const scope = sp.workingRoot() + '/' + ARCHIVED_DIR;
    const prefix = scope.toLowerCase() + '/';
    let cursor = '';
    do {
      if (signal && signal.aborted) throw new DOMException('Search cancelled', 'AbortError');
      const r = await sp.cloudSearch(q, scope, { maxResults: 100, cursor, signal });
      for (const m of r.matches || []) {
        const p = String(m.path || '');
        if (m.kind && m.kind !== 'file') continue;
        if (!p.toLowerCase().startsWith(prefix)) continue;
        const name = p.slice(prefix.length);
        if (name.includes('/') || !/\.txt$/i.test(name)) continue;
        const id = name.slice(0, -4);
        if (!id) continue;
        const old = found.get(id) || { id, modified: '' };
        if (m.modified > old.modified) old.modified = m.modified;
        found.set(id, old);
      }
      cursor = r.hasMore && r.cursor ? r.cursor : '';
    } while (cursor);
    return [...found.values()].sort((a, b) => (b.modified || b.id).localeCompare(a.modified || a.id));
  })();
  _archSearchCache.set(key, promise);
  if (_archSearchCache.size > 8) _archSearchCache.delete(_archSearchCache.keys().next().value);
  try { return await promise; } catch (e) { if (_archSearchCache.get(key) === promise) _archSearchCache.delete(key); throw e; }
}

// Module-scope service for the unified Ctrl/Cmd+K modal (explicit window export
// because this file is an ES module). Matched metas are read at most once; bodies
// are NEVER hydrated for search. Opening the returned chat handles that later.
async function searchArchivedRows(q, opts = {}) {
  const matches = await searchArchivedCloudMatches(q, opts);
  if (!matches.length) return [];
  const rows = await readArchivedRows(matches.map(m => m.id));
  const byId = new Map(rows.filter(Boolean).map(row => [row.id, row]));
  return matches.map(match => {
    const row = byId.get(match.id) || { id: match.id, title: '(archived conversation)', updated: match.id, archived: true };
    return { ...row, id: match.id, archived: true, sub: 'Archived · Dropbox', updated: match.modified || row.updated };
  });
}
window.SandpieArchivedSearch = { search: searchArchivedRows };

// MODULE SCOPE (not nested in listConversations): the bootConversations
// file:changed/file:deleted listener and archive search both call
// _archSearchInvalidate()/searchArchivedCloud() outside that function.
async function listConversations() {
  // Scan the ACTIVE dir only. The sidebar never lists archived conversations
  // (archive discovery lives in the unified Search modal), so the archived
  // dir is not scanned here at all — at 10k+ conversations re-reading archived
  // metas on every keystroke would dominate the search path. listArchived()
  // owns the archived listing. A conv may have a new meta file AND a legacy
  // .json (kept as a backup); prefer the new format. Classify .meta.json BEFORE
  // plain .json (since ".meta.json" also ends with ".json").
  const found = new Map();   // id -> { archived: false, format }
  {
    // Metas a device on older code left in sandpie/conversations come over first, so the
    // listing below (and every metaPath() reader after it) finds them in the new place.
    try { await adoptOldMetas(); } catch (_) {}
    let entries = [];
    try { entries = await opfs.listDir(META_DIR); } catch { /* no chats yet */ }
    for (const e of entries) {
      if (e.kind !== 'file' || !e.name.endsWith(META_SUFFIX)) continue;
      found.set(e.name.slice(0, -META_SUFFIX.length), { archived: false, format: 'new' });
    }
    // Legacy monolithic <id>.json files still live beside the bodies.
    entries = [];
    try { entries = await opfs.listDir(CONV_DIR); } catch { /* empty */ }
    for (const e of entries) {
      if (e.kind !== 'file' || e.name.endsWith(META_SUFFIX) || !e.name.endsWith('.json')) continue;
      const id = e.name.slice(0, -5);
      if (!found.has(id)) found.set(id, { archived: false, format: 'old' });
    }
  }

  // Steady-state refreshes reuse cached rows instead of re-reading every meta
  // (that was ~3.4s of the conversation-switch cost with many convs).
  const rows = await Promise.all(
    [...found.entries()].map(async ([id, loc]) => {
      const key = 'n:' + id;
      if (_convRowCache.has(key)) return _convRowCache.get(key);
      const row = await readConvMetaRow(id, false, loc.format);
      if (row) _convRowCache.set(key, row);
      return row;
    }),
  );
  // Prune rows for conversations that no longer exist (deleted / moved archive).
  const alive = new Set([...found.entries()].map(([id]) => 'n:' + id));
  for (const key of _convRowCache.keys()) if (!alive.has(key)) _convRowCache.delete(key);
  const out = rows.filter(Boolean);

  for (const c of out) {
    if (!convLastViewed.has(c.id)) convLastViewed.set(c.id, c.updated || '');
  }
  return out.sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
}
// Patch conversation metadata (title / pinned / archived / compaction / …). New
// format → rewrite ONLY the tiny meta file (O(1), regardless of chat size — this
// is what makes rename/pin instant). Legacy → patch the .json in place (still O(N)
// until the conv migrates on its next full save/open). Never touches messages.
async function updateConvFile(id, patch) {
  const loc = await convLocation(id);
  if (loc.format === 'new') {
    let meta = {}; try { meta = JSON.parse(await opfs.read(metaPath(id, loc.archived))); } catch { return; }
    Object.assign(meta, patch);
    const p = metaPath(id, loc.archived);
    await opfs.write(p, JSON.stringify(meta));
    Sandpie.events.emit('file:changed', p);
    // Keep a warm stream's mirrored fields in step so its next save doesn't revert them.
    const s = convStreams.get(id);
    if (s && 'compaction' in patch) s.compaction = patch.compaction || null;
    _refreshPaneBarsFor(id);
    return;
  }
  if (loc.format === 'old') {
    const p = convPath(id, loc.archived);
    let data; try { data = JSON.parse(await opfs.read(p)); } catch { return; }
    Object.assign(data, patch);
    await opfs.write(p, JSON.stringify(data));
    Sandpie.events.emit('file:changed', p);
    _refreshPaneBarsFor(id);
  }
}
async function renameConv(id, current) {
  const next = await sandpiePrompt('Rename conversation', current);
  if (next == null) return;
  const trimmed = next.trim();
  if (!trimmed || trimmed === current) return;
  // titleLocked: a title the user typed is final — auto-titling must never
  // overwrite it, however the conversation is used later.
  await updateConvFile(id, { title: trimmed, titleLocked: true });
  await refreshConversationList();
}
async function togglePinConv(id, currentlyPinned) {
  await updateConvFile(id, { pinned: !currentlyPinned });
  await refreshConversationList();
}
async function toggleArchiveConv(id, currentlyArchived) {
  // Archive is a folder move. Relocate every file that exists for this conv (new
  // meta + jsonl, and/or a legacy .json backup) from one dir to the other, patching
  // the archived/pinned flags inside the JSON-shaped ones. Not data loss — a move.
  const from = currentlyArchived, to = !currentlyArchived;
  const pairs = [
    [metaPath(id, from), metaPath(id, to)],
    [jsonlPath(id, from), jsonlPath(id, to)],
    [convPath(id, from), convPath(id, to)],
  ];
  // Dehydrated archive: fetch cloud-only source files first — the move below
  // skips unreadable files, which would leave the body behind in the archive.
  for (const p of [metaPath(id, from), jsonlPath(id, from), convPath(id, from)]) {
    await ensureLocalConvFile(p);
  }
  for (const [src, dst] of pairs) {
    let content; try { content = await opfs.read(src); } catch { continue; }
    if (src.endsWith(META_SUFFIX) || src.endsWith('.json')) {
      try { const o = JSON.parse(content); o.archived = to; if (to) delete o.pinned; content = JSON.stringify(o); } catch {}
    }
    try {
      await opfs.write(dst, content); Sandpie.events.emit('file:changed', dst);
      await opfs.remove(src); Sandpie.events.emit('file:deleted', src);
    } catch (e) { console.warn('toggleArchiveConv move failed:', src, e); }
  }
  await refreshConversationList();
}
async function duplicateConv(id, title) {
  const data = await readConvData(id);
  if (!data) { Sandpie.banner.show('Could not duplicate that conversation.'); return; }
  const newId = newConvId();
  const now = new Date().toISOString();
  await rewriteConvJsonl(newId, false, data.messages || []);
  const meta = {
    id: newId,
    title: '(copy) ' + (data.title || title || '(no title)'),
    created: now, updated: now, pinned: false,
    msgCount: (data.messages || []).length,
  };
  if (data.compaction) meta.compaction = data.compaction;
  if (data.todos) meta.todos = data.todos;
  if (data.filesTouched) meta.filesTouched = data.filesTouched;
  if (data.artifactThumbs) meta.artifactThumbs = data.artifactThumbs;
  // A duplicate stays in the same project as its original.
  if (data.projectRoot) { meta.projectRoot = data.projectRoot; meta.projectNs = data.projectNs || 'home'; }
  if (data.folder) meta.folder = data.folder;   // …and works in the same folder
  if (data.pcFolder) meta.pcFolder = data.pcFolder;
  // Intentionally do NOT copy session_id: the duplicate is a distinct
  // conversation and must get its own cache key (ensureSessionId on first send).
  const mp = metaPath(newId, false);
  await opfs.write(mp, JSON.stringify(meta));
  Sandpie.events.emit('file:changed', mp);
  await refreshConversationList();
}
async function deleteConv(id, title) {
  const dbxNote = Sandpie.syncProvider()?.isConnected?.() ? ' This will also remove the cloud copy.' : '';
  if (!confirm(`Delete conversation "${title}"?${dbxNote}`)) return;
  await _deleteConvFiles(id);
}
async function _deleteConvFiles(id) {
  releaseConvWriterLock(id);   // gone conversations shouldn't pin a writer lock
  // Explicit user delete removes EVERY file for this id in both dirs — the new pair
  // AND any legacy .json backup. Leaving the .json behind would resurrect the conv
  // on the next list scan. (This is the one place old files are intentionally
  // removed; migration never does.)
  for (const archived of [false, true]) {
    // (oldMetaPath: a copy a device on older code may have left in sandpie/conversations,
    // which the next list scan would otherwise move over and show again)
    for (const p of [metaPath(id, archived), jsonlPath(id, archived), convPath(id, archived)].concat(archived ? [] : [oldMetaPath(id)])) {
      try { await opfs.remove(p); } catch {}   // NotFound is fine (cloud-only file)
      Sandpie.events.emit('file:deleted', p);   // unconditional: deletes the cloud copy too
    }
  }

  const stream = convStreams.get(id);
  if (stream) {
    if (stream.abort) stream.abort.abort();
    if (stream.timerInterval) clearInterval(stream.timerInterval);
    if (stream.host && stream.host.parentNode) {
      _unmountHost(stream.host);   // evacuates the home lists first: deleting a conv must not delete them
      _placeHome();
    }
    convStreams.delete(id);
  }

  if (sidePanel) sidePanel.notifyDeleted(id);
  _paneForgetDeleted(id);
  await refreshConversationList();
}
// Pane manager: the focused pane's chat was deleted — the pane shows nothing (or the
// side panel's chat moves over). Only the pane manager changes which chat is focused.
function _paneForgetDeleted(id) {
  if (id !== activeConvId) return;
  activeConvId = null;
  localStorage.removeItem('sandpie-active-conv');
  const promoted = sidePanel?.promoteSideToActive();
  if (!promoted) refreshSendButtonForActive();
}
// ---- Bulk actions over a multi-conversation selection ----
// Pin every selected conversation (idempotent). One list refresh at the end.
async function bulkPinConvs(ids) {
  for (const id of ids) await updateConvFile(id, { pinned: true });
  _selClear();
  await refreshConversationList();
}
async function bulkArchiveConvs(ids) {
  for (const id of ids) await toggleArchiveConv(id, false);
  _selClear();
  await refreshConversationList();
}
async function bulkDuplicateConvs(ids) {
  for (const id of ids) await duplicateConv(id, '');
  _selClear();
  await refreshConversationList();
}
async function bulkDeleteConvs(ids) {
  const n = ids.length;
  const dbxNote = Sandpie.syncProvider()?.isConnected?.() ? ' This will also remove the cloud copy.' : '';
  if (n === 1) { await deleteConv(ids[0], '(selected)'); return; }
  if (!confirm(`Delete ${n} conversations?${dbxNote}`)) return;
  for (const id of ids) await _deleteConvFiles(id);
  _selClear();
  await refreshConversationList();
}
function fmtRelTime(iso) {
  if (!iso) return '';
  const then = new Date(iso);
  const now = new Date();
  const sec = Math.floor((now - then) / 1000);
  if (sec < 60) return 'now';
  const min = Math.floor(sec / 60);
  if (min < 60) return min + 'm';
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr + 'h';
  // Days from there on (45d, 400d): m/h/d read the same in every language, so the
  // label needs no translation — weeks/months/years would.
  return Math.floor(hr / 24) + 'd';
}
// A conversation's time label: fmtRelTime(), except that one updated in the last minute
// (a turn that just finished) shows a tick instead of "now" — accent while unseen, like the text.
function setRelTime(el, iso) {
  const t = fmtRelTime(iso);
  if (t !== 'now') { el.textContent = t; return; }
  el.classList.add('just-done');
  el.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}
// Sibling to fmtRelTime() above. That renders a past instant as a coarse
// "time ago" (5m, 2h); this renders an elapsed DURATION (seconds, possibly
// fractional) as a compact h/m/s string — 45s, 1m0s, 1h10m0s. It is the single
// home for the hour/minute/second breakdown so the live message timer and its
// settled "done" label stay in lockstep. Pass tenths=true to keep one decimal
// on sub-10s durations (used for the final settled time, e.g. 3.4s).
function fmtElapsed(totalSec, tenths = false) {
  totalSec = Math.max(0, totalSec || 0);
  if (totalSec < 60) {
    return (tenths && totalSec < 10) ? `${totalSec.toFixed(1)}s` : `${Math.floor(totalSec)}s`;
  }
  const s = Math.floor(totalSec % 60);
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return h > 0 ? `${h}h${m}m${s}s` : `${m}m${s}s`;
}
// ---- Multi-conversation selection (shift/ctrl click + shift-drag rubber band) ----
// PC-first: shift+click = range (anchor to row), ctrl/cmd+click = toggle, 


// ---- Artifact cards: one per path, at turn end -------------------------
// Live `artifact:` results are collected on the renderer instead of rendering
// immediately (see the sentinel branch). At turn end -- which covers respond(),
// an abort and a worker death alike, so nothing is ever stranded -- the list is
// deduped by path and filtered to what still exists, then rendered at the
// bottom of the host. A file written three times is one card; a temp file that
// was deleted before the turn ended is none.
function flushTurnArtifacts(renderer) {
  const list = renderer && renderer.pendingArtifacts;
  if (!list || !list.length) return;
  renderer.pendingArtifacts = [];
  const host = renderer.host;
  (async () => {
    const seen = new Set();
    for (const raw of list) {
      const clean = String(raw || '').replace(/^\/+/, '');
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      let resolved = clean;
      try {
        resolved = await resolveArtifactPath(clean);
        if (!(await opfs.exists(resolved))) continue;   // gone by now -> no card
      } catch (_) { continue; }
      // Already on screen (a replay, or an earlier flush)? data-artifact-path
      // holds the RESOLVED path and can carry a sandpie/ prefix the sentinel
      // never had, so compare both sides normalised rather than by string.
      const norm = (x) => String(x || '').replace(/^\/+/, '').replace(/^files\//, '')
        .replace(/^sandpie\//, '').replace(/\/+$/, '');
      const want = norm(resolved);
      const already = host && host.querySelectorAll &&
        [...host.querySelectorAll('.artifact-wrap[data-artifact-path]')]
          .some((w) => norm(w.dataset.artifactPath) === want);
      if (already) continue;
      try { renderArtifact(host, clean); } catch (_) {}
    }
  })();
}

// ---- Message actions: a kebab in the top-right, menu on click ----------
// The per-message toolbar used to sit permanently under every reply -- three
// icons on every turn, which in a long thread is pure chrome. The buttons and
// their handlers are unchanged; they just live inside a popover now, and the
// only thing on screen is a 3-dot mark that fades in when you are over the
// message. Anchored top-right of the block.
const KEBAB_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true">' +
  '<circle cx="8" cy="3.2" r="1.35"/><circle cx="8" cy="8" r="1.35"/><circle cx="8" cy="12.8" r="1.35"/></svg>';
function _closeKebabs(except) {
  document.querySelectorAll('.msg.kebab-open').forEach((m) => {
    if (m === except) return;
    m.classList.remove('kebab-open');
    const k = m.querySelector(':scope > .msg-kebab');
    if (k) k.setAttribute('aria-expanded', 'false');
  });
}
function attachKebab(msgEl) {
  if (!msgEl || msgEl.querySelector(':scope > .msg-kebab')) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'msg-kebab';
  btn.title = 'Message actions';
  btn.setAttribute('aria-label', 'Message actions');
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = KEBAB_SVG;
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const open = msgEl.classList.toggle('kebab-open');
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    _closeKebabs(msgEl);
  });
  msgEl.appendChild(btn);
}
// One document listener closes any open menu: clicking elsewhere, pressing
// Escape, or running an action (the buttons live inside the menu, so their
// click bubbles to here).
document.addEventListener('click', () => _closeKebabs(null));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') _closeKebabs(null); });

// A text label beside each icon in the message-actions menu. Plain English
// text: the languages.js chrome sweep translates the label (and the button's
// title/aria-label) from its CHROME dict, so no per-language code lives here.
function actLabel(btn, en) {
  const s = document.createElement('span');
  s.className = 'act-label';
  s.textContent = en;
  btn.appendChild(s);
}

// ---- Collapsible sidebar groups (Pinned / Today / Yesterday / months / years) ----
// State lives per DEVICE in localStorage, keyed by the group LABEL, because the
// labels are what persist across renders -- the rows under "Today" are different
// conversations tomorrow, but "Today" is still the group the user closed.
//
// The rows stay in the DOM and are hidden with a class. `hidden` as an attribute
// would NOT work: ul.fs-list li sets display:flex, which beats [hidden]'s
// display:none.
const _CG_KEY = 'sandpie-conv-collapsed';
let _cgCollapsed = new Set();
try { _cgCollapsed = new Set(JSON.parse(localStorage.getItem(_CG_KEY) || '[]')); } catch (e) {}
function _cgSave() {
  try { localStorage.setItem(_CG_KEY, JSON.stringify([..._cgCollapsed])); } catch (e) {}
}
// Rows belonging to a header = every sibling until the next header.
function _cgRowsOf(head) {
  const out = [];
  let n = head.nextElementSibling;
  while (n && !n.classList.contains('conv-group')) { out.push(n); n = n.nextElementSibling; }
  return out;
}
function _cgApply(head) {
  const label = head.dataset.group || '';
  const closed = _cgCollapsed.has(label);
  const rows = _cgRowsOf(head);
  for (const r of rows) r.classList.toggle('conv-row-hidden', closed);
  head.classList.toggle('cg-closed', closed);
  head.setAttribute('aria-expanded', closed ? 'false' : 'true');
  // The count only appears while closed -- open, the rows speak for themselves.
  const n = head.querySelector('.cg-n');
  if (n) n.textContent = closed ? String(rows.length) : '';
}
function _cgToggle(head) {
  const label = head.dataset.group || '';
  if (_cgCollapsed.has(label)) _cgCollapsed.delete(label);
  else {
    _cgCollapsed.add(label);
    // Never leave a selection hidden behind a closed header: a bulk action on
    // rows the user cannot see is exactly the kind of surprise to design out.
    let touched = false;
    for (const r of _cgRowsOf(head)) {
      if (r.dataset.cid && _selConvs.delete(r.dataset.cid)) touched = true;
    }
    if (touched) _selHighlight();
  }
  _cgSave();
  _cgApply(head);
}
// Re-apply every header after the list is rebuilt.
function _cgApplyAll() {
  const ul = $('convList');
  if (ul) for (const h of ul.querySelectorAll('li.conv-group')) _cgApply(h);
}

// shift+drag on empty list space = rubber-band, right-click on selection = bulk
// actions (Pin all / Archive all / Duplicate all / Delete all). Plain click opens.
const _selConvs = new Set();
let _selAnchor = -1;
function _selectedRowCids() {
  const out = [];
  const ul = $('convList');
  if (ul) for (const li of ul.querySelectorAll('li[data-cid]')) out.push(li.dataset.cid);
  return out;
}
function _selIndex(cid) { return _selectedRowCids().indexOf(cid); }
function _selHighlight() {
  const ul = $('convList');
  if (ul) for (const li of ul.querySelectorAll('li[data-cid]'))
    li.classList.toggle('selected', _selConvs.has(li.dataset.cid));
}
function _selClear() { _selConvs.clear(); _selAnchor = -1; _selHighlight(); }
function _selRangeTo(i, j, add) {
  const rows = _selectedRowCids();
  const lo = Math.min(i, j), hi = Math.max(i, j);
  for (let k = lo; k <= hi; k++) {
    const id = rows[k];
    if (id && add) _selConvs.add(id);
  }
  _selAnchor = hi;
  _selHighlight();
}
// ---- conversation-row drag state -------------------------------------------
// A native HTML5 drag belongs to its SOURCE element: the browser dispatches
// `dragend` to the very <li> the drag started on. refreshConversationList()
// rebuilds the sidebar with replaceChildren(), so any refresh that lands while a
// drag is in flight destroys that node — `dragend` is then never dispatched, the
// drag session is never torn down, and the page stops responding to the mouse
// with nothing in the console (the dashed drop outline just stays up). The drop
// handler itself ends in refreshConversationList(), so this fired on EVERY drop.
// Refreshes requested during a drag are therefore deferred to dragend.
let _convDragging = false;
let _convRefreshPending = false;
function _endConvDrag() {
  if (!_convDragging) return;
  _convDragging = false;
  const w = $('messagesWrap'); if (w) w.classList.remove('drop-target');
  if (_convRefreshPending) { _convRefreshPending = false; refreshConversationList(); }
}
// Nets for a drag that never delivers `dragend` to the row that started it
// (re-render races, drags that leave the window, an OS drag loop that ends
// without notifying the page). `mouseup`, `pointerdown` and `keydown` cannot
// fire while a drag is in flight, so any one of them arriving proves the drag is
// over — without them a missed dragend would freeze the sidebar permanently.
if (typeof document !== 'undefined') {
  for (const t of ['dragend', 'mouseup', 'pointerdown', 'keydown']) {
    document.addEventListener(t, _endConvDrag, true);
  }
  window.addEventListener('blur', _endConvDrag);
}
// ---- Routine rows (routines.js) ----
const _rT = (s, v) => (window.SandpieLanguage && SandpieLanguage.t) ? SandpieLanguage.t(s, v) : (v ? Object.keys(v).reduce((o, k) => o.split('{' + k + '}').join(String(v[k])), s) : s);
function _routineTip(r) {
  if (r.error) return _rT('This routine does not run: {x}', { x: r.error });
  if (!r.enabled) return _rT('Paused — {x}', { x: r.schedule });
  return r.schedule + (r.next ? '\n' + _rT('Next run: {x}', { x: _routineStamp(r.next.toISOString()) }) : '');
}
function _routineMenuItems(r, c) {
  const R = window.SandpieRoutines;
  const items = [
    { label: _rT('Run now'),                                    action: () => R.runNow(r.name) },
    { label: _rT('Edit routine'),                               action: () => R.open(r.name) },
    { label: _rT('Rename routine'),                             action: () => R.rename(r.name, r.title) },
    { label: _rT(r.enabled ? 'Pause routine' : 'Resume routine'), action: () => R.setEnabled(r.name, !r.enabled) },
  ];
  if (c && !isMobileViewport() && !_isFocusedConv(c.id) && !(sidePanel?.isOpen && c.id === sidePanel.sideId)) {
    items.push({ label: _rT('View in side panel'), action: () => sidePanel.open(c.id) });
  }
  // Demote: the file goes, the conversation stays as a normal chat.
  items.push({ label: _rT(c ? 'Unregister (keep as normal chat)' : 'Unregister routine'), action: () => R.unregister(r.name) });
  items.push({ label: _rT('Delete routine'), danger: true, action: () => R.remove(r.name) });
  return items;
}
// The badge a routine row shows in place of the relative time: paused, broken.
function _routineBadge(meta, r) {
  if (r.error) { meta.textContent = '!'; meta.style.color = 'var(--sp-danger)'; meta.style.fontWeight = '700'; return true; }
  if (window.SandpieRoutines && SandpieRoutines.isRunning(r.name)) { const dot = document.createElement('span'); dot.className = 'gen-dot'; meta.appendChild(dot); return true; }
  if (!r.enabled) { meta.textContent = _rT('off'); return true; }
  return false;
}
// A routine that has not run yet has no conversation: its row opens the .md.
function buildRoutineLi(r) {
  const li = document.createElement('li');
  li.className = 'routine-row';
  li.dataset.routine = r.name;
  const span = document.createElement('span');
  span.className = 'name';
  span.textContent = r.title;
  span.title = _routineTip(r);
  li.appendChild(span);
  const meta = document.createElement('span');
  meta.className = 'conv-meta';
  if (!_routineBadge(meta, r)) meta.textContent = '–';
  meta.title = span.title;
  li.prepend(meta);
  li.addEventListener('click', () => window.SandpieRoutines && SandpieRoutines.open(r.name));
  const menu = (ev) => showContextMenu(ev.clientX, ev.clientY, _routineMenuItems(r, null));
  li.addEventListener('contextmenu', (ev) => { ev.preventDefault(); menu(ev); });
  attachLongPress(li, menu);
  return li;
}
function buildConvLi(c, idx) {

  const li = document.createElement('li');
  li.dataset.cid = c.id;
  if (_isFocusedConv(c.id)) li.classList.add('active');
  if (sidePanel?.isOpen && c.id === sidePanel.sideId) li.classList.add('in-panel');
  if (c.archived) li.classList.add('archived');
  if (_selConvs.has(c.id)) li.classList.add('selected');
  li.dataset.selorder = String(idx);
  const span = document.createElement('span');
  span.className = 'name';
  span.textContent = (c.pinned ? '> ' : '') + c.title;
  span.title = c._routine ? _routineTip(c._routine) : (c.updated || '');
  if (c._routine) li.classList.add('routine-row');
  li.appendChild(span);
  // This conversation was just auto-titled: play the landing animation on the row
  // we're building (the old one is already gone — see maybeAutoTitle). The final
  // title is set above first, so if anything interrupts the animation the correct
  // text is what's left on screen.
  if (_titleAnim.has(c.id) && typeof SandpieAutoTitle !== 'undefined' && SandpieAutoTitle.animateRetitle) {
    _titleAnim.delete(c.id);
    SandpieAutoTitle.animateRetitle(li, span, span.textContent);
  }

  const meta = document.createElement('span');
  meta.className = 'conv-meta';
  const stream = convStreams.get(c.id);
  // Pending ask() question: show the accent '?' whether or not generation is
  // running — the question survives a reload, so the badge must too.
  if (_askingConvs.has(c.id)) {
    meta.textContent = '?';
    meta.title = 'Pregunta pendiente de respuesta';
    meta.style.color = 'var(--sp-accent)';
    meta.style.fontWeight = '700';
  } else if (c._routine && !(stream && stream.generating) && _routineBadge(meta, c._routine)) {
    meta.title = span.title;
  } else if (stream && stream.generating) {
    // Render the pulsing dot INSIDE the fixed-width conv-meta so the dot's
    // width (0/7px) never collapses the meta to min-width:0.
    const dot = document.createElement('span');
    dot.className = 'gen-dot';
    meta.appendChild(dot);
    meta.title = 'Still generating…';
  } else {
    setRelTime(meta, c.updated);
    const lastViewed = convLastViewed.get(c.id);
    const hasNew = c.updated && (!lastViewed || new Date(c.updated) > new Date(lastViewed));
    if (hasNew && !_isFocusedConv(c.id)) meta.classList.add('unseen');
  }
  li.prepend(meta); // meta leads the row (left side), name fills the rest

  // Row click: multi-select aware (shift = range, ctrl/cmd = toggle). Plain click
  // either opens the conversation or, if it lands on a selected row, keeps the
  // selection (so bulk actions stay usable).
  li.addEventListener('click', (ev) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    const idx = parseInt(li.dataset.selorder || '-1', 10);
    if (ev.shiftKey || ev.ctrlKey || ev.metaKey) {
      ev.preventDefault(); ev.stopPropagation();
      if (ev.shiftKey) {
        if (_selConvs.size === 0) { _selConvs.add(c.id); _selAnchor = idx; _selHighlight(); }
        else _selRangeTo(_selAnchor, idx, true);
      } else {
        if (_selConvs.has(c.id)) _selConvs.delete(c.id); else _selConvs.add(c.id);
        _selAnchor = idx;
        _selHighlight();
      }
      return;
    }
    // Plain click: if this row is part of a selection, keep selection (no open).
    if (_selConvs.size > 0 && _selConvs.has(c.id)) {
      ev.preventDefault(); ev.stopPropagation();
      return;
    }
    // Plain click outside a selection: clear selection, then open normally.
    _selClear();
    loadConv(c.id);
  });
  const _openConvMenu = (ev) => {
    // Right-clicking a row that is NOT part of the current selection collapses the
    // selection to just that row (standard multi-select UX).
    if (_selConvs.size > 0 && !_selConvs.has(c.id)) {
      _selConvs.clear(); _selConvs.add(c.id); _selHighlight();
    }
    if (_selConvs.size > 1) {
      const ids = [..._selConvs];
      const items = [
        { info: true, label: _rT('{n} conversations selected', { n: _selConvs.size }) },
        { label: _rT('Pin all'),           action: () => bulkPinConvs(ids) },
        { label: _rT('Archive all'),       action: () => bulkArchiveConvs(ids) },
        { label: _rT('Duplicate all'),     action: () => bulkDuplicateConvs(ids) },
        { label: _rT('Delete all'), danger: true, action: () => bulkDeleteConvs(ids) },
      ];
      showContextMenu(ev.clientX, ev.clientY, items);
      return;
    }
    if (c._routine) { showContextMenu(ev.clientX, ev.clientY, _routineMenuItems(c._routine, c)); return; }
    const items = [
      { label: _rT('Rename'),                             action: () => renameConv(c.id, c.title) },
      { label: _rT(c.pinned ? 'Unpin' : 'Pin'),           action: () => togglePinConv(c.id, c.pinned) },
      { label: _rT(c.archived ? 'Unarchive' : 'Archive'), action: () => toggleArchiveConv(c.id, c.archived) },
      { label: _rT('Duplicate'),                          action: () => duplicateConv(c.id, c.title) },
      { label: _rT(_convSortMode() === 'project' ? 'Sort historically' : 'Sort by projects'),
        action: () => _setConvSortMode(_convSortMode() === 'project' ? 'time' : 'project') },
    ];
    const sideOpen = sidePanel?.isOpen;
    const inActive = _isFocusedConv(c.id);
    const inSide   = sideOpen && c.id === sidePanel.sideId;
    if (!isMobileViewport() && !inActive && !inSide) {
      items.push({ label: _rT('View in side panel'), action: () => sidePanel.open(c.id) });
    }
    if (inSide) {
      items.push({ label: _rT('Close side panel'), action: () => sidePanel.close() });
    }
    items.push({ label: _rT('Delete'), danger: true, action: () => deleteConv(c.id, c.title) });
    showContextMenu(ev.clientX, ev.clientY, items);
  };
  li.addEventListener('contextmenu', (ev) => { ev.preventDefault(); _openConvMenu(ev); });
  attachLongPress(li, _openConvMenu);

  li.draggable = true;
  li.addEventListener('dragstart', (ev) => {
    // Shift+drag on a row is a selection gesture, not a panel drag.
    if (ev.shiftKey) { ev.preventDefault(); return; }
    ev.dataTransfer.setData('text/sandpie-conv-id', c.id);
    ev.dataTransfer.effectAllowed = 'copy';
    // Freeze sidebar rebuilds for the duration of the drag — see _endConvDrag.
    _convDragging = true;
    // Show the dashed drop zone immediately, before the pointer even reaches the
    // messages area — so the user can see where they're allowed to drop.
    const w0 = $('messagesWrap'); if (w0) w0.classList.add('drop-target');
    // dragend always fires when the drag concludes (dropped, cancelled, or
    // released outside the drop zone) — guaranteed cleanup for the drop-target
    // dashed line so it can never get stuck on screen.
    li.addEventListener('dragend', _endConvDrag, { once: true });
  });
  return li;
}
// Auto-archive conversations older than AUTO_ARCHIVE_DAYS that aren't pinned.
// Triggered once per boot by the 'sync:done' event (fires after the initial
// the cloud sync completes, while the splash is still visible). Pinned
// conversations are always exempt — pinning is an explicit "keep visible"
// signal. Moving a conv to the archive is reversible (find it in the unified Search →
// Unarchive) and never deletes data.
const AUTO_ARCHIVE_DAYS = 14; // 2 weeks: auto-archive conversations untouched for >14 days
// Eviction MINIMUM: even past the cutoff, the newest N unpinned conversations
// always stay in the active list. With only a handful of chats, archiving them
// all reads as "my stuff was deleted" — the archive must never look like data
// loss, so a small list is never touched at all.
const AUTO_ARCHIVE_MIN_KEEP = 25;
let _autoArchiveDone = false;
async function autoArchiveStale() {
  if (_autoArchiveDone) return;
  _autoArchiveDone = true;
  let list;
  try { list = await listConversations(); } catch { return; }
  const cutoff = Date.now() - AUTO_ARCHIVE_DAYS * 86_400_000;
  const stale = list.filter(c =>
    !c.archived && !c.pinned && !c.routine &&c._format !== 'old' && c.updated &&
    new Date(c.updated).getTime() < cutoff
  );
  if (!stale.length) return;
  // Apply the eviction minimum: keep the newest N stale conversations active
  // regardless of age; only the older surplus is archived.
  stale.sort((a, b2) => new Date(b2.updated).getTime() - new Date(a.updated).getTime());
  if (stale.length <= AUTO_ARCHIVE_MIN_KEEP) return;
  const toArchive = stale.slice(AUTO_ARCHIVE_MIN_KEEP);
  for (const c of toArchive) {
    try { await toggleArchiveConv(c.id, false); }
    catch (e) { console.warn('autoArchiveStale failed for', c.id, e); }
  }
  console.info("[sandpie] Auto-archived " + toArchive.length + " conversation(s) older than " + AUTO_ARCHIVE_DAYS + " days");
  await refreshConversationList();
}

// ── "finished while you were looking elsewhere" ─────────────────────────────
// A turn that ENDS while its conversation is neither the main pane's nor the
// side pane's is work nobody has seen yet. Those ids collect here and surface as
// a count on the sidebar toggle, which is the only sidebar affordance left once
// the list is collapsed. Opening the conversation in either pane clears it.
const _doneUnseen = new Set();
function _convOnScreen(id) {
  if (!id) return false;
  if (id === activeConvId) return true;
  return !!(sidePanel && sidePanel.isOpen && id === sidePanel.sideId);
}
// liveIds (when given) drops conversations that no longer exist, so a delete can
// never strand a phantom in the count. The on-screen sweep makes this
// self-correcting: anything now visible falls out here even if a hook was missed.
function updateConvAlerts(liveIds) {
  if (liveIds) for (const id of [..._doneUnseen]) if (!liveIds.has(id)) _doneUnseen.delete(id);
  for (const id of [..._doneUnseen]) if (_convOnScreen(id)) _doneUnseen.delete(id);
  const n = _doneUnseen.size;
  for (const el of document.querySelectorAll('.sp-badge')) {
    el.textContent = n > 99 ? '99+' : String(n);
    el.hidden = n === 0;
    el.title = n === 1 ? '1 conversation finished' : n + ' conversations finished';
  }
}

// ── Sidebar date grouping ───────────────────────────────────────────────────
// Buckets are Today / Yesterday / This week / Last week / Older, walked
// newest-first over an already date-sorted list, so one pass assigns them all.
// A bucket with no rows renders NO header — that is what stops a Monday (when
// "This week" can only hold today, which is already its own group) from showing
// an empty heading. Day and week starts go through setDate/setHours rather than
// millisecond arithmetic so they stay on local midnight across a DST change.
function _startOfDay(t, offsetDays) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  if (offsetDays) d.setDate(d.getDate() + offsetDays);
  return d.getTime();
}
// Weeks start Monday: getDay() puts Sunday at 0, so shift it to the end.
function _startOfWeek(t, offsetWeeks) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + (offsetWeeks || 0) * 7);
  return d.getTime();
}
function _convGroupBounds(now) {
  const n = now || Date.now();
  return {
    today:     _startOfDay(n, 0),
    yesterday: _startOfDay(n, -1),
    thisWeek:  _startOfWeek(n, 0),
    lastWeek:  _startOfWeek(n, -1),
  };
}
function _convGroupLabel(iso, b) {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (!t) return 'Older';                  // undated rows sink to the bottom group
  if (t >= b.today)     return 'Today';
  if (t >= b.yesterday) return 'Yesterday';
  if (t >= b.thisWeek)  return 'This week';
  if (t >= b.lastWeek)  return 'Last week';
  // Older than last week: label by calendar month (SEPTEMBER), or by year
  // once the month is not the current one (2025, 2024). The list is walked
  // newest-first, so same-month rows collapse under one header naturally.
  const d = new Date(t);
  const now = new Date();
  if (d.getFullYear() !== now.getFullYear()) return String(d.getFullYear());
  try { const L = (window.SandpieLanguage && SandpieLanguage.effective && SandpieLanguage.effective()) || 'en'; if (!/^en\b/i.test(L)) return new Intl.DateTimeFormat(L, { month: 'long' }).format(d).toUpperCase(); } catch (_) {}
  return _MONTHS[d.getMonth()];
}
const _MONTHS = ['JANUARY','FEBRUARY','MARCH','APRIL','MAY','JUNE','JULY','AUGUST','SEPTEMBER','OCTOBER','NOVEMBER','DECEMBER'];

// Panel head counter ("19 · 1 pinned"). The sidebar head is a label for the
// list, so it has to move whenever the list does — every exit of
// refreshConversationList calls this, including the empty path.
function _setConvCount(total, pinned) {
  const el = $('convCount');
  if (!el) return;
  el.textContent = '';   // counter removed (user request): the head shows no numbers
}

const _pcBackfilled = new Set();   // chats whose PC folder project mode saved into meta this session
async function refreshConversationList() {
  const ul = $('convList');
  if (!ul) return;
  // Never replace the rows while a row is being dragged: the dragged <li> is the
  // drag's source node, and destroying it kills `dragend` and hangs the whole
  // drag session. Replay once the drag finishes (_endConvDrag).
  if (_convDragging) { _convRefreshPending = true; return; }
  const list = await listConversations();
  updateConvAlerts(new Set(list.map(c => c.id)));

  // listConversations() scans the ACTIVE conversation dir only, so nothing here
  // is ever archived — the archive is reachable from the link row below and from
  // the unified Search modal, which has its own (cloud-backed) archive search.
  // Routines (routines.js) sit above Pinned, one row each — their conversation once it
  // has run, else the routine alone. A conversation whose routine file is gone (it was
  // unregistered on another device) is a normal chat again.
  let routines = [];
  try { routines = window.SandpieRoutines ? SandpieRoutines.list() : []; } catch (_) {}
  const routineConv = new Set(routines.map(r => r.convId).filter(Boolean));
  const pinned   = list.filter(c => c.pinned && !routineConv.has(c.id));
  const regular  = list.filter(c => !c.pinned && !routineConv.has(c.id));


  const frag = document.createDocumentFragment();
  if (!list.length && !routines.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = Sandpie.initialSyncDone() ? '(no chats yet)' : 'Loading…';
    frag.appendChild(li);
    ul.replaceChildren(frag);
    _setConvCount(0, 0);
    return;
  }
  // selorder must stay the row's position among [data-cid] rows in DOM order —
  // the click handler uses it to index _selectedRowCids() for shift-ranges. One
  // running counter across every group keeps that true; group headers carry no
  // data-cid, so every selection path (highlight, range, rubber band) skips them
  // already, without needing to know they exist.
  let order = 0;
  const addRow  = (c) => frag.appendChild(buildConvLi(c, order++));
  const addHead = (text) => {
    const li = document.createElement('li');
    li.className = 'conv-group';
    li.dataset.group = text;
    // The header row is the control itself -- no inner button. role+tabindex
    // keep it operable by keyboard; the rubber band still works because its
    // listener is on the <ul> and only bails inside an li[data-cid].
    li.setAttribute('role', 'button');
    li.tabIndex = 0;
    li.innerHTML = '<span class="cg-label"></span><span class="cg-n"></span>';
    li.querySelector('.cg-label').textContent = text;
    li.addEventListener('click', (ev) => {
      if (ev.shiftKey) return;        // leave shift for selection gestures
      ev.stopPropagation();
      _cgToggle(li);
    });
    li.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      _cgToggle(li);
    });
    frag.appendChild(li);
  };

  if (routines.length) addHead('Routines');
  for (const r of routines) {
    const c = r.convId && list.find(x => x.id === r.convId);
    frag.appendChild(c ? buildConvLi({ ...c, title: r.title, _routine: r }, order++) : buildRoutineLi(r));
  }
  if (pinned.length) addHead('Pinned');
  pinned.forEach(addRow);
  if (_convSortMode() === 'project') {
    // PROJECT MODE: one collapsible group per project of the project list
    // (folders.js: sandpie/config/folders.json — the list the home cards and
    // the dock's folder selector show, in the same order), even an empty one;
    // newest chat first inside each; "No folder" last. Pinned stays on top.
    // A chat belongs to the project its folder binding names (meta.folder,
    // meta.pcFolder, or this PC's own binding: SandpieFolders.convProjectKey).
    // Auto folders (projects/chat-<id>) are not projects: no folder here.
    const F = window.SandpieFolders;
    if (F && F.projectsReady && !F.projectsReady()) F.regLoad().catch(() => {});   // emits folders:projects → repaint
    const projs = F && F.homeProjects ? F.homeProjects() : [];
    const groups = new Map(projs.map((e) => [e.id, { name: e.name || String(e.path).split(/[\\/]/).filter(Boolean).pop() || e.path, rows: [] }]));
    const loose = [], strays = new Set();
    for (const c of regular) {
      const k = F && F.convProjectKey ? F.convProjectKey(c) : '';
      const g = k && groups.get(k);
      if (g) g.rows.push(c);
      else { loose.push(c); if (k && c.folder) strays.add(c.folder); }
      // A chat in a folder on this PC saved before meta.pcFolder existed: save it now, so
      // the other devices group it too.
      if (!c.pcFolder && F && F.pcFolderOf) { const pf = F.pcFolderOf(c.id); if (pf && !_pcBackfilled.has(c.id)) { _pcBackfilled.add(c.id); updateConvFile(c.id, { pcFolder: pf }).catch(() => {}); } }
    }
    const byNew = (a, b) => String(b.updated || '').localeCompare(String(a.updated || ''));
    for (const g of groups.values()) {
      addHead(g.name);
      g.rows.sort(byNew).forEach(addRow);
    }
    if (loose.length) {
      addHead('No folder');
      loose.sort(byNew).forEach(addRow);
    }
    // Folders chats are bound to that the list lacks become projects if they still exist
    // (the list then changes and this repaints).
    if (strays.size && F && F.adopt && F.projectsReady && F.projectsReady()) F.adopt([...strays]).catch(() => {});
  } else {
    const bounds = _convGroupBounds();
    let group = null;
    for (const c of regular) {
      const label = _convGroupLabel(c.updated, bounds);
      if (label !== group) { addHead(label); group = label; }
      addRow(c);
    }
  }
  ul.replaceChildren(frag);
  _cgApplyAll();               // headers are only walkable once they are in the DOM
  _setConvCount(order, pinned.length);
}
function refreshSendButtonForActive() {
  refreshSendButtonFor('main');
  refreshSendButtonFor('side');
}
function refreshSendButtonFor(which) {
  const btn = which === 'side' ? $('sendBtnSide') : $('sendBtn');
  if (!btn) return;
  const convId = _composerConv(which);
  // Resolve STRICTLY to this pane's own mounted conversation — never fall back to
  // activeStream(). activeStream() follows whichever pane is FOCUSED (focusPane
  // sets activeConvId), so an empty pane would borrow the OTHER pane's state: e.g.
  // an empty side pane (or the home-screen main pane) showing Stop (■) because the
  // other pane's conversation is generating. A pane with no conversation is idle
  // (▶); its composer starts/sends into that pane.
  const s = convId ? convStreams.get(convId) : null;
  if (s && s.generating) {
    btn.innerHTML = '<span class="ic-stop"></span>';
    btn.title = 'Stop';
    btn.classList.add('sending');
    btn.disabled = false;
  } else {
    btn.innerHTML = '<span class="ic-play"></span>';
    btn.title = 'Send';
    btn.classList.remove('sending');
    btn.disabled = false;
  }
}
function setStreamSending(stream, sending, opts) {
  if (!stream) return;
  if (sending) {
    stream.abort = new AbortController();
    stream.generating = true;
    // Streaming drives scroll manually (token-by-token scroll-to-bottom), so turn
    // OFF the conv-host's default overflow-anchor for the turn — anchoring would
    // fight the follow. Single source of truth for the class (tracks generating).
    try { if (stream.host) stream.host.classList.add('sp-streaming'); } catch (_) {}
    // Anchor experiment: the response position exists from the moment Send fires.
    ensureResponseAnchor(stream.host);
    // A new turn starts fresh — clear any stale pending-ask flag for this conv
    // (left behind if a previous turn was aborted mid-question).
    _askingConvs.delete(stream.id);
    // Artifact dock: collapse the drawer for the new turn.
    try { _dockTurnStart(stream); } catch (_) {}
    // Keep-alive: silent audio so Android keeps JS alive on lock screen (settings-gated).
    try { SandpieKeepAlive.refresh(anyStreamGenerating()); } catch (_) {}
    try { _androidStatus.refresh(anyStreamGenerating()); } catch (_) {}
  } else {
    stream.abort = null;
    stream.generating = false;
    // Artifact dock: turn ended (natural, error, or abort) → consolidate the
    // list; auto-open EXCEPT on an explicit Stop (the user interrupted the round
    // on purpose — opening the drawer over their action reads as noise).
    try { _dockTurnEnd(stream, opts); } catch (_) {}
    try { SandpieKeepAlive.refresh(anyStreamGenerating()); } catch (_) {}
    try { _androidStatus.refresh(anyStreamGenerating()); } catch (_) {}
    // Ends off-screen (including an abort — the work stopped either way, and
    // there is something to come back to) → it becomes a badge on the toggle.
    try {
      if (stream.id && !_convOnScreen(stream.id)) _doneUnseen.add(stream.id);
      updateConvAlerts();
    } catch (_) {}
    // Turn ended (normal or abort) → restore default anchoring so reading/loading
    // never jiggles.
    try { if (stream.host) stream.host.classList.remove('sp-streaming'); } catch (_) {}
    settleResponseAnchors(stream.host, !!(opts && opts.aborted));

    for (const el of stream.host.querySelectorAll('.tool-call')) {
      if (el.querySelector('.tc-prompt')) continue;
      el.classList.remove('in-flight');
      renderTcDone(el, el.dataset.fname);
    }
    // Settle every register's strip (no pulsing cells after the turn ends) and
    // end the current group so the next turn opens a fresh block.
    for (const g of stream.host.querySelectorAll('.msg.tool-group')) tgUpdate(g);
    tgBreak(stream.host);
  }
  _convChanged(stream, 'generating');
  // Repaint the composer buttons unconditionally. Gating this on
  // `stream === activeStream()` meant a turn that ended while its conversation
  // wasn't the active one left the Stop (■) button stuck; refreshSendButtonFor*
  // re-resolves each pane's own conversation state, so an unconditional call is
  // both correct and idempotent, and guarantees ■ → ▶ on every turn end.
  refreshSendButtonForActive();

  refreshConversationList();
}
// Resume eligibility: a turn is resumable iff its last message did NOT finish
// normally. finish_reason is 'stop' only for a completed final assistant turn; any
// other case (user/tool tail, tool_calls/length, or a truncated message with no
// recorded finish_reason) resumes. Single guard, per design.
function isResumable(messages) {
  const m = messages[messages.length - 1];
  if (!m) return false;
  return m.finish_reason !== 'stop';
}
// The conversation a pane is actually showing, read from the DOM: whichever
// .conv-host is mounted in it. The DOM is the single source of truth — deriving
// this from activeConvId/sideId instead is how the main composer ended up
// appending to the conversation displayed in the OTHER pane.
// Returns null when the pane shows no conversation (home screen); callers then
// create one, rather than hijacking the other pane's.
function paneConvId(pane) {
  const host = pane && pane.querySelector && pane.querySelector(':scope > .conv-host');
  const id = host && host.dataset ? host.dataset.convId : '';
  return (id && convStreams.has(id)) ? id : null;
}
// Which conversation a composer submits into: 'main' → #messages, 'side' → #messagesSide.
function _composerConv(which) {
  return paneConvId(which === 'side' ? $('messagesSide') : $('messages'));
}
// There is a single #commandOutput panel, so it has to FOLLOW the pane that ran
// the command — otherwise a `>>>` command typed in the side panel printed its
// output into the main pane. Always lands directly above that pane's composer.
function _commandPanelTo(pane) {
  const panel = $('commandOutput');
  if (!panel || !pane || panel.parentNode === pane) return;
  // Insert ABOVE the msg-timer-slot, not the composer: the cluster order the rest
  // of the code relies on is [.cmd-output, .msg-timer-slot, .composer] — that is
  // what paneBottomAnchor anchors conv-host mounts against. Dropping the panel
  // between slot and composer left the slot ABOVE the next mounted conv-host
  // (the "timer bar renders at the top of the conversation" bug).
  const anchor = pane.querySelector(':scope > .msg-timer-slot') || pane.querySelector(':scope > .composer');
  if (anchor) pane.insertBefore(panel, anchor); else pane.appendChild(panel);
}
// Route the shared command panel to the pane that an element lives in, then
// show content there. Used by timer badges (mt-todos) that can sit in either
// pane — without this the single #commandOutput stays parked in the main pane
// and the side panel's checklist opens in the wrong conversation.
function showCmdPanelForEl(el, content, title) {
  const pane = el && el.closest ? el.closest('#messages, #messagesSide') : null;
  if (pane) _commandPanelTo(pane);
  if (typeof SandpieCommandView !== 'undefined') SandpieCommandView.show(content, title);
}
// Toggle variant for the timer badges (mt-todos): clicking the badge when its
// Checklist panel is already open in the SAME pane CLOSES it instead of
// re-rendering the same content. Anything else (closed, other pane, other
// content showing) opens/routes the panel as usual.
function toggleCmdPanelForEl(el, content, title) {
  const panel = $('commandOutput');
  const pane = el && el.closest ? el.closest('#messages, #messagesSide') : null;
  if (panel && panel.style.display !== 'none' && typeof SandpieCommandView !== 'undefined') {
    const panelPane = panel.closest('#messages, #messagesSide');
    const prompt = panel.querySelector('.cmd-prompt');
    if (panelPane && pane && panelPane === pane && prompt && prompt.textContent === '>>> ' + title) {
      SandpieCommandView.hide();
      return;
    }
  }
  showCmdPanelForEl(el, content, title);
}
// The command panel shows a checklist SNAPSHOT (the badge click builds it once),
// so a write_todos landing while it's open would leave stale rows on screen.
// Called from renderTodos on every checklist update: if the panel is open, is
// showing the Checklist, and lives in the same pane as the conversation that
// updated (the panel is a single shared element — the OTHER pane's checklist
// must not be overwritten), rebuild its content in place.
function refreshOpenChecklistPanel(todos, scopeEl) {
  const panel = $('commandOutput');
  if (!panel || panel.style.display === 'none') return;
  const prompt = panel.querySelector('.cmd-prompt');
  if (!prompt || prompt.textContent !== '>>> Checklist') return;
  const panelPane = panel.closest('#messages, #messagesSide');
  const convPane = scopeEl && scopeEl.closest ? scopeEl.closest('#messages, #messagesSide') : null;
  if (panelPane && convPane && panelPane !== convPane) return;
  if (typeof SandpieCommandView !== 'undefined') SandpieCommandView.show(buildTodosView(todos || []), 'Checklist');
}
let _submitT0 = 0;   // performance.now() of the last send click (pre-send latency marks)
async function handleSubmit(which = 'main') {
  _submitT0 = performance.now();
  // Sending must end any live dictation first - stopRecording flushes the
  // dictated tail into the box before the text below is read. It is idempotent
  // and a no-op when dictation is already idle.
  try { if (window.SandpieSpeech) await window.SandpieSpeech.stopRecording(); } catch (_) {}
  const ta = which === 'side' ? $('inputSide') : $('input');
  const pane = _paneEl(which);   // this composer's own pane
  if (!ta || !pane) return;
  _commandPanelTo(pane);   // `>>>` output belongs in the pane it was typed in
  const text = ta.value.trim();
  // No fallback to activeConvId: when this pane shows nothing, submitting must
  // start a fresh conversation here, not append to whatever the other pane shows.
  const convId = _composerConv(which);
  if (!text && !SandpieImages.hasAttachment(which)) {
    // Empty submit resumes an interrupted turn instead of doing nothing — but only
    // when the conversation is resumable (last message didn't finish with 'stop').
    // No auto-resume on load; the user opts in by pressing Enter / send.
    // Resumability is checked on THIS pane's own conversation, NOT isResumableActive()
    // (which reads activeStream = the FOCUSED pane) — otherwise an empty Enter in one
    // pane could resume based on the OTHER pane's state (cross-pane coupling).
    const s = convId ? ensureStream(convId) : null;
    if (s && isResumable(s.messages)) {
      if (s.generating) return;   // a turn is already running — never start a second loop
      if (s.host.parentNode !== pane) _mountInPane(s.host, pane);
      await sendSingle('', s, { resume: true });
    }
    return;
  }
  if (typeof SandpieCommands !== 'undefined' && text.startsWith('>>>')) {
    const handled = await SandpieCommands.dispatch(text, { convId });   // this composer's chat
    if (handled) {
      // A command may itself populate the composer (>>> rewind restores the
      // rewound text into the pane's input box). Only clear the typed command
      // when the command didn't replace it — otherwise the restored text is
      // written and then wiped in the same task and never visibly lands.
      if (ta.value.trim() === text) ta.value = '';
      _draftSet(convId, ta.value);
      return;
    }
    // >>> is reserved. If it's not a real command, reject and show help.
    const rest = text.slice(3).trim();
    const cmdName = rest.split(/\s+/)[0] || '???';
    if (SandpieCommandView) {
      SandpieCommandView.show('"' + cmdName + '" is not a command.', 'help');
      SandpieCommands.dispatch('>>> help');
    }
    ta.value = '';
    _draftSet(convId, '');
    return;
  }
  if (typeof SandpieAugmentations !== 'undefined' && SandpieAugmentations.showRelevance) SandpieAugmentations.showRelevance(text, convId).catch(() => {});
  // Clear command output on normal chat submit
  if (SandpieCommandView) SandpieCommandView.hide();
  ta.value = '';
  _draftSet(convId, '');   // sent: the parked draft for this conversation is gone

  // Attachments are per-composer: build and clear THIS pane's, or submitting in
  // one pane would consume (and wipe) whatever the other pane had staged.
  const content = await SandpieImages.buildContent(text, which);

  if (SandpieImages.hasAttachment(which)) {
    SandpieImages.clear(which);
  }
  const scEl = paneScrollEl(pane);
  lockScroll(scEl);
  scEl.scrollTop = scEl.scrollHeight;
  // Typing into a pane focuses it — otherwise the send/stop button and the
  // conversation list would keep tracking the other pane. Must run BEFORE the
  // round is awaited: after `await enqueueFor(...)` it only executed when the
  // round FINISHED, and stole focus back from whatever pane the user had moved
  // to in the meantime (the round-end focus-shift bug).
  if (sidePanel?.isOpen && sidePanel.activeIsRight !== (which === 'side')) {
    sidePanel.focusPane(which === 'side');
  }
  await enqueueFor(convId, content, pane);

  if (ta) ta.style.height = 'auto';
}
// Mount a conv host into a pane, keeping the pane's bottom cluster (command panel
// + sticky composer) pinned below it.
function _mountInPane(host, pane) {
  if (!host || !pane) return;
  if (host.parentNode !== pane) {
    if (host.parentNode) _unmountHost(host);
    // A pane may hold at most one conversation host. Evict ANY other host
    // already mounted here, so a misrouted mount can never stack two
    // conversations in the same pane (this is the structural guarantee the
    // callers rely on — the double-conv-host drag bug was a caller failing it).
    if (pane.querySelectorAll) {
      for (const el of Array.from(pane.querySelectorAll(':scope > .conv-host'))) {
        if (el === host) continue;
        _unmountHost(el);
      }
    }
    appendContent(pane, host);
  }
  // The conv-host is now the scroll container — its lock/unlock listeners have
  // to live on it, not on the pane. Guard against double-binding on re-mount.
  if (!host.dataset.spTracked) { setupScrollTracking(host); host.dataset.spTracked = '1'; }
  _placeHome();
  refreshPaneBar(pane);
  _syncPane(pane);
}
// #homeCenter (pinned grid + shared/team inbox) is CACHED by reference, never
// re-looked-up by id: once it rides a conv-host out of the document,
// getElementById can't see it any more and the home lists vanish for good.
let _homeCenterEl = null;
function _homeEl() {
  if (!_homeCenterEl || !_homeCenterEl.isConnected) {
    _homeCenterEl = _homeCenterEl || document.getElementById('homeCenter');
  }
  return _homeCenterEl;
}
// First live user message lands in a fresh conversation: fade the home screen
// (pinned grid + shared lists) out instead of letting it stay anchored above the
// first bubble. Runs ONLY from the live send path (addMsg animate=true); a load
// replay can't trigger it. A brand-new chat gets a new empty host, so re-arm is
// automatic (._placeHome clears .home-leave + --home-h when the host has no
// message yet, letting the box spring back open).
function _fadeHomeOnFirst(host) {
  if (!host) return;
  const hc = _homeEl();
  if (!hc || !hc.isConnected) return;
  if (host._homeFading || !host.contains(hc)) return;
  let first = true;
  for (const c of host.children) {
    if (c !== hc && c.classList && c.classList.contains('msg')) { first = false; break; }
  }
  if (!first) return;                       // only the very first message retires it
  host._homeFading = true;
  // Drive the collapse from the home page's own measured height so the outgoing
  // box closes cleanly and the first message below rides up into its place —
  // not snapping once a display:none retirement drops the whole list at once.
  try { hc.style.setProperty('--home-h', Math.ceil(hc.getBoundingClientRect().height) + 'px'); } catch (_) {}
  hc.classList.remove('home-leave');
  void hc.offsetWidth;                      // restart the animation if re-shown
  hc.classList.add('home-leave');
}
// Put the home lists where they belong: first child of the LEFT pane's conv-host
// when one is mounted (so they scroll with the conversation), else the left pane
// itself above its bottom cluster. Always the left pane — the home screen only
// ever lives there, so a host removed from the SIDE pane must not drag the lists
// into #messagesSide (that left the main pane empty and the lists stranded).
function _placeHome() {
  const hc = _homeEl();
  const pane = $('messages');
  if (!hc || !pane) return;
  // Undo a fade-out retire (_fadeHomeOnFirst): clear the collapse class + the
  // measured height so the box springs back open and takes up space again.
  const unretire = () => {
    if (hc.classList.contains('home-leave')) hc.classList.remove('home-leave');
    try { if (hc.style.getPropertyValue('--home-h')) hc.style.removeProperty('--home-h'); } catch (_) {}
  };
  const host = pane.querySelector(':scope > .conv-host');
  if (host) {
    if (hc.parentNode !== host || host.firstChild !== hc) host.insertBefore(hc, host.firstChild);
    // Show the home screen ONLY for the welcome state: no conversation, or a
    // brand-new chat with zero messages. Decide from the STREAM, not the DOM —
    // a historical load wipes the host (innerHTML='') and only re-renders the
    // messages AFTER _placeHome() returns, so a DOM-only check reads an empty
    // host at that instant and wrongly springs the home box back open above a
    // loaded conversation.
    const convId = host.dataset && host.dataset.convId;
    const st = convId ? convStreams.get(convId) : null;
    const hasMsg = (st && st.messages && st.messages.length > 0)
      || [...host.children].some(c => c !== hc && c.classList && c.classList.contains('msg'));
    if (!hasMsg) {
      host._homeFading = false;
      unretire();   // welcome / brand-new empty chat
    } else if (!hc.classList.contains('home-leave')) {
      // A conversation with messages is on screen — the welcome box must stay
      // retired (collapsed to 0 height). Force it even on a fresh host mount of
      // an old conversation (boot restore of a historical conv), so its loaded
      // transcript never reveals the home screen above it.
      try { hc.style.setProperty('--home-h', Math.ceil(hc.getBoundingClientRect().height) + 'px'); } catch (_) {}
      hc.classList.add('home-leave');
      host._homeFading = true;
    }
  } else {
    if (hc.parentNode !== pane) appendContent(pane, hc);
    // No conversation mounted → the home screen IS the pane's content and must be
    // visible. Deleting a conv whose first message had faded the home box used to
    // evacuate it back STILL COLLAPSED (opacity 0, max-height 0): nothing filled
    // the pane and the timer-slot + composer cluster floated to the top.
    unretire();
  }
}
// Move the home lists out of a host that is about to be detached, so they stay
// in the document. Call BEFORE removeChild, never after.
function _evacuateHome(host) {
  const hc = _homeEl();
  if (hc && host && host !== hc && host.contains(hc)) appendContent($('messages'), hc);
  if (host && host.parentNode) refreshPaneBar(host.parentNode);
}
async function enqueueFor(convId, content, pane) {
  if (!convId) convId = await _ensurePaneConv(pane);   // an empty composer: the pane manager makes its chat
  // Attached files go into the chat's folder now that it exists (an auto folder is bound
  // at the first message), so the model's tools can reach them (folders.js).
  if (window.SandpieFolders && SandpieFolders.placeAttachments) content = await SandpieFolders.placeAttachments(convId, content);
  const s = ensureStream(convId);
  if (pane) _mountInPane(s.host, pane);
  // Steer into the active agent loop when generating, otherwise send directly.
  // No agentId requirement: in the pre-send window (compaction/config build)
  // steerActive buffers, and sendSingle posts the buffer once the loop starts —
  // falling through to sendSingle here would spawn a second concurrent loop and
  // orphan the running turn's stop wiring.
  if (s.generating && _canSteerActive()) {
    steerActive(s, content);
    return;
  }
  await sendSingle(content, s);
}
// Every provider is steerable now that local engines are removed.
function _canSteerActive() { return true; }
// A message sent while the agent works (steer) goes straight into the running loop, so it
// never passes buildAgentConfig: its attachments must be resolved here the same way -- a
// file part becomes its text note, an opfs:// image its data (or, for a model that cannot
// see, a note where the image was saved). Sent raw, the provider rejected the whole request
// (HTTP 400 "role must be one of ..." on the file part; "Non-base64 digit" on opfs://),
// 2026-11-10/11 prod. The raw content is still what the conversation stores.
async function _steerModelContent(content, convId) {
  if (!Array.isArray(content)) return content;
  const active = (typeof SandpieProviders !== 'undefined' && SandpieProviders.resolve) ? SandpieProviders.resolve(convId) : null;
  const canSee = (active && typeof SandpieProviders.providerCanSee === 'function') ? SandpieProviders.providerCanSee(active) : true;
  const out = [];
  for (const part of content) {
    if (part && part.type === 'file' && part.file) out.push({ type: 'text', text: await resolveFilePart(part.file) });
    else if (part && part.type === 'image_url' && String((part.image_url && part.image_url.url) || '').startsWith('opfs://')) {
      const where = part.folderPath || String(part.image_url.url).slice(7);
      const dataUrl = canSee ? await SandpieImages.dataUrlFromPath(String(part.image_url.url).slice(7)) : null;
      if (dataUrl) out.push({ type: 'image_url', image_url: { url: dataUrl } });
      out.push({ type: 'text', text: `[Attached image "${part.name || String(where).split('/').pop()}" — saved in this conversation's folder as ${where}${dataUrl ? '' : '; look at it with look in run_walios'}]` });
    } else out.push(part);
  }
  return out;
}
function steerActive(s, content) {
  // Render a provisional bubble now for immediate feedback; the authoritative
  // array insert + persistence happen when the worker echoes it back as a
  // message_added event (RoundRenderer.bindMessage reconciles against this list).
  const el = addMsg('user', content, s.host, true);
  // A steer belongs with its originating prompt, never below the live answer.
  // The anchor pair is created before any activity is routed into its source,
  // so inserting before it keeps original prompt -> steers -> work -> response.
  const reply = s.host.querySelector(':scope > .msg.assistant.gen-awaiting');
  const anchor = reply && reply._responseAnchor;
  const turnStart = anchor && anchor.activity.parentNode === s.host ? anchor.activity
    : anchor && anchor.reply && anchor.reply.parentNode === s.host ? anchor.reply : null;
  if (turnStart) s.host.insertBefore(el, turnStart);
  el.classList.add('gen-steer-pending');
  el.classList.remove('msg-enter'); // start dimmed directly; no bright user-enter flash
  el.setAttribute('aria-label', 'Steering message waiting for the model');
  (s._pendingSteer = s._pendingSteer || []).push({ el, content, msg: null });
  // No agentId yet — the turn is in its pre-send window (compaction / config
  // build). Buffer the steer; sendSingle posts it the moment the loop starts.
  // Posting to a null id would silently drop the user's message.
  // resolved for the model (attachments), raw for the stored conversation
  const cid = s.id;   // the steer's own chat, never the one on screen
  const post = (modelContent) => {
    if (!s.agentId) { (s._earlySteer = s._earlySteer || []).push({ content, modelContent }); return; }
    try { getSandpieWorker().postMessage({ type: 'steer', id: s.agentId, content, modelContent }); } catch (_) {}
  };
  _steerModelContent(content, cid).then(post, () => post(content));
}
function handleButtonClick(which = 'main') {
  const btn = which === 'side' ? $('sendBtnSide') : $('sendBtn');
  if (!btn) return;
  const convId = _composerConv(which);
  // STRICTLY this pane's own conversation — never activeStream(). activeStream()
  // follows the FOCUSED pane, so an empty pane's button (with convId null) used to
  // act on the OTHER pane's turn. Each pane's button controls only its own pane.
  const s = convId ? convStreams.get(convId) : null;
  // Stop ONLY this pane's turn. sandpie runs an independent per-conversation loop
  // per pane (single-flight is per-conv), so a turn generating in the OTHER pane
  // is a separate, valid turn — this button must never cancel it. (The old global
  // stop cancelled EVERY live turn on any click — the button "entanglement".)
  if (s && s.generating) {
    // Abort this turn's page-side pre-send fetches too (the pool self-drains and
    // pre-send work is brief), then stop this pane's stream. Other panes untouched.
    _abortPagePool(s.id);   // only THIS chat's pre-send fetches (audit P6)
    stopStream(s);
    refreshSendButtonFor(which);
    return;
  }
  // Stale ■ (button says sending but this pane's stream isn't live — an orphaned
  // worker loop after a tab freeze). Best-effort abort THIS pane's last known
  // agent id (idempotent on the worker), then resync the button. No other pane.
  if (btn.classList.contains('sending')) {
    const aid = s && (s.agentId || s._lastAgentId);
    if (aid) { try { getSandpieWorker().postMessage({ type: 'abort', id: aid }); } catch (_) {} }
    refreshSendButtonFor(which);
    return;
  }
  // Idle → submit into THIS pane. A second loop on the same conversation is
  // prevented by sendSingle's per-conversation single-flight, so no global stop is
  // needed here.
  window.handleSubmit(which);
}


// One stop channel helper shared by the pane-local and the global stop path: the
// page-side controller (errors the event bridge → 'Stopped.'), plus a direct
// worker abort by agent id in case this turn's bridge was ever orphaned. The
// worker handler is idempotent, so a double abort is harmless. Falls back to the
// last known id if agentId was cleared out from under a still-live loop.
function stopStream(s) {
  if (s.abort) s.abort.abort();
  const aid = s.agentId || s._lastAgentId;
  if (aid) { try { getSandpieWorker().postMessage({ type: 'abort', id: aid }); } catch (_) {} }
}

// Page-side pre-send fetches (compaction summary, auto-title) run BEFORE the
// turn has a worker agent id, so a worker abort cannot reach them. They register
// their AbortController here so a Stop click can cancel them directly.
// Per chat (convId → Set): Stop in one chat used to abort another chat's auto-title (audit P6).
const _pageAbortPool = new Map();
function _pagePoolAdd(convId, c) { const k = '' + (convId || ''); let s = _pageAbortPool.get(k); if (!s) _pageAbortPool.set(k, s = new Set()); s.add(c); }
function _pagePoolDelete(convId, c) { const k = '' + (convId || ''), s = _pageAbortPool.get(k); if (s) { s.delete(c); if (!s.size) _pageAbortPool.delete(k); } }
function _abortPagePool(convId) { const s = _pageAbortPool.get('' + (convId || '')); if (s) for (const c of Array.from(s)) { try { c.abort(); } catch (_) {} } }

// The one true "stop everything" used by every stop path: kill page-side
// pre-send fetches, the pane's own stream, any OTHER generating stream, and
// (belt-and-braces) post abort-all so the worker kills every live agent even if
// an id was lost. Every post is idempotent on the worker.
function stopEverything(s) {
  for (const set of _pageAbortPool.values()) for (const c of Array.from(set)) { try { c.abort(); } catch (_) {} }
  if (s) stopStream(s);
  for (const st of convStreams.values()) {
    if (st !== s && st.generating) stopStream(st);
  }
  try { getSandpieWorker().postMessage({ type: 'abort-all' }); } catch (_) {}
}
// ---- Sandpie Web Worker — Pyodide + tools + agent loop ----------------------
// Created once per page load. Other modules reach it via window._sandpieWorker.
let _askingConvs = new Set();    // conversation ids with a pending ask( ) question
let _sandpieWorker = null;
function getSandpieWorker() {
  if (_sandpieWorker) return _sandpieWorker;
  // Lives under modules/ (served wholesale by sandpie-server) rather than the
  // web root, where brand-new files have no route and 404. Path resolves against
  // the document base (root) → /modules/sandpie-worker.js.
  _sandpieWorker = new Worker('./modules/sandpie-worker.js?v=504-noshadow2');
  window._sandpieWorker = _sandpieWorker;
  // Secrets (modules/secrets.js): hand the worker the decrypted vault and take the
  // secrets it finds in tool output back to be saved.
  try { if (window.SandpieSecrets) SandpieSecrets.attachWorker(_sandpieWorker); } catch (_) {}
  // The memory doctor (modules/memory-doctor.js): its tools talk to the page through the worker.
  try { if (window.SandpieMemoryDoctor) SandpieMemoryDoctor.attachWorker(_sandpieWorker); } catch (_) {}
  // LibreOffice tool (modules/libreoffice.js): the page runs soffice for the worker.
  try { if (window.SandpieLibreOffice) SandpieLibreOffice.attachWorker(_sandpieWorker); } catch (_) {}
  // Plugin tool modules registered before the worker existed (Sandpie.registerTool
  // with a worker side): import them now. Later registrations post themselves.
  try { const urls = Sandpie.registriesEnabled() ? Sandpie.workerToolModules() : []; if (urls.length) _sandpieWorker.postMessage({ type: 'tool-modules', urls }); } catch (_) {}

  /* ---- Suspension labeling: forward page visibility to the worker. The worker's
     per-turn heartbeat measures HOW LONG the turn was frozen; this tells it WHY —
     hidden (tab backgrounded / Chrome froze it) vs a foreground stall. Both
     visibilitychange and the Page-Lifecycle freeze/resume events feed one flag;
     freeze always implies hidden, resume restores the true visibility state. ---- */
  {
    const postVis = (hidden) => {
      try { _sandpieWorker.postMessage({ type: 'visibility', hidden: !!hidden }); } catch (_) {}
    };
    postVis(document.hidden);   // seed initial state
    document.addEventListener('visibilitychange', () => postVis(document.hidden));
    document.addEventListener('freeze', () => postVis(true));
    document.addEventListener('resume', () => postVis(document.hidden));
  }

  /* ---- Artifact auto-reload (rendered mode) — per-path trailing-edge debounce.
     Worker writes (edit_file / write_file / run_python / copy_to_workspace /
     remember) that touch an OPEN artifact fire at most one reload per path per
     ARTIFACT_RELOAD_MS, but a change arriving INSIDE the window still schedules a
     trailing reload once the window closes — so the final state of an LLM turn is
     always shown, never cancelled by an earlier reload. ---- */
  const ARTIFACT_RELOAD_MS = 5000;
  const _artifactReload = new Map();   // path -> { last, pending, timer }
  function artifactChanged(path) {
    if (!path) return;
    const now = Date.now();
    let st = _artifactReload.get(path);
    if (!st) { st = { last: 0, pending: false, timer: null }; _artifactReload.set(path, st); }
    if (now - st.last >= ARTIFACT_RELOAD_MS) {
      if (st.timer) { clearTimeout(st.timer); st.timer = null; }
      st.last = now; st.pending = false;
      emitArtifactChanged(path);
      return;
    }
    st.pending = true;
    if (!st.timer) {
      st.timer = setTimeout(() => {
        st.timer = null;
        if (st.pending) { st.pending = false; st.last = Date.now(); emitArtifactChanged(path); }
      }, st.last + ARTIFACT_RELOAD_MS - now);
    }
    // Bounded map: drop the oldest entry once a session has touched many paths.
    if (_artifactReload.size > 500) { const k = _artifactReload.keys().next().value; if (k !== undefined) _artifactReload.delete(k); }
  }
  function emitArtifactChanged(path) {
    try { if (typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.emit('artifact:changed', path); } catch (_) {}
  }
  _sandpieWorker.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg) return;
    if (msg.type === 'sandpie-worker-log') {
      const fn = console[msg.level] || console.log;
      fn.call(console, '[worker]', msg.text);
      return;
    }
    if (msg.type === 'artifact-localizing') {
      // Deliverable localization runs off-turn (worker _lxQueue): the artifact
      // card shows English first, so surface a "translating…" badge until the
      // translated file swaps in.
      try { if (typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.emit('artifact:localizing', { path: msg.path, state: msg.state, label: 'Translating…' }); } catch (_) {}
      return;
    }
    if (msg.type === 'forward-to-page') {
      // the supervisor's checks (sandpie-worker.js _supervise): one usage event each, for
      // tuning it later (its full request and reply are the server's 'Supervisor:' transcripts)
      // a walios run's PC-folder session began/ended (sandpie-worker.js _pcLiveSet): page-side
      // reads of that folder (opfs.located: look, page, screenshot) go through it meanwhile
      if (msg.payload && msg.payload.type === 'pc-session') {
        // keyed by folder + chat: another chat's run never routes this chat's reads (audit W3)
        try { const m = window.__pcSessions || (window.__pcSessions = new Map()); const key = msg.payload.root + '|' + (msg.payload.conv || ''); if (msg.payload.session) m.set(key, msg.payload.session); else m.delete(key); } catch (_) {}
        return;
      }
      if (msg.payload && msg.payload.type === 'walios-stats') {   // walios monitor (modules/walios-monitor.js)
        try { if (typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.emit('walios:stats', msg.payload); } catch (_) {}
        return;
      }
      if (msg.payload && msg.payload.type === 'supervisor-check') {
        try { window.SandpieActivity && SandpieActivity.fire('supervisor', 'harness', null, null, msg.payload.meta); } catch (_) {}
        return;
      }
      // Relay opfs-deleted-by-python / sw-opfs-changed to existing SW message
      // listeners (the sync provider) by dispatching onto navigator.serviceWorker.
      try { navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: msg.payload })); } catch (_) {}
      // A worker write to sandpie/memory/*.md (e.g. remember()) reaches the page
      // ONLY as this sw-opfs-changed relay — surface it as memory:changed so the
      // sidebar refreshes and consolidation triggers (event-driven, not a clock).
      try {
        const paths = (msg.payload && msg.payload.type === 'sw-opfs-changed' && Array.isArray(msg.payload.paths)) ? msg.payload.paths : [];
        if (paths.some(p => /(^|\/)sandpie\/memory\/[^/]+\.md$/.test(p)) && typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.emit('memory:changed', {});
        // write_routine: the sidebar's Routines group picks the new file up now.
        if (paths.some(p => /(^|\/)sandpie\/routines\/[^/]+\.md$/.test(p)) && typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.emit('routines:files', {});
        // Artifact auto-reload: forward worker writes to the open viewers,
        // debounced per path (leading edge now, trailing edge after the window).
        for (const p of paths) artifactChanged(p);
        // File deletion (delete_file tool OR python os.remove, relayed as the
        // historically-named opfs-deleted-by-python): reflect it — drop the card(s)
        // and the tracking entry so no 404 lingers.
        if (msg.payload.type === 'opfs-deleted-by-python' && Array.isArray(msg.payload.paths)) {
          reflectFileDeletes(msg.payload.paths);
          const shared = msg.payload.paths.map((p) => String(p).replace(/^\/+/, '').replace(/^files\//, '')).filter((p) => p.startsWith('sandpie/shared-installed/'));
          if (shared.length && window.SandpieSharing && SandpieSharing.removeInstalled) {
            SandpieSharing.removeInstalled(shared).then((rs) => { for (const r of rs || []) if (!r.ok && r.code !== 'ENOENT') console.warn('[sharing] rm ' + r.path + ': ' + r.error); }, () => {});
          }
        }
      } catch (_) {}
      // A PC / cloud folder's file changed or went away (sandpie-worker.js _ftLoc): refresh
      // its card and any open view, or drop its card — as the OPFS relays do for workspace files.
      if (msg.payload && (msg.payload.type === 'located-changed' || msg.payload.type === 'located-deleted') && Array.isArray(msg.payload.paths) && window.opfs && opfs.located) {
        try {
          const lp = msg.payload.paths.map((x) => opfs.located.normalize(x));
          for (const x of lp) { opfs.located.invalidate(x); try { if (window.SandpieArtifactThumbs) SandpieArtifactThumbs.invalidate(x); } catch (_) {} }
          if (msg.payload.type === 'located-changed') { for (const x of lp) artifactChanged(x); }
          else {
            // a deleted folder takes the cards of every file under it
            const all = new Set(lp);
            for (const [, st] of convStreams) for (const f of (st && st.filesTouched) || []) for (const x of lp) if (f && f.path && (f.path.startsWith(x + '/') || f.path.startsWith(x + '\\'))) all.add(f.path);
            reflectFileDeletes([...all]);
          }
        } catch (_) {}
      }
      // load_skill: authorization lives in the same registry as the UI and prompt.
      if (msg.payload && msg.payload.type === 'plugin-skill-request') {
        const pr = msg.payload;
        (async () => {
          let payload;
          try {
            if (!window.SandpiePlugins || typeof SandpiePlugins.canUseSkill !== 'function') payload = { ok: true, plugin: false };
            else payload = await SandpiePlugins.canUseSkill(pr.name);
          } catch (_) {
            // Ordinary skills are unaffected. For a known plugin, an answer which
            // could not be verified must not authorize stale instructions.
            payload = { plugin: true, ok: false };
          }
          try { _sandpieWorker.postMessage({ type: 'plugin-skill-result', id: pr.id, payload }); } catch (_) {}
        })();
        return;
      }
      // share() tool: the worker posts a share-request; perform it here (the page
      // owns the cloud + sharing.js) and reply with the publish result.
      if (msg.payload && msg.payload.type === 'share-request') {
        const pr = msg.payload;
        (async () => {
          const reply = (result) => { try { _sandpieWorker.postMessage({ type: 'share-result', id: pr.id, result }); } catch (_) {} };
          try {
            const s = window.SandpieSharing;
            if (!s || typeof s.shareDialog !== 'function') { reply('Error: sharing is not available on this page (SandpieSharing missing or not yet loaded).'); return; }
            // 1:1 was removed — the share tool publishes to a DEPARTMENT only.
            const dept = Array.isArray(pr.args.recipients) ? pr.args.recipients[0] : (pr.args.recipients || '');
            if (!dept) throw new Error('share: a department name is required (e.g. ["IT"]).');
            // Desktop app: pr.args.pc = { root, path } — the conversation's folder on
            // this PC (sandpie-worker.js runTool attaches it). Read the target through
            // the desktop bridge (desktop.js readTree) and hand the bytes to the modal
            // and publish as prefill.source / opts.source, so a PC file or folder
            // shares exactly like a workspace one.
            let pcSource = null;
            if (pr.args.pc) {
              const d = window.SandpieDesktop;
              if (!d || typeof d.readTree !== 'function') throw new Error('share: "' + pr.args.path + '" is on this PC, but the desktop bridge is not available (use the sandpie desktop app to share PC files).');
              try { pcSource = await d.readTree(pr.args.pc.root, pr.args.pc.path); }
              catch (e) { throw new Error('share: could not read "' + pr.args.pc.path + '" on this PC: ' + ((e && e.message) || e)); }
            }
            // CONSENT GATE: the tool call only PREFILLS the share modal — the user
            // must click Share (or Cancel) for anything to be published. The modal
            // is page-wide, so it names the conversation that asked (and only
            // replaces an older modal of that same conversation).
            const convId = pr.convId || '';
            let convName = '';
            try { convName = convId ? await convTitle(convId) : ''; } catch (_) {}
            await s.shareDialog(pr.args.path, { dept, pinFile: pr.args.pinFile || undefined, reqId: pr.id, convId, convName, source: pcSource || pr.args.source || undefined }, {
              onOk: (okMsg) => reply('User approved the share. ' + okMsg + ' (file: "' + pr.args.path + '", department: ' + dept + ')'),
              onCancel: () => reply('Error: the user dismissed the share confirmation — nothing was published. Do not retry without an explicit user request.'),
              onError: (err) => reply('Error: ' + ((err && err.message) || err)),
            });
          } catch (e) {
            reply('Error sharing "' + pr.args.path + '": ' + ((e && e.message) || e));
          }
        })();
        return;
      }
      // ocr() tool: the worker posts the file's bytes; ocr.js renders + recognizes them
      // here (pdf.js + tesseract.js need the page) and replies ocr-result.
      if (msg.payload && msg.payload.type === 'ocr-request') {
        const or = msg.payload;
        const reply = (result) => { try { _sandpieWorker.postMessage({ type: 'ocr-result', id: or.id, result }); } catch (_) {} };
        const progress = (done, total) => { try { _sandpieWorker.postMessage({ type: 'ocr-progress', id: or.id, done, total }); } catch (_) {} };
        if (!window.SandpieOCR) reply({ ok: false, error: 'the OCR engine is not loaded on this page (hard-reload sandpie)' });
        else SandpieOCR.handle(or, reply, progress).catch((e) => reply({ ok: false, error: String((e && e.message) || e) }));
        return;
      }
      // diagram() tool: diagram.js runs the engine next to pdf.js / JSZip / pdf-lib.
      if (msg.payload && msg.payload.type === 'diagram-request') {
        const dr = msg.payload;
        const reply = (result, transfer) => { try { _sandpieWorker.postMessage({ type: 'diagram-result', id: dr.id, result }, transfer || []); } catch (_) {} };
        if (!window.SandpieDiagram) reply({ ok: false, error: 'the diagram engine is not loaded on this page (hard-reload sandpie)' });
        else SandpieDiagram.handle(dr, reply);
        return;
      }
      if (msg.payload && msg.payload.type === 'ocr-cancel') {
        try { if (window.SandpieOCR) SandpieOCR.cancel(msg.payload.id); } catch (_) {}
        return;
      }
      // share() aborted in the worker (Stop / turn ended): close its modal, if still open.
      if (msg.payload && msg.payload.type === 'share-cancel') {
        try { if (window.SandpieSharing && SandpieSharing.closeShareRequest) SandpieSharing.closeShareRequest(msg.payload.id); } catch (_) {}
        return;
      }
      // change_folder() tool: the worker posts a change-folder-request; the page
      // owns the project registry (projects.js) and shows the consent modal,
      // then replies with the accept/deny result.
      if (msg.payload && msg.payload.type === 'change-folder-request') {
        const cr = msg.payload;
        (async () => {
          const reply = (result) => { try { _sandpieWorker.postMessage({ type: 'change-folder-result', id: cr.id, result }); } catch (_) {} };
          try {
            const pr = window.SandpieProjects;
            if (!pr || typeof pr.requestChange !== 'function') { reply('Error: the project module is not available on this page (SandpieProjects missing or not yet loaded).'); return; }
            const cfConv = cr.convId || null;
            // No chat: refuse, like ask(). Without one this wrote the page-wide default project and the
            // pending folder, which the next new chat would inherit (audit P4).
            if (!cfConv) { reply('Error: change_folder needs the conversation it is for; nothing was changed.'); return; }
            const curProj = (() => { try { const pid = getProjectId(cfConv); return pid ? _projById(pid) : null; } catch (_) { return null; } })();
            // The REAL working folder (folders.js), not the project label: this is
            // what the tools act in and what the modal must show as 'current'.
            const curFolder = (() => { try { return (window.SandpieFolders && SandpieFolders.folderFor(cfConv)) || null; } catch (_) { return null; } })();
            const out = await pr.requestChange(cr.args.target, cr.args.reason, cfConv, curProj, curFolder);
            if (out && out.ok) {
              // 1) Bind the project (chip + sidebar grouping).
              _setProjBinding(cfConv, out.id);
              if (cfConv) _convChanged(convStreams.get('' + cfConv), 'project');   // its own bar (side pane, or none when off screen)
              // 2) MOVE the working folder — the part the tools actually act in.
              //    Without this the bind is cosmetic: ctx._wsFolder still points
              //    at the old folder and every write lands there.
              let movedNote = '';
              try {
                if (out.folder && window.SandpieFolders && SandpieFolders.setFolder) {
                  SandpieFolders.setFolder(cfConv, out.folder);
                  const cfg = await SandpieFolders.runConfig(cfConv);
                  const s = cfConv ? convStreams.get('' + cfConv) : null;
                  const fmsg = { type: 'folder', desktop: cfg.desktop, folder: cfg.folder, cloudFolder: cfg.cloudFolder || null,
                    note: '[sandpie] This conversation\'s folder is now the project "' + out.name + '" (' + (cfg.folder || (cfg.cloudFolder && cfg.cloudFolder.path) || 'the picked folder') + '). The file tools act there from now on.' };
                  if (s && s.agentId) getSandpieWorker().postMessage({ ...fmsg, id: s.agentId });
                  else if (s) s._earlyFolder = fmsg;
                  movedNote = ' The working folder moved too — file tools act there from now on.'
                }
              } catch (fe) { console.warn('[change_folder] folder move failed:', fe); movedNote = ' (Note: the working folder could not be moved automatically — only the project binding changed.)'; }
              reply('Project switched to "' + out.name + '" (project ' + out.id + ').' + movedNote + ' Write your deliverables there from now on.');
            } else {
              reply(out);   // the deny text
            }
          } catch (e) {
            reply('Error changing folder to "' + cr.args.target + '": ' + ((e && e.message) || e));
          }
        })();
        return;
      }
      // html_console tool: the worker posts a console-request; the page reads the
      // artifact frame's captured console (readArtifactConsole in artifacts.js)
      // and replies with the entries.
      if (msg.payload && msg.payload.type === 'console-request') {
        const pr = msg.payload;
        (async () => {
          const reply = (result) => { try { _sandpieWorker.postMessage({ type: 'console-result', id: pr.id, result }); } catch (_) {} };
          try {
            const fn = window.readArtifactConsole;
            if (typeof fn !== 'function') { reply('Error: readArtifactConsole is not available on this page (artifacts.js not loaded or outdated).'); return; }
            const out = await fn(pr.args && pr.args.path, pr.convId);   // only the asking chat's artifacts
            if (out && out.error) { reply('Error: ' + out.error); return; }
            const entries = (out && out.entries) || [];
            if (!entries.length) reply('(no console output captured — the artifact logged nothing, or its console buffer is empty)');
            else reply('Console for "' + (pr.args && pr.args.path || 'artifact') + '" (' + entries.length + ' entries):\n' + entries.join('\n'));
          } catch (e) {
            reply('Error reading console: ' + ((e && e.message) || e));
          }
        })();
        return;
      }
      // Fetch-on-demand for the worker (team packages live in hub folders that only
      // the page knows): the sync provider hydrate → sharing.js.
      if (msg.payload && msg.payload.type === 'hydrate-request') {
        const pr = msg.payload;
        (async () => {
          let ok = false;
          try { const sp = window.Sandpie && Sandpie.syncProvider && Sandpie.syncProvider(); ok = !!(sp && sp.hydrate && await sp.hydrate(pr.rel)); } catch (_) {}
          try { _sandpieWorker.postMessage({ type: 'hydrate-result', id: pr.id, payload: { ok } }); } catch (_) {}
        })();
        return;
      }
      // load_image of an iPhone photo: HEIC → JPEG needs the page (heic2any).
      if (msg.payload && msg.payload.type === 'heic-request') {
        const pr = msg.payload;
        (async () => {
          let bytes = null, error = null;
          try { bytes = await SandpieImages.heicToJpeg(pr.bytes); } catch (e) { error = String((e && e.message) || e); }
          try { _sandpieWorker.postMessage({ type: 'heic-result', id: pr.id, payload: { bytes, error } }, bytes ? [bytes.buffer] : []); } catch (_) {}
        })();
        return;
      }
      if (msg.payload && msg.payload.type === 'shared-index-request') {
        let files = [];
        const reply = (files) => { try { _sandpieWorker.postMessage({ type: 'shared-index-result', id: msg.payload.id, payload: { files } }); } catch (_) {} };
        try { if (window.SandpieSharing && SandpieSharing.liveIndex) { SandpieSharing.liveIndex(8000).then(reply, () => reply([])); return; } } catch (_) {}
        try { files = (window.SandpieSharing && SandpieSharing.index) ? SandpieSharing.index() : []; } catch (_) {}
        reply(files);
        return;
      }
      if (msg.payload && msg.payload.type === 'shared-remove-request') {
        const reply = (results) => { try { _sandpieWorker.postMessage({ type: 'shared-remove-result', id: msg.payload.id, payload: { results } }); } catch (_) {} };
        if (!(window.SandpieSharing && SandpieSharing.removeInstalled)) { reply(null); return; }
        SandpieSharing.removeInstalled(msg.payload.paths || []).then(reply, (e) => reply([{ ok: false, code: 'EIO', error: String((e && e.message) || e) }]));
        return;
      }
      // A lazy VM file's bytes, read by the tools worker's folder adapter (vm.js lazyRelay).
      if (msg.payload && msg.payload.type === 'vm-lazy-data') {
        if (window.SandpieVM && SandpieVM.onLazyData) SandpieVM.onLazyData(msg.payload);
        return;
      }
      // run_vm (sandpie-worker.js): the Linux VM runs on the page (modules/vm.js), one per device.
      if (msg.payload && msg.payload.type === 'vm-request') {
        const pr = msg.payload;
        const reply = (payload) => {
          const v = payload && payload.value;
          const tr = (v instanceof Uint8Array) ? [v.buffer] : [];
          try { _sandpieWorker.postMessage({ type: 'vm-result', id: pr.id, payload }, tr); } catch (_) {}
        };
        if (window.SandpieVM) window.SandpieVM.handleWorkerMessage(pr, reply);
        else reply({ ok: false, error: 'EVMOFF: the VM module is not loaded on this page.' });
        return;
      }
      // Desktop app (desktop/): the shell + pc_* tools run in the worker, but the
      // bridge to this PC exists only on the page — desktop.js answers.
      if (msg.payload && (msg.payload.type === 'desktop-request' || msg.payload.type === 'desktop-cancel')) {
        const pr = msg.payload;
        const reply = (payload) => { try { _sandpieWorker.postMessage({ type: 'desktop-result', id: pr.id, payload }); } catch (_) {} };
        if (window.SandpieDesktop) window.SandpieDesktop.handleWorkerMessage(pr, reply);
        else if (pr.type === 'desktop-request') reply({ ok: false, error: 'ENODESKTOP: not running in the sandpie desktop app' });
        return;
      }
      // screenshot tool: the worker posts a screenshot-request; the page rasterizes
      // the artifact (screenshot.js) and replies with a JPEG data URL, its
      // dimensions, and any fidelity caveats worth telling the model about.
      if (msg.payload && msg.payload.type === 'screenshot-request') {
        const pr = msg.payload;
        (async () => {
          const reply = (payload) => { try { _sandpieWorker.postMessage({ type: 'screenshot-result', id: pr.id, payload }); } catch (_) {} };
          try {
            const s = window.SandpieScreenshot;
            if (!s || typeof s.capture !== 'function') {
              reply({ ok: false, error: 'screenshot.js is not loaded on this page' });
              return;
            }
            const out = await s.capture(pr.args && pr.args.path, Object.assign({}, (pr.args && pr.args.opts) || {}, { conv: (pr.args && pr.args.conv) || null }));
            reply({ ok: true, dataUrl: out.dataUrl, width: out.width, height: out.height, warnings: out.warnings || [], mode: out.mode || 'fresh-render', ...(Array.isArray(out.pages) ? { pages: out.pages } : {}) });
          } catch (e) {
            reply({ ok: false, error: (e && e.message) || String(e) });
          }
        })();
        return;
      }
      // page tool: the worker posts a page-request (a session id + the steps to run);
      // page-driver.js drives the page under test and replies with what happened.
      // page-close ends a session (turn over, or stopped).
      if (msg.payload && (msg.payload.type === 'page-request' || msg.payload.type === 'page-close')) {
        const pr = msg.payload;
        if (pr.type === 'page-close') { try { if (window.SandpiePage) window.SandpiePage.close(pr.session); } catch (_) {} return; }
        (async () => {
          const reply = (payload) => { try { _sandpieWorker.postMessage({ type: 'page-result', id: pr.id, payload }); } catch (_) {} };
          try {
            if (!window.SandpiePage) { reply({ ok: false, error: 'page-driver.js is not loaded on this page' }); return; }
            reply(await window.SandpiePage.handle(pr.args || {}));
          } catch (e) {
            reply({ ok: false, error: (e && e.message) || String(e) });
          }
        })();
        return;
      }
      // walios office→PDF: the worker posts an office-convert-request on behalf of a
      // guest (`import soffice` in run_python, or `soffice --convert-to pdf` in the
      // walios shell). Convert with the libreoffice tool's engine (modules/libreoffice.js,
      // which also brings in the fonts the document needs) and hand the PDF bytes back; the
      // worker writes them into OPFS, where the guest's /root sees them.
      if (msg.payload && msg.payload.type === 'office-convert-request') {
        const pr = msg.payload;
        (async () => {
          const reply = (payload) => { try { _sandpieWorker.postMessage({ type: 'office-convert-result', id: pr.id, payload }); } catch (_) {} };
          try {
            if (!window.SandpieLibreOffice) { reply({ ok: false, error: 'the LibreOffice module is not loaded on this page (hard-reload it)' }); return; }
            if (!SandpieLibreOffice.available()) { reply({ ok: false, error: 'this browser has no WebAssembly JSPI, which LibreOffice needs here (Chrome / Edge 137+)' }); return; }
            reply({ ok: true, pdf: await SandpieLibreOffice.toPdf(pr.args.bytes, pr.args.ext) });
          } catch (e) {
            reply({ ok: false, error: (e && e.message) || String(e) });
          }
        })();
        return;
      }
      // ask tool: the worker posts a ask-question; the page renders the question
      // card into the conversation and waits for the user to click an option.
      if (msg.payload && msg.payload.type === 'ask-question') {
        const pr = msg.payload;
        // The generating conversation — NOT the currently-active one. The worker
        // includes its conv id; without it a background/side-panel ask would
        // render into whatever conversation is focused now.
        // Strictly the asking chat: an ask without one is refused, never shown elsewhere.
        const convId = pr.convId || '';
        if (convId) _askingConvs.add(convId);
        // Reply is wired DIRECTLY into the card as its onAnswer callback — no
        // setTimeout/wireAsk* indirection (that path had a TDZ ReferenceError
        // that made the final 'Responder' button a silent no-op).
        const reply = (result) => {
          if (convId) _askingConvs.delete(convId);
          refreshConversationList();
          try { _sandpieWorker.postMessage({ type: 'ask-result', id: pr.id, result }); } catch (_) {}
        };
        // No owning chat (or it is gone): answer the tool instead of leaving the turn hanging.
        if (!renderQuestions(pr.tcId, pr.args && pr.args.questions, reply, pr.convId)) reply('Error: the question could not be shown in its conversation.');
        refreshConversationList();
        return;
      }
      // Unhandled payload type. This happens when the worker is newer than the
      // page (a tool exists in sandpie-worker.js but its page-side handler is not
      // in this cached build) — previously the tool just hung until its timeout
      // with no clue why. Any worker that names its reply channel gets a fast,
      // explanatory failure instead of silence.
      if (msg.payload && msg.payload.replyType && msg.payload.id) {
        try {
          _sandpieWorker.postMessage({
            type: msg.payload.replyType,
            id: msg.payload.id,
            result: 'Error: this page build has no handler for "' + msg.payload.type + '". sandpie.html is running cached assets older than the worker — hard-reload the page (or unregister the service worker) to pick up the current build.',
            payload: { ok: false, error: 'page build has no handler for "' + msg.payload.type + '" (stale cached assets — hard-reload the page)' },
          });
        } catch (_) {}
      }
      return;
    }
    if (msg.type === 'managed-token-refreshed') {
      // The worker silently re-minted the managed session token after a 401; keep
      // the page-side provider + hidden #apiKey in sync so the next request is fresh.
      try { window.SandpieAccount?.applyRefreshedToken?.(msg.token); } catch (_) {}
      return;
    }
  });
  // No 'flush-logs' here: the listener above is attached in the same task that
  // creates the worker, so every relayed line already arrives once. Asking for the
  // boot buffer as well (a leftover from when this ran in a service worker) printed
  // each boot line twice. The worker still answers flush-logs for anyone who asks.
  return _sandpieWorker;
}
// Eagerly create the Worker so Pyodide starts preloading on page boot.
// Stale-SW eviction (an old fetch handler intercepting the sandpie-worker.js
// request and stalling it as 'pending') is handled earlier by the kill-switch
// guard inlined at the top of sandpie.html's <head>, which runs before any
// module loads and unregisters every SW regardless of name/scope. By the time
// this module executes the page is already uncontrolled (or the guard has
// exhausted its retries), so we just create the Worker.
getSandpieWorker();

// Build a ReadableStream that bridges Worker {type:'event'} messages into the
// NDJSON format that readAgentEvents() expects, so the rest of sendSingle()
// works unchanged. When the abort signal fires the stream errors with AbortError.
function workerAgentStream(worker, id, signal) {
  const queue = [];
  let streamDone = false;
  let notify = null;      // resolve of the pull promise currently awaiting an event
  let failPull = null;    // reject of that same promise — used to ABORT it (see onAbort)
  let cleaned = false;

  // Idempotent teardown. `sendAbort` posts {type:'abort', id} so the worker's
  // agent loop actually stops (cascades to run_python kills, shell/fetch aborts
  // via _agentAborts). Detaches the message listener AND the abort listener so
  // neither leaks across turns.
  const cleanup = (sendAbort) => {
    if (cleaned) return;
    cleaned = true;
    worker.removeEventListener('message', messageHandler);
    if (signal) signal.removeEventListener('abort', onAbort);
    if (sendAbort) { try { worker.postMessage({ type: 'abort', id }); } catch (_) {} }
  };

  // When the turn's signal fires we CANNOT rely on the ReadableStream's cancel()
  // to reach the worker: aborting rejects pull(), which *errors* the stream, and
  // per the Streams spec an errored stream never invokes the source's cancel().
  // So do the worker abort + listener teardown here, directly off the signal.
  const onAbort = () => {
    cleanup(true);
    // REJECT the pending pull — do NOT resolve it. Resolving a pull that neither
    // enqueues nor closes does NOT make the ReadableStream pull again (no read
    // request arrives during the pull, so pullAgain is never set), so the stream
    // silently stalls: readAgentEvents' await reader.read() hangs forever, the
    // turn's finally never runs, and the UI stays stuck "generating" (Stop ■
    // frozen, timer counting, content frozen — the long-standing stop-feedback
    // bug). Rejecting errors the stream so read() rejects with AbortError, which
    // unwinds to sendSingle's catch → finally → the UI reset.
    const rej = failPull; notify = null; failPull = null;
    if (rej) rej(new DOMException('aborted', 'AbortError'));
  };

  const messageHandler = (event) => {
    const msg = event.data;
    if (!msg || msg.id !== id || msg.type !== 'event') return;
    queue.push(JSON.stringify(msg.event) + '\n');
    if (msg.event.type === 'agent_done' || msg.event.type === 'error') {
      streamDone = true;
      cleanup(false);   // natural end: detach listeners, worker already stopped
    }
    if (notify) { const n = notify; notify = null; failPull = null; n(); }
  };
  worker.addEventListener('message', messageHandler);
  if (signal) {
    if (signal.aborted) onAbort();   // aborted before we even wired up → stop the worker now
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  const enc = new TextEncoder();
  return new ReadableStream({
    async pull(controller) {
      while (queue.length > 0) controller.enqueue(enc.encode(queue.shift()));
      if (streamDone) { controller.close(); return; }
      // Block until next event or abort signal fires.
      await new Promise((resolve, reject) => {
        notify = resolve;
        failPull = reject;
        // If the turn was already aborted between pulls, fail immediately.
        // Otherwise onAbort (registered once on the signal) rejects THIS promise
        // via failPull when the abort fires — that is what unwinds the stream.
        if (signal && signal.aborted) { failPull = null; reject(new DOMException('aborted', 'AbortError')); }
      });
      while (queue.length > 0) controller.enqueue(enc.encode(queue.shift()));
      if (streamDone) controller.close();
    },
    cancel() { cleanup(true); },
  });
}

// A refused send's text goes back to ITS chat: the composer of the pane that shows it, or that
// chat's draft when it is not on screen. The fallback to the main composer put an off-screen
// chat's (or a routine's) text into whatever chat the main pane showed (audit P5).
function _restoreTyped(stream, typed) {
  const pane = stream && stream.host && stream.host.parentNode;
  const ta = pane && pane.id === 'messagesSide' ? $('inputSide') : pane && pane.id === 'messages' ? $('input') : null;
  if (ta) { if (!ta.value) ta.value = typed; return; }
  try { if (stream && stream.id) _draftSet(stream.id, typed); } catch (_) {}
}
async function sendSingle(text, stream, opts = {}) {
  // A turn that dies before the worker's first report must not reuse the prior log.
  stream._turnTimestamps = null;
  // Pre-send latency marks (ms from the send click; reported back as the "presend" event). The worker adds
  // the moment it actually calls fetch() for the first completion request.
  const _ps = { t0: (_submitT0 && performance.now() - _submitT0 < 60000) ? _submitT0 : performance.now(), marks: {} };
  _submitT0 = 0;
  const _mark = (n) => { _ps.marks[n] = Math.round(performance.now() - _ps.t0); };
  _mark('sendSingle');
  // Secrets (modules/secrets.js): a token, key or password in what the user sends is
  // saved to the vault and replaced by {{secret:NAME}} BEFORE the message is shown,
  // stored or sent — including text steered into a running turn. If this check
  // fails the message still goes; buildAgentConfig scrubs what reaches the model.
  let _secFound = [];
  if (!opts?.resume && window.SandpieSecrets && (typeof text === 'string' ? text : Array.isArray(text) && text.length)) {
    try { const r = await SandpieSecrets.redactOutgoing(text, { conv: stream && stream.id }); text = r.content; _secFound = r.found || []; }
    catch (e) { console.warn('[secrets] could not check the message:', e && e.message); }
  }
  // Single-flight per conversation: starting a second loop while one is
  // generating would replace stream.abort/stream.agentId and ORPHAN the running
  // turn's stop wiring — the stop button then aborts only the newest loop and
  // the old one becomes unstoppable. Reachable via the empty-composer resume,
  // resolveStoredAsk while a new turn runs, or the pre-agentId window below.
  // Steer real text into the running loop instead; drop redundant resumes.
  if (stream.generating) {
    const hasText = Array.isArray(text) ? text.length > 0 : !!(text && String(text).trim());
    if (hasText && !opts?.resume) steerActive(stream, text);
    return;
  }
  // Android app: no turn unless sandpie may run in the background (asks first —
  // see SandpieKeepAlive.backgroundGate). Refused → the typed text goes back.
  if (window.SandpieKeepAlive && SandpieKeepAlive.backgroundGate && !(await SandpieKeepAlive.backgroundGate())) {
    addMsg('err', 'sandpie needs to run in the background to generate replies; without it Android pauses it as soon as you switch apps. Send again and choose "Allow" to continue.', stream.host);
    const typed = typeof text === 'string' ? text : Array.isArray(text) ? text.filter((p) => p && p.type === 'text').map((p) => p.text).join('\n') : '';
    if (typed.trim() && !opts.resume && !opts.routine) _restoreTyped(stream, typed);
    return;
  }
  // Cross-tab single-writer: refuse to start a turn when another tab owns this
  // conversation (a second concurrent writer is how history blocks get
  // duplicated). Re-attempted on every send, so once the owning tab closes the
  // lock frees and this tab takes over seamlessly.
  // A chat this send creates (nothing in it, nothing on disk): no other tab can own an
  // id minted a moment ago, so its writer lock is taken in the background rather than
  // awaited (the first save awaits the same single-flight acquisition).
  const _freshChat = !opts?.resume && !stream.messages.length && !stream.persistedCount && !stream._bodyUnavailable;
  if (_freshChat) acquireConvWriterLock(stream.id).catch(() => {});
  if (stream._bodyUnavailable || (!_freshChat && !(await acquireConvWriterLock(stream.id)))) {
    if (stream._bodyUnavailable) addMsg('err', "This conversation's history isn't downloaded yet, so it can't take new messages. Open it again to retry.", stream.host);
    else _notifyReadOnlyConv(stream);
    // Put the typed text back in this pane's composer so nothing is lost.
    if (typeof text === 'string' && text.trim() && !opts?.routine) _restoreTyped(stream, text);
    return;
  }
  // Sending revives an archived chat. Move BOTH meta and body before the first
  // user-message save: _saveConv otherwise resolves and keeps the archived path.
  // The same boundary covers normal sends, explicit resumes and routine turns.
  // Composer warm-up (auto-folder, session_id) also saves the loaded meta. Let it
  // settle and drain first so an already-archived-path save cannot land after the move.
  if (_stablePrep.has(stream.id)) await _stablePrep.get(stream.id);
  flushIncrementalSave(stream.id);
  await saveConv(stream.id, { touchUpdated: false });
  const _sendLoc = await convLocation(stream.id);
  if (_sendLoc.archived) await toggleArchiveConv(stream.id, true);

  const { id: convId, messages: convMessages, host } = stream;

  // Render the user's message FIRST so it can never be lost. Even if the provider
  // config turns out to be incomplete, the message stays in the conversation and
  // the error appears after it — never in place of it.
  let wasAborted = false;
  let turnAgentId = null;   // this turn's worker agent id — used to guarantee the
                            // worker loop is aborted on EVERY exit path (see finally),
                            // so a finalized turn can never leave an orphaned loop.
  let userBubbleEl = null;
  // The user-message save. Started only once the request is handed to the worker
  // (or on any exit before that, so the message is never lost): its work — OPFS
  // writes, the conversation-list repaint — would otherwise compete with the config
  // build for the main thread. The worker appends committed messages to the JSONL
  // itself, so it must not write before this save lands (the reply would sit ABOVE
  // the user message in the file): the config carries persist_gate, and the page
  // posts persist-ready — with the line count after this save — once it is done.
  let _userSave = null, _needSave = false;
  const _startSave = () => {
    if (!_needSave || _userSave) return _userSave;
    _userSave = saveConv(convId).catch(() => {});
    // Name the conversation NOW, from the user message alone, concurrently with
    // the generation — so the sidebar shows a real title while the reply is
    // still streaming instead of after the turn ends. Fire-and-forget: it needs
    // nothing from this turn, and maybeAutoTitle itself is a no-op for anything
    // already titled/locked. The turn-end call remains as the retry fallback.
    // After the save: eligibility is read from the stored title.
    // (History: reverted in 104c044 on a wrong diagnosis — the "thinks 3x" bug
    // was the force-respond retry loop, fixed in 6c4cc0d, not this concurrency.)
    _userSave.then(() => maybeAutoTitle(convId)).catch(() => {});
    return _userSave;
  };
  if (!opts?.resume) {
    const userMsg = { role: 'user', content: text };
    if (opts?.routine) userMsg._routine = opts.routine;   // a routine run: dated divider, no bubble
    convMessages.push(userMsg);
    if (opts?.routine) renderRoutineSep(userMsg, host);
    else {
      const resuming = findResumableLiveBubble(host);
      userBubbleEl = addMsg('user', text, host, true);
      if (resuming) {
        // Pending is part of the first computed style before the resume moves it.
        // Do not let the generic entrance animation overwrite that opacity.
        userBubbleEl.classList.add('gen-steer-pending');
        userBubbleEl.classList.remove('msg-enter');
        userBubbleEl.setAttribute('aria-label', 'Message waiting for the model');
      }
      bindBubble(userBubbleEl, userMsg);
    }
    {
      const saved = _secFound.filter((f) => !f.image), inImage = _secFound.some((f) => f.image);
      if (saved.length) addMsg('info', 'Saved as ' + (saved.length === 1 ? 'a secret' : saved.length + ' secrets') + ': ' + saved.map((f) => f.name).join(', ') + '. The model only sees the placeholder; sandpie fills in the value when a command needs it. Settings → Secrets.', host);
      if (inImage) addMsg('info', 'Text in an attached image looked like a secret and was blacked out before sending.', host);
    }
    _mark('rendered');
    _needSave = true;   // saved by _startSave, see above
  }

  // Validate THIS conversation's provider (per-conv model; no global default).
  // On failure the message above is preserved.
  let _prov = null;
  try { _prov = SandpieProviders.resolve(convId); } catch (_) {}
  // Track the last-used provider as the app default: new chats (and convs that
  // never picked) follow whatever was actually used most recently.
  try { if (_prov && _prov.id) sessionStorage.setItem('sandpie-default-provider', _prov.id); } catch (_) {}
  if (!_prov || !(_prov.model || '').trim() || !(_prov.endpoint || '').trim()) {
    addMsg('err', 'This conversation has no usable model — pick one in the composer model picker (or add one in Settings → AI provider).', host);
    _startSave();
    return;
  }
  requestWakeLock();
  setStreamSending(stream, true);

  // Nothing is summarized (compaction removed 2026-11-23): the worker folds, and folds harder
  // when the provider rejects a request as over the context window.
  _mark('compactCheck');
  startTotalTimer(stream);

  let config;
  try { config = await buildAgentConfig(convMessages, stream.compaction, stream.todos, convId); }
  catch (e) { _startSave(); throw e; }
  _mark('config');
  try { if (window.SandpieCacheWarmer && convId) SandpieCacheWarmer.noteSend(convId); } catch (_) {}
  // Rerouted to the vision fallback — mark the user's bubble so the switch is visible.
  if (config.routedViaVision && userBubbleEl) {
    const mk = document.createElement('span');
    mk.style.cssText = 'display:block;font-size:0.7rem;color:var(--sp-text-dim);margin-top:0.25rem;';
    mk.textContent = '📷 described by ' + ((config.vision && config.vision.fallback && config.vision.fallback.model) || 'the vision model');
    userBubbleEl.appendChild(mk);
  }
  // Context limit: on an over-context rejection (413 or a 400 "maximum context length…") the
  // worker folds earlier turns, then this turn's older tool results, and retries.

  const ctrl = new AbortController();
  stream.requestId = ctrl;
  const onAbort = () => ctrl.abort();
  if (stream.abort?.signal) {
    if (stream.abort.signal.aborted) onAbort();
    else stream.abort.signal.addEventListener('abort', onAbort, { once: true });
  }

  const renderer = new RoundRenderer(host, convMessages, false, convId);
  stream._renderer = renderer;   // live round size for the Android status notification

  let agentDoneSeen = false;
  let errorSeen = false;
  let lastInFlightTool = null;
  const dispatch = (ev) => {
    // A resumed prompt is already in the worker's initial history. The first
    // assistant output or tool execution proves the model received it; merely
    // posting the request does not. Clear the pending treatment at that point.
    if (userBubbleEl?.classList.contains('gen-steer-pending') &&
        (ev.type === 'delta' || ev.type === 'tool_started' ||
         (ev.type === 'message_added' && ev.message?.role !== 'user'))) {
      userBubbleEl.classList.remove('gen-steer-pending');
      userBubbleEl.removeAttribute('aria-label');
    }
    if (ev.type === 'agent_done')  agentDoneSeen = true;
    if (ev.type === 'error')        errorSeen = true;
    // Vision pre-step: the fallback described the attached image(s). Persist the
    // description ON the user message so later turns can ship it in place of the
    // image (see the stripImages branch in buildAgentConfig).
    if (ev.type === 'vision_caption') {
      const um = [...convMessages].reverse().find(m => m && m.role === 'user' && Array.isArray(m.content) && m.content.some(p => p && p.type === 'image_url'));
      if (um && Array.isArray(ev.captions)) {
        um._visionCaptions = ev.captions; um._visionModel = ev.model || '';
        // The user message is already on disk: an append-only save would skip it,
        // so force a full JSONL rewrite on the next save.
        const st = convStreams.get(convId); if (st) st._forceJsonlRewrite = true;
        scheduleIncrementalSave(convId);
      }
      return;
    }
    // The fold ladder folded more (or learned the tokens-per-char ratio): keep it on the stream,
    // saved with the conversation, sent back with every later turn so the folds stay put.
    if (ev.type === 'ladder') { stream.ladder = { folds: ev.folds || [], ratio: ev.ratio || 0, window: ev.window || 0 }; return; }
    if (ev.type === 'tool_started') {
      lastInFlightTool = ev.tc?.function?.name || 'unknown';
      if (typeof SandpieAugmentations !== 'undefined') SandpieAugmentations.logToolStarted(convId, ev.tc);
    }
    if (ev.type === 'tool_result') {
      lastInFlightTool = null;
      if (typeof SandpieAugmentations !== 'undefined') SandpieAugmentations.logToolResult(convId, ev.result);
    }
    if (ev.type === 'usage') {
      stream.lastUsage = ev.usage;   // authoritative counts → settled tok/s + ctx counter
      Sandpie.events.emit('tokens:record', {convId, usage: ev.usage});
      reportTurnUsage(convId, ev.usage, convMessages.length, ev.model);
      // Round boundary: recordUsage just wrote the fresh reported size, so repaint
      // the live ctx counter now instead of waiting for the whole turn to end.
      _convChanged(stream, 'ctx');
    }
    if (ev.type === 'rate') {
      // Exact completion tokens / decode span of the round that just ended. NOT the
      // live readout (that is the character estimate, _rateNow): it is accumulated
      // across the turn's rounds so the settled line shows the decode-only rate
      // (real model speed) instead of completion tokens over whole-turn wall time
      // (which dilutes the number with tool + queue time).
      const _ms = ev.decode_ms | 0;
      const _tk = ev.completion_tokens | 0;
      // Plausibility gate: some providers batch-report usage (or count cached
      // prefill as completion), yielding absurd burst rates (seen live: ~22k
      // tok/s). A round only counts when it streamed a plausible token count
      // over a plausible decode span; otherwise the previous rate is kept.
      if (_ms >= 250 && _tk >= 16 && (ev.bench || _tk / (_ms / 1000) < 400)) {
        stream._turnToks = (stream._turnToks || 0) + _tk;
        stream._turnDecodeMs = (stream._turnDecodeMs || 0) + _ms;
      }
    }
    if (ev.type === 'degeneration') {
      reportDegeneration(ev);
    }
    // Send click → the worker's first fetch() call, with the page's marks on the way.
    if (ev.type === 'presend') {
      const rec = Object.assign({ conv: convId, at: new Date().toISOString(), fetch: ev.fetch_ms }, ev.marks || {});
      stream._presend = rec;
      try { (window.__sandpiePresend = window.__sandpiePresend || []).push(rec); if (window.__sandpiePresend.length > 50) window.__sandpiePresend.shift(); } catch (_) {}
      try { console.info('[sandpie] send → request ms', JSON.stringify(rec)); } catch (_) {}
      return;
    }
    if (ev.type === 'fold') { stream._foldStats = ev.fold || null; stream._ctxParts = ev.parts || null; return; }   // context popup
  const _reportedTimestamps = ev.type === 'agent_done' ? ev.timestamps : ev.type === 'timing' ? ev.timing?.timestamps : null;
    if (_reportedTimestamps) stream._turnTimestamps = _reportedTimestamps;
    if (ev.type === 'timing') {
      const { timestamps: _localTransitions, ..._turnProfile } = ev.timing || {};
      stream._turnProfile = ev.timing ? _turnProfile : null;   // local transitions stay out of aggregate telemetry
      reportTurnTiming(convId, ev.timing ? _turnProfile : null, convMessages.length);
    }
    if (ev.type === 'files_touched') {
      // A PC folder's files arrive as "pc:<abs>": the list keeps which computer they are on.
      try { if (Array.isArray(ev.files) && window.opfs && opfs.located) ev.files = ev.files.map((f) => f && f.path ? Object.assign({}, f, { path: opfs.located.normalize(f.path) }) : f); } catch (_) {}
      // File surfacing (replaces show_artifact): merge into the conversation's
      // deduped list (persisted via meta) and render cards. Partial events fire
      // mid-turn as files first appear (existing cards are left in place — the
      // artifact auto-reload keeps their content fresh); the final event
      // consolidates order (dedupe, most recently edited last).
      mergeFilesTouched(stream, ev.files);
      try { _dockFilesLanded(stream, ev.files, !!ev.partial); } catch (_) {}
      // End of the turn: the folder chip rotates in "+N files" for a moment, then back.
      if (!ev.partial && Array.isArray(ev.files) && ev.files.length) { try { if (window.SandpieFolders && SandpieFolders.flashChip) SandpieFolders.flashChip(convId, ev.files.length); } catch (_) {} }
      try { renderFilesTouched(host, ev.files, { partial: !!ev.partial }); } catch (_) {}
    }
    dispatchAgentEvent(ev, renderer, host);
  };
  try {

    { // always cloud worker — local engines removed
    const worker = getSandpieWorker();
    const _agentId = Math.random().toString(36).slice(2);
    stream.agentId = _agentId;   // steer target: a steer posts {type:'steer', id} here
    turnAgentId = _agentId;      // for the finally-abort safety net (survives agentId=null)
    stream._lastAgentId = _agentId;  // for the stop button to reach a loop even after finalize
    if (_needSave) config.persist_gate = true;
    _mark('posted');
    config.presend = { epoch: performance.timeOrigin + _ps.t0, marks: _ps.marks };
    // Hands-free (an "OK SandPie" chat, tts.js): the reply's first paragraph is read aloud.
    // Hands-free belongs to the chat it was turned on in, not every chat that sends (audit P7).
    try { config.handsFree = !!(window.SandpieTTS && (SandpieTTS.handsFreeFor ? SandpieTTS.handsFreeFor(convId) : false)); } catch (_) {}
    stream._presend = _ps.marks;
    worker.postMessage({ type: 'agent', id: _agentId, config });
    // Now the save; once the user message is on disk the worker may append (persist_gate).
    if (_startSave()) _userSave.then(() => {
      try { worker.postMessage({ type: 'persist-ready', id: _agentId, count: stream.persistedCount }); } catch (_) {}
    });
    // Steers buffered during the pre-agentId window (see steerActive) go out now,
    // after the 'agent' message, so the worker splices them at its first round
    // boundary. Their bubbles are already on screen via _pendingSteer.
    if (stream._earlySteer && stream._earlySteer.length) {
      for (const c of stream._earlySteer) { try { worker.postMessage({ type: 'steer', id: _agentId, content: c && c.content !== undefined ? c.content : c, modelContent: c && c.modelContent }); } catch (_) {} }
      stream._earlySteer = [];
    }
    // A folder switch that landed before the agent existed (see _applyFolderPick): the config
    // above may predate it, so send it now; the worker applies it before its first round.
    if (stream._earlyFolder) { try { worker.postMessage({ ...stream._earlyFolder, id: _agentId }); } catch (_) {} stream._earlyFolder = null; }
    const workerStream = workerAgentStream(worker, _agentId, ctrl.signal);
    await readAgentEvents(workerStream, dispatch);

    if (!agentDoneSeen && !wasAborted && !errorSeen) {
      const trigger = lastInFlightTool ? ` while running \`${lastInFlightTool}\`` : '';
      addMsg('err',
        `Worker died mid-stream${trigger}. The worker will be restarted on your next message.`,
        host,
      );
    }
    }   // end cloud-worker-only block
  } catch (e) {
    if (e && (e.name === 'AbortError' || ctrl.signal.aborted)) {
      wasAborted = true;
      // No "Stopped." info bubble — the settled timer already shows the stopped
      // state; a persisted info message here is just noise in the transcript.
    } else {
      console.error('[sandpie] agent fetch error:', e);
      addMsg('err', 'Error: ' + ((e && (e.message || String(e))) || 'unknown'), host);
    }
  } finally {
    // Stop or provider failure preserves the locally saved message, but it was
    // not accepted by this turn. Drop the visual pending state before saving.
    if (userBubbleEl?.classList.contains('gen-steer-pending')) {
      userBubbleEl.classList.remove('gen-steer-pending');
      userBubbleEl.removeAttribute('aria-label');
    }
    _startSave();   // safety net: the user message is saved on every exit path (idempotent)

    if (stream.abort?.signal) stream.abort.signal.removeEventListener('abort', onAbort);
    stream.requestId = null;

    // local-LLM removed
    stream.agentId = null;   // no longer steerable once the loop has ended
    // Safety net: unconditionally tell the worker to abort THIS turn's loop on
    // every exit path (natural end, error, abort, or a "worker died mid-stream"
    // false positive after a tab freeze). The worker's abort handler is idempotent
    // — a no-op if the loop already finished — so this can only ever STOP a loop
    // the page has stopped tracking, never kill a live turn. Without it, a worker
    // loop that outlives its page-side stream (e.g. still retrying a connection
    // dropped while the tab was frozen) becomes an orphan the stop button can't
    // reach, because `generating` is already false.
    if (turnAgentId) { try { getSandpieWorker().postMessage({ type: 'abort', id: turnAgentId }); } catch (_) {} }
    // DOM/state reconciliation (finalize render, ask cards, steer replay) is wrapped
    // so a throw here can NEVER skip the UI teardown below (endTotalTimer +
    // setStreamSending). Without this, any error in finalize/reconcile stranded the
    // turn in the generating state — Stop looked dead: button stuck on ■, timer
    // still counting — even though the worker had aborted correctly.
    try {
      renderer.finalize();
      flushTurnArtifacts(renderer);
      // A surviving ask card (turn aborted mid-question): keep it ANSWERABLE.
      // Answering appends the tool result and resumes the turn via resolveStoredAsk.
      for (const card of (stream.host ? stream.host.querySelectorAll('.ask-card') : [])) {
        if (!card._askState || card._askState.settled) continue;
        const tcId = card.dataset.askTcId;
        if (!tcId) continue;
        card._askState.settled = true;   // guard: wire once
        card._askState.onAnswer = (answers) => { resolveStoredAsk(convId, tcId, answers); };
      }
      // Reconcile any steer messages the loop never got to inject (turn aborted or
      // the worker died before the next round boundary): keep them in the history
      // so the user's input isn't lost — the next send will include them. Their
      // provisional bubbles are already on screen.
      if (stream._pendingSteer && stream._pendingSteer.length) {
        for (const p of stream._pendingSteer) {
          const already = stream.messages.includes(p.msg);
          if (!already) { const m = { role: 'user', content: p.content }; bindBubble(p.el, m); stream.messages.push(m); }
          // Appended locally after Stop, but the stopped model never saw it.
          p.el.classList.remove('gen-steer-pending');
          p.el.removeAttribute('aria-label');
        }
        stream._pendingSteer = [];
      }
      // Any steer still buffered pre-post (agentId was already null) was just
      // reconciled into history above — drop the buffer or the NEXT turn's drain
      // would post it again on top of the history copy.
      stream._earlySteer = []; stream._earlyFolder = null;
      releaseWakeLock();
    } catch (e) { console.error('[sandpie] turn teardown reconcile error (UI still reset below):', e); }

    if (stream._turnTimestamps) {
      stream._turnTimestamps = {
        ...stream._turnTimestamps,
        endedAt: stream._turnTimestamps.endedAt || Date.now(),
        outcome: wasAborted ? 'stopped' : errorSeen ? 'error' : 'finished',
      };
    }
    endTotalTimer(stream, wasAborted ? 'stopped' : 'done');
    // Refresh the context readouts (sidebar week total + badge, and any open ctx
    // popup) now the provider has reported this turn's authoritative usage.
    try { if (typeof SandpieTokens !== 'undefined' && SandpieTokens.notify) SandpieTokens.notify(); } catch (_) {}
    setStreamSending(stream, false, { aborted: wasAborted });
    // Turn-end chime (settings-gated) — audible even when the page is hidden,
    // since the keep-alive audio holds the renderer alive on Android.
    try { if (!wasAborted && window.SandpieKeepAlive) SandpieKeepAlive.chime(); } catch (_) {}
    flushIncrementalSave(convId);
    await saveConv(convId);
    // The titler's folder pick, held back while this turn was running (see maybeAutoTitle);
    // after a mid-turn switch, carry anything a late write left in the old auto folder.
    await _applyFolderPick(convId);
    if (stream._folderSweep) { const from = stream._folderSweep; stream._folderSweep = null; try { const n = await SandpieFolders.sweep(convId, from); if (n) console.log('[sandpie] folder sweep: ' + n + ' file(s) carried from ' + from); } catch (e) { console.warn('[sandpie] folder sweep failed:', e); } }
    // Auto v2: the titler's name for the chat's Auto folder, held back while the turn ran.
    await _applyAutoRename(convId);

    // Fallback titling pass: the title normally lands at send time (see above),
    // concurrently with the generation. This retries the ones that missed — the
    // send-time attempt failed (offline, unusable answer) or is still in flight
    // (the _titling guard makes this a no-op then). Awaited (the UI was released
    // above, so this costs no visible latency) so the new title is on disk before the sync below —
    // one write, one sync — and before the notification reads it.
    const _newTitle = await maybeAutoTitle(convId);

    // Optional capability: notifications.js (if loaded) listens for this and
    // fires a system toast. No listener ⇒ no-op. saveConv ran first so the
    // listener can read the canonical (possibly renamed) conv title.
    const _lt = stream.lastTurn || {};
    Sandpie.events.emit('generation:complete', { convId, aborted: wasAborted, title: _newTitle || undefined,
      sec: _lt.sec, completionTokens: _lt.completionTokens, rate: _lt.rate });
    try { await Sandpie.sync(); } catch (e) { console.warn('sync failed:', e); }
  }
}
// Expand a { type:'file' } attachment reference into a text part at send time.
// Small UTF-8 text files are inlined directly; binaries (and oversized text) are
// handed to the model as a workspace path it can open with the run_python tool —
// the SW mounts OPFS at /files (the tool's working dir), so the stored OPFS path
// is exactly what open() expects.
const ATTACH_INLINE_CAP = 200_000;   // chars of text inlined before falling back to a path reference
async function resolveFilePart(f) {
  const size = opfs.formatSize(f.size) || `${f.size || 0} B`;
  // Moved into the chat's folder at send (folders.js placeAttachments): the model is told
  // its path THERE, which is what its file tools and run_python (cwd = the folder) use.
  const at = f.folderPath || f.path;
  const where = f.folderPath ? `saved in this conversation's folder as ${f.folderPath}` : `saved at ${f.path}`;
  if (f.text) {
    try {
      const content = (opfs.located && opfs.located.is(f.path)) ? new TextDecoder().decode(await opfs.located.bytes(f.path)) : await opfs.read(f.path);
      if (content.length <= ATTACH_INLINE_CAP) {
        return `[Attached file "${f.name}" — ${where}]

${content}`;
      }
      return `[Attached file "${f.name}" — ${size} of text, ${where}. Too large to inline; read it with read_file or python3 in run_walios, e.g. open(${JSON.stringify(at)}).read().]`;
    } catch (_) {
      return `[Attached file "${f.name}" is no longer available.]`;
    }
  }
  return `[Attached file "${f.name}" — ${f.mime || 'binary'}, ${size}, ${where}. Use python3 in run_walios to read it if you need its contents, e.g. open(${JSON.stringify(at)}, "rb").read().]`;
}
// The shell commands every task needs; every option lives in COMMAND --help. websearch and web
// pages, page, office/soffice and routines are skills (A/B 2026-11-18: skills 10/10, prompt 9/10).
const SHELLLOOK_SHORT = `## Seeing files: look
look FILE in run_walios shows you a picture, a PDF page, an HTML or a Markdown page as an image, attached to that run's result. Use it to check what you made before you deliver it, and to read photos, scans and drawings:
  look chart.png        look plan.pdf --page 2 --grid        look plan.pdf --region 0.6,0.25,0.85,0.45  (zoom)        look page.html --width 375  (phone)
look --help lists every option.`;
const SHELLFOLDERS_NOTE = `## Project folders
- sandpie projects: list the user's project folders (name, and where each lives).
- sandpie folder TARGET "REASON": ask the user to move this conversation to another project folder, ONLY when files you are about to WRITE belong there (reading never needs it). TARGET is a name from sandpie projects, a new name (a new project is created if the user accepts), or in the desktop app a folder on this PC (C:\\Users\\...). The command waits for the user's answer; /root is the new folder from your next run_walios call.`;
const SHELLFS_NOTE = `## Files
Your files are in /root (run_walios starts there): /root IS this conversation's folder. ls, find, cat, head, grep, rm and mv work as on any Linux.
- A long tool result is also saved as /root/.work/<chat>/out/<id>.txt (a cut result says where); cat or grep it instead of re-running the command.`;
// Dropbox (plugin section, only when Dropbox is connected): its folders, search and sharing.
const DROPBOX_PLUGIN_NOTE = `## Dropbox
The user's files live in Dropbox.
- When this conversation works in a Dropbox folder (say /Proyectos/Acme), that folder is /root: the Dropbox file /Proyectos/Acme/ofertas/a.md is /root/ofertas/a.md, and ls, cat and rm take the /root path.
- Files that are not downloaded yet appear in ls with their real size; opening one downloads it (a few seconds each). rm deletes it in Dropbox too (it stays restorable in Dropbox's deleted files).
- grep -r (and find -exec, or any loop that opens every file) over a folder with cloud-only files DOWNLOADS every file it reads: slow, and one command stops downloading after 200 files / 50 MB. To find files by name or content, PREFER dbxsearch, which asks Dropbox and downloads nothing:
  dbxsearch inertizacion deposito          # this conversation's folder: file names + contents
  dbxsearch nitrogeno /root/clientes       # a subfolder
  dbxsearch acme /R+D+I/Clients            # a Dropbox folder outside /root
  Then open only the files you need. Plain grep is fine for files that are already local (your own outputs, a small folder).
- Outside /root: dbx ls /R+D+I/Clients lists a folder; dbx get /R+D+I/Clients/acme/brief.pdf [/root/dest] copies a file in (reading never needs a folder switch). dbx get also copies in a WORKSPACE file (a path without a leading /), e.g. dbx get sandpie/shared-installed/informe/index.html.
- To share files or an app with the team, read the dropbox-sharing skill first.`;
// The plugins section: one subsection per CONNECTED plugin (modules/plugins.js registry; the
// skills block already waits for its first status check, and plugin state is part of the
// prompt's cache key, so a connect or disconnect rebuilds the prompt). None connected: no section.
function _pluginsSection() {
  const on = (id) => { try { return !!(window.SandpiePlugins && SandpiePlugins.connected && SandpiePlugins.connected(id)); } catch (_) { return false; } };
  const parts = [[ 'dropbox', DROPBOX_PLUGIN_NOTE ]]
    .filter(([id]) => on(id)).map(([, note]) => note);
  return parts.length ? '# Plugins\n\n' + parts.join('\n\n') : '';
}
// Memory and routines are files, read and written with run_walios. The how-tos go into their
// own sections of the prompt (_harnessPrompt); a skill's how-to is in the Skills block itself.
const MEMORY_HOWTO = `## Saving a memory: /root/sandpie/memory/<name>.md, one fact per file
Save a durable, non-derivable fact as soon as you learn it, one file per fact:
- about the user: who they are, a preference, standing feedback on how to work: type user or feedback;
- about a project: lasting context, a decision, where something lives: type project or reference, with project: set to the project it belongs to.
First grep -ril "keyword" /root/sandpie/memory: if a note already says it, rewrite that file (keep its name and created date, set last_verified to today) instead of adding a near-duplicate.

\`\`\`bash
cat <<'EOF' > /root/sandpie/memory/report-language.md
---
name: report-language
description: one line saying what the fact is
type: user|feedback|project|reference
project: the project it belongs to (leave this line out for a fact about the user)
created: YYYY-MM-DD
last_verified: YYYY-MM-DD
---
The fact itself.
EOF
\`\`\``;
function _withStoreFiles(sp) {
  const fix = (s) => String(s || '')
    .replace(/Durable facts you've saved with the remember tool/g, 'Durable facts saved as files in /root/sandpie/memory')
    .replace(/SAVE IT with remember right then/g, 'SAVE IT as a memory file right then')
    .replace(/re-save it \(same name\) to bump the date/g, 'rewrite its file with today as last_verified')
    .replace(/Older notes about projects and references are not shown; call recall\("keywords"\) to pull any of them in full\./g, 'Older notes about projects and references are not shown; find them with grep -ril "keyword" /root/sandpie/memory and cat the one you need.')
    .replace(/call recall\("keywords"\) to pull any of them in full/g, 'cat /root/sandpie/memory/<name>.md to read any of them in full')
    .replace(/recall\("keywords"\) to load in full/g, 'cat /root/sandpie/memory/<name>.md to read in full')
    .replace(/recall\(\) to load/g, 'cat its file to read it')
    // the memory doctor's MEMORY.md block (memory.js _MEMORY_INSTRUCTION)
    .replace(/read its page with recall\("page-<project>"\)/g, 'read its page with cat /root/sandpie/memory/page-<project>.md')
    .replace(/with recall\("<name>"\) \(\[\[name\]\] is the note sandpie\/memory\/<name>\.md\)/g, '([[name]] is /root/sandpie/memory/<name>.md)');
  if (sp && typeof sp === 'object') return Object.assign({}, sp, { content: fix(sp.content) });
  return fix(sp);
}
// The prompt in sections, each in one place (2026-11-18):
//   # How you work   base principles, your answer, progress notes, reply language
//   # The shell      what every task needs: files, project folders, look
//   # Skills         how to use and add one, then the table
//   # Plugins        what a CONNECTED plugin changes in every task (Dropbox: cloud-only files, dbxsearch)
//   # Memory         Always + Pages, then how to save a note
// Task-specific know-how is a skill, listed under # Skills: web-research, office-documents,
// html-pages, routines, sandpie-apps, scanned-documents, diagram-pid, spreadsheets
// (sandpie-server skills/), and each plugin's own skill (dropbox-sharing, gasn2cloud_api_v2,
// msgraph-mail, whatsapp), installed only while connected.
// The parts that change (the skills table, memory) come last. buildSystemPrompt makes
// base + "# Skills" + "# Memory" + "## Reply language"; this cuts those out and reorders them.
function _sectionPrompt(t, shellNotes) {
  const marks = [['skills', '\n\n# Skills'], ['memory', '\n\n# Memory'], ['reply', '\n\n## Reply language']]
    .map(([k, s]) => [k, t.indexOf(s)]).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1]);
  const part = {};
  marks.forEach(([k, i], n) => { part[k] = t.slice(i, n + 1 < marks.length ? marks[n + 1][1] : t.length).replace(/^\n+/, ''); });
  let head = (marks.length ? t.slice(0, marks[0][1]) : t).trimEnd();
  head = head.replace(/\n\n## /, '\n\n# How you work\n\n## ');
  const out = [head, LEAN_NOTES + '\n\n' + LEAN_TITLE_NOTE];
  if (part.reply) out.push(part.reply.trimEnd());
  out.push('# The shell: run_walios\nrun_walios is a Linux shell (busybox, python3, apk) where all the commands below run.', ...shellNotes);
  if (part.skills) out.push(part.skills.trimEnd());
  const plugins = _pluginsSection(); if (plugins) out.push(plugins);
  out.push(part.memory ? part.memory.trimEnd() + '\n\n' + MEMORY_HOWTO : '# Memory\n\n' + MEMORY_HOWTO);
  return out.join('\n\n');
}
const LEAN_TITLE_NOTE = 'Give every run_walios call a short "title" (3-8 words, the user\'s language): it is the progress line the user sees while you work.';
// The user sees a working round's text live, as a progress note on a timeline above its
// tool calls (lpProseEl).
const LEAN_NOTES = '## Progress notes\nWhen you start a new phase of the work, write ONE short sentence of plain text in the same message as its tool call: what you are about to do, or what you just found that changes the plan. The user sees these notes live, as the progress of the work, in the reply language. One sentence, no lists, no greetings; skip it for a call that just continues the same step. The answer itself is your final message, the one with no tool call.';
// The one harness (lean, the only mode since 2026-11-18): what every turn sends
// (buildAgentConfig, the warm-up and >>> inspect-prompt): the notes for the shell commands
// that replace the hidden tools, appended to the base prompt.
function _harnessPrompt(sp) {
  const map = (f) => { sp = (sp && typeof sp === 'object') ? Object.assign({}, sp, { content: f(String(sp.content || '')) }) : f(String(sp || '')); };
  map(t => t.replace(/libreoffice for\s+conversions/, 'soffice in run_walios for\nconversions'));
  map(t => t.replace('(ocr for scans and photos of documents,', '(tesseract in run_walios for scans and photos of documents,'));
  map(_withStoreFiles);
  // Web search and web pages, page, office/soffice and routines are skills since the A/B of
  // 2026-11-18 (web-research, html-pages, office-documents, routines on sandpie-server).
  const shell = [SHELLFS_NOTE, SHELLFOLDERS_NOTE, SHELLLOOK_SHORT];
  map(t => _sectionPrompt(t, shell));
  return sp;
}
// Every tool takes a REQUIRED// Every tool takes a REQUIRED "title" (2026-11-23): it labels the call for the user, and when
// the call's output is later folded out of context the fold note names it by this title, so the
// model can tell which output is worth reading back.
const _TITLE_PARAM = { type: 'string', description: 'A 3-8 word label of what this call does, in the user\'s language (e.g. "Building the monthly xlsx", "Descargando precios MIBGAS"). Shown to the user, and names this call if its output is later folded out of context.' };
function _withTitle(d) {
  const p = (d.function.parameters && typeof d.function.parameters === 'object') ? d.function.parameters : { type: 'object', properties: {} };
  const req = Array.isArray(p.required) ? p.required : [];
  return { ...d, function: { ...d.function, parameters: { ...p, properties: { title: (p.properties && p.properties.title) || _TITLE_PARAM, ...(p.properties || {}) }, required: req.includes('title') ? req : ['title', ...req] } } };
}
function _prepareTools(defs) {
  return (defs || []).map(d => {
    if (!d || !d.function) return d;
    // No checklist, so nothing names what a run of calls is doing. run_walios gets a short
    // "title" (Claude Code's Bash "description"): it labels the call and its group
    // (tcLabelParts) in place of the generic "Ran script".
    if (d.function.name !== 'run_walios' || !d.function.parameters) return _withTitle(d);
    const p = d.function.parameters;
    const description = String(d.function.description || '')
      .replace(/write_todos/g, 'your plan')
      .replace('and convert them with libreoffice.', 'and convert them with soffice here (soffice --headless --convert-to pdf FILE).')
      .replace('run libreoffice on it (convert_to "xlsx")', 'run soffice --convert-to xlsx on it')
      .replace(/python \(openpyxl, python-docx, python-pptx\) is the LAST resort — create, read and change them with edit_document \(real LibreOffice; it computes formulas\) and convert them with [^.]*\./,
        'change, read or fill them with the office command here (a real LibreOffice editor the user watches; spreadsheets calculate — see "Office documents" in the system prompt); generate new ones from scratch with python3 (openpyxl, python-docx, python-pptx); convert them with soffice (soffice --headless --convert-to pdf FILE).');
    return _withTitle({ ...d, function: { ...d.function, description,
      parameters: { ...p, properties: { title: { type: 'string', description: 'A 3-8 word label of what this run does, shown to the user as its progress line, in the user\'s language (e.g. "Building the monthly xlsx", "Descargando precios MIBGAS"). It also names this call if its output is later folded out of context.' }, ...p.properties } } } });
  });
}
/* ---- Frozen per-conversation config (send latency + prompt-cache stability) ----
   The slow, conversation-stable parts of a turn's config — the system prompt
   (base + skills block, which fetches /api/skills, + memory block + language rule),
   the folder run config and the session id — are built ONCE per conversation and
   reused for every later turn, byte for byte. Typing in the composer builds them
   ahead of time (prepare), so the send itself only resolves the new message.
   Nothing that happens during the conversation (a memory saved, a skill installed)
   changes them: the model already knows what it remembered, and a new skill shows
   up in new chats. Only a user setting that changes what MUST be sent rebuilds:
   model, fast mode, folder or reply language (_stableKey).
   A build from typing is PROVISIONAL: the memory block picks which project's
   memories to show in full from the message, so the first send re-derives the
   prompt from the real message (memory list cached, skills block reused — no I/O
   to speak of) and only then freezes it. A brand-new chat has no id while the user
   types; its build lives under '' and the first send adopts its skills block. */
const _stableCfgs = new Map();   // convId ('' = a chat not created yet) -> entry
function _stableKey(convId) {
  let p = null, folder = null, lang = null;
  try { const a = SandpieProviders.resolve(convId || null); if (a) p = [a.id, a.model, a.endpoint, a.proxyUrl || '']; } catch (_) {}
  try { folder = (convId && window.SandpieFolders && SandpieFolders.folderFor) ? SandpieFolders.folderFor(convId) : null; } catch (_) {}
  try { const l = _replyLocale(); lang = l && l.code; } catch (_) {}
  let lite = false; try { lite = !!(convId && _liteOn(convId)); } catch (_) {}
  // The prompt half of the key (no folder): what a new chat's '' build must match.
  // Connection, eligibility and permission changes make a different system prompt.
  // Only these small state flags are cached; account data and provider tokens are not.
  let pluginKey = '';
  try {
    if (window.SandpiePlugins && SandpiePlugins.state && SandpiePlugins.PLUGINS) {
      pluginKey = JSON.stringify(Object.keys(SandpiePlugins.PLUGINS).map(id => {
        const state = SandpiePlugins.state(id);
        const perms = (state && state.perms) || {};
        return [id, !!(state && state.available), !!(state && state.connected), !!(state && state.checked),
          !!(state && state.pending), !!(state && state.skillError), !!perms.mail, !!perms.write,
          !!perms.send, !!perms.calendar, !!perms.profile, !!perms.read];
      }));
    }
  } catch (_) { pluginKey = 'unavailable'; }
  const promptKey = JSON.stringify([p, lang, lite, pluginKey]);
  return { promptKey, key: JSON.stringify([promptKey, folder]) };
}
async function _convStartedAt(convId) {
  if (!convId) return Date.now();
  try { const m = await readConvMeta(convId); if (m && m.created) return m.created; } catch (_) {}
  return Date.now();
}
async function _buildStable(convId, promptMsgs, reuse, k, newChat) {
  const parts = {};
  // A chat created by this very send has nothing on disk yet: it starts now, and its
  // session id is minted here (saveConv stores it) — no storage lookups.
  if (newChat && convId) { const st = convStreams.get(convId); if (st && !st._sessionId) st._sessionId = newSessionId(convId); }
  const startedAt = newChat ? Date.now() : await _convStartedAt(convId);
  let sp = await buildSystemPrompt(promptMsgs, null, { convId: convId || null, startedAt, reuse, parts });
  // Secrets: the frozen prompt is redacted once, here (memory notes and skills can
  // carry a value); a later vault change must not rewrite a frozen prefix.
  if (window.SandpieSecrets && SandpieSecrets.redactForModel) {
    try { sp = (await SandpieSecrets.redactForModel([], sp, convId)).systemPrompt; }
    catch (e) { console.warn('[secrets] could not check the system prompt:', e && e.message); }
  }
  const e = { key: k.key, promptKey: k.promptKey, systemPrompt: sp, skills: parts.skills, promptParts: _promptPartSizes(parts), startedAt, at: Date.now(), provisional: true, folderCfg: null, sessionId: null };
  if (convId) {
    // A chat with nothing in it yet (the New chat button made it; the user only clicked
    // into the box) gets NO folder here: runConfig binds — and creates — its auto folder,
    // which an abandoned chat must not leave behind. Its first send binds it.
    const _stE = convStreams.get(convId);
    const empty = !(_stE && _stE.messages && _stE.messages.length);
    const [folderCfg, sessionId] = await Promise.all([
      empty ? Promise.resolve(null) : window.SandpieFolders ? SandpieFolders.runConfig(convId) : Promise.resolve({ desktop: null, folder: null, cloudFolder: null }),
      ensureSessionId(convId),
    ]);
    e.folderCfg = folderCfg; e.sessionId = sessionId;
    e.key = _stableKey(convId).key;   // runConfig may have just bound the chat's auto folder
  }
  return e;
}
// Typing: build (provisionally) what the next send needs, unless it is already there.
const _stablePrep = new Map();   // convId|'' -> in-flight prepare promise
function prepareStableConfig(convId, draft) {
  const cid = convId || '';
  if (_stablePrep.has(cid)) return _stablePrep.get(cid);
  const k = _stableKey(convId);
  const cur = _stableCfgs.get(cid);
  // Same prompt settings: nothing to prepare (a folder-only change is redone at send,
  // without touching the frozen prompt).
  if (cur && cur.promptKey === k.promptKey && (convId || Date.now() - cur.at < 5 * 60 * 1000)) return Promise.resolve(cur);
  const s = convId ? convStreams.get(convId) : null;
  const msgs = ((s && s.messages) || []).concat(draft ? [{ role: 'user', content: String(draft) }] : []);
  const p = _buildStable(convId, msgs, null, k)
    .then((e) => { _stableCfgs.set(cid, e); return e; })
    .catch((err) => { console.warn('[sandpie] config prepare failed:', err && err.message); return null; })
    .finally(() => _stablePrep.delete(cid));
  _stablePrep.set(cid, p);
  return p;
}
// Send: the frozen config, freezing it now if this is the conversation's first send
// here (or a setting in the key changed).
// Sizes (chars) of the system prompt's skills and memories blocks, for the context
// popup's breakdown; the worker takes the rest of the system prompt as its base.
function _promptPartSizes(parts) {
  return { skills: String((parts && parts.skills) || '').length, memories: String((parts && parts.memories) || '').length };
}
async function _stableConfig(convId, convMessages) {
  const cid = convId || '';
  // A build from typing is still running: use it (a new chat's runs under '').
  if (_stablePrep.has(cid)) await _stablePrep.get(cid);
  if (convId && _stablePrep.has('')) await _stablePrep.get('');
  let k = _stableKey(convId);
  const cur = _stableCfgs.get(cid);
  // Folder changed (picked, or bound by the titler): only the folder config is
  // redone; the prompt does not depend on it and stays frozen.
  if (cur && cur.promptKey === k.promptKey && cur.key !== k.key && convId) {
    cur.folderCfg = window.SandpieFolders ? await SandpieFolders.runConfig(convId) : cur.folderCfg;
    k = _stableKey(convId); cur.key = k.key;
  }
  if (cur && cur.key === k.key && !cur.provisional) return cur;
  let src = (cur && cur.promptKey === k.promptKey) ? cur : null;
  if (!src && convId) {
    const draft = _stableCfgs.get('');
    if (draft && draft.promptKey === k.promptKey && Date.now() - draft.at < 5 * 60 * 1000) { src = draft; _stableCfgs.delete(''); }
  }
  // Created by this send: only the message just sent is in it.
  const _st1 = convId ? convStreams.get(convId) : null;
  const newChat = !!(convId && convMessages.length === 1 && !cur && !(_st1 && _st1.persistedCount));
  // The warm-up already went out under this chat's reserved id: keep its session id,
  // so the real request routes to the upstream that holds the warmed prefix.
  if (newChat && src && src.reservedId === convId && src.sessionId && _st1 && !_st1._sessionId) _st1._sessionId = src.sessionId;
  let e;
  if (src && src === cur && src.sessionId) {
    // Same conversation, built from the composer: only the prompt is re-derived (real
    // message) — and the folder config, if the chat was still empty then (no folder bound).
    const parts = {};
    let sp = await buildSystemPrompt(convMessages, null, { convId: convId || null, startedAt: src.startedAt, reuse: { skills: src.skills }, parts });
    if (window.SandpieSecrets && SandpieSecrets.redactForModel) {
      try { sp = (await SandpieSecrets.redactForModel([], sp, convId)).systemPrompt; } catch (_) {}
    }
    e = Object.assign({}, src, { systemPrompt: sp, promptParts: _promptPartSizes(parts), at: Date.now() });
    if (!src.folderCfg && convId) {
      e.folderCfg = window.SandpieFolders ? await SandpieFolders.runConfig(convId) : { desktop: null, folder: null, cloudFolder: null };
      e.key = _stableKey(convId).key;
    }
  } else {
    e = await _buildStable(convId, convMessages, src ? { skills: src.skills } : null, k, newChat);
    // Tools the warm-up built for this very chat (its reserved id): reused when still valid (_toolsFor).
    if (src && src.tools && src.reservedId === convId) { e.tools = src.tools; e.toolsSig = src.toolsSig; }
  }
  e.provisional = false;
  _stableCfgs.set(cid, e);
  return e;
}
// Where a completion request for this conversation goes (warm-up), as buildAgentConfig.
// Tool definitions for this conversation, reused from the frozen-config entry while
// what they are built from is unchanged (tools.js toolDefsSig: which tools, the folder
// they are worded for, desktop/cloud availability) — normally built in the warm-up.
function _toolsFor(convId, e) {
  if (_liteOn(convId)) return [];
  let sig = null;
  try { if (typeof toolDefsSig === 'function') sig = toolDefsSig(convId); } catch (_) {}
  if (e && sig && e.tools && e.toolsSig === sig) return e.tools;
  const t = toolDefs(convId);
  if (e && sig) { e.tools = t; e.toolsSig = sig; }
  return t;
}
function _requestTarget(convId, entry) {
  const a = (typeof SandpieProviders !== 'undefined' && SandpieProviders.resolve) ? SandpieProviders.resolve(convId) : null;
  if (!a || !(a.model || '').trim() || !(a.endpoint || '').trim()) return null;
  const ep = String(a.endpoint || '').replace(/\/$/, '');
  return {
    url: new URL(api(ep + '/chat/completions', a.proxyUrl), location.href).href,
    headers: Object.assign({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + (a.apiKey || '') },
      (a.managed && window.SandpieClientId) ? { 'x-sandpie-client': window.SandpieClientId } : {}),
    model: a.model,
    // the harness filter a real turn applies (buildAgentConfig): the warm-up must warm the
    // same prefix a real request sends
    tools: _prepareTools(_toolsFor(convId, entry)),
    layout: _layoutFor(convId),
  };
}
function _layoutFor(convId) {
  try { return toolConversationLayout(convId); } catch (_) { return null; }
}
function _frozenPrompt(convId) {
  const e = _stableCfgs.get(convId || '');
  return (e && !e.provisional && e.key === _stableKey(convId).key) ? e.systemPrompt : null;
}

const _memRecallCache = new Map();   // per-message recall block (buildAgentConfig), kept so earlier turns stay identical
async function buildAgentConfig(convMessages, compaction, curTodos, convId) {
  // A turn's whole identity (save file, settings, asks) is its OWN chat: never the one on screen.
  if (!convId) throw new Error('buildAgentConfig: no conversation id');
  // The whole history goes out (no summaries since 2026-11-23): the worker folds what does not fit.
  const sendMessages = convMessages;
  // ---- Vision routing gate (yes/no only) --------------------------------
  // A model that can't see (vision:no, or a local in-browser engine) reroutes the
  // WHOLE turn to its configured vision fallback when the CURRENT message carries
  // images; text-only turns sent to it strip image_url parts from the history so
  // old image turns don't 400. An unset vision field keeps legacy behavior (can
  // see) — see SandpieProviders.providerCanSee.
  // PER-CONVERSATION provider: this conversation's own model (composer picker),
  // falling back to the catalog default when the conv has none set.
  const active = (typeof SandpieProviders !== 'undefined' && SandpieProviders.resolve)
    ? SandpieProviders.resolve(convId) : null;
  const canSee = (active && typeof SandpieProviders.providerCanSee === 'function')
    ? SandpieProviders.providerCanSee(active) : true;
  // "Current" means the message being sent NOW: the last user message, whatever
  // shape its content has. This used to search for the last user message with
  // ARRAY content, which silently skipped every plain-text follow-up (a typed
  // message is a string — SandpieImages.buildContent only returns an array when
  // something is attached). So once a conversation contained one image message it
  // stayed "current" forever: every later turn was rerouted to the vision
  // fallback, and stripImages below — the guard written for exactly this case —
  // never fired, so the image was re-resolved to base64 and resent every turn.
  const lastUser = [...sendMessages].reverse().find(m => m.role === 'user');
  const currentHasImages = !!(lastUser && Array.isArray(lastUser.content)
    && lastUser.content.some(p => p.type === 'image_url'));
  const visionFallback = (!canSee && typeof SandpieProviders.resolveVisionFallback === 'function')
    ? SandpieProviders.resolveVisionFallback(active) : null;
  // The conversation's OWN model is ALWAYS the turn's provider. When the current
  // message carries an image it cannot see, the worker asks the vision fallback
  // (config.vision.fallback, below) ONCE, with no tools, to describe the image, and
  // the description replaces the image for the whole agent loop. Routing the turn
  // itself here was the bug: one pasted screenshot moved every round of a 20-round
  // agentic turn to the fallback model (aezequiel, 2026-09-11).
  const effective = active;
  const routedViaVision = !!(!canSee && currentHasImages && visionFallback);
  const stripImages = !canSee && !currentHasImages;   // never silently drop a fresh attachment
  const resolvedMessages = [];
  // Per-message memory recall (on by default; localStorage sandpie-harness-memrecall = 0 turns it off): the notes that
  // match the user's message ride along with it, so a fact on an unopened page needs no search.
  // Computed once per message and kept (_memRecallCache), so earlier turns stay byte-identical.
  // A/B 2026-11-18 (GLM-5.3-Flash-Thinking): recall set 8/8 with 3 tool calls vs 9; hidden-note set
  // 8/8 with 16 calls, 472 s vs 23 calls, 1163 s; earlier set 9/10 both, 370 s vs 1070 s.
  const _recallOn = (() => { try { return localStorage.getItem('sandpie-harness-memrecall') !== '0'; } catch (_) { return true; } })();
  const _recallKey = (m) => convId + '\u0000' + (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => (p && p.type === 'text' && p.text) || '').join('\n') : '');
  if (_recallOn && !_liteOn(convId) && lastUser && typeof SandpieMemory !== 'undefined' && SandpieMemory.recallFor) {
    const key = _recallKey(lastUser);
    if (!_memRecallCache.has(key)) {
      let block = '', names = [];
      try {
        const hits = await SandpieMemory.recallFor(key.split('\u0000')[1]);
        names = hits.map((h) => h.name);
        if (hits.length) block = '[memory: notes that may be relevant to this message, from /root/sandpie/memory (the user does not see this)]\n'
          + hits.map((h) => '### ' + h.name + (h.project ? ' (project: ' + h.project + ')' : '') + '\n' + String(h.body || h.description || '').trim().slice(0, 700)).join('\n');
      } catch (_) {}
      _memRecallCache.set(key, { block, names });
    }
  }
  // Use grading (modules/use-grader.js): this turn starts; recall's notes count as used only if the turn uses them.
  try { if (window.SandpieUseGrader && lastUser) { const r = _recallOn ? _memRecallCache.get(_recallKey(lastUser)) : null; SandpieUseGrader.turnStart(convId, _recallKey(lastUser).split('\u0000')[1], (r && r.names) || []); } } catch (_) {}
  const _withRecall = (msg, content) => {
    const block = _recallOn ? ((_memRecallCache.get(_recallKey(msg)) || {}).block || '') : '';
    if (!block) return content;
    return typeof content === 'string' ? content + '\n\n' + block : [...content, { type: 'text', text: block }];
  };
  for (const msg of sendMessages) {
    if (msg.role === 'user' && Array.isArray(msg.content)) {
      // A load_image result from an EARLIER turn: collapse the pixels back to a
      // text note. buildAgentConfig runs once per turn, before the worker adds
      // anything, so any _loadedImage message here already had its turn — the
      // model read it then, and re-sending the base64 on every later turn costs
      // context and bandwidth for an image nobody asked about again. It can always
      // call load_image on the same path to look again (the tool description says
      // so). Not applied to lastUser: an interrupted turn resumed right after
      // load_image still needs the real pixels.
      const collapseLoaded = !!msg._loadedImage && msg !== lastUser;
      const resolvedContent = [];
      for (const part of msg.content) {
        if (part.type === 'image_url' && collapseLoaded) {
          const p = String(part.image_url.url || '').replace(/^opfs:\/\//, '');
          // Only load_image's picture IS a file load_image can open again; screenshot / page /
          // diagram pictures are renders (their path is the page or drawing they came from).
          // The wording says the picture WAS seen: "no longer attached" alone read as "never
          // arrived", and a model told the user it had never seen its own screenshots
          // (2026-11-05: every screenshot's pixels were in the request, ~2,000 tokens a page).
          const from = part.from && part.from !== 'load_image' ? part.from : '';
          const what = from ? 'the picture ' + from + ' returned' + (from === 'page' ? '' : ' for ' + p.replace(/\.preview\.jpg$/, '')) + (part.page ? ' (page ' + part.page + ')' : '') : 'image ' + p;
          // A screenshot keeps a copy of exactly what the model saw (part.saved): load_image on
          // it brings the same pixels back, cheaper than a re-render — and it is the only way
          // when the file has changed since (the original you are comparing against, say).
          const lk = true;   // no load_image/screenshot: the shell's look
          const again = part.saved ? (lk ? 'run look /root/' + part.saved.replace(/^.*?(\.work\/)/, '$1') : 'call load_image("' + part.saved + '")') + ' to see this exact picture again'
            + (from ? ', or run ' + from + ' again for a fresh render' : '')
            : from ? 'run ' + from + ' again' : (lk ? 'run look on it' : 'call load_image("' + p + '")') + ' again';
          resolvedContent.push({ type: 'text', text: '[' + what + ': you saw it in an earlier turn (it was attached then). It is not re-sent on later turns to save context, so you cannot look at it now — ' + again + ' to see it again]' });
          continue;
        }
        if (part.type === 'image_url' && stripImages) {
          // history image → not for a text-only model. If the vision pre-step described
          // it (persisted on the message as _visionCaptions), keep the description.
          const caps = Array.isArray(msg._visionCaptions) ? msg._visionCaptions : null;
          const idx = msg.content.filter(p => p.type === 'image_url').indexOf(part);
          if (caps && caps[idx]) resolvedContent.push({ type: 'text', text: '[Attached image ' + (idx + 1) + ', described by the vision model ' + (msg._visionModel || '') + ':\n' + caps[idx] + ']' });
          continue;
        }
        if (part.type === 'image_url' && part.image_url.url.startsWith('opfs://')) {
          const dataUrl = await SandpieImages.dataUrlFromPath(part.image_url.url.slice(7));
          if (dataUrl) {
            resolvedContent.push({ type: 'image_url', image_url: { url: dataUrl } });
          }
          if (part.folderPath) resolvedContent.push({ type: 'text', text: `[Attached image "${part.name || part.folderPath.split('/').pop()}" — saved in this conversation's folder as ${part.folderPath}]` });
        } else if (part.type === 'file' && part.file) {
          resolvedContent.push({ type: 'text', text: await resolveFilePart(part.file) });
        } else {
          resolvedContent.push(part);
        }
      }
      resolvedMessages.push({ ...msg, content: _withRecall(msg, resolvedContent) });
    } else if (msg.role === 'user' && typeof msg.content === 'string') {
      resolvedMessages.push(_recallOn ? { ...msg, content: _withRecall(msg, msg.content) } : msg);
    } else {
      resolvedMessages.push(msg);
    }
  }
  // Loop-guard A/B rig only (desktop/test/loop-ab.mjs): start the turn from a state where
  // the model has already repeated a call, so the run continues from inside a loop.
  if (typeof window !== 'undefined' && Array.isArray(window.__abSeed)) { resolvedMessages.push(...window.__abSeed); window.__abSeed = null; }
  // PER-CONVERSATION reasoning effort: the composer model-picker slider stores
  // 'off'|'low'|'medium'|'high' on the stream/meta; null → the app default
  // (localStorage 'sandpie-default-reasoning'). Shipped to the worker, which
  // turns it into the OpenRouter `reasoning` / `reasoning_effort` param.
  const _rsnLevel = (() => {
    try {
      const cid = convId;
      const s = cid ? convStreams.get(cid) : null;
      const lv = (s && s.reasoningLevel) || null;
      if (lv) return lv;
      return (localStorage.getItem('sandpie-default-reasoning') || '').trim() || null;
    } catch (_) { return null; }
  })();
  const _ep = effective ? String(effective.endpoint || '').replace(/\/$/, '') : '';
  const _liteCfg = _liteOn(convId);
  // The conversation's frozen parts — system prompt (already secret-redacted), folder
  // run config, session id — built once per conversation (see _stableConfig). The
  // per-turn I/O below runs in parallel with it.
  const _cid = convId;
  // The JSONL path and the title are read once per conversation and kept on the
  // stream: a file lookup mid-send can wait 100ms+ behind other storage work. A
  // stale path (the chat was archived since) is safe: the worker finds no file and
  // hands persistence back to the page.
  const _st = convStreams.get(_cid) || null;
  // A chat created by this send (only its first message, nothing on disk) lives at
  // the live path; its save creates the file there.
  if (_st && !_st._jsonlPath && convMessages.length === 1 && !_st.persistedCount) _st._jsonlPath = jsonlPath(_cid, false);
  const _jsonlP = (_st && _st._jsonlPath) ? Promise.resolve(_st._jsonlPath) : (async () => {
    try {
      const loc = await convLocation(_cid);
      // A brand-new chat may have no file yet: the user-message save running
      // concurrently creates it at the live path, and the worker appends only after
      // that save (persist-ready).
      if (!loc || !loc.format) { const np = jsonlPath(_cid, false); if (_st) _st._jsonlPath = np; return np; }
      const jp = jsonlPath(_cid, loc.archived);
      await ensureLocalConvFile(jp);   // on-demand body: fetch it so the worker appends to the full file
      if (_st) _st._jsonlPath = jp;
      return jp;
    } catch { return ''; }
  })();
  // Title for the server's transcript list (best effort): the last one read, refreshed
  // in the background for the next turn — never awaited by the send.
  const _titleP = Promise.resolve((_st && _st._title) || '');
  if (typeof convTitle === 'function') convTitle(_cid).then((t) => { if (_st && t) _st._title = t; }, () => {});
  // Secrets (modules/secrets.js): the last check before anything leaves for the model.
  // Known values and newly found ones become {{secret:NAME}} in every message,
  // including inlined attachments and history written before the vault existed
  // (per-string cached, so old history is a lookup). The stored conversation is not touched.
  const _secP = (window.SandpieSecrets && SandpieSecrets.redactForModel)
    ? SandpieSecrets.redactForModel(resolvedMessages, null, convId).then((sec) => {
        resolvedMessages.splice(0, resolvedMessages.length, ...sec.messages);
      }, (e) => console.warn('[secrets] could not check the outgoing context:', e && e.message))
    : Promise.resolve();
  const [_stable, _jsonlPath, _title] = await Promise.all([_stableConfig(_cid, convMessages), _jsonlP, _titleP, _secP]);
  const _sysPrompt = _stable.systemPrompt;
  // The conversation's folder, resolved before toolDefs: on the desktop app a workspace
  // folder may be its local Dropbox copy, and the tools are worded after it.
  const _folderCfg = _stable.folderCfg || { desktop: null, folder: null, cloudFolder: null };
  return {
    url: new URL(api(_ep + '/chat/completions', effective && effective.proxyUrl), location.href).href,
    // Managed (this server) only: a custom header to another origin would need a CORS preflight.
    headers: Object.assign({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + ((effective && effective.apiKey) || '') },
      (effective && effective.managed && window.SandpieClientId) ? { 'x-sandpie-client': window.SandpieClientId } : {}),
    localize: null,   // display-side translation layer removed; language = system-prompt directive
    // Session reply language + the model's fluent set, for the worker's
    // per-call language rules (respond guard, deliverable
    // localization gate) — needed even when localize is null.
    replyLanguage: _replyLocale(),
    fluent: _modelFluent(convId),
    // Managed (company sign-in) provider only: let the worker silently re-mint the
    // session token from the SSO cookie via /auth/token on a 401, so an expired JWT
    // never interrupts the user mid-generation. null for personal providers — a 401
    // there is a real bad-key error, not a refreshable session.
    authRefreshUrl: (effective && effective.managed) ? new URL('/auth/token', location.href).href : null,
    // Signed in at all (managed OR personal provider): the walios SANDPIE_TOKEN is minted
    // here, so skills that call this server's /api work on a personal key too.
    sandpieTokenUrl: (window.SandpieAccount && SandpieAccount.current && SandpieAccount.current()) ? new URL('/auth/token', location.href).href : null,
    _hermesMode: !!(effective && effective.type === 'hermes'),
    model: (effective && effective.model) || '',
    // Reasoning effort for this conversation ('off'|'low'|'medium'|'high'|null).
    // The worker maps it to the OpenRouter-native `reasoning` param (or
    // `reasoning_effort` for OpenAI-shape upstreams); null sends nothing.
    reasoningEffort: _rsnLevel || null,
    systemPrompt: _harnessPrompt(_sysPrompt),
    promptParts: _stable.promptParts || null,   // context popup breakdown
    messages: resolvedMessages,
    tools: _liteCfg ? [] : _prepareTools(_toolsFor(_cid, _stable)),
    layout: _liteCfg ? null : _layoutFor(_cid),
    // Eyes (localStorage sandpie-harness-eyes): written documents are rendered back to the model
    // after every tool call that changes them (worker _eyesAfter). '1' = the changed pages in
    // that tool's result; '2' = a persistent screen at the end of every request.
    // run_walios results carry a check of the memory notes the run wrote (worker _memWriteHints;
    // A/B 2026-11-18: hidden 8/8 vs 7/8, earlier set 9/10 vs 8/10). localStorage sandpie-harness-memhint = 0 turns it off.
    memHint: (() => { try { return localStorage.getItem('sandpie-harness-memhint') !== '0'; } catch (_) { return true; } })(),
    // In-turn result clearing (worker _clrStep), OFF by default: localStorage sandpie-harness-clear
    // = 1 (clear old tool results of the running turn) or 2 (same, and warn the model one round
    // before so it writes down what it needs). -trigger / -keep / -min set the numbers (tokens,
    // results, tokens); defaults are Anthropic's context-editing ones (100000 / 3) and 5000.
    clear: (() => { try {
      const v = localStorage.getItem('sandpie-harness-clear'); const mode = v === '3' ? 3 : v === '2' ? 2 : v === '1' ? 1 : 0;   // 3: no warning; every later request names what was cleared
      if (!mode) return null;
      const n = (k, d) => { const x = parseInt(localStorage.getItem('sandpie-harness-clear-' + k) || '', 10); return x > 0 ? x : d; };
      return { mode, trigger: n('trigger', 100000), keep: n('keep', 3), min: n('min', 5000) };
    } catch (_) { return null; } })(),
    eyes: (() => { try { const v = localStorage.getItem('sandpie-harness-eyes'); return v === '2' ? 2 : v === '1' ? 1 : 0; } catch (_) { return 0; } })(),
    // The user attached an image to a text-only model: the worker's vision pre-step
    // describes it via vision.fallback (below) before the loop. Marks the user bubble.
    routedViaVision: !!routedViaVision,
    // web_search primary backend: the first configured OpenRouter provider's
    // endpoint+key (active provider preferred), so the tool gets real Exa-backed
    // results even when the active model is NOT on OpenRouter. The worker calls
    // OpenRouter DIRECTLY (CORS-open, no proxy hop) with a cheap helper model —
    // override it via localStorage 'sandpie-web-search-model'. null → the worker
    // uses only the /proxy/ multi-engine scrape fallback.
    webSearch: (() => {
      try {
        const cands = [effective, active,
                       ...((typeof SandpieProviders !== 'undefined' && SandpieProviders.list) ? SandpieProviders.list() : [])].filter(Boolean);
        const or = cands.find(p => /(^https?:\/\/|\.)openrouter\.ai(\/|$)/i.test(String(p.endpoint || '').trim() + '/')
                                   && String(p.apiKey || '').trim());
        // No OpenRouter key of the user's own: use the server's search endpoint
        // (server-held key, signed-in users only; a 401 for guests makes the
        // worker fall back to the scrape tier).
        if (!or) return { server: true, url: location.origin + '/api/web-search' };
        let model = '';
        try { model = (localStorage.getItem('sandpie-web-search-model') || '').trim(); } catch (_) {}
        return {
          url: String(or.endpoint).trim().replace(/\/$/, '') + '/chat/completions',
          apiKey: String(or.apiKey).trim(),
          model: model || 'openai/gpt-4o-mini',
        };
      } catch (_) { return null; }
    })(),
    // Vision facts for the worker's tools: can the active model see, and where can
    // a caption be requested from when it can't (tool_load_image uses this).
    vision: {
      canSee: !!canSee,
      fallback: visionFallback ? {
        endpoint: visionFallback.endpoint || '', apiKey: visionFallback.apiKey || '',
        model: visionFallback.model || '', proxyUrl: visionFallback.proxyUrl || '',
      } : null,
    },
    // Only what the provider config explicitly sets — no invented default. Absent
    // means absent on the wire (OpenAI-spec default: the model's own maximum).
    maxTokens: (effective && effective.maxTokens != null) ? effective.maxTokens : null,
    temperature: (effective && effective.temperature != null) ? effective.temperature : null,
    topP: (effective && effective.topP != null) ? effective.topP : null,
    reasoningEffort: (effective && effective.reasoningEffort) || null,
    // OpenRouter upstream routing, already in wire shape ({ order, allow_fallbacks })
    // so the worker can drop it straight into the request body's `provider` field.
    providerRouting: (effective && Array.isArray(effective.providerOrder) && effective.providerOrder.length)
      ? { order: effective.providerOrder, allow_fallbacks: effective.allowFallbacks !== false }
      : null,
    reasoning: (effective && effective.reasoning) || null,
    origin: location.origin,
    conversation_file_name: convId,
    // Conversation title for the /admin/transcripts Sessions table (server
    // stores it per session; best-effort, absent on brand-new untitled convs).
    conversation_title: _title || '',
    // Worker-side JSONL persistence: the completions worker appends each
    // committed message to the conversation file itself (O(1) SyncAccessHandle
    // at EOF) as it streams — no throttled page timer to starve while hidden,
    // no giant backlog to serialize when the user stops. jsonl_path = where to
    // append; persisted_count = messages already on disk so the worker's
    // counter stays in sync with the page.
    jsonl_path: _jsonlPath,
    // Lines already on disk. When sendSingle saves the user message concurrently it
    // sets persist_gate: the worker then holds its appends until the page's
    // persist-ready message, which carries the count after that save.
    persisted_count: (convStreams.get(_cid) || {}).persistedCount || 0,
    // Stable per-conversation cache key, persisted in meta (ensureSessionId).
    // Reused across turns/refreshes/devices so OpenRouter prompt-cache holds.
    session_id: _stable.sessionId || await ensureSessionId(_cid),
    // (volatileContext removed 2026-09-02: the Recent-paths block is no longer
    // injected anywhere. The worker still adds the minute-level clock.)
    // Base URL of the local relay the `shell` tool runs commands through (run it
    // in your target env, e.g. WSL). The worker has no localStorage, so pass it in.
    // The conversation's folder (folders.js): desktop = the desktop bridge's config with
    // a folder on this PC (shell + file tools act there, ctx._desktop; null in a browser),
    // folder = a folder in the workspace the tools are held to (ctx._wsFolder).
    ..._folderCfg,
    // Desktop app: the WISP relay it runs on this PC (desktop/local-wisp.js), so walios'
    // sockets leave from this PC instead of crossing sandpie-server. null → the server's /wisp.
    wispUrl: (() => { try { const i = window.SandpieDesktop && SandpieDesktop.info(); return (i && typeof i.wisp === 'string' && /^ws:\/\/127\.0\.0\.1:\d+\/wisp\?/.test(i.wisp)) ? i.wisp : null; } catch (_) { return null; } })(),
    // The fold ladder (sandpie-worker.js): the window it folds against, and its sticky state.
    ctxWindow: (() => { try { return (typeof SandpieTokens !== 'undefined' && SandpieTokens.contextWindow(_cid)) || 0; } catch (_) { return 0; } })(),
    ladder: (_st && _st.ladder) || null,
    // Team skill names: write_skill refuses one the hub would replace.
    teamSkills: (() => { try { return (window.SandpieSharing && SandpieSharing.skills) ? SandpieSharing.skills().map((x) => x.id) : []; } catch (_) { return []; } })(),
  };
}

// Report accurate per-turn token usage to the server for the admin analytics
// panel (conversation_usage table). Best-effort + fire-and-forget: a failure
// NEVER affects the chat. Fires for EVERY provider that emits a `usage` event
// (managed or personal), attributed to the signed-in user via the same-origin
// session cookie. We do NOT send the provider apiKey as a Bearer header — for a
// personal provider that's the user's own key, which our server must never see;
// the cookie is the right credential. Anonymous (/guest) sessions have no cookie
// → the server 401s and we silently ignore it. The server derives the per-turn
// *incremental* prompt cost from these rows (LAG over turn_index), so we just
// forward the raw provider usage as reported.
// ── Report provider degeneration (client → /api/usage/degeneration) ────────
// The worker's degeneration detector tripped mid-stream (looping output) and
// aborted the attempt. Reported out-of-band so the server can reclassify the
// captured transcript turn as an error and attribute it to the upstream
// provider (see /admin → Degenerations by provider). Best-effort.
function reportDegeneration(ev) {
  try {
    if (!ev || !ev.session_id) return;
    fetch(new URL('/api/usage/degeneration', location.href).href, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: ev.session_id, model: ev.model || null,
        reason: ev.reason || null, words: ev.words || 0,
        ratio: ev.ratio != null ? ev.ratio : null,
      }),
      keepalive: true,
    }).catch(() => {});
  } catch (_) { /* analytics must never break the chat */ }
}

function reportTurnUsage(convId, usage, turnIndex, routedModel) {
  try {
    if (!convId || !usage || typeof usage.prompt_tokens !== 'number') return;
    const active = (typeof SandpieProviders !== 'undefined' && SandpieProviders.resolve) ? SandpieProviders.resolve(convId) : null;
    const details = usage.completion_tokens_details || {};
    const reasoning = details.reasoning_tokens != null ? details.reasoning_tokens
                    : (usage.reasoning_tokens != null ? usage.reasoning_tokens : undefined);
    const body = {
      conversation_id: convId,
      turn_index: turnIndex | 0,
      // The model that actually served the round (worker reports it per round —
      // a vision-routed round runs on the fallback, not the picker model).
      model: routedModel || (active && active.model) || usage.model || null,
      provider_type: active ? (active.managed ? 'managed' : (active.type || 'personal')) : null,
      usage: {
        prompt_tokens: usage.prompt_tokens || 0,
        completion_tokens: usage.completion_tokens || 0,
        total_tokens: usage.total_tokens != null ? usage.total_tokens
                      : ((usage.prompt_tokens || 0) + (usage.completion_tokens || 0)),
        reasoning_tokens: reasoning,
        cost: (typeof usage.cost === 'number' && isFinite(usage.cost)) ? usage.cost : null,
      },
    };
    fetch(new URL('/api/usage/turn', location.href).href, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => {});
  } catch (_) { /* analytics must never break the chat */ }
}

// ── Report conversation (client → /api/report/conversation) ─────────────────
// Lets any signed-in user flag the CURRENT conversation for developer review.
// The report carries the stable session_id (per-conversation cache key) plus the
// active model and an optional reason. Best-effort: a failure must never break
// the chat. False-y when the conversation/model aren't resolved yet.
async function reportConversation(reason, convId) {
  try {
    const cid = convId;   // the chat whose message the report button is on
    if (!cid) return;
    const session_id = await ensureSessionId(cid);
    if (!session_id) return;
    const active = (typeof SandpieProviders !== 'undefined' && SandpieProviders.resolve) ? SandpieProviders.resolve(cid) : null;
    const model = (active && active.model) || null;
    const res = await fetch(new URL('/api/report/conversation', location.href).href, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id, model: model || null, reason: reason || null }),
      keepalive: true,
    });
    return res.ok;
  } catch (_) { return false; }
}

// Report per-turn PROFILING to the server for the admin panel. The worker splits
// the turn's wall time into completion (waiting on the model stream), tool compute
// (per tool — run_python is the pyodide cost), and mid-turn compaction, and emits
// it as a `timing` event at turn end. Same transport contract as reportTurnUsage:
// same-origin cookie auth (never the provider key), best-effort, fire-and-forget —
// a failure NEVER touches the chat. `timing.session_id` is the stable per-conv
// cache key the transcript capture also stores, so the server joins the two.
function reportTurnTiming(convId, timing, turnIndex) {
  try {
    if (!convId || !timing || typeof timing.wall_ms !== 'number') return;
    // Stash the current session id so the always-on suspension monitor can label
    // its gaps with the conversation they happened in (best-effort — last known).
    if (timing.session_id) window.__sandpieActiveSessionId = timing.session_id;
    const active = (typeof SandpieProviders !== 'undefined' && SandpieProviders.resolve) ? SandpieProviders.resolve(convId) : null;
    const body = {
      conversation_id: convId,
      session_id: timing.session_id || null,
      turn_index: turnIndex | 0,
      model: (active && active.model) || null,
      provider_type: active ? (active.managed ? 'managed' : (active.type || 'personal')) : null,
      timing: {
        completion_ms: timing.completion_ms | 0,
        completion_calls: timing.completion_calls | 0,
        // Split of completion_ms into prefill (wait for 1st token) vs decode
        // (streaming). MUST be forwarded or the server stores 0 and the panel
        // can't split the green completion bar.
        prefill_ms: timing.prefill_ms | 0,
        decode_ms: timing.decode_ms | 0,
        compaction_ms: timing.compaction_ms | 0,
        tool_ms: timing.tool_ms | 0,
        tool_calls: timing.tool_calls | 0,
        wall_ms: timing.wall_ms | 0,
        rounds: timing.rounds | 0,
        // Suspension (throttled/frozen-tab) fields — MUST be forwarded or the
        // server stores 0. This passthrough was the reason the panel never showed
        // a suspension despite the worker heartbeat measuring them correctly.
        suspend_ms: timing.suspend_ms | 0,
        suspend_hidden_ms: timing.suspend_hidden_ms | 0,
        suspend_events: timing.suspend_events | 0,
        suspend_max_ms: timing.suspend_max_ms | 0,
        tools: timing.tools && typeof timing.tools === 'object' ? timing.tools : {},
      },
    };
    fetch(new URL('/api/usage/timing', location.href).href, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => {});
  } catch (_) { /* analytics must never break the chat */ }
}

// ── Always-on browser-suspension monitor ────────────────────────────────────
// The real problem with turn-scoped detection: a suspended tab's turn often
// dies (stream lost) and its data with it, and the data only ships at turn end.
// This runs from page load, independent of any turn: the MAIN thread's own timer
// drift IS the suspension (background throttle, Chrome tab freeze, OS sleep), and
// each gap is beaconed IMMEDIATELY so it survives a tab close. Mild background
// throttling (timers clamped to ~1/s) stays under the 2s interval and does NOT
// register — only genuine freezes/suspends produce >1s of drift. `hidden` records
// whether the tab was backgrounded at any point across the gap (on resume the tab
// is usually focused again, so document.hidden alone would miss it).
// Validate from the DevTools console (freezes the main thread ~6s):
//     { const e = Date.now() + 6000; while (Date.now() < e) {} }
(function suspensionMonitor() {
  try {
    if (typeof window === 'undefined' || window.__sandpieSuspendMon) return;
    window.__sandpieSuspendMon = true;
    const HB = 2000, FLOOR = 1000;
    let last = Date.now();
    let sawHidden = (typeof document !== 'undefined') && document.hidden;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => { if (document.hidden) sawHidden = true; });
    }
    setInterval(() => {
      const now = Date.now();
      const drift = now - last - HB;
      const hiddenDuringGap = sawHidden || (typeof document !== 'undefined' && document.hidden);
      last = now;
      sawHidden = (typeof document !== 'undefined') && document.hidden;
      if (drift <= FLOOR) return;
      try {
        const sid = (typeof window.__sandpieActiveSessionId === 'string') ? window.__sandpieActiveSessionId : null;
        fetch(new URL('/api/usage/suspend', location.href).href, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ gap_ms: Math.round(drift), hidden: !!hiddenDuringGap, session_id: sid }),
          keepalive: true,
        }).catch(() => {});
      } catch (_) {}
    }, HB);
    console.log('[sandpie] suspension monitor active (main-thread heartbeat, ' + HB + 'ms)');
  } catch (_) {}
})();

async function readAgentEvents(body, onEvent) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let lineBuf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    lineBuf += decoder.decode(value, { stream: true });
    const lines = lineBuf.split('\n');
    lineBuf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try { onEvent(JSON.parse(line)); }
      catch (e) { console.warn('[sandpie] bad event line:', line, e); }
    }
  }
}
function dispatchAgentEvent(ev, renderer, host) {
  switch (ev.type) {
    case 'round_start':   return renderer.startRound();
    case 'round_retry':   return renderer.retryRound();
    case 'delta':         return renderer.applyDelta(ev.delta);
    case 'round_end':
      try { if (window.SandpieUseGrader && !(ev.tool_calls && ev.tool_calls.length)) SandpieUseGrader.reply(renderer.convId, ev.content); } catch (_) {}
      return renderer.endRound(ev.content, ev.locale, ev.tool_calls);
    case 'message_added': {
      // Worker-side persistence: the event carries the worker's running JSONL
      // line count — keep the page's persistedCount in lockstep so the turn-end
      // saveConv finds nothing left to append. bindMessage falls back to the
      // 1.2s incremental save only when the worker couldn't persist (no count).
      const _st = convStreams.get(renderer.convId);
      if (_st && typeof ev.persistedCount === 'number') _st.persistedCount = ev.persistedCount;
      return renderer.bindMessage(ev.message, typeof ev.persistedCount === 'number');
    }
    case 'tool_started':
      try { if (window.SandpieMemoryDoctor && SandpieMemoryDoctor.noteToolCall) SandpieMemoryDoctor.noteToolCall(ev.tc); } catch (_) {}   // memory usage log
      try { if (window.SandpieUseGrader) SandpieUseGrader.toolStarted(renderer.convId, ev.tc); } catch (_) {}
      return renderer.markToolStarted(ev.tc);
    case 'tool_result':
      try { if (window.SandpieMemoryDoctor && SandpieMemoryDoctor.noteToolResult) SandpieMemoryDoctor.noteToolResult(ev.id, ev.result); } catch (_) {}
      try { if (window.SandpieUseGrader) SandpieUseGrader.toolResult(renderer.convId, ev.id, ev.result); } catch (_) {}
      return renderer.markToolDone(ev.id, ev.result, ev.shot);
    case 'agent_done': {
      try { if (window.SandpieUseGrader) SandpieUseGrader.turnDone(renderer.convId); } catch (_) {}
      // Final sync: the worker reports where it stopped appending, so the
      // turn-end saveConv never re-appends what the worker already wrote.
      const _st = convStreams.get(renderer.convId);
      if (_st && typeof ev.persistedCount === 'number') _st.persistedCount = ev.persistedCount;
      lpSettle(renderer.host);
      return;
    }
    case 'error':         return addMsg('err', 'Error: ' + (ev.message || 'unknown'), host);
    case 'info': {
      if (ev.message) {
        if (!renderer._retryNotice) renderer._retryNotice = addMsg('info', ev.message, host);
        else renderer._retryNotice.textContent = ev.message;
      } else if (renderer._retryNotice) {
        renderer._retryNotice.remove();
        renderer._retryNotice = null;
      }
      return;
    }
    case 'reminder': {
      // A harness-injected guard fired (drift nudge / stop-with-open-todos /
      // give-up). Shown so the mechanism is observable while debugging, but NOT
      // pushed into convMessages — it is never persisted or resent (addMsg only
      // touches the DOM). Prefixed so it's unmistakably a harness event.
      const _rl = { 'stop-block': 'stop guard', 'stop-anyway': 'stop guard (gave up)', 'drift': 'drift reminder', 'no-plan': 'no-plan reminder', 'grind': 'grind nudge', 'reuse': 'reuse-a-tool nudge', 'remember': 'remember nudge', 'loop-user': 'loop nudge' };
      const label = _rl[ev.kind] || 'reminder';
      // Console copy follows the same visibility flag as the transcript
      // (`>>> drift`); silent by default, re-enabled with `>>> drift on`.
      if (_reminderNotesVisible()) {
        try { console.debug('[sandpie reminder]', ev.kind, ev.meta || '', ev.text); } catch (_) {}
      }
      // Hidden by default — toggle with the `>>> drift` command. When off, the
      // guard still fires and is logged to the console; it just isn't rendered.
      if (_reminderNotesVisible()) {
        addMsg('info', '⟳ ' + label + (ev.meta && ev.meta.attempt ? ' ' + ev.meta.attempt : '') + ': ' + (ev.text || '').replace(/<\/?system-reminder>/g, '').trim(), host);
      }
      return;
    }
    case 'session_expired': {
      // Managed SSO session has lapsed for good. Redirect to login instead of
      // leaving a red 401 error in the conversation.
      window.location.href = '/auth/login';
      return;
    }
  }
}


/* -------------------------------------------------------------------------- */
/*  Extracted from sandpie-test.html inline script                           */
/* -------------------------------------------------------------------------- */
function ensureStream(id) {
  let s = convStreams.get(id);
  if (!s) {
    const host = document.createElement('div');
    host.className = 'conv-host';
    host.dataset.convId = id;
    s = {
      id, host,
      messages: [],
      abort: null,
      compaction: null,
      ladder: null,   // the fold ladder's sticky folds { folds: [key], ratio }
      timerStart: 0, timerInterval: null,
      lastUsage: null,
      generating: false,
      // JSONL persistence: how many messages are already on disk, and a flag that
      // forces a full rewrite (rewind/edit) instead of an append on the next save.
      persistedCount: 0, _forceJsonlRewrite: false,
      // The conversation's project (stable registry id, null until filed).
      projectId: null,
      // PER-CONVERSATION provider: which catalog model this conversation uses
      // (composer model picker). null → providers.js defaultProvider() applies.
      providerId: null,
      // PER-CONVERSATION reasoning effort: 'off'|'low'|'medium'|'high' (composer
      // model picker slider). null → the app default (localStorage) applies.
      reasoningLevel: null,
    };
    convStreams.set(id, s);
  }
  return s;
}

function activeStream() { return activeConvId ? (convStreams.get(activeConvId) || null) : null; }
// Render an attached-document part ({ type:'file' }) as a clickable chip in a
// message bubble. Clicking opens it in the OPFS file viewer. Images use the
// <img> path above; this is for everything else.
function buildFileChip(f) {
  const chip = document.createElement('span');
  chip.className = 'file-chip';
  const icon = document.createElement('span');
  icon.className = 'fc-icon';
  icon.textContent = (typeof SandpieImages !== 'undefined' && SandpieImages.iconFor)
    ? SandpieImages.iconFor(f.name, f.mime) : '📄';
  const nm = document.createElement('span');
  nm.className = 'fc-name';
  nm.textContent = f.name || 'file';
  const sz = document.createElement('span');
  sz.className = 'fc-size';
  sz.textContent = f.size ? (opfs.formatSize(f.size) || '') : '';
  chip.append(icon, nm, sz);
  if (f.path) {
    chip.title = 'Open ' + (f.name || 'file');
    chip.style.cursor = 'pointer';
    chip.onclick = () => { try { opfs.openFile(f.path, f.name); } catch (_) {} };
  }
  return chip;
}

// >0 while renderConversation rebuilds a whole history (see addMsg's end).
let _bulkReplay = 0;
// Chat isolation. A conversation's output exists ONLY in the host of the running
// conversation that produced it: every output call passes that chat's host (its stream's,
// created with the stream, never shared or swapped). Nothing resolves "which chat" from
// what is on screen, and nothing is dropped: a call without its chat's host is a coding
// error that throws here and is rejected beforehand by desktop/test/chat-isolation-static.mjs.
// Messages that are about no chat go to the app banner (core.js SandpieBanner), never a chat.
function addMsg(role, text = '', host = null, animate = false) {

  if (!host) throw new Error('addMsg(' + role + '): no conversation host');
  const target = host;

  let scrollHost = climbScrollEl(target);
  const visible = !!scrollHost;
  const div = document.createElement('div');
  div.className = 'msg ' + role;
  // Task Register: tool calls mount inside the current group's log; any other
  // message ends the run so the next call opens a fresh group.
  const mount = role === 'tool-call' ? tgLogFor(target) : (tgBreak(target), target);
  if (role === 'tool-call') {

    const expanded = document.createElement('span');
    expanded.className = 'tc-expanded';
    const collapsed = document.createElement('span');
    collapsed.className = 'tc-collapsed';
    div.appendChild(collapsed);
    div.appendChild(expanded);
    // Collapsed by default; click the header (tc-collapsed) to toggle.
    collapsed.addEventListener('click', (ev) => {
      ev.stopPropagation();
      div.classList.toggle('expanded');
      // lazy content (a screenshot's picture) loads on the first expand
      if (div.classList.contains('expanded')) div.dispatchEvent(new CustomEvent('tc-expand'));
    });
  } else {
    const bubble = document.createElement('span');
    bubble.className = 'bubble';
    if (Array.isArray(text)) {

      for (const part of text) {
        if (part.type === 'text' && part.text) {
          const span = document.createElement('span');
          span.textContent = part.text;
          span.style.display = 'block';
          span.style.marginBottom = '0.5rem';
          bubble.appendChild(span);
        } else if (part.type === 'image_url') {
          const img = document.createElement('img');
          const url = part.image_url.url;
          if (url.startsWith('opfs://')) {

            img.src = '';
            img.alt = '(loading image...)';
            img.style.maxWidth = '200px';
            img.style.maxHeight = '150px';
            img.style.borderRadius = '4px';
            img.style.display = 'block';
            SandpieImages.dataUrlFromPath(url.slice(7)).then(dataUrl => {
              if (dataUrl) { img.src = dataUrl; img.alt = ''; }
              else { img.alt = '(image not found)'; }
            });
          } else {
            img.src = url;
          }
          img.style.maxWidth = '200px';
          img.style.maxHeight = '150px';
          img.style.borderRadius = '4px';
          img.style.display = 'block';
          bubble.appendChild(img);
        } else if (part.type === 'file' && part.file) {
          bubble.appendChild(buildFileChip(part.file));
        }
      }
    } else {
      bubble.textContent = text;
    }
    div.appendChild(bubble);
    if (role === 'user') {
      // Floating toolbar (copy / rewind): hidden until hover (PC), tap
      // (mobile) or a text selection inside this bubble. Same .msg-actions/
      // .act-copy material as the assistant toolbar; rendered below the bubble.
      const acts = document.createElement('div');
      acts.className = 'msg-actions';
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'act-copy';
      copy.title = 'Copy selection';
      copy.setAttribute('aria-label', 'Copy selection');
      copy.innerHTML = '<svg viewBox="0 0 24 24"><path d="M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z"/></svg>';
      copy.addEventListener('click', () => {
        const sel = getSelectionTextIn(bubble);
        navigator.clipboard.writeText(sel || bubble.innerText.trim()).then(() => {
          copy.classList.add('done');
          const prev = copy.innerHTML;
          copy.innerHTML = '<svg viewBox="0 0 24 24"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>';
          setTimeout(() => { copy.innerHTML = prev; copy.classList.remove('done'); hideUserSelToolbar(acts); }, 1300);
        }).catch(() => {});
      });
      acts.appendChild(copy);
      actLabel(copy, 'Copy');
      const rewind = document.createElement('button');
      rewind.type = 'button';
      rewind.className = 'act-copy act-rewind';
      rewind.title = 'Rewind to this message';
      rewind.setAttribute('aria-label', 'Rewind to this message');
      rewind.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>';
      rewind.addEventListener('click', () => {
        hideUserSelToolbar(acts);
        rewindToUserMessage(div);
      });
      acts.appendChild(rewind);
      actLabel(rewind, 'Rewind');
      div.appendChild(acts);
      attachKebab(div);
    }
    if (role === 'assistant') {
      // Hover-reveal copy action: copy this reply as plain text.
      const acts = document.createElement('div');
      acts.className = 'msg-actions';
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'act-copy';
      copy.title = 'Copy this reply';
      copy.setAttribute('aria-label', 'Copy this reply');
      copy.innerHTML = '<svg viewBox="0 0 24 24"><path d="M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z"/></svg>';
      copy.addEventListener('click', () => {
        const bub = div.querySelector(':scope > .bubble');
        const text = (bub ? bub.innerText : div.innerText).trim();
        const NL = String.fromCharCode(10);
        const parts = text.split(NL);
        const out = [];
        for (let i = 0; i < parts.length; i++) {
          const ln = parts[i].trim();
          if (ln) { out.push(ln); continue; }
          if (out.length && out[out.length-1]) out.push('');
        }
        navigator.clipboard.writeText(out.join(NL)).then(() => {
          copy.classList.add('done');
          const prev = copy.innerHTML;
          copy.innerHTML = '<svg viewBox="0 0 24 24"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>';
          setTimeout(() => { copy.innerHTML = prev; copy.classList.remove('done'); }, 1300);
        }).catch(() => {});
      });
      acts.appendChild(copy);
      actLabel(copy, 'Copy');
      // Hover-reveal rewind action: same as typing ">>> rewind" (removes the
      // last user-assistant pair and restores the user text in the composer).
      const rewind = document.createElement('button');
      rewind.type = 'button';
      rewind.className = 'act-copy act-rewind';
      rewind.title = 'Rewind last turn';
      rewind.setAttribute('aria-label', 'Rewind last turn');
      rewind.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>';
      rewind.addEventListener('click', () => {
        if (typeof SandpieCommands === 'undefined' || !SandpieCommands.get('rewind')) return;
        SandpieCommands.dispatch('>>> rewind', { convId: _convOfEl(rewind) });   // this message's chat
      });
      acts.appendChild(rewind);
      actLabel(rewind, 'Rewind');
      // Report (thumbs-down) action: moved here from the idle-bar timer — it
      // belongs with the other per-reply actions (copy / rewind).
      const report = document.createElement('button');
      report.type = 'button';
      report.className = 'act-copy act-report-btn';
      report.title = 'Report this conversation for developer review';
      report.setAttribute('aria-label', 'Report this conversation');
      report.innerHTML = REPORT_SVG_INLINE;
      report.addEventListener('click', async () => {
        const prev = report.innerHTML;
        report.disabled = true;
        report.classList.add('done');
        const ok = await reportConversation('msg-actions', _convOfEl(report));
        report.innerHTML = ok
          ? '<svg viewBox="0 0 24 24"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>'
          : '<span style="font-size:11px">✗</span>';
        report.title = ok ? 'Reported — thank you' : 'Report failed (not signed in?)';
        setTimeout(() => { report.disabled = false; report.innerHTML = prev; report.classList.remove('done'); }, 1300);
      });
      acts.appendChild(report);
      actLabel(report, 'Report');
      // Speaker (text to speech) action: read this reply aloud. Engine and
      // voice are configured in Settings > Speech, Output (modules/tts.js).
      if (window.SandpieTTS && window.SandpieTTS.speak) {
        const ttsBtn = document.createElement('button');
        ttsBtn.type = 'button';
        ttsBtn.className = 'act-copy act-tts';
        ttsBtn.title = 'Read this reply aloud';
        ttsBtn.setAttribute('aria-label', 'Read this reply aloud');
        ttsBtn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4.03v8.05A4.5 4.5 0 0 0 16.5 12zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>';
        ttsBtn.addEventListener('click', () => {
          if (ttsBtn.classList.contains('playing')) { window.SandpieTTS.stop(); return; }
          const bub = div.querySelector(':scope > .bubble');
          const text = (bub ? bub.innerText : div.innerText).trim();
          window.SandpieTTS.speak(text, ttsBtn);
        });
        acts.appendChild(ttsBtn);
      actLabel(ttsBtn, 'Read aloud');
      }
      div.appendChild(acts);
      attachKebab(div);
    }
  }
  if (role === 'user' && animate) {
    // LIVE user bubble (Enter-to-send only — load replays pass animate=false):
    // entrance animation + (if this is the first message of a fresh conversation)
    // fade the home screen out. Probe BEFORE the bubble is appended so the
    // first-message scan doesn't count the bubble it is about to add.
    div.classList.add('msg-enter');
    _fadeHomeOnFirst(target);
  }
  if (mount !== target) { mount.appendChild(div); tgUpdate(mount.parentNode); }
  else appendContent(target, div);

  // A history replay (renderConversation) scrolls once at the end: reading scrollHeight after
  // every message forced a full layout of the growing conversation each time (quadratic:
  // a 2,199-message chat took 279 s to open, 2026-11-23).
  if (_bulkReplay) return div;
  const timer = target.querySelector(':scope > .msg-timer:not(.done)');
  if (timer) appendContent(target, timer);
  if (visible && shouldAutoScroll(scrollHost)) scrollHost.scrollTop = scrollHost.scrollHeight;
  return div;
}

function bindBubble(div, msgRef) {
  if (!div) return div;

  if (!div._listenersAttached) {
    div._listenersAttached = true;
  }
  if (msgRef) div._msg = msgRef;
  return div;
}

function tcEscape(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// Resolve a tool-call box. Accepts the element directly (preferred — the live
// renderer already holds it, so rendering can't be lost to a tcId/dataset
// mismatch) OR a tcId string (used by history replay), matched against
// data-tc-id within scope.
function _toolBoxEl(ref, scopeEl) {
  if (ref && ref.nodeType === 1) return ref;
  const root = scopeEl || document;
  let found = null;
  for (const div of root.querySelectorAll('.msg.tool-call')) {
    // Last match wins: a round persisted twice (concurrent-append race) yields
    // duplicate tool_call ids, and each result must attach to ITS OWN box — the
    // first match left the later duplicate box EMPTY.
    if (div.dataset.tcId === ref) found = div;
  }
  return found;
}

function appendToolResult(tcId, result, scopeEl) {
  const toolCallDiv = _toolBoxEl(tcId, scopeEl);
  if (!toolCallDiv) return;
  const expanded = toolCallDiv.querySelector('.tc-expanded');
  if (!expanded) return;
  let box = expanded.querySelector('.tool-box');
  if (!box) {
    box = document.createElement('div');
    box.className = 'tool-box';
    expanded.innerHTML = '';
    expanded.appendChild(box);
  }

  const existingSep = box.querySelector('.tool-sep');
  const existingResult = box.querySelector('.tool-result');
  if (existingSep) existingSep.remove();
  if (existingResult) existingResult.remove();

  const sep = document.createElement('div');
  sep.className = 'tool-sep';
  const resultDiv = document.createElement('div');
  resultDiv.className = 'tool-result';
  resultDiv.textContent = result;
  box.appendChild(sep);
  box.appendChild(resultDiv);
}

// Render the write_todos checklist inside its tool-call box, in place of a text
// result. Each write_todos call gets its own card attached to that call, so the
// history reads as a running log of the plan; replay rebuilds each from the tool
// message content.
/* == Reply-language resolution ================================================
   The Reply language is the SOLE authority for the language sandpie replies in and
   delivers files in. It comes from the Account-picker selector (SandpieLanguage: an
   explicit choice, or the browser/OS language auto-selected once on first run, then
   editable). NOTHING is auto-detected from message content - a message that merely
   mentions another language must NEVER change it. The only per-deliverable override is
   an explicit 'language' argument on a respond / show_artifact call, applied at delivery.
   ---------------------------------------------------------------------------------- */
// Languages the ACTIVE model generates reliably (models.json `fluent`, carried
// onto the managed provider def by account.js). null = unknown (personal
// providers, old servers) — treated as English-only, the historically safe
// default: everything non-English gets localized.
function _modelFluent(convId) {
  try {
    // The SENDING conversation's model (each conversation has its own), not the focused one's.
    const p = (typeof SandpieProviders !== 'undefined' && SandpieProviders.resolve) ? SandpieProviders.resolve(convId || null) : null;
    if (!p || !Array.isArray(p.fluent) || !p.fluent.length) return null;
    return p.fluent.map(c => String(c).split(/[-_]/)[0].toLowerCase());
  } catch (_) { return null; }
}
function _replyLocale() {
  try {
    if (typeof window === 'undefined') return { code: 'en', name: 'English' };
    const SL = window.SandpieLanguage;
    const eff = (SL && SL.effective && SL.effective()) || 'en';
    const code = String(eff).split(/[-_]/)[0] || 'en';
    const nm = (SL && SL.name && SL.name(code)) || (code === 'en' ? 'English' : code);
    return { code: code, name: nm };
  } catch (_) { return { code: 'en', name: 'English' }; }
}
function renderTodos(tcId, todos, scopeEl) {
  const toolCallDiv = _toolBoxEl(tcId, scopeEl);
  if (!toolCallDiv) return;
  const expanded = toolCallDiv.querySelector('.tc-expanded');
  if (!expanded) return;
  let box = expanded.querySelector('.tool-box');
  if (!box) {
    box = document.createElement('div');
    box.className = 'tool-box';
    expanded.innerHTML = '';
    expanded.appendChild(box);
  }
  const existingSep = box.querySelector('.tool-sep');
  const existingResult = box.querySelector('.tool-result');
  const existingTodos = box.querySelector('.tool-todos');
  if (existingSep) existingSep.remove();
  if (existingResult) existingResult.remove();
  if (existingTodos) existingTodos.remove();

  const sep = document.createElement('div');
  sep.className = 'tool-sep';
  const list = buildTodosView(todos || []);
  box.appendChild(sep);
  box.appendChild(list);

  // Live timer badge: show current checklist progress in the active timer.
  const ip = (todos || []).findIndex(t => t && t.status === 'in_progress');
  const liveTimer = (scopeEl || document).querySelector('.msg-timer:not(.done)');
  if (liveTimer && todos && todos.length) {
    const badge = liveTimer.querySelector('.mt-todos');
    if (badge) {
      const cur = (todos || []).filter(t => t && t.status === 'completed').length;   // completed only — match the checklist card
      badge.textContent = cur + '/' + todos.length;
      badge.title = (todos[ip] && todos[ip].content) || 'Checklist';
      badge.onclick = () => {
        toggleCmdPanelForEl(badge, buildTodosView(todos), 'Checklist');
      };
    }
  }
  // An already-open checklist panel tracks the update instead of going stale.
  refreshOpenChecklistPanel(todos, scopeEl);
}

// Build a checklist DOM element from a todos array.
// Render the ask question card inside a tool-call box, in place of a text result.
// Render the ask question card as a STANDALONE element in the conversation.
// It is NOT injected into a tool-call box: the worker events that create the
// box flow through an async NDJSON stream (workerAgentStream), while the
// forward-to-page asks-question is processed synchronously — so the box may
// not exist yet, and a last-box fallback can target the wrong (write_todos)
// box. A standalone card is deterministic and matches the conversational
// direction: the empty 'ask' tool-box header stays, and the card sits below it.
function renderQuestions(tcId, questions, reply, convId) {
  // Render into the GENERATING conversation's host — the stream that produced
  // the ask tool call — not the currently-active conversation. The user may
  // have switched panels/conversations while the question was pending.
  const stream = convId && convStreams.get(convId);
  const host = stream && stream.host;
  if (!host) return null;   // its chat no longer exists: the caller answers the tool with an error
  // A pending ask restored after reload comes straight from the stored tool call,
  // not through tool_ask: normalize here too (object options → "[object Object]").
  const qs = (self.SandpieAsk ? self.SandpieAsk.normalize(questions).questions : questions) || [];
  const card = buildQuestionsView(qs, (answers) => {
    try { reply('answers:' + JSON.stringify(answers)); } catch (_) {}
  });
  if (tcId) card.dataset.askTcId = tcId;
  host.appendChild(card);
  return card;
}

// Human-readable summary of answered questions — rendered into the ask
// tool-call box in place of the raw 'answers:[...]' JSON (the model still
// receives the JSON, the user sees the Q → A pairs).
function buildAnswersSummary(answers) {
  const wrap = document.createElement('div');
  wrap.className = 'ask-answered';
  for (const a of (answers || [])) {
    // One question row, then its answer on its own row — no arrow.
    const q = document.createElement('div');
    q.className = 'ask-answered-q';
    q.textContent = a.question || '';
    const ans = document.createElement('div');
    ans.className = 'ask-answered-a';
    ans.textContent = a.answer || '';
    wrap.append(q, ans);
  }
  return wrap;
}

function renderAnswers(tcIdOrEl, answers, scopeEl) {
  const toolCallDiv = (tcIdOrEl && tcIdOrEl.nodeType === 1) ? tcIdOrEl : _toolBoxEl(tcIdOrEl, scopeEl);
  if (!toolCallDiv) return;
  const expanded = toolCallDiv.querySelector('.tc-expanded');
  if (!expanded) return;
  let box = expanded.querySelector('.tool-box');
  if (!box) {
    box = document.createElement('div');
    box.className = 'tool-box';
    expanded.innerHTML = '';
    expanded.appendChild(box);
  }
  const existingSep = box.querySelector('.tool-sep');
  const existingResult = box.querySelector('.tool-result');
  const existingAnswers = box.querySelector('.ask-answered');
  if (existingSep) existingSep.remove();
  if (existingResult) existingResult.remove();
  if (existingAnswers) existingAnswers.remove();
  const sep = document.createElement('div');
  sep.className = 'tool-sep';
  box.appendChild(sep);
  box.appendChild(buildAnswersSummary(answers));
}

// Build a multiple-choice question card DOM element from a questions array.
// Mockup B (revised): conversational bubble, one question at a time (wizard),
// full-width chips, 'Otro:' free text ALWAYS available (the model cannot gate
// it), question text in the header, no 'recomendado' line, no 'Usar
// recomendados' button. onAnswer receives the collected answers array.
function buildQuestionsView(questions, onAnswer) {
  const wrap = document.createElement('div');
  wrap.className = 'ask-card';
  const qs = questions || [];
  const state = { questions: qs, current: 0, answers: qs.map(() => null), onAnswer: onAnswer || null };
  wrap._askState = state;

  // --- Header: [? icon] [question text] [1/N] ---
  const head = document.createElement('div');
  head.className = 'ask-card-head';
  const qIcon = document.createElement('span');
  qIcon.className = 'ask-q-icon';
  qIcon.textContent = '?';
  const qTitle = document.createElement('span');
  qTitle.className = 'ask-q-title';
  const qCount = document.createElement('span');
  qCount.className = 'ask-qcount';
  head.append(qIcon, qTitle, qCount);
  wrap.appendChild(head);

  // --- Body (chips + free text) ---
  const body = document.createElement('div');
  body.className = 'ask-body';
  wrap.appendChild(body);

  // --- Navigation dots (only appended when there are 2+ questions) ---
  const dots = document.createElement('div');
  dots.className = 'ask-dots';
  if (qs.length > 1) wrap.appendChild(dots);

  // --- Actions: Atrás + Siguiente/Responder ---
  const actions = document.createElement('div');
  actions.className = 'ask-actions';
  const backBtn = document.createElement('button');
  backBtn.className = 'ask-btn';
  backBtn.textContent = '\u2190';
  const nextBtn = document.createElement('button');
  nextBtn.className = 'ask-btn primary';
  actions.append(backBtn, nextBtn);
  wrap.appendChild(actions);

  function renderQuestion() {
    const i = state.current;
    const q = qs[i];
    if (!q) { body.innerHTML = ''; return; }
    qTitle.textContent = q.question || '';
    qCount.textContent = (i + 1) + '/' + qs.length;

    // Dots — only when there are 2+ questions (a single question needs no progress dots)
    dots.innerHTML = '';
    if (qs.length > 1) {
      for (let j = 0; j < qs.length; j++) {
        const dot = document.createElement('span');
        dot.className = 'ask-dot' + (j === i ? ' active' : '') + (state.answers[j] ? ' done' : '');
        dots.appendChild(dot);
      }
    }

    // Chips (full-width rows; recommended dashed + 'rec', default pre-selected)
    let html = '<div class="ask-q">';
    html += '<div class="ask-chips">';
    const prev = state.answers[i] ? state.answers[i].answer : null;
    for (const opt of (q.options || [])) {
      const sel = opt === (prev || q.default) ? ' selected' : '';
      const rec = opt === q.default && q.options.length > 2 ? ' data-rec="1"' : '';
      html += '<div class="ask-chip' + sel + '"' + rec + ' data-value="' + tcEscape(opt) + '">';
      html += '<span class="chip-radio">' + (sel ? '\u25cf' : '\u25cb') + '</span>';
      html += '<span class="chip-label">' + tcEscape(opt) + '</span>';
      if (rec) html += '<span class="chip-rec">rec</span>';
      html += '</div>';
    }
    html += '</div>';
    // Free text ALWAYS available (never disabled); 'Otro:' lives in the placeholder
    const prevFree = (state.answers[i] && state.answers[i]._freeText) ? state.answers[i]._freeText : '';
    // language-agnostic placeholder: just an ellipsis, no words
    html += '<textarea class="ask-free-input" rows="1" wrap="soft" placeholder="\u2026">' + tcEscape(prevFree) + '</textarea>';
    html += '</div>';
    body.innerHTML = html;

    // Wire chips
    body.querySelectorAll('.ask-chip').forEach(chip => {
      chip.onclick = () => {
        body.querySelectorAll('.ask-chip').forEach(c => {
          c.classList.remove('selected');
          const r = c.querySelector('.chip-radio'); if (r) r.textContent = '\u25cb';
        });
        chip.classList.add('selected');
        const r = chip.querySelector('.chip-radio'); if (r) r.textContent = '\u25cf';
        // Free text and chips are mutually exclusive: picking a chip clears the text
        const fi = body.querySelector('.ask-free-input');
        if (fi) { fi.value = ''; fi.classList.remove('selected'); }
        saveAnswer(i);
      };
    });

    // Wire textarea: auto-grow vertically + keep the answer in sync
    const freeInput = body.querySelector('.ask-free-input');
    if (freeInput) {
      const grow = () => {
        freeInput.style.height = 'auto';
        freeInput.style.height = (freeInput.scrollHeight + 2) + 'px';
      };
      if (prevFree) freeInput.classList.add('selected');
      grow();
      freeInput.addEventListener('input', () => {
        // Typing selects the free-text option: deselect chips, highlight the input
        body.querySelectorAll('.ask-chip').forEach(c => {
          c.classList.remove('selected');
          const r = c.querySelector('.chip-radio'); if (r) r.textContent = '\u25cb';
        });
        freeInput.classList.toggle('selected', !!freeInput.value.trim());
        saveAnswer(i); grow();
      });

      // Enter submits the current answer (Shift+Enter = newline). Mirrors the
      // next/check button: on the last question this responds and closes the card.
      freeInput.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter' || ev.shiftKey) return;
        ev.preventDefault();
        saveAnswer(i);
        if (isLast) returnAnswers();
        else { state.current++; renderQuestion(); }
      });
    }

    // Buttons
    const isLast = i === qs.length - 1;
    nextBtn.textContent = isLast ? '\u2713' : '\u2192';   // ✓ respond / → next — language-agnostic
    backBtn.style.display = i === 0 ? 'none' : '';
    nextBtn.onclick = () => {
      saveAnswer(i);
      if (isLast) returnAnswers();
      else { state.current++; renderQuestion(); }
    };
    backBtn.onclick = () => { saveAnswer(i); state.current--; renderQuestion(); };
    wrap.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function saveAnswer(i) {
    const q = qs[i];
    if (!q) return;
    const qBlock = body.querySelector('.ask-q');
    const selected = qBlock ? qBlock.querySelector('.ask-chip.selected') : null;
    const freeInput = qBlock ? qBlock.querySelector('.ask-free-input') : null;
    let answer = q.default || (q.options && q.options[0]) || '';
    let _freeText = '';
    if (freeInput && freeInput.value.trim()) {
      answer = freeInput.value.trim();
      _freeText = freeInput.value.trim();
    } else if (selected) {
      answer = selected.dataset.value || (selected.querySelector('.chip-label') && selected.querySelector('.chip-label').textContent.trim()) || answer;
    }
    state.answers[i] = { question: q.question, answer, _freeText };
  }

  function returnAnswers() {
    saveAnswer(state.current);
    const answers = state.answers.filter(Boolean).map(a => ({ question: a.question, answer: a.answer }));
    wrap._answers = answers;
    // Click = disappear, unconditionally: the card is removed before any worker
    // round-trip (the summary still renders into the tool-call box afterwards).
    wrap.remove();
    if (state.onAnswer) state.onAnswer(answers);
  }

  renderQuestion();
  return wrap;
}

function buildTodosView(todos) {
  const wrap = document.createElement('div');
  wrap.className = 'tool-todos';
  const head = document.createElement('div');
  head.className = 'tool-todos-head';
  const live = (todos || []).filter(t => t && t.status !== 'deleted' && t.status !== 'withdrawn');
  const done = live.filter(t => t.status === 'completed').length;
  head.textContent = 'Checklist \u00b7 ' + done + '/' + live.length + ' done';
  wrap.appendChild(head);
  for (const t of (todos || [])) {
    const st = (t && t.status) || 'pending';
    if (st === 'deleted' || st === 'withdrawn') continue;   // dropped from the flat view
    const row = document.createElement('div');
    row.className = 'tool-todo tool-todo-' + (st === 'blocked' ? 'wait' : st);
    const mark = document.createElement('span');
    mark.className = 'tool-todo-mark';
    mark.textContent = st === 'completed' ? '\u2713' : st === 'in_progress' ? '\u25b8' : st === 'blocked' ? '\u23f8' : '\u25cb';
    const txt = document.createElement('span');
    txt.className = 'tool-todo-text';
    const label = (t && (st === 'in_progress' && t.activeForm ? t.activeForm : t.content)) || '';
    txt.textContent = label + (st === 'blocked' && t && t.reason ? ' \u2014 ' + t.reason : '');
    row.append(mark, txt);
    // Dependency indicator: tasks still waiting on an open blocker.
    if (t && Array.isArray(t.blockedBy) && t.blockedBy.length) {
      const openBlk = t.blockedBy.filter(id => {
        const b = (todos || []).find(x => x && String(x.id) === String(id));
        return b && (b.status === 'pending' || b.status === 'in_progress' || b.status === 'blocked');
      });
      if (openBlk.length) {
        const bb = document.createElement('span');
        bb.className = 'tool-todo-blocked';
        bb.textContent = '\u26d3 ' + openBlk.join(', ');
        bb.title = 'Blocked by task(s) ' + openBlk.join(', ');
        row.appendChild(bb);
      }
    }
    // Claims get a badge (CLAIM → CONFIRMED/REFUTED); ANY task closed with
    // cited evidence shows the [rN] ids it cited.
    if (t && t.kind === 'claim') {
      const badge = document.createElement('span');
      badge.className = 'tool-todo-claim-badge' + (t.verdict ? ' claim-' + t.verdict : '');
      badge.textContent = t.verdict ? t.verdict.toUpperCase() : 'CLAIM';
      row.appendChild(badge);
    }
    // Auto-adversary outcome. Completed items carry auditNote (pass/override/
    // skip/unavailable); open items carry auditFails when a close attempt was
    // rejected by the audit. Click a badge to read the full audit transcript
    // (t.auditLog, kept by the worker — last 4 entries incl. rejections).
    const _auditBadge = (cls, label, title) => {
      const a = document.createElement('span');
      a.className = 'tool-todo-audit-badge' + (cls ? ' ' + cls : '');
      a.textContent = label;
      a.title = title;
      const log = Array.isArray(t.auditLog) && t.auditLog.length ? t.auditLog : (t.auditNote ? [t.auditNote] : null);
      if (log && typeof SandpieCommandView !== 'undefined') {
        a.classList.add('audit-clickable');
        a.onclick = (e) => {
          e.stopPropagation();
          const pre = document.createElement('pre');
          pre.className = 'tool-todo-audit-log';
          pre.textContent = log.join('\n\n' + '─'.repeat(40) + '\n\n');
          SandpieCommandView.show(pre, 'Adversary audit — ' + ((t.content || '').slice(0, 60) || t.id));
        };
      }
      row.appendChild(a);
    };
    if (t && t.auditNote) {
      const pass = /^auto-audit: supported/.test(t.auditNote);
      const over = t.auditNote.includes('OVERRIDDEN');
      _auditBadge(pass ? 'audit-pass' : over ? 'audit-override' : '', pass ? 'AUDIT ✓' : over ? 'AUDIT !' : 'AUDIT ·', t.auditNote);
    } else if (t && t.auditFails && t.status !== 'completed' && t.status !== 'withdrawn') {
      _auditBadge('audit-fail', 'AUDIT ×' + t.auditFails, 'Close attempt(s) rejected by the automatic adversarial audit — click for the full audit');
    }
    if (t && Array.isArray(t.evidence) && t.evidence.length) {
      const ev = document.createElement('span');
      ev.className = 'tool-todo-evidence';
      ev.textContent = t.evidence.join(' ');
      ev.title = 'Evidence: tool results cited to close this task';
      row.appendChild(ev);
    }
    wrap.appendChild(row);
  }
  return wrap;
}

// Render a loaded image (load_image tool) inline inside its tool-call box, in
// place of a text result. The thumbnail is resolved from OPFS page-side.
// A screenshot's saved picture (.work/<chat>/screenshots/…, by its key: a workspace path or a
// located pc:/cloud: key), under the result text in the screenshot's box. Nothing is read
// until the box is expanded: a long chat holds many screenshots.
function appendToolResultShot(tcId, key, scopeEl) {
  // A multi-page PDF screenshot saves one picture per page: key is then an array.
  if (Array.isArray(key)) { for (const k of key) appendToolResultShot(tcId, k, scopeEl); return; }
  const toolCallDiv = _toolBoxEl(tcId, scopeEl);
  const box = toolCallDiv && toolCallDiv.querySelector('.tc-expanded .tool-box');
  if (!box || [...box.querySelectorAll('.tool-result-shot')].some((s) => s.dataset.key === String(key))) return;
  const slot = document.createElement('div');
  slot.className = 'tool-result-shot';
  slot.dataset.key = key;
  box.appendChild(slot);
  let started = false;
  const load = async () => {
    if (started) return; started = true;
    const name = String(key).split(/[\\/]/).pop();
    try {
      const bytes = await opfs.readBytesHydrating(key);
      const url = URL.createObjectURL(new Blob([bytes], { type: /\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg' }));
      const img = document.createElement('img');
      img.className = 'tool-image'; img.alt = name; img.title = name + ' (click to open)';
      img.src = url;
      img.addEventListener('click', (ev) => { ev.stopPropagation(); opfs.openInNewTab(key).catch(() => {}); });
      slot.appendChild(img);
    } catch (_) {
      slot.textContent = '(screenshot file not available: ' + name + ')';
    }
  };
  if (toolCallDiv.classList.contains('expanded')) load();
  else toolCallDiv.addEventListener('tc-expand', load, { once: true });
}

function appendToolResultImage(tcId, path, scopeEl) {
  const toolCallDiv = _toolBoxEl(tcId, scopeEl);
  if (!toolCallDiv) return;
  const expanded = toolCallDiv.querySelector('.tc-expanded');
  if (!expanded) return;
  let box = expanded.querySelector('.tool-box');
  if (!box) {
    box = document.createElement('div');
    box.className = 'tool-box';
    expanded.innerHTML = '';
    expanded.appendChild(box);
  }
  const existingSep = box.querySelector('.tool-sep');
  const existingResult = box.querySelector('.tool-result');
  if (existingSep) existingSep.remove();
  if (existingResult) existingResult.remove();

  const sep = document.createElement('div');
  sep.className = 'tool-sep';
  const resultDiv = document.createElement('div');
  resultDiv.className = 'tool-result tool-result-image';
  const img = document.createElement('img');
  img.alt = path;
  img.className = 'tool-image';
  SandpieImages.dataUrlFromPath(path).then(dataUrl => {
    if (dataUrl) img.src = dataUrl;
    else resultDiv.textContent = '(image not found: ' + path + ')';
  });
  resultDiv.appendChild(img);
  box.appendChild(sep);
  box.appendChild(resultDiv);
}

// Friendly display labels for tool-call boxes. Maps the raw API tool name to
// the words the USER sees — a verb phrase ("doing" while running, "done" after),
// optionally suffixed with a target pulled from the call's args (the file's
// basename for `path`, or the value of `name`). The raw tool name is still kept
// on div.dataset.fname and surfaced as a hover title, so power users lose nothing.
// Unknown tools fall back to the raw name (never blank).
const TC_LABELS = {
  run_python:        { doing: 'Running code',        done: 'Ran code' },
  pyodide:           { doing: 'Running code',        done: 'Ran code' },   // former wire name of run_python
  run_walios:        { doing: 'Running a script',    done: 'Ran script' },  // shell script in the in-browser Linux
  run_vm:            { doing: 'Running in the VM',   done: 'Ran in the VM' },  // shell script in the x86 Linux VM (modules/vm.js)
  walios:            { doing: 'Running a script',    done: 'Ran script' },  // former name of run_walios
  write_file:        { doing: 'Creating',            done: 'Created',        target: 'path' },
  edit_file:         { doing: 'Editing',             done: 'Edited',         target: 'path' },
  read_file:         { doing: 'Reading',             done: 'Read',           target: 'path' },
  list_files:        { doing: 'Browsing files',      done: 'Listed files' },
  search:            { doing: 'Searching files',     done: 'Searched files' },
  show_artifact:     { doing: 'Opening preview',     done: 'Showed',         target: 'path' },
  screenshot:        { doing: 'Taking a screenshot', done: 'Screenshot',     target: 'path' },
  html_console:      { doing: 'Checking the page',   done: 'Checked console' },
  subagent:          { doing: 'Supervisor checking', done: 'Supervisor' },
  page:              { doing: 'Testing the page',    done: 'Tested the page' },
  load_image:        { doing: 'Looking at',          done: 'Viewed',         target: 'path' },
  load_skill:        { doing: 'Loading skill',       done: 'Loaded skill',   target: 'name' },
  write_routine:     { doing: 'Saving routine',      done: 'Saved routine',  target: 'name' },
  copy_to_workspace: { doing: 'Importing file',      done: 'Imported file' },
  share:             { doing: 'Sharing',             done: 'Shared',         target: 'path' },
  shell:             { doing: 'Running a command',   done: 'Ran command' },
  remember:          { doing: 'Saving to memory',    done: 'Saved to memory' },
  recall:            { doing: 'Recalling',           done: 'Recalled' },
  write_todos:       { doing: 'Planning',            done: 'Planned' },
  ask:               { doing: 'Asking you',          done: 'Asked you' },
  web_search:        { doing: 'Searching the web',   done: 'Searched the web', target: 'query' },
  read_url:          { doing: 'Reading a page',      done: 'Read the page',  target: 'url' },
  delete_file:       { doing: 'Deleting',            done: 'Deleted',        target: 'path' },
  scratch:           { doing: 'Taking notes',        done: 'Noted' },
  write_skill:       { doing: 'Writing a skill',     done: 'Wrote skill',    target: 'name' },
};
// Localized verbs, keyed by base language code, mapping the canonical English
// phrase (from TC_LABELS) → its translation. The tool-call label sits inline in
// the message stream next to the model's own reply, so it should follow the
// conversation language (SandpieLanguage), not stay English like the static
// chrome. English is the fallback: any phrase or language not listed here shows
// the canonical English. Adding a language = one object of the phrases.
const TC_I18N = {
  es: {
    'Running code': 'Ejecutando código',      'Ran code': 'Código ejecutado',
    'Creating': 'Creando',                     'Created': 'Creado',
    'Editing': 'Editando',                     'Edited': 'Editado',
    'Reading': 'Leyendo',                      'Read': 'Leído',
    'Browsing files': 'Explorando archivos',   'Listed files': 'Archivos listados',
    'Searching files': 'Buscando en archivos', 'Searched files': 'Búsqueda completada',
    'Opening preview': 'Abriendo vista previa','Showed': 'Mostrado',
    'Taking a screenshot': 'Capturando pantalla', 'Screenshot': 'Captura',
    'Checking the page': 'Revisando la página','Checked console': 'Consola revisada',
    'Testing the page': 'Probando la página', 'Tested the page': 'Página probada',
    'Looking at': 'Viendo',                    'Viewed': 'Visto',
    'Loading skill': 'Cargando habilidad',     'Loaded skill': 'Habilidad cargada',
    'Importing file': 'Importando archivo',    'Imported file': 'Archivo importado',
    'Sharing': 'Compartiendo',                 'Shared': 'Compartido',
    'Asking a helper': 'Consultando a un ayudante', 'Helper done': 'Ayudante listo',
    'Running a command': 'Ejecutando un comando', 'Ran command': 'Comando ejecutado',
    'Running a script': 'Ejecutando un script',   'Ran script': 'Script ejecutado',
    'Saving to memory': 'Guardando en memoria','Saved to memory': 'Guardado en memoria',
    'Recalling': 'Recuperando',                'Recalled': 'Recuperado',
    'Planning': 'Planificando',                'Planned': 'Planificado',
    'Asking you': 'Preguntándote',             'Asked you': 'Te preguntó',
    'Searching the web': 'Buscando en la web', 'Searched the web': 'Búsqueda web completada',
    'Reading a page': 'Leyendo una página',    'Read the page': 'Página leída',
    'Deleting': 'Eliminando',                  'Deleted': 'Eliminado',
    'Taking notes': 'Tomando notas',           'Noted': 'Anotado',
    'Checking the history': 'Revisando el historial', 'Checked the history': 'Historial revisado',
    'Writing a skill': 'Escribiendo una habilidad', 'Wrote skill': 'Habilidad escrita',
    'Saving routine': 'Guardando la rutina',     'Saved routine': 'Rutina guardada',
  },
  ca: {
    'Running code': 'Executant codi',          'Ran code': 'Codi executat',
    'Creating': 'Creant',                      'Created': 'Creat',
    'Editing': 'Editant',                      'Edited': 'Editat',
    'Reading': 'Llegint',                      'Read': 'Llegit',
    'Browsing files': 'Explorant fitxers',     'Listed files': 'Fitxers llistats',
    'Searching files': 'Cercant als fitxers',  'Searched files': 'Cerca completada',
    'Opening preview': 'Obrint vista prèvia',  'Showed': 'Mostrat',
    'Taking a screenshot': 'Capturant pantalla', 'Screenshot': 'Captura',
    'Checking the page': 'Revisant la pàgina', 'Checked console': 'Consola revisada',
    'Testing the page': 'Provant la pàgina', 'Tested the page': 'Pàgina provada',
    'Looking at': 'Veient',                    'Viewed': 'Vist',
    'Loading skill': 'Carregant habilitat',    'Loaded skill': 'Habilitat carregada',
    'Importing file': 'Important fitxer',      'Imported file': 'Fitxer importat',
    'Sharing': 'Compartint',                   'Shared': 'Compartit',
    'Asking a helper': 'Consultant un ajudant','Helper done': 'Ajudant llest',
    'Running a command': 'Executant una ordre','Ran command': 'Ordre executada',
    'Running a script': 'Executant un script',  'Ran script': 'Script executat',
    'Saving to memory': 'Desant a la memòria', 'Saved to memory': 'Desat a la memòria',
    'Recalling': 'Recuperant',                 'Recalled': 'Recuperat',
    'Planning': 'Planificant',                 'Planned': 'Planificat',
    'Asking you': 'Preguntant-te',             'Asked you': "T'ha preguntat",
    'Searching the web': 'Cercant al web',     'Searched the web': 'Cerca web completada',
    'Reading a page': 'Llegint una pàgina',    'Read the page': 'Pàgina llegida',
    'Deleting': 'Eliminant',                   'Deleted': 'Eliminat',
    'Taking notes': 'Prenent notes',           'Noted': 'Anotat',
    'Checking the history': "Revisant l'historial", 'Checked the history': 'Historial revisat',
    'Writing a skill': 'Escrivint una habilitat', 'Wrote skill': 'Habilitat escrita',
    'Saving routine': 'Desant la rutina',        'Saved routine': 'Rutina desada',
  },
};
// Base language code the conversation is in (e.g. 'es' from 'es'/'es-419').
// Falls back to 'en' whenever the language module is unavailable.
function tcLang() {
  try {
    const code = window.SandpieLanguage && SandpieLanguage.effective && SandpieLanguage.effective();
    return String(code || 'en').split(/[-_]/)[0];
  } catch (_) { return 'en'; }
}
function tcBasename(p) {
  const s = String(p || '').replace(/\/+$/, '');
  const i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}
// → { verb, target } — verb is shown plain, target (if any) bolded after it.
// The verb is localized to the conversation language; English is the fallback.
function tcLabelParts(fname, phase, args) {
  const spec = TC_LABELS[fname];
  if (!spec) return { verb: fname || 'tool', target: '' };
  const en = phase === 'done' ? spec.done : spec.doing;
  const dict = TC_I18N[tcLang()];
  const verb = (dict && dict[en]) || en;
  let target = '';
  // Lean run_walios: the model's own short title is the label (see _prepareTools).
  if (fname === 'run_walios' && args) {
    try { const ti = JSON.parse(args).title; if (typeof ti === 'string' && ti.trim()) return { verb: ti.trim().slice(0, 80), target: '' }; } catch (_) {}
  }
  if (spec.target) {
    try {
      const v = JSON.parse(args || '{}')[spec.target];
      if (v) target = spec.target === 'path' ? tcBasename(v) : String(v);
    } catch (_) {}
  }
  return { verb, target };
}
// HTML for the header title: "<verb> <b><target></b>" (target optional).
// Stashes a resolved target on the box so a later re-render that has no args in
// hand (e.g. the on-abort sweep) can still show the filename instead of dropping
// to the bare verb.
function tcLabelHtml(div, fname, phase, args) {
  const parts = tcLabelParts(fname, phase, args);
  if (args !== undefined) {
    if (parts.target && div) div.dataset.tcTarget = parts.target;
  } else if (!parts.target && div && div.dataset.tcTarget) {
    parts.target = div.dataset.tcTarget;
  }
  return tcEscape(parts.verb) + (parts.target ? ' <b>' + tcEscape(parts.target) + '</b>' : '');
}

function buildToolBox(args, toolName) {
  const name = toolName || 'tool';
  const box = document.createElement('div');
  box.className = 'tool-box';
  // write_todos renders the result as a checklist card; raw JSON is noise.
  if (name === 'write_todos' || name === 'ask') return box;

  let code = '';
  try {
    const parsed = JSON.parse(args);
    if (parsed.code) code = parsed.code;                 // run_python — real code
    else if (parsed.cmd) code = parsed.cmd;              // shell — real command
    else code = JSON.stringify(parsed, null, 2);         // everything else — raw args JSON, no fabricated signature
  } catch (e) {
    code = args;                                         // non-JSON (blob) → raw tool-call text
  }
  const lines = code.split('\n').filter(l => l.trim());
  const codeHtml = lines.map(l => `<div class="line">${tcEscape(l)}</div>`).join('');
  box.innerHTML = `<div class="tool-code">${codeHtml}</div>`;
  return box;
}

// Python-REPL "thinking" loader: three chevrons with a sweep of emphasis.
// Replaces the old rotating-circle spinner; reused for tool calls and the
// thinking box. Styled by .repl-loader / @keyframes repl-sweep in sandpie.css.
const REPL_LOADER = (cls) => `<span class="repl-loader${cls ? ' ' + cls : ''}"><i>&gt;</i><i>&gt;</i><i>&gt;</i></span>`;

// write_todos renders as a normal tool call again (2026-08-31) — no longer
// suppressed as a hidden "plan" bookkeeping row. Kept as a no-op that clears any
// stale tc-plan class so existing callers (renderTcPreparing/Running/Done) are
// undisturbed.
function tcMarkPlan(div, fname) {
  if (div && div.classList) div.classList.remove('tc-plan');
}

function renderTcPreparing(div, fname, args) {
  tcMarkPlan(div, fname);
  const el = div && div.querySelector && div.querySelector('.tc-collapsed');
  if (!el) return;

  const tok = Math.ceil((args ? String(args).length : 0) / 4);

  if (!el.querySelector('.repl-loader')) {
    el.innerHTML =
      REPL_LOADER('tc-dim') +
      `<span class="tc-title tc-dim" title="${tcEscape(fname || 'tool')}">${tcLabelHtml(div, fname, 'doing', args)}…</span>` +
      '<span class="tc-meta"></span>';
  }
  const meta = el.querySelector('.tc-meta');
  if (meta) meta.textContent = tok > 0 ? `~${tok} tok` : '';
  tgRefresh(div);
}

function renderTcRunning(div, fname, args) {
  tcMarkPlan(div, fname);
  const el = div && div.querySelector && div.querySelector('.tc-collapsed');
  if (!el) return;
  if (!el.querySelector('.repl-loader')) {
    el.innerHTML =
      REPL_LOADER() +
      `<span class="tc-title" title="${tcEscape(fname || 'tool')}">${tcLabelHtml(div, fname, 'doing', args)}…</span>`;
  }
  tgRefresh(div);
}

function renderTcDone(div, fname, args) {
  tcMarkPlan(div, fname);
  const el = div && div.querySelector && div.querySelector('.tc-collapsed');
  if (!el) return;
  el.innerHTML =
    '<span class="tc-prompt">&gt;&gt;&gt;</span>' +
    `<span class="tc-title tc-dim" title="${tcEscape(fname || 'tool')}">${tcLabelHtml(div, fname, 'done', args)}</span>`;
  // Tools whose result IS the point of the call render it inside the expanded box,
  // so show it by default (other tools stay collapsed behind the header toggle).
  // The user can still collapse it by clicking the header.
  //   load_image → the loaded image
  //   ask        → the pending question card
  // (write_todos used to auto-expand too — removed: the checklist card now
  //  starts collapsed like every other tool's box.)
  if (fname === 'load_image' || fname === 'ask') div.classList.add('expanded');
  tgRefresh(div);
}

// ---- Task Register ---------------------------------------------------------
// Consecutive tool calls render inside ONE block (.msg.tool-group) titled by
// the active checklist item, instead of N loose rows each paying the conv-host
// 1rem flex gap. State is per render target (a .conv-host or a history
// DocumentFragment): the current group, its title, and the checklist as of the
// last write_todos seen ON THAT TARGET — deliberately not stream.todos, which
// during a history replay already holds the FINAL checklist and would title
// early groups with a task that hadn't started yet.
// A group ends when: a non-tool message renders (addMsg), the active checklist
// item changes (tgOnTodos), or the turn ends (the turn-end sweep). If something
// rendered after the group (thinking box, artifact, ask card), the next call
// re-anchors the group to the bottom rather than splitting it.
const _tgByTarget = new WeakMap();
const TG_CALLS = { en: ['call', 'calls'], es: ['llamada', 'llamadas'], ca: ['crida', 'crides'] };

function _tgResolveTarget(host) {
  // Mirror addMsg's target resolution so all hooks key the same element.
  return host;   // the conversation's own host, never the chat on screen
}
function _tgState(target) {
  let st = _tgByTarget.get(target);
  if (!st) { st = { group: null, title: '', todos: null }; _tgByTarget.set(target, st); }
  return st;
}
// Lean harness timeline: a progress note (the model's words in a working round) is a
// node on a hairline; the tool groups after it hang on the same line (.lp-step, set in
// _tgBuild). Flat siblings, so every theme's .conv-host > .msg.tool-group rule still
// applies; the line and nodes are CSS (sandpie.css .lp-say/.lp-step). The live note
// running section (.lp-now and the groups after it) glows on the spine until the turn
// ends. Nothing folds after the turn.
// The glow is each element's own opacity animation (sandpie.css .lp-say/.lp-step ::before),
// which runs on the compositor. Starting it at the page clock's phase keeps a note and the
// groups added after it pulsing together. (It used to animate an inherited custom property
// on .conv-host: every frame restyled the whole conversation, and every scrollbar sync --
// one per DOM change -- paid for that restyle: 10-25x the full harness's cost, 2026-11-10.)
const LP_GLOW_MS = 1800;
function lpPhase(el) { try { el.style.setProperty('--lp-d', '-' + Math.round(performance.now() % LP_GLOW_MS) + 'ms'); } catch (_) {} }
function lpProseEl(host, live) {
  const el = addMsg('lp-say', '', host);
  lpPhase(el);
  if (live) {
    const sc = el.parentNode;
    if (sc) sc.querySelectorAll('.lp-say.lp-now').forEach(e => { if (e !== el) e.classList.remove('lp-now'); });
    el.classList.add('lp-now');
  }
  return el;
}
function lpSettle(host) { if (host) host.querySelectorAll('.lp-say.lp-now').forEach(e => e.classList.remove('lp-now')); }
function tgActiveTitle(todos) {
  const t = (todos || []).find(x => x && x.status === 'in_progress');
  return t ? (t.activeForm || t.content || '') : '';
}
// Any non-tool message ends the current run of calls. Also drops the pace
// anchor so an idle gap (user typing) never enters the ETA median.
function tgBreak(target) {
  const st = _tgByTarget.get(target);
  if (st) { st.group = null; st.lastDoneT = 0; }
}
// Full reset (conversation re-render): drop the group AND the replayed todos.
function tgReset(target) {
  if (target) _tgByTarget.set(target, { group: null, title: '', todos: null });
}
// A write_todos result landed on this target: adopt the checklist, refresh the
// open group's header, and end the group if the active item changed.
function tgOnTodos(host, todos) {
  const target = _tgResolveTarget(host);
  if (!target || !Array.isArray(todos)) return;
  const st = _tgState(target);
  st.todos = todos;
  if (st.group) {
    tgUpdate(st.group);
    if (tgActiveTitle(todos) !== st.title) st.group = null;
  }
}
// The mount point for a new tool-call div: the current group's log, creating or
// re-anchoring the group as needed. Falls back to the bare target if the DOM
// shape is unexpected, so a tool call is never silently dropped.
function tgLogFor(target) {
  const st = _tgState(target);
  // The pane was cleared/re-rendered under us (contains() also works on fragments).
  if (st.group && !target.contains(st.group)) st.group = null;
  // No checklist item in_progress → an UNTITLED register. Visible (Claude-mode
  // todos have no plan-first gate, so real work can run before/without a
  // checklist): the header self-titles from the latest call's own label
  // (tgUpdate). A group holding only planning/bookkeeping hides via .tg-empty.
  const title = tgActiveTitle(st.todos);
  const untitled = !title;
  if (st.group && (st.group.classList.contains('tg-untitled') !== untitled
                   || (!untitled && st.title !== title))) st.group = null;
  if (!st.group) {
    // Merge instead of duplicating: if the last VISIBLE thing in the pane is
    // already a register with this exact title (the run was broken by something
    // invisible — a hidden reminder, a collapsed/hidden thinking box, a mid-turn
    // compaction), adopt it rather than stacking a second same-title block.
    // Any visible element between (a user bubble, a reply) stops the scan and a
    // fresh block is correct.
    let prev = null;
    const inDoc = !!target.isConnected;   // offsetParent is meaningless inside a fragment
    for (let n = target.lastElementChild; n; n = n.previousElementSibling) {
      if (n.classList && (n.classList.contains('msg-timer') || n.classList.contains('think'))) continue;
      // offsetParent forces a layout of the whole conversation; during a history replay
      // (_bulkReplay) read only what marks an element hidden, without layout.
      const hiddenNow = _bulkReplay ? (n.hidden || (n.style && n.style.display === 'none')) : (inDoc && n.offsetParent === null);
      if (hiddenNow && !(n.classList && n.classList.contains('tool-group'))) continue;
      prev = n;
      break;
    }
    if (prev && prev.classList && prev.classList.contains('tool-group')
        && (untitled
            ? prev.classList.contains('tg-untitled')
            : (!prev.classList.contains('tg-untitled')
               // Compare the ENGLISH title (dataset.tgEn), not the visible .tg-title,
               // which may already be localized — else the merge would never match.
               && ((prev.dataset && prev.dataset.tgEn != null ? prev.dataset.tgEn : (prev.querySelector('.tg-title') || {}).textContent) === title)))) {
      st.group = prev;
      st.title = untitled ? '' : title;
      prev.dataset.tgEn = st.title;
      prev._tgSt = st;
    } else {
      st.title = untitled ? '' : title;
      st.group = _tgBuild(st.title, st);
      if (untitled) st.group.classList.add('tg-untitled');
      appendContent(target, st.group);
    }
  } else {
    // Something (thinking box, artifact, ask card) rendered below the group —
    // move the group back to the bottom so the run stays one block.
    let n = st.group.nextElementSibling;
    while (n && n.classList && n.classList.contains('msg-timer')) n = n.nextElementSibling;
    if (n) appendContent(target, st.group);
  }
  return st.group.querySelector(':scope > .tg-log') || target;
}
function _tgBuild(title, st) {
  const g = document.createElement('div');
  g.className = 'msg tool-group lp-step';
  lpPhase(g);
  g._tgSt = st;
  g.dataset.tgEn = title || '';
  const hd = document.createElement('div');
  hd.className = 'tg-hd';
  // Tray layout: row 1 is pure text (prompt + title + chevron, title wrapping
  // internally); the cells + counter live in a tinted footer tray beneath a
  // hairline, so the machinery reads as its own stratum.
  hd.innerHTML =
    '<span class="tg-row">' +
      '<span class="tg-prompt">&gt;&gt;&gt;</span>' +
      `<span class="tg-title" title="${tcEscape(title)}">${tcEscape(title)}</span>` +
    '</span>' +
    '<span class="tg-tray">' +
      '<span class="tg-strip"></span>' +
      '<span class="tg-count"></span>' +
    '</span>';
  hd.addEventListener('click', (ev) => { ev.stopPropagation(); g.classList.toggle('tg-open'); });
  const log = document.createElement('div');
  log.className = 'tg-log';
  g.append(hd, log);
  return g;
}
// Repaint a group's header (call count, checklist progress, cell strip) from
// its current DOM. Cheap enough to run per tool event; an emptied group (its
// only call was a removed respond box) removes itself.
function tgRefresh(div) {
  if (!div || !div.closest) return;
  const g = div.closest('.msg.tool-group');
  if (g) tgUpdate(g);
}
// The label an untitled register should wear for a given call box: the box's own
// rendered header, or — if it hasn't been rendered yet (tgUpdate runs from addMsg,
// BEFORE renderTcPreparing/Done paints .tc-title) — the tool's plain verb. Never
// returns '' for a box that knows its tool, so a register can't render bare.
function _tgCallLabel(el) {
  if (!el) return '';
  const t = ((el.querySelector('.tc-title') || {}).textContent || '').trim();
  if (t) return t;
  const fname = (el.dataset && el.dataset.fname) || '';
  if (!fname) return '';
  const parts = tcLabelParts(fname, 'done', undefined);
  const target = (el.dataset && el.dataset.tcTarget) || parts.target || '';
  return (parts.verb + (target ? ' ' + target : '')).trim();
}
function tgUpdate(group) {
  if (!group || !group.classList || !group.classList.contains('tool-group')) return;
  const log = group.querySelector(':scope > .tg-log');
  const all = log ? [...log.querySelectorAll(':scope > .msg.tool-call')] : [];
  if (!all.length) {
    if (group._tgSt && group._tgSt.group === group) group._tgSt.group = null;
    group.remove();
    return;
  }
  // write_todos is a normal tool call again (2026-08-31): it renders in the log,
  // counts, and appears in the cell strip like any other tool. (Previously it was
  // suppressed as bookkeeping via tc-plan.)
  const calls = [];
  for (const el of all) {
    el.classList.remove('tc-plan');
    calls.push(el);
  }
  group.classList.toggle('tg-empty', !calls.length);
  // Untitled register: the header mirrors the LATEST call's own label ("Saving
  // to memory…" → "Saved to memory") instead of a fabricated task name.
  if (group.classList.contains('tg-untitled')) {
    // Walk BACK from the newest call to the first one that can name itself: the
    // newest box may still be pre-render (addMsg calls tgUpdate before the header
    // is painted), and an empty label must never blank the register's title —
    // that is what produced a bare "[1]" block in both live and replayed turns.
    let t = '';
    for (let i = calls.length - 1; i >= 0 && !t; i--) t = _tgCallLabel(calls[i]);
    const titleEl = group.querySelector('.tg-title');
    if (t && titleEl && titleEl.textContent !== t) { titleEl.textContent = t; titleEl.title = t; }
  }
  // ETA: only the register of the CURRENTLY ACTIVE task measures itself
  // against the model's est (expected tool calls, declared in write_todos);
  // settled and untitled registers show a plain count.
  const tds = (group._tgSt && group._tgSt.todos) || [];
  const act = tds.find(t => t && t.status === 'in_progress');
  const est = (!group.classList.contains('tg-untitled')
               && act && (act.activeForm || act.content || '') === (group._tgSt && group._tgSt.title)
               && Number.isFinite(+act.est) && +act.est > 0) ? Math.round(+act.est) : 0;
  // Counter: "[14/~20 · ≈17s]" while under the estimate, an honest "[23/20+]"
  // past it (no negative countdown), plain "[6]" otherwise. Pops on change.
  // The brackets ARE the label -- they mark the figure as the machine's own
  // counter (same voice as the [s] mark and the >>> prompt), which is why the
  // word "calls" is gone from the row. It is not lost: the localised long form
  // moves to the title attribute, so hovering still says "6 calls".
  const countEl = group.querySelector('.tg-count');
  if (countEl) {
    const w = TG_CALLS[tcLang()] || TG_CALLS.en;
    const word = calls.length + ' ' + (calls.length === 1 ? w[0] : w[1]);
    let txt;
    if (est && calls.length > est) txt = calls.length + '/' + est + '+';
    else if (est) {
      txt = calls.length + '/~' + est;
      const eta = _tgEtaText(group._tgSt, est - calls.length);
      if (eta) txt += ' · ≈' + eta;
    } else txt = String(calls.length);
    txt = '[' + txt + ']';
    if (countEl.title !== word) countEl.title = word;
    if (countEl.textContent !== txt) {
      countEl.textContent = txt;
      // restart the pop animation (offsetWidth forces a layout: not for a history replay)
      if (!_bulkReplay) {
        countEl.classList.remove('tick');
        void countEl.offsetWidth;
        countEl.classList.add('tick');
      }
    }
  }
  // One cell per call, uncapped, plus HOLLOW cells for the estimated remainder
  // (they fill left-to-right as calls land — a truthful progress meter; none
  // once the estimate is exceeded). Reconciled INCREMENTALLY, never rebuilt:
  // existing cells keep their DOM node so only a genuinely new cell plays the
  // entrance animation (tg-cell-in stretches the block smoothly).
  const strip = group.querySelector('.tg-strip');
  if (strip) {
    const hollow = est > calls.length ? Math.min(est - calls.length, 60) : 0;
    const total = calls.length + hollow;
    let cells = strip.querySelectorAll(':scope > .tg-cell');
    for (let i = cells.length; i < total; i++) {
      strip.appendChild(Object.assign(document.createElement('span'), { className: 'tg-cell' }));
    }
    for (let i = cells.length - 1; i >= total; i--) cells[i].remove();
    cells = strip.querySelectorAll(':scope > .tg-cell');
    cells.forEach((c, i) => {
      const call = calls[i];
      c.classList.toggle('est', !call);
      c.classList.toggle('run', !!(call && call.classList.contains('in-flight')));
    });
  }
}
// Median observed seconds-per-call on this target × remaining estimated calls
// → "17s" / "2m 05s". '' until at least two live samples exist (history replay
// records none), so a reload never shows a made-up time.
function _tgEtaText(st, remaining) {
  const d = st && st.durs;
  if (!d || d.length < 2 || remaining <= 0) return '';
  const s = d.slice().sort((a, b) => a - b);
  const sec = Math.round(s[Math.floor(s.length / 2)] * remaining);
  if (sec < 1) return '';
  if (sec < 60) return sec + 's';
  return Math.floor(sec / 60) + 'm ' + String(sec % 60).padStart(2, '0') + 's';
}

// Live Bubble is the only generation anatomy on this branch: activity, waiting
// dots, then the answer occupy one continuous message. No runtime mode switch.
// Saved answers use the same presentation; their persisted content is untouched.
document.documentElement.dataset.genChat = 'live-bubble';
function syncHistoricalLiveBubbles(host) {
  // No isConnected test: the side panel replays into a host before it is attached,
  // and a chat must look the same wherever (and whenever) it is built.
  if (!host || !host.querySelectorAll) return;
  const isActivity = node => node.matches('.msg.lp-say, details.msg.think, .msg.tool-group');
  const attach = (reply, activityNodes) => {
    if (!reply || !reply.matches('.msg.assistant') || reply._responseAnchor) return;
    const state = ensureResponseAnchor(host, reply, activityNodes);
    if (!state) return;
    state.wait.hidden = !activityNodes.length;
    const hasAnswer = !!reply.querySelector(':scope > .bubble');
    state.wait.querySelector('.gen-wait-hint').textContent = hasAnswer ? 'Preparing response' : 'Stopped';
    state.wait.querySelector('.gen-sr-only').textContent = hasAnswer ? 'Preparing response' : 'Stopped';
    reply.classList.toggle('gen-stopped', !hasAnswer);
    // An unfinished turn keeps its compact preview, ending on the newest
    // real step. Only completed answers settle into the counter-only summary.
    state.activity.classList.toggle('is-done', hasAnswer);
    state.activity.classList.toggle('gen-stopped', !hasAnswer);
    reply.classList.add('gen-historical');
    if (hasAnswer) reply.classList.add('gen-answered');
    state.refresh();
  };
  // The running turn is the only gen-awaiting reply; its own prompt is the last
  // ordinary user bubble before it (its steers sit between the two). Steers of
  // EARLIER turns carry the same _liveBubbleSteer marker, so a marked steer only
  // moves when it follows that prompt. Otherwise a warm remount lumped old
  // steers from settled turns into the live one (2026-11-24).
  const liveReply = host.querySelector(':scope > .msg.assistant.gen-awaiting');
  let livePrompt = null;
  if (liveReply) {
    for (let node = liveReply.previousElementSibling; node; node = node.previousElementSibling) {
      if (node.matches('.msg.user') && !node._liveBubbleSteer) { livePrompt = node; break; }
    }
  }
  let pending = [];
  for (const node of [...host.children]) {
    if (isActivity(node)) { pending.push(node); continue; }
    if (node.matches('.msg.user')) {
      // During a running turn the anchor already exists; place the steer beside
      // the original prompt. During replay keep its stored position: appending
      // with insertBefore(node, null) would wrongly move it after the response.
      if (node._liveBubbleSteer && livePrompt &&
          (livePrompt.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) {
        host.insertBefore(node, liveReply);
      }
      else if (!node._liveBubbleSteer && pending.length) {
        // A new ordinary prompt is a turn boundary: a work trail still above it
        // belongs to an unfinished earlier turn, never to the answer that follows
        // this prompt. Give it its own "Stopped" block in place. A mid-turn steer
        // is not a boundary - its turn's trail rides along to the answer.
        const stopped = document.createElement('div');
        stopped.className = 'msg assistant';
        host.insertBefore(stopped, node);
        attach(stopped, pending);
        pending = [];
      }
      continue;
    }
    if (node.matches('.msg.assistant')) {
      attach(node, pending);
      pending = [];
    }
  }
  // Steps left below a RUNNING turn's block belong to that turn, not to a new
  // "Stopped" block of their own.
  const live = pending.length && host.querySelector(':scope > .msg.assistant.gen-awaiting');
  if (live && live._responseAnchor && live.contains(live._responseAnchor.source)) {
    live._responseAnchor.source.append(...pending);
    live._responseAnchor.refresh();
    pending = [];
  }
  if (pending.length) {
    const reply = document.createElement('div');
    reply.className = 'msg assistant';
    host.appendChild(reply);
    attach(reply, pending);
  }
}
function placeGenerationActivity(state) {
  // Not isConnected: a chat that is running off screen (another chat open, home
  // screen) has a detached host, and its turn must build exactly the same block.
  if (!state || !state.activity || !state.reply || !state.reply.parentNode) return;
  state.reply.insertBefore(state.activity, state.wait);
  state.activity.classList.add('gen-in-reply');
}
// A persistent response slot gives a user the familiar chat affordance immediately;
// intermediate prose and tools occupy a quiet, independently scrolling activity tray.
// ANCHOR branch experiment: one projected trajectory, not nested tool panels.
// The original live nodes stay in a hidden source log so behavior/state is unchanged;
// only their presentation changes. Expanded history is flat text, with one toggle.
function activityText(el) {
  return String(el && el.textContent || '').replace(/\s+/g, ' ').trim();
}
function activityToolTitle(el) {
  const fname = el.dataset && el.dataset.fname || '';
  // Prefer the saved argument title over a generic running title.
  const code = el.querySelector('.tool-code');
  if (code) {
    try {
      const args = JSON.parse(code.textContent || '{}');
      if (typeof args.title === 'string' && args.title.trim()) return args.title.trim().slice(0, 80);
    } catch (_) {}
  }
  let title = activityText(el.querySelector('.tc-title')).replace(/[…\s]+$/g, '');
  if (title) return title;
  if (!fname) return 'Preparing the next action';
  const parts = tcLabelParts(fname, 'doing', undefined);
  return (parts.verb + (parts.target ? ' ' + parts.target : '')).trim();
}
function activityDetails(el, kind) {
  const parts = [];
  const add = (label, node) => {
    const text = String(node && node.textContent || '').trim();
    if (text) parts.push({label, text:text.slice(0, 16000)});
  };
  if (kind === 'Reasoning') add('Reasoning', el.querySelector('.think-body'));
  else if (kind === 'Tool') {
    add('Input', el.querySelector('.tool-code'));
    add('Result', el.querySelector('.tool-result'));
    if (!el.querySelector('.tool-code, .tool-result')) add('Details', el.querySelector(':scope > .tc-expanded'));
  }
  return parts;
}
function collectActivity(source, expanded, settled, keepLatestCurrent = false, cache = null) {
  const entries = [];
  const sameActivity = (a, b) => a.kind === b.kind && a.title === b.title && a.active === b.active &&
    a.details.length === b.details.length && a.details.every((part, i) => part.label === b.details[i].label && part.text === b.details[i].text);
  const cached = (key, make) => {
    if (!cache) return make();
    const dirty = cache.dirty.delete(key);
    let slots = cache.entries.get(key);
    const mode = expanded ? 1 : 0;
    // The other presentation mode must re-read a dirty source on its next use.
    if (dirty && slots) slots[expanded ? 0 : 1] = null;
    if (!dirty && slots && slots[mode]) return slots[mode];
    const entry = make();
    if (!slots) { slots = []; cache.entries.set(key, slots); }
    const previous = slots[mode];
    // A collapsed row ignores result edits. Keep its identity when an observer
    // invalidation produced exactly the same rendered data in this mode.
    if (previous && sameActivity(previous, entry)) return previous;
    slots[mode] = entry;
    return entry;
  };
  for (const el of source.children) {
    // Reasoning remains stored in message history. An isolated 'Thought' does
    // not explain the user's trajectory; notes and named tool actions do.
    if (el.classList.contains('lp-say')) {
      const entry = cached(el, () => {
        const title = activityText(el.querySelector(':scope > .bubble') || el);
        return title ? {source:el, kind:'Note', title, active:false, details:[]} : null;
      });
      if (entry) entries.push(entry);
    } else if (el.classList.contains('tool-group')) {
      for (const call of el.querySelectorAll(':scope > .tg-log > .msg.tool-call')) {
        entries.push(cached(call, () => {
          const active = !!call.querySelector('.repl-loader') || call.classList.contains('in-flight');
          return {source:call, kind:'Tool', title:activityToolTitle(call), active, details:expanded ? activityDetails(call,'Tool') : []};
        }));
      }
    }
  }
  entries.forEach(e => { e.current = false; });
  const latest = entries[entries.length - 1];
  if (latest && (latest.active || keepLatestCurrent)) latest.current = true;
  else if (!settled && entries.length && keepLatestCurrent) latest.current = true;
  else if (!settled && entries.length) {
    if (cache) {
      if (!cache.virtual) cache.virtual = {kind:'Response', title:'Working out the next step', active:true, current:true, details:[], virtual:true};
      cache.virtual.current = true;
      entries.push(cache.virtual);
    } else entries.push({kind:'Response', title:'Working out the next step', active:true, current:true, details:[], virtual:true});
  }
  return entries;
}
function responseBubble(el) {
  // Activity in Live Bubble contains its own prose bubbles; those must never
  // become the assistant's paint target through an unscoped descendant query.
  const owned = el.querySelector(':scope > .bubble');
  if (owned) return owned;
  const bubble = document.createElement('span');
  bubble.className = 'bubble';
  const wait = el._responseAnchor && el._responseAnchor.wait;
  if (wait && wait.parentNode === el) el.insertBefore(bubble, wait.nextSibling);
  else el.appendChild(bubble);
  return bubble;
}
function findResumableLiveBubble(host) {
  if (!host || !host.querySelectorAll) return null;
  const replies = host.querySelectorAll(':scope > .msg.assistant');
  const reply = replies[replies.length - 1];
  const resumed = reply && reply._responseAnchor;
  // A stopped turn may retain an EMPTY response slot. Only real response
  // content makes this a completed turn, so an unfinished trail can resume.
  const bubble = reply && reply.querySelector(':scope > .bubble');
  const hasResponse = !!(bubble && (bubble.textContent.trim() || bubble.querySelector('img, table')));
  if (!(resumed && reply.parentNode === host && !hasResponse &&
    resumed.source.children.length && resumed.activity.parentNode === reply)) return null;
  let node = reply.nextElementSibling;
  while (node && node.matches('.msg.user')) node = node.nextElementSibling;
  return node ? null : reply;
}
function ensureResponseAnchor(host, restoredReply = null, activityNodes = []) {
  if (!host || !host.querySelector) return null;
  // Ownership is "this block is in THIS chat's host", never "it is on screen": a turn
  // running while the user looks at another chat has a detached host, and an
  // isConnected test there made every round build another block.
  const current = !restoredReply && host.querySelector(':scope > .msg.assistant.gen-awaiting');
  if (current && current._responseAnchor && current.parentNode === host) return current._responseAnchor;
  if (!restoredReply) {
    const reply = findResumableLiveBubble(host);
    const resumed = reply && reply._responseAnchor;
    if (resumed) {
      // A newly submitted prompt initially lands below the restored placeholder.
      // Move only that trailing user group back above its unfinished trajectory,
      // then wake the SAME anchor so new rounds append to its existing steps.
      const trailingUsers = [];
      let node = reply.nextElementSibling;
      while (node && node.matches('.msg.user')) { trailingUsers.push(node); node = node.nextElementSibling; }
      if (!node) {
        for (const user of trailingUsers) host.insertBefore(user, reply);
        reply.classList.remove('gen-historical', 'gen-stopped');
        reply.classList.add('gen-awaiting');
        resumed.wait.querySelector('.gen-wait-hint').textContent = 'Preparing response';
        resumed.wait.querySelector('.gen-sr-only').textContent = 'Preparing response';
        reply.setAttribute('aria-live', 'polite');
        reply.setAttribute('aria-label', 'SandPie is preparing a response');
        resumed.wait.hidden = false;
        resumed.activity.classList.remove('is-done', 'has-answer', 'is-expanded', 'gen-stopped');
        resumed.hd.setAttribute('aria-expanded', 'false');
        resumed.hd.title = 'Expand activity';
        resumed.hd.setAttribute('aria-label', 'Expand activity');
        resumed.follow = true;
        resumed.signature = '';
        window.SandpieScrollbar?.detach(resumed.body);
        resumed.refresh();
        return resumed;
      }
    }
  }
  // All or nothing: a block that throws halfway (reply in the chat, no _responseAnchor)
  // would make every later round build another one. Undo what was built and return
  // null; callers then fall back to a plain reply for this round.
  const made = [];
  try {
    return _buildResponseAnchor(host, restoredReply, activityNodes, made);
  } catch (e) {
    console.error('[sandpie] Live Bubble: response block failed to build; undone', e);
    try {
      const ref = restoredReply && restoredReply.parentNode === host ? restoredReply : null;
      for (const n of activityNodes) if (n) host.insertBefore(n, ref);
      for (const n of made) n.remove();
      if (restoredReply) {
        delete restoredReply._responseAnchor;
        restoredReply.classList.remove('gen-anchored', 'gen-awaiting');
        const w = restoredReply.querySelector(':scope > .gen-wait'); if (w) w.remove();
      }
    } catch (_) {}
    return null;
  }
}
function _buildResponseAnchor(host, restoredReply, activityNodes, made) {
  const el = restoredReply || addMsg('assistant', '', host);
  if (!restoredReply) made.push(el);
  // A live anchor has no answer yet: responseBubble() creates the bubble on the first
  // painted text, so no empty strip sits under the waiting row meanwhile.
  if (!restoredReply) { const empty = el.querySelector(':scope > .bubble'); if (empty && !empty.textContent.trim()) empty.remove(); }
  el.classList.add('gen-anchored');
  if (!restoredReply) el.classList.add('gen-awaiting');
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('aria-label', 'SandPie is preparing a response');
  const activity = document.createElement('section');
  activity.className = 'msg gen-activity';
  activity.hidden = true;
  activity.setAttribute('aria-label', 'Work activity');
  const hd = document.createElement('button');
  hd.type = 'button';
  hd.className = 'gen-activity-toggle';
  hd.setAttribute('aria-expanded', 'false');
  hd.title = 'Expand activity';
  hd.setAttribute('aria-label', 'Expand activity');
  const count = document.createElement('span');
  count.className = 'gen-activity-count';
  count.textContent = '';   // refresh() fills it once there is a real step
  hd.hidden = true;
  const arrow = document.createElement('span');
  arrow.className = 'gen-activity-arrow material-symbols-outlined';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = 'expand_more';
  hd.append(count, arrow);
  const body = document.createElement('div');
  body.className = 'gen-activity-body';
  body.hidden = true;
  body.id = 'gen-activity-' + Math.random().toString(36).slice(2, 9);
  hd.setAttribute('aria-controls', body.id);
  const source = document.createElement('div');
  if (activityNodes.length) source.append(...activityNodes);
  source.className = 'gen-activity-source';
  source.hidden = true;
  source.setAttribute('aria-hidden', 'true');
  activity.append(body, source);
  host.insertBefore(activity, el);
  made.push(activity);
  const wait = document.createElement('div');
  wait.className = 'gen-wait';
  wait.setAttribute('role', 'status');
  const dots = document.createElement('span');
  dots.className = 'gen-dots';
  dots.setAttribute('aria-hidden', 'true');
  dots.innerHTML = '<i></i><i></i><i></i>';
  const sr = document.createElement('span');
  sr.className = 'gen-sr-only';
  sr.textContent = 'Preparing response';
  const hint = document.createElement('span');
  hint.className = 'gen-wait-hint';
  hint.setAttribute('aria-hidden', 'true');
  hint.textContent = 'Preparing response';
  const stopIcon = document.createElement('span');
    stopIcon.className = 'material-symbols-outlined gen-stop-icon';
    stopIcon.setAttribute('aria-hidden', 'true');
    stopIcon.textContent = 'front_hand';
    wait.append(dots, stopIcon, sr, hint, hd);
  // Quiet trail: steps follow the status without a separate activity header.
  el.insertBefore(wait, el.firstChild);
  if (restoredReply) {
    wait.hidden = true;
    el.removeAttribute('aria-label');
    el.removeAttribute('aria-live');
  }
  const state = {host, reply:el, activity, body, source, hd, count, wait, follow:true, queued:false, signature:'', seen:new WeakSet(), seenVirtual:false,
    rows:new WeakMap(), virtualRow:null, entryCache:{entries:new WeakMap(), dirty:new WeakSet(), virtual:null}};
  el._responseAnchor = state;
  activity._activityState = state;
  placeGenerationActivity(state);
  /* Redraw replays into a host with no layout box: scrollTop is then a silent
     no-op and the compact trail opens on the OLDEST steps. Once the body first
     gains height (conversation mounted/shown), pin it to the newest rows. */
  let followRO = null;
  const followWhenLaidOut = () => {
    if (followRO || !('ResizeObserver' in window)) return;
    followRO = new ResizeObserver(() => {
      if (!body.isConnected || !state.follow) { followRO.disconnect(); followRO = null; return; }
      if (!body.clientHeight) return; // still no layout: wait for the first real size
      followRO.disconnect(); followRO = null;
      body.scrollTop = body.scrollHeight;
      activity.classList.toggle('has-hidden-steps', body.scrollTop > 2);
    });
    followRO.observe(body);
  };
  const refresh = () => {
    state.queued = false;
    // Off screen (detached host) still refreshes, so the block is current on return.
    if (!el.parentNode || source.parentNode !== activity || body.parentNode !== activity) return;
    const expanded = activity.classList.contains('is-expanded');
    const settled = activity.classList.contains('is-done') || activity.classList.contains('has-answer');
    const restoredIncomplete = el.classList.contains('gen-historical') && !el.classList.contains('gen-answered') && !activity.classList.contains('is-done');
    const entries = collectActivity(source, expanded, settled, restoredIncomplete, state.entryCache);
    const realCount = entries.filter(e => !e.virtual).length;
    count.textContent = realCount ? realCount + (realCount === 1 ? ' step' : ' steps') : '';
    // Zero real work has no activity control: keep the waiting dots / answer only.
    activity.hidden = !realCount;
    hd.hidden = !realCount;
    wait.classList.toggle('has-activity-control', !!realCount);
    wait.hidden = !el.classList.contains('gen-awaiting') && !realCount;
    body.hidden = !entries.length;
    activity.classList.toggle('has-events', !!entries.length);
    // collectActivity reuses clean entry objects. Comparing their identities avoids
    // serialising every detail payload merely to discover that nothing changed.
    if (state.signature && state.signature.length === entries.length && entries.every((entry, i) =>
      state.signature[i].entry === entry && state.signature[i].current === entry.current)) return;
    state.signature = entries.map(entry => ({entry, current:entry.current}));
    const oldScroll = body.scrollTop;
    const oldRows = [...body.children];
    const oldPositions = new Map();
    for (const row of oldRows) {
      oldPositions.set(row._activityKey, row.getBoundingClientRect().top);
      // A rebuilt row used to lose its previous FLIP with its DOM node. Reused rows
      // need the same cancellation before their next measured transition.
      if (row._activityFlip) { row._activityFlip.cancel(); row._activityFlip = null; }
    }
    const motionOK = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const present = new Set();
    let entryIndex = 0;
    for (const entry of entries) {
      entryIndex++;
      const key = entry.source || 'virtual-next-step';
      present.add(key);
      const isNew = !el.classList.contains('gen-historical') && (entry.source ? !state.seen.has(key) : !state.seenVirtual);
      if (entry.source) state.seen.add(key); else state.seenVirtual = true;
      let row = entry.source ? state.rows.get(key) : state.virtualRow;
      const previousRow = row;
      const wasOpen = !!(row && expanded && row.classList.contains('is-open'));
      // Current/is-new are presentation-only: update them in place. A changed
      // entry gets the original row template, but only that one row is rebuilt.
      if (!row || row._activityEntry !== entry || row._activityExpanded !== expanded ||
          (expanded && entry.details.length && row._activityIndex !== entryIndex)) {
        row = document.createElement('div');
        row._activityKey = key;
        row._activityEntry = entry;
        row._activityExpanded = expanded;
        row._activityIndex = entryIndex;
        const main = document.createElement('div');
        const number = document.createElement('span');
        number.className = 'gen-entry-index';
        number.textContent = '';
        number.setAttribute('aria-hidden', 'true');
        main.className = 'gen-entry-main' + (entry.details.length ? '' : ' is-static');
        const title = document.createElement('div');
        title.className = 'gen-entry-title';
        title.textContent = entry.title;
        title.title = entry.title;
        if (expanded && entry.details.length) {
          const toggle = document.createElement('button');
          toggle.type = 'button';
          toggle.className = 'gen-entry-toggle';
          toggle.setAttribute('aria-expanded', 'false');
          toggle.title = entry.title;
          toggle.setAttribute('aria-label', 'Show details, step ' + entryIndex + ': ' + entry.title);
          toggle.append(number, title);
          main.appendChild(toggle);
          const details = document.createElement('div');
          details.className = 'gen-entry-detail';
          details.id = body.id + '-detail-' + entryIndex;
          details.hidden = true;
          toggle.setAttribute('aria-controls', details.id);
          for (const part of entry.details) {
            const partLabel = document.createElement('div');
            partLabel.className = 'gen-entry-detail-label';
            partLabel.textContent = part.label;
            const text = document.createElement('pre');
            text.textContent = part.text;
            details.append(partLabel, text);
          }
          toggle.addEventListener('click', event => {
            event.stopPropagation();
            const before = toggle.getBoundingClientRect().top;
            const open = details.hidden;
            details.hidden = !open;
            row.classList.toggle('is-open', open);
            toggle.setAttribute('aria-expanded', String(open));
            toggle.setAttribute('aria-label', (open ? 'Hide' : 'Show') + ' details, step ' + entryIndex + ': ' + entry.title);
            body.scrollTop += toggle.getBoundingClientRect().top - before;
          });
          row.append(main, details);
          if (wasOpen) {
            details.hidden = false;
            row.classList.add('is-open');
            toggle.setAttribute('aria-expanded', 'true');
            toggle.setAttribute('aria-label', 'Hide details, step ' + entryIndex + ': ' + entry.title);
          }
        } else {
          main.append(number, title);
          row.append(main);
        }
        if (previousRow && previousRow.parentNode === body) previousRow.replaceWith(row);
      }
      row._activityIndex = entryIndex;
      row.className = 'gen-entry' + (entry.current ? ' is-current' : ' is-complete') +
        (entry.virtual ? ' is-virtual' : '') + (isNew ? ' is-new' : '') +
        (row.classList.contains('is-open') ? ' is-open' : '');
      if (entry.source) state.rows.set(key, row); else state.virtualRow = row;
      const at = body.children[entryIndex - 1] || null;
      if (at !== row) body.insertBefore(row, at);
    }
    while (body.children.length > entries.length) body.lastElementChild.remove();
    for (const row of oldRows) {
      if (present.has(row._activityKey)) continue;
      if (row._activityKey === 'virtual-next-step') state.virtualRow = null;
      else state.rows.delete(row._activityKey);
    }
    if (state.follow) {
      if (el.isConnected && body.clientHeight) body.scrollTop = body.scrollHeight;
      else followWhenLaidOut();
    }
    else body.scrollTop = Math.min(oldScroll, body.scrollHeight);
    activity.classList.toggle('has-hidden-steps', body.scrollTop > 2);
    /* Keep following immediate: old rows visually settle upward while the scroll
       position is already correct. New rows have their own one-shot entrance. */
    if (motionOK && !expanded) {
      const shifts = [];
      for (const row of body.children) {
        if (!oldPositions.has(row._activityKey)) continue;
        const delta = oldPositions.get(row._activityKey) - row.getBoundingClientRect().top;
        if (Math.abs(delta) >= 1 && Math.abs(delta) < body.clientHeight * 2) shifts.push([row, delta]);
      }
      for (const [row, delta] of shifts) row._activityFlip = row.animate([
        {transform:'translateY(' + delta + 'px)'}, {transform:'translateY(0)'}
      ], {duration:170, easing:'cubic-bezier(0.2, 0.72, 0.25, 1)'});
    }
  };
  const schedule = () => {
    if (state.queued) return;
    state.queued = true;
    /* MutationObserver already batches a source update; render in the same
       microtask checkpoint so a new trajectory item makes the very next paint. */
    queueMicrotask(refresh);
  };
  state.refresh = schedule;
  body.addEventListener('scroll', () => {
    state.follow = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
    activity.classList.toggle('has-hidden-steps', body.scrollTop > 2);
  }, {passive:true});
  const toggleActivity = event => {
    if (activity.hidden || !source.children.length) return;
    const open = !activity.classList.contains('is-expanded');
    // Collapsed: the whole tray is the invitation. Expanded: only the header
    // collapses, so reading, selecting and opening details never closes it.
    if (!open && !hd.contains(event.target)) return;
    const fromHeight = body.getBoundingClientRect().height;
    // Each toggle owns a single measured animation; cancel a rapid previous one.
    for (const animation of body.getAnimations()) animation.cancel();
    activity.classList.toggle('is-expanded', open);
    hd.setAttribute('aria-expanded', String(open));
    arrow.textContent = open ? 'expand_less' : 'expand_more';
    const action = open ? 'Collapse activity' : 'Expand activity';
    hd.title = action;
    hd.setAttribute('aria-label', action);
    state.signature = '';
    if (!open) state.follow = true;
    refresh();
    window.SandpieScrollbar?.detach(body);
    body.scrollTop = open ? 0 : body.scrollHeight;
    const toHeight = body.getBoundingClientRect().height;
    // Animate the measured reveal; collapsed scroll restoration must stay immediate.
    if (open && Math.abs(toHeight - fromHeight) > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      body.animate([{height:fromHeight + 'px', overflow:'hidden'}, {height:toHeight + 'px', overflow:'hidden'}],
        {duration:240, easing:'cubic-bezier(0.2,0.72,0.25,1)', fill:'backwards'});
    }
  };
  activity.addEventListener('click', toggleActivity);
  hd.addEventListener('click', toggleActivity);
  const observer = new MutationObserver(records => {
    const mark = node => {
      const target = node.nodeType === 1 ? node : node.parentElement;
      if (!target) return;
      const call = target.closest('.msg.tool-call');
      if (call && source.contains(call)) state.entryCache.dirty.add(call);
      const note = target.closest('.lp-say');
      if (note && note.parentNode === source) state.entryCache.dirty.add(note);
    };
    for (const record of records) {
      mark(record.target);
      // Also invalidate cached nodes being re-inserted after editing elsewhere.
      for (const added of record.addedNodes) {
        mark(added);
        if (added.nodeType === 1) added.querySelectorAll('.msg.tool-call, .lp-say').forEach(mark);
      }
    }
    schedule();
  });
  observer.observe(source, {childList:true, subtree:true, characterData:true, attributes:true, attributeFilter:['class','open','data-fname','data-tc-target']});
  state.answer = () => {
    if (!el.classList.contains('gen-awaiting')) {
      state.follow = true;
      schedule();
      return;
    }
    el.classList.remove('gen-awaiting');
    el.classList.add('gen-answered');
    el.removeAttribute('aria-label');
    activity.classList.add('has-answer');
    state.follow = true;
    schedule();
  };
  if (activityNodes.length) state.refresh();
  return state;
}
function routeResponseActivity(target, el) {
  if (!target || !el || !target.querySelector || !el.classList) return false;
  if (!el.matches('.msg.lp-say, details.msg.think, .msg.tool-group')) return false;
  const reply = target.querySelector(':scope > .msg.assistant.gen-awaiting');
  const a = reply && reply._responseAnchor;
  if (!a || a.reply !== reply || !reply.contains(a.source)) return false;
  a.source.appendChild(el);
  a.refresh();
  return true;
}
function placeSteerAfterAnswers(el) {
  const host = el && el.parentNode;
  if (!host) return;
  let node = el.nextElementSibling, last = null;
  while (node && (node.matches('.msg.user, details.msg.think') || node.matches('.msg.assistant.gen-answered'))) {
    if (node.matches('.msg.assistant.gen-answered')) last = node;
    node = node.nextElementSibling;
  }
  if (last) host.insertBefore(el, last.nextSibling);
}
function settleResponseAnchors(host, stopped = false) {
  if (!host || !host.querySelectorAll) return;
  for (const el of host.querySelectorAll(':scope > .msg.assistant.gen-awaiting')) {
    const a = el._responseAnchor;
    const activity = a && a.activity;
    const bubble = el.querySelector(':scope > .bubble');
    const hasResponse = !!(bubble?.textContent?.trim() || bubble?.querySelector('img, table'));
    // Work with no answer is an unfinished turn however it ended (Stop, a provider
    // error, a crash): it reads "Stopped", exactly as the same turn does after reload.
    const isStopped = !!(a && !hasResponse && a.source.children.length);
    if (bubble && !hasResponse) bubble.remove();   // no empty answer strip under the trail
    if (activity) activity.classList.toggle('gen-stopped', isStopped);
    el.classList.toggle('gen-stopped', isStopped);
    if (a && a.wait) {
      a.wait.hidden = !a.count.textContent;
      a.wait.querySelector('.gen-wait-hint').textContent = isStopped ? 'Stopped' : 'Preparing response';
      a.wait.querySelector('.gen-sr-only').textContent = isStopped ? 'Stopped' : 'Preparing response';
    }
    el.classList.remove('gen-awaiting');
    el.removeAttribute('aria-label');
    if (!hasResponse && !(activity && activity.parentNode === el && a.source.children.length)) el.remove();
  }
  for (const activity of host.querySelectorAll('.gen-activity:not(.is-done)')) {
    activity.classList.add('is-done');
    if (activity._activityState) activity._activityState.refresh();
  }
}
class RoundRenderer {
  constructor(host, convMessages, isLocal = false, convId = null) {
    this.host = host;
    this.convMessages = convMessages;
    this.isLocal = isLocal;
    this.convId = convId;

    this.reply = null;
    this._streamReveal = false;

    this.content = '';
    this.displayed = '';
    this.pending = '';
    this.toolCalls = [];
    this.toolCallEls = [];
    this.toolDisplayed = [];
    this.toolPending = [];
    this.toolsShouldClose = false;
    this.drainTimer = null;
    this.pendingToolResultDiv = null;
    this.reasoning = '';
    this.thinkEl = null;
    this.thinkBody = null;
    this.thinkSummary = null;
    this.thinkStart = 0;
    this._thinkDone = false;
    this._anchor = ensureResponseAnchor(this.host);
  }

  startRound() {
    if (this.drainTimer) { clearTimeout(this.drainTimer); this.drainTimer = null; }
    this._flushAllPending();
    // The PREVIOUS round's bubble is created empty and only removed by endRound.
    // Any path that skips endRound (abort, a provider error that isn't retried)
    // leaves an empty assistant strip on screen, and startRound is where we lose
    // the last reference to it — so clear it here before taking a new one.
    // Checked after _flushAllPending, so genuinely-streamed text is never dropped.
    if (this.reply && !(this.content && this.content.trim()) && !this.reply.classList.contains('gen-awaiting')) this.reply.remove();
    // Created lazily by _ensureReply() only once there's real content to show, so
    // an empty <div class="msg assistant"> never sits in the DOM during generation
    // (cloud turns route content to the thinking box, so many rounds have none).
    this.reply = null;
    this._proseEl = null; this._proseText = '';   // lean: this round's progress note
    this.content = '';
    this.displayed = '';
    this.pending = '';
    this.toolCalls.length = 0;
    this.toolCallEls.length = 0;
    this.toolDisplayed.length = 0;
    this.toolPending.length = 0;
    this.toolsShouldClose = false;
    this.reasoning = '';
    this.thinkEl = null;
    this.thinkBody = null;
    this.thinkSummary = null;
    this._thinkNode = null;
    this.thinkStart = 0;
    this._thinkDone = false;
    this._streamReveal = false;
    this._ensureReply();
    this._liveT0 = 0;   // live render-rate window — reset per round (see _trackLiveRate)
    _setThinkingIcon(this.convId, false);
  }
  // A mid-stream provider error killed the previous attempt of this round after
  // some deltas already rendered; the worker is retrying the same round. Remove
  // the partial bubbles so the retry doesn't paint a duplicate copy of the text.
  retryRound() {
    // The turn's response anchor holds the WHOLE trail of earlier rounds: keep it and
    // drop only this round's partial answer text. A plain reply is this round's own.
    if (this.reply && this.reply._responseAnchor) {
      const b = this.reply.querySelector(':scope > .bubble');
      if (b) b.remove();
    } else if (this.reply) this.reply.remove();
    this.reply = null;
    if (this._proseEl) { this._proseEl.remove(); this._proseEl = null; }
    if (this.thinkEl) { this.thinkEl.remove(); this.thinkEl = null; }
    // Collect the registers holding this round's boxes BEFORE removing them, so
    // an emptied group can remove itself (tgUpdate) instead of lingering.
    const groups = new Set();
    for (const el of this.toolCallEls) if (el) { const g = el.closest('.msg.tool-group'); if (g) groups.add(g); el.remove(); }
    for (const g of groups) tgUpdate(g);
    this.startRound();
  }
  applyDelta(delta) {
    if (!delta) return;
    this._trackLiveRate(delta);
    // Intrinsic reasoners (DeepSeek/Kimi/GLM via OpenRouter) stream their chain
    // of thought as reasoning_content (or reasoning). Render it live, but never
    // fold it into this.content — it must not be replayed back to the model.
    const r = (typeof delta.reasoning_content === 'string' && delta.reasoning_content)
           || (typeof delta.reasoning === 'string' && delta.reasoning);
    if (r) this._appendReasoning(r);
    if (delta.content) {
      // Cloud turns force respond(): the ONLY visible reply is respond()'s text
      // (painted at round end from round.content). The model's own content is NOT
      // the reply — but it isn't thrown away either: fold it into the thinking box
      // like chain-of-thought, so nothing is lost, just tucked away collapsed.
      // Local models have no respond()/tool_choice, so they stream normally.
      if (this.isLocal) { this._finishThinking(); this._appendContent(delta.content); }
      else this._appendProse(delta.content);
    }
    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) this._applyToolCallDelta(tc);
    }
  }
  // Feed the live tok/s estimate (_rateAdd / _rateNow) with every character the
  // model streams: reply text, reasoning, and tool-call names and arguments (a
  // round that writes a file is almost all arguments). _liveT0/_liveChars stay as
  // "this round has started streaming" + its size, for the Android status.
  _trackLiveRate(delta) {
    let n = (typeof delta.content === 'string' ? delta.content.length : 0)
          + (typeof delta.reasoning_content === 'string' ? delta.reasoning_content.length : 0)
          + (typeof delta.reasoning === 'string' ? delta.reasoning.length : 0);
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const f = tc && tc.function;
        if (f) n += (typeof f.arguments === 'string' ? f.arguments.length : 0) + (typeof f.name === 'string' ? f.name.length : 0);
      }
    }
    if (n <= 0) return;
    const now = performance.now();
    if (!this._liveT0) { this._liveT0 = now; this._liveChars = 0; }
    this._liveChars += n;
    const s = convStreams.get(this.convId);
    if (!s) return;
    _rateAdd(s, n, now);
    if (now - (this._liveLastPaint || 0) < 250) return;   // repaint at most ~4x/s (the 1 s tick repaints too)
    this._liveLastPaint = now;
    _convChanged(s, 'rate');
  }
  endRound(finalContent, localeOverride, toolCalls) {
    // A working round (tool calls other than respond) already showed its note
    // (_revealProse) and paints no reply. Any other round's text was never shown: it
    // is the reply itself, or words around an old respond(), so it goes to the thinking
    // box, and the reply paints once below (no streamed text to redraw).
    if (!this.isLocal) {
      const working = Array.isArray(toolCalls) && toolCalls.some(tc => tc && tc.function && tc.function.name !== 'respond');
      if (working) { this._finishThinking(); this.toolsShouldClose = true; return; }
      if (this._proseEl) { this._proseEl.remove(); this._proseEl = null; }
      if (this._proseText && this._proseText.trim()) this._appendReasoning(this._proseText);
      this._proseText = '';
    }
    this._finishThinking();
    // CASE A - the reply from a respond()/cloud turn. The worker delivers the whole
    // ready answer in ONE hunk (cloud deltas go to the reasoning box, never into
    // this.content), so nothing was live-typed. Paint it ONCE, synchronously —
    // no typewriter reveal (removed 2026-09-02: the reveal re-ran the full
    // marked+DOMPurify render every drain tick, O(n²) on long replies).
    if (typeof finalContent === 'string' && finalContent && !(this.content && this.content.trim())) {
      // ONE-SHOT paint (2026-09-02): the reply arrives complete at round end, so
      // render it once — no typewriter reveal, no pending/drain churn. The old
      // reveal re-ran renderMd (marked+DOMPurify over ALL text) every 16-400ms
      // tick, O(n²) across the reveal; the full render now happens exactly once.
      this._streamReveal = false;
      this.content = finalContent;   // CANONICAL (English) — persisted/re-sent; never localized
      this.displayed = finalContent;
      this.pending = '';
      this.toolsShouldClose = true;
      // Language behavior is carried by the system-prompt "Reply language"
      // directive only: the reply is painted as authored,
      // once. No display-side translation layer.
      this._paintContent();
      this._unveilLadder();
      return;
    }
    // CASE B - anything already live-typed (local models, or completions that leaked
    // native tool-call tokens). Force-complete the typewriter tail now, synchronously
    // (see drain comments), then reconcile the authoritative final content.
    this._flushAllPending();
    if (typeof finalContent === 'string' && finalContent !== this.content) {
      this.content = finalContent;
      this.displayed = finalContent;
      this.pending = '';
      this._paintContent();
    }
    this.toolsShouldClose = true;
    this._scheduleDrain();

    if (this.reply && (!this.content || !this.content.trim()) && !this.reply.classList.contains('gen-awaiting')) {
      this.reply.remove();
      this.reply = null;
    }
  }

  bindMessage(msg, workerPersisted) {
    this.convMessages.push(msg);
    // Persist the just-committed round so a mid-turn crash can't lose it. When
    // the completions worker owns persistence (workerPersisted=true) the JSONL
    // is already written by it — no page timer needed. Fall back to the 1.2s
    // incremental save only when the worker couldn't append (no jsonl_path or
    // a write error), so nothing is ever lost.
    if (!workerPersisted) scheduleIncrementalSave(this.convId);
    // A steered mid-turn user message the worker just spliced into its loop and
    // echoed back. Bind it to the provisional bubble steerActive() already put on
    // screen (FIFO), or render one if none is pending; mark it reconciled so the
    // finally-block cleanup won't re-add it.
    if (msg.role === 'user' && msg._steer) {
      const s = convStreams.get(this.convId);
      const pend = s && s._pendingSteer && s._pendingSteer.find(p => !p.msg);
      if (pend) {
        pend.msg = msg;
        bindBubble(pend.el, msg);
        // drainSteers persisted/echoed _steer only AFTER putting this message
        // into the model history. That acknowledgement ends the pending state.
        pend.el.classList.remove('gen-steer-pending');
        pend.el.setAttribute('aria-label', 'Steering message received');
        // A steer that arrived while the model wrote its answer is answered by a NEW
        // block: it belongs after the answer it never saw (as stored history has it).
        placeSteerAfterAnswers(pend.el);
      }
      else bindBubble(addMsg('user', msg.content, this.host, true), msg);
      return;
    }
    if (msg.role === 'assistant') {
      this._boundMessage = msg;   // so tool boxes created later (leaked calls) can bind too
      if (this.reply) bindBubble(this.reply, msg);
      for (const el of this.toolCallEls) if (el) bindBubble(el, msg);
    } else if (msg.role === 'tool' && this.pendingToolResultDiv) {
      bindBubble(this.pendingToolResultDiv, msg);
      this.pendingToolResultDiv = null;
    }
  }
  markToolStarted(tc) {
    // respond() has no box (rendered as the reply bubble) — don't let the
    // no-box fallback build one for it.
    if (tc && tc.function && tc.function.name === 'respond') return;
    let idx = this.toolCalls.findIndex(t => t && t.id === tc.id);
    // No box for this call yet — happens when the model emitted its tool calls as
    // leaked/Hermes TEXT rather than structured streaming deltas, so _applyToolCallDelta
    // never ran. Build one now from the authoritative tc (id + name + arguments) so
    // the call — and its result in markToolDone — actually render. Without this the
    // tool executes and the model sees the output, but the user sees nothing.
    if (idx < 0 || !this.toolCallEls[idx]) {
      idx = this._ensureToolBox(tc);
      if (idx < 0) return;
    }
    this.toolCallEls[idx].classList.add('in-flight');
    renderTcRunning(this.toolCallEls[idx], tc.function.name, tc.function.arguments);
    tgUpdate(this.toolCallEls[idx].closest('.msg.tool-group'));
  }
  // Create a tool-call box for a call that never streamed as deltas. Returns its
  // index (or -1 if it can't be built). Mirrors _applyToolCallDelta's box setup.
  _ensureToolBox(tc) {
    if (!tc || !tc.function || !tc.function.name) return -1;
    const i = this.toolCalls.length;
    if (tc.function.name !== 'respond') this._revealProse();
    this.toolCalls[i] = { id: tc.id || '', type: 'function', function: { name: tc.function.name, arguments: tc.function.arguments || '' } };
    this.toolCallEls[i] = addMsg('tool-call', '→ ' + tc.function.name + '(', this.host);
    this.toolCallEls[i].dataset.fname = tc.function.name;
    this.toolCallEls[i].dataset.tcId = tc.id || '';
    this.toolDisplayed[i] = '';
    this.toolPending[i] = '';
    this._paintTool(i);
    if (this._boundMessage) bindBubble(this.toolCallEls[i], this._boundMessage);
    return i;
  }
  markToolDone(tcId, result, shot) {
    // respond(): the reply is already painted into the assistant bubble by
    // endRound (the worker set round.content to respond's text before round_end),
    // and respond has no tool box. Just drop any box that slipped through for this
    // id and stop — never fall through to the "attach to an in-flight box"
    // fallback below, which would staple this result onto a different tool.
    if (String(result || '').replace(/^\[r\d+\]\s*/, '').startsWith('respond:')) {
      const j = this.toolCalls.findIndex(t => t && t.id === tcId);
      if (j >= 0 && this.toolCallEls[j]) {
        const g = this.toolCallEls[j].closest('.msg.tool-group');
        this.toolCallEls[j].remove(); this.toolCallEls[j] = null;
        tgUpdate(g);   // an emptied group removes itself
      }
      return;
    }
    let idx = this.toolCalls.findIndex(t => t && t.id === tcId);
    let el = idx >= 0 ? this.toolCallEls[idx] : null;
    // Fallback: if the result's id doesn't match a tracked call (the executed
    // tool-call id can diverge from what streamed — e.g. leaked/normalized ids),
    // attach to the box that's still in-flight so the output is NEVER silently
    // dropped. Without this the tool runs, the model sees the result, and the
    // user sees an empty tool box.
    if (!el) {
      for (let k = this.toolCallEls.length - 1; k >= 0; k--) {
        if (this.toolCallEls[k] && this.toolCallEls[k].classList.contains('in-flight')) { el = this.toolCallEls[k]; idx = k; break; }
      }
    }
    if (el) {
      el.classList.remove('in-flight');
      const g = el.closest('.msg.tool-group');
      // Pace sample for the ETA: the gap between CONSECUTIVE call completions,
      // not the tool's own execution time — most tools finish in milliseconds,
      // while the real per-call cost is the model round-trip between calls
      // (timing only execution made every ETA round to 0s and never show).
      // The 2-minute cap keeps a stall/pause from poisoning the median, and
      // tgBreak clears lastDoneT so cross-turn idle gaps never enter. Live-only
      // by construction: history replay never passes through here.
      if (g && g._tgSt) {
        const st = g._tgSt, now = performance.now();
        if (st.lastDoneT && now - st.lastDoneT < 120000) {
          const durs = st.durs || (st.durs = []);
          durs.push((now - st.lastDoneT) / 1000);
          if (durs.length > 20) durs.shift();
        }
        st.lastDoneT = now;
      }
      renderTcDone(el, (idx >= 0 && this.toolCalls[idx] && this.toolCalls[idx].function.name) || el.dataset.fname, (idx >= 0 && this.toolCalls[idx] && this.toolCalls[idx].function.arguments) || undefined);
      tgUpdate(g);
    }
    const text = String(result || '');
    // Sentinel checks ignore the citable result-id tag ("[rN] ") the worker
    // prepends to tool results — it lands BEFORE "artifact:"/"image:".
    const sent = text.replace(/^\[r\d+\]\s*/, '');

    if (sent.startsWith('artifact:')) {
      const path = sent.slice('artifact:'.length);
      // DEFERRED to turn end (flushTurnArtifacts). A long run writes scratch
      // files, a rewrite, then the real thing -- rendering each one on arrival
      // buried the deliverable under its own dead ends, and dropped a card into
      // the middle of the reply. Collected here, deduped and filtered later.
      if (path) (this.pendingArtifacts = this.pendingArtifacts || []).push(path);
      return;
    }

    if (sent.startsWith('image:')) {
      // Path = everything after 'image:' up to the first newline — caption
      // branches append the caption on following lines after the bare path.
      const path = sent.slice('image:'.length).split('\n')[0].trim();
      if (path && el) appendToolResultImage(el, path, this.host);
      return;
    }

    if (sent.startsWith('todos:')) {
      const nl = sent.indexOf('\n');
      const json = sent.slice('todos:'.length, nl < 0 ? undefined : nl);
      let todos = null;
      try { todos = JSON.parse(json); } catch (_) {}
      // Fallback: missing/truncated 'todos:' JSON (torn JSONL read mid-append,
      // or a result cut past 30kB) renders the stream's restored checklist
      // instead of an empty box.
      if (!(todos && todos.length)) {
        const s = convStreams.get(this.convId);
        if (s && Array.isArray(s.todos) && s.todos.length) todos = s.todos;
      }
      if (todos) {
        // Attribute todos to the conversation that PRODUCED them (this renderer's
        // own conv), not whatever is active now — otherwise switching away as a
        // turn finishes (or background/side-panel generation) leaks the checklist
        // onto the active conversation.
        const s = convStreams.get(this.convId);
        if (s) s.todos = todos;
      }
      if (todos && el) renderTodos(el, todos, this.host);
      if (todos) tgOnTodos(this.host, todos);
      return;
    }

    if (sent.startsWith('answers:')) {
      // Answered ask questions — render a human-readable Q → A summary into the
      // box (the raw 'answers:[...]' JSON stays model-only).
      const nl = sent.indexOf('\n');
      const json = sent.slice('answers:'.length, nl < 0 ? undefined : nl);
      let answers = null;
      try { answers = JSON.parse(json); } catch (_) {}
      if (Array.isArray(answers) && answers.length && el) renderAnswers(el, answers, this.host);
      else if (el) appendToolResult(el, text, this.host);
      return;
    }
    // Show the full tool result — the user sees exactly what the model sees.
    if (el) appendToolResult(el, text, this.host);
    if (el && shot) appendToolResultShot(el, shot, this.host);
  }
  finalize() {

    if (this._streamReveal) {
      // A respond()/cloud reply is mid-typewriter-reveal: endRound enqueued it
      // into pending and the scheduled drain is already running to type it out. This
      // turn is terminal - nothing after it starves the drain - so just let the
      // reveal finish on its own. Do NOT flush or cancel the scheduled drain.
      this._streamReveal = false;
      this._scheduleDrain();
      return;
    }
    if (this.drainTimer) { clearTimeout(this.drainTimer); this.drainTimer = null; }
    this.toolsShouldClose = true;
    this._flushAllPending();
    this._finishThinking();
    // Full markdown render deferred from local inference — do it once now, then scroll.
    if (this.isLocal && this.reply && this.displayed) {
      streamDiff(responseBubble(this.reply), renderMd(this.displayed));
      hydrateLocalRefs(this.reply);
    }
    if (this.isLocal) {
      const sh = this._scrollHost();
      if (sh && shouldAutoScroll(sh)) requestAnimationFrame(() => { sh.scrollTop = sh.scrollHeight; });
    }
  }

  _appendReasoning(chunk) {
    if (!this.thinkEl) this._createThinkBox();
    this.reasoning += chunk;
    // Append-only paint: keep ONE text node and appendData each chunk. The old
    // `thinkBody.textContent = this.reasoning` re-serialized the WHOLE reasoning
    // on every delta — O(n) per delta = O(n²) per stream, the main-thread bottleneck
    // at high token rates. Plain text node: no markdown/KaTeX by design.
    if (!this._thinkNode || this._thinkNode.parentNode !== this.thinkBody) {
      this._thinkNode = document.createTextNode('');
      this.thinkBody.appendChild(this._thinkNode);
    }
    this._thinkNode.appendData(chunk);
    const sh = this._scrollHost();
    if (sh && shouldAutoScroll(sh)) sh.scrollTop = sh.scrollHeight;
  }
  _createThinkBox() {
    this.thinkStart = performance.now();
    const det = document.createElement('details');
    det.className = 'msg think';
    det.open = false;
    const sum = document.createElement('summary');
    sum.innerHTML = 'Thinking ' + REPL_LOADER();
    const body = document.createElement('div');
    body.className = 'think-body';
    det.appendChild(sum);
    det.appendChild(body);
    // Sit the box just above this round's reply bubble so thinking reads first.
    _setThinkingIcon(this.convId, true);
    const anchor = this.reply && this.reply._responseAnchor;
    if (anchor && this.reply.contains(anchor.source)) {
      // Live Bubble: the round's reasoning belongs to the turn's trail (kept, not
      // listed), exactly where a reload puts the saved reasoning.
      anchor.source.appendChild(det);
    } else if (this.reply && this.reply.parentNode) {
      this.reply.parentNode.insertBefore(det, this.reply);
    } else {
      appendContent(this.host, det);
    }
    this.thinkEl = det;
    this.thinkBody = body;
    this.thinkSummary = sum;
    this._thinkNode = null;
  }
  _finishThinking() {
    if (!this.thinkEl || this._thinkDone) return;
    this._thinkDone = true;
    // A box with no thinking in it is just an empty strip on screen. Providers do
    // emit reasoning deltas that are only whitespace (or a lone newline), and
    // _appendReasoning creates the box on the first one — so the box can outlive
    // having anything to show. Drop it instead of finishing it.
    if (!this.reasoning || !this.reasoning.trim()) {
      this.thinkEl.remove();
      this.thinkEl = null;
      this.thinkBody = null;
      this.thinkSummary = null;
      _setThinkingIcon(this.convId, false);
      return;
    }
    const secs = Math.round((performance.now() - this.thinkStart) / 1000);
    this.thinkSummary.textContent = secs > 0 ? ('Thought for ' + secs + 's') : 'Thought';
    this.thinkEl.classList.add('done');
    _setThinkingIcon(this.convId, false);
    this.thinkEl.open = false;
  }

  // Lean harness: the model's own words in a working round are its progress note.
  // The text is held, not shown, while it streams: only when the round starts a real
  // tool call (_revealProse, from the tool-box paths) does it appear, whole, with the
  // reply's pop-in, right before that call. A round that ends in respond() or plain
  // text never shows it (endRound), so the reply never redraws over streamed text.
  _appendProse(chunk) {
    this._proseText = (this._proseText || '') + chunk;
    if (this._proseEl && this._proseEl.isConnected) {   // already revealed: late words join it
      (this._proseEl.querySelector(':scope > .bubble') || this._proseEl).innerHTML = renderMd(this._proseText.trim());
    }
  }
  _revealProse() {
    if (this._proseEl || this.isLocal) return;
    const t = (this._proseText || '').trim();
    if (!t) return;
    const el = lpProseEl(this.host, true);
    const b = el.querySelector(':scope > .bubble') || el;
    b.innerHTML = renderMd(t);
    void b.offsetWidth;            // commit the hidden state before playing (as _unveilLadder)
    el.classList.add('lp-in');
    setTimeout(() => el.classList.remove('lp-in'), 500);
    this._proseEl = el;
  }
  _appendContent(chunk) {

    this.content += chunk;
    this.pending += chunk;
    this._scheduleDrain();
  }
  // Create the assistant reply div on demand. Never called for empty content, so
  // the DOM never holds an empty <div class="msg assistant">.
  _ensureReply() {
    if (this.reply && this.reply.parentNode) return this.reply;
    this._anchor = ensureResponseAnchor(this.host);
    this.reply = this._anchor ? this._anchor.reply : addMsg('assistant', '', this.host);
    if (this._boundMessage) bindBubble(this.reply, this._boundMessage);
    return this.reply;
  }
  // Line Ladder unveil — stagger-reveal the top-level blocks of a freshly
  // painted respond() reply. Pure visual overlay on the already-rendered DOM:
  // no re-render, no layout properties animated. Blocks = direct children of
  // the bubble; a <table> (or <pre>) adopts the sibling right before it so a
  // table never detaches from its intro/caption line. Lists reveal as ONE
  // block (per-<li> staggering made bullets appear detached from markers).
  // Idempotent: re-entry while a reveal runs finishes it instantly first.
  _unveilLadder() {
    const el = this.reply;
    if (!el || !el.isConnected) return;
    if (this._llTimer) { clearTimeout(this._llTimer); this._llTimer = null; }
    el.classList.remove('ll-play');
    const bubble = responseBubble(el);
    const kids = Array.from(bubble.children);
    if (kids.length < 2) return;                       // single-block reply: nothing to ladder
    const groups = [];
    for (const k of kids) {
      const prev = groups[groups.length - 1];
      if (prev && (k.tagName === 'TABLE' || k.tagName === 'PRE') && !prev._llKeep) {
        prev.appendChild(k); prev._llKeep = true;      // table/pre travels with its intro
      } else {
        const g = document.createElement('div');
        g.className = 'll-block';
        bubble.replaceChild(g, k); g.appendChild(k);
        groups.push(g);
      }
    }
    const STEP = 120;
    groups.forEach((g, i) => { g.style.setProperty('--ll-d', (i * STEP) + 'ms'); });
    void bubble.offsetWidth;                           // commit hidden state before playing
    el.classList.add('ll-play');
    this._llTimer = setTimeout(() => {
      this._llTimer = null;
      el.classList.remove('ll-play');
      for (const g of groups) {                        // unwrap: restore original DOM
        while (g.firstChild) bubble.insertBefore(g.firstChild, g);
        g.remove();
      }
    }, groups.length * STEP + 450);
  }
  _paintContent() {
    // Nothing to show yet → don't materialize an empty bubble; drop a stale empty one.
    if (!this.displayed) {
      if (this.reply && !(this.content && this.content.trim()) && !this.reply.classList.contains('gen-awaiting')) { this.reply.remove(); this.reply = null; }
      return;
    }
    this._ensureReply();
    if (this._anchor) this._anchor.answer();
    if (this.isLocal) {
      // Skip marked+DOMPurify per token — main thread stays free for GPU inference.
      // Full markdown render happens once in finalize() when generation is done.
      const bubble = responseBubble(this.reply);
      streamDiff(bubble, `<div>${this.displayed}</div>`);
      return;
    }
    streamDiff(responseBubble(this.reply), renderMd(this.displayed));
    hydrateLocalRefs(this.reply);
  }
  _applyToolCallDelta(tc) {
    const i = tc.index || 0;
    if (!this.toolCalls[i]) {
      this.toolCalls[i] = { id: '', type: 'function', function: { name: '', arguments: '' } };
    }
    if (tc.id) this.toolCalls[i].id = tc.id;
    if (tc.function?.name) this.toolCalls[i].function.name += tc.function.name;
    if (tc.function?.arguments) this.toolCalls[i].function.arguments += tc.function.arguments;
    if (!this.toolCalls[i].function.name) return;
    // respond() is never drawn as a tool box — its text renders as the assistant
    // reply bubble (endRound). Bail before creating a box so no raw {"text":…}
    // JSON flashes on screen. The prefix test also covers partially-streamed names
    // ("r","re"…); r-prefixed real tools (read_file/recall/remember) diverge within
    // a char or two and get their box then, a sub-frame later.
    { const nm = this.toolCalls[i].function.name;
      if (nm === 'respond' || 'respond'.startsWith(nm)) return; }
    if (!this.toolCallEls[i]) {
      this._revealProse();   // lean: this round is working, so its note goes up first

      this.toolCallEls[i] = addMsg('tool-call', '→ ' + this.toolCalls[i].function.name + '(', this.host);
      this.toolCallEls[i].dataset.fname = this.toolCalls[i].function.name;
      this.toolCallEls[i].dataset.tcId = this.toolCalls[i].id;
      this.toolDisplayed[i] = '';
      this.toolPending[i] = '';
    }
    // The box is created on the first delta that carries a name; the id can arrive
    // in a later delta. Keep dataset.tcId in sync so the tool_result (matched by
    // id) still finds this box instead of silently dropping the output.
    if (this.toolCalls[i].id && this.toolCallEls[i].dataset.tcId !== this.toolCalls[i].id) {
      this.toolCallEls[i].dataset.tcId = this.toolCalls[i].id;
    }
    // Same for the name: it can stream in pieces, and the register's planning
    // filter (tc-plan) keys off dataset.fname — keep it current.
    if (this.toolCallEls[i].dataset.fname !== this.toolCalls[i].function.name) {
      this.toolCallEls[i].dataset.fname = this.toolCalls[i].function.name;
      tgUpdate(this.toolCallEls[i].closest('.msg.tool-group'));
    }
    if (tc.function?.arguments) {
      this.toolPending[i] = (this.toolPending[i] || '') + tc.function.arguments;
      this._scheduleDrain();
    }
    if (!this.toolCallEls[i].classList.contains('in-flight')) {
      renderTcPreparing(this.toolCallEls[i], this.toolCalls[i].function.name, this.toolCalls[i].function.arguments);
    }
  }
  _scheduleDrain() {
    if (this.drainTimer != null) return;
    // Cloud replies are painted ONE-SHOT at endRound (no typewriter), so on cloud
    // the drain only trickles tool-call args into their boxes (cheap: JSON.parse +
    // escape, no marked/DOMPurify). Local inference still streams content through
    // here and defers markdown to finalize (_paintContent), so its drains are cheap
    // too. The growth-stretched interval stays as a safety valve for long arg streams.
    const n = this.isLocal ? 0 : this.displayed.length;
    const delay = n > 120000 ? 400 : n > 40000 ? 200 : n > 12000 ? 80 : 16;
    this.drainTimer = setTimeout(() => this._drainTick(), delay);
  }
  _drainTick() {
    this.drainTimer = null;
    let anyPending = false;

    const scrollHost = this._scrollHost();
    const stick = shouldAutoScroll(scrollHost);

    if (this.pending.length > 0) {
      if (this.isLocal) {
        // Local inference: tokens arrive steadily one-by-one, no burst — show all at once.
        // The /30 trickle was designed for bursty cloud streams; here it just delays display.
        this.displayed += this.pending;
        this.pending = '';
      } else {
        const n = Math.max(1, Math.ceil(this.pending.length / 30));
        this.displayed += this.pending.slice(0, n);
        this.pending = this.pending.slice(n);
        if (this.pending.length > 0) anyPending = true;
      }
      this._paintContent();
    }

    for (let i = 0; i < this.toolPending.length; i++) {
      const buf = this.toolPending[i];
      if (!buf || buf.length === 0) continue;
      const n = Math.max(1, Math.ceil(buf.length / 30));
      this.toolDisplayed[i] = (this.toolDisplayed[i] || '') + buf.slice(0, n);
      this.toolPending[i] = buf.slice(n);
      this._paintTool(i);
      if (this.toolPending[i].length > 0) anyPending = true;
    }
    this._appendCloseParensIfReady();

    if (scrollHost && stick && !this.isLocal) scrollHost.scrollTop = scrollHost.scrollHeight;
    if (anyPending) this._scheduleDrain();
  }

  _scrollHost() {
    return climbScrollEl(this.reply || this.host);
  }

  _flushAllPending() {

    if (this.pending.length > 0) {
      this.displayed += this.pending;
      this.pending = '';
      this._paintContent();
    }

    for (let i = 0; i < this.toolPending.length; i++) {
      const buf = this.toolPending[i] || '';
      if (buf.length > 0) {
        this.toolDisplayed[i] = (this.toolDisplayed[i] || '') + buf;
        this.toolPending[i] = '';
        this._paintTool(i);
      }
    }
    this._appendCloseParensIfReady();
  }
  _paintTool(i) {
    if (!this.toolCallEls[i] || !this.toolCalls[i]) return;
    const tc = this.toolCalls[i];
    const box = buildToolBox(tc.function.arguments, tc.function.name);
    const expanded = this.toolCallEls[i].querySelector('.tc-expanded');
    if (expanded) {

      const existingBox = expanded.querySelector('.tool-box');
      const existingSep = existingBox ? existingBox.querySelector('.tool-sep') : null;
      // Preserve whatever result was already appended — plain text, image, or the
      // todos checklist card — so a re-paint of the args doesn't wipe it.
      const existingResult = existingBox ? existingBox.querySelector('.tool-result, .tool-result-image, .tool-todos') : null;
      expanded.innerHTML = '';
      expanded.appendChild(box);
      if (existingSep) box.appendChild(existingSep);
      if (existingResult) box.appendChild(existingResult);
    }
  }
  _appendCloseParensIfReady() {
    if (!this.toolsShouldClose) return;
    for (let i = 0; i < this.toolCallEls.length; i++) {
      const el = this.toolCallEls[i];
      if (!el || el._tcClosed) continue;
      if ((this.toolPending[i] || '').length === 0) {
        el._tcClosed = true;
      }
    }
  }
}


/* =============================================================================
   UI + page glue moved out of sandpie-test.html. These were page-inline globals
   that this module already consumed (renderMd, scroll tracking, the chat input,
   the side-by-side panel, the bubble context menu, flight resume, the system
   prompt). Consolidating them here keeps the host page thin and the conversation
   surface self-contained.

   NOTE: the shared conversation STATE (messages / convStreams / convLastViewed /
   activeConvId) intentionally stays host-global in sandpie-test.html — other
   modules (artifacts, context, augmentations, mobile) read it as bare globals,
   so it can't live solely in this module.
   ============================================================================= */

/* ---- markdown rendering ---- */
function dedentPreBlocks(html) {
  const wrap = document.createElement('div');
  wrap.innerHTML = html;
  for (const pre of wrap.querySelectorAll('pre')) {
    const root = pre.querySelector('code') || pre;
    const original = root.textContent;
    if (!original) continue;
    const lines = original.split('\n');
    let minIndent = Infinity;
    for (const line of lines) {
      if (!line.trim()) continue;
      const m = line.match(/^[ \t]*/);
      if (m && m[0].length < minIndent) minIndent = m[0].length;
    }
    if (!isFinite(minIndent) || minIndent === 0) continue;
    root.textContent = lines.map(
      l => l.length >= minIndent ? l.slice(minIndent) : l,
    ).join('\n');
  }
  return wrap.innerHTML;
}
// Pull LaTeX math out of the RAW text before markdown so marked/DOMPurify can't
// mangle it (underscores, backslashes, $$ blocks). Code spans (fenced ``` and
// inline `…`) are left verbatim, so "$x$" inside code stays literal. Each math
// span becomes a private-use-char placeholder that survives marked + DOMPurify as
// plain text; renderMd swaps in the KaTeX HTML afterwards. Delimiters: $$…$$ and
// \[…\] (display), \(…\) and $…$ (inline). The $…$ rule forbids a space just
// inside the delimiters so prices like "$5 and $10" aren't captured.
const _MATH_SENTINEL = '';
function _extractMath(text) {
  const math = [];
  const stash = (latex, display, raw) => {
    const ph = _MATH_SENTINEL + 'KX' + math.length + _MATH_SENTINEL;
    math.push({ ph, latex: latex.trim(), display, raw });
    return ph;
  };
  const parts = String(text).split(/(```[\s\S]*?```|`[^`\n]*`)/g);
  for (let i = 0; i < parts.length; i += 2) {          // even indices = non-code text
    let s = parts[i];
    if (!s || (s.indexOf('$') < 0 && s.indexOf('\\(') < 0 && s.indexOf('\\[') < 0)) continue;
    s = s.replace(/\$\$([\s\S]+?)\$\$/g, (full, m) => stash(m, true, full));
    s = s.replace(/\\\[([\s\S]+?)\\\]/g, (full, m) => stash(m, true, full));
    s = s.replace(/\\\(([\s\S]+?)\\\)/g, (full, m) => stash(m, false, full));
    s = s.replace(/(?<![\\$])\$(?!\s)([^$\n]*?[^$\n\s])\$(?!\d)/g, (full, m) => stash(m, false, full));
    parts[i] = s;
  }
  return { text: parts.join(''), math };
}
const _escHtml = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const renderMd = text => {
  if (typeof DOMPurify === 'undefined' || typeof marked === 'undefined') {
    // Defer rendering until libraries are loaded
    return '&lt;div class="pending"&gt;Loading...&lt;/div&gt;';
  }
  const { text: pretext, math } = _extractMath(text);
  let html = DOMPurify.sanitize(dedentPreBlocks(marked.parse(pretext)));
  // Swap each placeholder for KaTeX HTML (generated by KaTeX, trust:false ⇒ safe;
  // inserted post-sanitize so DOMPurify doesn't strip KaTeX's markup). Falls back
  // to the escaped source if KaTeX isn't loaded or the LaTeX is invalid.
  for (const m of math) {
    let rep;
    if (typeof katex !== 'undefined') {
      try { rep = katex.renderToString(m.latex, { displayMode: m.display, throwOnError: false, output: 'htmlAndMathml' }); }
      catch (_) { rep = _escHtml(m.raw); }
    } else {
      rep = _escHtml(m.raw);
    }
    html = html.split(m.ph).join(rep);
  }
  return html;
};

/* ---- scroll tracking (auto-stick to bottom unless the user scrolls up) ---- */
const _scrollLocked = new Set();
// The scroll container of a pane is its .conv-host when a conversation is
// mounted; fall back to the pane itself (home screen / nothing mounted).
function paneScrollEl(pane) {
  if (!pane) return null;
  const host = pane.querySelector(':scope > .conv-host');
  return host || pane;
}
// The pinned bottom cluster of a pane: the command-output panel (when shown) and
// the sticky composer. Everything else — the conv-host, home lists, stray error
// bubbles — must go ABOVE it, so this returns the first node of the cluster to
// insert before. Returns null for a .conv-host (no cluster; plain append).
function paneBottomAnchor(pane) {
  if (!pane || !pane.querySelector) return null;
  return pane.querySelector(':scope > .cmd-output') || pane.querySelector(':scope > .msg-timer-slot') || pane.querySelector(':scope > .composer');
}
// Append content into a target that may be a PANE (#messages / #messagesSide)
// rather than a .conv-host. A pane's last children are the command panel and the
// sticky composer, so a bare appendChild there renders the node BELOW the composer
// — which is how errors and banners used to escape the message column.
function appendContent(target, el) {
  if (!target || !el) return el;
  const anchor = paneBottomAnchor(target);
  if (anchor) target.insertBefore(el, anchor);
  else if (routeResponseActivity(target, el)) return el;
  else target.appendChild(el);
  return el;
}
// Climb from any element to the scroll container that holds it (.conv-host,
// else the pane mapped through paneScrollEl).
function climbScrollEl(el) {
  while (el && !(el.classList && el.classList.contains('conv-host')) && el.id !== 'messages' && el.id !== 'messagesSide') {
    el = el.parentNode;
  }
  if (!el) return null;
  if (el.classList && el.classList.contains('conv-host')) return el;
  return paneScrollEl(el);
}
function isAtBottom(el) { return el.scrollHeight - el.scrollTop - el.clientHeight <= 2; }
function lockScroll(el) { if (el) _scrollLocked.add(el); }
function unlockScroll(el) { if (el) _scrollLocked.delete(el); }
function shouldAutoScroll(el) { return _scrollLocked.has(el); }

const NN_SVG_INLINE = '<svg viewBox="0 0 24 24" class="ripple"><circle cx="12" cy="12" r="1.2" class="r-c"/><circle cx="12" cy="12" r="4" class="r r1"/><circle cx="12" cy="12" r="7" class="r r2"/><circle cx="12" cy="12" r="10" class="r r3"/></svg>';

let thoughtsVisible = false;
function toggleThoughts() {
  // The class flip makes every hidden .msg.think take real space. Most boxes sit
  // ABOVE the current view, so the transcript grows upward.
  //
  // Anchoring is handled by ONE of two paths, chosen per pane:
  //  - NATIVE: browsers with overflow-anchor support and a host not mid-stream
  //    (.sp-streaming) let the BROWSER pin the viewport (measured 0px drift).
  //    Any manual correction here DOUBLES the shift — trust it, touch nothing.
  //  - MANUAL: Safari (no overflow-anchor) and streaming hosts (overflow-anchor:
  //    none) get a synchronous pin of the first visible non-think message, PLUS
  //    a settle window that re-applies the same deltas while async content
  //    (artifact iframes, KaTeX, images) finishes growing — cancelled at the
  //    instant the user scrolls.
  // A host at the bottom (or scroll-locked while a turn streams) always STAYS at
  // the bottom, waiting for the next turn.
  const _nativeOK = (() => { try { return typeof CSS !== 'undefined' && CSS.supports('overflow-anchor', 'auto'); } catch (_) { return false; } })();
  const atBottom = h => h.scrollHeight - h.scrollTop - h.clientHeight <= 2;
  const pins = [];          // {host, anchor|null, anchorTop, scrollTop} — manual re-anchor
  const follows = [];       // hosts that must stay at the bottom
  for (const pane of [$('#messages'), $('#messagesSide')]) {
    if (!pane) continue;
    const h = pane.querySelector(':scope > .conv-host');
    if (!h || !h.isConnected || h.clientHeight === 0) continue;   // hidden pane: skip
    let nativeHere = _nativeOK;
    if (nativeHere) { try { nativeHere = getComputedStyle(h).overflowAnchor !== 'none'; } catch (_) {} }
    if (nativeHere) continue;   // the browser already pins this host
    if (atBottom(h) || shouldAutoScroll(h)) { follows.push(h); continue; }
    const hr = h.getBoundingClientRect();
    let anchor = null, anchorTop = 0;
    for (const c of h.children) {
      if (c.classList && c.classList.contains('think')) continue;
      const r = c.getBoundingClientRect();
      if (r.bottom > hr.top + 1 && r.top < hr.bottom - 1) { anchor = c; anchorTop = r.top; break; }
    }
    pins.push({ host: h, anchor, anchorTop, scrollTop: h.scrollTop });
  }

  // Turning thoughts ON re-opens every FINISHED box the user had expanded before
  // hiding — their full old bodies would flash for a frame on this very event.
  // Collapse them pre-flip (one click re-expands); the live box keeps its state.
  // Measured BEFORE the flip so the deltas below also absorb the collapse shrink.
  if (!thoughtsVisible) {
    document.querySelectorAll('.msg.think[open].done').forEach(b => { b.open = false; });
  }

  thoughtsVisible = !thoughtsVisible;
  document.body.classList.toggle('thoughts-visible', thoughtsVisible);
  document.querySelectorAll('.msg-timer .mt-nn').forEach(el => {
    el.classList.toggle('on', thoughtsVisible);
    el.title = thoughtsVisible ? 'Hide thoughts' : 'Show thoughts';
  });

  // Synchronous re-anchor in the SAME task (exact even without native anchoring).
  let needSettle = false;
  for (const p of pins) {
    if (p.anchor) {
      const d = p.anchor.getBoundingClientRect().top - p.anchorTop;
      if (Math.abs(d) > 0.5) { p.host.scrollTop += d; needSettle = true; }
    } else {
      p.host.scrollTop = p.scrollTop;   // nothing visible to anchor to — hold the offset
      needSettle = true;
    }
  }
  for (const h of follows) if (!atBottom(h)) h.scrollTop = h.scrollHeight;

  // Settle window: async layout (iframes/images/KaTeX) can keep growing the
  // transcript AFTER the flip. Re-apply the same deltas until stable; cancel at
  // the first USER scroll. Listeners attach after the writes above, so our own
  // scrollTop changes don't cancel it.
  if (needSettle || follows.length) {
    let own = false, cancelled = false;
    const cbs = [];
    for (const h of [...pins.map(p => p.host), ...follows]) {
      const f = () => { if (!own) cancelled = true; };
      h.addEventListener('scroll', f, { passive: true });
      cbs.push([h, f]);
    }
    const done = () => { for (const [h, f] of cbs) h.removeEventListener('scroll', f); };
    const step = d => setTimeout(() => {
      if (cancelled) { done(); return; }
      own = true;
      let still = false;
      for (const p of pins) {
        if (p.anchor) { const dd = p.anchor.getBoundingClientRect().top - p.anchorTop; if (Math.abs(dd) > 0.5) { p.host.scrollTop += dd; still = true; } }
        else { p.host.scrollTop = p.scrollTop; still = true; }
      }
      for (const h of follows) if (!atBottom(h)) { h.scrollTop = h.scrollHeight; still = true; }
      own = false;
      if (still) step(Math.min(d * 2, 400)); else done();
    }, d);
    step(32);
  }
}

/* ---- system prompt (editable, localStorage-cached; + optional skills block) ---- */
// opts (all optional; the send path's frozen prompt uses them, see _stableConfig):
//   startedAt — the conversation's creation time, for the date line (default now)
//   reuse     — { skills } a skills block built earlier, used instead of re-scanning
//   parts     — an object the built skills block is written to (parts.skills)
// Everything the prompt is built from must be loaded first. Memory, config, routines and
// every skill's SKILL.md are read from local copies that this page load's first sync brings
// down (dropbox.js EXEMPT_PREFIXES / isExemptRel). A prompt built before that sync finished
// was frozen half-formed for the whole conversation (2026-11-19: every skill reported as
// "no SKILL.md", no skills offered). So a build waits for the first sync to finish, success
// or failure (Sandpie.initialSyncDone; with no sync provider it is the boot flag).
let _promptInputsP = null;
function _promptInputsReady() {
  const done = () => { try { return typeof Sandpie === 'undefined' || !Sandpie.initialSyncDone || Sandpie.initialSyncDone(); } catch (_) { return true; } };
  if (done()) return Promise.resolve();
  if (_promptInputsP) return _promptInputsP;
  _promptInputsP = new Promise((resolve) => {
    const t0 = Date.now(); let told = false;
    const tick = () => {
      if (done()) { _promptInputsP = null; resolve(); return; }
      if (!told && Date.now() - t0 > 1500) {
        told = true;
        try { if (window.opfs && opfs._toast) opfs._toast('Finishing the sync before starting — your message goes out as soon as it is done', 6000); } catch (_) {}
      }
      setTimeout(tick, 150);
    };
    tick();
  });
  return _promptInputsP;
}
async function buildSystemPrompt(convMessages, localizeTarget, opts) {
  opts = opts || {};
  await _promptInputsReady();
  // The system prompt is an editable value cached in localStorage (Settings →
  // System prompt) — NOT a synced or browsable OPFS file. The single DEFAULT
  // literal lives in system-prompt.js (SandpieSystemPrompt.DEFAULT); the
  // fallback below only honors a stored prompt if that module somehow missed.
  // LITE MODE: minimal system prompt (no skills, no memories, no base prompt).
  // The reply-language directive below still applies (it is appended after this).
  const _liteCid = opts.convId || null;   // the chat this prompt is for, never the focused one
  let content;
  if (_liteCid && _liteOn(_liteCid)) {
    // LITE MODE: minimal system prompt (no skills, no memories, no base prompt).
    // The reply-language directive below still applies (it is appended after this).
    content = 'You are sandpie, a fast assistant in FAST mode. Answer directly, concisely and completely. '
      + 'You have NO tools in this mode: if the request needs files, code execution, web/search or any tool, say so in one short line and tell the user to press the FAST-mode bolt icon (next to the composer) to turn it off. '
      + 'Do not invent tool results.';
  } else {
    content = (typeof SandpieSystemPrompt !== 'undefined' && SandpieSystemPrompt.get)
      ? await SandpieSystemPrompt.get()
      : (localStorage.getItem('sandpie-system-prompt') || '');   // the DEFAULT literal lives only in SandpieSystemPrompt (this branch is unreachable — the module always loads first)
  }
  // The conversation's START date, prepended. Not today's date and not the time:
  // this line sits at byte ~0 of every request and the prompt is frozen for the
  // whole conversation (provider prompt-caching only works on a byte-stable
  // prefix), so it must stay true however long the conversation runs. The real
  // date and time ride in the ephemeral clock line the worker appends at the END
  // of each request, where they can't invalidate anything.
  try {
    let at = opts.startedAt ? new Date(opts.startedAt) : new Date();
    if (!Number.isFinite(at.getTime())) at = new Date();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const stamp = at.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    content = 'This conversation started on ' + stamp + (tz ? ' (' + tz + ')' : '') + '. The current date and time arrive with each request.\n\n' + content;
  } catch (_) {}
  const _lite = !!(_liteCid && _liteOn(_liteCid));
  // Optional capability: context.js appends the skills block (enforced skill
  // index + an instruction telling the model to fetch a skill via the load_skill
  // tool when relevant). Module absent ⇒ plain memory prompt.
  if (!_lite && typeof SandpieContext !== 'undefined' && SandpieContext.skillBlock) {
      // Plugin connections and account entitlements can change between sends.
      // Re-scan only this dynamic block; other cached prompt parts remain reusable.
      let sk = null;
    if (sk == null) {
      try { sk = await SandpieContext.skillBlock(convMessages); }
      catch (e) { console.warn('[sandpie] skills block failed:', e); sk = ''; }
    }
    if (opts.parts) opts.parts.skills = sk;
    content += sk;
  }
  // Optional capability: mindframe.js appends a Stage-0 AWARENESS directive that
  // forces the model to scan the prompt into nouns/verbs (and research unknown
  // nouns) before acting. Returns '' when the toggle is off ⇒ no behavior change.
  if (!_lite && typeof SandpieMindframe !== 'undefined' && SandpieMindframe.systemBlock) {
    try { content += SandpieMindframe.systemBlock(convMessages); }
    catch (e) { console.warn('[sandpie] mindframe block failed:', e); }
  }
  // Optional capability: memory.js injects durable facts (sandpie/memory/*.md),
  // TIERED: standing user/feedback in full, active-project facts promoted up to a
  // budget, the rest as a one-line index (recall() expands). Consolidation is
  // deterministic and event-driven off memory writes — nothing per-turn here.
  if (!_lite && typeof SandpieMemory !== 'undefined' && SandpieMemory.systemBlock) {
    // Context for tiered injection: the latest user message (keyword activation) +
    // the files touched recently (path activation) decide which project's memories
    // get promoted to full this turn (the rest are indexed). Both best-effort.
    let memCtx = {};
    try {
      const lastUser = [...(convMessages || [])].reverse().find(m => m && m.role === 'user');
      const c = lastUser && lastUser.content;
      memCtx.message = typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => (p && p.text) || '').join(' ') : '';
    } catch (_) {}
    // Use THIS conversation's touched files (getConvPaths), NOT the global recent-paths
    // accumulator — in a fresh chat the global list is full of past-conversation work and
    // would wrongly activate every project. Conversation-scoped = empty on a new chat, so
    // only the current message drives activation until this chat actually touches files.
    try { if (typeof SandpieAugmentations !== 'undefined' && SandpieAugmentations.getConvPaths) memCtx.paths = SandpieAugmentations.getConvPaths(_liteCid); } catch (_) {}
    try { const mb = await SandpieMemory.systemBlock(memCtx); if (opts.parts) opts.parts.memories = mb; content += mb; }
    catch (e) { console.warn('[sandpie] memory block failed:', e); }
  }
  // NOTE: the augmentations block (Recent paths) is no longer appended here.
  // That list reshuffles on every tool call, which churned the system prompt —
  // the cached-prefix killer. It now travels in config.volatileContext and is
  // injected by the worker at the END of each request instead.
  // Reply-language directive: the session's Reply language (Account picker). There is no
  // translation layer (localize is null since the display-side translator was removed), so
  // the model writes user-facing text in that language itself. The text is stable per
  // language, so prompt caching survives.
  try {
    const _rl = _replyLocale();
    const _nm = (_rl && _rl.name) || 'English';
    const _cd = (_rl && _rl.code) || 'en';
    content += "\n\n## Reply language: " + _nm + "\n"
      + "The user reads " + _nm + ". Write your reply and everything written for the user (documents, questions, todo items) in " + _nm
      + (_cd === 'en' ? "" : "; code, identifiers, commit messages and your reasoning stay in English")
      + ". If the user asks for one deliverable in another language, write that one in that language.";
  } catch (_) {}
  return { role: 'system', content };
}

/* ---- "is any conversation generating right now" (backs Sandpie.isGenerating) ---- */
function anyStreamGenerating() {
  for (const s of convStreams.values()) if (s.generating) return true;
  return false;
}

/* ---- Android app (mobile/, 1.2.0+): live status notification ----------------
   Once a second while anything generates, the page sends every generating
   conversation (title, tokens in context, its window, tok/s, current step) to
   Capacitor.Plugins.SandpieAndroid.updateStatus; the app draws the stacked
   per-conversation speed graph and table in its ongoing notification. Its
   "Stop all" button comes back as a statusAction event. No-op elsewhere. */
const _androidStatus = (() => {
  let timer = 0, listening = false;
  const app = () => {
    try { const p = window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.SandpieAndroid; return p && p.updateStatus ? p : null; } catch (_) { return null; }
  };
  const titleOf = (id) => {
    try {
      const el = document.querySelector('li[data-cid="' + CSS.escape(String(id)) + '"] .name');
      const t = el && el.textContent.replace(/^> /, '').trim();
      if (t) return t;
    } catch (_) {}
    return 'New chat';
  };
  const stepOf = (s) => {
    try { const tc = s.host && s.host.querySelector('.tool-call.in-flight'); if (tc && tc.dataset.fname) return tc.dataset.fname; } catch (_) {}
    return s._renderer && s._renderer._liveT0 ? 'writing' : 'thinking';
  };
  function snapshot() {
    const convs = [];
    for (const s of convStreams.values()) {
      if (!s.generating) continue;
      const u = s.lastUsage;
      // Context = last reported round (prompt + completion) + what this round has
      // streamed so far (~4 chars/token), so the number ticks up mid-round.
      let tokens = u ? (u.total_tokens || ((u.prompt_tokens || 0) + (u.completion_tokens || 0))) : 0;
      const r = s._renderer;
      if (r && r._liveT0) tokens += Math.round((r._liveChars || 0) / 4);
      let limit = 0;
      try { limit = (typeof SandpieTokens !== 'undefined' && SandpieTokens.contextWindow(s.id)) || 0; } catch (_) {}
      convs.push({ id: String(s.id), title: titleOf(s.id), tokens, limit, rate: Math.round(_rateNow(s)), step: stepOf(s) });
    }
    return convs;
  }
  function tick() {
    const a = app();
    if (!a) return;
    const convs = snapshot();
    a.updateStatus({ convs, compactPct: 0 }).catch(() => {});   // nothing compacts any more
  }
  function refresh(on) {
    const a = app();
    if (!a) return;
    if (!listening && a.addListener) {
      listening = true;
      a.addListener('statusAction', (e) => {
        if (e && e.action === 'stopAll') for (const s of convStreams.values()) if (s.generating) stopStream(s);
      });
    }
    if (on && !timer) { tick(); timer = setInterval(tick, 1000); }
    else if (!on && timer) { clearInterval(timer); timer = 0; }
  }
  return { refresh };
})();


// Head of a summary in conversations compacted before 2026-11-23 (migrateCompactionData reads it).
const SP_SUMMARY_MARKER = '[Earlier conversation auto-summarized to preserve context]';
// Resolve a conversation's live messages (auto-title), whether it
// is the active conv, has a warm (but backgrounded) stream, or lives only on
// disk. For a warm stream we operate on the SAME array the UI/send path uses so
// the boundary advance is seen immediately; for a cold conv we read the file.
// Returns { msgs, compaction, stream } or null if the conv can't be found.
async function _resolveConvMessages(convId) {
  if (!convId) return null;
  const s = convStreams.get(convId);
  if (s && Array.isArray(s.messages) && s.messages.length) {
    return { msgs: s.messages, compaction: s.compaction || null, stream: s };
  }
  const data = await readConvData(convId);
  if (!data) return null;
  return { msgs: (data.messages || []), compaction: data.compaction || null, stream: null };
}

/* ---- automatic conversation titles -------------------------------------- */
// A conversation's stored title starts life as _deriveTitle() — the first user
// message clipped to 60 chars — which reads as a truncated sentence in the
// sidebar. Once an opening exchange exists, ask the model for a real one
// (auto-title.js owns the prompt, the budget and the call) and lock it in.
//
// Eligibility is a property of the STORED TITLE, not of the turn number: a title
// is replaceable while it is still the derived placeholder and nothing has locked
// it. So a failed attempt (offline, empty answer) simply retries on the next turn,
// and a conversation that predates this feature gets named the next time it's
// used — while a hand-typed title (renameConv sets titleLocked, and saveConv
// carries it forward) is never touched. force:true ignores all of that, for
// `>>> retitle`.
const _titling = new Set();
// convId → folder path the titler picked. Applied at once when no turn is running, or when the
// running turn has not written anything yet (the auto folder is still empty): then the switch is
// safe and the TURN ITSELF gets the folder — the first message is usually the one that needs it
// ("what's in my downloads folder" must reach the PC folder, not wait for the next message).
// Otherwise the turn-end path applies it.
const _folderPick = new Map();
// Auto v2 (folders.js renameAuto): convId → title the chat's auto/<month>/<id> folder takes.
// Never under a running turn (its tools write into the folder); the turn-end path applies it.
const _autoRename = new Map();
async function _applyAutoRename(convId) {
  const t = _autoRename.get('' + convId);
  if (!t) return;
  const s = convStreams.get(convId);
  if (s && s.generating) return;
  _autoRename.delete('' + convId);
  try { if (window.SandpieFolders && SandpieFolders.renameAuto) await SandpieFolders.renameAuto(convId, t); } catch (e) { console.warn('[sandpie] auto folder rename failed:', e); }
}
async function _applyFolderPick(convId) {
  const path = _folderPick.get('' + convId);
  if (!path) return;
  const s = convStreams.get(convId);
  const running = !!(s && s.generating);
  if (running) {
    let empty = false;
    try { empty = SandpieFolders.autoEmpty ? await SandpieFolders.autoEmpty(convId) : false; } catch (_) {}
    if (!empty) return;                      // files already written there: turn-end calls again
  }
  // Desktop, chat working in the local Dropbox copy of its auto folder: files there are not
  // in the in-browser copy yet, so moving it could lose them — the chat keeps its folder.
  try { if (await SandpieFolders.localHasFiles(convId)) { _folderPick.delete('' + convId); return; } } catch (_) {}
  _folderPick.delete('' + convId);
  const prev = SandpieFolders.folderFor(convId);
  let moved = false;
  try { moved = await SandpieFolders.applyTitlerFolder(convId, path, { keepSource: running }); } catch (e) { console.warn('[sandpie] auto folder move failed:', e); }
  // A write already in flight may still land in the old auto folder: the turn-end path sweeps it.
  if (moved && running && prev && prev.kind === 'ws') s._folderSweep = prev.path;
  if (moved && running) {
    // Switch the running turn's tools to the new folder and let the model know (ephemeral note).
    // Before the worker agent exists (titler faster than the request build) the message waits in
    // stream._earlyFolder and goes out right after the 'agent' message, like early steers.
    try {
      const cfg = await SandpieFolders.runConfig(convId);
      const f = SandpieFolders.runFolder(convId);
      const where = f ? (f.kind === 'pc' ? '"' + f.path + '" (a folder on this PC)' : f.kind === 'cloud' ? '"' + f.path + '" in ' + Sandpie.cloudName('the cloud') : 'workspace folder "' + f.path + '"') : 'a new folder';
      const msg = { type: 'folder', desktop: cfg.desktop, folder: cfg.folder, cloudFolder: cfg.cloudFolder || null,
        note: '[sandpie] This conversation\'s folder is now ' + where + '. The shell and file tools act there from now on. If a call failed earlier because the conversation had no folder, simply do it again now — do not ask the user to choose a folder.' };
      if (s.agentId) getSandpieWorker().postMessage({ ...msg, id: s.agentId });
      else s._earlyFolder = msg;
    } catch (e) { console.warn('[sandpie] folder switch not sent to the worker:', e); }
  }
  try { await refreshConversationList(); } catch (_) {}
}
// Conversations whose next rendered row should play the retitle animation. Held
// only across the one refreshConversationList() that follows the meta write.
const _titleAnim = new Set();
async function maybeAutoTitle(convId, { force = false } = {}) {
  if (!convId || _titling.has(convId)) return '';
  if (typeof SandpieAutoTitle === 'undefined' || !SandpieAutoTitle.generate) return '';
  if (!force && !SandpieAutoTitle.isEnabled()) return '';
  _titling.add(convId);
  // Abortable title fetch: registered in _pageAbortPool so a Stop click kills
  // this pre-send request too (no agent id exists yet at this point).
  const _titleAbort = new AbortController();
  _pagePoolAdd(convId, _titleAbort);
  try {
    // Warm stream or cold conv on disk.
    const res = await _resolveConvMessages(convId);
    const msgs = (res && res.msgs) || [];
    const firstUser = msgs.find(m => m.role === 'user' && _convText(m.content).trim());
    if (!firstUser) return '';               // nothing to name it after
    const meta = await readConvMeta(convId);
    if (!meta) return '';                    // not persisted yet — nothing to patch
    const stored = meta.title || '';
    if (!force) {
      if (meta.titleLocked) return '';
      // A title that isn't the derived placeholder was set deliberately — by a
      // rename made before titleLocked existed, or by a previous auto-title.
      if (stored && stored !== _deriveTitle(msgs)) return '';
    }
    const firstAsst = msgs.find(m => m.role === 'assistant' && _convText(m.content).trim());
    // A chat still in its auto folder (folders.js) gets a folder proposal from the same call.
    let askFolder = false, folders = null;
    try { const f = window.SandpieFolders && SandpieFolders.folderFor(convId); askFolder = !!(f && f.kind === 'ws' && SandpieFolders.isAuto(f.path)); if (askFolder) folders = await SandpieFolders.candidateFolders(); } catch (_) { askFolder = false; }
    const gen = await SandpieAutoTitle.generateWithFolder({
      userText: _convText(firstUser.content),
      assistantText: firstAsst ? _convText(firstAsst.content) : '',
      sessionId: 'Retitle:' + (await ensureSessionId(convId)),   // parent-session marker for /admin/transcripts,
      convId,   // title on the CONVERSATION's model, not the app default
      signal: _titleAbort.signal,
      folders: askFolder ? folders : null,
    });
    const title = gen.title;
    if (!title || title === stored) return '';
    await updateConvFile(convId, { title, titleLocked: true });
    // The folder the titler named (one of the existing ones): the chat moves there, no questions
    // asked — but never under a running turn (the worker writes into the old folder until it ends):
    // the pick waits in _folderPick and the turn-end path applies it.
    if (askFolder && gen.folder && gen.folder.path) { _folderPick.set('' + convId, gen.folder.path); await _applyFolderPick(convId); }
    if (askFolder && SandpieFolders.autoV2 && SandpieFolders.autoV2()) { _autoRename.set('' + convId, title); await _applyAutoRename(convId); }
    // Flag the row for its landing animation BEFORE the refresh: the refresh
    // rebuilds every <li> from scratch, so buildConvLi is the only place that can
    // animate the row that will actually be on screen.
    _titleAnim.add(convId);
    await refreshConversationList();
    _titleAnim.delete(convId);   // consumed by buildConvLi; never animate twice
    return title;
  } catch (e) {
    // Best-effort: the conversation keeps its derived title and stays eligible.
    console.warn('[sandpie] auto-title failed:', e);
    return '';
  } finally {
    _pagePoolDelete(convId, _titleAbort);
    _titling.delete(convId);
  }
}
/* ---- command registration: retitle -------------------------------------- */
function registerRetitleCommand() {
  if (typeof SandpieCommands === 'undefined') return;
  SandpieCommands.register({
    name: 'retitle',
    module: 'core',
    help: 'Regenerate a conversation title from its opening exchange, ignoring the usual "only if untouched" rule (and even when auto-titling is off). Defaults to the active conversation; pass a conversation file name/id/title to retitle another.',
    usage: '>>> retitle [conversation]',
    async run(text, parts, ctx) {
      if (typeof SandpieAutoTitle === 'undefined') return 'Auto-titling is not available.';
      let targetId = null;
      for (const p of parts.slice(1)) {
        if (targetId != null) continue;
        const rid = await _resolveConvArg(p);
        if (!rid) return `No conversation matched "${p}". Pass the file name, id, or exact title.`;
        targetId = rid;
      }
      const convId = targetId || (ctx && ctx.convId);   // a named chat, else the one it was typed in
      if (!convId) return 'No active conversation to retitle — pass a conversation file name.';
      if (_titling.has(convId)) return 'A title is already being generated for that conversation — try again in a moment.';
      const before = await convTitle(convId);
      const title = await maybeAutoTitle(convId, { force: true });
      if (!title) return 'Could not generate a title — the model returned nothing usable (the current title is unchanged).';
      return `Retitled: "${before}" → "${title}"`;
    }
  });
}
registerRetitleCommand();

/* ---- command registration: compact ------------------------------------- */
// Manually force a compaction NOW, at any context %, ignoring the auto trigger
// (and even when auto-compaction is disabled). Optional arg overrides keepTail.

function registerInspectPromptCommand() {
  if (typeof SandpieCommands === 'undefined') return;
  SandpieCommands.register({
    name: 'inspect-prompt',
    module: 'core',
    help: 'Show the complete system prompt that will be sent to the model for the next turn',
    usage: '>>> inspect-prompt',
    async run(text, parts, ctx) {
      const cid = (ctx && ctx.convId) || null;   // the chat it was typed in
      const s = cid ? convStreams.get(cid) : null;
      if (cid) await _loadLiteFlag(cid).catch(() => {});
      // The conversation's frozen prompt when it has one (what the next turn really sends).
      const frozen = cid ? _frozenPrompt(cid) : null;
      const prompt = _harnessPrompt(frozen || await buildSystemPrompt(s ? s.messages : [], null, { convId: cid, startedAt: await _convStartedAt(cid) }));
      const lite = cid && _liteOn(cid);
      let tools = '';
      if (!lite) { try { tools = '\n\n=== Tools ===\n' + _prepareTools(_toolsFor(cid, null)).map(t => t.function.name).join(', '); } catch (_) {} }
      return '=== System prompt ' + (lite ? '(FAST MODE ON - minimal) ' : '') + (frozen ? '(frozen for this conversation) ' : '') + '===\n\n' + (prompt && prompt.content != null ? prompt.content : prompt) + tools;
    },
  });
}
registerInspectPromptCommand();


// Resolve a `>>> compact` argument to a conversation id. Accepts the raw id, the
// file name (`<id>.json`), or a case-insensitive exact/prefix title match. Returns
// the id if a conversation file exists, else null.
async function _resolveConvArg(arg) {
  if (!arg) return null;
  let id = String(arg).trim();
  if (id.toLowerCase().endsWith('.json')) id = id.slice(0, -5);
  // Direct id / filename hit.
  try { if (await opfs.exists(convPath(id, false)) || await opfs.exists(convPath(id, true))) return id; } catch {}
  // Fall back to matching a title.
  let convs = [];
  try { convs = await listConversations(); } catch {}
  const needle = String(arg).trim().toLowerCase();
  const exact = convs.find(c => (c.title || '').toLowerCase() === needle);
  if (exact) return exact.id;
  const pre = convs.filter(c => (c.title || '').toLowerCase().startsWith(needle));
  if (pre.length === 1) return pre[0].id;
  return null;
}

/* ---- side-by-side conversation panel ---- */
class SidePanel {
  constructor() {
    this.left = $('messages');
    this.right = $('messagesSide');
    this.wrap = $('messagesWrap');
    this._open = false;
    this._sideId = null;
    this._activeIsRight = false;
    this._render();
    this._wireEvents();
  }

  // isOpen is its OWN flag, never derived from _sideId. _sideId means "the
  // conversation in the non-focused pane", and null is a legitimate value for it
  // (that pane is on the home screen). Deriving isOpen from it made a single
  // click on the side pane read as "panel closed" whenever the main pane had no
  // conversation — the panel vanished and its conversation went with it.
  get isOpen() { return this._open; }
  get sideId() { return this._sideId; }
  get activeIsRight() { return this._activeIsRight; }

  activeMountTarget() { return this._activeIsRight ? this.right : this.left; }

  // Point the focus at a pane and resync every id FROM THE DOM. Both panes may
  // legitimately be empty or occupied in any combination, so the mounted hosts —
  // not a blind id swap — decide what activeConvId and _sideId become.
  focusPane(isRight) {
    const leftId = paneConvId(this.left);
    const rightId = paneConvId(this.right);
    this._activeIsRight = !!isRight;
    activeConvId = isRight ? rightId : leftId;
    this._sideId   = isRight ? leftId : rightId;
    if (activeConvId) localStorage.setItem('sandpie-active-conv', activeConvId);
    this._render();
    refreshSendButtonForActive();
    refreshConversationList();
    if (typeof SandpieTokens !== 'undefined') SandpieTokens.notify();
  }

  async open(id) {
    if (!id) return;
    if (id === activeConvId) return;
    if (id === this._sideId) return;
    if (this._activeIsRight) return;

    closeArtifactPanel();

    if (this._sideId) {
      const prev = convStreams.get(this._sideId);
      if (prev?.host) _unmountHost(prev.host);
    }
    await this._lazyLoad(id);
    this._open = true;
    this._sideId = id;
    const s = convStreams.get(id);
    if (s?.host) _mountInPane(s.host, this.right);   // binds the side pane's widgets
    this._render();

    requestAnimationFrame(() => { const se = paneScrollEl(this.right); if (se) se.scrollTop = se.scrollHeight; });
    refreshConversationList();
  }
  close() {
    if (!this.isOpen) return;
    // Closing with the ONLY conversation in the right pane would leave nothing on
    // screen, so move it into the main pane instead of discarding the view. This
    // is an explicit user action, so the move is expected — unlike a stray click.
    if (!paneConvId(this.left) && paneConvId(this.right) && this.promoteSideToActive()) return;
    if (this._activeIsRight) this.focusPane(false);
    const s = convStreams.get(paneConvId(this.right));
    if (s?.host) _unmountHost(s.host);
    _placeHome();
    this._open = false;
    this._sideId = null;
    this._activeIsRight = false;
    this._render();
    refreshConversationList();
  }
  // Move the focus to the other pane. Nothing moves in the DOM and nothing is
  // closed — both panes stay exactly as they are, which is the whole point of a
  // split view.
  flip() {
    if (!this.isOpen) return;
    this.focusPane(!this._activeIsRight);
  }

  // A conversation was deleted (its host is already detached). If the right pane
  // is now empty there is no split left to show; otherwise just resync the ids
  // against what is still mounted.
  notifyDeleted(id) {
    if (!this._open) return;
    if (id !== this._sideId && id !== activeConvId) return;
    if (!paneConvId(this.right)) {
      // Right pane is empty now — there is no split left to show.
      this._open = false;
      this._sideId = null;
      this._activeIsRight = false;
      _placeHome();
      this._render();
      // Whatever the main pane still shows becomes the active conversation:
      // activeConvId must never be left pointing at a deleted one.
      const leftId = paneConvId(this.left);
      if (leftId) {
        activeConvId = leftId;
        localStorage.setItem('sandpie-active-conv', leftId);
        refreshSendButtonForActive();
      }
      return;
    }
    // The right pane survives. If the deleted conversation was the FOCUSED one,
    // leave activeConvId alone — deleteConv checks it right after this call and
    // promotes the survivor into the main pane. Clearing it here made that check
    // fail, which left the split standing with an empty main pane.
    if (id === this._sideId) this.focusPane(this._activeIsRight);
  }

  // Move the right pane's conversation into the main pane and end the split.
  // Refuses when the left pane is still occupied — two conv-hosts stacked in one
  // pane is worse than leaving the split alone.
  promoteSideToActive() {
    if (!this.isOpen) return false;
    const sId = paneConvId(this.right);
    if (!sId) return false;
    const leftId = paneConvId(this.left);
    if (leftId && leftId !== sId) return false;
    const s = convStreams.get(sId);
    if (s && s.host) {
      _unmountHost(s.host);
      _mountInPane(s.host, this.left);   // _placeHome() re-tucks the lists into it
    }
    activeConvId = sId;
    if (activeConvId) localStorage.setItem('sandpie-active-conv', activeConvId);
    this._open = false;
    this._sideId = null;
    this._activeIsRight = false;
    this._render();
    refreshSendButtonForActive();
    return true;
  }

  async _lazyLoad(id) {
    // Warm — or a load is already in flight and will render when it resolves.
    // The stream is registered SYNCHRONOUSLY below, before any await, so two
    // rapid opens (or an open racing loadConv's cold path) can never both run
    // the load: that raced and rendered every message twice into one host.
    if (convStreams.has(id)) return;
    const s = ensureStream(id);
    s._loading = true;
    try {
      const data = await readConvData(id);
      if (!data) { addMsg('err', 'Failed to load conv.', s.host); throw new Error('conv not found: ' + id); }
      hydrateStreamFromData(s, data);
      tgReset(s.host);
      _evacuateHome(s.host);
      s.host.innerHTML = '';
      _placeHome();   // evacuation appends the home lists to the pane bottom — re-tuck them
      // The SAME replay as the main pane (Live Bubble blocks, timer line, file cards,
      // pending asks): a side-pane chat must look exactly like it does on the left.
      renderConversation(s.messages, s.compaction, s.host);
    } catch (e) {
      // Failed load: don't leave an empty registered stream behind — a later
      // open would see it as "warm" and show a blank conversation forever.
      if (!s.messages.length) convStreams.delete(id);
      throw e;
    } finally {
      s._loading = false;
    }
  }

  _render() {
    const b = document.body.classList;
    b.toggle('side-open',     this.isOpen);
    b.toggle('active-left',   this.isOpen && !this._activeIsRight);
    b.toggle('active-right',  this.isOpen &&  this._activeIsRight);

    if (this.isOpen) {
      b.remove('artifact-side-open');
      this.right.classList.remove('artifact-mode');
    }
  }

  // Load a conversation into the LEFT (main) pane as the active conversation.
  // Used when the user drops a convo on the left pane with the split open — the
  // right pane keeps its own convo (unless the dropped convo was docked there,
  // in which case the split closes).
  async openInLeft(id) {
    if (!id) return;
    // Dragging the convo that's currently docked in the RIGHT pane into the
    // LEFT: swap the two panes instead of closing the split — the dragged convo
    // becomes the active (left) convo and whatever the left was showing moves
    // over to the right. The split stays open. Which pane holds which conv is
    // read from the DOM: _sideId is only the right pane's conv while the focus
    // is on the left — with the focus on the right it names the LEFT pane's
    // conv, and swapping on that stacked two conv-hosts in one pane.
    if (id === paneConvId(this.right)) {
      const s = convStreams.get(id);
      const leftId = paneConvId(this.left);
      const leftS = leftId ? convStreams.get(leftId) : null;
      if (s?.host) _unmountHost(s.host);
      if (leftS?.host) _unmountHost(leftS.host);
      if (s?.host) _mountInPane(s.host, this.left);
      if (leftS?.host) _mountInPane(leftS.host, this.right);
      _placeHome();
      this._activeIsRight = false;
      activeConvId = id;
      this._sideId = leftId || null;
      if (activeConvId) localStorage.setItem('sandpie-active-conv', activeConvId);
      // Left was empty (home screen) → right is now empty too → no split left.
      this._open = !!leftId;
      this._render();
      refreshSendButtonForActive();
      refreshConversationList();
      if (typeof SandpieTokens !== 'undefined') SandpieTokens.notify();
      return;
    }
    // Normal case: mount the convo into the left (main) pane as the active
    // conversation; the right pane keeps its own convo.
    this.focusPane(false);
    await loadConv(id);
  }

  // Load a conversation into the RIGHT (side) pane — the drop counterpart of
  // open(), minus the _activeIsRight guard, so dropping on the right pane always
  // updates it regardless of which pane currently has focus. Which pane holds
  // which conv is read from the DOM (paneConvId), never from _sideId: _sideId is
  // the NON-focused pane's conv, which is only the right pane's while the focus
  // sits on the left. With the focus on the right, evicting _sideId's host
  // removed the LEFT pane's conv and then stacked a second host on top of the
  // right pane's real one — the two-conv-host-in-one-pane bug.
  async openInRight(id) {
    if (!id) return;
    const rightId = paneConvId(this.right);
    const leftId  = paneConvId(this.left);
    if (id === rightId) return;   // already docked here
    // Dragging the convo currently in the LEFT pane into the RIGHT: swap the
    // two panes — the dragged convo becomes the side convo and the old side
    // convo moves to the left as the active one. The split stays open.
    if (id === leftId) {
      const s = convStreams.get(id);
      const rightS = rightId ? convStreams.get(rightId) : null;
      if (s?.host) _unmountHost(s.host);
      if (rightS?.host) _unmountHost(rightS.host);
      if (rightS?.host) _mountInPane(rightS.host, this.left);
      if (s?.host) _mountInPane(s.host, this.right);
      _placeHome();
      this._activeIsRight = false;
      activeConvId = rightId || null;
      this._sideId = id;
      if (activeConvId) localStorage.setItem('sandpie-active-conv', activeConvId);
      else localStorage.removeItem('sandpie-active-conv');
      // The right pane always ends up holding the dragged convo → the split
      // stays open.
      this._open = true;
      this._render();
      refreshSendButtonForActive();
      refreshConversationList();
      if (typeof SandpieTokens !== 'undefined') SandpieTokens.notify();
      return;
    }
    closeArtifactPanel();
    // Normal case: evict whatever is ACTUALLY mounted in the right pane (the
    // DOM is the source of truth), then mount the dropped convo there.
    if (rightId) {
      const prev = convStreams.get(rightId);
      if (prev?.host) _unmountHost(prev.host);
    }
    await this._lazyLoad(id);
    this._open = true;
    const s = convStreams.get(id);
    if (s?.host) _mountInPane(s.host, this.right);   // binds the side pane's widgets
    this._render();
    requestAnimationFrame(() => { const se = paneScrollEl(this.right); if (se) se.scrollTop = se.scrollHeight; });
    refreshConversationList();
  }

  _wireEvents() {
    if (!this.wrap || !this.left || !this.right) return;

    // Interacting with a pane focuses it. Clicking its composer — or tabbing into
    // its textarea — is the STRONGEST "I want to work here" signal there is, so
    // those must not be excluded: doing that left the pane you were typing in
    // still dimmed. Only a floating context menu (which overlays a pane it does
    // not belong to) and an in-progress text selection are exempt.
    const focusFromEvent = (targetIsRight) => (ev) => {
      if (!this.isOpen) return;
      if (targetIsRight === this._activeIsRight) return;
      if (ev.target.closest && ev.target.closest('.context-menu')) return;
      if (ev.type === 'click') {
        const sel = window.getSelection?.().toString();
        if (sel && sel.length > 0) return;   // dragging a selection, not switching panes
      }
      this.focusPane(targetIsRight);
    };
    for (const [pane, isRight] of [[this.left, false], [this.right, true]]) {
      pane.addEventListener('click', focusFromEvent(isRight));
      // focusin covers keyboard Tab and programmatic focus, and fires before the
      // click on a mousedown-focus, so the pane is never left dimmed while its
      // textarea holds the caret.
      pane.addEventListener('focusin', focusFromEvent(isRight));
    }
    this.wrap.addEventListener('dragover', (ev) => {
      if (!ev.dataTransfer?.types.includes('text/sandpie-conv-id')) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'copy';
      this.wrap.classList.add('drop-target');
    });
    this.wrap.addEventListener('dragleave', (ev) => {
      // Clear only when the pointer truly leaves the wrap (moving over a child
      // of the wrap fires dragleave on the wrap too, but relatedTarget is still
      // inside it — must keep the dashed line up).
      if (!this.wrap.contains(ev.relatedTarget)) this.wrap.classList.remove('drop-target');
    });
    this.wrap.addEventListener('drop', (ev) => {
      this.wrap.classList.remove('drop-target');
      if (isMobileViewport()) return;
      const id = ev.dataTransfer?.getData('text/sandpie-conv-id');
      if (!id) return;
      ev.preventDefault();
      const t = ev.target;
      const inSide = !!(t && t.closest && t.closest('#messagesSide'));
      const inMain = !!(t && t.closest && t.closest('#messages'));
      if (!this.isOpen) {
        // Single panel — create the side panel (drop lands in the right pane).
        this.open(id);
      } else if (inSide) {
        // Split open + dropped on the right pane → update the right pane.
        this.openInRight(id);
      } else {
        // Split open + dropped on the left pane (or the wrap itself) → update
        // the left pane.
        this.openInLeft(id);
      }
    });
  }
}
/* ---- per-pane titlebar (conversation title + ✕, top-right of each pane) ---- */
// The bar inherits the fv-header/artifact-header look (sandpie.css .pane-titlebar);
// it renders only while a conversation is mounted in the pane, is hidden on
// mobile, and is suppressed in artifact/viewer modes by the same `> *:not(...)`
// rules that hide everything else in those modes.
const _paneBars = { messages: null, messagesSide: null };
function _paneBarEl(pane) {
  if (!pane) return null;
  const key = pane.id === 'messagesSide' ? 'messagesSide' : 'messages';
  if (!_paneBars[key] || !_paneBars[key].isConnected) {
    _paneBars[key] = pane.querySelector(':scope > .pane-titlebar');
  }
  return _paneBars[key];
}
// Stored title first; fall back to the derived placeholder while the very first
// save is still pending (a fresh conversation has no meta file yet).
async function _paneTitleFor(id) {
  const stored = await convTitle(id);
  if (stored) return stored;
  const s = convStreams.get(id);
  if (s && s.messages && s.messages.length) return _deriveTitle(s.messages);
  return '';
}
async function refreshPaneBar(pane) {
  const bar = _paneBarEl(pane);
  if (!bar) return;
  const t = bar.querySelector('.pt-title');
  if (!t) return;
  const id = paneConvId(pane);
  bar.dataset.convId = _paneMountedId(pane);   // which conversation this bar names (pane widget 'titleBar')
  bar._req = (bar._req || 0) + 1;
  const req = bar._req;
  if (!id) { bar.style.display = 'flex'; t.textContent = 'New chat'; t.classList.add('fresh'); return; }   // bar always shows on desktop; empty pane = new chat
  bar.style.display = 'flex';
  const title = (await _paneTitleFor(id)) || '';
  if (req !== bar._req) return;                       // a newer refresh won the race
  t.textContent = title || 'New chat';
  t.classList.toggle('fresh', !title);
  const x = bar.querySelector('.artifact-icon-btn');
  if (x) x.title = pane.id === 'messagesSide'
    ? 'Close side panel'
    : (sidePanel && sidePanel.isOpen ? 'Close left panel' : 'Start a new chat');
}
function _refreshPaneBarsFor(convId) {
  for (const pane of [$('messages'), $('messagesSide')]) {
    if (pane && paneConvId(pane) === convId) refreshPaneBar(pane);
  }
}
function refreshPaneBars() {
  refreshPaneBar($('messages'));
  refreshPaneBar($('messagesSide'));
}
// ✕ behavior: right pane closes the side panel; left pane closes the LEFT pane
// (its conversation is parked, the right pane's is promoted to the main pane);
// with a single pane open, ✕ behaves exactly like "+ New chat".
function paneBarClose(pane) {
  if (!pane) return;
  if (pane.id === 'messagesSide') {
    if (sidePanel && sidePanel.isOpen) sidePanel.close();
    else if (typeof closeArtifactPanel === 'function') closeArtifactPanel();
    return;
  }
  if (sidePanel && sidePanel.isOpen) {
    parkPaneConv($('messages'));
    sidePanel.close();
  } else {
    newConversation();
  }
}
// Delegated ✕ clicks on either pane's titlebar.
document.addEventListener('click', (e) => {
  const btn = e.target && e.target.closest ? e.target.closest('.pane-titlebar .artifact-icon-btn') : null;
  if (!btn) return;
  const bar = btn.closest('.pane-titlebar');
  const pane = bar && bar.parentNode;
  if (!pane) return;
  e.preventDefault();
  e.stopPropagation();
  paneBarClose(pane);
});
let sidePanel = null;

/* =============================================================================
   Module boot — runs at deferred-module eval time (after the document is parsed
   but before DOMContentLoaded), so every #id these touch already exists.
   ============================================================================= */

(function setupInput() {
  function wireComposer(which) {
    const ta = which === 'side' ? $('inputSide') : $('input');
    const pane = which === 'side' ? $('messagesSide') : $('messages');
    if (!ta || !pane) return;
    let lastTabMatches = null;
    function autosize() {
      ta.style.height = 'auto';
      const maxH = 12 * parseFloat(getComputedStyle(ta).lineHeight || '1.4');
      const newH = Math.min(ta.scrollHeight, maxH);
      ta.style.height = newH + 'px';
      ta.style.overflowY = ta.scrollHeight > maxH ? 'auto' : 'hidden';
      if (shouldAutoScroll(pane)) { const se = paneScrollEl(pane); if (se) se.scrollTop = se.scrollHeight; }
    }
    // Prompt-cache warm-up when the user puts the cursor in the box (see onFocusIntent):
    // focus (click, tap, Tab) and a pointer press on a box that already has focus.
    const warmIntent = (ev) => { try { if (window.SandpieCacheWarmer) SandpieCacheWarmer.onFocusIntent(ta, ev); } catch (_) {} };
    ta.addEventListener('focus', warmIntent);
    ta.addEventListener('pointerdown', warmIntent);
    ta.addEventListener('input', () => {
      autosize();
      if (lastTabMatches && !ta.value.startsWith('>>>')) {
        lastTabMatches = null;
        if (SandpieCommandView) SandpieCommandView.hide();
      }
    });
    // ---- Tab completion for >>> commands ----
    ta.addEventListener('keydown', e => {
      if (e.key === 'Tab' && ta.value.startsWith('>>>')) {
        e.preventDefault();
        if (typeof SandpieCommands === 'undefined' || !SandpieCommands.complete) return;
        const result = SandpieCommands.complete(ta.value);
        if (!result) {
          lastTabMatches = null;
          if (SandpieCommandView) SandpieCommandView.hide();
          return;
        }
        const typed = ta.value.slice(3).trim();
        if (result.prefix !== typed) {
          ta.value = '>>> ' + result.prefix;
          ta.selectionStart = ta.selectionEnd = ta.value.length;
        }
        if (result.single) {
          ta.value = '>>> ' + result.matches[0] + ' ';
          ta.selectionStart = ta.selectionEnd = ta.value.length;
          if (SandpieCommandView) SandpieCommandView.hide();
          lastTabMatches = null;
        } else {
          const list = result.matches.map(m => '  >>> ' + m).join('\n');
          // Completions belong to the pane being typed in, same as command output.
          _commandPanelTo(pane);
          if (SandpieCommandView) SandpieCommandView.show(list, 'commands');
          lastTabMatches = result.matches;
        }
        return;
      }
      if (e.key !== 'Enter' || e.isComposing) return;
      // Alt+Enter → newline, same as Shift+Enter. Browsers insert a newline for
      // Shift+Enter natively but NOT for Alt+Enter, so do it explicitly here.
      if (e.altKey) {
        e.preventDefault();
        ta.setRangeText('\n', ta.selectionStart, ta.selectionEnd, 'end');
        ta.dispatchEvent(new Event('input', { bubbles: true }));   // fire autosize
        return;
      }
      // Plain Enter submits; Shift+Enter falls through to the native newline.
      if (!e.shiftKey) {
        e.preventDefault();
        window.handleSubmit(which);
      }
    });

    const observer = new MutationObserver(autosize);
    observer.observe(ta, { attributes: true, attributeFilter: ['value'] });
    ta.form?.addEventListener('submit', () => setTimeout(autosize, 0));
    autosize();
  }
  wireComposer('main');
  wireComposer('side');
})();

// Per-conversation composer drafts. Unsent text belongs to the conversation it
// was typed in: switching away parks it, switching back refills it, sending
// clears it. Keyed by conv id ('' = the home screen / no conversation yet) in
// localStorage, so drafts also survive a reload. The swap is driven by a
// MutationObserver on the panes' conv-host children rather than by the many
// mount/park/delete/split call sites, so every path that changes what a pane
// shows is covered.
const DRAFTS_KEY = 'sandpie-composer-drafts';
const DRAFTS_MAX = 50;
function _draftsRead() {
  try { return JSON.parse(localStorage.getItem(DRAFTS_KEY) || '{}') || {}; } catch (_) { return {}; }
}
function _draftGet(convId) {
  const d = _draftsRead()[convId || ''];
  return d && typeof d.t === 'string' ? d.t : '';
}
function _draftSet(convId, text) {
  const all = _draftsRead();
  const k = convId || '';
  if (text && text.trim()) all[k] = { t: text, at: Date.now() };
  else if (k in all) delete all[k];
  else return;
  const keys = Object.keys(all);
  if (keys.length > DRAFTS_MAX) keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - DRAFTS_MAX).forEach(k2 => delete all[k2]);
  try { localStorage.setItem(DRAFTS_KEY, JSON.stringify(all)); } catch (_) {}
}
(function setupComposerDrafts() {
  const composers = ['main', 'side'].map(which => ({
    which,
    ta: which === 'side' ? $('inputSide') : $('input'),
    pane: which === 'side' ? $('messagesSide') : $('messages'),
    id: null,
  })).filter(c => c.ta && c.pane);
  for (const c of composers) {
    c.id = paneConvId(c.pane);
    c.ta.addEventListener('input', () => _draftSet(paneConvId(c.pane), c.ta.value));
    if (!c.ta.value) { c.ta.value = _draftGet(c.id); if (c.ta.value) c.ta.dispatchEvent(new Event('input')); }
  }
  const sync = () => {
    // Park every changed pane's text BEFORE refilling any: a conversation moved
    // from one pane to the other must be saved by the pane it left first.
    const changed = composers.filter(c => paneConvId(c.pane) !== c.id);
    for (const c of changed) _draftSet(c.id, c.ta.value);
    for (const c of changed) {
      c.id = paneConvId(c.pane);
      c.ta.value = _draftGet(c.id);
      c.ta.dispatchEvent(new Event('input'));   // autosize + re-save (no-op)
    }
  };
  const mo = new MutationObserver(sync);
  for (const c of composers) mo.observe(c.pane, { childList: true });
})();

// Scroll lock/unlock tracking follows the SCROLL CONTAINER — now the pane's
// .conv-host (or the pane itself when nothing is mounted, e.g. the home screen).
function setupScrollTracking(el) {
  if (!el) return;
  lockScroll(el);
  // Any upward scroll unlocks — wheel, touch, arrow keys, PageUp/Home, scrollbar drag,
  // find-in-page. The autoscroll itself only moves down; a scrollTop that dropped because
  // the content shrank (re-render) is not the user, so it is skipped.
  let _lastTop = el.scrollTop, _lastH = el.scrollHeight;
  el.addEventListener('scroll', () => {
    const top = el.scrollTop, h = el.scrollHeight;
    if (isAtBottom(el)) lockScroll(el);
    else if (top < _lastTop && h >= _lastH) unlockScroll(el);
    _lastTop = top; _lastH = h;
  }, { passive: true });
  el.addEventListener('wheel', e => { if (e.deltaY < 0) unlockScroll(el); }, { passive: true });
  let _ty = 0;
  el.addEventListener('touchstart', e => { _ty = e.touches[0].clientY; }, { passive: true });
  el.addEventListener('touchmove', e => { if (e.touches[0].clientY > _ty) unlockScroll(el); }, { passive: true });
}
// Attach tracking to a pane's scroll element AND to its homeCenter (home lists
// scroll themselves now that the pane doesn't).
function trackPaneScroll(pane) {
  const sc = paneScrollEl(pane);
  if (sc) setupScrollTracking(sc);
  const home = pane && pane.querySelector('#homeCenter');
  if (home && home !== sc) setupScrollTracking(home);
}
trackPaneScroll(_paneEl('main'));
trackPaneScroll(_paneEl('side'));



sidePanel = new SidePanel();
window.sidePanel = sidePanel;

(function _wireSideResizer() {   // layout: the splitter between the two panes
  const resizer = $('sideResizer');
  const panel   = _paneEl('side');
  if (!resizer || !panel) return;
  // Pointer events + setPointerCapture: a plain mousedown/mousemove/mouseup
  // drag BREAKS when an artifact is open in the sidepanel — the artifact iframe
  // (file-viewer's .fv-panel > iframe, not the legacy #artifactPanelFrame)
  // swallows mouse events, so the parent's mouseup never fires and the resize
  // stays stuck in the 'dragging' state. setPointerCapture retargets EVERY
  // pointer event (move/up/cancel) to the resizer for the whole gesture, even
  // over an iframe or outside the window — the drag always ends cleanly.
  resizer.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;   // left button only
    e.preventDefault();
    const startX = e.clientX;
    const startW = panel.offsetWidth;
    panel.style.flex  = 'none';
    panel.style.width = startW + 'px';
    resizer.classList.add('dragging');
    document.body.style.cursor     = 'col-resize';
    document.body.style.userSelect = 'none';

    // Belt & suspenders: knock pointer events off every sidepanel iframe while
    // dragging (capture is the real fix; this covers older engines).
    const sideIframes = document.querySelectorAll('#messagesSide iframe');
    sideIframes.forEach(f => f.style.pointerEvents = 'none');
    try { resizer.setPointerCapture(e.pointerId); } catch (_) {}

    function onMove(ev) {
      const wrap = $('messagesWrap');
      const minW = 200;
      const maxW = (wrap ? wrap.offsetWidth : window.innerWidth) - 300;
      const newW = Math.max(minW, Math.min(startW + (startX - ev.clientX), maxW));
      panel.style.width = newW + 'px';
    }
    function onUp() {
      resizer.classList.remove('dragging');
      document.body.style.cursor     = '';
      document.body.style.userSelect = '';
      document.querySelectorAll('#messagesSide iframe').forEach(f => f.style.pointerEvents = '');
      try { resizer.releasePointerCapture(e.pointerId); } catch (_) {}
      resizer.removeEventListener('pointermove', onMove);
      resizer.removeEventListener('pointerup',   onUp);
      resizer.removeEventListener('pointercancel', onUp);
    }
    resizer.addEventListener('pointermove', onMove);
    resizer.addEventListener('pointerup',   onUp);
    resizer.addEventListener('pointercancel', onUp);
  });
})();



/* expose moved page-glue for inline handlers (HTML onclick) + the host contract */
window.anyStreamGenerating = anyStreamGenerating;

/* expose on window for inline script compatibility */
window.ensureStream = ensureStream;
window.activeStream = activeStream;
/* ---------------------------------------------------------------------------
   Inject a synthetic user message (used for file upload notifications).
   --------------------------------------------------------------------------- */
window.addMsg = addMsg;
// Pane-render helpers other modules need (artifacts, pins): a bare appendChild on
// a pane lands BELOW its sticky composer, so they must resolve/insert through these.
window.paneScrollEl = paneScrollEl;
window.appendContent = appendContent;
// The one progress pill in the app (compaction spinner), for host-level ops.
window.bindBubble = bindBubble;
window.tcEscape = tcEscape;
window.appendToolResult = appendToolResult;
window.appendToolResultImage = appendToolResultImage;
window.buildToolBox = buildToolBox;
window.renderTcPreparing = renderTcPreparing;
window.renderTcRunning = renderTcRunning;
window.renderTcDone = renderTcDone;

/* ---- expose to window for inline handlers / legacy code ---- */
window.newConvId = newConvId;
window.convPath = convPath;
window.ensureActiveConv = ensureActiveConv;
window.saveActiveConv = saveActiveConv;
window.saveConv = saveConv;
// getTitle/autoTitle are read/write access to a conversation's name for modules
// that only need that (notifications.js reads it for the toast body).
// PER-CONVERSATION provider bridge — providers.js reads/sets the model through
// this (the composer model picker is per conversation; there is no global model).
// The caller's own conversation. null / '' = no conversation (a pane's model picker
// before or while that pane is empty): never the focused one, which can be the OTHER pane's.
const _bridgeConv = (convId) => (convId ? convId : null);
window.SandpieConv = {
  // routines.js
  runRoutine: runRoutineTurn,
  deleteFiles: _deleteConvFiles,
  // secrets.js: replace saved secret values in stored conversations (see secretsSweep)
  secretsSweep,
  open: (id) => loadConv(id),
  exists: (id) => convStreams.has(id),
  getProviderId(convId) {
    const id = _bridgeConv(convId);
    if (!id) return null;
    const s = convStreams.get(id);
    return (s && s.providerId) || null;
  },
  isProviderLoading(convId) {
    const id = _bridgeConv(convId);
    const s = id ? convStreams.get(id) : null;
    return !!(s && s._providerLoading);
  },
  setProviderId(convId, providerId) {
    const id = _bridgeConv(convId);
    if (!id) {
      // No conversation yet (home screen / brand-new chat): remember the choice
      // as the app default — resolveProvider reads it so THIS picker updates
      // immediately, and the conversation the next message creates uses it.
      try { if (providerId) sessionStorage.setItem('sandpie-default-provider', providerId); } catch (_) {}
      return;
    }
    const s = ensureStream(id);
    s.providerId = providerId || null;
    // Stale-save guard: mark this tab's explicit pick so the next _saveConv gives
    // it precedence over a concurrent meta.json change written by another
    // tab/browser (see the PER-CONVERSATION provider merge in _saveConv).
    s._provDirty = true;
    saveConv(id, { touchUpdated: false }).catch(() => {});
  },
  // PER-CONVERSATION project bridge — the timer-row chip reads/sets the project
  // through this. Same contract as the provider bridge: convId null → home-state
  // default in localStorage (sandpie-default-project).
  getProjectId(convId) {
    const id = _bridgeConv(convId);
    if (!id) return null;
    const s = convStreams.get(id);
    return (s && s.projectId) || null;
  },
  setProjectId(convId, projectId) {
    _setProjBinding(convId, projectId);
    if (convId) _convChanged(convStreams.get('' + convId), 'project');   // its own bar, whichever pane shows it
  },
  // PER-CONVERSATION reasoning effort bridge — providers.js reads/sets the level
  // through this (slider inside the composer model picker). Same contract as the
  // provider bridge: convId null → home-state default in localStorage.
  getReasoningLevel(convId) {
    const id = _bridgeConv(convId);
    if (!id) return null;
    const s = convStreams.get(id);
    return (s && s.reasoningLevel) || null;
  },
  setReasoningLevel(convId, level) {
    const LV = ['off', 'low', 'medium', 'high'];
    if (!LV.includes(level)) level = null;
    const id = _bridgeConv(convId);
    if (!id) {
      // No conversation yet (home screen / brand-new chat): remember the choice
      // as the app default — the picker reads it so THIS slider updates
      // immediately, and the conversation the next message creates uses it.
      try {
        if (level) localStorage.setItem('sandpie-default-reasoning', level);
        else localStorage.removeItem('sandpie-default-reasoning');
      } catch (_) {}
      return;
    }
    const s = ensureStream(id);
    s.reasoningLevel = level;
    // Stale-save guard: same pattern as _provDirty (see _saveConv merge).
    s._rsnDirty = true;
    saveConv(id, { touchUpdated: false }).catch(() => {});
  },
};

// Pane manager answers for other modules: the chat of a composer ('main' | 'side'),
// and whether a chat is the focused one (display only). Nothing else reads the screen.
window.SandpieComposerConv = _composerConv;
window.SandpieIsFocusedConv = _isFocusedConv;
window.SandpiePaneEl = _paneEl;   // the pane element for 'main' | 'side' (layout: what to watch)
window.SandpieConversations = { getTitle: convTitle, autoTitle: maybeAutoTitle,
  // memory-reflect.js: a stored conversation, and whether it is generating right now
  read: readConvData, isGenerating: (id) => { const s = convStreams.get('' + id); return !!(s && s.generating); },
  // walios-monitor.js: combined live output rate across every conversation.
  rateSnapshot: totalTokenRate };
window.renderHistoricalMessage = renderHistoricalMessage;
window.parkActiveConv = parkActiveConv;
window.lockScroll = lockScroll;
window.shouldAutoScroll = shouldAutoScroll;
window.mountConv = mountConv;
window.loadConv = loadConv;
window.newConversation = newConversation;
// Ctrl+M: new chat (kbd hint on the aurora sidebar's New chat row). Skipped while
// typing in a field, so it never fires mid-message; browser-reserved keys avoided.
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'm' || e.key === 'M')) {
    const t = e.target;
    const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''));
    if (typing) return;
    e.preventDefault(); newConversation();
  }
});
window.listConversations = listConversations;
window.updateConvFile = updateConvFile;
window.renameConv = renameConv;
window.togglePinConv = togglePinConv;
window.toggleArchiveConv = toggleArchiveConv;
window.duplicateConv = duplicateConv;
window.deleteConv = deleteConv;
window.fmtRelTime = fmtRelTime;
window.buildConvLi = buildConvLi;
window.refreshConversationList = refreshConversationList;
window.refreshSendButtonForActive = refreshSendButtonForActive;
window.setStreamSending = setStreamSending;
window.handleSubmit = handleSubmit;
window.renderFilesTouched = renderFilesTouched;   // debug/test handle (touched-files surfacing)
window.handleButtonClick = handleButtonClick;
window.sendSingle = sendSingle;
window.buildAgentConfig = buildAgentConfig;
window.readAgentEvents = readAgentEvents;
window.dispatchAgentEvent = dispatchAgentEvent;

/* =============================================================================
   Total-interaction timer (covers all rounds + tool execution)
   Per-stream: each conversation's timer lives on its stream record so a
   background conv keeps ticking against its own bubble host without colliding
   with whichever conv is currently visible.
   ============================================================================= */
const TIMER_TICK_MS = 1000; // 1s: numeric readouts don't need frame-rate updates
const TOK_FMT = n => Math.round(n).toLocaleString('en-US');
const RATE_FMT = r => (r >= 10 ? String(Math.round(r)) : r.toFixed(1)) + ' tok/s';

/* ---- Live tok/s: an ESTIMATE over the last few seconds ---------------------
   Tokens are estimated from the characters the model streamed (4 chars per
   token: reply text, reasoning, and tool-call names and arguments), averaged
   over the last RATE_WINDOW_MS. It needs nothing from the provider, so it moves
   while the round is still streaming, and it falls back to 0 on its own when
   the stream goes quiet (a tool running, waiting for the first token).
   The provider's exact counts are only used for the SETTLED line of a finished
   turn (endTotalTimer). */
const RATE_WINDOW_MS = 5000;
const RATE_BUCKET_MS = 200;    // samples are pooled per 200 ms so the buffer stays small
const RATE_MIN_SPAN_MS = 1000; // a burst younger than 1 s is averaged over 1 s (no spike from one chunk)
// Record `chars` streamed just now for this conversation.
function _rateAdd(s, chars, now) {
  if (!s || !(chars > 0)) return;
  const buf = s._rateBuf || (s._rateBuf = []);
  const last = buf[buf.length - 1];
  if (last && now - last.t < RATE_BUCKET_MS) last.n += chars;
  else buf.push({ t: now, n: chars });
}
// This conversation's estimated tok/s right now (also kept on s.lastRate).
function _rateNow(s, now) {
  if (!s) return 0;
  if (now == null) now = performance.now();
  const buf = s._rateBuf;
  let rate = 0;
  if (buf && buf.length) {
    while (buf.length && now - buf[0].t > RATE_WINDOW_MS) buf.shift();
    if (buf.length) {
      let chars = 0;
      for (const x of buf) chars += x.n;
      const span = Math.min(RATE_WINDOW_MS, Math.max(RATE_MIN_SPAN_MS, now - buf[0].t));
      rate = (chars / 4) / (span / 1000);
    }
  }
  s.lastRate = rate;
  return rate;
}

// Combined live output tok/s across foreground, side-panel and background chats.
// Recently finished streams keep draining their trailing windows so the monitor
// history falls smoothly to zero instead of jumping when a turn completes.
function totalTokenRate(now) {
  if (now == null) now = performance.now();
  let rate = 0, active = 0;
  for (const s of convStreams.values()) {
    if (s.generating) active++;
    rate += _rateNow(s, now);
  }
  return { rate, active };
}

// The ctx counter shows the conversation's REAL context size — the provider's
// last-reported prompt+completion tokens (see SandpieTokens.conversationTokens),
// never a client-side estimate. It only changes when a turn reports usage, so it
// is refreshed once when the timer is (re)built and stays put during generation
// (no live-growing estimate). Clicking it opens the per-conversation context popup.
// Repaint just the number from the latest reported usage. Called at turn start,
// at turn end, and — via the dispatch usage handler — at every ROUND boundary, so
// a multi-round tool turn climbs the counter as each round reports (not only when
// the whole turn finishes).
function _paintCtxCounter(el, convId) {
  const c = el && el.querySelector('.mt-ctx');
  if (!c) return;
  // convId == null (resting placeholder / no conversation mounted) must stay
  // "– ctx": conversationTokens(null) would fall back to the STALE
  // sandpie-active-conv id in localStorage and paint the previous session's
  // context size on the home screen (2026-09-02 boot-ctx bug).
  if (convId == null) { c.innerHTML = _CTX_RING_SVG(0); c.classList.remove('warn', 'hot'); c.title = 'Conversation context — click for details'; return; }
  Promise.resolve(
    (typeof SandpieTokens !== 'undefined' && SandpieTokens.contextPct)
      ? SandpieTokens.contextPct(convId) : null,
  ).then(pct => {
    if (!c.isConnected) return;
    const p = (pct == null || !isFinite(pct)) ? 0 : Math.max(0, Math.min(100, pct));
    c.innerHTML = _CTX_RING_SVG(p);
    c.classList.toggle('warn', p >= 75 && p < 90);
    c.classList.toggle('hot', p >= 90);
    c.title = 'Conversation context — click for details';
  }).catch(() => {});
}
// Pie-ring markup for the ctx counter: r=6, C=2*pi*6=37.699. The dash offset
// encodes the used fraction of the context window (mockup A, no % text — the
// exact count stays in the ctx popup + tooltip).
const _CTX_RING_C = 37.699;
const _CTX_RING_SVG = (pct) =>
  '<svg viewBox="0 0 16 16" aria-hidden="true">' +
  '<circle class="ctx-track" cx="8" cy="8" r="6" stroke-width="2.5" fill="none"/>' +
  '<circle class="ctx-fill" cx="8" cy="8" r="6" stroke-width="2.5" fill="none" stroke-dasharray="' + _CTX_RING_C + '" stroke-dashoffset="' + (_CTX_RING_C * (1 - pct / 100)).toFixed(2) + '"/>' +
  '</svg>';
// Live per-round tok/s: painted from the worker's `rate` event (exact
// completion_tokens over the round's decode span). Hidden until the first round
// of the turn reports; re-asserted by the tick paint so it survives the slot
// rebuilds a conversation switch triggers. Clicking it opens the turn-time
// profile popup (prefill / decode / tools / compaction split of the wall time).
function _paintRate(el, rate, convId) {
  const sep = el && el.querySelector('.mt-rate-sep');
  const c = el && el.querySelector('.mt-rate');
  if (!c) return;
  // ALWAYS visible: an unknown/zero rate renders as "0 tok/s" instead of hiding
  // the readout (the slot must keep a stable width and the indicator must never
  // pop in/out).
  const show = true;
  if (sep) sep.hidden = false;
  c.hidden = false;
  {
    c.textContent = RATE_FMT(rate && rate > 0 ? rate : 0);
    if (convId != null && !c._rateWired) {
      c._rateWired = true;
      c.style.cursor = 'pointer';
      c.title = 'Estimated speed over the last ' + (RATE_WINDOW_MS / 1000) + ' seconds — click for the turn-time profile';
      c.addEventListener('click', (e) => { e.stopPropagation(); openRatePopup(convId, c); });
    }
  }
}
// Wire a SETTLED .mt-rate span (endTotalTimer / rebuildSettledTimer rebuild the
// slot HTML from scratch, so the live line's wiring is lost) to open the same
// turn-profile popup as the live readout.
function _wireRateClick(el, convId) {
  const c = el && el.querySelector('.mt-rate');
  if (!c || c._rateWired) return;
  c._rateWired = true;
  c.style.cursor = 'pointer';
  c.title = 'Decode-only speed — click for the turn-time profile';
  c.addEventListener('click', (e) => { e.stopPropagation(); openRatePopup(convId, c); });
}
function _wireCtxCounter(el, convId) {
  const c = el && el.querySelector('.mt-ctx');
  if (!c) return;
  c.style.cursor = 'pointer';
  c.title = 'Conversation context — click for details';
  c.addEventListener('click', (e) => { e.stopPropagation(); openContextPopup(convId, c); });
  _paintCtxCounter(el, convId);
}

// The msg-timer no longer lives inside the scrollable conv-host. Each PANE has
// one persistent slot above its composer (#msgTimerMain / #msgTimerSide) that
// is always present in the markup and is only ever FILLED (never created or
// removed) by conversation logic. Which slot a stream owns follows the pane
// hosting its .conv-host; unmounted/ambiguous defaults to the main pane.
function _timerSlotFor(stream) {
  let h = stream && stream.host;
  while (h && h.id !== 'messages' && h.id !== 'messagesSide') h = h.parentElement;
  const side = !!(h && h.id === 'messagesSide');
  const slot = document.getElementById(side ? 'msgTimerSide' : 'msgTimerMain');
  return slot ? slot.querySelector('.msg-timer') : null;
}
// True when the stream's conversation is CURRENTLY on screen. _mountInPane removes
// a non-viewed conv's host from the DOM, so isConnected is a reliable "is viewed"
// signal. The per-pane timer slot is shared across conversations, so the live
// timer must only ever touch it while its own conversation is the one shown —
// otherwise a backgrounded generating conv would clobber the viewed one, or write
// to detached nodes (the "· idle ·" on switch-back bug).
// True only when this stream's host is the
// conversation ACTUALLY MOUNTED in a pane right now (pane's .conv-host === s.host).
// This is the pull-guard for every timer paint: a background generating conv can
// never paint the shared per-pane slot, even if its host is still connected
// somewhere (2026-09-13 tok/s/ctx leak).
function _streamOwnsPaneSlot(s) {
  if (!s || !s.host || !s.host.isConnected) return false;
  const pane = s.host.closest && s.host.closest('#messages, #messagesSide');
  if (!pane) return false;
  const mounted = pane.querySelector(':scope > .conv-host');
  return !!mounted && mounted === s.host;
}
// The ripple icon's "thinking" state is part of the conversation's record; the
// pane showing it repaints the icon.
function _setThinkingIcon(convId, on) {
  const s = convId != null ? convStreams.get('' + convId) : null;
  if (!s) return;
  s._thinking = !!on;
  _convChanged(s, 'thinking');
}

// Live-line markup, rebuilt into the slot whenever this conversation owns it.
const _LIVE_TIMER_HTML = () =>
  _timerNnBtn() +
  '<span class="mt-ctx">– ctx</span>' +
  '<span class="mt-sep">·</span><span class="mt-time">0s</span>' +
  '<span class="mt-sep mt-rate-sep">·</span><span class="mt-rate">0 tok/s</span>' +
  '<span class="mt-sep mt-todos-sep" hidden>·</span><span class="mt-todos"></span>';

// A turn starts being timed. This only touches the conversation's record and
// starts its 1 s tick; the pane showing the conversation paints the live line
// (timer widget, _paintLiveTimer). Off screen, the tick paints nothing.
function startTotalTimer(stream) {
  if (!stream) return;
  clearInterval(stream.timerInterval);   // a turn that never reached endTotalTimer must not leave a second tick
  stream.timerStart = Date.now();
  stream.lastRate = 0; stream._rateBuf = [];   // live estimate starts empty
  stream._turnToks = 0; stream._turnDecodeMs = 0;   // exact per-round counts, for the settled line only
  stream._turnProfile = null;   // timing payload arrives at turn end (rate popup)
  stream._turnTimed = true;     // from here until endTotalTimer the bar shows the live line
  stream._turnBlank = false;
  stream._thinking = false;
  // Do NOT reset stream.todos here. It is the persistent checklist (task tree),
  // carried across turns + reloads (meta.todos → hydrate → s.todos) and seeded
  // into the worker via config.todos so write_todos OPS apply to the existing
  // tree. Nulling it (a relic of the old full-replace design) detached the
  // checklist every turn — buildAgentConfig, called right after this, would read
  // null → empty tree → the model rewrites and loses state.
  _convChanged(stream, 'tick');
  stream.timerInterval = setInterval(() => _convChanged(stream, 'tick'), TIMER_TICK_MS);
}
// Paint a conversation's live line into a timer slot. Called ONLY by the timer
// pane widget, for the conversation mounted in that slot's pane; it rebuilds the
// line's structure when the slot holds anything else (another conversation's
// line, a settled line, the placeholder) — that is what re-attaches the ticking
// timer when you return to a conversation that is still generating.
function _paintLiveTimer(slot, stream) {
  const set = (node, txt) => { if (node && node.textContent !== txt) node.textContent = txt; };
  const id = '' + (stream.id || '');
  if (slot.dataset.convId !== id || slot.classList.contains('done') || !slot.querySelector('.mt-time')) {
    slot.classList.remove('done');
    slot.dataset.convId = id;
    slot.innerHTML = _LIVE_TIMER_HTML();
    _wireCtxCounter(slot, stream.id);
    _paintProjChip(slot, stream.id);
  }
  // The dock chip must NEVER be missing from the timer row: the rebuild above
  // wiped it at every round start (2026-09-16 bug: chip gone until turn end).
  // Self-heal on every tick — any wipe path that ever misses its re-stamp is
  // caught here within a tick, no exceptions.
  if (!slot.querySelector(':scope > .mt-folder')) _paintDockChip(slot, stream);
  // Ripple while a completion is actively streaming (respond()/plain content),
  // not only while a thought box is open. `generating` is the single source of
  // truth — true from send until the stream ends/aborts — re-asserted each tick
  // because the live line may have just been rebuilt above.
  const _snn = slot.querySelector('.mt-nn');
  if (_snn) { _snn.classList.toggle('streaming', !!stream.generating); _snn.classList.toggle('thinking', !!stream._thinking); }
  set(slot.querySelector('.mt-time'), fmtElapsed((Date.now() - stream.timerStart) / 1000));
  _paintRate(slot, _rateNow(stream), stream.id);   // recomputed every tick: it decays to 0 when the stream goes quiet
  const todosEl = slot.querySelector('.mt-todos');
  if (todosEl) {
    const t = stream.todos;
    const tsep = slot.querySelector('.mt-todos-sep');
    if (tsep) tsep.hidden = !t || !t.length;
    if (!t || !t.length) { set(todosEl, ''); }
    else {
      const cur = t.filter(x => x && x.status === 'completed').length;   // completed only — match the checklist card
      set(todosEl, cur + '/' + t.length);
      if (!todosEl._mtTodosWired) {
        todosEl._mtTodosWired = true;
        todosEl.style.cursor = 'pointer';
        todosEl.title = 'Checklist — click for details';
        todosEl.addEventListener('click', (e) => {
          e.stopPropagation();
          showCmdPanelForEl(todosEl, buildTodosView((stream.todos || []).slice()), 'Checklist');
        });
      }
    }
  }
}

// The turn is over (done, stopped or failed). Records it on the conversation
// (lastTurn — also when the conversation is off screen, so coming back shows
// THIS turn) and announces it; the pane showing the conversation paints the
// settled line. label === null = cancelled with nothing to show.
function endTotalTimer(stream, label) {
  if (!stream) return;
  lpSettle(stream.host);   // the live note stops pulsing
  clearInterval(stream.timerInterval);   // always: the bar must stop counting even if nothing is painted
  stream.timerInterval = null;
  stream._thinking = false;
  if (!stream._turnTimed) return;
  stream._turnTimed = false;
  const sec = (Date.now() - stream.timerStart) / 1000;
  const u = stream.lastUsage;
  const comp = u && typeof u.completion_tokens === 'number' ? u.completion_tokens : 0;
  // Settled rate prefers the turn's accumulated decode-only tok/s (exact tokens
  // over decode spans = real model speed); falls back to completion/wall when a
  // provider never reported per-round usage.
  const rate = (stream._turnToks > 0 && stream._turnDecodeMs > 0)
    ? stream._turnToks / (stream._turnDecodeMs / 1000)
    : ((comp > 0 && sec > 0.05) ? comp / sec : 0);
  if (label !== null) stream.lastTurn = {
      sec, label: typeof label === 'string' ? label : 'done', completionTokens: comp, rate,
      profile: stream._turnProfile || null,
      ...(stream._turnTimestamps ? { timestamps: stream._turnTimestamps } : {}),
    };
  stream._turnBlank = label === null;
  _convChanged(stream, 'turnEnd');
}

// ---- report-conversation button in the idle timer bar (next to ctx) ----
// A permanent escape hatch for flagging the current conversation, because the bubble-embedded
// report action was removed (2026-09-02) — the idle-bar flag is now the ONLY report entry point.
// Same transport as the old bubble action: best-effort POST via reportConversation, never breaks the chat.
const REPORT_SVG_INLINE = '<svg viewBox="0 -960 960 960"><path d="M242-840h444v512L408-40l-39-31q-6-5-9-14t-3-22v-10l45-211H103q-24 0-42-18t-18-42v-81.84q0-7.16-1.5-14.66T43-499l126-290q8.88-21.25 29.59-36.13Q219.31-840 242-840Zm384 60H229L103-481v93h373l-53 249 203-214v-427Zm0 427v-427 427Zm60 25v-60h133v-392H686v-60h193v512H686Z"/></svg>';

// Per-conversation context popup — the breakdown that used to live in the sidebar,
// now anchored to the conversation's own ctx counter. Reported tokens only: size,
// % of the window, and headroom. Dismisses on outside click / Escape / scroll.
let _ctxPopupEl = null, _ctxPopupCleanup = null;
function _closeContextPopup() {
  if (_ctxPopupCleanup) { try { _ctxPopupCleanup(); } catch (_) {} _ctxPopupCleanup = null; }
  if (_ctxPopupEl) { _ctxPopupEl.remove(); _ctxPopupEl = null; }
}
async function openContextPopup(convId, anchorEl) {
  if (_ctxPopupEl) { _closeContextPopup(); return; }   // toggle off if already open
  const T = (typeof SandpieTokens !== 'undefined') ? SandpieTokens : null;
  let used = 0, win = null;
  if (T) { try { used = await T.conversationTokens(convId); } catch (_) {} try { win = T.contextWindow(convId); } catch (_) {} }

  const pop = document.createElement('div');
  pop.className = 'ctx-popup';
  const rows = [];
  if (!used) {
    rows.push('<div class="ctx-popup-note">No token usage reported for this conversation yet.</div>');
  } else {
    rows.push(`<div class="ctx-popup-row"><span>Context size</span><b>${TOK_FMT(used)} tokens</b></div>`);
    if (win) {
      const pct = Math.min(100, (used / win) * 100);
      rows.push(`<div class="ctx-popup-bar"><div style="width:${pct.toFixed(1)}%"></div></div>`);
      rows.push(`<div class="ctx-popup-row"><span>${pct.toFixed(pct < 10 ? 1 : 0)}% of ${TOK_FMT(win)}</span></div>`);
    } else {
      rows.push('<div class="ctx-popup-note">Context window unknown for this model.</div>');
    }
  }
  // Turn fold (worker foldDeliveredTurns): what the last request left out of the
  // context — earlier turns' tool work, summed in chars, shown as ~4 chars a token.
  // Breakdown of the last request (worker contextParts): each part's share of its chars,
  // scaled to the reported context size so the rows add up to it (~4 chars a token when
  // no size is reported). Pictures are set apart at ~1,500 tokens each.
  const _parts = (convStreams.get(convId) || {})._ctxParts;
  if (_parts) {
    const IMG_TOK = 1500;
    const keys = [['skills', 'Skills'], ['base', 'System prompt'], ['memories', 'Memories'], ['toolCalls', 'Tool calls'], ['toolResults', 'Tool results'], ['toolDefs', 'Tool definitions'], ['messages', 'Messages']];
    const chars = keys.reduce((s, [k]) => s + (_parts[k] || 0), 0);
    const imgTok = (_parts.images || 0) * IMG_TOK;
    const perChar = used && chars && used > imgTok ? (used - imgTok) / chars : 0.25;
    rows.push('<div class="ctx-popup-note">Estimated breakdown</div>');
    for (const [k, label] of keys) rows.push(`<div class="ctx-popup-row"><span>${label}</span><b>${TOK_FMT((_parts[k] || 0) * perChar)} tokens</b></div>`);
    if (_parts.images) rows.push(`<div class="ctx-popup-row"><span>${_parts.images} picture${_parts.images === 1 ? '' : 's'}</span><b>${TOK_FMT(imgTok)} tokens</b></div>`);
  }
  const _fold = (convStreams.get(convId) || {})._foldStats;
  if (_fold) {
    rows.push(`<div class="ctx-popup-row"><span>Folded away</span><b>${_fold.chars ? TOK_FMT(Math.round(_fold.chars / 4)) + ' tokens' : 'nothing yet'}</b></div>`);
    if (_fold.turns) rows.push(`<div class="ctx-popup-note">Tool work of ${_fold.turns} earlier turn${_fold.turns === 1 ? '' : 's'}, each left as a short note.</div>`);
  }
  pop.innerHTML = `<div class="ctx-popup-title">Context</div>${rows.join('')}`;
  document.body.appendChild(pop);
  _ctxPopupEl = pop;

  // Position above the anchor, clamped to the viewport.
  const r = anchorEl.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  let top = r.top - pr.height - 8;
  if (top < 8) top = r.bottom + 8;                         // flip below if no room above
  let left = Math.min(Math.max(8, r.left), window.innerWidth - pr.width - 8);
  pop.style.top = top + 'px';
  pop.style.left = left + 'px';

  const onDocClick = (e) => { if (_ctxPopupEl && !_ctxPopupEl.contains(e.target) && e.target !== anchorEl) _closeContextPopup(); };
  const onKey = (e) => { if (e.key === 'Escape') _closeContextPopup(); };
  setTimeout(() => document.addEventListener('mousedown', onDocClick), 0);
  document.addEventListener('keydown', onKey);
  window.addEventListener('scroll', _closeContextPopup, { capture: true, once: true });
  _ctxPopupCleanup = () => { document.removeEventListener('mousedown', onDocClick); document.removeEventListener('keydown', onKey); };
}

// Turn-time profile popup — where the turn's wall time went, from the worker's
// `timing` event (the same payload the admin panel consumes): prefill (queue +
// connect + prompt processing) vs decode (token generation) vs tool execution
// vs mid-turn compaction, plus the residual (steer waits, suspension, gaps).
// Anchored to the clicked tok/s readout; shares the ctx-popup chrome/dismissal.
function _rateRows(p) {
  const P = v => Math.max(0, Math.round(v || 0));
  const wall = P(p.wall_ms), comp = P(p.completion_ms), dec = P(p.decode_ms);
  const pre = Math.max(0, comp - dec);   // same derivation as the admin panel
  const tool = P(p.tool_ms), cx = P(p.compaction_ms);
  const idle = Math.max(0, wall - comp - tool - cx);
  const pct = ms => wall > 0 ? ((ms / wall) * 100).toFixed(ms / wall < 0.1 ? 1 : 0) + '%' : '–';
  const fmt = ms => ms >= 10000 ? (ms / 1000).toFixed(1) + 's' : Math.round(ms) + 'ms';
  const row = (label, ms, cls) => `<div class="ctx-popup-row"><span>${label}</span><b class="${cls || ''}">${fmt(ms)} · ${pct(ms)}</b></div>`;
  const rows = [];
  rows.push(`<div class="ctx-popup-row"><span>Turn wall time</span><b>${fmt(wall)}</b></div>`);
  rows.push(row('Prefill (queue + prompt)', pre, 'rp-prefill'));
  rows.push(row('Decode (generation)', dec, 'rp-decode'));
  rows.push(row('Tool execution', tool, 'rp-tool'));
  if (cx > 0) rows.push(row('Compaction', cx, 'rp-cx'));
  rows.push(row('Other / idle', idle));
  // Suspension (worker timer stalls / freezes). suspend_hidden_ms is the slice
  // that happened while the tab was hidden — the keep-alive diagnostic number:
  // a big hidden suspension on Android means the tool loop WAS throttled.
  const susp = P(p.suspend_ms), suspH = P(p.suspend_hidden_ms);
  if (susp > 0) {
    rows.push(row('Suspension (frozen/stalled)', susp, 'rp-susp'));
    if (suspH > 0) rows.push(row('&nbsp;&nbsp;\u2514 while hidden', suspH));
    if (p.suspend_max_ms > 0) rows.push(`<div class="ctx-popup-note">Worst single gap ${fmt(P(p.suspend_max_ms))} · ${p.suspend_events || 0} event(s)</div>`);
  }
  if (p.completion_tokens > 0 && dec > 0) rows.push(`<div class="ctx-popup-note">Decode rate ${RATE_FMT(p.completion_tokens / (dec / 1000))} · ${p.completion_tokens.toLocaleString('en-US')} tokens over ${p.rounds || '?'} round(s)</div>`);
  return rows.join('');
}
function openRatePopup(convId, anchorEl) {
  if (_ctxPopupEl) { _closeContextPopup(); return; }   // toggle off if already open
  const s = convStreams.get(convId);
  const p = s && s._turnProfile;
  const pop = document.createElement('div');
  pop.className = 'ctx-popup';
  pop.innerHTML = '<div class="ctx-popup-title">Turn profile</div>' +
    (p ? _rateRows(p) : '<div class="ctx-popup-note">' + (s && s.generating
      ? 'No turn profile yet — it appears once the current turn finishes.'
      : 'No turn profile recorded for this turn.') + '</div>');
  document.body.appendChild(pop);
  _ctxPopupEl = pop;
  const r = anchorEl.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  let top = r.top - pr.height - 8;
  if (top < 8) top = r.bottom + 8;                         // flip below if no room above
  let left = Math.min(Math.max(8, r.left), window.innerWidth - pr.width - 8);
  pop.style.top = top + 'px';
  pop.style.left = left + 'px';
  const onDocClick = (e) => { if (_ctxPopupEl && !_ctxPopupEl.contains(e.target) && e.target !== anchorEl) _closeContextPopup(); };
  const onKey = (e) => { if (e.key === 'Escape') _closeContextPopup(); };
  setTimeout(() => document.addEventListener('mousedown', onDocClick), 0);
  document.addEventListener('keydown', onKey);
  window.addEventListener('scroll', _closeContextPopup, { capture: true, once: true });
  _ctxPopupCleanup = () => { document.removeEventListener('mousedown', onDocClick); document.removeEventListener('keydown', onKey); };
}

/* expose timer globals for sandpie-test.html inline scripts */
window.toggleThoughts = toggleThoughts;
window.startTotalTimer = startTotalTimer;
window.endTotalTimer = endTotalTimer;

/* =============================================================================
   Boot — render the conversation list and restore the last-open chat. Runs on
   DOMContentLoaded (NOT at module-eval) so artifacts.js has loaded before a
   restored message can call renderArtifact(). The saved theme is restored
   separately by themes.js.
   ============================================================================= */
// Generic background-op indicator (reuses the compaction spinner styling). Used
// for lessons distillation and memory consolidation, which are silent LLM calls
// the user should see running. Keyed so multiple ops don't collide.
// Short title for a conversation (first user message, clipped), from its live
// stream. Returns '' if the stream is gone — the banner then omits the name.
function _shortConvTitle(convId) {
  try {
    const s = convStreams.get(convId);
    const msgs = s && s.messages;
    const fu = msgs && msgs.find(m => m.role === 'user');
    if (!fu) return '';
    const t = typeof fu.content === 'string'
      ? fu.content
      : (Array.isArray(fu.content) ? fu.content.filter(p => p && p.type === 'text').map(p => p.text).join(' ') : '');
    const clipped = (t || '').trim().slice(0, 40);
    return clipped && (t.trim().length > 40) ? clipped + '…' : clipped;
  } catch (_) { return ''; }
}
// A background op's progress pill in the conversation it belongs to, and only there.
// Work that belongs to no conversation uses the app banner (Sandpie.banner).
function showBgProgress(convId, key, text) {
  try {
    const s = convStreams.get(convId);
    const host = s && s.host;   // only the conversation this op belongs to
    if (!host || host.querySelector('.bg-progress[data-key="' + key + '"]')) return;
    const el = document.createElement('div');
    el.className = 'compaction-progress bg-progress';
    el.dataset.key = key;
    el.innerHTML = '<span class="cp-spin" aria-hidden="true"></span><span>' + text + '</span>';
    appendContent(host, el);
    if (shouldAutoScroll(host) || isAtBottom(host)) host.scrollTop = host.scrollHeight;
  } catch (_) {}
}
function hideBgProgress(convId, key) {
  try {
    const s = convStreams.get(convId);
    const host = s && s.host;
    if (host) host.querySelectorAll('.bg-progress[data-key="' + key + '"]').forEach(e => e.remove());
  } catch (_) {}
}


// ---------------------------------------------------------------------------
// Archived-conversation listing and metadata helpers. The unified Search modal
// owns archive discovery; these helpers hydrate only the rows it needs.
// One-time backfill (after the first sync): give every archived legacy .json a small
// meta sidecar so listing never reads the large body. Idempotent; the .json stays.
let _archBackfillDone = false;
async function backfillArchivedMetas() {
  if (_archBackfillDone) return;
  _archBackfillDone = true;
  try {
    const entries = await opfs.listDir(ARCHIVED_DIR).catch(() => []);
    const legacy = entries.filter(e => e.kind === 'file' && e.name.endsWith('.json') && !e.name.endsWith(META_SUFFIX));
    if (!legacy.length) return;
    let done = 0;
    for (const e of legacy) {
      const id = e.name.slice(0, -5);
      if (await opfs.exists(metaPath(id, true)).catch(() => false)) continue;
      try {
        const data = JSON.parse(await opfs.read(convPath(id, true)));
        const meta = {
          id,
          title: data.title || '(no title)',
          created: data.created || data.updated || '',
          updated: data.updated || '',
          msgCount: (data.messages || []).length,
        };
        if (data.pinned) meta.pinned = true;
        const mp = metaPath(id, true);
        await opfs.write(mp, JSON.stringify(meta));
        Sandpie.events.emit('file:changed', mp);
        done++;
      } catch (_) { /* unreadable body: leave it; the lazy path still lists the id */ }
      if (done % 10 === 0) await new Promise(r => setTimeout(r, 0));   // yield: never block a turn
    }
    if (done) console.info('[sandpie] Archived-meta backfill: ' + done + ' legacy conversation(s) sidecar-ed');
  } catch (e) { console.warn('[sandpie] archived backfill failed:', e); }
}

// Lazy archived listing (archive-dehydration step 2). Phase 1 is a pure name
// scan of ARCHIVED_DIR — zero file reads; ids are ISO timestamps, so sorting by
// id IS sorting by date. Phase 2 reads metas ONLY for the ids a caller asks for
// (one page at a time); a background fill then reads the rest in idle chunks so
// counts / alpha sort / title search converge. Cloud-only rows (meta dehydrated
// to the cloud) merge in from the sync provider's cloud index with no marker and
// hydrate on demand when opened.
const _archScan = { ids: null, cloudIds: null };   // ordered newest-first id lists
function _archScanInvalidate() { _archScan.ids = null; _archScan.cloudIds = null; }
async function _archLocalIds() {
  if (_archScan.ids) return _archScan.ids;
  let entries = [];
  try { entries = await opfs.listDir(ARCHIVED_DIR); } catch { /* empty */ }
  const ids = [], seen = new Set();
  for (const e of entries) {
    if (e.kind !== 'file') continue;
    if (e.name.endsWith(META_SUFFIX)) { const id = e.name.slice(0, -META_SUFFIX.length); if (!seen.has(id)) { seen.add(id); ids.push(id); } }
    else if (e.name.endsWith('.json')) {
      const id = e.name.slice(0, -5);
      if (!seen.has(id)) { seen.add(id); ids.push(id); }   // legacy .json (meta sidecar may come later)
    }
  }
  ids.sort((a, b) => b.localeCompare(a));   // id = ISO timestamp → newest first
  _archScan.ids = ids;
  return ids;
}
async function _archCloudIds() {
  if (_archScan.cloudIds) return _archScan.cloudIds;
  const ids = [];
  try {
    const sp = window.Sandpie && Sandpie.syncProvider && Sandpie.syncProvider();
    let idx = null;
    if (sp && sp.lsDir) idx = await sp.lsDir(ARCHIVED_DIR, { recursive: false });   // the archive is one flat folder
    if (idx) {
      const prefix = ARCHIVED_DIR + '/';
      const seen = new Set();
      for (const rel of Object.keys(idx)) {
        if (!rel.startsWith(prefix)) continue;
        const name = rel.slice(prefix.length);
        const id = name.replace(/\.(?:jsonl|txt|meta\.json|json)$/, '');
        if (id && !seen.has(id)) { seen.add(id); ids.push(id); }
      }
    }
  } catch (e) {
    // Not cached: the next open of the tab asks again. Said, so a short list is not taken as all.
    console.warn('[archive] cloud listing failed:', e && e.message);
    try { window.opfs && opfs._toast && opfs._toast("Couldn't reach your cloud storage — archived chats only on this device are shown.", 5000); } catch (_) {}
    return ids.sort((a, b) => b.localeCompare(a));
  }
  ids.sort((a, b) => b.localeCompare(a));
  _archScan.cloudIds = ids;
  return ids;
}
// Instant listing: every archived id as a skeleton row (title '(loading…)' until
// its meta is read). Never blocks on file I/O beyond the single listDir.
async function listArchived() {
  const [local, cloud] = await Promise.all([_archLocalIds(), _archCloudIds()]);
  const seen = new Set();
  const out = [];
  for (const id of [...local, ...cloud]) {
    if (seen.has(id)) continue;
    seen.add(id);
    const key = 'a:' + id;
    const cached = _convRowCache.get(key);
    out.push(cached || { id, title: '(loading…)', updated: id, pinned: false, archived: true, _format: null, _pending: true });
  }
  return out;
}
// Read the real rows for a set of ids (one page). Archived metas are on-demand,
// so a missing one is fetched from the cloud (a few at a time). Returns the rows
// found; offline / unreadable ones stay skeleton rows.
const _archRowInflight = new Map();   // id → Promise<row|null>: overlapping refreshes share one fetch
async function readArchivedRows(ids) {
  const rows = [];
  const todo = ids.slice();
  const readOne = async (id) => {
    let format = null;
    if (await ensureLocalConvFile(metaPath(id, true))) format = 'new';
    else if (await opfs.exists(convPath(id, true)).catch(() => false)) format = 'old';
    const row = format ? await readConvMetaRow(id, true, format, false) : null;
    if (row) _convRowCache.set('a:' + id, row);
    return row;
  };
  const worker = async () => {
    while (todo.length) {
      const id = todo.shift();
      const key = 'a:' + id;
      if (_convRowCache.has(key)) { rows.push(_convRowCache.get(key)); continue; }
      let p = _archRowInflight.get(id);
      if (!p) { p = readOne(id).finally(() => _archRowInflight.delete(id)); _archRowInflight.set(id, p); }
      const row = await p;
      if (row) rows.push(row);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, ids.length) }, worker));
  return rows;
}
// ---- Rubber-band multi-select (shift+drag on empty sidebar space) + clear ----//
// A translucent band is drawn from the press point as the pointer drags, and every
// conv row its rectangle intersects joins the selection. Drops the band on release.
// Also: Esc in the sidebar clears the current selection.
let _rbActive = false, _rbStart = null;
function _installConvListGestures() {
  const ul = $('convList');
  if (!ul) return;
  const band = document.createElement('div');
  band.className = 'conv-rubber';
  band.style.display = 'none';
  document.body.appendChild(band);
  const styleBand = (x, y) => {
    const a = _rbStart;
    const left = Math.min(a.x, x), top = Math.min(a.y, y);
    band.style.left = left + 'px'; band.style.top = top + 'px';
    band.style.width = (Math.abs(x - a.x)) + 'px';
    band.style.height = (Math.abs(y - a.y)) + 'px';
    band.style.display = 'block';
    const rbRect = band.getBoundingClientRect();
    _selConvs.clear();
    for (const li of ul.querySelectorAll('li[data-cid]')) {
      const lr = li.getBoundingClientRect();
      const hit = !(lr.right < rbRect.left || lr.left > rbRect.right ||
                    lr.bottom < rbRect.top || lr.top > rbRect.bottom);
      if (hit) _selConvs.add(li.dataset.cid);
    }
    _selHighlight();
  };
  ul.addEventListener('pointerdown', (ev) => {
    if (!ev.shiftKey) return;                 // only shift+drag selects
    if (ev.target !== ul && ev.target.closest('li[data-cid]')) { return; } // starting on a row: let normal click handle it
    _rbActive = true; _rbStart = { x: ev.clientX, y: ev.clientY };
    ev.preventDefault();
  });
  ul.addEventListener('pointermove', (ev) => {
    if (!_rbActive) return;
    styleBand(ev.clientX, ev.clientY);
  });
  const _rbEnd = () => {
    if (!_rbActive) return;
    _rbActive = false;
    band.style.display = 'none';
    _rbStart = null;
  };
  ul.addEventListener('pointerup', _rbEnd);
  ul.addEventListener('pointercancel', _rbEnd);
  // Click on empty sidebar space clears the selection (same as Esc).
  ul.addEventListener('click', (ev) => {
    if (ev.target === ul && _selConvs.size) _selClear();
  });
  // Clicking ANYWHERE outside the conversation list clears the selection -
  // a mousedown on the document that is not inside a conv-list row. Listens on
  // the whole document so the sidebar header, messages pane, etc. dismiss it.
  document.addEventListener('mousedown', (ev) => {
    if (!_selConvs.size) return;
    if (ev.target.closest && ev.target.closest('ul#convList')) return;
    _selClear();
  });
  // Esc clears the current multi-selection.
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && _selConvs.size) _selClear();
  });
}
// ---- Sidebar sort mode: temporal (default) or by project ------------------
// Per-device preference in localStorage; the two header buttons toggle it.
const _SORT_KEY = 'sandpie-conv-sort';
function _convSortMode() {
  try { return localStorage.getItem(_SORT_KEY) === 'project' ? 'project' : 'time'; } catch (_) { return 'time'; }
}
function _setConvSortMode(m) {
  try { localStorage.setItem(_SORT_KEY, m); } catch (_) {}
  _applyConvSortButtons();
  refreshConversationList();
}
function _applyConvSortButtons() {
  const tm = document.getElementById('sortTimeBtn');
  const pm = document.getElementById('sortProjBtn');
  if (!tm || !pm) return;
  const m = _convSortMode();
  tm.classList.toggle('active', m === 'time');
  pm.classList.toggle('active', m === 'project');
}
function _installConvSortToggle() {
  const tm = document.getElementById('sortTimeBtn');
  const pm = document.getElementById('sortProjBtn');
  if (!tm || !pm) return;
  tm.addEventListener('click', () => _setConvSortMode('time'));
  pm.addEventListener('click', () => _setConvSortMode('project'));
  _applyConvSortButtons();
}

function bootConversations() {
  if (typeof Sandpie !== 'undefined' && Sandpie.events) {
    // Memory consolidation (memory.js) — events existed but had no indicator.
    // Memory is shared by all chats: its progress is an app banner, not any chat's.
    Sandpie.events.on('memory:consolidate-start', () => Sandpie.banner.show('Consolidating memory…', { kind: 'progress', key: 'consolidate' }));
    Sandpie.events.on('memory:consolidate-end', () => Sandpie.banner.hide('consolidate'));
    // Invalidate the sidebar row cache when a conversation's meta changes
    // (title/updated/pinned) or is deleted. Only meta paths: `.jsonl` appends
    // fire constantly during a turn but never change a row.
    const invalidateConvRow = (path) => {
      const p = String(path || '');
      if (!_isConvJsonPath(p)) return;
      const id = (p.split('/').pop() || '').replace(/\.(?:meta\.)?json$/, '');
      if (!id) return;
      _convRowCache.delete('a:' + id);
      _convRowCache.delete('n:' + id);
      if (p.includes('/conversations/archived/')) { _archSearchInvalidate(); _archScanInvalidate(); }
    };
    Sandpie.events.on('file:changed', invalidateConvRow);
    Sandpie.events.on('file:deleted', invalidateConvRow);
    // The project list (folders.js) changed, or a chat's folder did: project mode groups by both.
    let _projRefresh = 0;
    const _projRepaint = () => {
      if (_convSortMode() !== 'project' || _projRefresh) return;
      _projRefresh = setTimeout(() => { _projRefresh = 0; refreshConversationList(); }, 50);
    };
    Sandpie.events.on('folders:projects', _projRepaint);
    Sandpie.events.on('folders:conv', _projRepaint);
    // PER-CONV provider: keep WARM streams in sync with meta.json changes made by
    // ANOTHER tab (shared OPFS) or another browser (the cloud sync pulls the meta).
    // Without this the stale in-memory providerId both displays the wrong model
    // and can overwrite the fresher meta on the next saveConv (last-writer-wins
    // with a stale value). Only the provider is synced here — title/messages
    // stay per-pane as they are.
    const syncWarmProvider = async (path) => {
      try {
        const p = String(path || '');
        if (!_isConvJsonPath(p)) return;
        const id = (p.split('/').pop() || '').replace(/\.(?:meta\.)?json$/, '');
        if (!id) return;
        const s = convStreams.get(id);
        if (!s || !s.messages || !s.messages.length) return;   // cold: mount reads meta fresh
        if (s._provDirty) return;                              // this tab has a newer explicit pick; its save wins
        const loc = await convLocation(id);
        if (!loc || loc.format !== 'new') return;              // legacy .json convs carry no provider meta
        const meta = JSON.parse(await opfs.read(metaPath(id, loc.archived)));
        const pid = meta.providerId || null;
        if ((s.providerId || null) !== pid) s.providerId = pid;
        const rl = meta.reasoningLevel || null;
        if ((s.reasoningLevel || null) !== rl) s.reasoningLevel = rl;
        const prj = meta.projectId || null;
        if ((s.projectId || null) !== prj) s.projectId = prj;
        if (((s.providerId || null) !== pid || (s.reasoningLevel || null) !== rl)
            && window.SandpieProviders && SandpieProviders.refreshPickers) SandpieProviders.refreshPickers();
      } catch (_) {}
    };
    Sandpie.events.on('file:changed', syncWarmProvider);
    // Auto-archive stale conversations once, after the initial the cloud sync
    // completes (splash still visible) — not on a timer.
    Sandpie.events.on('sync:done', () => {
      backfillArchivedMetas().then(() => autoArchiveStale());
      const sp = window.Sandpie && Sandpie.syncProvider && Sandpie.syncProvider();
      if (sp && typeof sp.migrateArchivedText === 'function') {
        sp.migrateArchivedText().then(r => {
          if (r && r.ok && r.migrated) { _archSearchInvalidate(); _archScanInvalidate(); }
        }).catch(e => console.warn('[sandpie] Archive text migration:', e));
      }
    });
    _installConvListGestures();
    _installConvSortToggle();
  }
  // Boot starts on a FRESH conversation (home screen, ctx 0). The last-open
  // chat is NOT auto-restored anymore (2026-09-02: opening the app used to
  // remount the previous conversation and show its ctx counter instead of 0).
  // The stale pointer is cleared BEFORE anything paints (the resting timer
  // placeholder reads it as a fallback), so the home screen always shows "– ctx".
  try { localStorage.removeItem('sandpie-active-conv'); } catch (_) {}
  (async () => {
    await refreshConversationList();
    refreshPaneBars();   // bar always shows on desktop from first paint — 'New chat' when no conversation is mounted
    _ensureTimerPlaceholders();   // resting timer bar present in the DOM from first paint, even with no conversation mounted
    const scrollEnd = () => { const m = paneScrollEl($('messages')); if (m) m.scrollTop = m.scrollHeight; };
    requestAnimationFrame(() => requestAnimationFrame(scrollEnd));
    document.querySelectorAll('#messages img').forEach(img => {
      if (!img.complete) img.addEventListener('load', scrollEnd, { once: true });
    });
    window._sandpieBootDone = true;
    // The app really booted (core.js sets _sandpieBootDone early, at load). The desktop
    // shell reloads a page that never gets here: a module that 502'd (desktop/main.js).
    window._sandpieAppReady = true;
  })();
  // Resume any in-flight generation after a tab refresh.

}
if (document.readyState === 'complete') {
  bootConversations();
} else {
  document.addEventListener('DOMContentLoaded', bootConversations, { once: true });
}

export {
  newConvId,
  convPath,
  ensureActiveConv,
  saveActiveConv,
  saveConv,
  renderHistoricalMessage,
  parkActiveConv,
  mountConv,
  loadConv,
  newConversation,
  listConversations,
  updateConvFile,
  renameConv,
  togglePinConv,
  toggleArchiveConv,
  duplicateConv,
  deleteConv,
  fmtRelTime,
  buildConvLi,
  refreshConversationList,
  refreshSendButtonForActive,
  setStreamSending,
  handleSubmit,
  handleButtonClick,

  sendSingle,
  buildAgentConfig,
  readAgentEvents,
  dispatchAgentEvent
};
