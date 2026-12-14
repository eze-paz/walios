// scripts/check-pkg-server.mjs -- fail if any package or binary is served from anywhere but the
// walios package server, the Dropbox folder /walios-pkgs/ (CLAUDE.md). Runs on every push
// (.github/workflows/pkg-server.yml) and locally: node scripts/check-pkg-server.mjs
//
// Fails when:
//  - a binary the boot library loads (manifest, bundles, eager tars, package index) is not a
//    Dropbox link: every name must be in OS_FILES (farm/cdn/os-files.mjs writes it);
//  - a farm index entry is not a Dropbox link, or has a second (fallback) host;
//  - the repo names Cloudflare's worker host anywhere;
//  - kernel/ (what hosts serve) gains a binary file: binaries go to Dropbox, not next to the
//    kernel. The node runtime's small wasm pieces (kernel/walios-node-poc/) are the only ones.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DBX = /^https:\/\/dl\.dropboxusercontent\.com\//;
const bad = [];

// 1. the boot library: every binary it hands a kernel
globalThis.self = globalThis; globalThis.location = { href: 'https://example.invalid/' };
new Function(fs.readFileSync(path.join(root, 'kernel/walios-backend.js'), 'utf8'))();
const B = globalThis.WALIOS_BACKEND;
const BIN = /\.(wasm|tar\.gz|tgz|tar|zip)(\?|$)/;
const chk = (u, where) => {
  if (typeof u !== 'string' || !BIN.test(u)) return;
  if (u.startsWith('/walios/walios-node-poc/')) return;        // node runtime, in this repo
  if (!DBX.test(u)) bad.push(`${where}: ${u}`);
};
const man = B.manifest(B.BUSYBOX);
for (const [k, v] of Object.entries(man)) chk(v, 'manifest ' + k);
chk(B.BUSYBOX, 'BUSYBOX');
for (const [k, b] of Object.entries(B.BUNDLES || {})) chk(Array.isArray(b) ? b[0] : b, 'bundle ' + k);
for (const kind of ['terminal', 'python', 'agent']) {
  let e; try { e = B.eagerTars(kind); } catch { continue; }
  for (const ts of Object.values(e || {})) for (const t of ts || []) chk(Array.isArray(t) ? t[0] : t, 'eager tar');
}
try {
  const idx = B.pkgIndex('/walios/', man);
  for (const [k, p] of Object.entries(idx || {})) chk(p && (p.wasm || p.url || p), 'pkgIndex ' + k);
} catch (e) { bad.push('pkgIndex threw: ' + e.message); }

// 2. farm indexes
const fdir = path.join(root, 'kernel/farm-index');
for (const f of fs.readdirSync(fdir).filter((f) => f.endsWith('.json'))) {
  const j = JSON.parse(fs.readFileSync(path.join(fdir, f), 'utf8'));
  for (const [n, e] of Object.entries(j.packages || {})) {
    if (e.file && !DBX.test(e.file)) bad.push(`${f} ${n}: ${e.file}`);
    if (e.alt) bad.push(`${f} ${n}: a second host (alt) ${e.alt}`);
  }
}

// 3. the Cloudflare worker host, anywhere tracked
const cf = 'walios-pkgs.' + 'gasn2-04a.workers.dev';
try {
  const hits = execFileSync('git', ['grep', '-l', cf], { cwd: root, encoding: 'utf8' }).trim();
  if (hits) bad.push('Cloudflare worker host named in: ' + hits.split('\n').join(', '));
} catch { /* git grep exits 1 on no match */ }

// 4. no binaries next to the kernel
const tracked = execFileSync('git', ['ls-files', 'kernel'], { cwd: root, encoding: 'utf8' }).split('\n');
for (const f of tracked) {
  if (!f || f.startsWith('kernel/walios-node-poc/')) continue;
  if (BIN.test(f) || /\.(so|bin|gz|xz|zst|whl)$/.test(f)) bad.push('binary in kernel/ (put it on Dropbox): ' + f);
}

if (bad.length) { console.error('Packages must come from Dropbox only (CLAUDE.md):\n  ' + bad.join('\n  ')); process.exit(1); }
console.log('package server: Dropbox only, ' + Object.keys(man).length + ' manifest entries checked');
