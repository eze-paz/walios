#!/usr/bin/env node
// Rebuild the public GitHub Pages site (index.html + browser/) from the production sources,
// so the page runs the same kernel, boot code and package index as sandpie.
//
//   node scripts/build-site.mjs --sandpie ../sandpie --extra <dir> --pkg-base <url>
//
// Sources:
//   kernel/                    workers, xterm, selftest, bin/,
//                              aports-catalog.json, busybox.links (this repo, the source of truth)
//   <sandpie> origin/main      modules/walios-backend.js, modules/walios-sitecustomize.py
//   --extra <dir>              files only the server has: cacert.pem, xzminidec.c,
//                              pkgcache/index.json
//   --pkg-base <url>           the public package release the OS images come from
//                              (https://<cdn>/pkgs-YYYY-MM-DD/), see README "Hosting"
//
// The site differs from production only where a static host must: no Dropbox sync, no
// server package cache, WISP relay opt-in, and OS images from the CDN with no fallback to
// sandpie's server. Every rewrite below must match exactly once, or the build stops: a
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
for (const f of ['opfs-worker.js', 'wisp-worker.js', 'xterm.js', 'xterm.css', 'xterm-addon-fit.js', 'selftest.html'])
  fs.copyFileSync(path.join(K, f), path.join(B, f));
write(path.join(B, 'wali-worker.js'), read(path.join(K, 'wali-worker.js')));
fs.rmSync(path.join(B, 'bin'), { recursive: true, force: true });
fs.cpSync(path.join(K, 'bin'), path.join(B, 'bin'), { recursive: true });
for (const f of ['cacert.pem', 'xzminidec.c']) fs.copyFileSync(path.join(X, f), path.join(B, f));
for (const f of ['busybox.links', 'aports-catalog.json']) fs.copyFileSync(path.join(K, f), path.join(B, f));

// pkgcache: only what this site actually serves (the server's cache also lists rclone,
// whose module is above GitHub's 100 MB file cap).
const cache = JSON.parse(read(path.join(X, 'pkgcache', 'index.json')));
cache.packages = cache.packages.filter((n) => fs.existsSync(path.join(B, 'pkgcache', n + '.wasm')));
write(path.join(B, 'pkgcache', 'index.json'), JSON.stringify(cache, null, 1) + '\n');

// ---- from sandpie: boot code, python shim ----
let wb = show('modules/walios-backend.js').toString();
wb = sub(wb, "fetch('/modules/walios-sitecustomize.py?v=5')", "fetch(base + 'walios-sitecustomize.py?v=5')", 'backend sitecustomize');
// GitHub release asset names cannot contain '/': publishing openssh/ssh.wasm stores it as
// openssh.ssh.wasm, so the CDN only has the flattened name.
wb = sub(wb, "const OSSH = 'openssh/',", "const OSSH = 'openssh.',", 'backend openssh prefix');
write(path.join(B, 'walios-backend.js'), wb);
write(path.join(B, 'walios-sitecustomize.py'), show('modules/walios-sitecustomize.py'));
fs.rmSync(path.join(B, 'walios-node-poc'), { recursive: true, force: true });   // ran on the worker engine (branch proto/sab-engine)

// ---- terminal.html: production page + the static-host patches ----
const wbV = (wb.match(/WORKER_V = '([^']+)'/) || [])[1];
let t = read(path.join(K, 'terminal.html'));
t = sub(t, '<span class="ver">native wasm</span>', '<span class="ver" id="ver">native wasm</span>', 'ver id');
t = sub(t, /(\n    <button id="pkgbtn">)/,
  '\n    <a id="ghlink" href="https://github.com/eze-paz/walios" title="source, README, how it works" style="margin-left:8px;font:500 11px/1 var(--mono);color:var(--dim);text-decoration:none;border:1px solid var(--line);border-radius:9px;padding:9px 10px">GitHub ↗</a>$1',
  'GitHub link');
t = sub(t, /<script src="\/modules\/walios-backend\.js\?v=[\w-]+"><\/script>[\s\S]*?<script src="walios-sync\.js\?v=\d+"><\/script>/,
  `<script>
// Site build: OS images and bundles come from the public package release (GitHub Releases
// behind a Cloudflare Worker), never from this static host or from sandpie's server.
self.WALIOS_PKG_BASE = ${JSON.stringify(args['pkg-base'])};
</script>
<script src="walios-backend.js?v=${wbV}"></script>`, 'backend + dropbox scripts');
t = sub(t, '<script src="xterm-addon-fit.js"></script>\n<script>', `<script src="xterm-addon-fit.js"></script>
<script>
// The kernel's one engine is JSPI (WebAssembly.Suspending): no cross-origin isolation needed.
if (typeof WebAssembly.Suspending !== 'function') {
  const el = document.getElementById('term');
  el.style.cssText = 'padding:24px;font:14px/1.6 "IBM Plex Mono",monospace;color:#b9c6cf';
  el.textContent = 'walios: this browser has no JSPI (WebAssembly.Suspending). It needs Chromium 137+ (Chrome, Edge), Firefox, or Safari/iOS 27+.';
  throw new Error('walios: no JSPI');
}
</script>
<script>`, 'JSPI check');
t = sub(t, /opfsWorker\.addEventListener\('message', \(ev\) => \{[\s\S]*?\ndocument\.addEventListener\('visibilitychange'[^\n]*\n/,
  `opfsWorker.addEventListener('message', (ev) => {
  const m = ev.data || {};
  // No cloud sync on this build: OPFS (/root) is this browser's own persistent disk.
  if (m.t === 'opfs-changed' && m.rels) dropTombs(m.rels);
  else if (m.t === 'opfs-removed' && m.rels) addTombs(m.rels);
});
opfsWorker.postMessage({ t: 'sab', port: opfsCh.port2, dbxToken: null, dbxBeta: false }, [opfsCh.port2]);
`, 'opfs/dropbox block');
t = sub(t, /const wispCh = new MessageChannel\(\);\nconst wispWorker = new Worker\('wisp-worker\.js'\);\nconst RELAY_URL = [\s\S]*?wispWorker\.postMessage\(\{ t: 'sab', port: wispCh\.port2, url: RELAY_URL \}, \[wispCh\.port2\]\);\n/,
  () => `// A static host (GitHub Pages) has no relay, so networking is opt-in: pass
// ?wisp=wss://your-relay/wisp once (remembered in localStorage) or run relay/
// wisp-standalone.mjs locally. Without one, sockets fail with ECONNREFUSED.
const RELAY_URL = (() => {
  const q = new URLSearchParams(location.search).get('wisp');
  try { if (q !== null) { if (q) localStorage.setItem('walios-wisp', q); else localStorage.removeItem('walios-wisp'); } } catch (_) {}
  try { return q || localStorage.getItem('walios-wisp') || ''; } catch (_) { return q || ''; }
})();
const wispCh = RELAY_URL ? new MessageChannel() : null;
if (wispCh) { const wispWorker = new Worker('wisp-worker.js'); wispWorker.postMessage({ t: 'sab', port: wispCh.port2, url: RELAY_URL }, [wispCh.port2]); }
`, 'wisp block');
t = sub(t, "  worker.postMessage({ t: 'wisp-port', port: wispCh.port1 }, [wispCh.port1]);", "  if (wispCh) worker.postMessage({ t: 'wisp-port', port: wispCh.port1 }, [wispCh.port1]);", 'wisp-port post');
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
write(path.join(ROOT, 'index.html'), idx);

console.log(`site built: WORKER_V ${wbV}, packages from ${args['pkg-base']}`);
