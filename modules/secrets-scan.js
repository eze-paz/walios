// sandpie /modules/secrets-scan.js — SandpieSecretScan: finds secrets in text and
// swaps them for placeholders. Pure string work, no storage, no network.
//
// CLASSIC script, loaded in BOTH the page (sandpie.html, before secrets.js) and the
// tools worker (importScripts in sandpie-worker.js), so both sides redact the same
// way and name the same value the same way.
//
// A secret is shown to the model only as a placeholder: {{secret:NAME}}. NAME is
// derived from the kind and the value's fingerprint (GITHUB_TOKEN_3f9a), so the page
// and the worker name a value identically without talking to each other, and the
// same value always gets the same name. Third-party values that are not registered
// (found in a web page, an email) become {{redacted:KIND}}.
//
// Deterministic only: known token formats, secret-looking keys in config text, and
// credentials in URLs and Authorization headers. A password written in plain prose
// is NOT caught (by design: there is no reliable way to tell it from a word).
(function (root) {
  'use strict';

  const PLACEHOLDER_RE = /\{\{secret:([A-Z0-9_]{2,80})\}\}/g;
  const REDACTED_RE = /\{\{redacted:[a-z_]{2,40}\}\}/g;
  const MIN_GLOBAL = 8;   // shorter values are only redacted where context says "password"

  // kind → [NAME base, default hosts the value may be sent to]
  const KINDS = {
    github_token:     ['GITHUB_TOKEN', ['github.com', 'api.github.com', '*.githubusercontent.com']],
    anthropic_key:    ['ANTHROPIC_API_KEY', ['api.anthropic.com']],
    openrouter_key:   ['OPENROUTER_API_KEY', ['openrouter.ai']],
    openai_key:       ['OPENAI_API_KEY', ['api.openai.com']],
    slack_token:      ['SLACK_TOKEN', ['slack.com', '*.slack.com']],
    aws_access_key:   ['AWS_ACCESS_KEY_ID', ['*.amazonaws.com']],
    aws_secret_key:   ['AWS_SECRET_ACCESS_KEY', ['*.amazonaws.com']],
    google_api_key:   ['GOOGLE_API_KEY', ['*.googleapis.com']],
    stripe_key:       ['STRIPE_KEY', ['api.stripe.com']],
    dropbox_token:    ['DROPBOX_TOKEN', ['*.dropboxapi.com', '*.dropbox.com']],
    twilio_key:       ['TWILIO_API_KEY', ['api.twilio.com']],
    private_key:      ['PRIVATE_KEY', []],
    jwt:              ['JWT', []],
    bearer_token:     ['BEARER_TOKEN', []],
    url_password:     ['URL_PASSWORD', []],
    password:         ['PASSWORD', []],
    config_value:     ['SECRET', []],   // NAME comes from the config key instead
    file:             ['SECRET', []],   // a whole small file (secrets({action:'add'}))
  };

  const PEM_SRC = '-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY-----(?:[A-Za-z0-9+/=\\s]|\\\\[rn]|Proc-Type:[^\\n\\\\]*|DEK-Info:[^\\n\\\\]*){20,}?-----END \\2PRIVATE KEY-----';
  const PEM_WHOLE = new RegExp('^(' + PEM_SRC + ')$');
  // ---- known formats: [kind, regex with ONE capture group = the value] --------
  // Order matters: more specific prefixes first (sk-ant- / sk-or- before sk-).
  const FORMATS = [
    // The body must be a PEM body (base64, whitespace, read_file line numbers, JSON-escaped
    // \n, Proc-Type/DEK-Info headers) and END must name the same kind as BEGIN. A Python
    // script with a `-----BEGIN RSA PRIVATE KEY-----(.*?)-----` regex and an f-string
    // writing `-----END OPENSSH PRIVATE KEY-----` 30 lines later was once saved as a key.
    ['private_key',    new RegExp('(' + PEM_SRC + ')', 'g')],
    ['github_token',   /\b(github_pat_[A-Za-z0-9_]{50,255})\b/g],
    ['github_token',   /\b(gh[pousr]_[A-Za-z0-9]{36,255})\b/g],
    ['anthropic_key',  /\b(sk-ant-[A-Za-z0-9_-]{30,})/g],
    ['openrouter_key', /\b(sk-or-v1-[A-Fa-f0-9]{48,})\b/g],
    ['openai_key',     /\b(sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,})/g],
    ['slack_token',    /\b(xox[abposre]-[A-Za-z0-9-]{10,})/g],
    ['aws_access_key', /\b((?:AKIA|ASIA)[A-Z0-9]{16})\b/g],
    ['google_api_key', /\b(AIza[0-9A-Za-z_-]{35})(?![0-9A-Za-z_-])/g],
    ['stripe_key',     /\b((?:sk|rk)_live_[0-9A-Za-z]{24,})\b/g],
    ['dropbox_token',  /\b(sl\.[A-Za-z0-9_-]{100,})/g],
    ['twilio_key',     /\b(SK[0-9a-f]{32})\b/g],
    ['jwt',            /\b(eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,})(?![A-Za-z0-9_-])/g],
  ];
  // Contextual: the value follows a marker. [kind, regex, capture index]
  const CONTEXT = [
    ['aws_secret_key', /aws_secret_access_key["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/gi, 1],
    ['bearer_token',   /\bBearer\s+([A-Za-z0-9._~+/-]{20,}=*)/g, 1],
    ['bearer_token',   /\bAuthorization["']?\s*[:=]\s*["']?token\s+([A-Za-z0-9._~+/-]{20,}=*)/gi, 1],
    ['bearer_token',   /\bAuthorization["']?\s*[:=]\s*["']?Basic\s+([A-Za-z0-9+/]{12,}={0,2})/gi, 1],
    ['url_password',   /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:@/'"<>]{1,128}:([^\s@/'"<>]{4,256})@[A-Za-z0-9.-]+/gi, 1],
  ];
  // KEY = VALUE / "key": "value" in config text, env files, code, commands.
  const KV_RE = /(?:^|[\s,{;(\[])["']?((?:[A-Za-z][A-Za-z0-9_.-]{0,60}?)?(?:token|secret|passw(?:or)?d|pwd|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?key|credential)s?)["']?\s*[:=]\s*(["']?)([^\s"'`,;{}()<>\[\]]{6,512})\2/gim;
  const PASSWORDISH = /passw(?:or)?d|pwd/i;
  const STOP_VALUES = /^(true|false|null|none|nil|undefined|yes|no|on|off|required|optional|string|number|boolean|object|secret|password|token|changeme|example|test|xxx+|\*+|•+|\.\.\.|redacted|hidden|empty|default|your[_-].*|<.*>|\$\{.*\}|\$\(.*|\$[A-Z_]+|%[A-Z_]+%|process\.env.*|os\.environ.*|env\..*|getenv.*)$/i;

  // A NAME, not a value: an all-caps identifier with underscores is a secret's own name
  // (GITHUB_TOKEN_855D — sandpie's names look exactly like this) or an env var name.
  // `tokens: GITHUB_TOKEN_855D` in a note once saved the NAME as a new secret, and from
  // then on every mention of that name was redacted ({{secret:{{secret:TOKENS_A653}}}}).
  const NAME_LIKE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
  // An @ means an email or user@host identifier, never a credential value.
  // `msgraph_tokens = name.surname@domain.com` (one line per account in the
  // Microsoft 365 tokens file) once saved 19 account emails as MSGRAPH_TOKENS_*
  // secrets, and from then on every mention of those people's emails in any chat,
  // file or command became a placeholder (found 2026-11-18). Err on the side of
  // NOT masking: only clear token formats are credentials.
  // Keys whose values are public by definition (.NET assembly PublicKeyToken=b77a5c561934e089).
  const PUBLIC_KEY_RE = /publickeytoken/i;
  // A filesystem path, not a value. `pwd: C:\Users\MarcRuiz\GasN2 Dropbox\…` (pwd =
  // working directory) once saved `C:\Users\MarcRuiz\GasN2` as a PASSWORD, and from then
  // on every path under that user's Dropbox became {{secret:PWD_…}} Dropbox\… → ENOENT.
  // Drive letter, UNC, home, relative or absolute POSIX path.
  const PATH_LIKE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\\s]|~[\\/]|\.{0,2}[\\/])/;
  // LLM token COUNTS, not credentials: completion_tokens, max_tokens, promptTokens…
  // (`completion_tokens: ev.completion_tokens|0` was once saved as COMPLETION_TOKENS_*).
  const COUNT_KEY = /(?:max|min|prompt|completion|input|output|total|cached?|reasoning|thinking|num|used|remaining|context|generated|response|request)[_.-]?tokens?$/i;
  // A code expression, not a value: a.b followed by an operator (a.b|0, a.b||c, a?.b??c).
  const CODE_EXPR = /^[A-Za-z_$][\w$]*(?:\??\.[\w$]+)+\s*(?:\|\|?|&&|\?\?|[-+*\/%!=<>?:])/;
  // A record saved by an older scanner that this one would not save: it must not redact
  // (and is hidden). Only the shape rules that were tightened are re-applied (not the
  // length/entropy heuristics, which would also hide real values the user saved).
  // { name, kind, value } → true when the value is not a secret.
  function notASecret(r) {
    if (!r || r.value == null) return false;
    const v = String(r.value);
    if (NAME_LIKE.test(v)) return true;
    if (v.includes('@')) return true;   // an email once saved as a secret stops redacting
    if (r.kind === 'private_key') return !PEM_WHOLE.test(v.trim());
    if (r.kind === 'config_value' || r.kind === 'password') {
      // The key is in the name: COMPLETION_TOKENS_60E0 ← completion_tokens.
      const base = String(r.name || '').replace(/_[0-9A-F]{4}$/, '');
      const key = base.toLowerCase();
      if (PATH_LIKE.test(v) || CODE_EXPR.test(v) || COUNT_KEY.test(key) || PUBLIC_KEY_RE.test(key.replace(/_/g, ''))) return true;
    }
    return false;
  }

  function entropy(s) {
    const m = new Map(); for (const c of s) m.set(c, (m.get(c) || 0) + 1);
    let h = 0; for (const n of m.values()) { const p = n / s.length; h -= p * Math.log2(p); }
    return h;
  }
  // Values that look like secrets by shape (for KEY=VALUE hits).
  function plausible(value, keyName) {
    const v = String(value);
    if (STOP_VALUES.test(v)) return false;
    if (v.includes('{{secret:') || v.includes('{{redacted:')) return false;
    if (NAME_LIKE.test(v) || PUBLIC_KEY_RE.test(keyName)) return false;
    if (v.includes('@')) return false;   // email / user@host: an identifier, not a credential
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return false;   // UUID
    if (/^(?:sha\d*-|md5-)/i.test(v)) return false;                                                // integrity hashes
    if (/^[A-Za-z_$][\w$]*(?:\.[\w$]+)+$/.test(v)) return false;                                    // a.b.c identifier path
    if (CODE_EXPR.test(v)) return false;                                                            // ev.completion_tokens|0
    if (COUNT_KEY.test(keyName)) return false;                                                      // completion_tokens: a count
    if (/^(?:https?:)?\/\//i.test(v) || PATH_LIKE.test(v)) return false;                             // URL or path
    if (PASSWORDISH.test(keyName)) {
      if (v.length < 6) return false;
      if (/^[A-Za-z_]+$/.test(v) && v.length < 10) return false;   // `password = password_field`
      if (/^[A-Z][A-Z0-9_]+$/.test(v)) return false;               // `password: PASSWORD_ENV`
      return true;
    }
    if (/^(?:sha|hash|digest|checksum|etag|commit)/i.test(keyName)) return false;
    if (v.length < 16) return false;
    if (!/[0-9]/.test(v) || !/[A-Za-z]/.test(v)) return false;
    return entropy(v) >= 3.2;
  }

  function overlaps(hits, s, e) { return hits.some(h => s < h.end && e > h.start); }

  // All secrets in `text`: [{ start, end, value, kind, key? }], sorted, non-overlapping.
  function scan(text) {
    const t = String(text == null ? '' : text);
    if (t.length < 6) return [];
    const hits = [];
    const add = (kind, value, start, key) => {
      if (!value) return;
      // A placeholder is never a value: `https://user:{{secret:X}}@host` once read as a
      // new URL password whose value was the placeholder, and every later scan wrapped
      // the previous wrap again (a new "secret" per pass).
      if (value.includes('{{secret:') || value.includes('{{redacted:')) return;
      if (NAME_LIKE.test(value)) return;   // `Bearer ANTHROPIC_API_KEY_BB8C`: a name, not a value
      const end = start + value.length;
      if (overlaps(hits, start, end)) return;
      const inPh = t.lastIndexOf('{{', start); if (inPh >= 0 && t.indexOf('}}', inPh) + 2 >= end && /^\{\{(secret|redacted):/.test(t.slice(inPh, inPh + 11))) return;
      // read_file output numbers every line ("12\t…"): a multi-line value (a PEM
      // key) is matched WITH those prefixes; `norm` is the value as it is in the file.
      const norm = value.includes('\n') ? value.replace(/\n\d+\t/g, '\n') : value;
      hits.push({ start, end, value: norm, raw: value, kind, key });
    };
    for (const [kind, re] of FORMATS) {
      re.lastIndex = 0; let m;
      while ((m = re.exec(t))) add(kind, m[1], m.index + m[0].indexOf(m[1]));
    }
    for (const [kind, re, gi] of CONTEXT) {
      re.lastIndex = 0; let m;
      while ((m = re.exec(t))) {
        const v = m[gi]; if (!v || STOP_VALUES.test(v)) continue;
        if (kind === 'bearer_token' && entropy(v) < 3) continue;
        add(kind, v, m.index + m[0].lastIndexOf(v));
      }
    }
    KV_RE.lastIndex = 0; let m;
    while ((m = KV_RE.exec(t))) {
      const key = m[1], v = m[3];
      if (!plausible(v, key)) continue;
      add(PASSWORDISH.test(key) ? 'password' : 'config_value', v, m.index + m[0].lastIndexOf(v), key);
    }
    return hits.sort((a, b) => a.start - b.start);
  }

  // ---- naming -------------------------------------------------------------------
  async function fingerprint(value) {
    const bytes = new TextEncoder().encode(String(value));
    const d = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  function baseName(kind, key) {
    if ((kind === 'config_value' || kind === 'password') && key) {
      const k = String(key).split(/[.]/).pop().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();
      if (k && k.length <= 40) return k;
    }
    return (KINDS[kind] || KINDS.config_value)[0];
  }
  function nameFor(kind, fp, key) { return baseName(kind, key) + '_' + String(fp).slice(0, 4).toUpperCase(); }
  function hostsFor(kind, value, text, start) {
    const h = (KINDS[kind] || [null, []])[1].slice();
    if (kind === 'url_password' && text != null) {
      const after = String(text).slice(start, start + 600);
      const m = /@([A-Za-z0-9.-]+)/.exec(after); if (m) h.push(m[1].toLowerCase().replace(/\.+$/, ''));   // "…@github.com." ends a sentence
    }
    return h;
  }
  const placeholder = (name) => '{{secret:' + name + '}}';

  // ---- replacing ------------------------------------------------------------------
  function _b64(s) { try { return btoa(unescape(encodeURIComponent(s))); } catch (_) { return ''; } }
  // The forms a known value can show up in: itself, base64 (padded / unpadded /
  // url-safe), URL-encoded, hex. Each is replaced with the same placeholder.
  function variants(value) {
    const v = String(value); const out = new Set([v]);
    if (v.length >= MIN_GLOBAL) {
      const b = _b64(v); if (b) { out.add(b); out.add(b.replace(/=+$/, '')); out.add(b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')); }
      try { const u = encodeURIComponent(v); if (u !== v) out.add(u); } catch (_) {}
      if (v.length <= 256) { try { out.add([...new TextEncoder().encode(v)].map(x => x.toString(16).padStart(2, '0')).join('')); } catch (_) {} }
      try { const j = JSON.stringify(v).slice(1, -1); if (j !== v) out.add(j); } catch (_) {}   // inside a JSON string
    }
    return [...out].filter(x => x.length >= MIN_GLOBAL).sort((a, b) => b.length - a.length);
  }
  // Replace every known value (and its encodings) with its placeholder.
  // known: [{ name, value }]. Returns { text, used: Set<name> }.
  function redactKnown(text, known) {
    let t = String(text == null ? '' : text);
    const used = new Set();
    if (!known || !known.length || !t) return { text: t, used };
    const list = known.filter(k => k && k.value && String(k.value).length >= MIN_GLOBAL)
      .sort((a, b) => String(b.value).length - String(a.value).length);
    for (const k of list) {
      const ph = placeholder(k.name);
      // Path guard: a value that is a substring of a filesystem path (e.g. a
      // password equal to a folder name) must NOT be redacted inside that path —
      // the mangled path breaks file opens and cascades (ENOENT on a doubled,
      // placeholder-stuffed path). Skip a match adjacent to a path separator,
      // '\' (Windows) or '/' (POSIX, Dropbox, walios, URL paths): paths must
      // always work. Query strings (?k=v&), JSON strings and prose still redact.
      const pathish = (s, off, len) => (off > 0 && (s[off - 1] === '\\' || s[off - 1] === '/')) || (off + len < s.length && (s[off + len] === '\\' || s[off + len] === '/'));
      for (const form of (k._variants || (k._variants = variants(k.value)))) {
        if (!t.includes(form)) continue;
        let hit = false;
        t = t.replace(new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), (m, off) => {
          if (pathish(t, off, m.length)) return m;
          hit = true; return ph;
        });
        if (hit) used.add(k.name);
      }
      const v = String(k.value);
      if (v.includes('\n')) {
        if (!k._mlre) {
          const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          k._mlre = new RegExp(v.split('\n').map(esc).join('\\n(?:\\d+\\t)?'), 'g');
        }
        k._mlre.lastIndex = 0;
        if (k._mlre.test(t)) { k._mlre.lastIndex = 0; t = t.replace(k._mlre, ph); used.add(k.name); }
      }
    }
    return { text: t, used };
  }

  // Full pass: known values first, then the scanner for new ones.
  //   known:   [{ name, value, fingerprint? }]
  //   ignore:  Set of fingerprints marked "not a secret"
  //   register: false → new finds become {{redacted:kind}} and are not returned
  // Returns { text, found: [{ name, kind, value, fingerprint, hosts, key? }], used }.
  // GUESSES (KEY=VALUE hits: config_value / password) are heuristics on code, logs and
  // chat, and every one saved became a permanent, synced, everywhere-redacted "secret"
  // (emails, paths, secret names, PublicKeyTokens, token counts…). So a guess is only
  // hidden in that one text ({{redacted:kind}}), never saved, unless the caller passes
  // guesses:'save': the user pasted it, pointed secrets({action:'add'}) at the file, or
  // the text is a credentials file (isCredFile). Known formats are saved as before.
  const GUESS_KINDS = new Set(['config_value', 'password']);
  const CRED_FILE_RE = /(?:^|[\\/])(?:\.env(?:\.[\w.-]+)?|[\w.-]+\.env|\.?credentials(?:\.[\w]+)?|\.npmrc|\.netrc|_netrc|\.pypirc|\.pgpass|\.git-credentials|\.htpasswd|[\w.-]*secrets?\.(?:json|ya?ml|toml|ini|txt|env)|[\w.-]*tokens?\.(?:json|txt|ya?ml)|[\w.-]+\.(?:pem|key|p12|pfx|ppk))$|(?:^|[\\/])(?:\.ssh|\.aws|\.tokens|\.docker|secrets)[\\/]/i;
  const isCredFile = (p) => !!p && CRED_FILE_RE.test(String(p).replace(/[?#].*$/, ''));
  async function process(text, known, opts) {
    opts = opts || {};
    const saveGuesses = opts.guesses === 'save';
    const r = redactKnown(text, known);
    let t = r.text;
    const hits = scan(t);
    if (!hits.length) return { text: t, found: [], used: r.used };
    const ignore = opts.ignore || new Set();
    const byFp = new Map(); for (const k of (known || [])) if (k && k.fingerprint) byFp.set(k.fingerprint, k);
    const found = []; const seen = new Map();
    let out = ''; let pos = 0;
    for (const h of hits) {
      const fp = await fingerprint(h.value);
      if (ignore.has(fp)) continue;
      let rep;
      if (opts.register === false || (GUESS_KINDS.has(h.kind) && !saveGuesses)) rep = '{{redacted:' + h.kind + '}}';
      else {
        const k = byFp.get(fp) || seen.get(fp);
        let name = k && k.name;
        if (!name) {
          name = nameFor(h.kind, fp, h.key);
          const rec = { name, kind: h.kind, value: h.value, fingerprint: fp, hosts: hostsFor(h.kind, h.value, t, h.start) };
          if (h.key) rec.key = h.key;
          seen.set(fp, rec); found.push(rec);
        }
        r.used.add(name);
        rep = placeholder(name);
      }
      out += t.slice(pos, h.start) + rep; pos = h.end;   // h.end spans the raw (prefixed) match
    }
    out += t.slice(pos);
    return { text: out, found, used: r.used };
  }

  // Placeholders → values (for running a command). lookup: name → value.
  function substitute(text, lookup) {
    const used = new Set(), missing = new Set();
    const out = String(text).replace(PLACEHOLDER_RE, (m, n) => {
      const v = lookup(n);
      if (v == null) { missing.add(n); return m; }
      used.add(n); return v;
    });
    return { text: out, used, missing };
  }
  function placeholders(text) { const s = new Set(); String(text || '').replace(PLACEHOLDER_RE, (m, n) => { s.add(n); return m; }); return [...s]; }

  // ---- hosts ----------------------------------------------------------------------
  // Host names a command or script talks to: URLs, user@host (ssh/scp/git), git@host:.
  function hostsIn(text) {
    const out = new Set(); const t = String(text || '');
    let m;
    const url = /\b[a-z][a-z0-9+.-]{1,15}:\/\/(?:[^\s\/@'"<>]*@)?([A-Za-z0-9.-]+\.[A-Za-z]{2,}|\d{1,3}(?:\.\d{1,3}){3})/gi;
    while ((m = url.exec(t))) out.add(m[1].toLowerCase());
    const at = /(?:^|[\s'"=])[A-Za-z0-9._-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})(?=[:\s'"\/]|$)/g;
    while ((m = at.exec(t))) out.add(m[1].toLowerCase());
    return [...out];
  }
  // "*.example.com" matches any subdomain; a bare name matches itself only.
  function hostAllowed(host, patterns) {
    const h = String(host || '').toLowerCase().replace(/\.$/, '');
    return (patterns || []).some(p => {
      p = String(p || '').toLowerCase().trim();
      if (!p) return false;
      if (p.startsWith('*.')) return h.endsWith(p.slice(1));
      return h === p;
    });
  }
  // A JWT's expiry (ms since epoch), or 0.
  function jwtExpiry(value) {
    try {
      const part = String(value).split('.')[1]; if (!part) return 0;
      const b = part.replace(/-/g, '+').replace(/_/g, '/');
      const json = JSON.parse(atob(b + '==='.slice((b.length + 3) % 4)));
      return json && typeof json.exp === 'number' ? json.exp * 1000 : 0;
    } catch (_) { return 0; }
  }
  // Short-lived credentials: JWTs (sandpie's own session and trial tokens rotate all the
  // time, so every curl or log line minted a new "secret") and opaque Bearer values.
  // They are always redacted, but they are not the user's keychain: not listed, and
  // dropped once they lapse (a JWT at its exp; otherwise a week after last seen). Names
  // are deterministic (KIND_FP4), so a dropped token seen again comes back as itself.
  const EPHEMERAL = new Set(['jwt', 'bearer_token']);
  const EPHEMERAL_TTL = 7 * 24 * 3600 * 1000;
  const isEphemeral = (kind) => EPHEMERAL.has(kind);
  // { kind, value?, expires?, created?, sources? } → ms epoch it lapses at; 0 = never.
  function lapsesAt(r) {
    if (!r || !EPHEMERAL.has(r.kind)) return 0;
    const exp = r.expires || (r.kind === 'jwt' && r.value ? jwtExpiry(r.value) : 0);
    if (exp) return exp;
    let seen = r.created || 0;
    for (const s of r.sources || []) if (s && s.at > seen) seen = s.at;
    return (seen || Date.now()) + EPHEMERAL_TTL;
  }
  // Output that says a credential was rejected.
  const AUTH_FAIL_RE = /\b(?:401|403)\b[^\n]{0,60}(?:unauthori[sz]ed|forbidden)|bad credentials|invalid[ _-](?:token|api[ _-]?key|credentials?)|(?:token|key|credentials?) (?:has |have )?(?:expired|been revoked)|authentication failed|requires authentication|incorrect api key/i;

  root.SandpieSecretScan = { notASecret, NAME_LIKE, hostsIn, hostAllowed, jwtExpiry, isEphemeral, isCredFile, GUESS_KINDS, lapsesAt, EPHEMERAL_TTL, AUTH_FAIL_RE, scan, process, redactKnown, substitute, placeholders, placeholder, fingerprint, nameFor, hostsFor, variants, KINDS, PLACEHOLDER_RE, REDACTED_RE, MIN_GLOBAL };
})(typeof self !== 'undefined' ? self : this);
