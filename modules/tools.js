// sandpie /modules/tools.js — Tool schema definitions

const tools = {
  // Desktop app only (Windows): the user's screen, mouse and keyboard (desktop/bridge.js
  // screenAct). The bridge asks the user before the first use in a conversation. This
  // wording is the ">>> mouse" one; by default _effectiveTool swaps in _SCREEN_ACCESS_DESC.
  screen: {
    description: `See the user's screen on THIS PC and use its mouse and keyboard — for apps with no other way in (no command line, no COM/automation: use shell, or a <|shell apps|> block with $word/$excel/App('ProgID'), when those can do the job; they are faster and exact). PREFER AUTOMATION OVER THE SCREEN: if the target app can be driven without its UI — COM automation via the shell tool (apps:true: $word/$excel/$powerpoint/$outlook, or App('ProgID') for other COM apps), a CLI, or a config file — do that FIRST. It is faster, exact, and never touches the user's mouse. Use screen() only when no automation path exists, and then prefer BACKGROUND MODE. The first use in a conversation shows the user a permission dialog and waits for the answer; if they deny, stop and ask in the chat. If the user moves the mouse, control stops (they took over) — then ask before continuing.
How: action "screenshot" looks at one monitor — start with mode:"background" + hwnd (from action "windows") whenever the job is in ONE window (see BACKGROUND MODE); take a plain full-screen screenshot only when the job spans windows or you need the desktop/taskbar. A screenshot returns a NUMBERED LIST OF TARGETS — the controls (buttons, fields, menu and list items) and every line of text read on screen, each with its centre x,y — and either the image (mouse drawn as a red crosshair) or, if you cannot see images, a text map of the screen's layout. Act on a target by its number: click with target:12 (also double_click, right_click, move, scroll, drag with target/target2) — exact, prefer it over x,y. x,y are pixels of the last screenshot. Every input action (click, double_click, right_click, move, drag, scroll, type, key, focus) waits wait_ms (default 600) and returns a fresh screenshot with new numbers, so read it before the next step. "windows" lists the open windows (hwnd, process, title, monitor); "focus" with hwnd brings one to the front and looks at ITS monitor. "monitors" lists the monitors; screenshot with monitor:N to see another one. "describe" has a vision model describe the screen in words (slow: only when the targets and map don't tell you enough, e.g. pictures or icons without text). "elements" lists the foreground window's controls only.
BACKGROUND MODE — the DEFAULT for a one-window job: screenshot with mode:"background" and hwnd (from "windows") captures just that window as it is, even behind others, without bringing it forward, and the actions after it work on that window WITHOUT the user's mouse or focus, so they can keep working: click with target presses the control through accessibility, type with target sets that field's whole text, scroll with target scrolls it. Where accessibility can't (plain text, pictures, x,y), a touch tap is used, and the real mouse/keyboard only as the last resort (key always needs it); each result says how it was done. A window that is completely covered may show a blank picture (browser-based apps stop drawing it) but its targets still work. A plain screenshot (no mode) leaves background mode.
Keys: "ctrl+s", "alt+tab", "enter", "f5", "ctrl+shift+esc"; several combos separated by spaces ("ctrl+a delete"). type writes text as typed characters. Click into a field before typing. Never type passwords or payment details.`,
    parameters: {
      type: 'object',
      properties: {
        action:  { type: 'string', enum: ['screenshot', 'click', 'double_click', 'right_click', 'move', 'drag', 'scroll', 'type', 'key', 'windows', 'focus', 'describe', 'elements', 'monitors'], description: 'What to do. Start with "screenshot".' },
        target:  { type: 'number', description: 'The number of a target in the last screenshot (click/double_click/right_click/move/scroll, drag start). Use instead of x,y.' },
        target2: { type: 'number', description: 'drag: the target to drop on (instead of x2,y2).' },
        x:       { type: 'number', description: 'x in the last screenshot\'s pixels (click/move/drag start/scroll position), when no target fits.' },
        y:       { type: 'number', description: 'Target y in the last screenshot\'s pixels.' },
        x2:      { type: 'number', description: 'drag: end x.' },
        y2:      { type: 'number', description: 'drag: end y.' },
        button:  { type: 'string', enum: ['left', 'right', 'middle'], description: 'click: which button (default left).' },
        dy:      { type: 'number', description: 'scroll: wheel clicks, negative = down (default -3).' },
        text:    { type: 'string', description: 'type: the text to type (background mode with a target: the field\'s new whole text).' },
        keys:    { type: 'string', description: 'key: e.g. "ctrl+s", "enter", "alt+f4".' },
        mode:    { type: 'string', enum: ['background'], description: 'screenshot: "background" works on the one window hwnd without the user\'s mouse or focus (see BACKGROUND MODE).' },
        hwnd:    { type: 'number', description: 'focus, or screenshot with mode "background": the window handle from action "windows".' },
        monitor: { type: 'number', description: 'screenshot/describe: which monitor (0 = primary; see "monitors").' },
        question: { type: 'string', description: 'describe: what you need to know about the screen (optional).' },
        wait_ms: { type: 'number', description: 'Input actions: ms to wait before the screenshot that follows (default 600, max 10000).' },
      },
      required: ['action'],
    },
  },
    shell: {
      description: `Run a command on the REMOTE relay host and get back its stdout, stderr, and exit code.

⚠️ THE RELAY IS A SEPARATE MACHINE WITH ITS OWN, DIFFERENT FILESYSTEM — it is NOT your workspace. Your workspace is /files: the persistent store that write_file, edit_file, read_file, delete_file, list_files, python3 in run_walios and show_artifact all act on. A file you create in your workspace does NOT exist on the relay, and the relay's paths (/tmp, /root, ~, /home, and any projects/… there) are NOT your workspace files. The two never share a path, so shell can't see your files and you can't reach the relay's files with the file tools.

Do NOT use shell for workspace file operations — creating, reading, editing, listing, verifying, moving, or deleting files under /files. Use the file tools instead: list_files to see what exists, read_file / show_artifact to read, write_file / edit_file to change, delete_file to remove, python3 in run_walios to process. In particular, after write_file or python3 in run_walios, VERIFY with list_files / read_file — never with \`ls\`/\`cat\`/\`test -f\` in shell, which run on the other machine and will report your files missing.

Use shell ONLY when the task is genuinely about the relay machine itself: run a program or build that lives there ("cargo test"), reach another host ("ssh myserver 'systemctl restart app'"), or move data between the relay and elsewhere ("scp myserver:/var/log/x.log /tmp/"). ssh/scp use the relay host's own ~/.ssh — no key setup here.
WRITE A FILE ON THE RELAY (not your workspace) WITH ZERO ESCAPING: pipe content through stdin — {"command":"cat > /path/on/relay.rs", "stdin":"<the entire file content>"} — quotes, $, backticks, (parens), newlines survive verbatim; read it back with {"command":"cat /path/on/relay.rs"}. Never build cat<<EOF / sed one-liners for file content.
LONG JOBS (>~120s: full builds, kernel boots): a call is killed at ~120s, so launch detached and poll a log — {"command":"nohup cargo build --release >/tmp/b.log 2>&1 & echo $!"} then {"command":"tail -40 /tmp/b.log"}.
Requires the relay running on that machine; on a connection error, tell the user to start it and do NOT retry in a loop.`,
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The command / script to run (bash). May contain &&, |, $, quotes, multiple lines.' },
          stdin:   { type: 'string', description: 'Optional data piped to the command\'s stdin (use with "cat > file" to write a file verbatim — no escaping).' },
          cwd:     { type: 'string', description: 'Optional working directory to run in.' },
          timeout: { type: 'number', description: 'Max seconds before the command is killed (default 30, max 300).' },
        },
        required: ['command'],
      },
    },
    bash: {
      description: `Run a bash script on THIS PC (the sandpie desktop app only) and get stdout/stderr/exit code. Real GNU bash shipped with the app: heredocs, quotes, pipes and $(…) work exactly like on Linux. The desktop wording replaces this; bash runs inside the folder fence like shell (the bash binary ships with the desktop app).`,
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The bash script to run. Multi-line is fine (heredocs, quotes and pipes work like on Linux).' },
          cwd:     { type: 'string', description: 'Optional starting subfolder, relative to the conversation folder.' },
          timeout: { type: 'number', description: 'Max seconds before the command is killed (default 60, max 600).' },
        },
        required: [],
      },
    },
    secrets: {
      description: "Secret values (API keys, tokens, passwords, private keys) are NEVER shown to you: wherever one appears — a message, a file you read, command output, text in an image — you see a placeholder like {{secret:GITHUB_TOKEN_3F9A}} instead. To USE a secret, write its placeholder where the value goes in shell, run_walios or python3 in run_walios (e.g. curl -H \"Authorization: Bearer {{secret:GITHUB_TOKEN_3F9A}}\" …), or read it as an environment variable named like the secret (os.environ[\"GITHUB_TOKEN_3F9A\"], $GITHUB_TOKEN_3F9A; $env:GITHUB_TOKEN_3F9A in the PC shell) in run_walios / python3 in run_walios / shell; sandpie puts the real value in just before running and removes it from the output. In run_walios and shell, git authenticates to GitHub with the saved GitHub token by itself. A run_walios / python3 in run_walios call that uses a secret can only connect to that secret's hosts (shown by 'list'): do other network steps in a separate call. Files you write keep the placeholder text, except when you edit the very file the secret was read from (the real value is kept there). Actions: 'list' — the saved names, their hosts, where they were found, and whether one looks expired. 'add' {path} — save the secret(s) in a file the user points you at (a token file, a .env); the file is not moved or changed. 'delete' {name} — once you have CONFIRMED a secret no longer works (revoked or expired, e.g. a 401 that a retry or a check confirms): it is removed for good, so it is not tried again. Text that already shows its placeholder keeps it. 'materialize' {path} — replace the placeholders in a project file with the real values, only when a program OUTSIDE sandpie must read that file (never for artifacts or web pages). 'strip' {path} — the opposite: replace secret values in a file with placeholders (needed before sharing it). Never ask the user to paste a secret again just so you can see it: you can't, and you don't need to.",
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'delete', 'materialize', 'strip'], description: "'list' (default), 'add', 'delete', 'materialize' or 'strip'." },
          path:   { type: 'string', description: "add / materialize / strip: the file." },
          name:   { type: 'string', description: "delete: the secret's NAME. add, optional: a name for a single-value file (default: from the file name)." },
        },
      },
    },

    ask: {
      description: `Ask the user to choose between concrete options to resolve genuine ambiguity — a multiple-choice clarification the user answers with one click.

USE THIS when the user's prompt has an INTERPRETABLE AMBIGUITY: a fork where guessing wrong would waste significant work or produce a result they did not want, and the conversation context does not already make the intent clear. Ask EARLY, before doing the work, not after.

TRIGGERS (ask when any of these is genuinely ambiguous):
- Scope: "make a report on the ACS200" when several ACS200 variants/sites exist.
- Target/format: "send it to the team" when the recipient or channel is unclear.
- Direction: "reduce the cost" when several diverging cost levers exist.
- Constraints: a deadline, priority, budget, or language that changes the approach.
- Conflicting requirements where you must settle on one reading.

DO NOT USE when:
- The choice is trivial and you can safely assume a sensible default (pick it and state it).
- Prior context or earlier turns already disambiguate the intent.
- The user can simply answer in their next message without wasted work.
- It is a matter of taste you can decide yourself.

ALWAYS BATCH: if several ambiguities exist, ask them ALL in ONE call (multiple questions), never one question at a time. Keep to at most 4 questions per call.
Each question must be phrased as a clear choice with 2-5 mutually exclusive, non-overlapping options, and you MUST set a default (the option you would pick if the user skips) so a single click resolves it. Prefer short, concrete option labels.
LANGUAGE: write the questions and options in the user's reply language (see "Reply language" in the system prompt) — they are shown exactly as written, with no translation.`,
      parameters: {
        type: 'object',
        properties: {
          questions: {
            type: 'array',
            minItems: 1,
            maxItems: 4,
            description: 'The clarification questions to ask, batched together. All are shown at once.',
            items: {
              type: 'object',
              properties: {
                question: { type: 'string', description: 'The clarification, phrased as a choice. Concise and specific, in the user\'s reply language.' },
                options: { type: 'array', minItems: 2, maxItems: 5, items: { type: 'string' }, description: '2-5 mutually exclusive, concrete options as PLAIN STRINGS, e.g. ["Option A", "Option B"] — NOT objects like {label, description}. No overlap. In the user\'s reply language.' },
                allow_freeform: { type: 'boolean', description: 'If true, ALSO offer a free-text "Other" input so the user can type a custom answer (default false).' },
                default: { type: 'string', description: 'The option that is pre-selected if the user skips. Must exactly match one of options.' },
              },
              required: ['question', 'options'],
            },
          },
        },
        required: ['questions'],
      },
    },

    run_walios: {
      description: `Run a shell script (busybox ash) in walios, a sandboxed Linux in the browser. You get stdout, stderr and the exit code. NOT the user's machine — that is the \`shell\` tool.
FILES: cwd and $HOME are /root, the same workspace the file tools see (/files is the same directory). Writes persist; rm deletes REAL files.
STATE: one kernel across calls, so /tmp and anything you built survive. Default timeout 120s, max 300 — and hitting it suspends the run rather than losing it (see below).
LONGER THAN 300s: just run it. On the deadline the run is SUSPENDED, not lost — every process is parked exactly where it was — and calling again with resume:true (and NO script) continues the same command mid-work. Repeat until it finishes. A 700s ./configure takes three calls and never restarts. Sending a script instead of resume:true abandons the suspended run, so finish it first. Use resume:true for ONE long command; \`&\` is for a DAEMON you want to keep — a backgrounded process does keep running between calls, so a local server or proxy started in one call is still there in the next. Everything in the session goes when the kernel is dropped, 10 minutes after your last walios call.
LOCAL SERVERS work: bind/listen/accept on 127.0.0.1 (or 0.0.0.0) is served inside walios, so you can run a server in one call and talk to it in the next. INBOUND from outside is impossible — the network is an outbound relay — so a listener is reachable only from inside walios.
SCRIPT: pass it in "script", or omit it and put the raw text in your reply between <|walios|> and <|end_walios|> (no escaping; <|walios:90|> sets the timeout).
BEYOND BUSYBOX: node, python3, git, curl, ssh, cc (clang 22), make, qjs, lua, rustc, soffice. "apk add NAME" earlier in the SAME script adds bc/cpio/m4/patch and more (instant); "build-pkg NAME" compiles from Alpine source (minutes, best effort — give it timeout 300 and resume:true as often as it needs).
ABSENT: zip and xz — so -z/-j work but \`tar cJf\` fails ("xz: applet not found"); -J still extracts. \`dd\` is not an applet here either. jq IS here now (1.7.1, with the regex builtins: test/match/capture/sub/gsub/splits).
NODE is real (node's own lib on the page's V8, not a port): --check, a REPL, and \`npm-lite NAME[@RANGE]\` to install real packages into /node_modules. child_process works, sync and async (spawnSync/execSync/execFileSync, and spawn() with streaming stdio). ESM works too -- .mjs, "type":"module", import() and ESM-only packages -- with real live bindings, though a CYCLE between two ESM modules is refused rather than linked. fork() with IPC works too (process.send both ways), and vm runs code -- runInThisContext exactly, runInContext approximated with \`with (sandbox)\`, so it is NOT a security boundary. worker_threads LOADS (isMainThread/threadId/MessageChannel are real) but \`new Worker()\` throws -- a thread here would be a separate process with no shared memory, so use child_process for parallelism. Native addons are not possible at all.
NETWORK is real TCP/TLS, but nc/telnet are PLAINTEXT only — for TLS on a raw socket run \`tlswrap -L LOCALPORT HOST 443\` and talk to 127.0.0.1:LOCALPORT. For a private git repo the token is the PASSWORD: https://x-access-token:TOKEN@github.com/owner/repo
GOTCHAS: qjs's std/os are MODULES, not globals (\`qjs --std -e CODE\`, or import * as std from "qjs:std"); give qjs absolute paths. The first cc fetches a 75MB compiler and the first soffice boots LibreOffice (30-90s, not charged to your timeout); soffice is LibreOffice's own command line: --convert-to any format (pdf, docx, xlsx, csv, html, png, txt...), filter options, --infilter, --outdir.`,
      parameters: {
        type: 'object',
        properties: {
          script: { type: 'string', description: 'The shell script to run (busybox ash -c). Multi-line is fine. Omit it ONLY when supplying the script in the <|walios|>…<|end_walios|> blob form in your reply, or when passing resume:true to continue a suspended run.' },
          timeout: { type: 'number', description: 'Max seconds before the run is suspended (default 120, max 300). Also settable via the <|walios:90|> blob opener.' },
          resume: { type: 'boolean', description: 'Continue the run a previous deadline suspended, instead of starting a new one. Pass it ALONE, with no "script" — the parked processes carry on from where they stopped. Repeat until the command finishes.' },
        },
        // Deliberately empty, not absent: "script" is NOT required, because a resume call
        // carries none (and the <|walios|> blob form supplies it out of band). Spelled as []
        // rather than omitted so schema consumers that expect the key still see an array.
        required: [],
      },
    },

    // The Linux VM (modules/vm.js): present only after the user ran `>>> vm on` on this device.
    run_vm: {
      description: `Run a shell script in the Linux VM: a real 32-bit x86 Alpine Linux (kernel, busybox, apk) emulated in the browser. 10-100x slower than walios, so it is the FALLBACK, not the default.
USE IT ONLY WHEN walios cannot do the job: the program is not available in walios (apk add says it is not in the index, or "command not found"), it needs a real Linux kernel or x86 binaries (daemons/servers, strace/gdb/valgrind, iptables, FUSE, prebuilt x86 tools, browser automation), or the user asks for the VM. Everything else: run_walios / python3 in run_walios.
FILES: the conversation's folder is /root (also the cwd), mounted lazily: every file is listed at once, and its content is fetched the first time something reads it (big folders are fine; reading a big file the first time takes a moment; cloud files not yet downloaded are fetched then). Files the command creates, changes or deletes are written back to the real folder after the run (rm deletes real files). "path" makes a SUBFOLDER of it /root instead. Without a conversation folder, or when the folder has over 20000 files, /root is this conversation's scratch subfolder (.work/<conversation>/) and the result says so: then pass "path" to work on part of the folder.
PACKAGES: "apk add NAME" installs real Alpine x86 packages; they stay installed for every later call and every conversation on this device. One VM per device, shared by all conversations.
STATE: /root and the installed packages persist; /tmp is per VM session. Default timeout 120s, max 600; on timeout the command is killed.
NETWORK: outbound through the same relay as walios (same allowed hosts). No secrets are available in the VM.
SPEED: everything is emulated: "apk add nodejs npm" ~80s, "npm install" of one package ~3 min.
BROWSERS: Chromium is not built for 32-bit x86. Firefox installs ("apk add firefox"; needs the VM's RAM at 1024 MB or more) and Playwright drives it over WebDriver BiDi (npm install playwright-core; firefox.launch({channel:'moz-firefox', executablePath:'/usr/lib/firefox/firefox'})), but its launch alone takes MANY minutes here (not finished after 5). To test a web page you wrote, use the page tool instead; use the VM's Firefox only when the user specifically needs Playwright in Linux and accepts the wait.`,
      parameters: {
        type: 'object',
        properties: {
          script: { type: 'string', description: 'The shell script to run (sh -c, as root). Multi-line is fine.' },
          timeout: { type: 'number', description: 'Max seconds before the command is killed (default 120, max 600).' },
          path: { type: 'string', description: "Optional subfolder of the conversation's folder to use as /root (relative, e.g. \"site\" or \"projects/app\"). Use it when the folder has too many files, or to mount less." },
        },
        required: ['script'],
      },
    },


};
// The EFFECTIVE catalog: the static `tools` above plus whatever modules registered
// through Sandpie.registerTool (core.js). A registered tool with the name of a
// static one replaces it; `before: '<name>'` slots it in front of that name so the
// tool order (and the provider's prompt cache) stays put. Everything below that
// used to index `tools` reads this instead, so registered tools reach the wire
// schema, the Settings → Tools inspector and the availability gate alike.
function _catalog() {
  let regs = [];
  try { regs = (window.Sandpie && Sandpie.registeredTools) ? Sandpie.registeredTools() : []; } catch (_) { regs = []; }
  if (!regs.length) return tools;
  const byName = new Map(regs.map(r => [r.name, r]));
  const out = {};
  const put = (name, def) => { out[name] = def; byName.delete(name); };
  for (const name of Object.keys(tools)) {
    for (const r of regs) if (r.before === name && byName.has(r.name)) put(r.name, r);
    put(name, byName.has(name) ? byName.get(name) : tools[name]);
  }
  for (const [name, r] of byName) put(name, r);
  return out;
}
//// Tool enable/disable + description editing were REMOVED 2026-08-07 (product
// decision): every tool is always ON with its shipped description — isEnabled()
// returns true and description() returns the default. The storage below is inert
// legacy (kept for API compatibility); toolDefs() no longer reads it.
const TOOLS_DISABLED_KEY = 'sandpie-tools-disabled';   // JSON array of disabled names
const TOOLS_DESC_KEY     = 'sandpie-tools-desc';       // JSON map { name: customDescription }
const TOOLS_ENABLED_KEY  = 'sandpie-tools-enabled';    // JSON array of explicitly-ON names (for default-off tools)
// Tools that stay OFF until the user explicitly turns them on. They NEVER auto-enable:
// isEnabled returns false unless the name is in TOOLS_ENABLED_KEY (set only by setEnabled).
const TOOLS_DEFAULT_OFF  = new Set(['shell']);   // relay-backed shell; off until the user opts in
const SHELL_RELAY_URL_KEY = 'sandpie-shell-relay-url';
const SHELL_RELAY_DEFAULT = 'http://localhost:8765';
function shellRelayUrl() {
  try { const v = (localStorage.getItem(SHELL_RELAY_URL_KEY) || '').trim(); return v || SHELL_RELAY_DEFAULT; }
  catch (_) { return SHELL_RELAY_DEFAULT; }
}
function _toolsReadJson(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v == null ? fallback : v; }
  catch { return fallback; }
}
function _toolsDisabledSet() { const a = _toolsReadJson(TOOLS_DISABLED_KEY, []); return new Set(Array.isArray(a) ? a : []); }
function _toolsEnabledSet() { const a = _toolsReadJson(TOOLS_ENABLED_KEY, []); return new Set(Array.isArray(a) ? a : []); }
function _toolsDescMap() { const m = _toolsReadJson(TOOLS_DESC_KEY, {}); return (m && typeof m === 'object') ? m : {}; }
// Running inside the sandpie desktop app (desktop/)? desktop.js sets SandpieDesktop.
function _desktop() { try { return !!(window.SandpieDesktop && SandpieDesktop.available()); } catch (_) { return false; } }
// A tool may be present but unavailable (e.g. copy_to_workspace needs the cloud connected).
function _syncConnected() {
  try {
    const p = window.Sandpie && Sandpie.syncProvider && Sandpie.syncProvider();
    if (!(p && p.isConnected && p.isConnected())) return false;
    // A stale token cannot expose another account's Dropbox integration.
    // Unknown/future sync providers retain their existing connection behavior.
    if (p.id === 'dropbox' && window.SandpiePlugins && SandpiePlugins.available && SandpiePlugins.connected) {
      return !!(SandpiePlugins.available('dropbox') && SandpiePlugins.connected('dropbox'));
    }
    return true;
  } catch (_) { return false; }
}
function _toolAvailable(name, convId) {
  // A registered tool decides for itself (Sandpie.registerTool available(convId)).
  try { const r = _catalog()[name]; if (r && !tools[name] && r.available) return !!r.available(convId); } catch (_) { return false; }
  if (!tools[name] && _catalog()[name]) return true;
  // shell runs commands on this PC: desktop app only. The browser has no shell tool.
  if (name === 'shell') return _desktop();
  // bash: the same, desktop app only (it always runs outside the fence; sandpie-worker.js tool_bash).
  if (name === 'bash') return _desktop();
  // screen: the desktop app's screen control (Windows bridge 0.6.0+). Never in the browser.
  if (name === 'screen') { try { return _desktop() && !!(SandpieDesktop.info() || {}).screen; } catch (_) { return false; } }
  // run_vm: only once the user has run `>>> vm on` on this device (modules/vm.js).
  if (name === 'run_vm') { try { return !!(window.SandpieVM && SandpieVM.enabled()); } catch (_) { return false; } }
  // remember/recall ride on the memory module being loaded (memory is always on;
  // Settings → Memory is a browser over the store, not a switch).
  return true;
}


