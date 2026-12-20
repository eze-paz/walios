// Chromium for Penguin's desktop, from walios's Dropbox (browser/browser.json, written by publish-box.sh), checked by sha256:
//   node browser/fetch.mjs [blink] [chromium]     -> bin/browser/blink.wasm, bin/x86/chromium.tar.gz (all of browser.json when none is named)
//   node browser/fetch.mjs penguin-blink-<n>       a Blink release not published yet, from GitHub -> bin/browser/blink.wasm
import fs from 'node:fs'; import crypto from 'node:crypto'; import zlib from 'node:zlib'; import os from 'node:os'; import path from 'node:path';
// a copy per sha256 in PENGUIN_CACHE (default ~/.cache/penguin): a test run's folder is new each time, the 240 MB root is not fetched again
const CACHE = process.env.PENGUIN_CACHE || path.join(os.homedir(), '.cache', 'penguin');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const get = async (u) => { for (let t = 0; ; t++) { try { const r = await fetch(u); if (!r.ok) throw Error(r.status + ' ' + u); return Buffer.from(await r.arrayBuffer()); } catch (e) { if (t > 3) throw e; await new Promise((r) => setTimeout(r, 3000 * (t + 1))); } } };
const where = { blink: new URL('../bin/browser/blink.wasm', import.meta.url), chromium: new URL('../bin/x86/chromium.tar.gz', import.meta.url) };
const idx = JSON.parse(fs.readFileSync(new URL('browser.json', import.meta.url), 'utf8'));
for (const n of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(idx)) {
  if (n.startsWith('penguin-blink-')) { const b = zlib.gunzipSync(await get('https://github.com/eze-paz/walios/releases/download/' + n + '/blink.wasm.gz'));
    fs.mkdirSync(new URL('.', where.blink), { recursive: true }); fs.writeFileSync(where.blink, b); console.log('blink.wasm', b.length, sha(b)); continue; }
  const e = idx[n], f = where[n]; if (!e || !f) throw Error('not in browser.json: ' + n);
  const mark = new URL(f.href + '.sha256'); if (fs.existsSync(f) && fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === e.sha256) { console.log('have ' + n); continue; }
  const kept = path.join(CACHE, e.sha256.slice(0, 16) + '-' + e.file); let b = fs.existsSync(kept) ? fs.readFileSync(kept) : null; if (b && sha(b) !== e.sha256) b = null;
  if (!b) { b = await get(e.dropbox); if (sha(b) !== e.sha256) throw Error(n + ': sha256 differs'); try { fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(kept, b); } catch {} }
  fs.mkdirSync(new URL('.', f), { recursive: true }); fs.writeFileSync(f, n === 'blink' ? zlib.gunzipSync(b) : b); fs.writeFileSync(mark, e.sha256); console.log(n, b.length, fs.existsSync(kept) ? 'kept in ' + CACHE : '');
}
