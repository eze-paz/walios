// file-viewer.js — THE file viewer. One side pane, no modal.
//
//   office (docx/xlsx/csv/ods/pptx/odt/rtf/…) → our LibreOffice WASM (convert/lo) PDF render, or ✎ Edit live
//   pdf                                        → inline <iframe> (blob URL)
//   images / audio / video                     → inline element (blob URL)
//   html/htm/svg                               → rendered preview (+ source toggle)
//   text (txt/md/py/json/js/no-ext/…)          → editable plain-text pane; Save → OPFS
//                                                (md also gets a rendered preview toggle)
//   true binary                                → info row + download
//
// The pane mirrors the app's side-viewer conventions (.file-viewer.side inside
// #messagesSide, viewer-mode/viewer-side-open classes, .fv-panel[data-blob-url]
// for closeFile's blob revocation) so opfs.closeFile() remains the single
// teardown path. On mobile (no side column) the same pane goes fullscreen-fixed.
(function () {
  'use strict';

  const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);
  const MEDIA_EXTS = new Set(['mp4', 'webm', 'mp3', 'wav', 'ogg', 'm4a', 'mov']);
  const OFFICE_EXTS = new Set(['docx', 'doc', 'odt', 'rtf', 'xlsx', 'xls', 'ods', 'csv', 'pptx', 'ppt', 'odp', 'odg']);
  const TEXT_EDIT_CAP = 4 * 1024 * 1024;   // above this a text file offers download, not an editor

  // Auto-reload state (Rendered mode only): which file is open, whether the HTML
  // viewer is currently in Rendered mode, and its iframe. Editor/Text modes hold
  // unsaved edits and must never be clobbered by a reload.
  let _openKey = null;
  let _renderedMode = false;
  let _renderedFrame = null;

  const loading = (msg) => `<div style="color:var(--sp-text-dim);padding:2rem;text-align:center;">${msg}</div>`;

  /* ════════════════════ pane host (the ONLY chrome) ═════════════════════ */

  function buildPane(fullKey) {
    const pane = document.createElement('div');
    pane.className = 'file-viewer side fv-panel';
    pane.setAttribute('data-chrome', '');
    pane.style.cssText = 'display:flex;flex-direction:column;height:100%;';
    // Match the show_artifact header: panel bar, monospace label, round icon buttons.
    const header = document.createElement('div');
    header.className = 'fv-header artifact-header';
    header.style.cssText = 'display:flex;align-items:center;gap:5px;padding:2px 8px;flex:none;width:100%;box-sizing:border-box;font:11px monospace;color:var(--sp-text-dim);background:var(--sp-panel);border-bottom:1px solid var(--sp-border);';
    const title = document.createElement('span');
    var _fname = fullKey.split('/').pop(); title.textContent = _fname;
    title.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'artifact-icon-btn';
    closeBtn.textContent = '✕';
    closeBtn.title = T('Close');
    closeBtn.onclick = () => { if (pane.dataset.unsaved && !confirm(T('Close without saving your changes?'))) return; opfs.closeFile(); };
    header.append(title, closeBtn);
    const body = document.createElement('div');
    body.style.cssText = 'flex:1;width:100%;min-height:0;overflow:auto;position:relative;';
    pane.append(header, body);

    const host = document.getElementById('messagesSide');
    if (host && !opfs._isMobile()) {
      host.appendChild(pane);
      host.classList.add('viewer-mode');
      document.body.classList.add('viewer-side-open');
    } else {
      // mobile / no side column: same pane, fixed fullscreen. Still .file-viewer,
      // so opfs.closeFile() tears it down identically.
      pane.classList.remove('side');
      // Android app / iOS draw under the status + nav bars (viewport-fit=cover): keep the
      // header and content inside the safe area or the ✕ sits under the notification strip.
      pane.style.cssText += 'position:fixed;inset:0;z-index:1000;background:var(--sp-bg,#0d1117);box-sizing:border-box;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);';
      document.body.appendChild(pane);
    }
    return { pane, header, title, body };
  }

  function fill(body, el) { body.innerHTML = ''; body.appendChild(el); return el; }

  // Add a button to a pane's header (before the ✕ close button = header's last child).
  // The viewer is outside the UI-language sweep (its content is the file), so its own
  // buttons translate here (languages.js).
  const T = (s) => (window.SandpieLanguage && SandpieLanguage.t) ? SandpieLanguage.t(s) : s;
  function addHeaderButton(header, label, title, onClick) {
    label = T(label); title = T(title);
    const b = document.createElement('button');
    // single glyph/emoji → round artifact-icon-btn; a text label (Save/Source) → pill
    b.className = String(label).length <= 2 ? 'artifact-icon-btn' : 'fv-hbtn-text';
    b.textContent = label; b.title = title;
    b.onclick = onClick;
    header.insertBefore(b, header.lastChild);
    return b;
  }

  function blobUrlFor(pane, file, type) {
    const url = URL.createObjectURL(type ? new Blob([file], { type }) : file);
    pane.dataset.blobUrl = url;   // opfs.closeFile revokes .fv-panel[data-blob-url]
    return url;
  }

  // THE single open-in-new-tab path: whatever the platform, the file ends up in
  // the USER'S BROWSER — never a new app window, never the app's own WebView.
  //   Android (Capacitor): SandpieAndroid.openInBrowser — ACTION_VIEW with the
  //     https URL. The manifest declares no https intent-filter, so the app can
  //     never resolve it to itself; the preferred browser wins. window.open here
  //     must NOT be used: Capacitor has no onCreateWindow, so it navigates the
  //     app's WebView in place (and fails outright for blob:).
  //   Desktop (Electron): window.open of the /app?sp_open= bootstrap, which
  //     desktop/main.js setWindowOpenHandler routes to shell.openExternal — the
  //     default browser cold-starts, hydrates the file and returns to its
  //     /files/ URL. A bare window.open would open a second Electron window.
  //   Plain browser: window.open of the real URL — a new tab IS a browser tab.
  async function openInBrowserTab(url) {
    const cap = window.Capacitor;
    if (cap && cap.isNativePlatform && cap.isNativePlatform()) {
      const p = cap.Plugins && cap.Plugins.SandpieAndroid;
      if (p && p.openInBrowser) {
        // filesUrl/locatedUrl return RELATIVE urls (/files/... /located/...): fine
        // for window.open, useless for ACTION_VIEW. Resolve against this page first
        // (the WebView origin is https, so abs is https) or the native https check
        // rejects every open with E_URL.
        let abs = String(url);
        try { abs = new URL(abs, location.href).href; } catch (_) {}
        if (!/^https:/i.test(abs)) {
          if (window.Sandpie && Sandpie.addMsg) Sandpie.addMsg('err', 'This file cannot be opened in the browser (no https url).');
          return;
        }
        try { await p.openInBrowser({ url: abs }); return; }
        catch (e) { if (window.Sandpie && Sandpie.addMsg) Sandpie.addMsg('err', 'Could not open in the browser: ' + ((e && e.message) || e)); return; }
      }
      // Old APK (no openInBrowser yet): refuse rather than navigate the app's
      // own WebView onto the file, which would replace the running app.
      if (window.Sandpie && Sandpie.addMsg) Sandpie.addMsg('err', 'Update the sandpie app to open files in your browser.');
      return;
    }
    if (window.sandpieDesktop) {
      let u = null; try { u = new URL(url, location.href); } catch (_) {}
      if (u && u.origin === location.origin && u.pathname.indexOf('/files/') === 0) {
        const boot = new URL('/app', location.origin);
        boot.searchParams.set('sp_open', u.pathname + u.search + u.hash);
        window.open(boot.href, '_blank');
        return;
      }
    }
    window.open(url, '_blank');
  }

  // ↗ open-in-new-tab + ⬇ download, like the show_artifact buttons. getBlob()
  // returns the content to serve (a Blob/File; may be async) so it can reflect
  // live edits, and getName() the download filename.
  //   ↗ goes through openInBrowserTab: the file's real /files/ URL (sw.js serves
  // it out of OPFS) — a clean, reloadable, copy-pasteable address. A blob: URL
  // cannot exist outside this origin, so it can never reach the browser: an
  // unsaved document is SAVED first via save() (the same write the Save button
  // does) and ↗ then opens the live content from its real URL. Only when no
  // real URL exists at all (no service worker, unpersistable bytes) does the
  // blob stay the last resort inside this same browser.
  function addOpenDownload(header, getBlob, getName, fullKey, hasUnsaved, save) {
    addHeaderButton(header, '↗', 'Open in new tab', async () => {
      if (hasUnsaved && hasUnsaved() && save) { try { await save(); } catch (_) {} }
      if (fullKey && opfs.filesUrlReady() && !(hasUnsaved && hasUnsaved())) {
        const url = opfs.located.is(fullKey) ? opfs.locatedUrl(fullKey) : filesUrl(fullKey);
        if (url) { openInBrowserTab(url); return; }
      }
      // Same single path even for the last-resort blob: openInBrowserTab refuses
      // non-https urls on Android instead of navigating the app WebView, and on
      // desktop/browser window.open of the blob still previews it in place.
      const b = await getBlob(); openInBrowserTab(URL.createObjectURL(b));
    });
    addHeaderButton(header, '⬇', 'Download', async () => {
      const b = await getBlob(); const url = URL.createObjectURL(b);
      const a = document.createElement('a'); a.href = url; a.download = getName(); a.style.display = 'none';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    });
  }

  // Encode each path segment for a /files/ URL; sw.js decodeURIComponent-s them back.
  const filesUrl = (fullKey) => opfs.filesUrl(fullKey);

  /* ════════════════════ text viewer/editor ══════════════════════════════ */

  function openText(fullKey, name, ext, text, header, body) {
    const isMd = ext === 'md' || ext === 'markdown';
    let mode = isMd ? 'preview' : 'edit';   // md defaults to rendered; others to source
    let ta = null, dirty = false;

    const setTitle = (dirtyNow) => { const t = header.querySelector('span'); if (t) t.textContent = (dirtyNow ? '• ' : '') + fullKey.split('/').pop(); };

    const readOnly = _external;   // a kept version / PC file: look, don't edit
    const saveBtn = addHeaderButton(header, 'Save', 'Save to OPFS (Ctrl+S)', async () => {
      if (!ta || readOnly) return;
      saveBtn.textContent = 'Saving…'; saveBtn.disabled = true;
      try { await opfs.write(fullKey, ta.value); text = ta.value; dirty = false; setTitle(false); if (window.SandpieActivity) SandpieActivity.fire('file_edit', 'edit', fullKey); saveBtn.textContent = 'Saved ✓'; }
      catch (e) { saveBtn.textContent = 'Save failed'; console.error(e); }
      finally { setTimeout(() => { saveBtn.textContent = 'Save'; saveBtn.disabled = false; }, 1200); }
    });
    const modeBtn = isMd ? addHeaderButton(header, 'Source', 'Toggle rendered / source', () => {
      mode = mode === 'preview' ? 'edit' : 'preview';
      modeBtn.textContent = T(mode === 'preview' ? 'Source' : 'Preview');
      render();
    }) : null;

    function render() {
      const showEdit = mode === 'edit';
      saveBtn.style.display = showEdit && !readOnly ? '' : 'none';
      if (showEdit) {
        ta = document.createElement('textarea');
        ta.value = (dirty && ta) ? ta.value : text;
        ta.spellcheck = false;
        ta.readOnly = readOnly;
        ta.style.cssText = 'display:block;width:100%;height:100%;box-sizing:border-box;border:0;outline:none;resize:none;padding:12px 14px;'
          + 'font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--sp-bg,#0d1117);color:var(--sp-text,#e6edf3);';
        ta.addEventListener('input', () => { dirty = true; setTitle(true); });
        ta.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveBtn.click(); } });
        fill(body, ta);
        ta.focus();
      } else {
        ta = null;
        const div = document.createElement('div');
        div.className = 'md-body';
        div.style.cssText = 'padding:14px 18px;max-width:820px;margin:0 auto;color:var(--sp-text,#e6edf3);line-height:1.6;';
        // For memory files, turn [[name]] into clickable links to the sibling memory
        // (rendered as a #mem: fragment href, which survives DOMPurify, then intercepted).
        const isMem = /(^|\/)sandpie\/memory\/[^/]+\.md$/.test(fullKey);
        let src = text;
        if (isMem) src = text
          .replace(/^﻿?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/, '')          // hide frontmatter in the rendered read (Source mode still shows it)
          .replace(/\[\[([A-Za-z0-9][A-Za-z0-9_-]*)\]\]/g, (_m, n) => `[${n}](#mem:${n})`);
        // YAML frontmatter (skills, routines): Markdown would read the opening "---" as a
        // rule and the key lines plus the closing "---" as one giant setext heading. Show
        // it as a small key/value table above the document instead.
        let fm = null;
        const fmM = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(src);
        if (fmM) {
          fm = fmM[1].split(/\r?\n/).map((l) => /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]);
          src = src.slice(fmM[0].length);
        }
        // marked + DOMPurify are loaded blocking in the page head (same as chat rendering).
        try { div.innerHTML = window.DOMPurify.sanitize(window.marked.parse(src)); }
        catch (_) { const pre = document.createElement('pre'); pre.textContent = text; pre.style.whiteSpace = 'pre-wrap'; div.appendChild(pre); }
        if (fm && fm.length) {
          const tbl = document.createElement('table');
          tbl.className = 'md-fm';
          for (const [k, v] of fm) {
            const tr = tbl.insertRow();
            tr.insertCell().textContent = k;
            tr.insertCell().textContent = v;
          }
          div.prepend(tbl);
        }
        if (isMem) div.addEventListener('click', (e) => {
          const a = e.target.closest('a[href^="#mem:"]'); if (!a) return;
          e.preventDefault();
          const n = a.getAttribute('href').slice(5);
          if (n) open('sandpie/memory/' + n + '.md', n + '.md');
        });
        fill(body, div);
      }
    }
    render();
  }

  /* ════════════════════ HTML — 3 view modes ════════════════════════════ */
  // Page (WYSIWYG page-document editor) · Text (raw HTML source) · Rendered
  // (read-only preview). Mode buttons live in the pane header; switching carries
  // the latest (unsaved) content across modes so nothing is lost.
  function openHtmlModes(fullKey, name, initialHtml, header, body) {
    let html = initialHtml;
    let savedHtml = initialHtml;   // last content written to OPFS — ↗ can use /files/ while it matches
    let active = null;       // { getHTML?, destroy? } of the current mode, if any
    let textSave = null;     // Text-mode Save button (removed on mode change)
    // ⌖ element-pick state (Rendered mode): armed?, pending arm, live iframe, teardown fn
    let pickOn = false, pendingPick = false, curFrame = null, pickArm = null;
    // Not in OPFS (a PC / Dropbox folder's file, a kept version): fullKey is just the name, so
    // /files/ has nothing to serve (the iframe got a blocked 404) and a save would write a stray
    // copy at the workspace root. Render the bytes from a blob URL and keep it read-only.
    const external = _external;
    const located = _located;
    let blobUrl = null;

    // latest content, capturing unsaved edits from the active mode (for the
    // dropdown carry-over AND the ↗/⬇ buttons).
    const currentHtml = () => { if (active && active.getHTML) { try { html = active.getHTML(); } catch (_) {} } return html; };

    const teardown = () => {
      disarmPick();
      currentHtml();
      if (active && active.destroy) { try { active.destroy(); } catch (_) {} }
      active = null;
      if (textSave) { textSave.remove(); textSave = null; }
      if (blobUrl) { URL.revokeObjectURL(blobUrl); blobUrl = null; }
      body.innerHTML = ''; body.style.padding = '';
    };

    function showPage() {
      teardown(); _renderedMode = false; _renderedFrame = null; modeSel.value = 'page'; body.style.padding = '0';
      if (window.SandpieHtmlEditor) {
        active = SandpieHtmlEditor.mount(body, { html, onSave: (out) => { html = out; if (external) return Promise.reject(new Error('read-only: this file is not in the browser folder')); savedHtml = out; if (window.SandpieActivity) SandpieActivity.fire('file_edit', 'edit', fullKey); return opfs.write(fullKey, out); } });
      } else {
        body.innerHTML = loading('Editor module not loaded.');
      }
    }

    function showText() {
      teardown(); _renderedMode = false; _renderedFrame = null; modeSel.value = 'text';
      const ta = document.createElement('textarea');
      ta.value = html; ta.spellcheck = false;
      ta.style.cssText = 'display:block;width:100%;height:100%;box-sizing:border-box;border:0;outline:none;resize:none;padding:12px 14px;'
        + 'font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--sp-bg,#0d1117);color:var(--sp-text,#e6edf3);';
      const save = async () => {
        textSave.textContent = 'Saving…'; textSave.disabled = true;
        try { html = ta.value; await opfs.write(fullKey, html); savedHtml = html; if (window.SandpieActivity) SandpieActivity.fire('file_edit', 'edit', fullKey); textSave.textContent = 'Saved ✓'; }
        catch (e) { textSave.textContent = 'Save failed'; console.error(e); }
        finally { setTimeout(() => { textSave.textContent = 'Save'; textSave.disabled = false; }, 1200); }
      };
      ta.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); html = ta.value; if (!external) save(); } });
      ta.addEventListener('input', () => { html = ta.value; });
      if (external) ta.readOnly = true;
      else textSave = addHeaderButton(header, 'Save', 'Save to OPFS (Ctrl+S)', save);
      body.appendChild(ta);
    }

    function showRendered() {
      teardown(); _renderedFrame = null; _renderedMode = true; modeSel.value = 'rendered';
      const iframe = document.createElement('iframe');
      // Load the file through the service worker at its real /files/ URL — NOT
      // srcdoc. This gives the doc a REAL same-origin, so it reliably shares the
      // app's OPFS: navigator.storage.getDirectory() sees the same files (a
      // sandboxed/srcdoc opaque origin does NOT, per spec), and its fetch / XHR /
      // resource loads resolve against its own /files/<dir>/ URL → sibling files,
      // all served by sw.js. Full OPFS access.
      //   Tradeoffs: renders the SAVED file (unsaved Text/Editor edits show after a
      //   Save), and the doc runs same-origin (app-level access) — fine for the
      //   user's own files, which is what this viewer opens.
      // A PC / Dropbox folder's page: its /located/ URL, so relative links (a PDF, images,
      // CSS next to it) resolve; a blob: URL is the fallback (no SW, or a kept version).
      const locUrl = external && located && opfs.locatedUrl ? opfs.locatedUrl(located) : null;
      if (locUrl) iframe.src = locUrl;
      else if (external) { blobUrl = URL.createObjectURL(new Blob([html], { type: 'text/html' })); iframe.src = blobUrl; }
      else iframe.src = filesUrl(fullKey);
      iframe.style.cssText = 'width:100%;height:100%;border:0;display:block;background:#fff;';
      body.appendChild(iframe);
      _renderedFrame = iframe;   // auto-reload target
      curFrame = iframe;
      // re-arm the pick (or a pending arm) after every (re)load — the doc is replaced
      iframe.addEventListener('load', () => { if (pickOn || pendingPick) { pendingPick = false; armPick(iframe); } });
    }

    // single view-mode dropdown (Page / Text / Rendered) in the header
    const modeSel = document.createElement('select');
    modeSel.title = 'View mode';
    modeSel.style.cssText = 'font:10px monospace;height:20px;padding:0 4px;flex:none;background:var(--sp-surface);color:var(--sp-text-dim);border:1px solid var(--sp-border);border-radius:10px;cursor:pointer;';
    [['Editor', 'page'], ['Text', 'text'], ['Rendered', 'rendered']].forEach(([l, v]) => { const o = document.createElement('option'); o.textContent = l; o.value = v; modeSel.appendChild(o); });
    modeSel.onchange = () => ({ page: showPage, text: showText, rendered: showRendered }[modeSel.value] || showPage)();
    header.insertBefore(modeSel, header.firstElementChild.nextElementSibling);   // right after the title, not sandwiched among the icons
    // ↗ / ⬇ serving the LIVE document (reflects unsaved edits in any mode). ↗ gets
    // the clean /files/ URL: unsaved edits are written to OPFS first (saveLive —
    // the same write the editors' own Save does), because only a real /files/
    // URL can open in the user's browser.
    const saveLive = async () => {
      if (external) throw new Error('read-only: this file is not in the browser folder');
      const out = currentHtml();
      await opfs.write(fullKey, out);
      savedHtml = out;
      if (window.SandpieActivity) SandpieActivity.fire('file_edit', 'edit', fullKey);
    };
    addOpenDownload(header, () => new Blob([currentHtml()], { type: 'text/html' }), () => name,
      located || (!external ? fullKey : null), () => currentHtml() !== savedHtml, saveLive);

    /* ⌖ pick — hover-highlight an element in the Rendered preview and click to
       copy its outerHTML (DevTools "Copy element" without opening DevTools).
       Stays armed so several elements can be grabbed; exit: ⌖ again or Esc. */
    const pickBtn = addHeaderButton(header, '⌖', 'Pick element — click in the preview to copy its HTML and attach it as an image (Esc to exit)', () => {
      if (pickOn) { disarmPick(); return; }
      if (modeSel.value !== 'rendered') { modeSel.value = 'rendered'; showRendered(); pendingPick = true; return; }
      if (curFrame && curFrame.contentDocument && curFrame.contentDocument.body) armPick(curFrame);
      else pendingPick = true;
    });

    function armPick(frame) {
      disarmPick();
      const doc = frame && frame.contentDocument;
      if (!doc || !doc.body) { pendingPick = true; return; }
      // The iframe doc is a foreign document: theme vars don't resolve there, so
      // take the resolved accent color from the app root and inject the literal.
      const accent = (getComputedStyle(document.documentElement).getPropertyValue('--sp-accent') || '').trim() || '#9be7c4';
      // Pick-mode doc mods: force the crosshair EVERYWHERE (element rules like
      // button { cursor: pointer } were winning over the body-level crosshair) and
      // neutralize :hover rules so hidden-on-hover content does not jump out.
      const pickStyle = doc.createElement('style');
      pickStyle.textContent = '*, *::before, *::after { cursor: crosshair !important; user-select: none !important; }';
      (doc.head || doc.documentElement).appendChild(pickStyle);
      const hoverSaved = [];
      try {
        const walk = (list) => {
          for (const r of list) {
            try {
              if (r.selectorText && r.selectorText.indexOf(':hover') !== -1) {
                hoverSaved.push([r, r.selectorText]);
                r.selectorText = r.selectorText.replace(/[^,]*:hover[^,]*/g, '.sp-pick-none');
              }
              if (r.cssRules && r.cssRules.length) walk(r.cssRules);
            } catch (_) {}
          }
        };
        for (const sheet of doc.styleSheets) { try { walk(sheet.cssRules); } catch (_) {} }
      } catch (_) {}
      let last = null, saved = null;
      const clearHl = () => { if (last && saved) { last.style.outline = saved[0]; last.style.outlineOffset = saved[1]; } last = null; saved = null; };
      const onMove = (e) => {
        const t = e.target;
        if (!(t && t.nodeType === 1) || t === doc.documentElement || t === doc.body) { clearHl(); return; }
        if (t !== last) { clearHl(); last = t; saved = [t.style.outline, t.style.outlineOffset]; t.style.outline = '2px solid ' + accent; t.style.outlineOffset = '-2px'; }
      };
      const onLeave = () => clearHl();
      // Rasterize ONE element to a JPEG data URL by REUSING the proven
      // SandpieScreenshot pipeline: the live document is serialized (XMLSerializer,
      // entity-safe) to a temp file NEXT TO the source artifact (so relative URLs
      // still resolve, after being rewritten to absolute anyway), captured with the
      // battle-tested capture engine used for whole artifacts, and the full-page
      // result is cropped on a canvas to the element's box. Hand-rolling the SVG
      // data URL here (previous attempts) kept failing on browser quirks the
      // engine already solved.
      async function elementToDataUrl(t) {
        const doc = frame.contentDocument;
        if (!doc || !doc.documentElement) throw new Error('no document to capture');
        if (typeof SandpieScreenshot === 'undefined' || !SandpieScreenshot.capture)
          throw new Error('screenshot engine not loaded');
        const root = doc.documentElement;
        const rr = root.getBoundingClientRect();
        const er = t.getBoundingClientRect();
        const clone = root.cloneNode(true);
        clone.querySelectorAll('script').forEach((s) => s.remove());
        clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
        // rewrite relative URLs to absolute so the temp file resolves the same resources
        clone.querySelectorAll('link[href], img[src], source[src], input[src], use[href]').forEach((el) => {
          const a = el.hasAttribute('href') ? 'href' : 'src';
          const v = el.getAttribute(a) || '';
          if (!v || /^(data:|https?:)/i.test(v)) return;
          try { el.setAttribute(a, new URL(v, doc.baseURI).href); } catch (_) {}
        });
        const html = '<!DOCTYPE html>' + new XMLSerializer().serializeToString(clone);
        const dir = fullKey ? fullKey.split('/').slice(0, -1).join('/') : '';
        const tmp = (dir ? dir + '/' : '') + '.pick-' + Date.now() + '.html';
        await opfs.write(tmp, html);
        let shot = null;
        try {
          shot = await SandpieScreenshot.capture(tmp, {
            width: Math.max(120, Math.round(rr.width)), full_page: true, exact_width: true, wait_ms: 400,
          });
        } finally {
          try { opfs.remove(tmp); } catch (_) {}
        }
        if (!shot || !shot.dataUrl) throw new Error('capture returned no image');
        const img = new Image();
        img.src = shot.dataUrl;
        if (img.decode) { try { await img.decode(); } catch (_) { await new Promise((res) => { img.onload = res; img.onerror = res; }); } }
        else await new Promise((res) => { img.onload = res; img.onerror = res; });
        if (!(img.naturalWidth > 0)) throw new Error('capture image did not decode');
        // Crop to the element: offsets relative to the document root, scaled from
        // CSS px to the capture's actual pixel density.
        const scale = img.naturalWidth / Math.max(1, rr.width);
        const sx = Math.max(0, Math.round((er.left - rr.left) * scale));
        const sy = Math.max(0, Math.round((er.top - rr.top) * scale));
        const sw = Math.max(1, Math.min(Math.round(er.width * scale), img.naturalWidth - sx));
        const sh = Math.max(1, Math.min(Math.round(er.height * scale), img.naturalHeight - sy));
        if (!sw || !sh) throw new Error('element has no visible box (display:none or zero size)');
        const out = document.createElement('canvas');
        out.width = sw; out.height = sh;
        out.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        return out.toDataURL('image/jpeg', 0.92);
      }

      // Copy + attach: the clipboard keeps the HTML (DevTools "Copy element"),
      // and the element is ALSO rendered to an image and attached to the MAIN
      // composer exactly like a pasted screenshot (the viewer overlays the side
      // pane, so the side composer's chip row is not visible while picking).
      async function attachPicked(t) {
        try {
          const dataUrl = await elementToDataUrl(t);
          const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (c) => c.charCodeAt(0));
          const fname = 'element-' + Date.now().toString(36) + '.jpg';
          const name = 'picked/' + fname;
          await opfs.write(name, bytes);
          opfs.notifyUpload(name);
          if (typeof SandpieImages !== 'undefined' && SandpieImages.setState) {
            SandpieImages.setState({ kind: 'image', opfsPath: name, name: fname, mime: 'image/jpeg',
              size: bytes.length, thumb: dataUrl, file: { name: fname, type: 'image/jpeg' },
              htmlCode: t.outerHTML }, 'main');
          } else {
            throw new Error('SandpieImages module not available');
          }
          if (opfs._toast) opfs._toast('\u2713 Element attached to the composer', 2500);
        } catch (err) {
          console.error('[file-viewer] pick attach failed', err);
          opfs._toast('Element copied, but the image snapshot failed: ' + ((err && err.message) || err), 6000);
        }
      }

      const onClick = (e) => {
        e.preventDefault(); e.stopPropagation();   // never navigate while picking
        const t = e.target;
        if (!(t && t.nodeType === 1) || t === doc.documentElement || t === doc.body) return;
        navigator.clipboard.writeText(t.outerHTML).then(async () => {
          pickBtn.textContent = '✓'; setTimeout(() => { if (pickOn) pickBtn.textContent = '⌖'; }, 1100);
          await attachPicked(t);
        }).catch((err) => {
          console.error('[file-viewer] pick copy failed', err);
          pickBtn.textContent = '✗'; setTimeout(() => { if (pickOn) pickBtn.textContent = '⌖'; }, 1100);
        });
      };
      const onKey = (e) => { if (e.key === 'Escape') disarmPick(); };
      const onWinKey = (e) => { if (e.key === 'Escape' && pickOn) disarmPick(); };
      doc.addEventListener('mousemove', onMove, true);
      doc.addEventListener('mouseleave', onLeave, true);
      doc.addEventListener('click', onClick, true);
      doc.addEventListener('keydown', onKey, true);
      document.addEventListener('keydown', onWinKey, true);
      const prevCursor = doc.body.style.cursor;
      doc.body.style.cursor = 'crosshair';
      pickOn = true;
      pickBtn.style.background = 'var(--sp-accent)'; pickBtn.style.color = 'var(--sp-bg)';
      pickBtn.title = 'Pick mode ON — click elements to copy their HTML + attach a snapshot (⌖ again or Esc to exit)';
      pickArm = () => {
        doc.removeEventListener('mousemove', onMove, true);
        doc.removeEventListener('mouseleave', onLeave, true);
        doc.removeEventListener('click', onClick, true);
        doc.removeEventListener('keydown', onKey, true);
        document.removeEventListener('keydown', onWinKey, true);
        doc.body.style.cursor = prevCursor;
        try { pickStyle.remove(); } catch (_) {}
        for (const [r, sel] of hoverSaved) { try { r.selectorText = sel; } catch (_) {} }
        clearHl();
        pickOn = false;
        pickBtn.style.background = ''; pickBtn.style.color = '';
        pickBtn.textContent = '⌖';
        pickBtn.title = 'Pick element — click in the preview to copy its HTML and attach it as an image (Esc to exit)';
      };
    }
    function disarmPick() { if (pickArm) { try { pickArm(); } catch (_) {} pickArm = null; } }

    showRendered();   // default (falls back to Editor/Text via the dropdown)
  }

  /* ════════════════════ the dispatcher ══════════════════════════════════ */

  // Content that is not in OPFS (e.g. a PC file): opts.file
  // is the Blob to show, read-only, under the given name — no OPFS lookup, no pin/share.
  let _external = false;
  let _located = null;      // a PC / Dropbox folder's file: its located path (opfs.located)
  async function open(fullKey, name, opts = {}) {
    name = name || String(fullKey).split('/').pop();
    _external = !!opts.file;
    _located = (opts.file && typeof opts.located === 'string') ? opts.located : null;
    // read (with dehydrated-cloud fault-in, same contract the old viewer had)
    let file = opts.file || null;
    const readLocal = async (key) => {
      const parts = key.split('/').filter(Boolean);
      const fname = parts.pop();
      const dir = await opfs.resolveDir(parts);
      return (await dir.getFileHandle(fname)).getFile();
    };
    // Legacy-path fallback: sandpie/artifacts/ was migrated OUT of the sandbox to
    // /artifacts (and the boot prune deletes anything recreated there), so stored
    // paths like sandpie/artifacts/x.html are dead. Try the stored path first,
    // then its sandpie/-prefix / un-prefixed variant (same candidates
    // resolveArtifactPath uses for artifact cards).
    const candidates = [fullKey];
    if (!fullKey.startsWith('sandpie/')) candidates.push('sandpie/' + fullKey);
    else candidates.push(fullKey.slice('sandpie/'.length));
    // Legacy-path fallback: sandpie/artifacts/ was migrated OUT to artifacts/
    // (one-time migration, retired 2026-09-18) and the boot prune deletes anything
    // recreated there.
    // Add the migrated location as a last candidate so stored paths under the
    // dead prefix still open. Literal stored path always stays FIRST (no
    // old/new name-collision surprises).
    for (const c of [...candidates]) {
      const m = c.replace(/^sandpie\//, '');
      if (m.startsWith('artifacts/') && !candidates.includes(m)) candidates.push(m);
    }
    let e0 = null;
    if (!file) for (const cand of candidates) {
      try { file = await readLocal(cand); fullKey = cand; break; } catch (e) { if (!e0) e0 = e; }
    }
    if (!file && !_external) {
      const sp = (window.Sandpie && Sandpie.syncProvider) ? Sandpie.syncProvider() : null;
      for (const cand of candidates) {
        let hydrated = false;
        if (sp && sp.hydrate) { try { hydrated = await sp.hydrate(cand); } catch (_) {} }
        if (hydrated) {
          try { file = await readLocal(cand); fullKey = cand; opfs.refreshFileList().catch(() => {}); break; } catch (_) {}
        }
      }
    }
    if (!file) {
      Sandpie.addMsg('err', `Could not open ${fullKey}: ${(e0 && e0.message) || 'not found'}`);
      // hydrate: why the on-demand fetch didn't produce the file (team packages only);
      // upMs: page age, to tell first-click-after-boot failures from steady-state ones.
      const hydrateWhy = (window.SandpieSharing && SandpieSharing.missWhy) ? candidates.map(c => SandpieSharing.missWhy(c)).find(Boolean) : null;
      if (window.SandpieActivity && SandpieActivity.openFailed) SandpieActivity.openFailed(fullKey, (e0 && e0.message) || 'not found', { from: opts.from || 'viewer', clicked: opts.clicked, tried: candidates.slice(0, 4), hydrate: hydrateWhy || undefined, upMs: Math.round(performance.now()) });
      return;
    }

    opfs.closeFile();                       // single viewer instance
    window._openFilePath = _external ? null : fullKey;
    if (window.SandpieActivity && !_external) SandpieActivity.fire('file_open', 'view', fullKey);
    _openKey = _external ? null : fullKey; _renderedMode = false; _renderedFrame = null;
    const ext = (name.split('.').pop() || '').toLowerCase();
    const { pane, header, body } = buildPane(fullKey);
    if (_external) {
      pane.classList.add('fv-external');
      if (opts.title) { const t = header.querySelector('span'); if (t) { t.textContent = opts.title; t.title = opts.title; } }
      // The caller's own actions (header buttons).
      for (const a of (Array.isArray(opts.actions) ? opts.actions : [])) addHeaderButton(header, a.label, a.title || a.label, () => a.run());
    }
    // ↗ / ⬇ for every file. HTML serves live content via openHtmlModes; all
    // other types serve the original file bytes.
    if (ext !== 'html' && ext !== 'htm') addOpenDownload(header, () => file, () => name, _external ? null : fullKey);

    /* office → ✎ Edit: the live LibreOffice editor (the user and the AI in the same document,
       modules/libreoffice.js SandpieLiveOffice); the agent's edit_document opens it with opts.edit.
       It is also what the viewers' "LibreOffice" choice shows: the page keeps one warm editor
       engine, where a PDF render ran a whole new LibreOffice for every file (~8 s each). */
    let startEdit = null, liveDoc = null;
    const liveKey = _located || fullKey;
    // back from the editor to another viewer: the file opens again (the editor lets go of it)
    const leaveEditor = () => {
      if (liveDoc && liveDoc.modified && !confirm(T('Leave the editor without saving your changes?'))) return false;
      opfs.openFile(liveKey, name);
      return true;
    };
    if (OFFICE_EXTS.has(ext) && window.SandpieLiveOffice && SandpieLiveOffice.available() && (!_external || _located)) {
      let editing = false;
      const editBtn = addHeaderButton(header, '✎ Edit', 'Edit here — you and the AI can change it at the same time', () => startEdit());
      // keepModes: opened from a viewer dropdown, which stays to switch back
      startEdit = async (keepModes) => {
        if (editing) return; editing = true;
        editBtn.remove();
        if (!keepModes) header.querySelectorAll('select').forEach((s) => s.remove());
        body.innerHTML = ''; body.style.padding = '0'; body.style.overflow = 'hidden';
        const titleEl = header.querySelector('span');
        const baseTitle = titleEl ? titleEl.textContent : name;
        const doc = liveDoc = SandpieLiveOffice.mount(body, { key: liveKey, name, bytes: await file.arrayBuffer() });
        const saveBtn = addHeaderButton(header, 'Save', 'Save (Ctrl+S)', async () => {
          saveBtn.disabled = true; saveBtn.textContent = T('Saving…');
          try { await doc.save(); saveBtn.textContent = T('Saved ✓'); }
          catch (e) { saveBtn.textContent = T('Save'); Sandpie.addMsg('err', 'Could not save ' + name + ': ' + ((e && e.message) || e)); }
          saveBtn.disabled = false;
        });
        doc.onModified = (m) => {
          if (titleEl) titleEl.textContent = baseTitle + (m ? ' •' : '');
          if (m) saveBtn.textContent = T('Save');
          if (m) pane.dataset.unsaved = '1'; else delete pane.dataset.unsaved;
        };
        doc.ready.then(() => {
          // fonts it could not find: a banner between the header and the editor; "use this
          // device's fonts" reopens it (a fresh engine picks them up)
          if (window.opfs && opfs._fontBanner) opfs._fontBanner(pane, doc.fonts, () => {
            if (doc.modified && !confirm(T('Reopen without saving your changes?'))) return;
            opfs.openFile(liveKey, name, { edit: true });
          }, body);
        }, (e) => { body.innerHTML = loading(T('Could not open the editor') + ': ' + ((e && e.message) || e)); });
      };
      if (opts.edit) { await startEdit(); return; }
    }

    /* office (docx / word / slides / ...) → the LibreOffice editor; a PDF render where it cannot run */
    if (OFFICE_EXTS.has(ext)) {
      if (startEdit) { await startEdit(); return; }
      body.innerHTML = loading('Rendering document…');
      if (await opfs._renderOfficePdf(file, ext, name, body, pane)) return;
      body.innerHTML = loading('Could not render this document.');
      return;
    }

    /* pdf → inline iframe */
    if (ext === 'pdf' && /\bElectron\//.test(navigator.userAgent)) {
      // desktop app: Electron's PDF viewer is blank in a cross-origin-isolated page → pdf.js
      const iframe = document.createElement('iframe');
      iframe.src = '/modules/pdf-view.html?src=' + encodeURIComponent(blobUrlFor(pane, file, 'application/pdf')) + '&name=' + encodeURIComponent(name);
      iframe.style.cssText = 'width:100%;height:100%;border:0;display:block;';
      fill(body, iframe);
      return;
    }
    if (ext === 'pdf') {
      const iframe = document.createElement('iframe');
      iframe.src = blobUrlFor(pane, file, 'application/pdf');
      iframe.style.cssText = 'width:100%;height:100%;border:0;display:block;';
      fill(body, iframe);
      return;
    }

    /* images */
    if (IMAGE_EXTS.has(ext)) {
      const img = document.createElement('img');
      img.src = blobUrlFor(pane, file);
      img.style.cssText = 'max-width:100%;max-height:100%;display:block;margin:0 auto;';
      fill(body, img);
      return;
    }

    /* audio / video */
    if (MEDIA_EXTS.has(ext)) {
      const isAudio = ['mp3', 'wav', 'ogg', 'm4a'].includes(ext);
      const el = document.createElement(isAudio ? 'audio' : 'video');
      el.controls = true;
      el.src = blobUrlFor(pane, file);
      el.style.cssText = 'width:100%;' + (isAudio ? 'margin-top:2rem;' : 'height:100%;');
      fill(body, el);
      return;
    }

    /* html → 3 view modes: Page (editor) · Text (raw source) · Rendered (preview) */
    if (ext === 'html' || ext === 'htm') {
      const html0 = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(await file.arrayBuffer()));
      openHtmlModes(fullKey, name, html0, header, body);
      return;
    }
    if (ext === 'svg') {
      const iframe = document.createElement('iframe');
      iframe.sandbox = 'allow-same-origin';
      iframe.src = blobUrlFor(pane, file, 'image/svg+xml');
      iframe.style.cssText = 'width:100%;height:100%;border:0;display:block;background:#fff;';
      fill(body, iframe);
      return;
    }

    /* default: text → editable pane; binary → download row */
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text = null;
    if (bytes.length <= TEXT_EDIT_CAP) {
      const probe = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      const sample = probe.slice(0, 4096);
      let bad = 0;
      for (let i = 0; i < sample.length; i++) { const ch = sample.charCodeAt(i); if (ch === 0xFFFD || ch === 0) bad++; }
      if (!sample.length || bad / Math.max(sample.length, 1) < 0.05) text = probe;
    }
    if (text !== null) { openText(fullKey, name, ext, text, header, body); return; }

    const row = document.createElement('div');
    row.style.cssText = 'padding:2rem;text-align:center;color:var(--sp-text-dim);';
    const kb = (bytes.length / 1024).toFixed(1);
    row.innerHTML = `<p style="margin-bottom:1rem;">${name} — ${kb} KB (binary)</p>`;
    const a = document.createElement('a');
    a.textContent = '⬇ Download';
    a.className = 'ghost';
    a.style.cssText = 'padding:0.4rem 1rem;border:1px solid var(--sp-border);border-radius:6px;text-decoration:none;color:var(--sp-text);';
    a.href = blobUrlFor(pane, file);
    a.download = name;
    row.appendChild(a);
    fill(body, row);
  }

  // Auto-reload (Rendered mode only): a tool call rewrote the open file — refresh
  // its iframe so the pane shows the new bytes. The iframe is same-origin at its
  // real /files/ URL (sw.js reads OPFS fresh on every GET), so a plain reload()
  // picks up the change; no cache busting needed.
  if (typeof Sandpie !== 'undefined' && Sandpie.events) {
    Sandpie.events.on('artifact:changed', (path) => {
      if (!path || !_openKey || !_renderedMode || !_renderedFrame) return;
      const np = (p) => String(p || '').replace(/^\/+/, '').replace(/^files\//, '');
      const strip = (p) => p.startsWith('sandpie/') ? p.slice('sandpie/'.length) : p;
      const a = np(path), b = np(_openKey);
      if (a !== b && strip(a) !== strip(b)) return;
      if (!_renderedFrame.isConnected) return;   // pane was closed since
      try { _renderedFrame.contentWindow.location.reload(); }
      catch (_) { _renderedFrame.src = filesUrl(_openKey); }
    });
  }

  window.SandpieFileViewer = { open };
})();