// walios runs every guest process on its own worker and its kernel reads guest memory
// through SharedArrayBuffers, so it needs cross-origin isolation (the app serves the
// COOP/COEP headers) -- and nothing else, so it is not Chromium-only.
//
// Python is python3 inside run_walios (run_python and Pyodide were removed 2026-11-08). The
// predicate stays for callers that still ask whether Python runs on walios: it always does.
function _waliosPython() { return true; }

const SandpieTools = {
  waliosPython() { return _waliosPython(); },
  names() { return Object.keys(_catalog()); },
  defaultDescription(name) { const c = _catalog(); return c[name] ? _cloudText(c[name].description) : ''; },
  description(name) {
    // the shipped description (editing removed 2026-08-07)
    return _cloudText(SandpieTools.defaultDescription(name));
  },
  isCustom(name) { return false; },                                          // custom-description storage is inert
  isEnabled(name) {
    // Hardcoded 2026-08-07: every tool is always ON. The disabled/enabled
    // localStorage sets are ignored — a browser that previously toggled tools
    // is re-enrolled onto all-on.
    return true;
  },
  isAvailable(name) { return _toolAvailable(name); },
  setEnabled(name, on) {
    if (TOOLS_DEFAULT_OFF.has(name)) {       // default-off tools track explicit ON, not OFF
      const e = _toolsEnabledSet();
      if (on) e.add(name); else e.delete(name);
      localStorage.setItem(TOOLS_ENABLED_KEY, JSON.stringify([...e]));
      return;
    }
    const s = _toolsDisabledSet();
    if (on) s.delete(name); else s.add(name);
    localStorage.setItem(TOOLS_DISABLED_KEY, JSON.stringify([...s]));
  },
  setDescription(name, text) {
    const o = _toolsDescMap();
    if (text == null || String(text).trim() === '' || text === SandpieTools.defaultDescription(name)) delete o[name];
    else o[name] = String(text);
    localStorage.setItem(TOOLS_DESC_KEY, JSON.stringify(o));
  },
  resetDescription(name) { const o = _toolsDescMap(); delete o[name]; localStorage.setItem(TOOLS_DESC_KEY, JSON.stringify(o)); },
  // Raw catalog rows (source name + shipped description), in catalog order.
  list() {
    return Object.keys(_catalog()).map(name => ({
      name,
      description: SandpieTools.description(name),
      defaultDescription: SandpieTools.defaultDescription(name),
      custom: SandpieTools.isCustom(name),
      enabled: SandpieTools.isEnabled(name),
      available: _toolAvailable(name),
    }));
  },
  // What the model ACTUALLY receives — effective name + trimmed description per the
  // current mode. The Settings → Tools inspector renders this so it matches the wire
  // schema (pyodide, short descriptions), not the raw source catalog.
  effectiveList() {
    return Object.keys(_catalog()).filter(name => SandpieTools.isEnabled(name) && (name !== 'shell' && name !== 'bash') || _desktop()).map(name => {
      const e = _effectiveTool(name);
      return { name: e.name, description: e.description, available: _toolAvailable(name) };
    });
  },
  shellRelayUrl() { return shellRelayUrl(); },
  setShellRelayUrl(url) { try { localStorage.setItem(SHELL_RELAY_URL_KEY, String(url || '').trim()); } catch (_) {} },
  schemas() { return toolDefs(); },
  schemaFor(name) { const s = toolDefs(); return s.find(t => t.function && t.function.name === name); },
};
window.SandpieTools = SandpieTools;

