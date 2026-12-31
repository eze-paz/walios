// build/farm/cdn/publish.mjs -- publish walios files (OS images, tools, bundles) to the package mirrors.
//
//   DBX_CRED=<cred.json> node build/farm/cdn/publish.mjs <dir> <name> [<name> ...]
//
// <name> is the file's name in package-index.json and its path under <dir>: busybox.wasm,
// openssh/ssh.wasm, pkgcache/git.wasm. For each file:
//   1. Dropbox: uploaded to /walios-pkgs/os/<sha256[0:8]>/<name> (named by its content, so a new
//      build never overwrites a published one), with a public link.
//   2. package-index.json: files[<name>] = { sha256, size, dropbox: <link>, cloudflare: <link> }.
//      The Cloudflare link names an asset of a permanent release (releases.mjs):
//      packages-N/<sha8>-<name, '/' -> '_'>.
// Then commit and push package-index.json: .github/workflows/mirrors.yml uploads the file to the
// Cloudflare mirror (from Dropbox, checked against its sha256) and checks every mirror's bytes.
// An unchanged file (same sha256) is skipped.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readIndex, writeIndex, cloudflareUrl, cloudflareAsset } from './package-index.mjs';
import { Releases, assetName } from './releases.mjs';
import { upload, link } from './dropbox.mjs';

const [dir, ...names] = process.argv.slice(2);
if (!dir || !names.length) { console.error('usage: DBX_CRED=<cred.json> node build/farm/cdn/publish.mjs <dir> <name> [<name> ...]'); process.exit(2); }
const idx = readIndex(), rels = await new Releases().open('packages', idx, cloudflareAsset);
let up = 0;
for (const name of names) {
  const buf = fs.readFileSync(path.join(dir, name));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (idx.files[name] && idx.files[name].sha256 === sha) { console.log(`  same ${name}`); continue; }
  const dst = '/walios-pkgs/os/' + sha.slice(0, 8) + '/' + name;
  await upload(buf, dst);
  const asset = assetName(name, sha);
  idx.files[name] = { sha256: sha, size: buf.length, dropbox: await link(dst, sha), cloudflare: cloudflareUrl(rels.place(asset, 'packages'), asset, sha) };
  writeIndex(idx);   // after each file: a crash leaves the index valid
  up++; console.log(`  up   ${name} ${(buf.length / 1e6).toFixed(1)} MB`);
}
console.log(`published ${up} of ${names.length}; now commit and push package-index.json (the mirrors workflow fills Cloudflare)`);
