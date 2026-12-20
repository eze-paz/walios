// Puts one release file of penguin-browser.yml on Dropbox, the walios way (run on the walios server by publish-box.sh, where the credential is):
//   DBX_CRED=<cred.json> node publish.mjs <name> <file> <release tag>      name: blink or chromium
// The file goes to /walios-pkgs/penguin-<name>/<sha256[0:8]>/<file> (named by its content, so a new build never overwrites a published one)
// with a public link, and one browser.json entry is printed: { file, sha256, size, dropbox, release, built }.
// Read from disk in pieces: the server has 442 MB of memory and Chromium's root is bigger than that would allow at once.
import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import { upload, link } from '../../build/farm/cdn/dropbox.mjs';
const [name, file, release] = process.argv.slice(2); if (!name || !file || !release) { console.error('usage: node publish.mjs <name> <file> <release tag>'); process.exit(2); }
const size = fs.statSync(file).size, h = crypto.createHash('sha256');
await pipeline(fs.createReadStream(file), new Writable({ write(c, e, cb) { h.update(c); cb(); } })); const sha = h.digest('hex');
await pipeline(fs.createReadStream(file), zlib.createGunzip(), new Writable({ write(c, e, cb) { cb(); } }));   // a broken archive is never published
// upload() sends a file of up to 128 MB in one request (the whole buffer) and a bigger one in 128 MB pieces (subarray): a bigger file is
// handed over as an object that reads each piece when it is asked for
const fd = fs.openSync(file, 'r'), piece = (a, b) => { const n = Math.min(b ?? size, size) - a, x = Buffer.allocUnsafe(n); fs.readSync(fd, x, 0, n, a); return x; };
const body = size <= 128 * 1024 * 1024 ? piece(0, size) : { length: size, subarray: piece };
const dst = '/walios-pkgs/penguin-' + name + '/' + sha.slice(0, 8) + '/' + path.basename(file);
await upload(body, dst);
console.error('published ' + dst + ' ' + size + ' bytes');
console.log(JSON.stringify({ file: path.basename(file), sha256: sha, size, dropbox: await link(dst, sha), release, built: new Date().toISOString().slice(0, 10) }));
