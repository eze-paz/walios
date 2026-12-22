// DBX_CRED=<cred.json> node penguin/release-publish.mjs <bin/release dir>: puts a release's binaries on Dropbox and writes their links into that
// folder's files.json. Each goes to /walios-pkgs/penguin-release/<sha256[0:8]>/<name>.gz, so a new one never overwrites a published one.
// release-publish.sh runs it on the server that holds the credential.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import crypto from 'node:crypto';
import { upload, link } from '../build/farm/cdn/dropbox.mjs';
const dir = process.argv[2], f = path.join(dir, 'files.json'), idx = JSON.parse(fs.readFileSync(f, 'utf8')), sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
for (const [n, e] of Object.entries(idx)) { if (e.dropbox) { console.error('same ' + n); continue; }
  const gz = fs.readFileSync(path.join(dir, n + '.gz')); if (sha(zlib.gunzipSync(gz)) !== e.sha256) throw new Error(n + ': the file is not the one files.json names');
  const dst = '/walios-pkgs/penguin-release/' + e.sha256.slice(0, 8) + '/' + n + '.gz'; await upload(gz, dst); e.dropbox = await link(dst, e.sha256);
  const back = Buffer.from(await (await fetch(e.dropbox)).arrayBuffer()); if (sha(zlib.gunzipSync(back)) !== e.sha256) throw new Error(n + ': the link gives something else');
  console.error('published ' + n + ' ' + e.sha256); }
fs.writeFileSync(f, JSON.stringify(idx, null, 2) + '\n');
