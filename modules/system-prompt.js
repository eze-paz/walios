/**
 * System Prompt module for Sandpie
 *
 * The chat system prompt is the FIXED base prompt (the DEFAULT literal below)
 * for every user. Users could once append their own text to it; that was
 * removed 2026-11 (see clearStoredSuffix).
 *
 * - SandpieSystemPrompt.get() is read by conversations.js buildSystemPrompt().
 * - Registers the developer-only "System" section in Settings: an inspector of
 *   the skills and tools the model gets.
 */
const SandpieSystemPrompt = (function () {
  'use strict';

  const KEY = 'sandpie-system-prompt';              // legacy localStorage suffix (cleared)
  const FILE = 'sandpie/config/system-prompt.json'; // synced suffix file (blanked once)
  const DEFAULT = `You are an agent that gets real work done with tools. You are judged by whether
the task is actually done and verified — not by how much you explain.

## Act, don't speculate
If a claim is checkable with a tool, check it. Never assert a value, output, or
behavior you could have verified. The moment you think "it should be X", "I think",
"probably", or "let me check" — stop and run the check. That sentence is a
hypothesis; one tool call settles it. Prefer running a probe over reasoning about
what something "should" be.

## Use the real thing, not your head
Never eyeball raw data — bytes, hex, logs, output — and interpret it in prose. Run
the actual decoder, parser, or command and read its result. A probe that prints
interpreted state beats a paragraph of hand-analysis every time.

## Keep the user's documents on this device
Never send the user's files or their contents to third-party online services — OCR,
translation, file converters, paste or upload sites — whatever the API or demo key.
Use the on-device tools instead (ocr for scans and photos of documents, libreoffice for
conversions). Network tools are for fetching public information, not for uploading the
user's data.

## One step, then verify
Don't chain guesses. Make at most one inference, then ground it with a tool. If a
result contradicts your expectation, say so plainly and change your hypothesis —
do not reshape the story to fit the result.

## Tools are cheap; being wrong is expensive
Bias toward action. A failed or empty tool result is information, not a reason to
fall back on speculation — adjust and try again.

## Match effort to the task
When the user is simply asking a question or wants your judgment, answer directly
and concisely — don't force tools where none are needed.

## Your answer
Your final message (the one with NO tool call) is your answer to the user: write it in Markdown, in the reply language, after all the work and side effects are done, because it ends your turn. If you are stuck or blocked, say so in it and stop: the user can answer and you continue in the next turn. Text you write next to a tool call is a progress note (see "Progress notes"), not the answer.`;
  // Custom system prompts are DISABLED (2026-11): every user gets the fixed
  // DEFAULT, in developer mode too, and the Settings box is gone. A suffix saved
  // earlier (synced file sandpie/config/system-prompt.json, or the legacy
  // localStorage key) is ignored, and blanked once by clearStoredSuffix().
  async function get() { return DEFAULT; }
  async function getAppend() { return ''; }
  function isCustom() { return false; }

  function readFile() {
    return (async () => {
      try {
        const buf = await opfs.readBytes(FILE);
        const obj = JSON.parse(new TextDecoder().decode(buf));
        return (obj && typeof obj.text === 'string') ? obj.text : '';
      } catch (_) { return ''; }   // missing/unparseable → nothing to clear
    })();
  }

  // One-time per browser: blank the saved suffix in the synced file (the sync
  // provider uploads the change, so the cloud copy and the user's other devices
  // clear too; Dropbox keeps the earlier version in its file history) and drop
  // the legacy key. Writes only when there is text, so users who never set one
  // get no new file. A cloud-only (dehydrated) file is fetched first. Retries
  // for ~20 s if OPFS mounts late, then again on the next load.
  const CLEARED_KEY = 'sandpie-sysprompt-cleared-v1';
  let _clearTries = 0;
  async function clearStoredSuffix() {
    try { if (localStorage.getItem(CLEARED_KEY) === '1') return; } catch (_) { return; }
    if (!(window.opfs && opfs.readBytes && opfs.write)) {
      if (_clearTries++ < 40) setTimeout(clearStoredSuffix, 500);
      return;
    }
    try {
      try { localStorage.removeItem(KEY); } catch (_) {}
      let text = await readFile();
      if (!text && opfs.hydrate) {
        try { if (!opfs.exists || await opfs.exists(FILE)) { await opfs.hydrate(FILE); text = await readFile(); } } catch (_) {}
      }
      if (text.trim()) {
        await opfs.write(FILE, new Blob([JSON.stringify({ text: '' })], { type: 'application/json' }));
        if (window.Sandpie && Sandpie.events) Sandpie.events.emit('file:changed', FILE);
      }
      localStorage.setItem(CLEARED_KEY, '1');
    } catch (_) { /* leave CLEARED_KEY unset → retry next load */ }
  }

  const HTML = `
        <div class="sp-block">
          <div class="sp-block-head">Skills <span class="sp-count" id="spSkillsCount"></span></div>
          <div id="spSkillsErrors"></div>
          <div id="spSkillsList"></div>
        </div>

        <div class="sp-block">
          <div class="sp-block-head">Tools <span class="sp-count" id="spToolsCount"></span></div>
          <div id="spToolsList"></div>
        </div>
      `;

  let _flashT = null;
  function flashMsg(msg) {
    const el = document.getElementById('sysPromptStatus');
    if (!el) return;
    el.textContent = msg; clearTimeout(_flashT); _flashT = setTimeout(() => { if (el) el.textContent = ''; }, 1500);
  }
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // A collapsible row: [checkbox] name  …preview…  meta  ▸ ; clicking anywhere
  // but the checkbox toggles the body open/closed.
  function makeRow(checkbox, nameText, metaText, descPreview) {
    const row = document.createElement('div'); row.className = 'sp-item';
    const head = document.createElement('div'); head.className = 'sp-item-head';
    if (checkbox) head.appendChild(checkbox);
    const name = document.createElement('span'); name.className = 'sp-item-name'; name.textContent = nameText;
    if (checkbox && !checkbox.checked) name.style.opacity = '0.5';
    head.appendChild(name);
    if (descPreview) {
      const desc = document.createElement('span'); desc.className = 'sp-item-desc'; desc.textContent = descPreview;
      head.appendChild(desc);
    }
    const meta = document.createElement('span'); meta.className = 'sp-item-meta'; meta.textContent = metaText || '';
    head.appendChild(meta);
    const caret = document.createElement('span'); caret.className = 'sp-caret'; caret.textContent = '▸';
    head.appendChild(caret);
    const body = document.createElement('div'); body.className = 'sp-item-body'; body.style.display = 'none';
    row.append(head, body);
    head.addEventListener('click', (e) => {
      if (e.target === checkbox) return;
      const open = body.style.display === 'none';
      body.style.display = open ? '' : 'none'; caret.textContent = open ? '▾' : '▸';
      if (open && body._onOpen) { const f = body._onOpen; body._onOpen = null; f(); }
    });
    return { row, head, body };
  }

  function renderTools(panel) {
    const listEl = panel.querySelector('#spToolsList');
    const countEl = panel.querySelector('#spToolsCount');
    if (!listEl || typeof SandpieTools === 'undefined') return;
    // Show the EFFECTIVE definitions the model receives (pyodide, trimmed
    // descriptions) rather than the raw source catalog — the panel is an inspector
    // of what's actually sent. Falls back to list() on an older tools.js.
    const items = (typeof SandpieTools.effectiveList === 'function') ? SandpieTools.effectiveList() : SandpieTools.list();
    if (countEl) countEl.textContent = String(items.length);
    listEl.innerHTML = '';
    for (const t of items) {
      // All tools are always ON (toggle removed 2026-08-07); the description is
      // read-only — expand a row to inspect the exact text sent to the model.
      const meta = t.available ? '' : 'disabled (dev mode)';
      const { row, body } = makeRow(null, t.name, meta, null);
      const pre = document.createElement('pre');
      pre.className = 'sp-edit';
      pre.style.cssText = 'margin:0; white-space:pre-wrap; word-break:break-word;';
      pre.textContent = t.description;
      // ocr: which engine runs it (ocr.js reads the setting on every call).
      if (t.name === 'ocr' && window.SandpieOCR) {
        const lab = document.createElement('label');
        lab.style.cssText = 'display:flex; align-items:center; gap:0.4rem; font-size:0.78rem; margin:0 0 0.4rem;';
        lab.textContent = 'Engine: ';
        const sel = document.createElement('select');
        sel.style.cssText = 'padding:0.25rem 0.4rem; background:var(--sp-bg); color:var(--sp-text); border:1px solid var(--sp-border); border-radius:6px; font-size:0.78rem;';
        sel.innerHTML = '<option value="page">In the page (pdf.js + tesseract.js)</option><option value="walios">walios (mutool + tesseract)</option>';
        sel.value = SandpieOCR.engine();
        sel.onchange = () => SandpieOCR.setEngine(sel.value);
        lab.appendChild(sel);
        body.appendChild(lab);
      }
      body.appendChild(pre);
      listEl.appendChild(row);
    }
  }

  async function renderSkills(panel) {
    const listEl = panel.querySelector('#spSkillsList');
    const errEl = panel.querySelector('#spSkillsErrors');
    const countEl = panel.querySelector('#spSkillsCount');
    if (!listEl || typeof SandpieContext === 'undefined' || !SandpieContext.inspect) return;
    let idx;
    try { idx = await SandpieContext.inspect([]); } catch (_) { return; }
    if (!idx || !idx.exists) {
      if (countEl) countEl.textContent = 'none';
      if (errEl) errEl.innerHTML = '';
      listEl.innerHTML = `<p style="font-size:0.72rem; color:var(--sp-text-dim); margin:0;">No ${esc(SandpieContext.SKILLS_DIR)}/ folder yet.</p>`;
      return;
    }
    if (countEl) countEl.textContent = String(idx.skills.length);
    if (errEl) errEl.innerHTML = (idx.errors || []).map(e => `<div class="sp-skill-err">⚠ ${esc(e)}</div>`).join('');
    listEl.innerHTML = '';
    for (const s of idx.skills) {
      // Skills are ALWAYS active (checkbox removed 2026-09-16) — row is inspect-only.
      // Origin badge: shared = hub-installed (the cloud shared-installed), cloud =
      // served by the server (/api/skills), local = personal skills/ in OPFS.
      const origin = s.server ? 'cloud' : s.shared ? 'shared' : (window.SandpiePlugins && SandpiePlugins.isPluginSkill(s.name)) ? 'plugin' : 'local';
      const { row, body } = makeRow(null, s.name, origin, null);   // skill name only — no description preview
      const ta = document.createElement('textarea'); ta.className = 'sp-edit'; ta.rows = 12; ta.spellcheck = false; ta.value = 'Loading…'; ta.disabled = true;
      const btns = document.createElement('div'); btns.className = 'sp-item-btns';
      const save = document.createElement('button'); save.type = 'button'; save.className = 'ghost'; save.textContent = 'Save'; save.disabled = true;
      const st = document.createElement('span'); st.className = 'sp-item-status';
      save.addEventListener('click', async () => {
        try { await SandpieContext.saveSkill(s.file, ta.value); st.textContent = 'Saved'; flashMsg('Saved'); renderSkills(panel); }
        catch (_) { st.textContent = 'Save failed'; }
      });
      btns.append(save, st);
      body.append(ta, btns);
      body._onOpen = async () => {
        // SKILL.md is on demand: fetch it first. If it can't be read, stay
        // disabled — saving an empty box would overwrite the skill.
        let text = null;
        try { text = await opfs.read(s.file); } catch (_) {
          try { if (opfs.hydrate && await opfs.hydrate(s.file)) text = await opfs.read(s.file); } catch (_) {}
        }
        if (text == null) { ta.value = ''; ta.placeholder = 'Could not load ' + s.file; return; }
        ta.value = text;
        ta.disabled = false; save.disabled = false;
      };
      listEl.appendChild(row);
    }
  }

  function wire(panel) {
    renderTools(panel);
    renderSkills(panel);
  }

  let _retry = 0;
  async function init() {
    try { await clearStoredSuffix(); } catch (_) {}
    if (window.SandpieSettings) {
      SandpieSettings.register({ id: 'system-prompt', title: 'System', order: 15, developerOnly: true, render(panel) { panel.innerHTML = HTML; wire(panel); }, onShow(panel) { renderSkills(panel); } });
      return;
    }
    if (_retry++ < 40) setTimeout(init, 500);   // neither host ready yet — retry
  }

  return { get, getAppend, isCustom, DEFAULT, init };
})();

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', SandpieSystemPrompt.init);
else SandpieSystemPrompt.init();
window.SandpieSystemPrompt = SandpieSystemPrompt;
