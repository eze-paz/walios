// build/farm/cdn/package-index.mjs -- read, write and query package-index.json (the repo root).
//
//   node build/farm/cdn/package-index.mjs --url <file> [mirror]   print a file's link (default: the first
//                                                          mirror that has it as it is, not
//                                                          compressed); CI uses it
//   node build/farm/cdn/package-index.mjs --check                 the index is well formed (every file has a
//                                                          sha256, a size and a link on every mirror;
//                                                          jsDelivr's may be missing)
//   node build/farm/cdn/package-index.mjs --catalog               print the catalog, one name per line
//
// The index is the one list of walios packages: `catalog` names every package walios aims to build
// (the farm's targets, added by hand), `packages` holds the built ones. No script removes a catalog
// name: writeIndex refuses to write a shorter catalog.
//
// Imported by the scripts that publish files (publish.mjs, dropbox-mirror.mjs) and by
// tests/checks/check-pkg-server.mjs. The file is written with one entry per line, sorted, so a diff
// shows exactly which files changed.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const INDEX_PATH = path.join(ROOT, 'package-index.json');
export const SETTINGS_PATH = path.join(ROOT, 'settings.json');

// The Cloudflare mirror: a Worker (build/farm/cdn/worker.js) that serves GitHub Release assets of this
// repo with the headers a browser needs: /<release tag>/<asset name>.
export const CLOUDFLARE = 'https://walios-pkgs.gasn2-04a.workers.dev/';
// A file's Cloudflare link: asset <sha256[0:8]>-<name> of a permanent release, packages-1,
// packages-2, ... (releases.mjs). ?v= makes the link change with the bytes (the kernel keeps ?v=
// links in Cache Storage).
export const cloudflareUrl = (release, asset, sha) => CLOUDFLARE + release + '/' + asset + '?v=' + sha.slice(0, 8);
// The release and asset a Cloudflare link names.
export function cloudflareAsset(url) {
  const m = /^https:\/\/walios-pkgs\.gasn2-04a\.workers\.dev\/([A-Za-z0-9][A-Za-z0-9._+-]*)\/([A-Za-z0-9][A-Za-z0-9._+-]*)\?v=([0-9a-f]{8})$/.exec(url || '');
  return m ? { release: m[1], asset: m[2], v: m[3] } : null;
}

// The jsDelivr mirror: version 1.0.<n> of an npm package (npm.mjs). A program over jsDelivr's size limit
// is there compressed, as <asset>.gz: whoever downloads it unpacks it (the kernel's ensureModule, unwrap here).
export const NPM_PACKAGE = '@walios/packages';
export const jsdelivrUrl = (n, asset, sha) => `https://cdn.jsdelivr.net/npm/${NPM_PACKAGE}@1.0.${n}/f/${asset}?v=${sha.slice(0, 8)}`;
const JSD = /^https:\/\/cdn\.jsdelivr\.net\/npm\/@walios\/packages@1\.0\.\d+\/f\/([0-9a-f]{8})-[A-Za-z0-9._+-]+\?v=([0-9a-f]{8})$/;
export const wrapped = (url, name) => /\.gz(\?|$)/.test(url) && !/\.gz$/.test(name) && JSD.test(url);
export const unwrap = (url, name, b) => (wrapped(url, name) ? zlib.gunzipSync(b) : b);

