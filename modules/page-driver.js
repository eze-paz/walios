// page-driver.js — the page half of the `page` tool: drive a web page the model wrote,
// Playwright-style (goto / click / fill / press / wait_for / evaluate / screenshot), in a
// real browser engine, and report what went wrong on it (console errors, uncaught
// exceptions, failed requests) since the last call.
//
// TWO BACKENDS, ONE SCRIPT
//   - frame (browser): a hidden same-origin <iframe> on this page loads the file through
//     sw.js (/files/… or /located/…), so relative assets resolve like a real site. sw.js
//     injects a probe (?__sp_probe) as the document's first script, so load-time errors
//     and failed requests are caught too; it reports to window.__spPageSink here. Input is
//     SYNTHETIC (isTrusted false) with the browser's default actions emulated (Enter
//     submits, Tab moves focus, typing inserts text); screenshots go through screenshot.js
//     (DOM-based: canvas/WebGL/cross-origin images may be imperfect, and it says so).
//   - cdp (desktop app): desktop/bridge.js opens a hidden window and is only a thin CDP
//     transport (open / cdp(method) / screenshot / drain / close). Input is TRUSTED (Input.dispatch*),
//     screenshots are what Chromium painted (capturePage), the log comes from CDP events.
// Every action is written once, here, against a tiny backend interface (call / click /
// insertText / key / screenshot / drain), and the in-page helpers (LIB below) run
// unchanged in both. Keeping the logic on this side means a fix ships with a deploy, not
// with a desktop release.
//
// Sessions: one per agent turn (the worker sends ctx's session id). The frame stays alive
// between calls so multi-step flows work; the worker closes it when the turn ends, and an
// idle session closes itself after IDLE_MS.
//
// CLASSIC script. Publishes window.SandpiePage = { handle, close }.
(function () {
  'use strict';

  const IDLE_MS = 10 * 60 * 1000;
  const LOAD_MS = 20000;
  const EVAL_MS = 30000;
  const DEFAULT_W = 1280, DEFAULT_H = 800;
  const LOG_CAP = 100;

  /* ---------------------------------------------------------------------- */
  /*  In-page helpers (stringified; run inside the tested page's realm)      */
  /* ---------------------------------------------------------------------- */
  function __spPageLib() {
    if (window.__spLib) return;
    const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    const visible = (el) => {
      if (!el || !el.isConnected || el.nodeType !== 1) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      if (el.checkVisibility) return el.checkVisibility({ visibilityProperty: true });
      const cs = getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.display !== 'none';
    };
    const desc = (el) => {
      if (!el || el.nodeType !== 1) return String(el);
      let s = el.tagName.toLowerCase();
      if (el.id) s += '#' + el.id;
      if (typeof el.className === 'string' && el.className.trim()) s += '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.');
      const t = norm(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '');
      return s + (t ? ' "' + (t.length > 60 ? t.slice(0, 60) + '…' : t) + '"' : '');
    };
    // "text=Add" (contains, case-insensitive) / text="Add" (exact) → the innermost matching
    // elements; anything else is a CSS selector. "sel >> nth=2" picks the third match.
    function find(sel) {
      let s = String(sel || '').trim(), nth = null;
      const m = /\s*>>\s*nth=(-?\d+)\s*$/.exec(s);
      if (m) { nth = +m[1]; s = s.slice(0, m.index); }
      let all;
      const t = /^text=(.*)$/s.exec(s);
      if (t) {
        let want = t[1].trim(), exact = false;
        if (/^".*"$/s.test(want) || /^'.*'$/s.test(want)) { want = want.slice(1, -1); exact = true; }
        const w = norm(want).toLowerCase();
        const own = (el) => {
          const v = el.tagName === 'INPUT' && /^(submit|button|reset)$/i.test(el.type) ? el.value : (el.innerText != null ? el.innerText : el.textContent);
          const n = norm(v).toLowerCase();
          return exact ? n === w : n.includes(w);
        };
        const hits = [];
        for (const el of document.body ? document.body.querySelectorAll('*') : []) {
          if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName) || !own(el)) continue;
          hits.push(el);
        }
        all = hits.filter((el) => !hits.some((o) => o !== el && el.contains(o)));
      } else {
        all = Array.from(document.querySelectorAll(s));
      }
      if (nth != null) { const el = all[nth < 0 ? all.length + nth : nth]; return el ? [el] : []; }
      return all;
    }
    const pick = (sel) => { const els = find(sel); return { els, el: els.find(visible) || els[0] || null }; };
    function count(sel) { const els = find(sel); return { count: els.length, visible: els.filter(visible).length }; }
    // Where to click: scrolled into view, its centre, and whether something else is on top.
    function locate(sel) {
      const { els, el } = pick(sel);
      if (!el) return { count: 0 };
      try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (_) { try { el.scrollIntoView(); } catch (_) {} }
      const r = el.getBoundingClientRect();
      const x = Math.max(0, Math.min(innerWidth - 1, r.left + r.width / 2));
      const y = Math.max(0, Math.min(innerHeight - 1, r.top + r.height / 2));
      const hit = document.elementFromPoint(x, y);
      const lbl = hit && hit.closest && hit.closest('label');
      const covered = !!hit && hit !== el && !el.contains(hit) && !(lbl && (lbl.control === el || lbl.contains(el)));
      return {
        count: els.length, visible: visible(el), x, y, desc: desc(el),
        disabled: !!(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        covered, coveredBy: covered ? desc(hit) : null,
      };
    }
    // fill(): focus the field and select its content, so the text typed next replaces it.
    function focusSelect(sel) {
      const { el } = pick(sel);
      if (!el) return { count: 0 };
      if (el.tagName === 'SELECT') return { kind: 'select', desc: desc(el) };
      const editable = el.isContentEditable;
      const field = el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(checkbox|radio|submit|button|reset|file|image|range|color)$/i.test(el.type));
      if (!field && !editable) return { kind: 'other', desc: desc(el) };
      if (el.disabled || el.readOnly) return { kind: 'disabled', desc: desc(el) };
      try { el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) {}
      el.focus();
      if (field) { try { el.select(); } catch (_) {} }
      else { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
      return { kind: field ? 'field' : 'editable', desc: desc(el), focused: document.activeElement === el };
    }
    function selectOption(sel, value) {
      const { el } = pick(sel);
      if (!el || el.tagName !== 'SELECT') return { ok: false };
      const v = String(value);
      const opt = Array.from(el.options).find((o) => o.value === v) || Array.from(el.options).find((o) => norm(o.label || o.text).toLowerCase() === norm(v).toLowerCase());
      if (!opt) return { ok: false, options: Array.from(el.options).map((o) => o.value + (o.label && o.label !== o.value ? ' (' + o.label + ')' : '')).slice(0, 30) };
      el.value = opt.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, value: opt.value };
    }
    function valueOf(sel) {
      const { el } = pick(sel);
      if (!el) return null;
      return el.tagName === 'SELECT' || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ? el.value : norm(el.innerText);
    }
    function info() { return { url: location.href, title: document.title, ready: document.readyState, probe: !!window.__spProbe }; }
    function scrollSize() { const d = document.documentElement; return { w: Math.max(d.scrollWidth, innerWidth), h: Math.max(d.scrollHeight, document.body ? document.body.scrollHeight : 0, innerHeight) }; }

    // evaluate(): an expression ("document.title", "await fetch(...)"), a function
    // ("() => …", called), or a statement body with return. → JSON-safe value.
    const AsyncFunction = (async function () {}).constructor;
    function ser(v) {
      const seen = new WeakSet();
      const walk = (x, d) => {
        if (x === undefined) return null;
        if (x === null || typeof x === 'number' || typeof x === 'boolean' || typeof x === 'string') return x;
        if (typeof x === 'bigint') return String(x);
        if (typeof x === 'function') return '[function ' + (x.name || 'anonymous') + ']';
        if (typeof x !== 'object') return String(x);
        if (x instanceof Node) return x.nodeType === 1 ? '<' + desc(x) + '>' : x.nodeType === 3 ? x.textContent : '[' + x.nodeName + ']';
        if (x === window) return '[window]';
        if (x instanceof Error) return x.name + ': ' + x.message;
        if (seen.has(x)) return '[circular]';
        if (d > 6) return '[…]';
        seen.add(x);
        if (x instanceof Map) return walk(Object.fromEntries(x), d + 1);
        if (x instanceof Set || x instanceof NodeList || x instanceof HTMLCollection || ArrayBuffer.isView(x)) return Array.from(x).slice(0, 200).map((y) => walk(y, d + 1));
        if (Array.isArray(x)) return x.slice(0, 200).map((y) => walk(y, d + 1));
        if (x instanceof Date) return x.toISOString();
        const o = {};
        for (const k of Object.keys(x).slice(0, 200)) { try { o[k] = walk(x[k], d + 1); } catch (e) { o[k] = '[unreadable]'; } }
        return o;
      };
      return walk(v, 0);
    }
    async function evaluate(src) {
      let fn;
      try { fn = new AsyncFunction('return (' + src + '\n)'); }
      catch (_) { fn = new AsyncFunction(src); }
      let v = await fn();
      if (typeof v === 'function') v = await v();
      return { value: ser(v), undef: v === undefined };
    }

    // ---- synthetic input (frame backend only; the desktop backend sends real input) ----
    const fire = (el, type, init, Ctor) => el.dispatchEvent(new (Ctor || MouseEvent)(type, Object.assign({ bubbles: true, cancelable: true, composed: true, view: window }, init)));
    function sClick(x, y, count) {
      const el = document.elementFromPoint(x, y);
      if (!el) return { ok: false };
      const p = { clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true };
      fire(el, 'pointerover', p, PointerEvent); fire(el, 'mouseover', p);
      fire(el, 'pointermove', p, PointerEvent); fire(el, 'mousemove', p);
      for (let i = 1; i <= (count || 1); i++) {
        const pd = fire(el, 'pointerdown', Object.assign({ buttons: 1 }, p), PointerEvent);
        const md = pd && fire(el, 'mousedown', Object.assign({ buttons: 1, detail: i }, p));
        if (md) { const f = el.closest('input,textarea,select,button,a[href],[tabindex],[contenteditable=""],[contenteditable=true]'); if (f && f.focus) f.focus(); }
        fire(el, 'pointerup', p, PointerEvent); fire(el, 'mouseup', Object.assign({ detail: i }, p));
        fire(el, 'click', Object.assign({ detail: i }, p));
      }
      if (count === 2) fire(el, 'dblclick', Object.assign({ detail: 2 }, p));
      return { ok: true, desc: desc(el) };
    }
    const editableEl = () => { const a = document.activeElement; return a && (a.isContentEditable || a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !/^(checkbox|radio|submit|button|reset|file|image|range|color)$/i.test(a.type))) ? a : null; };
    function sInsert(text) {
      const el = editableEl();
      if (!el) return { ok: false };
      if (document.execCommand && document.execCommand('insertText', false, text)) return { ok: true };
      // execCommand refused (some input types): set the value the way a typing user does.
      const v = el.value || '', s = el.selectionStart == null ? v.length : el.selectionStart, e = el.selectionEnd == null ? v.length : el.selectionEnd;
      try { el.setRangeText(text, s, e, 'end'); } catch (_) { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, v.slice(0, s) + text + v.slice(e)); }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      return { ok: true };
    }
    function sChange() { const el = editableEl(); if (el && !el.isContentEditable) el.dispatchEvent(new Event('change', { bubbles: true })); }
    const TABBABLE = 'a[href],button,input,select,textarea,[tabindex],[contenteditable=""],[contenteditable=true]';
    function sKey(k) {
      // k: { key, code, vk, text, ctrl, shift, alt, meta }
      const target = document.activeElement && document.activeElement !== document.documentElement ? document.activeElement : (document.body || document.documentElement);
      const init = { key: k.key, code: k.code, ctrlKey: !!k.ctrl, shiftKey: !!k.shift, altKey: !!k.alt, metaKey: !!k.meta, bubbles: true, cancelable: true, composed: true, view: window };
      const ev = (type, extra) => {
        const e = new KeyboardEvent(type, Object.assign({}, init, extra));
        // keyCode/which are not settable through the init dict, and older code reads them.
        const code = type === 'keypress' ? (k.text ? k.text.charCodeAt(0) : 0) : k.vk;
        try { Object.defineProperty(e, 'keyCode', { get: () => code }); Object.defineProperty(e, 'which', { get: () => code }); if (type === 'keypress') Object.defineProperty(e, 'charCode', { get: () => code }); } catch (_) {}
        return target.dispatchEvent(e);
      };
      let go = ev('keydown');
      const mod = k.ctrl || k.meta || k.alt;
      if (go && k.text && !mod) go = ev('keypress');
      let did = '';
      if (go) {
        const ed = editableEl();
        const tag = target.tagName;
        if (k.key === 'Enter' && !mod) {
          if (ed && (ed.tagName === 'TEXTAREA' || ed.isContentEditable)) { sInsert('\n'); did = 'newline'; }
          else if (ed && ed.form) {
            sChange();
            const f = ed.form;
            const btn = Array.from(f.elements).find((b) => (b.tagName === 'BUTTON' && (!b.getAttribute('type') || b.type === 'submit')) || (b.tagName === 'INPUT' && /^(submit|image)$/i.test(b.type)));
            if (btn) { if (!btn.disabled) btn.click(); did = 'submit'; }
            else if (Array.from(f.elements).filter((x) => x.tagName === 'INPUT' && !/^(hidden|button|reset|checkbox|radio)$/i.test(x.type)).length === 1) { f.requestSubmit(); did = 'submit'; }
          } else if (tag === 'BUTTON' || tag === 'A' || target.getAttribute('role') === 'button' || (tag === 'INPUT' && /^(submit|button|reset|checkbox|radio)$/i.test(target.type))) { target.click(); did = 'click'; }
          else if (ed) { sChange(); }
        } else if (k.key === ' ' && !mod && !ed && (tag === 'BUTTON' || (tag === 'INPUT' && /^(submit|button|reset|checkbox|radio)$/i.test(target.type)) || target.getAttribute('role') === 'button')) { target.click(); did = 'click'; }
        else if (k.key === 'Tab' && !k.ctrl && !k.alt && !k.meta) {
          const list = Array.from(document.querySelectorAll(TABBABLE)).filter((x) => !x.disabled && x.tabIndex >= 0 && visible(x));
          if (list.length) { const i = list.indexOf(target); const n = list[(i + (k.shift ? -1 : 1) + list.length) % list.length]; if (ed) sChange(); n.focus(); did = 'focus ' + desc(n); }
        } else if ((k.key === 'Backspace' || k.key === 'Delete') && ed && !mod) { document.execCommand(k.key === 'Backspace' ? 'delete' : 'forwardDelete'); did = 'delete'; }
        else if ((k.ctrl || k.meta) && k.key.toLowerCase() === 'a') { if (ed && ed.select) ed.select(); else document.execCommand('selectAll'); did = 'select all'; }
        else if (k.text && !mod && ed) { sInsert(k.text); did = 'typed'; }
      }
      ev('keyup');
      return { ok: true, prevented: !go, did, target: desc(target) };
    }

    window.__spLib = { find, count, locate, focusSelect, selectOption, valueOf, info, scrollSize, evaluate, sClick, sInsert, sChange, sKey };
  }
  const LIB_SRC = '(' + __spPageLib.toString() + ')();';

  /* ---------------------------------------------------------------------- */
  /*  Keys                                                                   */
  /* ---------------------------------------------------------------------- */
  const NAMED = {
    Enter: [13, 'Enter', '\r'], Tab: [9, 'Tab'], Escape: [27, 'Escape'], Esc: [27, 'Escape'], Backspace: [8, 'Backspace'], Delete: [46, 'Delete'],
    ArrowUp: [38, 'ArrowUp'], ArrowDown: [40, 'ArrowDown'], ArrowLeft: [37, 'ArrowLeft'], ArrowRight: [39, 'ArrowRight'],
    Home: [36, 'Home'], End: [35, 'End'], PageUp: [33, 'PageUp'], PageDown: [34, 'PageDown'], Space: [32, 'Space', ' '], Insert: [45, 'Insert'],
  };
  for (let i = 1; i <= 12; i++) NAMED['F' + i] = [111 + i, 'F' + i];
  // "Control+Shift+a", "Enter", "a" → { key, code, vk, text, ctrl, shift, alt, meta }
  function parseKey(spec) {
    const parts = String(spec || '').split('+');
    let main = parts.pop();
    if (main === '' && parts.length) { parts.pop(); main = '+'; }   // "Control++"
    const k = { ctrl: false, shift: false, alt: false, meta: false };
    for (const p of parts) {
      const m = p.toLowerCase();
      if (m === 'control' || m === 'ctrl') k.ctrl = true; else if (m === 'shift') k.shift = true; else if (m === 'alt') k.alt = true;
      else if (m === 'meta' || m === 'cmd' || m === 'command') k.meta = true; else throw new Error('unknown modifier "' + p + '" in key "' + spec + '"');
    }
    if (NAMED[main]) { const [vk, code, text] = NAMED[main]; return Object.assign(k, { key: main === 'Space' ? ' ' : main === 'Esc' ? 'Escape' : main, code, vk, text: text || '' }); }
    if (main.length !== 1) throw new Error('unknown key "' + main + '" — use a single character or one of: ' + Object.keys(NAMED).join(', '));
    let ch = main;
    if (k.shift && /[a-z]/.test(ch)) ch = ch.toUpperCase();
    const up = ch.toUpperCase();
    const code = /[A-Z]/.test(up) ? 'Key' + up : /[0-9]/.test(ch) ? 'Digit' + ch : ch === ' ' ? 'Space' : '';
    const vk = /[A-Z0-9]/.test(up) ? up.charCodeAt(0) : ch === ' ' ? 32 : 0;
    return Object.assign(k, { key: ch, code, vk, text: ch });
  }

  /* ---------------------------------------------------------------------- */
  /*  Backends                                                               */
  /* ---------------------------------------------------------------------- */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' did not finish within ' + (ms / 1000) + 's')), ms))]);

  // Probe reports from every frame-backend page land here (sw.js injects the probe;
  // it calls parent.__spPageSink with its window.name = the session id).
  const frameLogs = new Map();   // session id → entries
  window.__spPageSink = (name, entry) => {
    const log = frameLogs.get(String(name));
    if (!log || !entry) return;
    if (log.length >= LOG_CAP) { log.dropped = (log.dropped || 0) + 1; return; }
    log.push({ kind: String(entry.kind || 'error'), text: String(entry.text || '').slice(0, 600) });
  };

  function frameBackend(id) {
    let host = null;
    const log = []; frameLogs.set(id, log);
    const win = () => { if (!host || !host.contentWindow) throw new Error('no page is open — call goto first'); return host.contentWindow; };
    const lib = () => {
      const w = win();
      if (!w.__spLib) w.eval(LIB_SRC);
      return w.__spLib;
    };
    return {
      kind: 'frame',
      async open(url, w, h) {
        if (!host) {
          host = document.createElement('iframe');
          host.name = id;
          host.setAttribute('aria-hidden', 'true');
          host.setAttribute('tabindex', '-1');
          // Offscreen, not display:none: the page needs real layout (and hit-testing).
          host.style.cssText = 'position:fixed;left:-30000px;top:0;border:0;background:#fff;z-index:-1;opacity:0;pointer-events:none;';
          document.body.appendChild(host);
        }
        host.style.width = w + 'px'; host.style.height = h + 'px';
        const u = new URL(url, location.href);
        u.searchParams.set('__sp_probe', '1');
        const loaded = new Promise((res) => { host.onload = () => res(true); });
        host.src = u.pathname + u.search + u.hash;
        const ok = await Promise.race([loaded, sleep(LOAD_MS).then(() => false)]);
        host.onload = null;
        if (!ok) log.push({ kind: 'load', text: 'the page did not finish loading within ' + LOAD_MS / 1000 + 's (still waiting for a resource?)' });
      },
      async call(fn, args) { return JSON.parse(JSON.stringify(await lib()[fn](...(args || [])) ?? null)); },
      async click(x, y, count) { return lib().sClick(x, y, count); },
      async insertText(text) { const r = lib().sInsert(text); lib().sChange(); return r; },
      async key(k) { return lib().sKey(k); },
      async screenshot(opts) {
        if (!window.SandpieScreenshot || !SandpieScreenshot.captureWindow) throw new Error('screenshot.js is not loaded on this page');
        // The capture re-fetches the page's images to inline them; that is not the page's traffic.
        const w = win();
        w.__spProbeMute = true;
        let out;
        try { out = await SandpieScreenshot.captureWindow(w, { width: host.clientWidth, height: opts.full_page ? 0 : host.clientHeight, full_page: !!opts.full_page }); }
        finally { try { w.__spProbeMute = false; } catch (_) {} }
        return { dataUrl: out.dataUrl, width: out.width, height: out.height, warnings: ['Synthetic DOM render (in-browser backend): <canvas>/WebGL, cross-origin images and some CSS effects may differ from what the browser paints.'].concat(out.warnings || []) };
      },
      async settle() {
        // A click may have started a navigation: wait for the new document to load.
        await sleep(60);
        const t0 = Date.now();
        while (Date.now() - t0 < LOAD_MS) {
          let rs = 'complete';
          try { rs = win().document.readyState; } catch (_) {}
          if (rs === 'complete') break;
          await sleep(100);
        }
        await new Promise((r) => { try { win().requestAnimationFrame(() => r()); } catch (_) { r(); } setTimeout(r, 120); });
      },
      async drain() { const out = log.splice(0); const d = log.dropped; log.dropped = 0; if (d) out.push({ kind: 'note', text: d + ' more entries dropped' }); return out; },
      async close() { frameLogs.delete(id); if (host) { host.remove(); host = null; } },
      trusted: false,
    };
  }

  function cdpBackend(id) {
    const sd = window.sandpieDesktop;
    const cdp = (method, params) => sd.page({ op: 'cdp', session: id, method, params: params || {} });
    const evalJs = async (expression) => {
      const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r && r.exceptionDetails) {
        const ex = r.exceptionDetails;
        throw new Error((ex.exception && (ex.exception.description || ex.exception.value)) || ex.text || 'evaluation failed');
      }
      return r && r.result ? r.result.value : undefined;
    };
    const mods = (k) => (k.alt ? 1 : 0) | (k.ctrl ? 2 : 0) | (k.meta ? 4 : 0) | (k.shift ? 8 : 0);
    return {
      kind: 'cdp',
      async open(url, w, h) { return sd.page({ op: 'open', session: id, url: new URL(url, location.href).href, width: w, height: h }); },
      async call(fn, args) { return evalJs(LIB_SRC + ';__spLib.' + fn + '(...' + JSON.stringify(args || []) + ')'); },
      async click(x, y, count) {
        await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        for (let i = 1; i <= (count || 1); i++) {
          await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: i });
          await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: i });
        }
        return { ok: true };
      },
      async insertText(text) { await cdp('Input.insertText', { text }); return { ok: true }; },
      async key(k) {
        const m = mods(k), text = (k.ctrl || k.meta || k.alt) ? '' : k.text;
        const base = { modifiers: m, key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk };
        await cdp('Input.dispatchKeyEvent', Object.assign({ type: text ? 'keyDown' : 'rawKeyDown', text: text || undefined, unmodifiedText: text || undefined }, base));
        await cdp('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
        return { ok: true };
      },
      async screenshot(opts) {
        const r = await sd.page({ op: 'screenshot', session: id, full_page: !!opts.full_page });
        return { dataUrl: 'data:image/jpeg;base64,' + r.data, width: r.width, height: r.height, warnings: [] };
      },
      async settle() {
        await sleep(80);
        const t0 = Date.now();
        while (Date.now() - t0 < LOAD_MS) {
          let rs = 'complete';
          try { rs = await evalJs('document.readyState'); } catch (_) { rs = 'loading'; }
          if (rs === 'complete') break;
          await sleep(120);
        }
      },
      async drain() { return (await sd.page({ op: 'drain', session: id })) || []; },
      async close() { try { await sd.page({ op: 'close', session: id }); } catch (_) {} },
      trusted: true,
    };
  }

  /* ---------------------------------------------------------------------- */
  /*  Sessions + actions                                                     */
  /* ---------------------------------------------------------------------- */
  const sessions = new Map();   // id → { b, timer, w, h }
  const desktopPage = () => { try { return !!(window.sandpieDesktop && typeof window.sandpieDesktop.page === 'function'); } catch (_) { return false; } };

  function sessionFor(id, want) {
    let s = sessions.get(id);
    const kind = want === 'frame' || !desktopPage() ? 'frame' : 'cdp';
    if (s && s.b.kind !== kind) { s.b.close(); sessions.delete(id); s = null; }
    if (!s) { s = { b: kind === 'cdp' ? cdpBackend(id) : frameBackend(id), w: DEFAULT_W, h: DEFAULT_H, open: false }; sessions.set(id, s); }
    clearTimeout(s.timer);
    s.timer = setTimeout(() => close(id), IDLE_MS);
    return s;
  }
  async function close(id) {
    const s = sessions.get(String(id));
    if (!s) return;
    sessions.delete(String(id));
    clearTimeout(s.timer);
    try { await s.b.close(); } catch (_) {}
  }

  // Workspace path / located key / URL → a URL this backend can load.
  async function urlFor(step, b, conv) {
    if (step.url) {
      let u; try { u = new URL(step.url, location.href); } catch (_) { throw new Error('not a URL: ' + step.url); }
      if (u.origin === location.origin) return u.pathname + u.search + u.hash;
      const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) && /^https?:$/.test(u.protocol);
      if (!local) throw new Error('only files of this conversation and local dev servers (http://localhost:…) can be opened — not ' + u.origin);
      if (b.kind !== 'cdp') throw new Error('a local dev server (' + u.origin + ') can only be driven in the desktop app; in the browser, open the HTML file itself by its path');
      return u.href;
    }
    let key = String(step.key || '').trim();
    if (!key) throw new Error('goto needs a "path" (the HTML file to open)');
    const hash = key.includes('#') ? key.slice(key.indexOf('#')) : '';
    if (hash) key = key.slice(0, key.indexOf('#'));
    if (!opfs.filesUrlReady()) throw new Error('the page is not controlled by sandpie\'s service worker yet (first load after an update) — ask the user to reload the page once');
    if (opfs.located && opfs.located.is(key)) {
      const why = opfs.located.unavailable(opfs.located.normalize(key));
      if (why) throw new Error('this file cannot be opened here: ' + why);
      const u = opfs.locatedUrl(opfs.located.normalize(key), conv);
      if (!u) throw new Error('no URL for ' + key);
      return u + hash;
    }
    if (typeof window.resolveArtifactPath === 'function') { try { key = await window.resolveArtifactPath(key); } catch (_) {} }
    return opfs.filesUrl(key) + hash;
  }

  async function needEl(b, sel, what) {
    if (!sel) throw new Error(what + ' needs a "selector"');
    let loc;
    try { loc = await b.call('locate', [sel]); }
    catch (e) { throw new Error('bad selector ' + JSON.stringify(sel) + ': ' + ((e && e.message) || e)); }
    if (!loc || !loc.count) throw new Error('no element matches ' + JSON.stringify(sel) + ' (use wait_for if it appears later; evaluate document.body.innerHTML to look)');
    return loc;
  }

  // One step → a one-line summary. Throws with a model-facing message on failure.
  async function runStep(s, step, out) {
    const b = s.b;
    const a = String(step.action || '').toLowerCase();
    if (a !== 'goto' && a !== 'close' && !s.open) throw new Error('no page is open in this session — start with goto');
    switch (a) {
      case 'goto': {
        const w = Math.max(200, Math.min(3840, step.width | 0 || s.w)), h = Math.max(200, Math.min(4000, step.height | 0 || s.h));
        const url = await urlFor(step, b, s.conv);
        s.w = w; s.h = h;
        await withTimeout(b.open(url, w, h), LOAD_MS + 15000, 'opening the page');
        s.open = true;
        await b.settle();
        const i = await b.call('info');
        if (b.kind === 'frame' && !i.probe) out.notes.push('The error probe is missing from this page (sandpie\'s service worker is older than this tool — reloading sandpie fixes it), so console errors and failed requests are NOT being reported.');
        return 'goto ' + (step.label || step.key || step.url) + ' → loaded "' + (i.title || '') + '" (' + w + '×' + h + ')';
      }
      case 'click': {
        const loc = await needEl(b, step.selector, 'click');
        if (!loc.visible) throw new Error(JSON.stringify(step.selector) + ' matches ' + loc.desc + ' but it is not visible (hidden, zero size or display:none)');
        if (loc.disabled) throw new Error(JSON.stringify(step.selector) + ' matches ' + loc.desc + ' but it is disabled');
        if (loc.covered) throw new Error(JSON.stringify(step.selector) + ' matches ' + loc.desc + ' but ' + loc.coveredBy + ' is on top of it, so a real click would hit that instead');
        await b.click(loc.x, loc.y, step.count === 2 ? 2 : 1);
        await b.settle();
        return 'click ' + loc.desc + (loc.count > 1 ? ' (first visible of ' + loc.count + ' matches)' : '');
      }
      case 'fill': {
        if (step.text == null) throw new Error('fill needs "text"');
        const text = String(step.text);
        await needEl(b, step.selector, 'fill');
        const f = await b.call('focusSelect', [step.selector]);
        if (f.kind === 'select') {
          const r = await b.call('selectOption', [step.selector, text]);
          if (!r.ok) throw new Error('no option "' + text + '" in ' + f.desc + (r.options ? ' — options: ' + r.options.join(', ') : ''));
          await b.settle();
          return 'fill ' + f.desc + ' → selected "' + r.value + '"';
        }
        if (f.kind === 'other') throw new Error(f.desc + ' is not a text field (use click for buttons, checkboxes and radios)');
        if (f.kind === 'disabled') throw new Error(f.desc + ' is disabled or read-only');
        if (text) await b.insertText(text);
        else await b.key(parseKey('Delete'));
        await b.settle();
        const v = await b.call('valueOf', [step.selector]);
        return 'fill ' + f.desc + ' → value now ' + JSON.stringify(v);
      }
      case 'press': {
        const k = parseKey(step.key);
        if (step.selector) {
          await needEl(b, step.selector, 'press');
          const f = await b.call('focusSelect', [step.selector]);
          if (f.kind === 'other' || f.kind === 'select') await b.call('evaluate', ['() => { const el = __spLib.find(' + JSON.stringify(step.selector) + ')[0]; el && el.focus(); }']);
          else if (f.kind === 'field') await b.call('evaluate', ['() => { const el = document.activeElement; if (el && el.setSelectionRange) try { el.setSelectionRange(el.value.length, el.value.length); } catch (_) {} }']);
        }
        const r = await b.key(k);
        await b.settle();
        return 'press ' + step.key + (r && r.target ? ' on ' + r.target : '') + (r && r.prevented ? ' (the page called preventDefault)' : '');
      }
      case 'wait_for': {
        if (!step.selector) throw new Error('wait_for needs a "selector"');
        const state = ['visible', 'hidden', 'attached', 'detached'].includes(step.state) ? step.state : 'visible';
        const ms = Math.max(0, Math.min(30000, step.timeout == null ? 5000 : step.timeout | 0));
        const t0 = Date.now();
        let c = null;
        for (;;) {
          try { c = await b.call('count', [step.selector]); }
          catch (e) { throw new Error('bad selector ' + JSON.stringify(step.selector) + ': ' + ((e && e.message) || e)); }
          const ok = state === 'visible' ? c.visible > 0 : state === 'hidden' ? c.visible === 0 : state === 'attached' ? c.count > 0 : c.count === 0;
          if (ok) return 'wait_for ' + JSON.stringify(step.selector) + ' ' + state + ' — ok after ' + (Date.now() - t0) + 'ms (' + c.count + ' match' + (c.count === 1 ? '' : 'es') + ', ' + c.visible + ' visible)';
          if (Date.now() - t0 >= ms) throw new Error('timed out after ' + ms + 'ms waiting for ' + JSON.stringify(step.selector) + ' to be ' + state + ' (now: ' + c.count + ' match' + (c.count === 1 ? '' : 'es') + ', ' + c.visible + ' visible)');
          await sleep(100);
        }
      }
      case 'evaluate': {
        const js = String(step.js || step.expression || '').trim();
        if (!js) throw new Error('evaluate needs "js"');
        let r;
        try { r = await withTimeout(b.call('evaluate', [js]), EVAL_MS, 'evaluate'); }
        catch (e) { throw new Error('the script threw: ' + String((e && e.message) || e).split('\n').slice(0, 3).join(' | ')); }
        let txt = r.undef ? 'undefined' : JSON.stringify(r.value, null, 1);
        if (txt.length > 8000) txt = txt.slice(0, 8000) + '… [' + (txt.length - 8000) + ' more chars]';
        return 'evaluate → ' + txt;
      }
      case 'screenshot': {
        const shot = await b.screenshot({ full_page: !!step.full_page });
        out.image = shot;
        return 'screenshot ' + shot.width + '×' + shot.height + (step.full_page ? ' (full page)' : '');
      }
      case 'close': {
        await close(s.id);
        s.closed = true;
        return 'closed the page';
      }
      default:
        throw new Error('unknown action "' + step.action + '" — use goto, click, fill, press, wait_for, evaluate, screenshot or close');
    }
  }

  // args: { session, steps: [step], backend? } → { ok, lines, error, url, title, log, notes, image, trusted }
  async function handle(args) {
    const id = String(args.session || 'default');
    const s = sessionFor(id, args.backend);
    s.id = id;
    s.conv = args.conv || null;   // the asking chat: its located files are read through its own run
    const out = { lines: [], notes: [], image: null, backend: s.b.kind };
    let error = null;
    // No page open (a new turn closed it) and the first step needs one: reopen the page the
    // worker names (the call's path, else the last one this conversation opened) instead of
    // failing "start with goto" -- the model often carries on where the last turn stopped.
    const first = (args.steps || [])[0];
    const fa = first && String(first.action || '').toLowerCase();
    if (args.reopen && !s.open && fa && fa !== 'goto' && fa !== 'close') {
      try { out.lines.push(await runStep(s, Object.assign({ action: 'goto' }, args.reopen), out) + ' (reopened: no page was open)'); }
      catch (e) { error = 'reopening ' + (args.reopen.label || 'the page') + ' failed: ' + String((e && e.message) || e); }
    }
    for (const [i, step] of (error ? [] : (args.steps || [])).entries()) {
      try { out.lines.push(await runStep(s, step, out)); }
      catch (e) { error = 'step ' + (i + 1) + ' (' + (step.action || '?') + ') failed: ' + String((e && e.message) || e).replace(/^[A-Z]+: /, ''); break; }
      if (s.closed) break;
    }
    if (!s.closed && s.open) {
      try { const i = await s.b.call('info'); out.url = i.url; out.title = i.title; } catch (_) {}
      try { out.log = await s.b.drain(); } catch (_) { out.log = []; }
    }
    out.error = error;
    out.ok = !error;
    return out;
  }

  window.SandpiePage = { handle, close, LIB_SRC, parseKey };
})();
