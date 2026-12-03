// routines.js — scheduled prompts.
//
// A routine is one Markdown file, sandpie/routines/<name>.md (the write_routine tool
// writes them; the user may too):
//
//   ---
//   title: Morning news digest
//   schedule: 0 8 * * 1-5          (5-field cron, @daily/@weekly/…, or "every 90m")
//   created: 2026-10-20T15:04:00.000Z
//   enabled: true
//   ---
//   <prose: what to do on every run>
//
// Each routine is ONE conversation (its meta carries `routine: <name>` and
// `routineLastRun`); every run appends a turn to it, opened by a dated divider.
// The schedule is checked while sandpie is open: at boot (after the first sync) and
// every 30 s. Missed slots collapse into ONE run — a daily routine that was not run
// for five days runs once, now. A new routine first runs at its next slot after
// `created`, not on creation.
//
// Public API (window.SandpieRoutines):
//   list()                  -> routines, sorted by title (sync; last scan)
//   rescan()                -> re-read the folder (async)
//   runNow(name)            -> run one immediately
//   setEnabled(name, on)    -> pause / resume (rewrites the frontmatter)
//   unregister(name)        -> delete the file; its conversation becomes a normal chat
//   remove(name)            -> delete the file AND its conversation
//   open(name)              -> open the .md in the file viewer
//   parseSchedule(s)        -> { prev(date), next(date) } | throws (shared with tests)
//   isRunning(name)
// Events: 'routines:changed' (list changed / a run started or ended).
(function () {
  'use strict';
  const DIR = 'sandpie/routines';
  const TICK_MS = 30000;
  const MAX_PARALLEL = 2;          // three morning routines must not hit the provider at once

  let _list = [];
  const _running = new Set();
  let _scan = null, _rescanAgain = false;
  const _firstSeen = new Map();    // hand-written file without `created`: when we first saw it

  const emit = () => { try { Sandpie.events.emit('routines:changed', {}); } catch (_) {} };
  const refreshSidebar = () => { try { Sandpie.refreshConversations(); } catch (_) {} };

  const parseSchedule = (src) => SandpieSchedule.parse(src);

  // ── files ─────────────────────────────────────────────────────────────────
  const pathOf = (name) => DIR + '/' + name + '.md';
  function splitFrontmatter(text) {
    const m = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
    if (!m) return { fm: {}, body: text.trim(), raw: null };
    const fm = {};
    for (const line of m[1].split(/\r?\n/)) {
      const k = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
      if (k) fm[k[1].toLowerCase()] = k[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    }
    return { fm, body: text.slice(m[0].length).trim(), raw: m[1] };
  }
  // Short stable fingerprint of the prose: a changed routine is marked on its divider.
  function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }

  async function readOne(name) {
    const file = pathOf(name);
    let text;
    try { text = await Sandpie.opfs.read(file); } catch (_) { return null; }
    const { fm, body } = splitFrontmatter(String(text));
    const r = { name, file, title: fm.title || fm.name || name, schedule: fm.schedule || '', enabled: !/^(false|no|off|0)$/i.test(fm.enabled || ''), body, hash: hash(body), error: null, sched: null };
    let created = Date.parse(fm.created || '');
    if (!created) {
      if (!_firstSeen.has(name)) { let mt = 0; try { mt = await Sandpie.opfsMtime(file); } catch (_) {} _firstSeen.set(name, mt || Date.now()); }
      created = _firstSeen.get(name);
    }
    r.created = created;
    try { r.sched = parseSchedule(r.schedule); } catch (e) { r.error = 'schedule: ' + e.message; }
    if (!r.body && !r.error) r.error = 'the routine has no instructions';
    return r;
  }

  async function rescan() {
    if (_scan) { _rescanAgain = true; return _scan; }
    _scan = (async () => {
      do {
        _rescanAgain = false;
        let entries = [];
        try { entries = await Sandpie.opfs.listDir(DIR); } catch (_) {}
        const names = entries.filter((e) => e.kind === 'file' && /\.md$/i.test(e.name)).map((e) => e.name.replace(/\.md$/i, ''));
        const rows = (await Promise.all(names.map(readOne))).filter(Boolean);
        // Link each routine to its conversation (meta.routine) and last run.
        let convs = [];
        try { convs = (await window.listConversations()) || []; } catch (_) {}
        for (const r of rows) {
          const c = convs.find((x) => x.routine === r.name);
          r.convId = c ? c.id : null;
          r.lastRun = c && c.routineLastRun ? Date.parse(c.routineLastRun) || 0 : 0;
          r.next = (r.sched && r.enabled) ? r.sched.next(new Date(), r.created) : null;
        }
        rows.sort((a, b) => a.title.localeCompare(b.title));
        const sig = (l) => JSON.stringify(l.map((r) => [r.name, r.title, r.convId, r.enabled, r.error, r.next && r.next.getTime(), r.lastRun]));
        const changed = sig(rows) !== sig(_list);
        _list = rows;
        if (changed) { emit(); refreshSidebar(); }
      } while (_rescanAgain);
    })();
    try { await _scan; } finally { _scan = null; }
  }

  // ── scheduling ────────────────────────────────────────────────────────────
  function isDue(r, now) {
    if (!r.enabled || r.error || !r.sched) return false;
    const slot = r.sched.prev(now, r.created);
    return !!slot && slot.getTime() > Math.max(r.lastRun || 0, r.created || 0);
  }
  async function run(r) {
    if (_running.has(r.name)) return { busy: true };
    if (!window.SandpieConv || !SandpieConv.runRoutine) return { error: 'conversations not loaded' };
    _running.add(r.name); emit(); refreshSidebar();
    try {
      return await SandpieConv.runRoutine({ name: r.name, title: r.title, body: r.body, hash: r.hash, schedule: r.schedule, convId: r.convId });
    } catch (e) {
      console.warn('[routines] run failed:', r.name, e);
      return { error: String((e && e.message) || e) };
    } finally {
      _running.delete(r.name);
      await rescan();
      emit(); refreshSidebar();
    }
  }
  // Listing reads only local files, so it never waits for the sync (like the
  // conversation list): a sync that fails or hangs must not hide the routines.
  // Running does wait — stale state would double-run or miss.
  // One page per slot. Every open sandpie (desktop app, browser tabs, other computers) runs
  // this schedule, and the synced last-run time can lag a minute: each of them used to run
  // the slot, in the same conversation, at once. The server records the first claim of
  // (user, routine, slot). No answer (offline, no account, an older server) → run, as before:
  // a routine that never runs is worse than one that runs twice.
  // routine → the slot this page already settled (ran it, or another page claimed it): the
  // server answers "won" again to the same page, and the run's last-run time may not have
  // landed yet when the next tick comes.
  const _claiming = new Set(), _settledSlots = new Map();
  async function claimSlot(name, slot) {
    try {
      const res = await fetch(new URL('/api/routines/claim', location.href).href, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ routine: name, slot, client: window.SandpieClientId || 'page' }),
      });
      if (!res.ok) return true;
      const j = await res.json().catch(() => null);
      return !(j && j.won === false);
    } catch (_) { return true; }
  }
  let _ticking = false;
  async function tick() {
    if (_ticking || !window.Sandpie) return;
    _ticking = true;
    try {
      await rescan();
      if (!Sandpie.initialSyncDone()) return;
      const now = new Date();
      for (const r of _list) {
        if (_running.size >= MAX_PARALLEL) break;
        if (_running.has(r.name) || _claiming.has(r.name) || !isDue(r, now)) continue;
        const slot = r.sched.prev(now, r.created).toISOString();
        if (_settledSlots.get(r.name) === slot) continue;
        _claiming.add(r.name);
        claimSlot(r.name, slot).then((won) => {
          _claiming.delete(r.name);
          _settledSlots.set(r.name, slot);
          if (won) run(r);   // not awaited: the next routine starts while this one generates
          else console.info('[routines] "' + r.name + '" ' + slot + ' runs on another page');
        });
      }
    } finally { _ticking = false; }
  }

  // ── actions (sidebar menu) ────────────────────────────────────────────────
  const find = (name) => _list.find((r) => r.name === name) || null;
  async function runNow(name) { await rescan(); const r = find(name); return r ? run(r) : { error: 'no routine ' + name }; }
  function open(name) { try { Sandpie.opfs.openFile(pathOf(name), name + '.md'); } catch (e) { console.warn('[routines] open failed', e); } }
  async function setEnabled(name, on) {
    const file = pathOf(name);
    let text; try { text = String(await Sandpie.opfs.read(file)); } catch (_) { return; }
    const { raw } = splitFrontmatter(text);
    if (raw == null) text = '---\nenabled: ' + on + '\n---\n\n' + text;
    else {
      const nraw = /^enabled\s*:/im.test(raw) ? raw.replace(/^enabled\s*:.*$/im, 'enabled: ' + on) : raw + '\nenabled: ' + on;
      text = text.replace(raw, nraw);
    }
    await Sandpie.opfs.write(file, text);
    Sandpie.events.emit('file:changed', file);
    await rescan();
  }
  // Rename: the title lives in the .md frontmatter (the file NAME is the stable id
  // and stays); the conversation's meta title follows on the next rescan via the
  // routine link. Only the frontmatter line is touched.
  async function rename(name, current) {
    const next = await window.sandpiePrompt('Rename routine', current);
    if (next == null) return;
    const trimmed = next.trim();
    if (!trimmed || trimmed === current) return;
    const file = pathOf(name);
    let text; try { text = String(await Sandpie.opfs.read(file)); } catch (_) { return; }
    const { raw } = splitFrontmatter(text);
    if (raw == null) text = '---\ntitle: ' + trimmed + '\n---\n\n' + text;
    else {
      const nraw = /^title\s*:/im.test(raw) ? raw.replace(/^title\s*:.*$/im, 'title: ' + trimmed) : raw + '\ntitle: ' + trimmed;
      text = text.replace(raw, nraw);
    }
    await Sandpie.opfs.write(file, text);
    Sandpie.events.emit('file:changed', file);
    await rescan();
  }
  async function deleteFile(name) {
    const file = pathOf(name);
    try { await Sandpie.opfs.remove(file); } catch (_) {}
    Sandpie.events.emit('file:deleted', file);   // removes the cloud copy too
  }
  // Demote: the routine stops; its conversation stays, as a normal chat.
  async function unregister(name) {
    const r = find(name);
    await deleteFile(name);
    if (r && r.convId) { try { await window.updateConvFile(r.convId, { routine: undefined, routineLastRun: undefined }); } catch (_) {} }
    _list = _list.filter((x) => x.name !== name);
    emit(); refreshSidebar();
    await rescan();
  }
  async function remove(name) {
    const r = find(name);
    const T = (s, v) => (window.SandpieLanguage && SandpieLanguage.t) ? SandpieLanguage.t(s, v) : s.split('{x}').join(v.x);
    if (!confirm(T(r && r.convId ? 'Delete the routine "{x}" and its conversation?' : 'Delete the routine "{x}"?', { x: (r && r.title) || name }))) return;
    await deleteFile(name);
    if (r && r.convId && window.SandpieConv && SandpieConv.deleteFiles) await SandpieConv.deleteFiles(r.convId);
    _list = _list.filter((x) => x.name !== name);
    emit(); refreshSidebar();
  }

  window.SandpieRoutines = {
    list: () => _list.slice(),
    rescan, runNow, open, setEnabled, rename, unregister, remove, parseSchedule,
    isRunning: (name) => _running.has(name),
    tick,
  };

  // Boot: the first tick lists the routines at once and runs due ones only after the
  // initial sync (tick() checks it); then every 30 s,
  // and right away when the tab comes back (a laptop waking from sleep).
  function boot() {
    setInterval(tick, TICK_MS);
    setTimeout(tick, 1500);
    try {
      Sandpie.events.on('sync:done', () => tick());
      Sandpie.events.on('routines:files', () => rescan());
      // A routine's conversation was deleted or archived elsewhere: relink.
      // (an active chat's meta is in sandpie/config/chats, its body in sandpie/conversations)
      Sandpie.events.on('file:deleted', (p) => { if (/^sandpie\/(routines|conversations|config\/chats)\//.test(String(p || ''))) rescan(); });
    } catch (_) {}
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
    window.addEventListener('focus', () => tick());
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
