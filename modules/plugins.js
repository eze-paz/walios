// sandpie /modules/plugins.js — plugin skills: auto-installed on connect.
//
// A "plugin" is a third skill type (alongside personal and shared): a skill
// folder the app itself installs when the user connects an integration, and
// removes when they disconnect. The user never writes or edits it — the plugin
// manager below is the only writer, so the folder is effectively read-only.
//
// Four adapters — Microsoft 365, WhatsApp, GasN2Cloud and Dropbox — declare
// their card and connection probe here. The registry alone reconciles connection
// state into skills, the Skills prompt and load_skill authorization. A plugin
// skill is NEVER enabled by the mere presence of a local or shared copy.
//
// CLASSIC script (global window.SandpiePlugins). Load after opfs.js.
(function () {
  // ── plugin registry ──────────────────────────────────────────────────────
  // skill: { name, description, body } — written verbatim as the skill folder.
  // description must pass scanSkills' gates (≥10 alnum chars).
  const PLUGINS = {
    msgraph: {
      skillName: 'msgraph-mail', internal: true,
      statusUrl: '/graph/auth/status',
      permsUrl: '/graph/auth/perms',
      skill: {
        name: 'msgraph-mail',
        description: "Read and send Outlook email and manage the user's Microsoft 365 calendar via Microsoft Graph. Load when the user asks about their inbox, emails, mail, meetings, calendar or Microsoft 365 account.",
        body: `# Microsoft 365 mail + calendar (server-side proxy)

The user's Microsoft 365 account is CONNECTED server-side. You NEVER handle
Microsoft tokens: sandpie-server holds them and exposes permission-checked
proxy endpoints. Call these with the session JWT injected as SANDPIE_TOKEN.

## How to call (do this every time)

\`\`\`python
import os, json, urllib.request

def gcall(url, data=None):
    req = urllib.request.Request(url,
        data=json.dumps(data).encode() if data else None,
        headers={"Authorization": "Bearer " + os.environ["SANDPIE_TOKEN"],
                 "Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req))
\`\`\`

A 403 with {"error":"perm_disabled"} means that permission is toggled OFF in
Settings > Microsoft 365 - tell the user, never retry. 404 not_connected means
the integration is disconnected - tell the user to reconnect Microsoft.

## Rules

- Summarize mailboxes/calendars; never dump full mailbox contents unless asked.
- NEVER attempt to reach graph.microsoft.com directly - only the proxy
  endpoints below work; direct calls have no token.
`,
      },
    },
    whatsapp: {
      skillName: 'whatsapp', internal: true,
      statusUrl: '/whatsapp/status',
      permsUrl: '/whatsapp/perms',
      skill: {
        name: 'whatsapp',
        description: "Read the user's WhatsApp Business inbox stored on sandpie-server (messages sent to the registered business number). Load when the user asks to check WhatsApp messages, groups, chats or pending tasks from WhatsApp.",
        body: `# WhatsApp inbox (read-only, server-stored)

The user's WhatsApp Business number is CONNECTED server-side. Inbound messages
sent to that number are stored on sandpie-server; you read them through
session-gated endpoints. You NEVER handle tokens: call these with the session
JWT injected as SANDPIE_TOKEN.

## How to call (do this every time)

\`\`\`python
import os, json, urllib.request

def wcall(url, data=None):
    req = urllib.request.Request(url,
        data=json.dumps(data).encode() if data else None,
        headers={"Authorization": "Bearer " + os.environ["SANDPIE_TOKEN"],
                 "Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req))
\`\`\`

A 403 {"error":"perm_disabled"} means reading is toggled OFF in Settings >
Plugins - tell the user, never retry. 503 means WhatsApp is not configured on
the server yet.

## Reading

- List chats: wcall("https://sandpie.app/whatsapp/chats")
  (returns [{chat_id, last_ts, n}]; chat_id is a phone number or group id)
- Read a chat: wcall("https://sandpie.app/whatsapp/messages?chat=<chat_id>&since=<unix_ts>&limit=200")
  (returns [{wa_id, ts, from_addr, profile_name, chat_id, chat_name, body, type}])
- Label a chat so future lookups by name work:
  wcall("https://sandpie.app/whatsapp/chats/<chat_id>/name", {"name": "XYZ group"})

## Rules

- READ-ONLY: there is NO send endpoint. Never attempt to send, reply or
  automate WhatsApp messages; if asked, tell the user sending is not enabled.
- Only messages sent TO the registered business number exist here - no
  personal chats, no history before the webhook went live. Say so if asked.
- Summarize; never dump full chat history unless the user asks.
- Media messages have type != 'text' and body null - mention them by type.
`,
      },
    },
    gasn2cloud: { skillName: 'gasn2cloud_api_v2', skillSource: 'server' },
    dropbox: { id: 'dropbox', skillName: 'dropbox-sharing', skillSource: 'server' },
  };
  // The sendMail section is included ONLY when the user's server-side perms
  // allow sending (perms.send) — the model never sees a capability that is off.
  function mailSection(perms) {
    if (!(perms && perms.mail)) {
      return '\n## Reading email\n\nDISABLED: the user has NOT enabled mail reading. Never read the mailbox;\nif asked, tell the user to enable "Read mail" in Settings > Microsoft 365.\n';
    }
    var F = String.fromCharCode(96, 96, 96);
    return '\n## Mail\n\n'
      + '- List newest: gcall("https://sandpie.app/graph/proxy/mail?top=5")\n'
      + '  (optional &folder=inbox; returns {"value": [subject, from, receivedDateTime, isRead, bodyPreview, id]})\n'
      + '- Full message: gcall("https://sandpie.app/graph/proxy/mail/" + id)\n'
      + '- MORE than one page (top is at most 50): the answer has "@odata.nextLink" while more\n'
      + '  remain; it already points at the proxy, so gcall(r["@odata.nextLink"]) is the next\n'
      + '  page (or add &skip=50, &skip=100...). Stop when there is no nextLink. Folder size:\n'
      + '  gcall("https://sandpie.app/graph/proxy/graph/me/mailFolders/inbox?$select=totalItemCount").\n'
      + '- NEVER move, flag or mark messages just to page through or read them.\n';
  }

  function calendarSection(perms) {
    if (!(perms && perms.calendar)) {
      return '\n## Calendar\n\nDISABLED: the user has NOT enabled calendar access. Never read or write the\ncalendar; if asked, tell the user to enable "Calendar" in Settings > Microsoft 365.\n';
    }
    return '\n## Calendar\n\n'
      + '- Events in a window: gcall("https://sandpie.app/graph/proxy/calendar?from=2026-10-19T00:00:00&to=2026-10-20T00:00:00")\n'
      + '  (ISO datetimes, Europe/Madrid implied; returns subject, start, end, location, organizer)\n'
      + '- Create event: gcall("https://sandpie.app/graph/proxy/calendar/events",\n'
      + '  {"subject": "...", "start": "2026-10-20T10:00:00", "end": "2026-10-20T11:00:00",\n'
      + '   "location": "...", "attendees": ["a@x.com"]})\n';
  }

  // Changing the mailbox (Mail.ReadWrite) is its own permission (perms.write).
  function writeSection(perms) {
    if (!(perms && perms.write)) {
      return '\n## Managing email\n\nDISABLED: the user has NOT enabled "Manage mail". Never create drafts, move, flag,\nmark read or delete messages; if asked, tell the user to enable "Manage mail" in Settings > Microsoft 365.\n';
    }
    return '\n## Managing email (relay below)\n\n'
      + '- Draft (NOT sent): POST graph/me/messages {"subject":"...","body":{"contentType":"Text","content":"..."},"toRecipients":[{"emailAddress":{"address":"a@x.com"}}]}\n'
      + '- Reply draft: POST graph/me/messages/{id}/createReply {"comment":"..."}\n'
      + '- Mark read: PATCH graph/me/messages/{id} {"isRead":true}\n'
      + '- Flag: PATCH graph/me/messages/{id} {"flag":{"flagStatus":"flagged"}}\n'
      + '- Move: POST graph/me/messages/{id}/move {"destinationId":"archive"}\n'
      + '- Delete (to Deleted Items): POST graph/me/messages/{id}/move {"destinationId":"deleteditems"}\n'
      + '- Ask before deleting or moving more than a few messages.\n';
  }

  function sendSection(perms) {
    if (!(perms && perms.send)) {
      return '\n## Sending email\n\nDISABLED: the user has NOT enabled sending. Never attempt to send or\ndraft-for-send email; if asked, tell the user to enable "Send mail" in Settings > Microsoft 365.\n';
    }
    return '\n## Sending email\n\n'
      + '- Send: gcall("https://sandpie.app/graph/proxy/mail/send",\n'
      + '  {"to": ["addr@gasn2.com"], "subject": "...", "body": "...", "contentType": "Text"})\n'
      + '- NEVER send without showing the user the full draft (to/subject/body) first and\n'
      + '  getting an explicit yes. Never send in the same turn as the request.\n';
  }

  function relaySection(perms) {
    var F = String.fromCharCode(96, 96, 96);
    return '\n## Any other Microsoft 365 operation (generic relay)\n\n'
      + 'For ANY Graph operation not listed above (attachments, reply/forward, folders,\n'
      + 'search, recurring events, contacts, categories, settings...), use the generic\n'
      + 'relay: gcall("https://sandpie.app/graph/proxy/graph/" + <graph path>,\n      + <body?>). The path is the part after graph.microsoft.com/v1.0/ and only these\n'
      + 'prefixes are allowed (others return 403): me/mailFolders/*, me/messages/*\n'
      + '(GET: perm mail; POST/PATCH/DELETE: perm write; .../send, /reply, /replyAll,\n'
      + '/forward and me/sendMail: perm send), me/events/*, me/calendar*, me/calendars/*\n'
      + '(perm: calendar), me/contacts/* (perm: profile). Examples:\n'
      + '- Attachments: GET graph/me/messages/{id}/attachments\n'
      + '- Search mail: GET graph/me/messages?$search="subject:report"\n'
      + '- Reply (sends): POST graph/me/messages/{id}/reply {"comment":"..."}\n';
  }

  function skillText(p, perms) {
    const sections = p.skillName === 'msgraph-mail'
      ? mailSection(perms) + writeSection(perms) + calendarSection(perms) + sendSection(perms) + relaySection(perms) : '';
    return '---\nname: ' + p.skill.name + '\ndescription: ' + p.skill.description + '\n---\n\n' + p.skill.body + sections + '\n';
  }


  async function fetchPerms(p) {
    try {
      const r = await fetch(p.permsUrl, { credentials: 'same-origin' });
      if (r.ok) { const j = (await r.json()) || {}; return j.perms || j; }
    } catch (_) {}
    return null;
  }

  // One registry owns cards, eligibility, connection state and EVERY skill boundary.
  // Adapters register their card/status function here; they never install, remove,
  // advertise or authorize a skill themselves. A plugin skill is usable only when
  // its integration is BOTH available to the current account AND connected.
  const runtime = new Map(Object.keys(PLUGINS).map(id => [id, {
    available: null, connected: false, checked: false, meta: {}, pending: null, revision: 0, skillError: null,
  }]));
  const cards = new Map();
  let started = null;

  function internal(user) {
    return /(^|@)gasn2\.com$/i.test(String(user && user.email || '').trim());
  }
  function available(p) {
    try {
      const user = window.SandpieAccount && SandpieAccount.current && SandpieAccount.current();
      if (p && p.id === 'dropbox') {
        if (internal(user)) return true;
        // The backend-provided sync list includes the tightly scoped reviewer exception.
        return !!(user && user.sync && Array.isArray(user.sync.providers) && user.sync.providers.includes('dropbox'));
      }
      if (p.internal && !internal(user)) return false;
      return typeof p.visible !== 'function' || !!p.visible(user);
    } catch (_) { return false; }
  }
  function pluginForSkill(name) {
    const n = String(name || '').toLowerCase();
    return Object.entries(PLUGINS).find(([, p]) => String(p.skillName || '').toLowerCase() === n) || null;
  }
  function isPluginSkill(name) { return !!pluginForSkill(name); }
  function state(id) {
    const p = PLUGINS[id], s = runtime.get(id);
    if (!p || !s) return null;
    return { id, ...s.meta, available: s.available, connected: !!s.connected,
      checked: s.checked, pending: !!s.pending, skillName: p.skillName || null,
      skillError: s.skillError || null, error: s.skillError || s.meta.error || null };
  }
  async function removeSkill(p) {
    if (!p.skillName || !window.opfs) return;
    const file = 'sandpie/skills/' + p.skillName + '/SKILL.md';
    // The registry declares exactly one SKILL.md per plugin. Remove that file;
    // directory deletion is unnecessary and unsupported by some OPFS backends.
    if (await opfs.exists(file)) {
      await opfs.remove(file);
      try { if (window.Sandpie && Sandpie.events) Sandpie.events.emit('file:deleted', file); } catch (_) {}
    }
  }
  const serverSkillText = new Map();   // skillName -> the server's SKILL.md, this start and account
  async function reconcileSkill(id, connected, revision) {
    const p = PLUGINS[id], s = runtime.get(id);
    if (!p.skillName || !window.opfs) return;
    const current = () => s.revision === revision && (connected ? available(p) && s.connected : !s.connected);
    if (!connected) {
      if (current()) await removeSkill(p);
      return;
    }
    const file = 'sandpie/skills/' + p.skillName + '/SKILL.md';
    let want;
    if (p.skillSource === 'server') {
      // A late account/grant must not miss context.js's one-shot server sync.
      // The server applies the same eligibility guard to this download.
      // Downloaded once per start and account ("replaced at every start"): a reconcile runs on
      // every status update, and fetching here each time cost a request per update.
      let text = serverSkillText.get(p.skillName);
      if (text == null) {
        const r = await fetch('/api/skills/' + encodeURIComponent(p.skillName), { credentials: 'same-origin' });
        if (!r.ok) throw new Error('Managed skill download failed (' + r.status + ')');
        text = await r.text();
        serverSkillText.set(p.skillName, text);
      }
      const note = '<!-- Managed by sandpie: this skill comes from the server and is replaced at every start; edits here are overwritten. -->';
      const fm = /^﻿?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
      want = fm ? text.slice(0, fm[0].length) + note + '\n' + text.slice(fm[0].length) : note + '\n' + text;
    } else {
      if (!p.skill) return;
      const perms = await fetchPerms(p);
      want = skillText(p, perms);
    }
    let cur = null;
    try { cur = await opfs.read(file); } catch (_) {}
    // A late permissions/file response must not recreate a disconnected account's
    // skill, or write the permissions belonging to a newer account.
    if (current() && String(cur) !== want) await opfs.write(file, want);
  }

  async function readStatus(p) {
    if (typeof p.status === 'function') return await p.status();
    if (!p.statusUrl) return { connected: false };
    const r = await fetch(p.statusUrl, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!r) return { connected: false };
    if (r.status === 401 || r.status === 403 || r.status === 404) return { connected: false, status: r.status };
    if (!r.ok) return { connected: false, error: 'Status check failed (' + r.status + ')', status: r.status };
    return (await r.json()) || {};
  }
  // update() is the ONLY path from observed connection state into the model boundary.
  async function update(id, observed) {
    const p = PLUGINS[id], s = runtime.get(id);
    if (!p || !s) return { ok: false, connected: false, error: 'unknown plugin "' + id + '"' };
    if (s.pending && observed === undefined) return s.pending;
    const revision = ++s.revision;
    const wasVisible = cardVisible(p);
    s.available = available(p);
    const job = (async () => {
      if (!s.available) {
        s.connected = false; s.checked = true; s.meta = { connected: false, unavailable: true };
        // No status/perms/OAuth request is made for an unavailable plugin.
      } else {
        let next;
        try { next = observed === undefined ? await readStatus(p) : observed; }
        catch (e) { next = { connected: false, error: (e && e.message) || String(e) }; }
        if (revision !== s.revision) return state(id);
        next = next && typeof next === 'object' ? next : { connected: !!next };
        s.meta = next;
        // WhatsApp's mailbox is globally configured, but only claimed-number owners may use it.
        const ownerAllowed = id !== 'whatsapp' || next.owner === true;
        s.connected = !!(s.available && ownerAllowed && (next.connected === true || next.enabled === true));
        s.checked = true;
      }
      try {
        await reconcileSkill(id, s.connected, revision);
        if (revision !== s.revision) return state(id);
        s.skillError = null;
      } catch (e) {
        console.warn('[plugins] skill reconcile failed', id, e);
        s.skillError = (s.connected ? 'Skill install/update failed: ' : 'The plugin is disconnected, but local skill cleanup failed. Skill access remains blocked: ')
          + ((e && e.message) || String(e));
      }
      if (revision !== s.revision) return state(id);
      if (cardVisible(p) !== wasVisible) refreshCards();
      try { if (window.Sandpie && Sandpie.events) Sandpie.events.emit('plugins:changed', state(id)); } catch (_) {}
      return { ...state(id), ok: !s.skillError, error: state(id).error };
    })();
    s.pending = job;
    try { return await job; } finally { if (s.pending === job) s.pending = null; }
  }

  function register(spec) {
    if (!spec || !spec.id || (typeof spec.mount !== 'function' && !PLUGINS[spec.id])) return false;
    const id = spec.id;
    PLUGINS[id] = Object.assign(PLUGINS[id] || {}, spec);
    if (!runtime.has(id)) runtime.set(id, { available: null, connected: false, checked: false, meta: {}, pending: null });
    if (typeof spec.mount === 'function') cards.set(id, spec);
    if (started) started = Promise.all([started, update(id)]).then(() => { refreshCards(); return api; });
    return true;
  }
  function cardVisible(spec) {
    try {
      const s = runtime.get(spec.id);
      if (!(s && s.available)) return false;
      // External accounts see GasN2Cloud only when its backend entitlement works.
      if (spec.id === 'gasn2cloud') {
        const user = window.SandpieAccount && SandpieAccount.current && SandpieAccount.current();
        if (!internal(user) && (!s.checked || !s.connected)) return false;
      }
      return true;
    } catch (_) { return false; }
  }
  function refreshCards() {
    try { if (window.SandpieSettings && SandpieSettings.refresh) SandpieSettings.refresh(); } catch (_) {}
  }
  async function start() {
    if (started) return started;
    started = (async () => {
      // Fail closed for internal plugins until /auth/me has actually answered.
      try { if (window.SandpieAccount && SandpieAccount.ready) await SandpieAccount.ready(); } catch (_) {}
      for (const [id, p] of Object.entries(PLUGINS)) {
        const s = runtime.get(id); s.available = available(p);
      }
      refreshCards();
      await Promise.all(Object.keys(PLUGINS).map(id => update(id)));
      refreshCards();
      return api;
    })();
    return started;
  }
  async function canUseSkill(name) {
    const found = pluginForSkill(name);
    if (!found) return { plugin: false, ok: true };
    const [id, p] = found;
    try { await start(); await update(id); } catch (_) {}
    const s = runtime.get(id);
    return { plugin: true, ok: !!(s && s.available && s.connected && !s.skillError), pluginId: id,
      skillName: p.skillName, error: 'This plugin is unavailable or disconnected. Its skill is not available.' };
  }
  function skillAllowed(name) {
    const found = pluginForSkill(name);
    if (!found) return true;
    const s = runtime.get(found[0]);
    return !!(s && s.available && s.connected && !s.pending && !s.skillError);
  }

  if (window.SandpieSettings) SandpieSettings.register({
    id: 'plugins', title: 'Plugins', order: 41,
    visible: () => [...cards.values()].some(cardVisible),
    render(panel) {
      panel.innerHTML = '';
      for (const spec of [...cards.values()].sort((a, b) => (a.order || 0) - (b.order || 0))) {
        if (!cardVisible(spec)) continue;
        try { spec.mount(panel); } catch (e) { console.warn('[plugins] card render failed', spec.id, e); }
      }
    },
    onShow(panel) {
      try { start(); } catch (_) {}
      for (const spec of [...cards.values()].sort((a, b) => (a.order || 0) - (b.order || 0))) {
        if (cardVisible(spec) && typeof spec.onShow === 'function') {
          try { spec.onShow(panel); } catch (e) { console.warn('[plugins] card refresh failed', spec.id, e); }
        }
      }
    },
  });

  const api = {
    register, start, ready: start, update, refresh: update, reconcile: start,
    state, available: id => available(PLUGINS[id]), connected: id => !!runtime.get(id)?.connected,
    isPluginSkill, skillAllowed, canUseSkill, PLUGINS,
    // Compatibility wrappers for integration actions; still registry-owned.
    onConnect: (id, connection = { connected: true }) => update(id, connection),
    onDisconnect: (id, connection = { connected: false }) => update(id, connection),
  };
  // Authentication changes invalidate every cached connection immediately.
  // canUseSkill awaits the new boot; UI/prompt state never carries across accounts.
  function accountChanged() {
    if (!started) return;
    started = null;
    serverSkillText.clear();   // another account may be allowed other skills
    for (const [id, p] of Object.entries(PLUGINS)) {
      const s = runtime.get(id);
      s.revision++; s.pending = null; s.connected = false; s.checked = false;
      s.meta = {}; s.skillError = null; s.available = available(p);
    }
    refreshCards();
    start().catch(e => console.warn('[plugins] account reconciliation failed', e));
  }
  if (window.Sandpie && Sandpie.events && Sandpie.events.on) {
    Sandpie.events.on('account:ready', accountChanged);
    Sandpie.events.on('account:signedin', accountChanged);
  }

  window.SandpiePlugins = api;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { start(); }, { once: true });
  else start();

})();