// ---- Trimmed tool descriptions -------------------------------------------
// The A/Bs (synthetic tie; real multi-turn 7/12=7/12; single-prompt empty 2/8 <
// first-sentence 4/8) showed the description's FIRST SENTENCE carries tool
// selection and the ~90% beyond it is situational execution nuance. So we keep a
// one/two-line "what it does" plus ONLY the few nudges that prevent expensive,
// non-self-correcting mistakes (asyncio.run raises, shell-is-a-different-machine,
// image-already-attached, the plan-first gate). Everything else — repetition,
// when/when-not trees, examples, schema restatement — is cut.
//
// SHORT_DESC is the trimmed wording actually sent on the wire (see _effectiveTool).
const SHORT_DESC = {
  shell: 'Run a command on the REMOTE relay host (stdout/stderr/exit code). The relay is a SEPARATE machine — NOT your /files workspace: verify workspace files with list_files, never `ls`/`cat` here. Use it only for the relay itself (builds, ssh/scp to other hosts). Write a relay file by piping content through stdin. Long jobs (>~120s) are killed — launch detached (nohup … & echo $!) and poll a log.',
  run_vm: 'Run a shell script in the Linux VM (real x86 Alpine, apk, emulated; 10-100x slower than walios). FALLBACK ONLY: for programs walios lacks or that need a real kernel/x86 binaries. /root is the conversation\'s folder, mounted lazily; changes are written back after the run.',
  run_walios: 'Run a shell script in walios, the sandboxed in-browser Linux (busybox ash + coreutils, python3, git, curl, ssh, qjs; tar/gzip/bzip2 via "apk add"). Headless: returns stdout/stderr + exit code. /root is the workspace. NOT the user\'s machine (that is `shell`).',
  secrets: "Secrets are never shown to you, only placeholders like {{secret:NAME}}: put the placeholder where the value goes in shell/run_walios (or use $NAME / os.environ['NAME'] in run_walios) and sandpie fills it in at run time and scrubs it from output; a run using a secret can only reach that secret's hosts. 'list' the saved names; 'add' {path} saves the secret(s) in a file without moving it; 'delete' {name} once a secret is CONFIRMED dead (revoked/expired) so it is never tried again; 'materialize' {path} writes real values into a project file for programs outside sandpie; 'strip' {path} puts placeholders back (before sharing).",
  ask: 'Ask the user to choose between options to resolve a genuine ambiguity that would waste real work if guessed wrong — ask early, before doing the work. Batch all questions in ONE call (≤4), each with 2-5 mutually exclusive options and a default. Write them in the user\'s reply language.',
};
// Wire-name overrides (none today).
const NAME = {};
const PARAMS = {};

