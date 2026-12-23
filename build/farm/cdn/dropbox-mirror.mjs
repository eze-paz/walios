// build/farm/cdn/dropbox-mirror.mjs -- make a farm build the packages walios installs.
//
//   DBX_CRED=<cred.json> node build/farm/cdn/dropbox-mirror.mjs <farm release tag>
//
// A farm run (.github/workflows/farm.yml) leaves its build as a GitHub Release of this repo:
// index.json + one file per package. This copies every file the release's index names to
// Dropbox (/walios-pkgs/<release>/<file>, checked against the index's sha256) and writes
// package-index.json: files["<release>/<file>"] = { sha256, size, dropbox, cloudflare } (the
// Cloudflare link is that release asset itself), packages = the release's packages, farm = the tag.
// Files already in package-index.json with the same sha256 are not copied again; a re-run resumes.
// The packages switch only when every file is on Dropbox. Then commit and push
// package-index.json (.github/workflows/mirrors.yml checks both mirrors' bytes).
// Run it where a long job may run (a full index is ~2 GB), with a copy of the credential.
import crypto from 'node:crypto';
import { readIndex, writeIndex, cloudflareUrl } from './package-index.mjs';
import { upload, link } from './dropbox.mjs';

const REL = 'https://github.com/eze-paz/walios/releases/download/';
const tag = process.argv[2];
if (!tag) { console.error('usage: DBX_CRED=<cred.json> node build/farm/cdn/dropbox-mirror.mjs <farm release tag>'); process.exit(2); }
const CONC = +process.env.CONC || 4;

const farm = await (await fetch(REL + tag + '/index.json')).json();
const idx = readIndex();
// A package's file, relative to the index: "x.wasm" (this release) or "../<other release>/x.wasm".
const keyOf = (file) => { const u = new URL(file, REL + tag + '/index.json'); if (!u.href.startsWith(REL)) throw new Error('not a release file: ' + file); return u.href.slice(REL.length); };
const todo = new Map();
for (const e of Object.values(farm.packages)) if (e.file) { const k = keyOf(e.file); if (!(idx.files[k] && idx.files[k].sha256 === e.sha256)) todo.set(k, e); }
console.log(`${tag}: ${Object.keys(farm.packages).length} packages, ${todo.size} files to copy`);
let n = 0, bytes = 0, fails = 0, lastSave = 0; const t0 = Date.now(); const list = [...todo];
await Promise.all(Array.from({ length: CONC }, async () => {
  while (list.length) {
    const [k, e] = list.shift();
    try {
      const r = await fetch(REL + k); if (!r.ok) throw new Error('release ' + r.status);
      const buf = Buffer.from(await r.arrayBuffer());
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      if (e.sha256 && sha !== e.sha256) throw new Error('sha256 differs from the index');
      await upload(buf, '/walios-pkgs/' + k);
      const [rel, file] = k.split('/');
      idx.files[k] = { sha256: sha, size: buf.length, dropbox: await link('/walios-pkgs/' + k, sha), cloudflare: cloudflareUrl(rel, file, sha) };
      bytes += buf.length;
    } catch (err) { fails++; console.log('FAIL', k, err.message); }
    if (++n % 50 === 0) console.log(`  ${n}/${todo.size} ${(bytes / 1e6).toFixed(0)} MB ${((Date.now() - t0) / 1000).toFixed(0)} s, ${fails} failed`);
    if (Date.now() - lastSave > 10000) { lastSave = Date.now(); writeIndex(idx); }   // files only grow: the index stays valid
  }
}));
writeIndex(idx);
if (fails) { console.error(`${fails} file(s) not copied; packages not switched. Re-run to resume.`); process.exit(1); }
const packages = {};
for (const [name, e] of Object.entries(farm.packages)) {
  const p = { ...e }; delete p.size; delete p.sha256; delete p.alt;
  if (e.file) p.file = keyOf(e.file);
  packages[name] = p;
}
idx.packages = packages; idx.farm = tag;
writeIndex(idx);
console.log(`${tag}: done, ${(bytes / 1e6).toFixed(0)} MB copied in ${((Date.now() - t0) / 1000).toFixed(0)} s. Commit and push package-index.json.`);
