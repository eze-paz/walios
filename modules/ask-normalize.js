// ask-normalize.js — clean up the arguments of the ask tool, shared by the page
// (conversations.js renderQuestions, incl. a pending ask restored after reload)
// and sandpie-worker.js (tool_ask). Classic script: sets self.SandpieAsk.
//
//   normalize(questions) -> { questions: [{question, options:[string], default?, allow_freeform?}], error }
//
// The schema says options are plain strings, but some models (GLM-5.3: ~10% of
// its ask calls, 2026-11) send objects instead, and the card printed them as
// "[object Object]". Shapes seen in the server transcripts:
//   options: [{label, description}] / [{value, description}] / [{id, label}] / [{label}]
//   options: [{description, question}]          (question = the short label)
//   options: [{question, options:[...], default}, ...]   (whole questions nested in options)
//   questions: "<JSON string>"
// Objects become their first text field; nested questions are lifted to real
// questions. error is set only when no usable question remains.
(function (root) {
  'use strict';
  const MAX_Q = 4, MAX_OPT = 5;
  const LABEL_KEYS = ['label', 'value', 'text', 'title', 'name', 'option', 'answer', 'question', 'description'];
  const QUESTION_KEYS = ['question', 'title', 'text', 'prompt', 'header', 'label'];
  const SHAPE = 'Use: {"questions":[{"question":"Which?","options":["A","B"],"default":"A"}] — options are plain strings, not objects.';

  // Booleans are never text: GLM sends `default: true` as a flag.
  const str = (t) => (typeof t === 'string' ? t.trim() : typeof t === 'number' ? String(t) : '');
  function text(v, keys) {
    if (typeof v !== 'object' || !v || Array.isArray(v)) return str(v);
    for (const k of keys) { const t = str(v[k]); if (t) return t; }
    return '';
  }

  // Option labels. Object options are labelled by the first field that is
  // filled and DISTINCT across all of them and isn't the question itself: GLM
  // sends [{description, question}] where question repeats the parent question
  // and the real choice is in description (taking question gave N identical
  // options). Falls back to each option's first text field.
  function labels(opts, questionText) {
    const objs = opts.filter(o => o && typeof o === 'object' && !Array.isArray(o));
    let key = null;
    if (objs.length) {
      key = LABEL_KEYS.find(k => {
        const vals = objs.map(o => str(o[k]));
        return vals.every(v => v && v !== questionText) && new Set(vals).size === vals.length;
      }) || null;
    }
    return opts.map(o => (key && o && typeof o === 'object' && !Array.isArray(o)) ? str(o[key]) : text(o, LABEL_KEYS));
  }

  const isNestedQuestion = (o) => !!(o && typeof o === 'object' && Array.isArray(o.options) && o.options.length);

  function parseMaybe(v) {
    if (typeof v !== 'string') return v;
    try { return JSON.parse(v); } catch (_) { return v; }
  }

  function one(q) {
    q = parseMaybe(q);
    if (!q || typeof q !== 'object' || Array.isArray(q)) return null;
    const raw = parseMaybe(q.options);
    // No question text of its own: GLM sometimes puts it in the first option's `question`.
    const first = Array.isArray(raw) && raw[0] && typeof raw[0] === 'object' ? raw[0] : null;
    const question = text(q, QUESTION_KEYS) || (first ? str(first.question) : '');
    const seen = new Set(), options = [];
    for (const t of labels(Array.isArray(raw) ? raw : [], question)) {
      if (t && !seen.has(t)) { seen.add(t); options.push(t); }
    }
    const out = { question, options: options.slice(0, MAX_OPT) };
    const def = text(q.default, LABEL_KEYS);
    if (def) out.default = def;
    if (q.allow_freeform) out.allow_freeform = true;
    return out;
  }

  function normalize(questions) {
    questions = parseMaybe(questions);
    if (questions && !Array.isArray(questions) && typeof questions === 'object') questions = [questions];
    if (!Array.isArray(questions) || !questions.length) {
      return { questions: [], error: 'Error: "questions" is required. ' + SHAPE };
    }
    // Lift whole questions a model nested inside another question's options (at any depth).
    const flat = [];
    (function lift(list, parentQ, depth) {
      for (let q of list) {
        q = parseMaybe(q);
        const opts = q && typeof q === 'object' ? parseMaybe(q.options) : null;
        if (depth < 4 && Array.isArray(opts) && opts.some(isNestedQuestion)) {
          const own = (q && (q.question || q.title)) || parentQ;
          lift(opts.filter(isNestedQuestion).map(o => ({ ...o, question: o.question || o.title || own })), own, depth + 1);
        } else flat.push(q);
      }
    })(questions, '', 0);
    // Unusable questions are dropped, not an error, while at least one survives:
    // an error sends weaker models into a retry loop (same as the default coercion).
    const kept = [];
    for (const q of flat) {
      const n = one(q);
      if (n && n.question && n.options.length >= 2 && kept.length < MAX_Q) kept.push(n);
    }
    const error = kept.length ? '' : 'Error: each question needs "question" (string) and "options" (2-5 strings). ' + SHAPE;
    return { questions: kept, error };
  }

  root.SandpieAsk = { normalize };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.SandpieAsk;
})(typeof self !== 'undefined' ? self : globalThis);