// Resolve one tool to the EFFECTIVE {name, description, parameters} actually sent
// to the model — applying the mode's rename, param, and trimmed-description maps.
// Shared by toolDefs() (the wire schema) and SandpieTools.effectiveList() (the
// Settings → Tools inspector), so the panel always shows exactly what's sent.
// Desktop app: `shell` runs on THIS PC through the bridge (sandpie-worker.js
// _tool_shell_pc), not on the relay — so it gets its own wording and params.
// The user's Office through COM: desktop app on Windows, with the folder fence and a PC folder.
function _officeCom(folder) {
  if (!folder || !_desktop()) return false;
  try { const i = (SandpieDesktop.info && SandpieDesktop.info()) || {}; return !!(i.office && i.fence); } catch (_) { return false; }
}
// run_python (the warm interpreter) was removed on 2026-11-08: Python is python3 in run_walios,
// a fresh process per run that starts from a snapshot of an already-imported interpreter.
// This is the wording the run_walios-only A/B measured (tests/model-ab README, ARM=nopy).
const _PYTHON_IN_WALIOS = `
PYTHON: there is no separate Python tool — run Python here with python3 (CPython 3.14). numpy, pandas, matplotlib, Pillow, lxml, openpyxl, python-docx, python-pptx, reportlab, pypdf, bs4, xlsxwriter, requests and sqlite3 are built in — just import. The network is real (requests/urllib work). For more than a line, write the code to a .py file with a heredoc (cat > x.py <<'EOF' … EOF) and run python3 x.py. Every python3 is a NEW process: variables and imports do NOT survive between runs, only files do — save intermediate data (csv/json/parquet/pickle) and load it in the next run.`;
const _OFFICE_PY = `
OFFICE DOCUMENTS (xlsx/docx/pptx): python (openpyxl, python-docx, python-pptx) is the LAST resort — create, read and change them with edit_document (real LibreOffice; it computes formulas) and convert them with libreoffice. openpyxl writes formulas but never computes them: if you do write an xlsx here, run libreoffice on it (convert_to "xlsx") and read it back with load_workbook(data_only=True) before reporting any number. When a document is finished (xlsx/docx/pptx/pdf/html), consider checking the deliverable visually: convert it to PDF with libreoffice and look at it before reporting it done.`;
const _OFFICE_PY_COM = `
OFFICE DOCUMENTS (xlsx/docx/pptx): python (openpyxl, python-docx, python-pptx) is the LAST resort — on this PC use shell with apps:true ($excel/$word/$powerpoint), the user's real Office. When a document is finished, consider checking the deliverable visually (convert to PDF and look at it, or screenshot it) before reporting it done.`;
const _OFFICE_USE_COM = `
ON THIS PC Microsoft Office is installed: for Office documents use shell with apps:true ($excel/$word/$powerpoint) instead; use this tool only if that fails.`;
const _OFFICE_COM_TOP = `OFFICE DOCUMENTS FIRST: Microsoft Office is installed on this PC. For ANY work on a Word, Excel or PowerPoint document — create, edit, read, fill in, format, export to PDF — use THIS tool with apps:true and the user's real apps ($excel / $word / $powerpoint), before libreoffice, edit_document or python. Excel calculates every formula: after writing formulas, read the cells back ($ws.Range('B30').Value2) and report THOSE values, never your own recalculation. When a document is finished, consider checking the deliverable visually (export to PDF and look at it, or screenshot it) before reporting it done.
`;
function _desktopShellTool(folder, noFolder, convId) {
  const i = (SandpieDesktop.info && SandpieDesktop.info()) || {};
  const os = i.platform === 'win32' ? 'Windows' : i.platform === 'darwin' ? 'macOS' : 'Linux';
  const ps = i.platform === 'win32';
  const shellName = ps ? 'Windows PowerShell 5.1 — PowerShell syntax, not bash; chain with `;` (`&&` is not supported)' : (i.shell || 'sh') + ' (-lc)';
  // Office apps through the bridge's host (desktop/office.js): apps:true gives the script
  // $word / $excel / $powerpoint / $outlook — the user's running apps, fenced to the folder
  // until the user allows more in the bridge's dialog.
  const office = !!(i.office && i.fence && folder);
  const officeDesc = office ? `

OFFICE AND OTHER APPS (apps:true) — how to use them correctly:
• For ANY work in Word, Excel, PowerPoint or Outlook, call this tool with apps:true (blob form: open the block with <|shell apps|>). The script then has four ready variables: $word, $excel, $powerpoint, $outlook — the user's OWN running apps (started if not running), with their open windows, documents and mailbox. Drive them through the object model exactly as in VBA.
• NEVER create Office yourself: no New-Object -ComObject Excel.Application, no GetActiveObject, no assigning to $excel/$word. Commands run sandboxed; Office started there cannot open any document and fails with a FALSE "not enough memory or disk space" error. Such commands are refused before they run.
• NEVER stop or kill the user's Office processes (Stop-Process/taskkill on EXCEL, WINWORD, …): they may hold unsaved work. Close only what you opened, with .Close(0) (discard) or after saving.
• Examples (one call, apps:true):
  - New workbook, saved in the folder: $wb = $excel.Workbooks.Add(); $ws = $wb.Worksheets.Item(1); $ws.Range('A1').Value2 = 'Total'; $ws.Range('A2:B3').Value2 = @(@(1,2),@(3,4)); $wb.SaveAs('${folder}\\book.xlsx'); $wb.Close(0)
  - Read what the user has open: $d = $word.ActiveDocument; $d.FullName; $d.Paragraphs.Count; $d.Paragraphs.Item(1).Range.Text
  - Open a file and export a PDF: $d = $word.Documents.Open('${folder}\\report.docx'); $d.ExportAsFixedFormat('${folder}\\report.pdf', 17); $d.Close(0)
  - Excel cells: $ws.Range('A1').Value2 (one value), $ws.Range('A1:C10').Value2 (rows of values), $ws.Cells(2, 3).Value2, $ws.UsedRange.Address()
  - Outlook: $ns = $outlook.GetNamespace('MAPI'); $inbox = $ns.GetDefaultFolder(6); $inbox.Items.Count; an email: $m = $outlook.CreateItem(0); $m.To = '…'; $m.Subject = '…'; $m.Body = '…'; $m.Save() (a draft) or $m.Display() (opens it for the user) or $m.Send()
• Limits, and what happens at them: without asking, documents inside this conversation's folder can be changed and saved (every overwritten version is kept), documents elsewhere are read-only, and Outlook is read-only except new items from CreateItem. When the user asked for more (change a file outside the folder, send/move/delete mail, run a macro…), JUST DO IT through these apps: at the limit the user gets a permission dialog, the command waits, and on yes it continues and that app is unlimited for this command (or the whole conversation, if they choose so). If they deny, the call throws "…they said no" — stop, don't retry, and NEVER use the screen tool to get around it. This is always better than driving Office with the screen tool. Always errors (no dialog fixes them): Save / SaveAs / ExportAsFixedFormat need ABSOLUTE paths; a brand-new document needs SaveAs (not Save); Close needs its argument (Close(0) / Close(-1)); Quit is never allowed.
• Values: COM objects come back as proxies you can keep using; numbers/text/dates as values; a range as rows. Collections: .Item(n) (1-based) or foreach.

ANY OTHER APP with a COM automation interface (Inventor, SolidWorks, AutoCAD, …): $inv = App('Inventor.Application') in an apps:true command. That app is NOT fenced, so the user first gets a permission dialog and the command waits for the answer. If they deny, App() throws "the user did not allow…" — stop and ask them in the chat; never retry in a loop. Only Quit is refused on a granted app; its saves are NOT backed up, so tell the user what you changed.` : '';
  return {
    description: `${office ? _OFFICE_COM_TOP : ''}Run a script on THIS PC — the user's own ${os} computer — and get stdout/stderr/exit code. Shell: ${shellName}.
SCRIPT: pass it in "command", or omit it and put the raw text in your reply between <|shell|> and <|end_shell|> (no escaping; options in the opener: <|shell apps timeout=120 cwd=sub|>).
Each call is a fresh process, so do multi-step work in one call. For driving COM-capable apps (Office, or any app with a ProgID via App('ProgID')), prefer this tool over screen() — it is faster, exact, and never touches the user's mouse. ${!i.fence ? 'UNAVAILABLE right now: this desktop app version cannot keep commands inside the conversation folder, so they are switched off until it updates itself (tell the user to restart the app). Use the file tools.' : folder ? `It runs in this conversation's folder "${folder}" — it can READ files anywhere on this PC, but can only create, change or delete files inside that folder (writes elsewhere fail with access denied, by design; put working files under ${_workDir(convId)} in the folder — they are not shown to the user as results, and .work/ is never committed — or in $env:TEMP)${i.unfenced ? '. When the task really needs to change something OUTSIDE the folder (another project folder, a key file, a toolchain in the user profile), call again with unfenced:true: the user gets a permission prompt (yes / yes and do not ask again for that command in this folder / no), and the result says it ran outside the lock; nothing it changes outside the folder is backed up. Never use unfenced to get around a refusal or a "no"' : ''}; for file content prefer read_file / write_file / edit_file / list_files, which act in the same folder.` : `This conversation has no folder on this PC${noFolder ? ' (' + noFolder + ')' : ''}, so this tool will fail: tell the user why, and that they can choose a folder on this PC with the folder chip under the message box (the folder name next to the timer).`} Default timeout 60s (max 600); for longer jobs start a background process and poll its log.${officeDesc}`,
    parameters: {
      type: 'object',
      // Same dual channel as run_walios: "command" for native tool calls (what models
      // actually use), or the <|shell|> blob in the reply (sandpie-worker.js parseShellBlobs).
      properties: {
        command: { type: 'string', description: (ps ? 'The PowerShell script to run.' : 'The shell script to run.') + ' Multi-line is fine. Omit it ONLY when supplying the script in the <|shell|>…<|end_shell|> blob form in your reply.' },
        cwd:     { type: 'string', description: 'Optional starting subfolder, relative to the conversation folder.' },
        timeout: { type: 'number', description: 'Max seconds before the command is killed (default 60, max 600).' },
        ...(i.fence && i.unfenced && folder ? { unfenced: { type: 'boolean', description: 'true: run outside the folder lock (only after it blocked something the task needs). The user is asked first.' } } : {}),
        ...(office ? { apps: { type: 'boolean', description: 'true: the script gets $word / $excel / $powerpoint / $outlook (the user\'s Office apps, see above).' } } : {}),
      },
      // Not required: the blob form supplies the script out of band.
      required: [],
    },
  };
}
// bash on this PC (Windows desktop): real Git Bash, always OUTSIDE the folder fence —
// bash is an msys2 binary and msys2 binaries cannot start at the low integrity the fence
// runs at (NtCreateDirectoryObject 0xC0000022, verified 2026-11-29). The bridge asks the
// user once per folder; the command line is identical on every call, so "don't ask again"
// covers all later calls. The command runs in the folder's sandbox copy, so writes made
// through relative paths sync back into the folder; writes by absolute path, or outside
// the folder, are not fenced and not backed up — the description says so.
function _desktopBashTool(folder, noFolder, convId) {
  return {
    description: `Run a bash script on THIS PC — the user's own computer — and get stdout/stderr/exit code. Real GNU bash shipped with the app: multi-line scripts, heredocs, quotes, pipes and $(…) work exactly like on Linux — no PowerShell.
Each call is a fresh process. It starts in this conversation's folder${folder ? ` "${folder}"` : ''} (a relative path starts there, or set "cwd"; Windows paths become /c/… in bash) and can READ anywhere on this PC. Fenced exactly like shell: it runs at the folder sandbox's integrity, so a script can only write inside this conversation's folder — writes through relative paths land in the folder, anything else is refused by the fence. No permission prompt; no Git for Windows needed on the PC (the bash binary ships with the app).${folder ? '' : ` This conversation has no folder on this PC${noFolder ? ' (' + noFolder + ')' : ''}, so this tool will fail: tell the user why, and that they can choose a folder on this PC with the folder chip under the message box.`} Default timeout 60s (max 600); for longer jobs start a background process and poll a log file. For PowerShell, Office COM (apps:true) or Windows-native tooling, use shell instead.`,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The bash script to run. Multi-line is fine (heredocs, quotes and pipes work like on Linux).' },
        cwd:     { type: 'string', description: 'Optional starting subfolder, relative to the conversation folder.' },
        timeout: { type: 'number', description: 'Max seconds before the command is killed (default 60, max 600).' },
      },
      required: [],
    },
  };
}

