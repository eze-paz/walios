// use-grader.js — grade memory notes and skills on the uses that matter, backing off on proven ones.
//
// A USE is a turn in which the model leaned on the item:
//   - a memory note: it opened the file (cat/sed/grep on sandpie/memory/<name>.md), or per-message
//     recall attached it AND its specifics (a number, a name) show up in the turn's calls or reply;
//   - a skill: it read sandpie/skills/<name>/SKILL.md (or shared-installed/<name>/SKILL.md).
// A use is graded with chance 1/2^e. e starts at 0 (the first use is always graded); each pass
// adds 1, up to 6 (one use in 64 stays checked forever); a fail or an edit of the item puts it
// back to 0. Two fails in a row flag the item: a flagged note is left out of recall, and both
// show in sandpie/memory/.doctor/grades.json for the doctor.
// Grading is one background model call at a time, after the turn: the item, the turn (user
// message, tool calls with results, reply) and two questions: was it right, did it help.
// Off with localStorage sandpie-use-grader = 0.
(function (root) {
  'use strict';
  const E_MAX = 6, MAX_ITEM = 6000, MAX_TURN = 14000;
  // the mark context.js puts in every skill synced from the server (SERVER_NOTE)
  const SERVER_SKILL_RE = /Managed by sandpie: this skill comes from the server/;
  const GRADES = 'sandpie/memory/.doctor/grades.json';
  const MODEL = () => { try { return localStorage.getItem('sandpie-use-grader-model') || localStorage.getItem('sandpie-memdoc-model') || 'GLM-5.3-Flash'; } catch (_) { return 'GLM-5.3-Flash'; } };
  const on = () => { try { return localStorage.getItem('sandpie-use-grader') !== '0'; } catch (_) { return true; } };

  // ---- pure parts (unit-tested under Node: tests/use-grader/) --------------------------------
  function hash(str) { let h1 = 0xdeadbeef, h2 = 0x41c6ce57; for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); } h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909); h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909); return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36); }
  const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  // The checkable details of a note: numbers and capitalised names (not the frontmatter).
  function specifics(body) {
    const t = String(body || '').replace(/^﻿?---[\s\S]*?\n---[ \t]*\r?\n/, '');
    const out = new Set();
    for (const m of t.match(/\d+(?:[.,]\d+)?/g) || []) if (!/^(19|20)\d\d$/.test(m)) out.add(m.replace(',', '.'));
    for (const m of t.match(/\b[A-Z][\w-]{3,}\b/g) || []) if (!/^(The|This|That|When|Every|Prices|Decision|Under|Daily|Travel|Deliveries|Visits|Purchasing|Sales)$/.test(m)) out.add(fold(m));
    return [...out];
  }
  // Which notes and skills this turn used. turn = { attached: [names], calls: [{ args, result }], reply }.
  function usedItems(turn, noteBodies) {
    const used = new Map();   // id → how
    const text = (turn.calls || []).map((c) => String(c.args || '').replace(/\\\//g, '/')).join('\n');
    for (const m of text.matchAll(/sandpie\/memory\/([A-Za-z0-9_][A-Za-z0-9_.-]*?)\.md\b/g)) {
      const n = m[1]; if (/^(MEMORY|USER)$/.test(n) || /^page-/.test(n)) continue;
      // a write is not a use (the write-time check covers writes)
      const w = new RegExp('(>>?|\\btee\\b[^\\n]*|\\bsed\\s+-i\\b[^\\n]*|\\brm\\b[^\\n]*|\\bmv\\b[^\\n]*)\\s*\\S*sandpie/memory/' + n.replace(/[.]/g, '\\.') + '\\.md');
      if (!w.test(text)) used.set('note:' + n, 'opened');
    }
    for (const m of text.matchAll(/sandpie\/(?:skills|shared-installed)\/([A-Za-z0-9_][A-Za-z0-9_.-]*)\/SKILL\.md/gi)) used.set('skill:' + m[1], 'read');
    if ((turn.attached || []).length) {
      const said = fold(text + '\n' + (turn.reply || '')).replace(/(\d),(\d)/g, '$1.$2');
      // Details the user typed (the client's name in the question) do not show the note was used:
      // only what the turn added from it counts.
      const asked = fold(turn.user || '').replace(/(\d),(\d)/g, '$1.$2');
      const inAsked = (s) => /^\d/.test(s) ? new RegExp('(^|[^\\d.])' + s.replace('.', '\\.') + '(?![\\d])').test(asked) : asked.includes(s);
      for (const n of turn.attached) {
        if (used.has('note:' + n)) continue;
        const sp = specifics(noteBodies && noteBodies[n]).filter((s) => !inAsked(s));
        if (sp.some((s) => /^\d/.test(s) ? new RegExp('(^|[^\\d.])' + s.replace('.', '\\.') + '(?![\\d])').test(said) : said.includes(s))) used.set('note:' + n, 'recalled');
      }
    }
    return used;
  }
  // Should this use be graded? st = the item's state (undefined for a new item).
  function shouldGrade(st, contentHash, rnd) {
    if (!st || st.h !== contentHash) return true;          // new, or edited since last graded
    return rnd() < 1 / Math.pow(2, st.e || 0);
  }
  // Fold one verdict ('pass' | 'fail' | 'unclear') into the state.
  function applyVerdict(st, contentHash, verdict, reason, day) {
    const s = (st && st.h === contentHash) ? { ...st } : { e: 0, h: contentHash, streak: 0, flagged: false, n: 0, pass: 0, fail: 0 };
    s.n = (s.n || 0) + 1;
    if (verdict === 'pass') { s.e = Math.min(E_MAX, (s.e || 0) + 1); s.streak = 0; s.flagged = false; s.pass = (s.pass || 0) + 1; }
    else if (verdict === 'fail') { s.e = 0; s.streak = (s.streak || 0) + 1; s.fail = (s.fail || 0) + 1; if (s.streak >= 2) s.flagged = true; }
    s.last = [...(s.last || []), { d: day, v: verdict, why: String(reason || '').slice(0, 300) }].slice(-3);
    return s;
  }
  const SYSTEM = 'You check one memory note or skill against one turn of an AI assistant\'s work. You get the item, then the turn: the user\'s message, the assistant\'s tool calls with their results, and its reply.\n'
    + 'Answer with JSON only: {"correct": "yes"|"no"|"unclear", "helped": "yes"|"no"|"unclear", "reason": "one short sentence"}\n'
    + '- correct: "no" when anything in the turn shows the item is false or out of date (a tool result, a file\'s content, or the user says otherwise), or when following it caused an error. "yes" when the turn confirms it or is consistent with it. "unclear" when the turn says nothing about whether it is true.\n'
    + '- helped: "yes" when the item was relevant and the assistant used it toward the user\'s task, or following it avoided a mistake. "no" when it had nothing to do with the task, or following it made the work slower, worse or wrong. "unclear" otherwise.\n'
    + 'Judge only from what the turn shows. Do not judge the assistant, only the item.';
  function prompt(item, turn) {
    const calls = (turn.calls || []).map((c, i) => `[call ${i + 1}] ${c.name || 'tool'} ${String(c.args || '').slice(0, 800)}\n[result ${i + 1}] ${String(c.result || '').slice(0, 1200)}`).join('\n');
    let t = `USER:\n${String(turn.user || '').slice(0, 2000)}\n\nTOOL CALLS:\n${calls || '(none)'}\n\nREPLY:\n${String(turn.reply || '').slice(0, 2500)}`;
    if (t.length > MAX_TURN) t = t.slice(0, MAX_TURN) + '\n…[turn cut]';
    return `ITEM (${item.kind} "${item.name}"):\n${String(item.text || '').slice(0, MAX_ITEM)}\n\nTURN:\n${t}`;
  }
  // how: 'recalled' = per-message recall attached the note. "It did not help this turn" is then
  // recall's mistake, not the note's (2026-11-19: 23 of 29 recalled notes failed as irrelevant and
  // got flagged out of recall), so only a CONTRADICTED recalled note fails.
  function verdictOf(j, how) {
    const v = (x) => String((j && j[x]) || '').toLowerCase();
    if (v('correct') === 'no') return 'fail';
    if (v('helped') === 'no') return how === 'recalled' ? 'unclear' : 'fail';
    if (v('helped') === 'yes') return 'pass';
    return 'unclear';
  }
  const pure = { specifics, usedItems, shouldGrade, applyVerdict, prompt, verdictOf, SYSTEM, E_MAX, hash };
  if (typeof window === 'undefined') { if (typeof module !== 'undefined') module.exports = pure; return; }

  // ---- in the app ------------------------------------------------------------------------------
  const turns = new Map();   // convId → turn being collected
  let queue = [], busy = false, state = null;
  async function read(p) { try { return await opfs.read(p); } catch (_) {} try { if (opfs.hydrate && await opfs.hydrate(p)) return await opfs.read(p); } catch (_) {} return null; }
  async function loadState() {
    if (state) return state;
    try { state = JSON.parse((await read(GRADES)) || '{}') || {}; } catch (_) { state = {}; }
    // v2: notes flagged only because recall attached them where they did not help are unflagged
    if (!state.__v || state.__v < 2) {
      for (const k of Object.keys(state)) { const s = state[k]; if (s && typeof s === 'object' && s.how === 'recalled') { s.flagged = false; s.streak = 0; } }
      state.__v = 2;
    }
    return state;
  }
  async function saveState() { try { await opfs.write(GRADES, JSON.stringify(state, null, 1)); } catch (_) {} }
  const cur = (cid) => { let t = turns.get(cid); if (!t) { t = { user: '', attached: [], calls: [], reply: '' }; turns.set(cid, t); } return t; };

  // The attached notes are read now: the grade is about the version this turn saw, even if the
  // turn then rewrites the note.
  function turnStart(cid, userText, attached) {
    if (!on() || cid == null) return;
    const t = { user: String(userText || ''), attached: attached || [], calls: [], reply: '' };
    t.bodies = Promise.all(t.attached.map(async (n) => [n, (await read('sandpie/memory/' + n + '.md')) || ''])).then(Object.fromEntries).catch(() => ({}));
    turns.set(cid, t);
  }
  function toolStarted(cid, tc) {
    if (!on() || cid == null || !tc || !tc.function) return;
    cur(cid).calls.push({ id: tc.id, name: tc.function.name, args: String(tc.function.arguments || ''), result: '' });
  }
  function toolResult(cid, id, result) {
    if (!on() || cid == null) return;
    const c = cur(cid).calls.find((x) => x.id === id);
    if (c) c.result = typeof result === 'string' ? result : JSON.stringify(result || '');
  }
  function reply(cid, content) { if (on() && cid != null && content) cur(cid).reply = String(content); }
  async function itemText(id) {
    const [kind, name] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    if (kind === 'note') return read('sandpie/memory/' + name + '.md');
    return (await read('sandpie/skills/' + name + '/SKILL.md')) || (await read('sandpie/shared-installed/' + name + '/SKILL.md'));
  }
  async function turnDone(cid) {
    if (!on() || cid == null) return;
    const t = turns.get(cid); turns.delete(cid);
    if (!t || (!t.calls.length && !t.attached.length)) return;
    const bodies = (await t.bodies) || {};
    const used = usedItems(t, bodies);
    if (!used.size) return;
    const st = await loadState();
    for (const [id, how] of used) {
      const text = (how === 'recalled' && bodies[id.slice(5)]) || await itemText(id); if (!text) continue;
      const h = hash(text);
      if (!shouldGrade(st[id], h, Math.random)) continue;
      queue.push({ id, how, text, h, turn: t });
    }
    pump();
  }
  async function pump() {
    if (busy) return; busy = true;
    try {
      while (queue.length) {
        const job = queue.shift();
        if (!window.SandpieProviders || !SandpieProviders.complete) break;
        let j = null;
        for (let a = 1; a <= 2 && !j; a++) {
          try { const txt = await SandpieProviders.complete({ system: SYSTEM, user: prompt({ kind: job.id.split(':')[0], name: job.id.slice(job.id.indexOf(':') + 1), text: job.text }, job.turn), model: MODEL(), incognito: true, feature: 'use-grader' }); j = JSON.parse((String(txt).match(/\{[\s\S]*\}/) || ['null'])[0]); } catch (_) { j = null; }
        }
        if (!j) continue;
        const st = await loadState();
        st[job.id] = applyVerdict(st[job.id], job.h, verdictOf(j, job.how), j.reason, new Date().toISOString().slice(0, 10));
        st[job.id].how = job.how;
        await saveState();
        // memory-telemetry.js sends this to the server (a server skill's grade from every user)
        const sg = st[job.id];
        try { if (typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.emit('use-grader:graded', { id: job.id, verdict: verdictOf(j, job.how), reason: String(j.reason || '').slice(0, 400), how: job.how, e: sg.e, flagged: !!sg.flagged, server: SERVER_SKILL_RE.test(job.text) }); } catch (_) {}
      }
    } finally { busy = false; }
  }
  async function flagged() { const st = await loadState(); return new Set(Object.keys(st).filter((k) => st[k] && st[k].flagged)); }
  // grades.json changed elsewhere (another device, the doctor): reload it next time.
  try { if (typeof Sandpie !== 'undefined' && Sandpie.events) Sandpie.events.on('file:changed', (p) => { if (String(p).endsWith('.doctor/grades.json') && !busy) state = null; }); } catch (_) {}
  root.SandpieUseGrader = { turnStart, toolStarted, toolResult, reply, turnDone, flagged, idle: () => !busy && !queue.length, _state: () => state, ...pure };
})(typeof self !== 'undefined' ? self : this);
