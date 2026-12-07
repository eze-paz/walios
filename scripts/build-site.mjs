#!/usr/bin/env node
// Rebuild the public GitHub Pages site (index.html + browser/) from the production sources,
// so the page runs the same kernel, boot code and package index as sandpie.
//
//   node scripts/build-site.mjs --sandpie ../sandpie --extra <dir> --pkg-base <url>
//
// Sources:
//   kernel/                    workers, xterm, selftest, bin/, walios-node-poc/ (node runtime)
//                              (this repo, the source of truth)
//   <sandpie> origin/main      modules/walios-backend.js, modules/walios-sitecustomize.py,
//                              walios/aports-catalog.json
//   --extra <dir>              files only the server has: cacert.pem, busybox.links,
//                              xzminidec.c, pkgcache/index.json, bin/npm-lite
//   --pkg-base <url>           the public package release the OS images come from
//                              (https://<cdn>/pkgs-YYYY-MM-DD/), see README "Hosting"
//
// The site differs from production only where a static host must: no Dropbox sync, no
// server package cache, WISP relay opt-in, a COOP/COEP service worker, OS images from the
// CDN with no fallback to sandpie's server, and node's absolute /walios/walios-node-poc/
// stub path made relative. Every rewrite below must match exactly once, or the build stops: a
// silent no-op is how a site copy drifts.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
for (const k of ['sandpie', 'extra', 'pkg-base']) if (!args[k]) { console.error('missing --' + k); process.exit(2); }
if (!/^https:\/\/.+\/$/.test(args['pkg-base'])) { console.error('--pkg-base must be an https URL ending in /'); process.exit(2); }

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const K = path.join(ROOT, 'kernel'), B = path.join(ROOT, 'browser'), X = path.resolve(args.extra);
const show = (p) => execFileSync('git', ['-C', args.sandpie, 'show', 'origin/main:' + p], { maxBuffer: 1 << 28 });
const read = (p) => fs.readFileSync(p, 'utf8');
const write = (p, d) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d); };
function sub(s, from, to, what) {
  const n = typeof from === 'string' ? s.split(from).length - 1 : (s.match(new RegExp(from.source, from.flags.includes('g') ? from.flags : from.flags + 'g')) || []).length;
  if (n !== 1) throw new Error(`${what}: expected 1 match, found ${n}`);
  return s.replace(from, to);
}

// ---- kernel files, verbatim (wali-worker.js gets one rewrite) ----
for (const f of ['wali-proc-worker.js', 'opfs-worker.js', 'wisp-worker.js', 'xterm.js', 'xterm.css', 'xterm-addon-fit.js', 'selftest.html'])
  fs.copyFileSync(path.join(K, f), path.join(B, f));
// kernel/ may already carry the site form (abb60dd synced it back from browser/): keep it then.
const SITE_NODE_URL = "const NODE_WORKER_URL = new URL('walios-node-poc/node-proc-worker.js', self.location.href).href;   // site build: next to this worker";
const kw = read(path.join(K, 'wali-worker.js'));
write(path.join(B, 'wali-worker.js'), kw.includes(SITE_NODE_URL) ? kw : sub(kw,
  "const NODE_WORKER_URL = '/walios-node-poc/node-proc-worker.js';", SITE_NODE_URL, 'wali-worker NODE_WORKER_URL'));
fs.rmSync(path.join(B, 'bin'), { recursive: true, force: true });
fs.cpSync(path.join(K, 'bin'), path.join(B, 'bin'), { recursive: true });
fs.copyFileSync(path.join(X, 'bin', 'npm-lite'), path.join(B, 'bin', 'npm-lite'));
for (const f of ['cacert.pem', 'busybox.links', 'xzminidec.c']) fs.copyFileSync(path.join(X, f), path.join(B, f));

// pkgcache: only what this site actually serves (the server's cache also lists rclone,
// whose module is above GitHub's 100 MB file cap).
const cache = JSON.parse(read(path.join(X, 'pkgcache', 'index.json')));
cache.packages = cache.packages.filter((n) => fs.existsSync(path.join(B, 'pkgcache', n + '.wasm')));
write(path.join(B, 'pkgcache', 'index.json'), JSON.stringify(cache, null, 1) + '\n');