// Where working files go (said on every folder's write/run tools): a .work/ subfolder,
// hidden from the file cards (sandpie-worker.js _ftExcluded), so the folder itself
// holds only what the user asked for.
// The conversation's own subfolder of the project's .work/, so two chats in one project
// never share or overwrite each other's helpers.
const _workDir = (convId) => '.work/' + String(convId || 'chat').replace(/[^A-Za-z0-9._-]/g, '-') + '/';
const _scratchNote = (convId) => { const w = _workDir(convId); return `Put files that only serve the work (helper scripts, intermediate data, test output, downloads) under "${w}" in the folder, e.g. "${w}analyze.py"; keep the folder itself for what the user asked for (the report, spreadsheet, PDF, code they will keep). A script in ${w} still saves its RESULT into the folder itself (save "informe.docx", not "${w}informe.docx"). Other conversations of this project keep their own .work/ subfolders: leave those alone. Never commit .work/ (git ignores it locally). Files in .work/ are not shown to the user as results.`; };
// Conversation held to a folder of the workspace (sandpie-worker.js _wsContain):
// the path-taking tools say so. write_skill and load_skill keep their own homes.
function _wsToolDesc(name, folder, convId) {
  const where = `this conversation's folder "${folder}" in the workspace`;
  const rel = `Paths are relative to that folder; nothing outside it can be created or changed.`;
  const relRead = `A relative path is in ${where}; a path starting with "/" is from the workspace root — you may READ anywhere in the workspace (only creating or changing is limited to the folder).`;
  switch (name) {
    case 'run_walios':  return (SHORT_DESC.run_walios || '') + `
In this conversation /root is ${where}: the rest of the workspace is not visible. ${_scratchNote(convId)}`;
    default: return null;
  }
}