export function readSettings() {
  const s = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')).settings;
  return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.value]));
}
export function readIndex() { return JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8')); }

// One entry per line, keys sorted, top-level fields in a fixed order.
export function writeIndex(idx) {
  let old = null; try { old = readIndex(); } catch {}
  const lost = ((old && old.catalog) || []).filter((n) => !(idx.catalog || []).includes(n));
  if (lost.length) throw new Error(`refusing to write package-index.json: the catalog would lose ${lost.length} name(s): ${lost.slice(0, 5).join(' ')}`);
  const line = (k, v) => '  ' + JSON.stringify(k) + ': ' + JSON.stringify(v);
  const block = (o) => '{\n' + Object.keys(o).sort().map((k) => line(k, o[k])).join(',\n') + '\n }';
  const list = (a) => '[\n' + a.map((n) => '  ' + JSON.stringify(n)).join(',\n') + '\n ]';
  const order = ['about', 'farm', 'files', 'packages', 'catalog', 'prebuilt', 'onPath', 'desktop'];
  const keys = order.filter((k) => k in idx).concat(Object.keys(idx).filter((k) => !order.includes(k)));
  const out = '{\n' + keys.map((k) => ' ' + JSON.stringify(k) + ': ' +
    (k === 'files' || k === 'packages' || k === 'prebuilt' ? block(idx[k]) : k === 'catalog' ? list(idx[k]) : JSON.stringify(idx[k]))).join(',\n') + '\n}\n';
  JSON.parse(out);
  fs.writeFileSync(INDEX_PATH, out);
}

// Problems with the index, as strings (empty = fine).
export function problems(idx, mirrors) {
  const bad = [], DBX = /^https:\/\/dl\.dropboxusercontent\.com\//;
  for (const [k, f] of Object.entries(idx.files || {})) {
    if (!/^[0-9a-f]{64}$/.test(f.sha256 || '')) bad.push(`${k}: no sha256`);
    if (!(f.size > 0)) bad.push(`${k}: no size`);
    for (const m of mirrors) if (!f[m] && m !== 'jsdelivr') bad.push(`${k}: no ${m} link`);
    if (f.dropbox && !DBX.test(f.dropbox)) bad.push(`${k}: dropbox link is not on dl.dropboxusercontent.com`);
    if (f.jsdelivr) { const a = JSD.exec(f.jsdelivr);
      if (!a || !f.sha256 || a[1] !== f.sha256.slice(0, 8) || a[2] !== a[1]) bad.push(`${k}: jsdelivr link is not ${jsdelivrUrl('<n>', '<sha8>-<name>', '<sha8>')}`); }
    if (f.cloudflare) { const a = cloudflareAsset(f.cloudflare);
      if (!a) bad.push(`${k}: cloudflare link is not ${CLOUDFLARE}<release>/<asset>?v=<sha8>`);
      else if (f.sha256 && a.v !== f.sha256.slice(0, 8)) bad.push(`${k}: cloudflare link ?v= is not its sha256`); }
    if (f.dropbox && f.sha256 && !f.dropbox.endsWith('&v=' + f.sha256.slice(0, 8))) bad.push(`${k}: dropbox link &v= is not its sha256`);
    for (const m of Object.keys(f)) if (!['sha256', 'size', ...mirrors].includes(m)) bad.push(`${k}: unknown field ${m} (a mirror not in settings.json?)`);
  }
  const has = (k) => !!(idx.files || {})[k];
  for (const [n, p] of Object.entries(idx.packages || {})) if (p.file && !has(p.file)) bad.push(`package ${n}: file ${p.file} is not in files`);
  const cat = idx.catalog;
  if (!Array.isArray(cat) || !cat.length) bad.push('catalog: missing (the list of every package walios aims to build)');
  else {
    if (new Set(cat).size !== cat.length) bad.push('catalog: a name is listed twice');
    for (const n of cat) if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(n)) bad.push(`catalog: bad name ${JSON.stringify(n)}`);
  }
  for (const [n, p] of Object.entries(idx.prebuilt || {})) {
    if (!has(p.file)) bad.push(`prebuilt ${n}: file ${p.file} is not in files`);
    if (cat && !cat.includes(n)) bad.push(`prebuilt ${n}: not in the catalog`);
  }
  const d = idx.desktop || {};
  for (const [n, k] of Object.entries(d.programs || {})) if (!has(k)) bad.push(`desktop program ${n}: ${k} is not in files`);
  for (const t of d.tars || []) if (!has(t.file)) bad.push(`desktop tar ${t.name}: ${t.file} is not in files`);
  return bad;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, a, b] = process.argv.slice(2);
  const idx = readIndex(), mirrors = readSettings().mirrors;
  if (cmd === '--url') {
    const f = idx.files[String(a).replace(/\?.*$/, '')];
    if (!f) { console.error(`${a}: not in package-index.json`); process.exit(1); }
    console.log(f[b || mirrors.find((m) => f[m] && !wrapped(f[m], a))]);
  } else if (cmd === '--catalog') {
    console.log(idx.catalog.join('\n'));
  } else if (cmd === '--check') {
    const bad = problems(idx, mirrors);
    if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
    console.log(`package-index.json: ${Object.keys(idx.files).length} files, ${Object.keys(idx.packages).length} packages, ${idx.catalog.filter((n) => idx.packages[n]).length} of the catalog's ${idx.catalog.length} built, on ${mirrors.join(' + ')}`);
  } else { console.error('usage: node build/farm/cdn/package-index.mjs --url <file> [mirror] | --check | --catalog'); process.exit(2); }
}
