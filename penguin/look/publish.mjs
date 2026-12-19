// Puts the look pack build.sh made on Dropbox, the walios way, and records it in look.json:
//   DBX_CRED=<cred.json> node penguin/look/publish.mjs <dir with penguin-look.tar.gz> [release tag]
// The file goes to /walios-pkgs/penguin-look/<sha256[0:8]>/ (named by its content, so a new pack never overwrites a published one) with a
// public link; look.json then holds { file, sha256, size, dropbox, release, built }. The Dropbox client is walios's own (build/farm/cdn/dropbox.mjs).
import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import { upload, link } from '../../build/farm/cdn/dropbox.mjs';
const [dir, release = ''] = process.argv.slice(2); if (!dir) { console.error('usage: DBX_CRED=<cred.json> node publish.mjs <dir> [release]'); process.exit(2); }
const out = new URL('look.json', import.meta.url), old = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
const f = 'penguin-look.tar.gz', buf = fs.readFileSync(path.join(dir, f)), sha = crypto.createHash('sha256').update(buf).digest('hex');
if (old.sha256 === sha) console.log('same ' + f);
else { zlib.gunzipSync(buf);   // a broken archive is never published
  const dst = '/walios-pkgs/penguin-look/' + sha.slice(0, 8) + '/' + f; await upload(buf, dst);
  fs.writeFileSync(out, JSON.stringify({ file: f, sha256: sha, size: buf.length, dropbox: await link(dst, sha), release, built: new Date().toISOString().slice(0, 10) }, null, 2) + '\n');
  console.log('published ' + f + ' ' + sha); }