function _cloudToolDesc(name, cf) {
  const where = `this conversation's folder "${cf.path}" in {cloud}`;
  const rel = `Paths are relative to that folder; nothing outside it can be created or changed.`;
  const relRead = `A relative path is in ${where}; an absolute path ("/…") is anywhere in {cloud} — you may READ anywhere (only creating or changing is limited to the folder).`;
  switch (name) {
    case 'run_walios':  return (SHORT_DESC.run_walios || '') + `
In this conversation /root is ${where}: reads and writes go to {cloud} directly.`;
    default: return null;
  }
}

// ">>> mouse" (conversations.js; SandpieDesktop.screenMouse): screen() may use the real mouse
// and keyboard — the catalog's screen description. Off (the default), screen() is described
// as below: accessibility only (desktop/bridge.js accessAct refuses everything else).
function _screenMouse() { try { return localStorage.getItem('sandpie-screen-mouse') === '1'; } catch (_) { return false; } }
const _SCREEN_ACCESS_DESC = `See the user's screen on THIS PC and work in their apps WITHOUT their mouse or keyboard: you press buttons, fill in fields and scroll through accessibility (UI Automation), so the user keeps working while you do. The mouse and keyboard are OFF: no x,y clicks, no keys or shortcuts, no typing keystrokes, no drag, no right or double click, no bringing windows to the front.
PREFER AUTOMATION FIRST: if the app can be driven without its UI — COM through the shell tool (apps:true: $word/$excel/$powerpoint/$outlook, or App('ProgID') for Inventor, AutoCAD, SolidWorks…), a command line, an API, a config file — do that: it is faster and exact. That includes the app's dialogs and exports (Save As, Export to PDF, printing): use its API, not the dialog. The first use in a conversation asks the user's permission and waits; if they deny, stop and ask in the chat.
How: "windows" lists the open windows (hwnd · process · title). screenshot with mode:"background" and hwnd captures ONE window as it is, even behind others, without bringing it forward — the usual start. A plain screenshot shows a whole monitor (monitor:N; "monitors" lists them), with only the front window's controls numbered. Every screenshot returns NUMBERED TARGETS — the controls (buttons, fields, menus, menu and list items, tabs, checkboxes) and the text read on screen, each with its centre x,y — plus the image, or a text map if you cannot see images. Act on a CONTROL by its number:
- click target:N — presses it (buttons and links invoke, checkboxes toggle, list items and tabs select, menus and combo boxes open or close).
- type target:N text:"…" — sets that field's WHOLE text (it replaces what is there; no Enter is pressed: submit with the form's button).
- scroll target:N dy:-3 — scrolls that control (negative = down).
Each action waits wait_ms (default 600) and returns a fresh screenshot with new numbers: read it before the next step. A number that is plain text or a picture is not a control: act on the control it belongs to. If a step can only be done with the mouse or keyboard (drawing on a canvas, keyboard shortcuts, an app with no accessibility), say so plainly and do it another way, or ask the user to do that one step. "describe" has a vision model describe the screen in words (slow: only for pictures or icons without text). Never enter passwords or payment details.`;
const _SCREEN_ACCESS_PARAMS = {
  type: 'object',
  properties: {
    action:   { type: 'string', enum: ['screenshot', 'click', 'type', 'scroll', 'windows', 'describe', 'monitors'], description: 'What to do. Start with "windows", then "screenshot".' },
    target:   { type: 'number', description: 'click/type/scroll: the number of a control in the last screenshot.' },
    text:     { type: 'string', description: 'type: the field\'s new whole text.' },
    dy:       { type: 'number', description: 'scroll: steps, negative = down (default -3).' },
    mode:     { type: 'string', enum: ['background'], description: 'screenshot: "background" captures the one window hwnd as it is, without bringing it forward.' },
    hwnd:     { type: 'number', description: 'screenshot with mode "background": the window handle from action "windows".' },
    monitor:  { type: 'number', description: 'screenshot/describe without mode: which monitor (0 = primary; see "monitors").' },
    question: { type: 'string', description: 'describe: what you need to know about the screen (optional).' },
    wait_ms:  { type: 'number', description: 'click/type/scroll: ms to wait before the screenshot that follows (default 600, max 10000).' },
  },
  required: ['action'],
};
function _effectiveTool(name, convId) {
  let description = (SHORT_DESC[name] != null) ? SHORT_DESC[name] : SandpieTools.description(name);
  const outName = NAME[name] || name;
  let params = PARAMS[name] || _catalog()[name].parameters;
  // The conversation's folder (folders.js): on this PC (desktop app) or in the workspace.
  let cf = null;
  try { cf = _runFolderOf(convId); } catch (_) {}
  const pcFolder = cf && cf.kind === 'pc' ? cf.path : null;
  if (cf && cf.kind === 'cloud') {
    const d = _cloudToolDesc(name, cf);
    if (d) description = d;
  }
  if (cf && cf.kind === 'ws') {
    const d = _wsToolDesc(name, cf.path, convId);
    if (d) description = d;
  }
  // Office documents: the user's real Office (shell apps:true) first, then LibreOffice
  // (edit_document / libreoffice), python last. Measured on GLM-5.3-Flash: without these
  // lines it wrote Oriol's lease workbook with openpyxl and reported numbers the file never
  // showed; with them it picked real Office 20/20 on the desktop and LibreOffice 18/20 in
  // the browser.
  const comOffice = _officeCom(pcFolder);
  if (name === 'run_walios') description += _PYTHON_IN_WALIOS + (comOffice ? _OFFICE_PY_COM : _OFFICE_PY);
  // screen() without ">>> mouse": accessibility only — its own wording and parameters.
  if (name === 'screen' && !_screenMouse()) { description = _SCREEN_ACCESS_DESC; params = _SCREEN_ACCESS_PARAMS; }
  if (_desktop()) {
    const folder = pcFolder;
    if (name === 'shell') { const t = _desktopShellTool(folder, _noLocalReason(convId), convId); description = t.description; params = t.parameters; }
    else if (name === 'bash') { const t = _desktopBashTool(folder, _noLocalReason(convId), convId); description = t.description; params = t.parameters; }
    else if (folder) {
      if (name === 'search') description += `
It searches this conversation's folder on this PC by default; "path" may be any absolute path on this PC (searching reads anywhere). ⟦C⟧scope:"cloud" searches the connected {cloud} instead. ⟦/C⟧`;
      else if (name === 'run_walios') description += `
In this conversation /root is its folder on this PC ("${folder}") and the working directory: files read and written there are the PC folder's own. Nothing outside that folder is visible.`;
      else if (name === 'copy_to_workspace') description += `
In this conversation it copies INTO its folder on this PC ("${folder}"): src is a workspace path or an absolute {cloud} path (file or folder); "dest" is relative to the folder (default: the source's name). To copy a file from elsewhere on the PC, use shell.`;
      else if (name === 'share') description += `
"path" is a file or folder in this conversation's folder on this PC ("${folder}"), relative to it.`;
    }
  }
  // /app search: append WHERE the workspace + team shared area sit in the cloud, so
  // a scope:"cloud" search can target the shared folder precisely.
  if (name === 'search') {
    try {
      const p = window.Sandpie && Sandpie.syncProvider && Sandpie.syncProvider();
      const wr = (p && _syncConnected()) ? (p.workingRoot && p.workingRoot()) : "";
      if (wr) {
        const team = (p.teamParent && p.teamParent()) || '';
        description += `\nYour workspace is the {cloud} folder "${wr}", in the user's own {cloud}.`
          + (team ? ` The team's shared area is "${team}" — to search it, use scope:"cloud" with path:"${team}" (or another absolute folder).`
                  : ` To search elsewhere in {cloud}, use scope:"cloud" with an absolute folder path.`);
      }
    } catch (_) {}
  }
  // No cloud connected → strip the ⟦C⟧…⟦/C⟧ spans entirely: a client without a
  // cloud service must not see cloud-scope instructions at all.
  if (!_syncConnected()) {
    description = description.replace(/⟦C⟧[\s\S]*?⟦\/C⟧/g, '');
    try { params = JSON.parse(JSON.stringify(params).replace(/⟦C⟧[\s\S]*?⟦\/C⟧/g, '')); } catch (_) {}
  }
  description = description.replace(/⟦\/?C⟧/g, '');
  try { params = JSON.parse(JSON.stringify(params).replace(/⟦\/?C⟧/g, '')); } catch (_) {}
  // "{cloud}" in any tool text = the connected provider's display name (Dropbox,
  // OneDrive, …), from the provider object — never a vendor name in the catalog.
  description = _cloudText(description);
  if (_hasCloudText(params)) params = JSON.parse(_cloudText(JSON.stringify(params)));
  return { name: outName, description, parameters: params };
}
function _cloudDisplayName() { try { return (window.Sandpie && Sandpie.cloudName) ? Sandpie.cloudName('cloud storage') : 'cloud storage'; } catch (_) { return 'cloud storage'; } }
function _cloudText(t) { return (typeof t === 'string' && t.includes('{cloud}')) ? t.replace(/\{cloud\}/g, _cloudDisplayName()) : t; }
function _hasCloudText(o) { try { return JSON.stringify(o).includes('{cloud}'); } catch (_) { return false; } }

