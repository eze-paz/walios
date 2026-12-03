// sandpie /modules/secrets-worker.js — the tools worker's side of the secrets system.
// importScripts'd by sandpie-worker.js right after secrets-scan.js. Classic script:
// it calls the worker's own top-level functions (runTool, normFilesPath, _pcFolder,
// _pcPath, _cfFolder) at call time, through the shared global scope of classic scripts.
//
// The page holds the vault (modules/secrets.js: encrypted records, the key) and sends
// the decrypted list here with {type:'secrets-config'}. This file never persists
// anything: what it finds goes back to the page as {type:'secrets-register'}.
//
// What happens around every tool call (runTool → prepare, runToolGuarded → result):
//   - shell / run_walios / run_python: {{secret:NAME}} placeholders in the arguments
//     are replaced with the real value just before the tool runs, and a secret whose
//     NAME the script mentions is also set as an environment variable (walios,
//     run_python and the desktop shell). Nothing records the substituted arguments.
//   - host binding (walios, run_python): a run that uses a secret with known hosts may
//     only open connections to those hosts — the walios network bridge refuses the
//     rest (walios/wisp-worker.js, {t:'policy'}). The desktop shell can't be checked
//     that way; there a command that names a host outside the secret's hosts gets a
//     warning in its result.
//   - git in walios and the desktop shell: when a script runs git and a GitHub token
//     is saved, git gets it for GitHub hosts only (gitCredEnv).
//   - write_file / edit_file: a placeholder is written back as the real value ONLY
//     when that secret was read from this same file (a round trip). Anywhere else a
//     file gets the placeholder text.
//   - every tool result: known values (and their encodings) become placeholders; new
//     ones the scanner finds are registered and redacted. Tools that bring in other
//     people's text (read_url, web_search, plugin tools) redact without registering.
//     A result saying the credential was rejected (401, "bad credentials") marks the
//     secrets that run used as maybe expired.
//   - the vault folder itself can't be read with the file tools.
//   - if the scrub itself fails, the result is withheld (fail closed).
(function () {
  'use strict';
  const SCAN = self.SandpieSecretScan;
  const VAULT = 'sandpie/secrets/vault';
  const st = { list: [], byName: new Map(), ignore: new Set(), locs: new Map(), status: new Map() };

  function configure(d) {
    const all = (Array.isArray(d && d.secrets) ? d.secrets : []).filter(s => s && s.name && typeof s.value === 'string' && s.value);
    const rec = (s) => ({ name: s.name, value: s.value, fingerprint: s.fingerprint || '', kind: s.kind || '', hosts: Array.isArray(s.hosts) ? s.hosts : [], created: s.created || 0, ephemeral: !!s.ephemeral });
    // Aliases (old placeholder-of-a-placeholder records, secrets.js resolveAlias) carry
    // their root's value: they fill in old {{secret:ALIAS}} text but never redact.
    const list = all.filter(s => !s.alias);
    st.list = list.map(rec);
    st.byName = new Map(st.list.map(s => [s.name, s]));
    for (const s of all) if (s.alias && !st.byName.has(s.name)) st.byName.set(s.name, rec(s));
    st.ignore = new Set(Array.isArray(d && d.ignore) ? d.ignore : []);
    st.locs = new Map();
    st.status = new Map();
    for (const s of list) if (Array.isArray(s.locs) && s.locs.length) st.locs.set(s.name, new Set(s.locs));
    for (const s of all) if (s.status && !st.status.has(s.name)) st.status.set(s.name, s.status);   // aliases carry their root's
  }

  // Where a tool's file lives, as one comparable key. Same rule for reads and writes.
  function locKey(ctx, path) {
    if (path == null || path === '') return '';
    const n = (x) => String(x).replace(/\\/g, '/').replace(/\/+$/, '');
    const pc = _pcFolder(ctx);
    if (pc) { const p = _pcPath(path, pc); return 'pc:' + n(/^[A-Za-z]:[\\/]|^\\\\|^\//.test(p) ? p : n(pc) + '/' + p); }
    const cf = _cfFolder(ctx);
    if (cf) return 'cloud:' + (cf.team ? 'team' : 'home') + ':' + n(cf.path) + '/' + String(path).replace(/^\/+/, '');
    return 'ws:' + normFilesPath(path);
  }

  // To the page. items: new finds (with value), source-only updates, {name, status},
  // or {name, dropLoc}.
  function register(items) {
    if (!items.length) return;
    for (const it of items) {
      if (it.value && !st.byName.has(it.name)) {
        const rec = { name: it.name, value: it.value, fingerprint: it.fingerprint || '', kind: it.kind || '', hosts: it.hosts || [], created: Date.now(), ephemeral: !!(self.SandpieSecretScan && SandpieSecretScan.isEphemeral(it.kind)) };
        st.list.push(rec); st.byName.set(rec.name, rec);
      }
      if (it.source && it.source.loc) { if (!st.locs.has(it.name)) st.locs.set(it.name, new Set()); st.locs.get(it.name).add(it.source.loc); }
      if (it.dropLoc && st.locs.has(it.name)) st.locs.get(it.name).delete(it.dropLoc);
      if (it.status) st.status.set(it.name, it.status);
    }
    try { self.postMessage({ type: 'secrets-register', items }); } catch (_) {}
  }

  function deepMap(v, fn) {
    if (typeof v === 'string') return fn(v);
    if (Array.isArray(v)) return v.map(x => deepMap(x, fn));
    if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = deepMap(v[k], fn); return o; }
    return v;
  }
  function strings(v, out) {
    out = out || [];
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(x => strings(x, out));
    else if (v && typeof v === 'object') Object.keys(v).forEach(k => strings(v[k], out));
    return out;
  }
  const lookup = (n) => { const s = st.byName.get(n); return s ? s.value : null; };
  const nameRe = (n) => new RegExp('(^|[^A-Za-z0-9_])' + n + '(?![A-Za-z0-9_])');

  // The run-time facts for one exec call, kept on ctx: used names, env, host policy.
  function runFacts(ctx, texts, used, missing) {
    const env = {};
    const joined = texts.join('\n');
    // A secret whose NAME the script mentions becomes an env var: os.environ["NAME"], $NAME.
    for (const s of st.list) if (joined.includes(s.name) && nameRe(s.name).test(joined)) { env[s.name] = s.value; used.add(s.name); }
    let allow = null;
    for (const n of used) { const s = st.byName.get(n); if (s && s.hosts && s.hosts.length) allow = (allow || []).concat(s.hosts); }
    if (ctx) {
      ctx._secUsed = used; ctx._secMissing = missing && missing.size ? missing : null;
      ctx._secEnv = env; ctx._secAllow = allow ? [...new Set(allow)] : null; ctx._secCmd = joined;
    }
    return { env, allow };
  }
  // git with the most recently saved GitHub token, for GitHub hosts only.
  // walios: a credential helper (git asks it per host, so host-bound by construction).
  // The desktop shell (Windows): commands run at low integrity, where Git for Windows'
  // sh.exe — which git runs every credential helper and askpass through — dies at start
  // (NtCreateDirectoryObject: access denied). So no helper there: the token goes as an
  // Authorization header that git sends to https://github.com/ only (http.<url>.extraHeader).
  function gitCredEnv(ctx, texts, name) {
    if (!/(^|[\s;&|(])git(\s|$)/m.test(texts.join('\n'))) return;
    const gh = st.list.filter(s => s.kind === 'github_token').sort((a, b) => (a.created || 0) - (b.created || 0)).pop();
    if (!gh || !ctx) return;
    if (name === 'shell') {
      Object.assign(ctx._secEnv || (ctx._secEnv = {}), {
        GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader',
        GIT_CONFIG_VALUE_0: 'Authorization: Basic ' + btoa('x-access-token:' + gh.value),
      });
      ctx._secCred = gh.name;
      return;
    }
    const helper = '!f() { test "$1" = get || exit 0; h=; while IFS== read -r k v; do [ "$k" = host ] && h="$v"; done; '
      + 'case "$h" in github.com|*.github.com|*.githubusercontent.com) echo username=x-access-token; echo "password=$SANDPIE_GITCRED_GITHUB";; esac; }; f';
    Object.assign(ctx._secEnv || (ctx._secEnv = {}), {
      SANDPIE_GITCRED_GITHUB: gh.value, GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: helper,
    });
    ctx._secCred = gh.name;
  }

  const EXEC = new Set(['shell', 'run_walios', 'walios', 'run_python', 'pyodide']);
  // Called by runTool AFTER the folder containment resolved the paths. → { args } | { error }
  function prepare(name, args, ctx) {
    if (ctx) { ctx._secArgs = args; ctx._secMissing = null; ctx._secUsed = null; ctx._secEnv = null; ctx._secAllow = null; ctx._secCmd = ''; ctx._secCred = null; ctx._secRefused = null; }
    let a = args || {};
    // Path recovery: a path that came back redacted ({{secret:NAME}} inside it —
    // pre-guard transcripts, or any guard edge) must still resolve to the real
    // file. Expand placeholders in PATH arguments only, before anything keys off
    // the path; content fields keep the round-trip rule below. Unknown names
    // stay literal, so the open fails with a plain ENOENT on that path.
    if (a.path != null && typeof a.path === 'string' && a.path.includes('{{secret:') && st.list.length) {
      const r = SCAN.substitute(a.path, lookup);
      if (r.text !== a.path) a = Object.assign({}, a, { path: r.text });
    }
    if ((name === 'read_file' || name === 'load_image') && a.path != null) {
      const k = locKey(ctx, a.path);
      if (k === 'ws:' + VAULT || k.startsWith('ws:' + VAULT + '/')) return { error: "Refused: sandpie's secret vault can't be read. Use secrets({action:'list'}) to see the saved names, and put {{secret:NAME}} where a value is needed." };
    }
    if (!st.list.length) return { args };
    if (EXEC.has(name)) {
      const missing = new Set(), used = new Set();
      const texts = strings(args);
      const out = deepMap(args, (s) => { if (!s.includes('{{secret:')) return s; const r = SCAN.substitute(s, lookup); r.missing.forEach(m => missing.add(m)); r.used.forEach(u => used.add(u)); return r.text; });
      runFacts(ctx, texts, used, missing);
      if (name === 'run_walios' || name === 'walios' || name === 'shell') gitCredEnv(ctx, texts, name);
      return { args: out };
    }
    if ((name === 'write_file' || name === 'edit_file') && a.path != null) {
      const k = locKey(ctx, a.path);
      const here = (n) => { const l = st.locs.get(n); return l && l.has(k) ? lookup(n) : null; };
      const out = Object.assign({}, a);
      for (const f of ['content', 'old_str', 'new_str']) if (typeof out[f] === 'string' && out[f].includes('{{secret:')) out[f] = SCAN.substitute(out[f], here).text;
      return { args: out };
    }
    return { args: a };
  }
  // A saved script the tool reads itself (run_python {path}): same treatment as code.
  function fill(text, ctx) {
    if (!st.list.length || typeof text !== 'string') return text;
    const missing = (ctx && ctx._secMissing) || new Set(), used = (ctx && ctx._secUsed) || new Set();
    const r = SCAN.substitute(text, lookup);
    r.missing.forEach(m => missing.add(m)); r.used.forEach(u => used.add(u));
    const prevEnv = (ctx && ctx._secEnv) || {};
    runFacts(ctx, [text, (ctx && ctx._secCmd) || ''], used, missing);
    if (ctx) ctx._secEnv = Object.assign({}, prevEnv, ctx._secEnv);
    return r.text;
  }

  // How a tool's output is treated: 'read' (the user's own file → register with its
  // location), 'output' (command output → register), 'foreign' (redact only), 'skip'.
  const MODE = {
    read_file: 'read', load_skill: 'read', list_files: 'read', search: 'read',
    shell: 'output', run_walios: 'output', walios: 'output', run_python: 'output', pyodide: 'output', html_console: 'output',
    read_url: 'foreign', web_search: 'foreign',
    write_todos: 'skip', scratch: 'skip', respond: 'skip', secrets: 'skip',
  };
  function modeFor(name) {
    if (MODE[name]) return MODE[name];
    try { if (typeof _pluginTools !== 'undefined' && _pluginTools.has(name)) return 'foreign'; } catch (_) {}
    return 'output';
  }
  // An image a tool loads (load_image) is checked by the page: OCR, then the parts that
  // read as a secret are blacked out (secrets.js redactImageDataUrl). Best effort: no
  // answer in 45 s → the image goes as it is.
  const _ocrWait = new Map(); let _ocrSeq = 0;
  self.addEventListener('message', (e) => { const d = e.data; if (d && d.type === 'secrets-ocr-reply') { const w = _ocrWait.get(d.id); if (w) { _ocrWait.delete(d.id); w(d); } } });
  function ocr(dataUrl) {
    return new Promise((res) => {
      const id = ++_ocrSeq;
      const t = setTimeout(() => { _ocrWait.delete(id); res({ dataUrl, names: [] }); }, 45000);
      _ocrWait.set(id, (d) => { clearTimeout(t); res(d); });
      try { self.postMessage({ type: 'secrets-ocr-request', id, dataUrl }); } catch (_) { clearTimeout(t); _ocrWait.delete(id); res({ dataUrl, names: [] }); }
    });
  }
  const REFUSED_RE = /connection refused|econnrefused|failed to connect|couldn't connect|could not connect|network is unreachable|errno 111/i;

  async function result(name, out, ctx) {
    if (!out || typeof out.result !== 'string') return out;
    const mode = modeFor(name);
    let text = out.result;
    const notes = [];
    if (out.image && typeof out.image.dataUrl === 'string' && out.image.dataUrl.startsWith('data:image/')) {
      const r = await ocr(out.image.dataUrl);
      if (r && r.dataUrl && r.dataUrl !== out.image.dataUrl) {
        out = Object.assign({}, out, { image: Object.assign({}, out.image, { dataUrl: r.dataUrl }), _secImage: true });
        notes.push('[secrets: text in this image looked like a secret and was blacked out before you saw it.]');
      }
    }
    const used = (ctx && ctx._secUsed) ? new Set(ctx._secUsed) : new Set();
    if (ctx && ctx._secCred) used.add(ctx._secCred);
    // Rejected / accepted credential (before redaction: the patterns never include values).
    if (used.size && EXEC.has(name)) {
      if (SCAN.AUTH_FAIL_RE.test(text)) {
        register([...used].map(n => ({ name: n, status: 'maybe-expired' })));
        notes.push('[secrets: the service rejected the credential — ' + [...used].map(n => '{{secret:' + n + '}}').join(', ') + " may be expired or revoked. Once you have confirmed it no longer works, delete it (secrets({action:'delete', name})) so it is not tried again. Tell the user; they can replace it by sending the new one.]");
      } else {
        const back = [...used].filter(n => st.status.get(n) === 'maybe-expired');
        if (back.length) register(back.map(n => ({ name: n, status: 'ok' })));
      }
      const refused = (ctx && Array.isArray(ctx._secRefused)) ? [...new Set(ctx._secRefused)] : [];
      if (ctx && ctx._secAllow && (name === 'run_walios' || name === 'walios' || name === 'run_python' || name === 'pyodide') && (refused.length || REFUSED_RE.test(text)))
        notes.push('[secrets: this run used ' + [...(ctx._secUsed || [])].map(n => '{{secret:' + n + '}}').join(', ') + ', so it could only connect to ' + ctx._secAllow.join(', ') + '. ' + (refused.length ? 'Refused on purpose: ' + refused.join(', ') + '.' : 'A connection elsewhere was refused on purpose.') + ' Run other network steps in a separate call that does not use the secret.]');
      if (name === 'shell' && ctx && ctx._secAllow) {
        const odd = SCAN.hostsIn(ctx._secCmd).filter(h => !SCAN.hostAllowed(h, ctx._secAllow));
        if (odd.length) notes.push('[secrets: WARNING — this command used ' + [...(ctx._secUsed || [])].map(n => '{{secret:' + n + '}}').join(', ') + ' (meant for ' + ctx._secAllow.join(', ') + ') and also names ' + odd.join(', ') + '. If that was not the user\'s intent, stop and tell them.]');
      }
    }
    if (mode !== 'skip' && text) {
      // KEY=VALUE guesses are saved only from a credentials file the model reads (.env,
      // credentials, *.pem…); in code, logs and other output they are just hidden.
      const credRead = mode === 'read' && ctx && ctx._secArgs && SCAN.isCredFile(ctx._secArgs.path);
      const r = await SCAN.process(text, st.list, { ignore: st.ignore, register: mode !== 'foreign', guesses: credRead ? 'save' : 'hide' });
      text = r.text;
      if (mode !== 'foreign') {
        const conv = (ctx && ctx._conversation_file_name) || '';
        const args = (ctx && ctx._secArgs) || {};
        const loc = (name === 'read_file' && args.path != null) ? locKey(ctx, args.path) : '';
        const source = { via: mode === 'read' ? 'tool-read' : 'tool-output', tool: name, conv, at: Date.now() };
        if (loc) source.loc = loc;
        const items = r.found.map(f => Object.assign({}, f, { source }));
        if (loc) for (const n of r.used) if (!r.found.some(f => f.name === n)) items.push({ name: n, source });
        register(items);
      }
    }
    const missing = ctx && ctx._secMissing;
    if (missing && missing.size) notes.push('[secrets: no saved secret named ' + [...missing].join(', ') + " — the placeholder was passed through unchanged. secrets({action:'list'}) shows the saved names.]");
    if (notes.length) text += '\n' + notes.join('\n');
    if (ctx) { ctx._secMissing = null; ctx._secUsed = null; ctx._secEnv = null; ctx._secAllow = null; ctx._secCred = null; ctx._secRefused = null; }
    return (text === out.result && !out._secImage) ? out : Object.assign({}, out, { result: text });
  }

  // ---- the secrets tool ----------------------------------------------------------
  const rawOf = (readResult) => {
    // read_file returns "<path> — N lines…\n1\t…\n2\t…" (or an error / UNCHANGED stub)
    const s = String(readResult || '');
    if (/^Error:|^Refused:/.test(s) || / — UNCHANGED since/.test(s.split('\n')[0])) return null;
    const lines = s.split('\n').slice(1);
    if (lines.length && /^…\[truncated/.test(lines[lines.length - 1])) return null;
    return lines.map(l => l.replace(/^\d+\t/, '')).join('\n');
  };
  const STATUS_TXT = { 'maybe-expired': 'MAY BE EXPIRED (a service rejected it)', expired: 'EXPIRED' };
  async function tool(args, ctx) {
    const a = args || {};
    const action = String(a.action || 'list');
    const convOf = () => (ctx && ctx._conversation_file_name) || '';
    if (action === 'list') {
      // Short-lived session tokens (JWT / Bearer) still fill in where their placeholder
      // appears, but they are not the user's saved credentials: not listed.
      const keep = st.list.filter(s => !s.ephemeral);
      if (!keep.length) return { result: 'No secrets saved yet. Secrets are saved automatically when the user sends one or a file you read contains one.' };
      const rows = keep.map(s => {
        const locs = st.locs.get(s.name); const stt = STATUS_TXT[st.status.get(s.name)];
        return '- {{secret:' + s.name + '}} — ' + (s.kind || 'secret') + (s.hosts && s.hosts.length ? '; only for ' + s.hosts.join(', ') : '') + (locs && locs.size ? '; also in ' + [...locs].slice(0, 3).join(', ') : '') + (stt ? '; ' + stt : '');
      });
      return { result: rows.length + ' saved secret' + (rows.length === 1 ? '' : 's') + ' (values are never shown to you; NAME also works as an environment variable in run_walios / shell — $env:NAME in PowerShell):\n' + rows.join('\n') };
    }
    if (action === 'delete') {
      // Have it or delete it: no half-dead state. The record leaves the vault; text
      // already written with its placeholder keeps the placeholder.
      const n = String(a.name || '').replace(/^\{\{secret:|\}\}$/g, '').trim();
      if (!n) return { result: "Error: delete needs `name`: the secret's NAME (from 'list')." };
      if (!st.byName.has(n)) return { result: 'Error: no saved secret named ' + n + ". secrets({action:'list'}) shows the saved names." };
      const locs = [...(st.locs.get(n) || [])];
      st.list = st.list.filter(s => s.name !== n); st.byName.delete(n); st.locs.delete(n); st.status.delete(n);
      register([{ name: n, remove: true }]);
      return { result: 'Deleted {{secret:' + n + '}}: it is no longer saved, filled in, set as an environment variable or used by git.' + (locs.length ? ' Its value is still in ' + locs.slice(0, 3).join(', ') + ': reading that file saves it again, so tell the user to remove or replace it there.' : '') };
    }
    if (action === 'add') {
      if (!a.path) return { result: "Error: add needs `path`: the file that holds the secret." };
      const read = await runTool('read_file', { path: a.path, force: true }, ctx);
      const raw = rawOf(read && read.result);
      if (raw == null) return { result: 'Error: could not read ' + a.path + ' as text' + (read && /^Error|^Refused/.test(read.result) ? ': ' + read.result : '') + '.' };
      const loc = locKey(ctx, (ctx && ctx._secArgs && ctx._secArgs.path) || a.path);
      const source = { via: 'tool-read', tool: 'secrets', conv: convOf(), at: Date.now(), loc };
      const r = await SCAN.process(raw, st.list, { ignore: st.ignore, guesses: 'save' });   // the user pointed at this file
      let items = r.found.map(f => Object.assign({}, f, { source }));
      for (const n of r.used) if (!r.found.some(f => f.name === n)) items.push({ name: n, source });
      if (!items.length) {
        // No known format: a small file holding one value IS the secret (a token file).
        const v = raw.trim();
        if (v.length < 6 || v.length > 4096 || (v.split('\n').length > 3 && !/PRIVATE KEY/.test(v))) return { result: 'Nothing in ' + a.path + ' looks like a secret, and it is not a small single-value file.' };
        const fp = await SCAN.fingerprint(v);
        const base = String(a.name || String(a.path).split(/[\\/]/).pop().replace(/\.[^.]+$/, '') || 'secret');
        const name = SCAN.nameFor('config_value', fp, base);
        items = [{ name, kind: 'file', value: v, fingerprint: fp, hosts: [], source }];
      }
      register(items);
      return { result: 'Saved ' + items.map(i => '{{secret:' + i.name + '}}').join(', ') + ' from ' + a.path + '. The file was not changed or moved.' };
    }
    if (action === 'materialize' || action === 'strip') {
      if (!a.path) return { result: 'Error: ' + action + ' needs `path`.' };
      const p = String(a.path);
      if (action === 'materialize' && (/(^|\/)(sandpie|artifacts)(\/|$)/i.test(p.replace(/^\/?files\//, '')) || /\.(html?|svg)$/i.test(p))) return { result: "Refused: real values are only written into project files — never into artifacts, web pages or sandpie's own data." };
      const read = await runTool('read_file', { path: p, force: true }, ctx);
      const raw = rawOf(read && read.result);
      if (raw == null) return { result: 'Error: could not read ' + p + ' as text.' };
      const loc = locKey(ctx, (ctx && ctx._secArgs && ctx._secArgs.path) || p);
      if (action === 'materialize') {
        const names = SCAN.placeholders(raw).filter(n => st.byName.has(n));
        if (!names.length) return { result: 'No known {{secret:NAME}} placeholders in ' + p + '.' };
        const filled = SCAN.substitute(raw, lookup).text;
        const w = await runTool('write_file', { path: p, content: filled, overwrite: true }, ctx);
        if (w && /^Error|^Refused/.test(String(w.result))) return { result: 'Error writing ' + p + ': ' + w.result };
        register(names.map(n => ({ name: n, source: { via: 'materialize', conv: convOf(), at: Date.now(), loc } })));
        return { result: 'Wrote the real value' + (names.length === 1 ? '' : 's') + ' of ' + names.map(n => '{{secret:' + n + '}}').join(', ') + ' into ' + p + '. When you read it back you will see placeholders again.' };
      }
      // strip: put placeholders back in the file (before sharing it, say). The file stops
      // being a place the secret lives, so later edits keep the placeholder too.
      const r = await SCAN.process(raw, st.list, { ignore: st.ignore, guesses: 'save' });
      if (!r.used.size) return { result: 'No secret values in ' + p + '; nothing to strip.' };
      if (r.found.length) register(r.found.map(f => Object.assign({}, f, { source: { via: 'tool-read', tool: 'secrets', conv: convOf(), at: Date.now() } })));
      const drops = [...r.used].map(n => ({ name: n, dropLoc: loc }));
      for (const d of drops) if (st.locs.has(d.name)) st.locs.get(d.name).delete(loc);
      const w = await runTool('write_file', { path: p, content: r.text, overwrite: true }, ctx);
      if (w && /^Error|^Refused/.test(String(w.result))) return { result: 'Error writing ' + p + ': ' + w.result };
      register(drops);
      return { result: 'Replaced ' + [...r.used].map(n => '{{secret:' + n + '}}').join(', ') + ' with placeholders in ' + p + '. The values stay saved in the vault.' };
    }
    return { result: "Error: unknown action. Use 'list', 'add', 'delete', 'materialize' or 'strip'." };
  }

  self.SandpieSecretsWorker = { configure, prepare, fill, result, tool, locKey, ocr, _state: st };
})();
