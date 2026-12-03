// desktop.js — the page half of the sandpie desktop app's bridge (desktop/ in this repo).
//
// The desktop shell exposes window.sandpieDesktop; in a plain browser it doesn't
// exist and this module does nothing. With it, a conversation's folder (folders.js)
// can be a folder on this PC: then its file tools (read_file, write_file, edit_file,
// delete_file, list_files) and `shell` act in that folder and nowhere else — the
// bridge refuses any path outside it.
//
// It publishes window.SandpieDesktop: folders.js lists and picks PC folders through
// it and builds the worker's `desktop` run config with runConfigFor(); the worker's
// 'desktop-request' messages (forwarded by conversations.js) are answered here.
//
// CLASSIC script, loaded before folders.js.
(function () {
  const sd = window.sandpieDesktop;
  if (!sd) return;

  // Tell the native shell which UI language is active, so its dialogs (permission
  // prompts and warnings) match the page. Pushed on load and on change.
  function pushLang() {
    try {
      const L = (window.SandpieLanguage && SandpieLanguage.effective && SandpieLanguage.effective()) || 'en';
      const code = String(L).split(/[-_]/)[0].toLowerCase();
      if (sd.setUiLang) sd.setUiLang(code);
    } catch (_) {}
  }
  pushLang();
  try {
    if (window.SandpieLanguage && SandpieLanguage.set && !SandpieLanguage._desktopHooked) {
      SandpieLanguage._desktopHooked = true;
      const _set = SandpieLanguage.set.bind(SandpieLanguage);
      SandpieLanguage.set = (v) => { try { _set(v); } finally { pushLang(); } };
    }
  } catch (_) {}

  let info = null;   // bridge info(): { apiVersion, platform, shell, home, roots } — read synchronously
  const ready = sd.info().then((i) => { info = i; return i; }).catch(() => null);
  // A desktop shell older than apiVersion 2 can't pin calls to one folder: behave
  // like the browser until its auto-update lands.
  const ok = () => !!(info && info.apiVersion >= 2);
  const roots = () => (info && info.roots) || [];
  const same = (a, b) => {
    const n = (x) => String(x || '').replace(/[\\/]+$/, '');
    return info && info.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
  };
  // The approved root matching f (as the bridge spells it), or null: a folder that
  // is no longer approved doesn't count.
  const approved = (f) => (f ? roots().find((r) => same(r, f)) || null : null);
  // local: a folder dropboxFolder() resolved (already accepted by the bridge, so it is
  // used as is); noFolder: why there is no folder on this PC, for the tools to say.
  function runConfigFor(folder, opts) {
    if (!ok()) return null;
    const o = opts || {};
    return { apiVersion: info.apiVersion, platform: info.platform, shell: info.shell, home: info.home, fence: info.fence || null, shadow: !!info.shadow, unfenced: !!info.unfenced,
      folder: o.local || approved(folder), noFolder: o.local ? null : (o.noFolder || null) };
  }
  // change_folder to a folder on this PC: the bridge asks the user yes/no in its own box
  // (no folder window) → its real path, or null when they deny. canApprove(): false on a
  // desktop app too old to ask (the folder chip is the way there).
  const canApprove = () => !!(sd.fs && sd.fs.approve);
  // ">>> mouse" (conversations.js): screen() may use the real mouse and keyboard. Off by default.
  const screenMouse = () => { try { return localStorage.getItem('sandpie-screen-mouse') === '1'; } catch (_) { return false; } };
  async function approveFolder(p, why) {
    const real = await sd.fs.approve(p, why);
    info.roots = await sd.fs.roots();
    return real;
  }
  async function pickFolder() {
    let picked;
    try { picked = await sd.fs.pickFolder(); }
    catch (e) { const msg = String((e && e.message) || e); report('desktop_error', null, { method: 'fs.pickFolder', code: (/^([A-Z_]+): /.exec(msg) || [])[1] || null, why: msg }); throw e; }
    if (!picked) return null;
    info.roots = await sd.fs.roots();
    return picked;
  }
  async function removeRoot(folder) { info.roots = await sd.fs.removeRoot(folder); return info.roots; }
  // A workspace or cloud folder → the Dropbox app's local copy of it on this PC, as a
  // root the bridge accepts (created when its parent exists). { path } or { error }:
  // the error says plainly why commands can't run here. cloudPath: the folder's path
  // in Dropbox; team: a team-space path (team folders) rather than the user's own.
  async function dropboxFolder(cloudPath, team) {
    const d = (info && info.dropbox) || {};
    if (!sd.dropbox) return { error: 'this desktop app version cannot use cloud-sync folders yet (it updates itself at the next start)' };
    const base = team ? d.team : d.home;
    if (!base) return { error: d.home ? 'this folder is in the cloud team space, which the cloud sync app on this PC does not have' : 'the cloud sync app is not installed on this PC' };
    const rel = String(cloudPath || '').replace(/^\/+|\/+$/g, '');
    if (!rel) return { error: 'no folder' };
    try { return { path: await sd.dropbox.folder(base + '\\' + rel.split('/').join('\\')) }; }
    catch (e) { return { error: String((e && e.message) || e).replace(/^[A-Z]+: /, '') }; }
  }

  // No Dropbox here: a workspace folder → its real folder under Documents\sandpie on this PC
  // (desktop 0.11.1+), created and accepted by the bridge. { path } or { error }.
  async function localFolder(wsPath) {
    if (!sd.local) return { error: 'this desktop app version has no local folders yet (it updates itself at the next start)' };
    try { return { path: await sd.local.folder(String(wsPath || '')) }; }
    catch (e) { return { error: String((e && e.message) || e).replace(/^[A-Z]+: /, '') }; }
  }

  // The auto-titler's move of a chat folder, on this PC (bridge local:move). → { moved } | { error }
  async function localMove(fromWs, toWs) {
    if (!sd.local || !sd.local.move) return { error: 'this desktop app version cannot move local folders yet' };
    try { return await sd.local.move(String(fromWs || ''), String(toWs || '')); }
    catch (e) { return { error: String((e && e.message) || e).replace(/^[A-Z]+: /, '') }; }
  }

  // ---------------- worker requests ----------------
  // The only bridge calls the worker may make. Calls carry their conversation's
  // folder as root (opts.root / exec root); the bridge enforces it.
  const METHODS = {
    'exec':     (a) => sd.exec(a),
    'fs.read':  (a) => sd.fs.read(a.path, a.opts),
    'fs.write': (a) => sd.fs.write(a.path, a.data, a.opts),
    'fs.list':  (a) => sd.fs.list(a.path, a.opts),
    'fs.stat':  (a) => sd.fs.stat(a.path, a.opts),
    'fs.trash': (a) => sd.fs.trash(a.path, a.opts),
    'fs.mkdir': (a) => sd.fs.mkdir(a.path, a.opts),
    // A walios run as ONE sandbox session, one copy-back (bridge 0.10.3+); older bridges: no session.
    'fs.sessionBegin': (a) => (sd.fs.sessionBegin ? sd.fs.sessionBegin(a) : { session: null }),
    'fs.sessionEnd':   (a) => (sd.fs.sessionEnd ? sd.fs.sessionEnd(a.session) : null),
    // Screen control (screen tool; Windows bridge 0.6.0+): the bridge asks the user first.
    // Without ">>> mouse" (screenMouse() false) the bridge acts through accessibility only; a
    // bridge too old to know that would use the mouse, so its input actions are refused here.
    'screen':          (a) => {
      if (!sd.screen) throw new Error('ENOSYS: this desktop app has no screen control yet (it updates itself at the next start)');
      const mouse = screenMouse();
      const act = String((a && a.action) || 'screenshot');
      if (!mouse && !(info && info.screenAccess) && !['screenshot', 'windows', 'monitors', 'elements', 'describe'].includes(act)) {
        throw new Error('ENOMOUSE: screen control works without the user\'s mouse and keyboard, and this desktop app version can only act with them (it updates itself at the next start). Only screenshots work until then: do the step another way or ask the user to do it.');
      }
      return sd.screen(Object.assign({}, a, { mouse }));
    },
  };
  // A file or folder in an approved folder, read whole (for share): { base, isDir, files: Map rel → bytes }.
  async function readTree(root, p, max) {
    max = max || 500;
    const st = await sd.fs.stat(p || '.', { root });
    const bytes = async (path) => { const b = atob(await sd.fs.read(path, { root, encoding: 'base64' })); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
    const base = String(st.path).replace(/[\\/]+$/, '').split(/[\\/]/).pop();
    const files = new Map();
    if (st.type !== 'dir') { files.set(base, await bytes(st.path)); return { base, isDir: false, files }; }
    const walk = async (dir, rel) => {
      const ls = await sd.fs.list(dir, { root });
      for (const e of ls.entries) {
        if (files.size >= max) throw new Error('more than ' + max + ' files — share a smaller folder');
        const full = ls.path + (ls.path.includes('\\') ? '\\' : '/') + e.name;
        if (e.type === 'dir') await walk(full, rel + e.name + '/');
        else if (e.type === 'file') files.set(rel + e.name, await bytes(full));
      }
    };
    await walk(st.path, '');
    return { base, isDir: true, files };
  }
  // payload: { type:'desktop-request', id, args:{ method, params } } → reply({ ok, value } | { ok:false, error })
  //          { type:'desktop-cancel', execId }                        → no reply
  function handleWorkerMessage(pr, reply) {
    if (pr.type === 'desktop-cancel') { sd.cancel(pr.execId).catch(() => {}); return; }
    const method = pr.args && pr.args.method;
    const fn = METHODS[method];
    if (!fn) { reply({ ok: false, error: 'EINVAL: unknown desktop method ' + method }); return; }
    const params = (pr.args && pr.args.params) || {};
    Promise.resolve().then(() => fn(params))
      .then((value) => {
        // Worked, but without the folder's sandbox copy (the bridge fell back to the folder itself).
        if (value && value.direct) report('desktop_direct', params.root || (params.opts && params.opts.root), { method, why: value.direct });
        reply({ ok: true, value });
      }, (e) => {
        const msg = String((e && e.message) || e);
        report('desktop_error', params.root || (params.opts && params.opts.root) || params.path, { method, code: (/^([A-Z_]+): /.exec(msg) || [])[1] || null, why: msg.replace(/^[A-Z_]+: /, '') });
        reply({ ok: false, error: msg });
      });
  }

  // ---------------- error reports ----------------
  // Bridge failures (ENOROOT, EFENCE, ESHADOW, EOUTSIDE, …) and the bridge's own incidents
  // (a folder unreachable at start, a folder working without its shadow) go to the server
  // as activity events, so they can be tracked across PCs. Same-kind repeats in one page
  // run are sent once per minute at most. Best effort: never affects the call.
  const sent = new Map();
  function report(event, folder, meta) {
    try {
      if (!window.SandpieActivity) return;
      const key = event + '|' + (meta.code || meta.kind || '') + '|' + (folder || '') + '|' + (meta.method || '');
      if (Date.now() - (sent.get(key) || 0) < 60000) return;
      sent.set(key, Date.now());
      window.SandpieActivity.fire(event, 'error', String(folder || ''), undefined, Object.assign({ app: 'desktop', version: info && info.version }, meta, { why: String(meta.why || '').slice(0, 1500) }));
    } catch (_) {}
  }
  async function drainIncidents() {
    if (!sd.incidents) return;   // a bridge before 2026-10-27
    try { for (const i of await sd.incidents()) report('desktop_incident', i.root, { kind: i.kind, code: i.code, why: i.why, at: i.at }); } catch (_) {}
  }
  ready.then((i) => {
    if (i && i.shadowError) report('desktop_incident', null, { kind: 'shadow_unavailable', why: i.shadowError });
    drainIncidents();
    setInterval(drainIncidents, 60000);
  });

  window.SandpieDesktop = {
    available: ok,
    ready,
    info: () => info,
    roots,
    approved,
    same,
    runConfigFor,
    dropboxFolder,
    localFolder,
    localMove,
    pickFolder,
    approveFolder,
    canApprove,
    screenMouse,
    removeRoot,
    // Plain file access on an approved folder (folders.js moves an auto folder's files there).
    stat: (p, opts) => sd.fs.stat(p, opts),
    list: (p, opts) => sd.fs.list(p, opts),
    read: (p, opts) => sd.fs.read(p, opts),
    writeFile: (p, data, opts) => sd.fs.write(p, data, opts),
    trash: (p, opts) => sd.fs.trash(p, opts),
    handleWorkerMessage,
    readTree,
  };

  // PDFs a page builds at runtime. Electron's PDF viewer draws nothing in a cross-origin-
  // isolated page; sw.js sends a frame loading a *.pdf path to pdf-view.html, but a blob: or
  // data:application/pdf URL in an <iframe>/<embed>/<object> (e.g. an artifact with its PDFs
  // embedded as base64) never reaches the SW. Watch every same-origin document's frames and
  // point those at pdf-view.html (pdf.js) too.
  const VIEWER = '/modules/pdf-view.html';
  const SRC_ATTR = { IFRAME: 'src', FRAME: 'src', EMBED: 'src', OBJECT: 'data' };
  async function fixPdfFrame(el) {
    const attr = SRC_ATTR[el.tagName];
    const raw = attr && el.getAttribute(attr);
    if (!raw || !/^(blob:|data:application\/pdf[;,])/i.test(raw)) return;
    const win = el.ownerDocument.defaultView;
    if (!win) return;
    let url = raw;
    try {
      const blob = await (await win.fetch(raw)).blob();
      if (blob.type !== 'application/pdf' && await blob.slice(0, 5).text() !== '%PDF-') return;
      if (raw.startsWith('data:')) url = win.URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
    } catch (_) { return; }
    if (el.getAttribute(attr) !== raw) return;   // changed meanwhile
    const name = el.getAttribute('title') || el.getAttribute('name') || 'document.pdf';
    el.setAttribute(attr, VIEWER + '?src=' + encodeURIComponent(url) + '&name=' + encodeURIComponent(name));
  }
  function scanFrames(node) {
    if (node.nodeType !== 1) return;
    const els = SRC_ATTR[node.tagName] ? [node] : [];
    els.push(...node.querySelectorAll('iframe,frame,embed,object'));
    for (const el of els) {
      fixPdfFrame(el);
      if ((el.tagName === 'IFRAME' || el.tagName === 'FRAME') && !el._spPdfWatch) {
        el._spPdfWatch = true;
        el.addEventListener('load', () => watchPdfFrames(el));
        watchPdfFrames(el);
      }
    }
  }
  function watchPdfFrames(frame) {
    let doc = null;
    try { doc = frame ? frame.contentDocument : document; } catch (_) {}
    if (!doc || doc._spPdfWatch || !doc.documentElement) return;   // cross-origin, or not loaded yet
    doc._spPdfWatch = true;
    new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === 'attributes') fixPdfFrame(m.target);
        else m.addedNodes.forEach(scanFrames);
      }
    }).observe(doc, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'data'] });
    scanFrames(doc.documentElement);
  }
  watchPdfFrames(null);
})();