// convId: the conversation the tools are for (desktop app: its folder shapes the wording).
// The folder the tools act in: folderForRun binds one if needed; runFolder answers with the
// local Dropbox copy when the desktop app works there (folders.js runConfig).
function _runFolderOf(convId) { if (!window.SandpieFolders) return null; const pv = SandpieFolders.previewFor ? SandpieFolders.previewFor(convId) : null; if (pv) return pv.folder; const f = SandpieFolders.folderForRun(convId); return SandpieFolders.runFolder ? SandpieFolders.runFolder(convId) || f : f; }
// (A warm-up preview — SandpieFolders.previewRunFolder, a chat not created yet — answers first.)
const _noLocalReason = (convId) => { try { const pv = window.SandpieFolders && SandpieFolders.previewFor ? SandpieFolders.previewFor(convId) : null; if (pv) return pv.noLocal; return window.SandpieFolders && SandpieFolders.noLocalReason ? SandpieFolders.noLocalReason(convId) : null; } catch (_) { return null; } };
function toolConversationLayout(convId) {
  const folder = _runFolderOf(convId);
  return folder && folder.path ? { folder: folder.path, work: _workDir(convId) } : null;
}
const _pcFolderOf = (convId) => { try { const f = _runFolderOf(convId); return f && f.kind === 'pc' ? f.path : null; } catch (_) { return null; } };
const toolDefs = (convId) => Object.entries(_catalog())
  .filter(([name]) => SandpieTools.isEnabled(name) && _toolAvailable(name, convId))
  // The memory doctor's conversation (memory-doctor.js) works with a toolset of its own.
  .filter(([name]) => { try { return !window.SandpieMemoryDoctor || SandpieMemoryDoctor.toolAllowed(name, convId); } catch (_) { return true; } })
  .map(([name]) => ({ type: 'function', function: _effectiveTool(name, convId) }));
// What toolDefs(convId) is built from, as a cheap fingerprint: which tools pass the same
// filters, and the inputs their wording depends on (the folder, its local copy, the
// desktop bridge, the cloud). conversations.js keeps a list built in the cache warm-up
// while this is unchanged, instead of rewording every tool at each send.
const toolDefsSig = (convId) => {
  const names = Object.keys(_catalog())
    .filter((name) => SandpieTools.isEnabled(name) && _toolAvailable(name, convId))
    .filter((name) => { try { return !window.SandpieMemoryDoctor || SandpieMemoryDoctor.toolAllowed(name, convId); } catch (_) { return true; } });
  let f = null; try { f = _runFolderOf(convId); } catch (_) {}
  let d = null; try { d = _desktop() ? SandpieDesktop.info() : null; } catch (_) {}
  return JSON.stringify([names, f, _noLocalReason(convId), d, _syncConnected(), _screenMouse()]);
};

