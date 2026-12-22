// tests/checks/check-pkg-server.mjs -- every package and binary comes from the mirrors, through
// package-index.json, and from nowhere else. Runs on every push (.github/workflows/pkg-server.yml)
// and locally: node tests/checks/check-pkg-server.mjs
//
// Fails when:
//  - package-index.json is not well formed: a file without a sha256, a size, or a link on every
//    mirror settings.json lists (build/farm/cdn/package-index.mjs problems());
//  - the boot library (kernel/walios-backend.js) names a binary that is not in package-index.json,
//    or loads one from a url instead of by its name (pkg:);
//  - a file outside package-index.json, settings.json and build/farm/cdn/ names a mirror host (dl.dropboxusercontent.com
//    or the Cloudflare worker): links live in the index only. penguin/kernel-build/kernel.json, penguin/browser/browser.json
//    penguin/release/files.json and penguin/shlibs/published.json are the indexes of Penguin's own builds (written by their publish.mjs, with sha256), and the only other places for such links;
//  - the repo holds a binary file: binaries go to the mirrors (build/farm/cdn/publish.mjs), never into
//    git. The node runtime's small wasm pieces (kernel/node/) are the only ones.
// That the mirrors serve identical bytes is checked by .github/workflows/mirrors.yml.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, readIndex, readSettings, problems } from '../../build/farm/cdn/package-index.mjs';

const bad = [];
const idx = readIndex(), settings = readSettings();

// 1. the index
bad.push(...problems(idx, settings.mirrors));

// 2. the boot library, run with this checkout as its host
globalThis.self = globalThis;
globalThis.location = { href: 'https://host.invalid/walios/kernel/' };
globalThis.fetch = async (u) => {
  const p = new URL(u, location.href).pathname.replace(/^\/walios\//, '');
  const f = path.join(ROOT, p);
  return fs.existsSync(f) ? new Response(fs.readFileSync(f)) : new Response(null, { status: 404 });
};
new Function(fs.readFileSync(path.join(ROOT, 'kernel/walios-backend.js'), 'utf8'))();
const B = globalThis.WALIOS_BACKEND;
const BIN = /\.(wasm|tar\.gz|tgz|tar|zip|gz|xz|zst|so|whl)(\?|$)/;
const chk = (u, where) => {
  if (typeof u !== 'string') return;
  if (u.startsWith('pkg:')) { if (!idx.files[u.slice(4)]) bad.push(`${where}: ${u.slice(4)} is not in package-index.json`); return; }
  if (!BIN.test(u)) return;
  if (/^\.\/node\//.test(u)) return;                  // the node runtime, a file of this repo
  bad.push(`${where}: ${u} is not a package name (pkg:)`);
};
const man = B.manifest(B.BUSYBOX);
for (const [k, v] of Object.entries(man)) chk(v, 'manifest ' + k);
chk(B.BUSYBOX, 'BUSYBOX');
for (const [k, b] of Object.entries(B.BUNDLES || {})) chk(Array.isArray(b) ? b[0] : b, 'bundle ' + k);
for (const kind of ['terminal', 'tool', 'repl']) {
  let e; try { e = B.eagerTars(kind); } catch { continue; }
  for (const [k, ts] of Object.entries(e || {})) { chk(k, 'eager tar key'); for (const t of ts || []) chk(Array.isArray(t) ? t[0] : t, 'eager tar'); }
}
const pk = await B.pkgIndex('/walios/kernel/', man);
const nFarm = Object.values(pk.pk).filter((e) => e.src === 'farm').length;
if (nFarm < 100) bad.push(`pkgIndex: only ${nFarm} farm packages (the index did not load?)`);
// the catalog (package-index.json): every name is installable, built in, or reported as not built yet
const lostNames = idx.catalog.filter((n) => !pk.pk[n] && !man[n] && pk.buildOnly[n] === undefined);
if (lostNames.length) bad.push(`pkgIndex: ${lostNames.length} catalog names are unknown to apk (${lostNames.slice(0, 5).join(' ')})`);
for (const [n, p] of Object.entries(idx.prebuilt)) if (!man[n] && !(pk.pk[n] && pk.pk[n].url === 'pkg:' + p.file)) bad.push(`pkgIndex: prebuilt ${n} does not resolve to ${p.file}`);
for (const [n, e] of Object.entries(pk.pk)) { chk(e.url, 'package ' + n); chk(e.tar, 'package ' + n); for (const t of e.tars || []) chk(t[0], 'package ' + n); }
const msg = await B.runMessage({ kind: 'terminal', base: '/walios/kernel/', pkgs: pk });
for (const t of msg.tars) chk(t[0], 'boot tar');
if (!msg.packages || !msg.packages.index || String(msg.packages.mirrors) !== String(settings.mirrors)) bad.push('runMessage: packages (index + mirrors) not passed to the kernel');

// 3. mirror links only in the index (and the scripts that write it)
for (const host of ['dl.dropboxusercontent.com', 'walios-pkgs.' + 'gasn2-04a.workers.dev']) {
  let hits = '';
  try { hits = execFileSync('git', ['grep', '-l', host, '--', '.', ':!package-index.json', ':!settings.json', ':!build/farm/cdn/', ':!penguin/kernel-build/kernel.json', ':!penguin/browser/browser.json', ':!penguin/shlibs/published.json', ':!penguin/release/files.json', ':!tests/checks/check-pkg-server.mjs'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { /* exit 1 = no match */ }
  if (hits) bad.push(`${host} named outside package-index.json: ${hits.split('\n').join(', ')}`);
}

// 4. no binaries in the repo
for (const f of execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n')) {
  if (!f || f.startsWith('kernel/node/')) continue;
  if (BIN.test(f) || /\.bin$/.test(f)) bad.push('binary in the repo (publish it: build/farm/cdn/publish.mjs): ' + f);
}

if (bad.length) { console.error('Packages must come from the mirrors, through package-index.json:\n  ' + bad.join('\n  ')); process.exit(1); }
console.log(`packages: ${Object.keys(idx.files).length} files on ${settings.mirrors.join(' + ')}; boot library ok (${Object.keys(man).length} programs, ${nFarm} farm packages, ${Object.keys(pk.buildOnly).length} catalog names not built yet)`);
