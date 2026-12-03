// memory-telemetry.js — the memory features as the sandpie server sees them (sandpie-server
// memory-telemetry.js), for tracing how they perform.
//
//   - Grades: every use the use grader grades (use-grader.js 'use-grader:graded') goes to
//     POST /api/memory/grade. For users whose transcripts the server keeps (/auth/me capture:
//     gasn2 Microsoft SSO) in full; for everyone else ONLY the grades of server skills, without
//     the reason, so a server skill that keeps failing gets flagged for us.
//   - Files (capture users only): the memory notes, pages, MEMORY.md, archived notes (.pruned),
//     the user's own skills and grades.json go to POST /api/memory/files, only what changed since
//     the last upload (hashes kept in localStorage), 20 s after the last change.
//   - Tokens need nothing here: the server counts them on the chat requests themselves.
(function (root) {
  'use strict';
  if (typeof window === 'undefined') return;
  const SERVER_NOTE_RE = /Managed by sandpie: this skill comes from the server/;
  const DEBOUNCE_MS = 20000, BATCH_CHARS = 3000000;
  let user = null, timer = 0, syncing = false, again = false;

  function hash(str) { let h1 = 0xdeadbeef, h2 = 0x41c6ce57; for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); } h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909); h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909); return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36); }
  // OPFS path -> { kind, path } as the server stores it, or null (not sent)
  function classify(p) {
    let m;
    if ((m = /^sandpie\/memory\/\.pruned\/([^/]+\.md)$/.exec(p))) return { kind: 'pruned', path: m[1] };
    if (p === 'sandpie/memory/.doctor/grades.json') return { kind: 'grades', path: 'grades.json' };
    if ((m = /^sandpie\/memory\/([^/.][^/]*\.md)$/.exec(p))) return { kind: 'memory', path: m[1] };
    if ((m = /^sandpie\/skills\/([^/]+\/SKILL\.md)$/.exec(p))) return { kind: 'skill', path: m[1] };
    return null;
  }
  const storeKey = () => 'sandpie-memtel-v1:' + (user && (user.email || user.sub) || '');
  function loadSent() { try { return JSON.parse(localStorage.getItem(storeKey()) || '{}') || {}; } catch (_) { return {}; } }
  function saveSent(m) { try { localStorage.setItem(storeKey(), JSON.stringify(m)); } catch (_) {} }
  async function post(url, body) {
    const r = await fetch(new URL(url, location.href).href, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: JSON.stringify(body).length < 60000 });
    return r.ok ? (r.status === 204 ? {} : r.json().catch(() => ({}))) : Promise.reject(new Error('HTTP ' + r.status));
  }

  async function syncNow() {
    if (!user || !user.capture || typeof opfs === 'undefined') return null;
    if (syncing) { again = true; return null; }
    syncing = true;
    try {
      const sent = loadSent(), seen = new Set(), files = [];
      let paths = [];
      for (const dir of ['sandpie/memory', 'sandpie/skills']) { try { paths = paths.concat(await opfs.list(dir)); } catch (_) {} }
      for (const p of paths) {
        const c = classify(p); if (!c) continue;
        let text; try { text = await opfs.read(p); } catch (_) { continue; }
        if (typeof text !== 'string') continue;
        if (c.kind === 'skill' && SERVER_NOTE_RE.test(text)) continue;   // the server has its own skills
        const k = c.kind + '\u0000' + c.path; seen.add(k);
        const h = hash(text);
        if (sent[k] !== h) files.push({ ...c, text, hash: h });
      }
      // gone since the last upload (skills are not removed: an online-only skill may just not be listed)
      const removed = Object.keys(sent).filter((k) => !seen.has(k) && !k.startsWith('skill\u0000')).map((k) => { const [kind, path] = k.split('\u0000'); return { kind, path }; });
      let n = 0, batch = [], size = 0;
      const flush = async (rm) => {
        if (!batch.length && !(rm && rm.length)) return;
        await post('/api/memory/files', { files: batch, removed: rm || [] });
        for (const f of batch) sent[f.kind + '\u0000' + f.path] = f.hash;
        for (const r of rm || []) delete sent[r.kind + '\u0000' + r.path];
        n += batch.length; batch = []; size = 0;
        saveSent(sent);
      };
      for (const f of files) { if (size + f.text.length > BATCH_CHARS && batch.length) await flush(); batch.push(f); size += f.text.length; }
      await flush(removed);
      return { sent: n, removed: removed.length };
    } catch (e) { console.warn('[memory-telemetry] sync failed:', e && e.message); return null; }
    finally { syncing = false; if (again) { again = false; schedule(); } }
  }
  function schedule(ms) { if (!user || !user.capture) return; clearTimeout(timer); timer = setTimeout(() => { syncNow(); }, ms == null ? DEBOUNCE_MS : ms); }

  function onGraded(ev) {
    if (!user || !ev || !ev.id) return;
    if (!user.capture && !ev.server) return;   // only server skills' grades leave a non-capture device
    const body = { item: ev.id, verdict: ev.verdict, how: ev.how, e: ev.e, flagged: !!ev.flagged };
    if (user.capture) body.reason = ev.reason || '';
    post('/api/memory/grade', body).catch(() => {});
    schedule();   // grades.json changed
  }

  async function boot() {
    try { if (window.SandpieAccount && SandpieAccount.ready) await SandpieAccount.ready(); } catch (_) {}
    user = (window.SandpieAccount && SandpieAccount.current && SandpieAccount.current()) || null;
    if (!user) return;
    try {
      if (typeof Sandpie !== 'undefined' && Sandpie.events) {
        Sandpie.events.on('use-grader:graded', onGraded);
        Sandpie.events.on('memory:changed', () => schedule());
        const mine = (p) => /^sandpie\/(memory|skills)\//.test(String(p || ''));
        Sandpie.events.on('file:changed', (p) => { if (mine(p)) schedule(); });
        Sandpie.events.on('file:deleted', (p) => { if (mine(p)) schedule(); });
      }
    } catch (_) {}
    schedule(15000);   // first upload shortly after start
  }
  root.SandpieMemoryTelemetry = { syncNow, classify, _user: () => user, _setUser: (u) => { user = u; } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})(typeof self !== 'undefined' ? self : this);