// ---- from sandpie: boot code, python shim, catalog, node ----
let wb = show('modules/walios-backend.js').toString();
wb = sub(wb, "fetch('/modules/walios-sitecustomize.py?v=5')", "fetch(base + 'walios-sitecustomize.py?v=5')", 'backend sitecustomize');
wb = sub(wb, "node: '/walios/walios-node-poc/node-stub.wasm',", "node: (g.WALIOS_NODE_BASE || '/walios/walios-node-poc/') + 'node-stub.wasm',", 'backend node stub');
// GitHub release asset names cannot contain '/': publishing openssh/ssh.wasm stores it as
// openssh.ssh.wasm, so the CDN only has the flattened name.
wb = sub(wb, "const OSSH = 'openssh/',", "const OSSH = 'openssh.',", 'backend openssh prefix');
write(path.join(B, 'walios-backend.js'), wb);
write(path.join(B, 'walios-sitecustomize.py'), show('modules/walios-sitecustomize.py'));
write(path.join(B, 'aports-catalog.json'), show('walios/aports-catalog.json'));
const NODE = path.join(B, 'walios-node-poc');
fs.rmSync(NODE, { recursive: true, force: true });
for (const f of ['node-proc-worker.js', 'poc-bundle.js', 'node-lib.json.gz', 'constants.json', 'node-options.json',
                 'node-stub.wasm', 'crypto.wasm', 'zlib.wasm', 'http2.wasm'])
  fs.copyFileSync(path.join(K, 'walios-node-poc', f), path.join(NODE, f));

// ---- terminal.html: production page + the static-host patches ----
const wbV = (wb.match(/WORKER_V = '([^']+)'/) || [])[1];
let t = read(path.join(K, 'terminal.html'));
t = sub(t, '<span class="ver">native wasm</span>', '<span class="ver" id="ver">native wasm</span>', 'ver id');
t = sub(t, /(\n    <button id="pkgbtn">)/,
  '\n    <a id="ghlink" href="https://github.com/eze-paz/walios" title="source, README, how it works" style="margin-left:8px;font:500 11px/1 var(--mono);color:var(--dim);text-decoration:none;border:1px solid var(--line);border-radius:9px;padding:9px 10px">GitHub ↗</a>$1',
  'GitHub link');
