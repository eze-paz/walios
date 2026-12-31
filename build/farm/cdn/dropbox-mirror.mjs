// build/farm/cdn/dropbox-mirror.mjs -- make a farm build the packages walios installs.
//
//   DBX_CRED=<cred.json> node build/farm/cdn/dropbox-mirror.mjs <farm run tag>
//
// A farm run (.github/workflows/farm.yml) leaves its build in the prototypes release
// (publish-run.mjs): <tag>.index.json and its packages in <tag>.packages.tar.gz. This copies every
// package the index names to Dropbox (/walios-pkgs/<tag>/<file>, checked against the index's sha256)
// and writes package-index.json: files["<tag>/<file>"] = { sha256, size, dropbox, cloudflare } (the
// Cloudflare link is its place in the stable releases, which mirrors.yml fills from Dropbox),
// packages = the run's packages, farm = the tag. A file package-index.json already has (the same
// sha256) is not copied again; a re-run resumes. The packages switch only when every file is on
// Dropbox. Then commit and push package-index.json (.github/workflows/mirrors.yml checks both
// mirrors' bytes). Run it where a long job may run (a full index is ~2 GB), with a copy of the credential.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readIndex, writeIndex, cloudflareUrl, cloudflareAsset } from './package-index.mjs';
import { Releases, REPO, assetName } from './releases.mjs';
import { upload, link } from './dropbox.mjs';

const tag = process.argv[2];
if (!tag) { console.error('usage: DBX_CRED=<cred.json> node build/farm/cdn/dropbox-mirror.mjs <farm run tag>'); process.exit(2); }
const CONC = +process.env.CONC || 4;

const idx = readIndex(), rels = await (await new Releases().open('packages', idx, cloudflareAsset)).open('prototypes');
const part = async (file) => {   // a file of the run, or null
  const a = `${tag}.${file}`, r = rels.find(a, 'prototypes'); if (!r) return null;
  const x = await fetch(`https://github.com/${REPO}/releases/download/${r}/${a}`); if (!x.ok) throw new Error(`${r}/${a}: HTTP ${x.status}`);
  return Buffer.from(await x.arrayBuffer());
};
const index = await part('index.json'); if (!index) { console.error(`${tag}: no such farm run in the prototypes release`); process.exit(1); }
const farm = JSON.parse(index);
const have = new Map(Object.entries(idx.files).map(([k, f]) => [f.sha256, k]));
const keyOf = (e) => have.get(e.sha256) || `${tag}/${e.file}`;
const todo = new Map(); for (const e of Object.values(farm.packages)) if (e.file && !have.has(e.sha256)) todo.set(keyOf(e), e);
console.log(`${tag}: ${Object.keys(farm.packages).length} packages, ${todo.size} files to copy`);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-run-'));
if (todo.size) for (let n = 1; ; n++) {
  const f = n > 1 ? `packages-${n}.tar.gz` : 'packages.tar.gz', b = await part(f); if (!b) break;
  fs.writeFileSync(path.join(dir, f), b); execFileSync('tar', ['xzf', f], { cwd: dir }); fs.rmSync(path.join(dir, f));
}
let n = 0, bytes = 0, fails = 0, lastSave = 0; const t0 = Date.now(); const list = [...todo];
await Promise.all(Array.from({ length: CONC }, async () => {
  while (list.length) {
    const [k, e] = list.shift();
    try {
      const buf = fs.readFileSync(path.join(dir, e.file));
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      if (sha !== e.sha256) throw new Error('sha256 differs from the index');
      await upload(buf, '/walios-pkgs/' + k);
      const asset = assetName(e.file, sha);
      idx.files[k] = { sha256: sha, size: buf.length, dropbox: await link('/walios-pkgs/' + k, sha), cloudflare: cloudflareUrl(rels.place(asset, 'packages'), asset, sha) };
      bytes += buf.length;
    } catch (err) { fails++; console.log('FAIL', k, err.message); }
    if (++n % 50 === 0) console.log(`  ${n}/${todo.size} ${(bytes / 1e6).toFixed(0)} MB ${((Date.now() - t0) / 1000).toFixed(0)} s, ${fails} failed`);
    if (Date.now() - lastSave > 10000) { lastSave = Date.now(); writeIndex(idx); }   // files only grow: the index stays valid
  }
}));
writeIndex(idx); fs.rmSync(dir, { recursive: true });
if (fails) { console.error(`${fails} file(s) not copied; packages not switched. Re-run to resume.`); process.exit(1); }
const packages = {};
for (const [name, e] of Object.entries(farm.packages)) {
  const p = { ...e }; delete p.size; delete p.sha256; delete p.alt;
  if (e.file) p.file = keyOf(e);
  packages[name] = p;
}
idx.packages = packages; idx.farm = tag;
writeIndex(idx);
console.log(`${tag}: done, ${(bytes / 1e6).toFixed(0)} MB copied in ${((Date.now() - t0) / 1000).toFixed(0)} s. Commit and push package-index.json.`);
