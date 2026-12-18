// Puts the kernel packages build.sh made on Dropbox, the walios way, and records them in kernel.json:
//   DBX_CRED=<cred.json> node penguin/kernel-build/publish.mjs <build.sh's out dir>
// Each penguin-kernel-<variant>.tar.gz goes to /walios-pkgs/penguin-kernel/<sha256[0:8]>/ (named by its
// content, so a new build never overwrites a published one) with a public link; kernel.json then holds
// { <variant>: { file, sha256, size, dropbox, vmlinux_sha256, built } }. An unchanged file is skipped.
// The Dropbox client is walios's own (build/farm/cdn/dropbox.mjs, the walios-pkgs app).
import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import { upload, link } from '../../build/farm/cdn/dropbox.mjs';

const dir = process.argv[2]; if (!dir) { console.error('usage: DBX_CRED=<cred.json> node publish.mjs <out dir>'); process.exit(2); }
const idxFile = new URL('kernel.json', import.meta.url);
const idx = fs.existsSync(idxFile) ? JSON.parse(fs.readFileSync(idxFile, 'utf8')) : {};
// the sha256 of vmlinux.wasm inside a package: its folder name has the first 8 hex digits; the full one is computed here
const vmlinuxSha = (v) => { const s = fs.readdirSync(path.join(dir, v, 'static'))[0]; return crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, v, 'static', s, 'vmlinux.wasm'))).digest('hex'); };
for (const f of fs.readdirSync(dir).filter((f) => /^penguin-kernel-.*\.tar\.gz$/.test(f)).sort()) {
  const v = f.slice('penguin-kernel-'.length, -'.tar.gz'.length), buf = fs.readFileSync(path.join(dir, f));
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (idx[v]?.sha256 === sha) { console.log('same ' + f); continue; }
  zlib.gunzipSync(buf);   // a broken archive is never published
  const dst = '/walios-pkgs/penguin-kernel/' + sha.slice(0, 8) + '/' + f;
  await upload(buf, dst);
  idx[v] = { file: f, sha256: sha, size: buf.length, dropbox: await link(dst, sha), vmlinux_sha256: vmlinuxSha(v), built: new Date().toISOString().slice(0, 10) };
  console.log('published ' + f + ' ' + sha);
}
fs.writeFileSync(idxFile, JSON.stringify(idx, null, 2) + '\n');