t = sub(t, /<script src="\/modules\/walios-backend\.js\?v=\d+"><\/script>[\s\S]*?<script src="walios-sync\.js\?v=1"><\/script>/,
  `<script>
// Site build: OS images and bundles come from the public package release (GitHub Releases
// behind a Cloudflare Worker), never from this static host or from sandpie's server.
self.WALIOS_PKG_BASE = ${JSON.stringify(args['pkg-base'])};
self.WALIOS_NODE_BASE = new URL('walios-node-poc/', document.baseURI).pathname;
</script>
<script src="walios-backend.js?v=${wbV}"></script>`, 'backend + dropbox scripts');
t = sub(t, '<script src="xterm-addon-fit.js"></script>\n<script>', `<script src="xterm-addon-fit.js"></script>
<!-- Cross-origin isolation shim. The worker-per-process engine needs SharedArrayBuffer,
     which browsers only expose on a cross-origin-isolated page. A static host (GitHub
     Pages) sends no COOP/COEP headers, so register a service worker that adds them and
     reload once. ?noisolation skips this. -->
<script>
if (!crossOriginIsolated && 'serviceWorker' in navigator && !/[?&]noisolation\\b/.test(location.search)) {
  navigator.serviceWorker.register(self.WALIOS_SW || 'coi-sw.js').then((r) => {
    if (sessionStorage.getItem('coi-reloaded')) return;           // one reload only
    sessionStorage.setItem('coi-reloaded', '1');
    if (r.active && !navigator.serviceWorker.controller) location.reload();
    else navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  }).catch(() => {});
}
</script>
<script>
if (typeof SharedArrayBuffer !== 'function') {
  const el = document.getElementById('term');
  el.style.cssText = 'padding:24px;font:14px/1.6 "IBM Plex Mono",monospace;color:#b9c6cf';
  el.textContent = ('serviceWorker' in navigator && !/[?&]noisolation\\b/.test(location.search))
    ? 'walios: enabling cross-origin isolation (one-time reload)…'
    : 'walios: this page needs cross-origin isolation (SharedArrayBuffer). Serve it with COOP/COEP headers (python3 coi.py) or let coi-sw.js add them.';
  throw new Error('walios: no SharedArrayBuffer (not cross-origin isolated)');
}
</script>
<script>`, 'COI shim');
t = sub(t, /opfsWorker\.addEventListener\('message', \(ev\) => \{[\s\S]*?\ndocument\.addEventListener\('visibilitychange'[^\n]*\n/,
  `opfsWorker.addEventListener('message', (ev) => {
  const m = ev.data || {};
  // No cloud sync on this build: OPFS (/root) is this browser's own persistent disk.
  if (m.t === 'opfs-changed' && m.rels) dropTombs(m.rels);
  else if (m.t === 'opfs-removed' && m.rels) addTombs(m.rels);
});
opfsWorker.postMessage({ t: 'sab', sab: opfsSab, dbxToken: null, dbxBeta: false });
`, 'opfs/dropbox block');
t = sub(t, /const wispSab = new SharedArrayBuffer\(([^;]+)\);[^\n]*\nconst wispWorker = new Worker\('wisp-worker\.js'\);\nconst RELAY_URL = [\s\S]*?wispWorker\.postMessage\(\{ t: 'sab', sab: wispSab, url: RELAY_URL \}\);\n/,
  (_, size) => `// A static host (GitHub Pages) has no relay, so networking is opt-in: pass
// ?wisp=wss://your-relay/wisp once (remembered in localStorage) or run relay/
// wisp-standalone.mjs locally. Without one, sockets fail with ECONNREFUSED.
const RELAY_URL = (() => {
  const q = new URLSearchParams(location.search).get('wisp');
  try { if (q !== null) { if (q) localStorage.setItem('walios-wisp', q); else localStorage.removeItem('walios-wisp'); } } catch (_) {}
  try { return q || localStorage.getItem('walios-wisp') || ''; } catch (_) { return q || ''; }
})();
const wispSab = RELAY_URL ? new SharedArrayBuffer(${size}) : null;
if (wispSab) { const wispWorker = new Worker('wisp-worker.js'); wispWorker.postMessage({ t: 'sab', sab: wispSab, url: RELAY_URL }); }
`, 'wisp block');
t = sub(t, "  worker.postMessage({ t: 'wisp-sab', sab: wispSab });", "  if (wispSab) worker.postMessage({ t: 'wisp-sab', sab: wispSab });", 'wisp-sab post');
t = sub(t, "WB.runMessage({ kind: 'terminal', base: './',", "WB.runMessage({ kind: 'terminal', base: './', fallback: false,", 'no server fallback');
// The kernel's post() wraps pty output in \r\n, so production's /^\[host\]/ never matches and
// the loader's debug lines ("[host] loaded ...") land on screen. Send them to the console.
t = sub(t, "if (m.fd === 2 && /^\\[host\\]/.test(m.s))", "if (m.fd === 2 && /^\\s*\\[host\\]/.test(m.s))", 'host-line filter');
t = sub(t, /function uploadBuiltPkg\(name\) \{[\s\S]*?\n\}\n/, `// Static host: there is no server package cache, so a package built in-tab lives in
// this tab only (the OPFS disk keeps your files, not /bin).
function uploadBuiltPkg(name) {
  term.write(\`\\r\\n\\x1b[90m[cache] \${name} is available in this session (static host: no shared package cache).\\x1b[0m\\r\\n\`);
}
`, 'uploadBuiltPkg');
if (/\/modules\/|SandpieDbx|pushDbxCreds|dbx-token|dbx-syncstate|walios-sync\.js/.test(t.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/[^\n]*/g, '')))
  throw new Error('terminal.html still references sandpie modules or Dropbox');
write(path.join(B, 'terminal.html'), t);

// ---- index.html: the same page at the site root, resolving everything under browser/ ----
let idx = sub(t, '<title>walios — terminal</title>', `<title>walios — Linux userland as native WebAssembly</title>
<meta name="description" content="A real Linux userland (busybox, CPython 3.14 + numpy, node 22, clang 22, git, ssh, X11 and ~1,300 Alpine packages) compiled to WebAssembly, run by a JavaScript syscall kernel in your browser tab. No emulator, no server.">
<base href="browser/">`, 'index title');
// the root page needs the ROOT service worker (scope /walios/), not browser/coi-sw.js
idx = sub(idx, "self.WALIOS_PKG_BASE =", "self.WALIOS_SW = new URL('../coi-sw.js', document.baseURI).href;\nself.WALIOS_PKG_BASE =", 'index SW');
write(path.join(ROOT, 'index.html'), idx);

console.log(`site built: WORKER_V ${wbV}, packages from ${args['pkg-base']}`);
