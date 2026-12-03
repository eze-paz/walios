// memory-reflect.js — lessons the chat did not save, learnt after the fact.
//
// The chat model saves what it is asked to save, but in long real sessions it misses almost every
// lesson it is not asked to keep (replay 2026-11-19: 0 of 12, with or without prompting; tests/
// memory-reflect). Reflection reads a finished stretch of a conversation and saves what the USER
// said that later conversations need. It prefers missing a lesson to saving noise:
//   1. one model call proposes at most 3 lessons, each with a quote copied from a user message;
//   2. code drops a lesson whose quote is not in a user message of that stretch;
//   3. code compares the lesson with every note's description (similarity >= 0.4): like an older
//      reflection note, it replaces it (the newer wording wins); like any other note, it is not saved;
//   4. the note is written with source: reflection and the quote; the memory doctor then makes
//      one check on it (note + quote) and archives it unless it is a correction, contact,
//      location, standing preference, standing decision or business fact.
// Backtest on 16 real conversations: 7 real lessons kept, 2 noise (tests/memory-reflect).
// Problems with sandpie's own tools that it notices go to the server as product feedback (capture
// users only), never into memory.
//
// When: a conversation idle for 30 min with at least 2 user messages since its last reflection,
// only the new part (plus a few messages before it for context). Never lite or routine
// conversations, never one that is generating, never anything older than this module's first run
// (no backfill). One conversation at a time; at most 3 per scan, a scan every 10 min.
// Tokens: x-sandpie-feature memory-reflect (Admin -> Memory). Off: localStorage sandpie-reflect = 0.
(function (root) {
  'use strict';
  const IDLE_MS = () => { try { return +localStorage.getItem('sandpie-reflect-idle-ms') || 30 * 60 * 1000; } catch (_) { return 30 * 60 * 1000; } };
  const MIN_USER = 2, CONTEXT_BEFORE = 6, PER_SCAN = 3, SCAN_MS = 10 * 60 * 1000, MAX_CHARS = 45000;
  const STATE = 'sandpie/memory/.doctor/reflect.json', DIR = 'sandpie/memory', CONV_DIR = 'sandpie/conversations', META_DIR = 'sandpie/config/chats';
  const MODEL = () => { try { return localStorage.getItem('sandpie-reflect-model') || 'GLM-5.3-Flash-Thinking'; } catch (_) { return 'GLM-5.3-Flash-Thinking'; } };
  const on = () => { try { return localStorage.getItem('sandpie-reflect') !== '0'; } catch (_) { return true; } };

  // ---- pure parts (tests/memory-reflect/unit.mjs) -------------------------------------------
  const textOf = (c) => typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (p && p.text) || (p && p.type === 'image_url' ? '[image]' : '')).join('\n') : '';
  const cut = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + ' …[' + (s.length - n) + ' chars cut]' : s; };
  // The compact transcript the backtest validated: user messages almost whole, replies and tool
  // traffic trimmed, recall blocks removed; head + tail when it is still too long.
  function compact(messages) {
    const lines = [];
    for (const m of messages || []) {
      if (!m || m.role === 'system') continue;
      if (m.role === 'user') lines.push('USER: ' + cut(textOf(m.content).replace(/\[memory: notes that may be relevant[\s\S]*$/, '').trim(), 2500));
      else if (m.role === 'assistant') {
        const t = textOf(m.content).trim(); if (t) lines.push('ASSISTANT: ' + cut(t, 900));
        for (const tc of m.tool_calls || []) lines.push('TOOL CALL ' + ((tc.function && tc.function.name) || '') + ': ' + cut(String((tc.function && tc.function.arguments) || '').replace(/\\n/g, '\n').replace(/\\\//g, '/'), 500));
      } else if (m.role === 'tool') lines.push('TOOL RESULT: ' + cut(textOf(m.content), 350));
    }
    let t = lines.join('\n');
    if (t.length > MAX_CHARS) t = t.slice(0, 15000) + '\n…[middle of the conversation cut]…\n' + t.slice(-30000);
    return t;
  }
  function userText(transcript) {
    const out = []; let inUser = false;
    for (const l of String(transcript).split('\n')) {
      if (l.startsWith('USER: ')) { inUser = true; out.push(l.slice(6)); }
      else if (/^(ASSISTANT: |TOOL CALL |TOOL RESULT: )/.test(l)) inUser = false;
      else if (inUser) out.push(l);
    }
    return out.join('\n');
  }
  const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  function quoteOk(evidence, transcript) {
    const e = fold(evidence), u = fold(userText(transcript));
    if (e.split(' ').length < 3) return false;
    if (u.includes(e)) return true;
    const w = e.split(' ');
    for (let i = 0; i + 6 <= w.length; i++) if (u.includes(w.slice(i, i + 6).join(' '))) return true;
    return false;
  }
  // Notes the chat itself wrote in this stretch (a redirect / tee / sed -i into sandpie/memory):
  // shown to the extractor as already saved, so reflection does not write a second copy.
  function savedPaths(messages) {
    const out = new Set();
    for (const m of messages || []) for (const tc of (m && m.tool_calls) || []) {
      const a = String((tc.function && tc.function.arguments) || '').replace(/\\n/g, '\n').replace(/\\\//g, '/');
      for (const w of a.matchAll(/(?:>>?|\btee(?:\s+-a)?|\bsed\s+-i\b[^\n]*?)\s*['"]?\/?(?:root\/)?(sandpie\/memory\/[^\s'"\\]+\.md)/g)) out.add(w[1]);
    }
    return [...out];
  }
  const slug = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'lesson';
  const SHORT_STOP = new Set('the a an of for to and in on at by is are be been was were it its this that these those with when should must user users wants want'.split(' '));
  const shortName = (s) => { const w = String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().match(/[a-z0-9]+/g) || []; const k = w.filter((x) => x.length > 2 && !SHORT_STOP.has(x)).slice(0, 5); let out = ''; for (const x of (k.length ? k : w.slice(0, 5))) { const t = out ? out + '-' + x : x; if (t.length > 40) break; out = t; } return out || (w[0] || 'lesson').slice(0, 40); };   // whole words, at most 40 characters
  // How alike two descriptions are (0-1): cosine over 5-letter word stems, weighted by how rare each
  // stem is among `corpus` (all the store's descriptions), so "gasn2" or "user" count for little.
  const SIM_STOP = new Set('the and for are not but can this that with from have has must never always when then than into only also does used uses user users sandpie should would could about other same each like just make made need needs more most some such very where while their them they was were will what which there because after before wants want'.split(' '));
  const stems = (s) => (String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((w) => !SIM_STOP.has(w)).map((w) => w.slice(0, 5));
  function similarity(a, b, corpus) {
    const docs = (corpus || []).map((d) => new Set(stems(d))), N = docs.length + 2;
    const idf = (w) => { let df = 1; for (const d of docs) if (d.has(w)) df++; return Math.log(N / df); };
    const vec = (s) => { const m = new Map(); for (const w of stems(s)) m.set(w, (m.get(w) || 0) + 1); const v = new Map(); let n = 0; for (const [w, c] of m) { const x = (1 + Math.log(c)) * idf(w); v.set(w, x); n += x * x; } return { v, n: Math.sqrt(n) || 1 }; };
    const x = vec(a), y = vec(b); let s = 0; for (const [w, c] of x.v) { const d = y.v.get(w); if (d) s += c * d; }
    return s / (x.n * y.n);
  }
  const TYPES = new Set(['user', 'feedback', 'project', 'reference']);
  const SAME_MIN = 0.4;   // real stores 2026-11-20: the 2 true duplicates scored 0.77 and 0.45, the nearest non-duplicate 0.30
  function noteText(l, convId, day, at) {
    // a short file name: up to 5 content words of the lesson (memory-doctor.js shortName, the same rule)
    const name = l.name ? slug(l.name) : shortName(l.fact);
    // the backtested prompt gives no type: a lesson about the user themselves is feedback
    const type = TYPES.has(l.type) ? l.type : (/^(the )?user\b/i.test(String(l.fact || '').trim()) ? 'feedback' : 'reference');
    const project = /^[a-z0-9]+(-[a-z0-9]+)*$/.test(String(l.project || '')) ? l.project : '';
    const one = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    return { name, text: ['---', 'name: ' + name, 'description: ' + one(l.fact).slice(0, 300), 'type: ' + type].concat(project && type !== 'user' && type !== 'feedback' ? ['project: ' + project] : [])
      .concat(['created: ' + day, 'last_verified: ' + day].concat(at ? ['at: ' + at] : []).concat(['source: reflection', 'evidence: ' + JSON.stringify(one(l.evidence).slice(0, 300)), 'conversation: ' + convId, '---', one(l.fact), ''])).join('\n') };
  }
  // The extraction prompt EXACTLY as backtested (tests/memory-reflect/reflect.mjs EXTRACT): a variant that
  // also asked for name/type/project found about half the real lessons (2026-11-19), so those come from code.
  const EXTRACT = "You read a finished conversation between a GasN2 employee and sandpie, their AI work assistant, and propose what sandpie should remember for FUTURE, DIFFERENT conversations with this user. You are strict: a wrong or useless memory is worse than a missing one.\n\nPropose at most 3 lessons. A lesson must be something THE USER said, corrected, decided, preferred or confirmed:\n- the user corrects the assistant (\"no, it's X\", \"not that one\", \"they are swapped\");\n- who someone is, who decides, who to contact; where something lives that the user pointed to;\n- how the user wants work done or delivered (language of a project, format, order, what to avoid);\n- a decision the user made that later work must follow;\n- a business fact the user stated that will matter again (a client's situation, a rule, a case number with its contact).\nNever propose:\n- details of only this task (this document's numbers, this email's wording, today's status, an intermediate result);\n- anything the assistant found or concluded on its own that the user did not confirm;\n- the content of instructions or files the user gave (they are in those files already);\n- anything about sandpie's own tools, shell, commands, errors or workarounds: list those under \"product\" instead (they are feedback for the sandpie team);\n- secrets (passwords, keys, tokens).\nFor each lesson: \"fact\" (one self-contained English sentence a stranger would understand), \"evidence\" (copied VERBATIM from a USER message, 4-25 words, in its original language), \"future\" (one sentence: in what later conversation it changes what sandpie does).\nMost conversations have no lesson: then return an empty list.\nAnswer with JSON only: {\"lessons\":[...],\"product\":[{\"issue\":\"...\",\"evidence\":\"...\"}]}";
  const pure = { compact, userText, quoteOk, noteText, slug, savedPaths, similarity, SAME_MIN, EXTRACT };
  if (typeof window === 'undefined') { if (typeof module !== 'undefined') module.exports = pure; return; }

  // ---- in the app -----------------------------------------------------------------------------
  let busy = false, timer = 0;
  const st = { runs: 0, notes: 0, last: null };
  async function read(p) { try { return await opfs.read(p); } catch (_) {} try { if (opfs.hydrate && await opfs.hydrate(p)) return await opfs.read(p); } catch (_) {} return null; }
  async function loadState() { let s = null; try { s = JSON.parse((await read(STATE)) || 'null'); } catch (_) {} if (!s || typeof s !== 'object') s = {}; if (!s.since) s.since = new Date().toISOString(); if (!s.convs) s.convs = {}; return s; }
  async function saveState(s) { try { await opfs.write(STATE, JSON.stringify(s, null, 1)); } catch (_) {} }
  const C = () => window.SandpieConversations || {};

  // Conversations that may be ready, newest first (meta only, no messages read).
  async function candidates(state, force) {
    // Active chats' metas are in sandpie/config/chats (conversations.js metaPath); the old
    // folder is read too, for a meta the chat list has not moved over yet.
    const out = [], seen = new Set();
    for (const dir of [META_DIR, CONV_DIR]) for (const e of await opfs.listDir(dir).catch(() => [])) {
      if (e.kind !== 'file' || !e.name.endsWith('.meta.json')) continue;
      const id = e.name.slice(0, -'.meta.json'.length);
      if (seen.has(id)) continue;
      let meta = null; try { meta = JSON.parse(await opfs.read(dir + '/' + e.name)); } catch (_) { continue; }
      seen.add(id);
      if (!meta || meta.routine || meta.lite) continue;
      const upd = Date.parse(meta.updated || 0) || 0;
      if (!force && (upd < Date.parse(state.since) || Date.now() - upd < IDLE_MS())) continue;
      const done = state.convs[id];
      if (done && done.updated && done.updated >= (meta.updated || '')) continue;
      out.push({ id, updated: meta.updated || '' });
    }
    return out.sort((a, b) => b.updated.localeCompare(a.updated));
  }
  async function memoryIndex() {
    const mem = (await read(DIR + '/MEMORY.md')) || '';
    let pages = []; try { pages = (await opfs.listDir(DIR)).filter((e) => e.kind === 'file' && /^page-.+\.md$/.test(e.name)).map((e) => e.name.slice(5, -3)); } catch (_) {}
    return { mem: mem.slice(0, 8000), pages };
  }
  // every note's description (and whether reflection wrote it), for the duplicate check
  async function descriptions() {
    let entries = []; try { entries = await opfs.listDir(DIR); } catch (_) {}
    const out = [];
    for (const e of entries) {
      if (e.kind !== 'file' || !/\.md$/.test(e.name) || /^page-|^MEMORY\.md$/.test(e.name)) continue;
      const t = await read(DIR + '/' + e.name); const m = t && /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(t);
      if (!m) continue;
      const d = (/^description:[ \t]*(.*)$/m.exec(m[1]) || [])[1] || '';
      if (d.trim()) out.push({ path: DIR + '/' + e.name, desc: d.trim(), reflection: /^source:[ \t]*reflection[ \t]*$/m.test(m[1]), created: (/^created:[ \t]*(\S+)/m.exec(m[1]) || [])[1] || '' });
    }
    return out;
  }
  async function uniquePath(name) {
    let p = DIR + '/' + name + '.md', k = 2;
    while ((await read(p)) != null) p = DIR + '/' + name + '-' + (k++) + '.md';
    return p;
  }
  async function reflectOne(id, state, force) {
    const c = C();
    if (c.isGenerating && c.isGenerating(id)) return null;
    const data = c.read ? await c.read(id) : null;
    if (!data || !Array.isArray(data.messages)) return null;
    const msgs = data.messages, prev = state.convs[id] || {};
    const from = Math.min(prev.upTo || 0, msgs.length);
    const newUsers = msgs.slice(from).filter((m) => m && m.role === 'user').length;
    const mark = () => { state.convs[id] = { upTo: msgs.length, updated: data.updated || new Date().toISOString(), at: new Date().toISOString() }; };
    if (newUsers < MIN_USER && !force) { if (!newUsers) mark(); return null; }
    const stretch = msgs.slice(Math.max(0, from - CONTEXT_BEFORE));
    const transcript = compact(stretch);
    const { mem } = await memoryIndex();
    let savedNow = '';
    for (const p of savedPaths(stretch).slice(0, 10)) { const t = await read(p); if (t) savedNow += '\n### ' + p.split('/').pop() + '\n' + t.replace(/^﻿?---[\s\S]*?\n---[ \t]*\r?\n/, '').trim().slice(0, 600); }
    // the context as backtested: memory, then the conversation (+ the notes the chat already saved here)
    const userMsgs = stretch.filter((m) => m && m.role === 'user').length;
    const user = `# MEMORY SANDPIE ALREADY HAS\n${mem || '(none)'}${savedNow ? '\n\n# NOTES ALREADY SAVED IN THIS CONVERSATION (never propose these again)' + savedNow : ''}\n\n# CONVERSATION (${userMsgs} user messages)\n${transcript}`;
    let j = null;
    try { const txt = await SandpieProviders.complete({ system: EXTRACT, user, model: MODEL(), incognito: true, feature: 'memory-reflect' }); j = JSON.parse((String(txt).match(/\{[\s\S]*\}/) || ['null'])[0]); }
    catch (e) { console.warn('[memory-reflect]', id, e && e.message); return { error: String(e && e.message || e) }; }   // not marked: tried again next scan
    mark();
    const now = new Date().toISOString(), day = now.slice(0, 10), written = [];
    const lessons = (j && Array.isArray(j.lessons) ? j.lessons : []).slice(0, 3).filter((l) => l && l.fact && quoteOk(l.evidence, transcript));
    const known = lessons.length ? await descriptions() : [];
    for (const l of lessons) {
      const n = noteText(l, id, day, now), desc = String(l.fact).replace(/\s+/g, ' ').trim();
      const corpus = known.map((k) => k.desc).concat(desc);
      let best = null; for (const k of known) { const x = similarity(desc, k.desc, corpus); if (x >= SAME_MIN && (!best || x > best.x)) best = { k, x }; }
      if (best && !best.k.reflection) continue;   // a note the chat or the user wrote says it already
      // like an older reflection note: the newer wording replaces it, under its path, keeping its created date
      const p = best ? best.k.path : await uniquePath(n.name);
      let text = n.text.replace(/^name: .*$/m, 'name: ' + p.slice(DIR.length + 1, -3));
      if (best && best.k.created) text = text.replace(/^created: .*$/m, 'created: ' + best.k.created);
      await opfs.write(p, text);
      const rel = p.slice(DIR.length + 1);
      if (best) best.k.desc = desc; else known.push({ path: p, desc, reflection: true, created: day });
      if (!written.includes(rel)) written.push(rel);
    }
    if (written.length) { try { if (window.SandpieMemory && SandpieMemory.notify) SandpieMemory.notify(); } catch (_) {} }
    const product = j && Array.isArray(j.product) ? j.product.filter((x) => x && x.issue).slice(0, 5) : [];
    const me = window.SandpieAccount && SandpieAccount.current && SandpieAccount.current();
    if (product.length && me && me.capture) {
      fetch(new URL('/api/memory/product', location.href).href, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversation: id, issues: product.map((x) => ({ issue: String(x.issue).slice(0, 500), evidence: String(x.evidence || '').slice(0, 300) })) }) }).catch(() => {});
    }
    st.runs++; st.notes += written.length; st.last = { id, written, product: product.length, at: new Date().toISOString() };
    try { if (typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.emit('memory-reflect:done', st.last); } catch (_) {}
    return st.last;
  }
  // force: no idle wait, no minimum, no "since" (tests and debugging)
  async function scan(force) {
    if (busy || !on() || typeof opfs === 'undefined' || !window.SandpieProviders || !SandpieProviders.complete) return [];
    busy = true; const done = [];
    try {
      const state = await loadState();
      for (const cnd of (await candidates(state, force)).slice(0, PER_SCAN)) {
        const r = await reflectOne(cnd.id, state, force);
        await saveState(state);
        if (r) done.push(r);
      }
      await saveState(state);
    } catch (e) { console.warn('[memory-reflect] scan:', e && e.message); }
    finally { busy = false; }
    return done;
  }
  async function runNow(id) {
    if (busy) return null; busy = true;
    try { const state = await loadState(); const r = await reflectOne(id, state, true); await saveState(state); return r; }
    finally { busy = false; }
  }
  root.SandpieMemoryReflect = { scan, runNow, status: () => ({ ...st, busy }), ...pure };
  const start = () => { clearInterval(timer); timer = setInterval(() => { scan(false); }, SCAN_MS); setTimeout(() => scan(false), 2 * 60 * 1000); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})(typeof self !== 'undefined' ? self : this);
