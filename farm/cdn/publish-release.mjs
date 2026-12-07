// Publish a snapshot of every walios artifact (the .wasm and .tar.gz files
// modules/walios-backend.js names) as one GitHub Release, which worker.js then serves.
//
//   node farm/cdn/publish-release.mjs --list
//   node farm/cdn/publish-release.mjs --tag pkgs-2026-10-31 --src <dir> [--repo eze-paz/walios]
//
// <dir> holds the files under their plain names (no ?v=), e.g. copied off the box with
//   scp sandpie:/opt/sandpie-server/walios/{busybox.wasm,...} <dir>
// Re-running with the same tag uploads only what is missing, so an interrupted upload
// resumes. A published tag is never changed: rebuild = new tag. The GitHub token comes
// from `git credential fill` (needs Contents: write on the repo).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => a.startsWith('--') ? [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true] : null).filter(Boolean));
const repo = args.repo || 'eze-paz/walios';

// The artifact list, read from the backend itself so it can never drift from what the
// loader fetches. Absolute paths (/walios/walios-node-poc/...) are not artifacts.
function artifacts() {
  globalThis.self = globalThis;
  const src = fs.readFileSync(path.join(process.env.SANDPIE_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../sandpie'), 'modules/walios-backend.js'), 'utf8');
  new Function(src)();
  const B = globalThis.WALIOS_BACKEND, s = new Set();
  const add = (u) => { if (u && !u.startsWith('/') && !/^[a-z]+:/i.test(u)) s.add(u.replace(/\?.*$/, '')); };
  Object.values(B.manifest(B.BUSYBOX)).forEach(add);
  for (const [k, ts] of Object.entries(B.eagerTars())) { add(k); ts.forEach((t) => add(t[0])); }
  Object.values(B.BUNDLES).forEach((b) => add(b[0]));
  add('rootfs.tar.gz');
  return [...s].sort();
}

const files = artifacts();
if (args.list) { console.log(files.join('\n')); process.exit(0); }
if (!args.tag || !args.src) { console.error('usage: --tag <tag> --src <dir> [--repo owner/name] | --list'); process.exit(2); }

const missing = files.filter((f) => !fs.existsSync(path.join(args.src, f)));
if (missing.length) { console.error('missing in --src: ' + missing.join(' ')); process.exit(1); }

const cred = execFileSync('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n' }).toString();
const token = (cred.match(/^password=(.*)$/m) || [])[1];
if (!token) { console.error('no github.com credential from git credential fill'); process.exit(1); }
const H = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'walios-publish' };
const api = async (method, url, body, extra) => {
  const r = await fetch(url.startsWith('http') ? url : `https://api.github.com${url}`, { method, headers: { ...H, ...extra }, body });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
};

const sums = files.map((f) => `${createHash('sha256').update(fs.readFileSync(path.join(args.src, f))).digest('hex')}  ${f}`).join('\n') + '\n';
const total = files.reduce((n, f) => n + fs.statSync(path.join(args.src, f)).size, 0);

let rel;
try { rel = await api('GET', `/repos/${repo}/releases/tags/${args.tag}`); }
catch (e) {
  if (!/ 404 /.test(e.message)) throw e;
  rel = await api('POST', `/repos/${repo}/releases`, JSON.stringify({
    tag_name: args.tag, name: `walios packages ${args.tag}`,
    body: `Prebuilt walios OS images and Python package bundles (${files.length} files, ${(total / 1e6).toFixed(0)} MB).\n\n`
      + `Browser use: fetch them through the CORS front, \`https://<cdn>/${args.tag}/<file>\` (see farm/cdn/README.md in eze-paz/walios). `
      + `Direct downloads below work for curl, CI and node.\n\nSHA256SUMS lists every file's hash.`,
  }));
  console.log('created release ' + rel.html_url);
}
const have = new Set((rel.assets || []).map((a) => a.name));
const upload = async (name, data, type) => {
  if (have.has(name)) { console.log('  have ' + name); return; }
  const t0 = Date.now();
  await api('POST', `https://uploads.github.com/repos/${repo}/releases/${rel.id}/assets?name=${encodeURIComponent(name)}`, data, { 'Content-Type': type });
  console.log(`  up   ${name} ${(data.length / 1e6).toFixed(1)} MB ${((Date.now() - t0) / 1000).toFixed(0)}s`);
};
for (const f of files) await upload(f, fs.readFileSync(path.join(args.src, f)), f.endsWith('.wasm') ? 'application/wasm' : 'application/gzip');
await upload('SHA256SUMS', Buffer.from(sums), 'text/plain');
console.log(`done: ${rel.html_url}\nset PKG_BASE in modules/walios-backend.js to  https://<cdn>/${args.tag}/`);
