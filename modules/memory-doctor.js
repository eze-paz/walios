// sandpie /modules/memory-doctor.js: the memory doctor sorts the memory store in the background,
// by itself, for every user, with no human review. There is no command and no undo.
//
// Design: docs/plans/memory-doctor.md (doctor v2). Tests: tests/memory-doctor/run-module.mjs runs
// THIS file under Node on a real notes folder; tests/memory-doctor/e2e.mjs drives the app. In short:
//   - When it runs: memory.js calls autoStart() when a prompt is built and there are notes the
//     doctor has not filed yet (all of them, the first time), at most every 10 minutes per tab.
//     An interrupted run resumes by itself when the app opens.
//   - Structure (pages, topics, ordering, core membership) is computed by code from the notes.
//     The model is only a cached oracle: one question about ONE note or ONE pair, prompt from
//     content only, answer cached by a hash of the prompt in sandpie/memory/.doctor/calls.jsonl.
//     That cache is also the checkpoint: an interrupted run replays it and continues, and a
//     rerun on unchanged notes makes no calls and changes nothing.
//   - A note is archived (moved to sandpie/memory/.pruned/) only when EVERY unit (sentence /
//     list item, split by code) is dead by 3 unanimous votes, by a "marked superseded" line, or
//     because a newer live note states or contradicts it. Nothing is deleted; notes are never
//     rewritten.
//   - Output: MEMORY.md (always-loaded core of working practices + one index line per page) and
//     page-<project>[--<topic>].md wiki pages next to the notes ([[name]] links, type: page).
//     Every line is a note's hook: one cached model-written line, checked by code.
//   - No model, no run: a run starts with one test call to its model and stops, changing
//     nothing, if that fails or if 3 questions in a row get no answer. After a failed run,
//     autoStart waits 6 hours before trying again.
//   - Usage log: tool calls that read or write a note are logged per device and day in
//     .doctor/usage-<device>.jsonl, the input for archiving unused notes later.
//     memory.js injects MEMORY.md once it carries MEMORY_MARK.
//   - One doctor, one thread: a Web Lock per browser, a lease file across devices, one model call
//     at a time. It runs alongside chats and never waits for them.
(function (root) {
  'use strict';
  if (typeof window === 'undefined') return;   // page only (the worker side of v1 is gone)

  const DIR = 'sandpie/memory', DOC = DIR + '/.doctor', PRUNED = DIR + '/.pruned';
  const CACHE = DOC + '/calls.jsonl', LEASE = DOC + '/lease.json', LAST = DOC + '/last-run.json', JOB = DOC + '/job.json';
  const MEMORY_MARK = '<!-- sandpie memory (memory doctor): Always = working practices; Pages = one page per project -->';
  const RETRY_AFTER_ERROR_MS = 6 * 60 * 60 * 1000;
  const RESUME_DELAY_MS = (() => { try { return +localStorage.getItem('sandpie-memdoc-resume-ms') || 10000; } catch (_) { return 10000; } })();
  const ORACLE_V = 'v2.1', VOTES = 3, CORE_CAP = 4000, TOPIC_MIN = 15, TOPIC_MAX = 30, PAIR_MIN = 0.25;
  const MODEL = () => { try { return localStorage.getItem('sandpie-memdoc-model') || 'GLM-5.3-Flash'; } catch (_) { return 'GLM-5.3-Flash'; } };
  // Sandpie's own retired list: things sandpie removed. Same for every user; ships with the app.
  // "project: <key>" lines retire a whole project key (its notes lose that page).
  const RETIRED_ALL = [
    'run_python / Pyodide in-browser Python (removed 2026-11-08; Python now runs as python3 in walios via run_walios)',
    'Loop Lab / Ralph loop in the sandpie app (removed from main 2026-08-06; modules/loop-lab.js no longer exists)',
    'project: pyodide-ssh',
  ];
  const RETIRED = RETIRED_ALL.filter((l) => !/^project:/i.test(l));
  const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const RETIRED_PROJECTS = new Set(RETIRED_ALL.filter((l) => /^project:/i.test(l)).map((l) => slug(l.replace(/^project:\s*/i, ''))));

  // ---- small helpers ------------------------------------------------------------------
  // 2 x 53-bit string hash (cyrb53 with two seeds): a synchronous content key for the cache
  function hash(str, seed) { let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed; for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); } h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909); h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909); return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36); }
  const key = (s) => hash(s, 1) + hash(s, 7);
  const arr = (x) => Array.isArray(x) ? x : (x && typeof x === 'object' ? (Object.values(x).find(Array.isArray) || []) : []);
  const chunkBy = (xs, f) => { const m = new Map(); for (const x of xs) { const k = f(x); (m.get(k) || m.set(k, []).get(k)).push(x); } return m; };
  const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ');
  const emit = (ev, p) => { try { if (typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.emit(ev, p); } catch (_) {} };
  async function read(p) { try { return await opfs.read(p); } catch (_) {} try { if (opfs.hydrate && await opfs.hydrate(p)) return await opfs.read(p); } catch (_) {} return null; }
  async function write(p, text) { await opfs.write(p, text); }   // opfs.write emits file:changed (cloud sync)
  // remove is OPFS-only: the event deletes it in the cloud too. A cloud-only file (never
  // downloaded here) has no local copy to remove but is still deleted in the cloud.
  async function remove(p) {
    let local = true; try { await opfs.remove(p); } catch (_) { local = false; }
    if (local || (await cloudFiles(p)).length) emit('file:deleted', p);
  }
  async function files(prefix) { try { return await opfs.list(prefix); } catch (_) { return []; } }
  // Files the cloud has under `prefix` (or `prefix` itself) that may not be downloaded here.
  // Live listing of the parent folder (memory notes are flat). Errors -> [] = conservative:
  // an unsure answer means we do NOT emit file:deleted, so the cloud file simply stays.
  async function cloudFiles(prefix) {
    const out = [];
    try {
      const sp = Sandpie.syncProvider && Sandpie.syncProvider();
      if (!sp || !sp.cloudStat) return out;
      const e = await sp.cloudStat(prefix);
      if (e && e.kind === 'file') out.push(prefix);
    } catch (_) {}
    return out;
  }
  // ---- state ------------------------------------------------------------------------------
  const DEVICE = (() => { try { let d = localStorage.getItem('sandpie-memdoc-device'); if (!d) { d = Math.random().toString(36).slice(2, 10); localStorage.setItem('sandpie-memdoc-device', d); } return d; } catch (_) { return 'dev'; } })();
  const st = { running: false, phase: '', done: 0, total: 0, calls: 0, hits: 0, startedAt: 0, last: null, error: '', failStreak: 0 };
  // The job's state lives in .doctor/job.json too (the tab's memory dies with the tab): status
  // reads it after a reload, and an interrupted job (state "running", no live doctor) resumes on
  // its own when the app opens. Saved on every phase change and at most every 10 s.
  let _savedAt = 0, _savedPhase = '';
  async function saveJob(state) {
    _savedAt = Date.now(); _savedPhase = st.phase;
    try { await write(JOB, JSON.stringify({ state, device: DEVICE, phase: st.phase, done: st.done, total: st.total, calls: st.calls, hits: st.hits, startedAt: st.startedAt, updatedAt: new Date().toISOString(), error: st.error || '', last: st.last || null }, null, 1)); } catch (_) {}
  }
  const progress = (phase, done, total) => {
    st.phase = phase; st.done = done; st.total = total; emit('memory-doctor:progress', { phase, done, total });
    if (st.running && (phase !== _savedPhase || Date.now() - _savedAt > 10000)) saveJob('running');
  };

  // ============ 0. notes and units ============
  const FM = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
  function parse(raw, file) {
    const fm = {}; let body = raw; const m = FM.exec(raw);
    if (m) { for (const l of m[1].split(/\r?\n/)) { const kv = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(l); if (kv) fm[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, ''); } body = raw.slice(m[0].length); }
    return { id: file.replace(/\.md$/, ''), raw, description: fm.description || '', type: fm.type || 'reference', project: fm.project || '', date: fm.last_verified || fm.created || '0000-00-00', supersedes: fm.supersedes || '', source: fm.source || '', evidence: fm.evidence || '', priority: fm.priority || '', at: fm.at || '', conversation: fm.conversation || '', body: body.trim() };
  }
  // units: sentences and list items, split by code; link-only lines and headings are not claims
  function unitsOf(body) {
    const out = [];
    for (const line of body.split(/\r?\n/)) {
      const t = line.trim(); if (!t || /^#{1,6}\s/.test(t)) continue;
      if (/^(related|see also)\s*:/i.test(t) || /^(\s*\[\[[^\]]+\]\][\s,;.]*)+$/.test(t)) continue;
      const item = t.replace(/^([-*+]|\d+[.)])\s+/, '');
      for (const s of item.split(/(?<=[.!?])\s+(?=[A-Z0-9`"'(\[])/)) if (s.trim().length > 2) out.push(s.trim());
    }
    return out;
  }
  // same day: the time reflection wrote it (at:) when both have one
  const ORDER = (a, b) => a.date.localeCompare(b.date) || (a.at && b.at ? a.at.localeCompare(b.at) : 0) || (a.body.length - b.body.length) || a.id.localeCompare(b.id);
  const newerThan = (b, a) => b.date > a.date || (b.date === a.date && !!a.at && !!b.at && b.at > a.at);
  async function loadNotes(dir) {
    let entries = []; try { entries = await opfs.listDir(dir); } catch (_) { return []; }
    const out = [];
    for (const e of entries) {
      if (e.kind !== 'file' || !e.name.endsWith('.md') || /^(USER|MEMORY)\.md$/i.test(e.name) || e.name.endsWith('.lessons.md')) continue;
      const raw = await read(dir + '/' + e.name); if (raw == null) continue;
      const n = parse(raw, e.name); if (n.type === 'page') continue;   // the doctor's own pages are output, never input
      n.units = unitsOf(n.body);
      n.hash = key(JSON.stringify([n.description, n.type, n.project, n.date, n.body.replace(/\s+/g, ' ')]));
      out.push(n);
    }
    return out.sort(ORDER);
  }

  // ============ oracle (cached, one call at a time) ============
  const cache = new Map(); let pending = [];
  async function loadCache() { cache.clear(); const t = await read(CACHE); if (t) for (const l of t.split('\n')) { try { const j = JSON.parse(l); cache.set(j.k, j.v); } catch (_) {} } }
  async function flushCache() { if (!pending.length) return; const add = pending.map((x) => JSON.stringify(x)).join('\n') + '\n'; pending = []; const old = (await read(CACHE)) || ''; await write(CACHE, old + add); if (st.running) await saveJob('running'); }   // job.json keeps pace with the saved answers
  function parseJSON(text) { const m = String(text || '').match(/[\[{][\s\S]*[\]}]/); if (!m) throw new Error('no JSON'); return JSON.parse(m[0]); }
  async function vote(system, user, k) {
    const ck = key(ORACLE_V + '\0' + MODEL() + '\0' + system + '\0' + user + '\0#' + k);
    if (cache.has(ck)) { st.hits++; return cache.get(ck); }
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        st.calls++;
        const text = await SandpieProviders.complete({ system, user, model: MODEL(), incognito: true, feature: 'memory-doctor' });
        const v = parseJSON(text);
        st.failStreak = 0;
        cache.set(ck, v); pending.push({ k: ck, v });
        if (pending.length >= 5) await flushCache();   // a closed tab loses at most 4 answers
        return v;
      } catch (e) {
        if (attempt === 3) {
          // a model that does not answer at all: stop the run (nothing is applied; the answers
          // so far stay cached) instead of filling it with "no answer" verdicts
          if (++st.failStreak >= 3) throw new Error('the memory model (' + MODEL() + ') did not answer 3 questions in a row: ' + String(e && e.message || e).slice(0, 200));
          return null;
        }
        await new Promise((r) => setTimeout(r, attempt * 15000));
      }
    }
    return null;
  }
  const numbered = (units) => units.map((u, i) => `[${i}] ${u}`).join('\n');
  // The check for notes memory-reflect.js wrote (step 4a): the same category verifier the
  // backtest validated (tests/memory-reflect/reverify.mjs, note + quote, no conversation).
  const REFLECT_KEEP = new Set(['correction', 'contact', 'location', 'standing-preference', 'standing-decision', 'business-fact']);
  const REFLECT_SYS = `You classify ONE proposed memory note for an AI work assistant (sandpie) used by GasN2 employees. Pick the single best category:
- "correction": the user corrected the assistant or a stored fact, and the corrected fact will matter again;
- "contact": who someone is, their role, who decides, who to address;
- "location": where something lives (a folder, file, system, field) that the user pointed to; another conversation, chat or discussion is NOT a location (that is "pointer");
- "standing-preference": how the user wants work done or delivered FROM NOW ON (not just for this one task);
- "standing-decision": a decision that later work must keep following;
- "business-fact": a durable fact about a client, supplier, product, case or rule that will matter in later conversations (not something that happened once);
- "task-instruction": an instruction or choice that only applies to the task at hand (this file, this branch, this reorganization, "you choose");
- "status-or-event": what happened or was done on one occasion (an incident, a test, a call, a visit, accepted, sent, finished), even an important one, or a current state that will change;
- "pointer": says that the real content is in another conversation, chat, meeting or message, without stating that content;
- "language": which language the user writes or wants replies in (the app handles that already);
- "frustration": the user's mood, impatience, complaints;
- "assistant-tooling": about sandpie's own tools, shell, commands, errors;
- "other": anything else, or too vague to act on.
Also say whether the note is supported by the user's own words in the conversation ("supported": true/false) and whether it is accurate to what the user said ("accurate": true/false).
The quote is a short excerpt of a longer conversation: details the note adds from the rest of that conversation do not make it inaccurate; "accurate" is false only when the note changes or contradicts what the quote says.
Answer with JSON only: {"category":"...","supported":true|false,"accurate":true|false,"reason":"<one short sentence>"}`;
  const LESSON_RE = /\b(never|always|must|don't|do not|avoid|instead|use|fix(?:ed)? (?:by|is|=)|fix:|root cause|because|workaround|gotcha|trap|rule|lives? (?:at|in)|located|requires?|needs?)\b/i;
  const specifics = (t) => [...new Set((t.match(/`[^`]{2,60}`|[\w.-]*[\/\\][\w.\/\\-]+|\b[a-z]+_[\w]+\b|\b[a-z]+[A-Z]\w+\b|\b\d{2,}\b/g) || []).map((s) => s.replace(/`/g, '').toLowerCase()))];
  const intersect = (maps) => { const [f, ...rest] = maps; const out = new Map(); for (const [i, w] of f) if (rest.every((m) => m.has(i))) out.set(i, w); return out; };

  // TF-IDF helper shared by pairs, the neighbour check and topics
  const STOP = new Set('this that with from have must never always when then than into only also does used uses user sandpie note notes file files they their them were will what which there because after before should would could about other same each like just make made need needs more most some such very where while your here http https commit main 2026 the and for are not but can'.split(' '));
  function vectors(texts, tok) {
    const tfs = texts.map((t) => { const m = new Map(); for (const w of tok(t)) m.set(w, (m.get(w) || 0) + 1); return m; });
    const df = new Map(); for (const m of tfs) for (const w of m.keys()) df.set(w, (df.get(w) || 0) + 1);
    return tfs.map((m) => { const v = new Map(); let s = 0; for (const [w, c] of m) { const x = (1 + Math.log(c)) * Math.log(texts.length / df.get(w)); v.set(w, x); s += x * x; } return { v, norm: Math.sqrt(s) || 1 }; });
  }
  const cos = (a, b) => { const [x, y] = a.v.size < b.v.size ? [a, b] : [b, a]; let s = 0; for (const [w, c] of x.v) { const d = y.v.get(w); if (d) s += c * d; } return s / (a.norm * b.norm); };

  // ============ the passes ============
  async function compute(notes, prunedIn) {
    const byId = new Map(notes.map((n) => [n.id, n]));
    // 2/3. liveness and pairs: round 1 = one vote each; round 2 = votes 2-3 only for notes that
    // round 1 (+ markers) would archive
    const LIVE_SYS = `You read ONE memory note an assistant keeps about its user, split into numbered units. Name the units that are DEAD:
- "temporary": the unit only described a moment that is over: a status at a date ("currently broken", "step 1 done", "not yet implemented"), task progress, a plan or proposal, a draft, a one-off count or measurement. A fact, rule, location, path, fix, root cause, lesson, how-to, preference or decision is NEVER temporary.
- "retired": the unit only matters for something on this RETIRED list (things that no longer exist):
${RETIRED.map((r) => '  - ' + r).join('\n') || '  - (none)'}
Every other unit is alive. If unsure, it is alive. Most notes have no dead units.
Reply with ONLY a JSON object: {"dead":[{"i":<unit number>,"why":"temporary|retired"}]}`;
    const PAIR_SYS = `You compare two memory notes an assistant keeps about its user. A is the OLDER note, B the NEWER one. Both are split into numbered units.
Answer two questions about the units of A, strictly:
- "a_stated_in_b": units of A whose content B also states (the same fact or rule, with the same paths, names and numbers). Similar or related is NOT stated.
- "a_contradicted_by_b": units of A that B, being newer, updates or contradicts about the SAME thing (A's version is no longer true).
If unsure, leave the unit out. Most pairs share nothing.
Reply with ONLY a JSON object: {"a_stated_in_b":[<numbers>],"a_contradicted_by_b":[<numbers>]}`;
    // candidate pairs over live + archived notes (fixed corpus: archiving doesn't shift neighbours)
    const pairs = [];
    {
      const tok = (s) => (s.toLowerCase().match(/[a-z0-9_][a-z0-9_.\-]{2,}/g) || []).filter((w) => !STOP.has(w));
      const corpus = [...notes, ...prunedIn];
      const A = vectors(corpus.map((n) => n.description + ' ' + n.description + ' ' + n.body.slice(0, 800)), tok);
      const B = vectors(corpus.map((n) => n.id.replace(/-/g, ' ') + ' ' + (n.description || n.body.slice(0, 200))), tok);
      const seen = new Set();
      const add = (a, b, why) => { if (!a || !b || a === b) return; const [o, nw] = ORDER(a, b) <= 0 ? [a, b] : [b, a]; const k = o.id + '|' + nw.id; if (seen.has(k)) return; seen.add(k); pairs.push({ older: o, newer: nw, why }); };
      for (let i = 0; i < notes.length; i++) for (let j = i + 1; j < notes.length; j++) if (Math.max(cos(A[i], A[j]), cos(B[i], B[j])) >= PAIR_MIN) add(notes[i], notes[j], 'similar');
      for (const n of notes) {
        for (const m of n.body.matchAll(/\[\[([^\]|#]+)/g)) add(n, byId.get(m[1].trim()), 'link');
        for (const s of n.supersedes.split(/[,\s]+/).filter(Boolean)) add(n, byId.get(s.replace(/^\[\[|\]\]$/g, '').replace(/\.md$/, '')), 'supersedes');
      }
      // reflection notes from one conversation are one batch: always compared with each other
      const batch = new Map();
      for (const n of notes) if (n.source === 'reflection' && n.conversation) { if (!batch.has(n.conversation)) batch.set(n.conversation, []); batch.get(n.conversation).push(n); }
      for (const g of batch.values()) for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) add(g[i], g[j], 'same conversation');
      pairs.sort((x, y) => ORDER(x.older, y.older) || ORDER(x.newer, y.newer));
    }
    const usable = pairs.filter((p) => p.older.units.length && p.newer.units.length);
    const liveUser = (n) => `date: ${n.date}\ndescription: ${n.description || '(none)'}\nunits:\n${numbered(n.units)}`;
    const pairUser = (p) => `A (older, ${p.older.date}):\n${numbered(p.older.units)}\n\nB (newer, ${p.newer.date}):\n${numbered(p.newer.units)}`;
    const livePick = (n) => (v) => { const m = new Map(); for (const d of arr(v && v.dead)) if (d && Number.isInteger(d.i) && d.i >= 0 && d.i < n.units.length) { const w = d.why === 'retired' ? 'retired' : 'temporary'; if (w === 'temporary' && LESSON_RE.test(n.units[d.i])) continue; if (!m.has(d.i)) m.set(d.i, w); } return m; };
    const pairPick = (p) => (v) => {
      const m = new Map(), max = p.older.units.length, bText = norm(p.newer.description + ' ' + p.newer.body);
      const nums = (k) => arr(v && v[k]).filter((i) => Number.isInteger(i) && i >= 0 && i < max);
      for (const i of nums('a_stated_in_b')) if (specifics(p.older.units[i]).every((s) => bText.includes(s))) m.set(i, 'stated');
      if (newerThan(p.newer, p.older)) for (const i of nums('a_contradicted_by_b')) if (!m.has(i)) m.set(i, 'contradicted');
      return m;
    };
    const items = notes.filter((n) => n.units.length);
    const r1Live = new Map(), r1Pair = new Map();
    let i = 0; for (const n of items) { progress('reading notes', ++i, items.length); r1Live.set(n.id, livePick(n)(await vote(LIVE_SYS, liveUser(n), 1))); }
    i = 0; for (const p of usable) { progress('comparing similar notes', ++i, usable.length); r1Pair.set(p, pairPick(p)(await vote(PAIR_SYS, pairUser(p), 1))); }
    const cands = items.filter((n) => { const s = new Set(r1Live.get(n.id).keys()); for (const p of usable) if (p.older === n) for (const x of r1Pair.get(p).keys()) s.add(x); return s.size === n.units.length; });
    const liveDead = new Map(), pairDead = [];
    i = 0;
    for (const n of cands) {
      progress('double-checking archive candidates', ++i, cands.length);
      const lv = [r1Live.get(n.id)];
      if (lv[0].size) for (let k = 2; k <= VOTES; k++) lv.push(livePick(n)(await vote(LIVE_SYS, liveUser(n), k)));
      const m = intersect(lv); if (m.size) liveDead.set(n.id, m);
      for (const p of usable) if (p.older === n && r1Pair.get(p).size) {
        const pv = [r1Pair.get(p)];
        for (let k = 2; k <= VOTES; k++) pv.push(pairPick(p)(await vote(PAIR_SYS, pairUser(p), k)));
        const pm = intersect(pv); if (pm.size) pairDead.push({ dead: p.older, by: p.newer, units: pm });
      }
    }
    pairDead.sort((x, y) => ORDER(x.dead, y.dead) || ORDER(x.by, y.by));

    // 4. archive (code), newest first; self-marked SUPERSEDED notes linking a live note go by code
    const MARKED_RE = /^\s*(superseded|obsolete|deprecated)\b/i;
    const markedBy = (n) => { if (!MARKED_RE.test(n.description) && !MARKED_RE.test(n.units[0] || '')) return null; for (const m of n.body.matchAll(/\[\[([^\]|#]+)/g)) { const t = byId.get(m[1].trim()); if (t && t !== n) return t; } return null; };
    const archived = new Map();
    for (const n of [...notes].reverse()) {
      const dead = new Map();
      const mb = markedBy(n); if (mb && !archived.has(mb.id)) n.units.forEach((_, j) => dead.set(j, `marked superseded by ${mb.id}`));
      for (const [j, w] of liveDead.get(n.id) || []) if (!dead.has(j)) dead.set(j, w);
      for (const pd of pairDead) if (pd.dead === n && !archived.has(pd.by.id)) for (const [j, w] of pd.units) if (!dead.has(j)) dead.set(j, `${w} by ${pd.by.id}`);
      if (n.units.length && dead.size === n.units.length) archived.set(n.id, [...new Set([...dead.values()].map((w) => w.split(' by ')[0]))].join('+'));
    }
    // 4a. a note memory-reflect.js wrote (source: reflection) stays only when one cached check of
    // the note + the user's quote files it under a kind worth remembering; else it is archived.
    // (Backtest 2026-11-19 on 16 real conversations: 7 real lessons kept, 2 noise; tests/memory-reflect.)
    const reflected = notes.filter((n) => n.source === 'reflection' && !archived.has(n.id));
    let ri = 0;
    for (const n of reflected) {
      progress('checking reflected notes', ++ri, reflected.length);
      const v = await vote(REFLECT_SYS, `# PROPOSED NOTE\n${n.description || n.body}\n\n# USER QUOTE\n${n.evidence || '(none)'}`, 1);
      const ok = !!(v && REFLECT_KEEP.has(v.category) && v.supported === true && v.accurate === true);
      if (!ok) archived.set(n.id, 'reflection: ' + ((v && v.category) || 'no answer'));
    }
    const live = notes.filter((n) => !archived.has(n.id));

    // 4b. hooks: one index line per live note (what it is + its key specific), one cached call
    // each. Code checks it: one line, 12-110 chars, and every path, identifier and number in it
    // must be in the note; otherwise the line falls back to the note's first sentence.
    const lineOf = (n) => {
      const t = (n.description || n.units[0] || n.id).replace(/\s+/g, ' ').trim();
      if (t.length <= 160) return t;
      const s = /^(.{40,158}?[.;!?])\s/.exec(t);
      return s ? s[1] : t.slice(0, 159).replace(/\s+\S*$/, '') + '…';
    };
    const HOOK_SYS = `Write the index line for ONE memory note an assistant keeps about its user. A reader scans these lines to decide which note to open.
- One line of at most 90 characters, plain text (no Markdown, no [[links]], no quotes around it).
- Say what the note is about AND its most useful specific: the rule itself, a command, a path, a name or a number from the note.
- Write a rule as the instruction ("Never X", "Run Y before Z"), a fact as the fact.
- Use only names, paths and numbers that appear in the note. No dates unless the date is the point. Never start with "This note" or "Note".
Reply with ONLY a JSON object: {"hook":"<the line>"}`;
    const hookOf = new Map(), hookMiss = [];
    // a candidate line: cleaned text if it is one honest line (any length), else null
    const hookText = (n, v) => {
      const t = v && typeof v.hook === 'string' ? v.hook.replace(/\s+/g, ' ').trim().replace(/^["'`]|["'`]$/g, '') : '';
      if (t.length < 12 || /\[\[|^(this )?note\b/i.test(t)) return null;
      const hay = norm(n.id + ' ' + n.description + ' ' + n.body);
      return specifics(t).map((s) => s.replace(/[.,;:)]+$/, '')).every((s) => hay.includes(s)) ? t : null;
    };
    i = 0;
    for (const n of live) {
      progress('writing index lines', ++i, live.length);
      const user = `name: ${n.id}\ndescription: ${n.description || '(none)'}\n${n.units.slice(0, 25).join('\n')}`;
      const v = await vote(HOOK_SYS, user, 1);
      let h = hookText(n, v), got = v && v.hook;
      // GLM treats the 90-char limit loosely (real store: median 123, p90 169). Up to 150 is fine
      // for an index line; only longer ones get one cached "shorten it" call, then the shortest valid line
      if (h && h.length > 150) {
        const v2 = await vote(HOOK_SYS, `${user}\n\nYour line was ${h.length} characters, too long:\n${h}\nRewrite it in at most 90 characters, keeping its most useful specific.`, 1);
        const h2 = hookText(n, v2); got = (v2 && v2.hook) || got;
        if (h2 && h2.length < h.length) h = h2;
      }
      const ok = h && h.length <= 160 ? h : null;
      hookOf.set(n.id, ok || lineOf(n));
      if (!ok) hookMiss.push({ id: n.id, got });
    }
    const hook = (n) => hookOf.get(n.id) || lineOf(n);

    // 5. core: code gates, a unanimous kind+scope label, lines are hooks, checked merges
    const IMPERATIVE_RE = /\b(never|always|must|don't|do not|avoid|before (?:every|any|each)|hard gate|make sure)\b/i;
    const projectKeys = [...new Set(notes.map((n) => slug(n.project)).filter(Boolean))].flatMap((k) => [k, ...k.split('-').filter((w) => w.length > 4)]);
    // Always is for how to work in ANY project. A note is tied to one thing when its author filed
    // it under a project (user-type notes are about the person, not a project), or when its
    // description or its index line (what Always would show) names a project or a source file.
    // Saying "any repo/project" overrides both. A wrong "tied" only sends the note to its page.
    const tiedToProject = (n) => {
      const t = ' ' + (lineOf(n) + ' ' + hook(n)).toLowerCase().replace(/[^a-z0-9.]+/g, ' ') + ' ';
      if (/\b(any|every|all|other) (repo|repos|repositories|project|projects)\b/.test(t)) return false;
      if (n.type !== 'user' && slug(n.project)) return true;
      return /\b[\w-]+\.(js|mjs|cjs|py|php|html|css|ps1|sh|json)\b/.test(t) || projectKeys.some((k) => t.includes(' ' + k.replace(/-/g, ' ') + ' '));
    };
    const CORE_SYS = `You read ONE memory note an assistant keeps about its user. Answer:
- "kind": "practice" if it tells the assistant HOW TO ACT when working with this user (a working rule or habit, an approval gate, a verification standard, a git/push/deploy safety rule, a communication preference); "decision" if it is a design or product decision about one project; "fact" for anything else (facts, paths, numbers, how a system works, a bug and its fix, a plan, a record that something was installed, removed, renamed or shipped).
- "scope": "any" only if the rule would still matter in a conversation about a DIFFERENT project of this user (say a spreadsheet, a proposal document, or another codebase); otherwise the one project, repo, product, API, language, tool or past episode it is tied to. A rule made for one past piece of work ("the phase 1 redo must...") is tied to that work. A rule about one tool, library, file format, operating system or environment (say SVG, WSL, Playwright, one API) is tied to that tool, even if that tool appears in many projects; git, commits and pushes are the exception (every codebase uses them), so a git rule can be "any".
Reply with ONLY a JSON object: {"kind":"practice|decision|fact","scope":"<any or the thing>"}`;
    const coreMembers = [];
    // a note the user flagged (priority: user) is always asked, and the vote is told; it can say no
    const ask = live.filter((n) => n.priority === 'user' || ((n.type === 'user' || n.type === 'feedback' || IMPERATIVE_RE.test(n.description + ' ' + n.body)) && !tiedToProject(n)));
    i = 0;
    for (const n of ask) {
      progress('choosing what is always loaded', ++i, ask.length);
      const user = `description: ${n.description || '(none)'}\n${n.units.join('\n')}` + (n.priority === 'user' ? '\n(The user marked this note as one to always keep in mind.)' : '');
      const yes = (v) => !!(v && v.kind === 'practice' && norm(v.scope).trim() === 'any');
      if (!yes(await vote(CORE_SYS, user, 1))) continue;
      let ok = true; for (let k = 2; k <= VOTES && ok; k++) ok = yes(await vote(CORE_SYS, user, k));
      if (ok) coreMembers.push(n);
    }
    coreMembers.sort(ORDER);
    const coreLines = [];
    {
      const ids = new Set(coreMembers.map((n) => n.id)), parent = new Map(coreMembers.map((n) => [n.id, n.id]));
      const find = (x) => parent.get(x) === x ? x : find(parent.get(x));
      for (const p of pairs) if (p.why === 'similar' && ids.has(p.older.id) && ids.has(p.newer.id)) { const a = find(p.older.id), b = find(p.newer.id); if (a !== b) parent.set(a < b ? b : a, a < b ? a : b); }
      const groups = chunkBy(coreMembers, (n) => find(n.id));
      const CW = (s) => new Set((s.toLowerCase().match(/[a-z][a-z0-9.-]{3,}/g) || []).filter((w) => !/^(that|this|with|from|when|then|than|into|only|also|before|after|every|always|never|must|should|would|could)$/.test(w)));
      const keeps = (merged, line) => { const m = CW(merged), w = [...CW(line)]; return w.length === 0 || w.filter((x) => m.has(x)).length / w.length >= 0.5; };
      for (const g of groups.values()) {
        if (g.length === 1) { coreLines.push({ ids: [g[0].id], line: hook(g[0]), rank: g[0] }); continue; }
        const v = await vote(`Merge these memory lines about the same subject into ONE line of at most 220 characters that keeps every instruction of every line (never/always/must, commands, file types, conditions). Reply with ONLY a JSON object: {"line":"<merged line>"}`, g.map((n) => '- ' + hook(n)).join('\n'), 1);
        const merged = v && typeof v.line === 'string' ? v.line.trim() : '';
        if (merged && merged.length <= 240 && g.every((n) => keeps(merged, hook(n)))) coreLines.push({ ids: g.map((n) => n.id), line: merged, rank: g[g.length - 1] });
        else for (const n of g) coreLines.push({ ids: [n.id], line: hook(n), rank: n });
      }
      const typeRank = (n) => (n.type === 'user' ? 0 : n.type === 'feedback' ? 1 : 2);
      coreLines.sort((a, b) => typeRank(a.rank) - typeRank(b.rank) || b.rank.date.localeCompare(a.rank.date) || a.rank.id.localeCompare(b.rank.id));
    }
    const coreText = (c) => `- ${c.line} ${c.ids.map((x) => `[[${x}]]`).join(' ')}`;
    const core = [];
    { let used = 0; for (const c of coreLines) { const L = coreText(c).length + 1; if (used + L <= CORE_CAP) { core.push(c); used += L; } } }
    const inCore = new Set(core.flatMap((c) => c.ids));

    // 6. pages: project field + project names in id/description by code; closed choice only on
    // conflict or an unconfirmed field; small pages fold into their parent key
    const pageNotes = live.filter((n) => !inCore.has(n.id));
    const fieldKeys = [...new Set(notes.map((n) => slug(n.project)).filter((k) => k && !RETIRED_PROJECTS.has(k)))];
    // 6a. projects nobody wrote down: notes without a project field that keep naming the same thing
    // (in their name or description) AND keep pointing into a folder of that name get a page for it
    // (2026-11-20: 120 of 217 notes of one user had no project; CO2 was in 29 names, 62 paths).
    // Code only, deterministic. Never the user's own name, a version, or a word already in a key.
    const inferredKeys = (() => {
      const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
      const me = (() => { try { const u = root.SandpieAccount && SandpieAccount.current && SandpieAccount.current(); return new Set(fold(((u && u.name) || '') + ' ' + ((u && u.email) || '').split('@')[0]).match(/[a-z0-9]{3,}/g) || []); } catch (_) { return new Set(); } })();
      const inKeys = new Set(fieldKeys);   // a word that already IS a key (not merely part of one)
      const bare = live.filter((n) => !slug(n.project));
      const wordDf = new Map(), pathDf = new Map();
      for (const n of bare) {
        for (const w of new Set(fold(n.id.replace(/-/g, ' ') + ' ' + n.description).match(/[a-z][a-z0-9]{2,}/g) || [])) wordDf.set(w, (wordDf.get(w) || 0) + 1);
        for (const w of new Set([...fold(n.body).matchAll(/(?:^|[\s`(\"'\\/])([a-z][a-z0-9_+.-]{1,40})[\\/][a-z0-9_]/g)].map((m) => m[1]))) pathDf.set(w, (pathDf.get(w) || 0) + 1);
      }
      const min = Math.max(5, Math.ceil(bare.length * 0.1));
      return [...wordDf].filter(([w, c]) => c >= min && (pathDf.get(w) || 0) >= 5 && c <= live.length * 0.6 && !STOP.has(w) && !me.has(w) && !inKeys.has(w) && !/^v\d+$/.test(w))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 4).map(([w]) => w);
    })();
    const keys = [...new Set([...fieldKeys, ...inferredKeys])].sort();
    const fieldOf = (n) => { const f = slug(n.project); return f && !RETIRED_PROJECTS.has(f) ? f : ''; };
    const mentions = (n) => { const t = ' ' + slug(n.id + ' ' + n.description).replace(/-/g, ' ') + ' '; const m = keys.filter((k) => t.includes(' ' + k.replace(/-/g, ' ') + ' ')); return m.filter((k) => !m.some((o) => o !== k && o.startsWith(k + '-'))); };
    const PAGE_SYS = (opts) => `Which of these projects is this memory note ABOUT? Choose exactly one of: ${opts.join(', ')}.${opts.includes('general') ? ' Choose "general" when the note is about none of the others (e.g. company data, a person, a one-off research topic).' : ''}\nReply with ONLY a JSON object: {"project":"<one of the choices>"}`;
    const neighbourKey = new Map();
    {
      const tok = (s) => (s.toLowerCase().match(/[a-z][a-z0-9_.-]{2,}/g) || []).filter((w) => !STOP.has(w));
      const V = vectors(live.map((n) => n.id.replace(/-/g, ' ') + ' ' + n.description + ' ' + n.body.slice(0, 1500)), tok);
      const idx = new Map(live.map((n, j) => [n.id, j]));
      // a note's key: its field, or the one inferred project its name / description names
      const keyOf = (n) => { const f = fieldOf(n); if (f) return f; const m = mentions(n); return m.length === 1 && inferredKeys.includes(m[0]) ? m[0] : ''; };
      const corroborated = live.filter((n) => keyOf(n) && mentions(n).includes(keyOf(n)));
      for (const n of pageNotes) {
        if (mentions(n).length) continue;
        const nb = corroborated.filter((m) => m !== n).map((m) => ({ k: keyOf(m), s: cos(V[idx.get(n.id)], V[idx.get(m.id)]), id: m.id })).sort((a, b) => b.s - a.s || a.id.localeCompare(b.id)).slice(0, 7);
        const votes = new Map(); for (const x of nb) votes.set(x.k, (votes.get(x.k) || 0) + 1);
        const [top, c] = [...votes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] || [];
        if (top && top !== fieldOf(n) && c >= 5) neighbourKey.set(n.id, top);
      }
    }
    const pageOf = new Map();
    i = 0;
    for (const n of pageNotes) {
      progress('placing notes on pages', ++i, pageNotes.length);
      const field = fieldOf(n), ment = mentions(n);
      if (field && ment.length === 1 && ment[0] === field) { pageOf.set(n.id, field); continue; }
      let opts = [...new Set([field, ...ment, neighbourKey.get(n.id)].filter(Boolean))];
      if (!ment.length) opts.push('general');
      opts = [...new Set(opts)].sort();
      if (opts.length <= 1) { pageOf.set(n.id, opts[0] || 'general'); continue; }
      const dflt = field || ment.slice().sort()[0] || 'general';
      const user = `description: ${n.description || '(none)'}\n${n.units.slice(0, 12).join('\n')}`;
      const choice = (v) => (v && opts.includes(slug(v.project)) ? slug(v.project) : null);
      let pick = choice(await vote(PAGE_SYS(opts), user, 1));
      if (pick && pick !== dflt) for (let k = 2; k <= VOTES && pick; k++) if (choice(await vote(PAGE_SYS(opts), user, k)) !== pick) pick = null;
      pageOf.set(n.id, pick || dflt);
    }
    {
      const counts = new Map(); for (const p of pageOf.values()) counts.set(p, (counts.get(p) || 0) + 1);
      const parentOf = (p) => { const parts = p.split('-'); for (let j = parts.length - 1; j > 0; j--) { const q = parts.slice(0, j).join('-'); if ((counts.get(q) || 0) >= 3) return q; } return 'general'; };
      for (const [id, p] of pageOf) if (counts.get(p) < 3) pageOf.set(id, parentOf(p));
    }

    // 7. topics: deterministic average-linkage clusters; titles by one model call per page
    const topicOf = new Map(), topicName = new Map();
    {
      const TSTOP = new Set('the and for with from that this into when then than are was not but can use uses used via per all any its our new old one two fix fixed bug note notes user users memory file files must never always only also after before over under more most just like make made need needs work works working shipped live main repo code test tests run runs about what which where while each other same some such very does done date status verified true false null they them their there here have has had will would could should been being were how why who you your get got set out off now see one'.split(' '));
      const byPage = chunkBy([...pageOf.keys()].map((id) => byId.get(id)), (n) => pageOf.get(n.id));
      for (const [page, nsRaw] of byPage) {
        if (nsRaw.length <= TOPIC_MIN) continue;
        const ns = nsRaw.slice().sort(ORDER), pw = new Set(page.split('-'));
        const tok = (s) => (s.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) || []).filter((w) => !TSTOP.has(w) && !pw.has(w));
        const tfs = ns.map((n) => { const m = new Map(); for (const w of tok(n.id.replace(/[-_]/g, ' '))) m.set(w, (m.get(w) || 0) + 2); for (const w of tok(n.description + ' ' + n.body.slice(0, 400))) m.set(w, (m.get(w) || 0) + 1); return m; });
        const df = new Map(); for (const m of tfs) for (const w of m.keys()) df.set(w, (df.get(w) || 0) + 1);
        const vecs = tfs.map((m) => { const v = new Map(); let s = 0; for (const [w, c] of m) { if (df.get(w) < 2) continue; const x = (1 + Math.log(c)) * Math.log(ns.length / df.get(w)); v.set(w, x); s += x * x; } return { v, norm: Math.sqrt(s) || 1 }; });
        const N = ns.length, sim = Array.from({ length: N }, () => new Float64Array(N));
        for (let a = 0; a < N; a++) for (let b = a + 1; b < N; b++) sim[a][b] = sim[b][a] = cos(vecs[a], vecs[b]);
        const link = (a, b) => { let s = 0; for (const x of a) for (const y of b) s += sim[x][y]; return s / (a.length * b.length); };
        const agglo = (members, K) => {
          let cl = members.map((j) => [j]);
          while (cl.length > K) {
            let bi = -1, bj = -1, bs = -1;
            for (let a = 0; a < cl.length; a++) for (let b = a + 1; b < cl.length; b++) { const s = link(cl[a], cl[b]); if (s > bs) { bs = s; bi = a; bj = b; } }
            if (bs <= 0) break;
            const merged = [...cl[bi], ...cl[bj]].sort((x, y) => x - y);
            cl = cl.filter((_, z) => z !== bi && z !== bj); cl.push(merged); cl.sort((x, y) => x[0] - y[0]);
          }
          return cl;
        };
        let clusters = agglo(ns.map((_, j) => j), Math.min(12, Math.ceil(N / 15)));
        if (Math.max(...clusters.map((c) => c.length)) > 0.6 * N) continue;   // a page that doesn't split stays flat
        // a section too long to scan is split again the same way (kept whole if it doesn't split)
        clusters = clusters.flatMap((c) => {
          if (c.length <= TOPIC_MAX) return [c];
          const sub = agglo(c, Math.ceil(c.length / TOPIC_MIN));
          return Math.max(...sub.map((s) => s.length)) > 0.6 * c.length ? [c] : sub;
        }).sort((x, y) => x[0] - y[0]);
        for (const c of clusters) {
          let s = 'other', name = 'Other';
          if (c.length >= 3) {
            const idw = new Map(); for (const j of c) for (const t of new Set(tok(ns[j].id.replace(/[-_]/g, ' ')))) idw.set(t, (idw.get(t) || 0) + 1);
            const w = new Map(); for (const j of c) for (const [t, x] of vecs[j].v) w.set(t, (w.get(t) || 0) + x / vecs[j].norm);
            const byIdW = [...idw].filter(([, k]) => k >= 2).sort((a, b) => b[1] - a[1] || (w.get(b[0]) || 0) - (w.get(a[0]) || 0) || a[0].localeCompare(b[0])).map(([t]) => t);
            const byW = [...w].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
            const top = [...new Set([...byIdW, ...byW])].slice(0, 2);
            s = top.join('-') || 'other'; name = top.join(', ') || 'Other';
          }
          let u = s, k = 2; while (s !== 'other' && topicName.has(page + '/' + u)) u = s + '-' + k++;
          for (const j of c) topicOf.set(ns[j].id, u);
          if (!topicName.has(page + '/' + u)) topicName.set(page + '/' + u, name);
          c.slugT = u;
        }
        const named = clusters.filter((c) => c.slugT !== 'other');
        if (named.length > 1) {
          const user = `Page: ${page}\n\n` + named.map((c, gi) => `GROUP ${gi + 1}:\n` + c.map((j) => ns[j]).sort((a, b) => a.id.localeCompare(b.id)).slice(0, 10).map((n) => `- ${n.id}: ${hook(n)}`).join('\n')).join('\n\n');
          const v = await vote(`These groups of memory notes are sections of the wiki page "${page}". Give each group a short title (2-5 words) that says what DISTINGUISHES it from the other groups. Do not use the page name "${page}" in any title; every title must be different. Reply with ONLY a JSON object: {"titles":["<title for group 1>", "<title for group 2>", ...]}`, user, 1);
          const titles = arr(v && v.titles), seen = new Set();
          named.forEach((c, gi) => {
            const t = typeof titles[gi] === 'string' ? titles[gi].replace(/[#\[\]|]/g, '').trim() : '';
            const tw = new Set(slug(t).split('-'));
            if (t && t.length <= 50 && ![...pw].every((x) => tw.has(x)) && !seen.has(slug(t))) { seen.add(slug(t)); topicName.set(page + '/' + c.slugT, t); }
          });
        }
      }
    }

    // output files (all text; written by apply())
    const out = new Map();
    const summary = (n) => hook(n);
    const pageIds = chunkBy([...pageOf.keys()], (id) => pageOf.get(id));
    const pageFile = (page, topic) => 'page-' + page + (topic ? '--' + topic : '');
    const pageText = (name, title, description, project, lines) => ['---', `name: ${name}`, `description: ${description.replace(/\s+/g, ' ')}`, 'type: page', `project: ${project}`, 'generated_by: memory-doctor', '---', '', `# ${title}`, '', ...lines, ''].join('\n');
    const index = [];
    for (const page of [...pageIds.keys()].sort()) {
      const ids = pageIds.get(page).sort((a, b) => ORDER(byId.get(a), byId.get(b)));
      const tps = chunkBy(ids.filter((id) => topicOf.has(id)), (id) => topicOf.get(id));
      const tname = (t) => topicName.get(page + '/' + t) || t;
      const order = [...tps.keys()].sort((a, b) => (a === 'other') - (b === 'other') || a.localeCompare(b));
      // A page without sections still says what it covers: one cached call per page over its
      // notes' index lines (sorted by id, so the question only changes when the page does).
      let about = '';
      if (!tps.size) {
        const v = await vote(`These are the index lines of the notes on one page of an assistant's memory about its user. Write ONE line of at most 100 characters saying what the page covers, naming its main subjects, so a reader knows whether to open it. Plain text, no Markdown, no [[links]]; do not start with the page name or the word "Notes". Reply with ONLY a JSON object: {"desc":"<the line>"}`,
          `Page: ${page}\n` + ids.slice().sort().slice(0, 40).map((id) => '- ' + hook(byId.get(id))).join('\n'), 1);
        const t = v && typeof v.desc === 'string' ? v.desc.replace(/\s+/g, ' ').trim().replace(/^["'`]|["'`]$/g, '') : '';
        if (t.length >= 12 && t.length <= 160 && !/\[\[/.test(t)) about = t;
      }
      const desc = tps.size ? `${page}: ${order.filter((t) => t !== 'other').map(tname).join('; ')}` : (about ? `${page}: ${about}` : page);
      if (tps.size) {
        for (const t of order) out.set(pageFile(page, t) + '.md', pageText(pageFile(page, t), `${page}: ${tname(t)}`, `${page} / ${tname(t)} (${tps.get(t).length} notes)`, page, [`Part of [[${pageFile(page)}]].`, '', ...tps.get(t).map((id) => `- [[${id}]] — ${summary(byId.get(id))}`)]));
        out.set(pageFile(page) + '.md', pageText(pageFile(page), page, desc, page, order.map((t) => `- [[${pageFile(page, t)}]] — ${tname(t)} (${tps.get(t).length} notes)`)));
      } else out.set(pageFile(page) + '.md', pageText(pageFile(page), page, desc, page, ids.map((id) => `- [[${id}]] — ${summary(byId.get(id))}`)));
      // every section title, never cut: the index is how an agent finds the right section
      index.push(`- [[${pageFile(page)}]] — ${ids.length} notes${tps.size ? ': ' + order.filter((t) => t !== 'other').map(tname).join('; ') : (about ? ': ' + about : '')}`);
    }
    out.set('MEMORY.md', [MEMORY_MARK, '# Memory', '', '## Always', ...core.map(coreText), '', '## Pages (open the page for the project you are working on)', ...index, ''].join('\n'));
    return { archived, out, hookMiss, stats: { notes: notes.length, archived: archived.size, core: core.length, pages: pageIds.size, memoryChars: out.get('MEMORY.md').length } };
  }

  // ============ apply ============
  async function apply(result) {
    // never overwrite a MEMORY.md the doctor did not write without keeping it (also when apply
    // is called on its own, as tests/memory-doctor/run-module.mjs does)
    await convertOwnMemoryMd();
    // 1. archive: copy to .pruned/, then remove (the cloud delete follows via file:deleted)
    for (const id of result.archived.keys()) { const src = DIR + '/' + id + '.md'; const t = await read(src); if (t == null) continue; await write(PRUNED + '/' + id + '.md', t); await remove(src); }
    // 2. pages + MEMORY.md; old doctor pages that are no longer produced are removed
    for (const [name, text] of result.out) { const p = DIR + '/' + name; if ((await read(p)) !== text) await write(p, text); }
    let entries = []; try { entries = await opfs.listDir(DIR); } catch (_) {}
    for (const e of entries) if (e.kind === 'file' && /^page-.*\.md$/.test(e.name) && !result.out.has(e.name)) { const t = await read(DIR + '/' + e.name); if (t && /^type:\s*page\s*$/m.test(t)) await remove(DIR + '/' + e.name); }
    emit('memory:changed', {});
  }
  // ============ the job ============
  // A MEMORY.md the doctor did not write (the user's own, from before it ran) is converted, never
  // copied aside: its lines that link a note are dropped (those notes are there); a link line the
  // user flagged (⚠, or SIEMPRE / NUNCA / ALWAYS / NEVER / LÉELO PRIMERO in capitals in its title)
  // marks the linked note "priority: user", which the Always vote is told about and may still
  // reject; its other lines, if any, become one ordinary note the doctor judges like every other.
  const OWN_MEMORY_NOTE = DIR + '/memory-md-before-doctor.md', OLD_COPY = DOC + '/memory-md-before-doctor.md';
  const LINK_RE = /\[\[([^\]|#]+)\]\]|\]\(([^)\s]+?)\.md\)/g;
  const linksOf = (line) => [...String(line).matchAll(LINK_RE)].map((m) => (m[1] || m[2]).trim().split('/').pop());
  const PIN_RE = /⚠|\b(SIEMPRE|NUNCA|SEMPRE|MAI|ALWAYS|NEVER|MUST|L[ÉE]ELO PRIMERO|READ (?:THIS )?FIRST)\b/;
  // only an entry's own title counts (before the first dash), not a warning inside its description
  const flaggedIds = (text) => { const out = new Set(); for (const line of String(text || '').split(/\r?\n/)) { const title = line.replace(/\]\([^)]*\)/g, ']').split(/\s[—–-]\s/)[0]; if (PIN_RE.test(title)) for (const id of linksOf(line)) out.add(id); } return out; };
  function ownMemoryNoteText(body) {
    const lines = body.split(/\r?\n/);
    const content = lines.filter((l) => l.trim() && !/^#{1,6}\s/.test(l.trim()));
    const linked = content.filter((l) => linksOf(l).length);
    const keep = linked.length >= content.length * 0.5 ? lines.filter((l) => !linksOf(l).length) : lines;
    const text = keep.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text.replace(/^#.*$/gm, '').trim().length < 200) return null;   // nothing worth a note
    const day = new Date().toISOString().slice(0, 10);
    return ['---', 'name: memory-md-before-doctor', 'description: Notes the user kept in their own memory file before the memory doctor sorted their memory', 'type: reference', 'created: ' + day, 'last_verified: ' + day, '---', text, ''].join('\n');
  }
  async function markPriority(ids) {
    for (const id of ids) {
      const path = DIR + '/' + id + '.md', t = await read(path);
      const m = t && /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(t);
      if (!m || /^priority:/m.test(m[1])) continue;
      await write(path, t.slice(0, m.index) + t.slice(m.index).replace(/\r?\n---[ \t]*(\r?\n|$)/, '\npriority: user\n---$1'));
    }
  }
  async function convertOwnMemoryMd() {
    const cur = await read(DIR + '/MEMORY.md');
    if (cur && cur.trim() && !cur.replace(/^\uFEFF/, '').startsWith(MEMORY_MARK)) {
      const body = cur.replace(/^\uFEFF/, '');
      await markPriority(flaggedIds(body));
      const note = ownMemoryNoteText(body);
      if (note && (await read(OWN_MEMORY_NOTE)) == null) await write(OWN_MEMORY_NOTE, note);
    }
    // stores sorted by earlier doctors: a copy in .doctor/ (v3) or the whole file as the note (v2)
    const copy = await read(OLD_COPY);
    if (copy != null) { await markPriority(flaggedIds(copy)); await remove(OLD_COPY); }
    const old = await read(OWN_MEMORY_NOTE);
    if (old != null && !/^description: Notes the user kept/m.test(old)) {
      const body = old.replace(/^\uFEFF?---[\s\S]*?\n---[ \t]*\r?\n/, '');
      await markPriority(flaggedIds(body));
      const note = ownMemoryNoteText(body);
      if (note) await write(OWN_MEMORY_NOTE, note); else await remove(OWN_MEMORY_NOTE);
    }
  }
  // Notes reflection named before 2026-11-20 got the first words of the whole lesson as their file
  // name (60 characters); they are renamed to the short name memory-reflect.js gives now.
  const SHORT_STOP = new Set('the a an of for to and in on at by is are be been was were it its this that these those with when should must user users wants want'.split(' '));
  const shortName = (s) => { const w = String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().match(/[a-z0-9]+/g) || []; const k = w.filter((x) => x.length > 2 && !SHORT_STOP.has(x)).slice(0, 5); let out = ''; for (const x of (k.length ? k : w.slice(0, 5))) { const t = out ? out + '-' + x : x; if (t.length > 40) break; out = t; } return out || (w[0] || 'lesson').slice(0, 40); };   // whole words, at most 40 characters
  async function renameReflected() {
    let entries = []; try { entries = await opfs.listDir(DIR); } catch (_) { return; }
    for (const e of entries) {
      if (e.kind !== 'file' || !e.name.endsWith('.md') || e.name.length <= 44) continue;
      const t = await read(DIR + '/' + e.name); if (!t || !/^source:\s*reflection\s*$/m.test(t)) continue;
      const base = shortName((/^description:\s*(.*)$/m.exec(t) || [])[1] || e.name);
      let name = base, k = 2; while ((await read(DIR + '/' + name + '.md')) != null) name = base + '-' + (k++);
      await write(DIR + '/' + name + '.md', t.replace(/^name:.*$/m, 'name: ' + name));
      await remove(DIR + '/' + e.name);
    }
  }
  // Everything the doctor does to the files before it reads the notes (job, and tests through _prepare)
  async function prepare() { await convertOwnMemoryMd(); await renameReflected(); }
  // The doctor's rules version: a store sorted under an older version is sorted again once
  // (memory.js asks outdated()); the cache keeps the questions already answered.
  const DOCTOR_V = 5;
  async function outdated() { try { const l = JSON.parse((await read(LAST)) || 'null'); return !l || (l.v || 1) < DOCTOR_V; } catch (_) { return true; } }
  async function takeLease() {
    const cur = JSON.parse((await read(LEASE)) || 'null');
    if (cur && cur.device !== DEVICE && cur.until > Date.now()) return false;
    await write(LEASE, JSON.stringify({ device: DEVICE, until: Date.now() + 5 * 60 * 1000 }));
    return true;
  }
  async function job() {
    st.running = true; st.error = ''; st.calls = 0; st.hits = 0; st.startedAt = Date.now(); st.last = null;
    st.phase = 'starting'; await saveJob('running');
    const renew = setInterval(() => { takeLease().catch(() => {}); }, 60 * 1000);
    try {
      if (!(await takeLease())) throw new Error('another device is running the memory doctor');
      progress('checking the model', 0, 0);
      try { await SandpieProviders.complete({ system: 'Reply with ONLY this JSON: {"ok":true}', user: 'ping', model: MODEL(), incognito: true, feature: 'memory-doctor' }); }
      catch (e) { throw new Error('the memory model (' + MODEL() + ') is not reachable: ' + String(e && e.message || e).slice(0, 200)); }
      st.failStreak = 0;
      await prepare();
      await loadCache();
      // compute; then re-read and recompute (from cache) until the notes didn't change meanwhile
      let result = null, notes = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        progress('loading notes', 0, 0);
        notes = await loadNotes(DIR);
        const prunedIn = await loadNotes(PRUNED);
        result = await compute(notes, prunedIn);
        await flushCache();
        const again = await loadNotes(DIR);
        if (again.map((n) => n.id + ':' + n.hash).join() === notes.map((n) => n.id + ':' + n.hash).join()) break;
        result = null;
      }
      if (!result) throw new Error('notes kept changing during the run; try again later');
      // nothing to change -> no copy, no writes (a rerun on its own output is a no-op)
      let changes = result.archived.size;
      for (const [name, text] of result.out) if ((await read(DIR + '/' + name)) !== text) changes++;
      if (changes) {
        progress('applying', 0, 0);
        await apply(result);
        st.last = { ...result.stats, v: DOCTOR_V, at: new Date().toISOString(), calls: st.calls, cached: st.hits, changed: true, archivedIds: [...result.archived.keys()] };
      } else st.last = { ...result.stats, v: DOCTOR_V, at: new Date().toISOString(), calls: st.calls, cached: st.hits, changed: false };
      await write(LAST, JSON.stringify(st.last, null, 1));
    } catch (e) { st.error = String(e && e.message || e); }
    finally { clearInterval(renew); try { await flushCache(); } catch (_) {} try { const cur = JSON.parse((await read(LEASE)) || 'null'); if (cur && cur.device === DEVICE) await remove(LEASE); } catch (_) {} st.running = false; progress('done', 0, 0); await saveJob(st.error ? 'error' : 'done');
      const l = st.last || {};
      report('memory_doctor', st.error ? 'error' : 'view', { ok: !st.error, error: String(st.error || '').slice(0, 200), notes: l.notes, archived: l.archived, core: l.core, pages: l.pages, changed: l.changed, calls: st.calls, cached: st.hits, secs: Math.round((Date.now() - st.startedAt) / 1000) }); }
    return st.last;
  }
  function start() {
    if (st.running) return Promise.resolve(false);
    if (!(navigator.locks && navigator.locks.request)) { job(); return Promise.resolve(true); }
    return new Promise((ok) => {
      navigator.locks.request('sandpie-memory-doctor', { ifAvailable: true }, async (lock) => {
        if (!lock) { ok(false); return; }
        ok(true);
        await job();
      });
    });
  }
  async function lockHeld() { try { const q = await navigator.locks.query(); return (q.held || []).some((l) => l.name === 'sandpie-memory-doctor'); } catch (_) { return false; } }
  // Start a run unless one is going (here, in another tab, or on another device) or the last
  // run failed less than 6 hours ago (no model, or it stopped answering).
  async function autoStart() {
    if (st.running) return false;
    if (!window.SandpieProviders || !SandpieProviders.complete || typeof opfs === 'undefined') return skipped('app not ready');
    if (await lockHeld()) return skipped('running in another tab');
    const lease = JSON.parse((await read(LEASE)) || 'null');
    if (lease && lease.device !== DEVICE && lease.until > Date.now()) return skipped('running on another device');
    const j = JSON.parse((await read(JOB)) || 'null');
    if (j && j.state === 'error' && Date.now() - Date.parse(j.updatedAt || 0) < RETRY_AFTER_ERROR_MS) return skipped('waiting after a failed run: ' + String(j.error || '').slice(0, 160));
    return start();
  }
  // What happened to the doctor, on the server (usage_activity, Admin -> Database): every run's
  // outcome (memory_doctor) and, once per page, why it did not start (memory_doctor_skip). A user's
  // doctor that never ran was invisible (2026-11-20).
  const report = (event, kind, meta) => { try { if (window.SandpieActivity && SandpieActivity.fire) SandpieActivity.fire(event, kind, '', undefined, { v: DOCTOR_V, ...meta }); } catch (_) {} };
  const skipSeen = new Set();
  function skipped(reason) { const k = reason.slice(0, 30); if (!skipSeen.has(k)) { skipSeen.add(k); report('memory_doctor_skip', 'view', { reason }); } return false; }

  // ============ usage log (input for archiving unused notes later; decides nothing yet) ============
  // Every tool call that names a note under sandpie/memory (cat, sed, grep on a path, read_file,
  // a write) and every note recall() returns is logged once per note per day per device, in
  // .doctor/usage-<device>.jsonl (one file per device, so devices never overwrite each other):
  // {"d":"2026-11-18","n":"<note name>","k":"read|write|recall"[,"pruned":true]}
  const USAGE = DOC + '/usage-' + DEVICE + '.jsonl';
  const MEM_RE = /sandpie\/memory\/(\.pruned\/)?([A-Za-z0-9_][A-Za-z0-9_.-]*?)\.md\b/g;
  const WRITE_RE = (name) => new RegExp('(>>?|\\btee\\s+(?:-a\\s+)?|\\bsed\\s+-i\\b[^\\n]*?|\\bmv\\b[^\\n]*?|\\brm\\b[^\\n]*?)\\s*\\S*sandpie/memory/' + name.replace(/[.]/g, '\\.') + '\\.md');
  const usageSeen = new Set(), usageRecall = new Map();
  let usageQ = [], usageTimer = 0;
  const today = () => new Date().toISOString().slice(0, 10);
  function logUse(n, k, pruned) {
    const d = today(), sk = d + '|' + n + '|' + k + '|' + (pruned ? 1 : 0);
    if (usageSeen.has(sk)) return;
    usageSeen.add(sk); usageQ.push(pruned ? { d, n, k, pruned: true } : { d, n, k });
    clearTimeout(usageTimer); usageTimer = setTimeout(() => { flushUsage().catch(() => {}); }, 3000);
  }
  async function flushUsage() {
    if (!usageQ.length) return;
    const q = usageQ; usageQ = [];
    let names = new Set(), pruned = new Set();
    try { names = new Set((await opfs.listDir(DIR)).filter((e) => e.kind === 'file').map((e) => e.name.replace(/\.md$/, ''))); } catch (_) {}
    try { pruned = new Set((await opfs.listDir(PRUNED)).filter((e) => e.kind === 'file').map((e) => e.name.replace(/\.md$/, ''))); } catch (_) {}
    const keep = q.filter((x) => (x.pruned ? pruned : names).has(x.n));   // only real notes
    if (!keep.length) return;
    const old = (await read(USAGE)) || '';
    await write(USAGE, old + keep.map((x) => JSON.stringify(x)).join('\n') + '\n');
  }
  function noteToolCall(tc) {
    try {
      const name = tc && tc.function && tc.function.name; if (!name || name === 'respond') return;
      const args = String((tc.function && tc.function.arguments) || '');
      if (name === 'recall') { usageRecall.set(tc.id, 1); return; }
      const text = args.replace(/\\\//g, '/');
      for (const m of text.matchAll(MEM_RE)) {
        const n = m[2]; if (/^(MEMORY|USER)$/.test(n)) continue;
        logUse(n, WRITE_RE(n).test(text) || /^(write_file|edit_file)$/.test(name) ? 'write' : 'read', !!m[1]);
      }
    } catch (_) {}
  }
  function noteToolResult(id, result) {
    try {
      if (!usageRecall.has(id)) return; usageRecall.delete(id);
      const r = typeof result === 'string' ? result : JSON.stringify(result || '');
      for (const m of r.matchAll(/^### ([A-Za-z0-9_][A-Za-z0-9_.-]*)\s*$/gm)) logUse(m[1], 'recall', false);
    } catch (_) {}
  }

  window.SandpieMemoryDoctor = {
    start, autoStart, outdated, status: () => ({ ...st }), resumeIfInterrupted, MEMORY_MARK, _prepare: prepare,
    noteToolCall, noteToolResult, _flushUsage: flushUsage,
    // v1 API kept for callers (conversations.js, tools.js): no conversation, no tools of its own
    toolAllowed: () => true, attachWorker: () => {},
    _compute: compute, _loadNotes: loadNotes, _loadCache: loadCache, _flushCache: flushCache, _apply: apply,
  };
  // An interrupted job (job.json says running, no doctor holds the lock, no other device's live
  // lease) resumes by itself once the app is ready: nobody has to run the command again.
  async function resumeIfInterrupted() {
    if (st.running || !window.SandpieProviders || !SandpieProviders.complete || typeof opfs === 'undefined') return false;
    const j = JSON.parse((await read(JOB)) || 'null');
    if (!j || j.state !== 'running' || await lockHeld()) return false;
    const lease = JSON.parse((await read(LEASE)) || 'null');
    if (lease && lease.device !== DEVICE && lease.until > Date.now()) return false;
    return start();
  }
  let resumeTries = 0;
  const resumeLater = () => { setTimeout(async () => { let ok = false; try { ok = await resumeIfInterrupted() !== false || st.running; } catch (_) {} if (!ok && !st.running && resumeTries++ < 3) resumeLater(); }, RESUME_DELAY_MS); };
  resumeLater();
})(typeof self !== 'undefined' ? self : this);
