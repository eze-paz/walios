// Puts a pg-shared-libs desktop release on Dropbox, the walios way, and records it in published.json:
//   DBX_CRED=<cred.json> node penguin/shlibs/publish.mjs <tag> <dir with the release's *.tar.gz and sizes.json>
// Each file goes to /walios-pkgs/pg-shared-libs/<tag>/<sha256[0:8]>/<file> (a branch-specific tag; named by content, never
// overwritten) with a public link; published.json then holds { <tag>: { <file>: { sha256, size, dropbox } }, ... }.
// The Dropbox client is walios's own (build/farm/cdn/dropbox.mjs, the walios-pkgs app).
import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import { upload, link } from '../../build/farm/cdn/dropbox.mjs';

const [tag, dir] = process.argv.slice(2); if (!tag || !dir) { console.error('usage: DBX_CRED=<cred.json> node publish.mjs <tag> <dir>'); process.exit(2); }
const idxFile = new URL('published.json', import.meta.url);
const idx = fs.existsSync(idxFile) ? JSON.parse(fs.readFileSync(idxFile, 'utf8')) : {};
const rec = idx[tag] = idx[tag] || {};
for (const f of fs.readdirSync(dir).filter((f) => /\.tar\.gz$|^sizes\.json$/.test(f)).sort()) {
  const buf = fs.readFileSync(path.join(dir, f)), sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (rec[f]?.sha256 === sha) { console.log('same ' + f); continue; }
  if (f.endsWith('.gz')) zlib.gunzipSync(buf);   // a broken archive is never published
  const dst = '/walios-pkgs/pg-shared-libs/' + tag + '/' + sha.slice(0, 8) + '/' + f;
  await upload(buf, dst);
  rec[f] = { sha256: sha, size: buf.length, dropbox: await link(dst, sha) };
  console.log('published ' + f + ' ' + sha);
}
fs.writeFileSync(idxFile, JSON.stringify(idx, null, 2) + '\n');
