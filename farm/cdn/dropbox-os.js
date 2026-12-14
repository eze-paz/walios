// farm/cdn/dropbox-os.js -- put walios OS images on the package server (Dropbox).
//
//   DBX_CRED=<cred.json> node farm/cdn/dropbox-os.js <src dir> <list file> <out.json>
//
// <list file>: one path per line, relative to <src dir> (busybox.wasm, openssh/ssh.wasm, ...).
// Each file goes to /walios-pkgs/os/<sha256[0:8]>/<path> in the walios-pkgs app folder: named by
// its content, so a new build is a new path and a published file is never overwritten. Then a
// public link on dl.dropboxusercontent.com (the Dropbox host that answers CORS) with &v=<sha8>,
// because wali-worker Cache-Stores ?v= urls only.
// <out.json>: { "<path>": { url, sha256, size } }, what kernel/walios-os-files.js is made from
// (farm/cdn/os-files.mjs). Re-running reuses the entries whose sha256 is unchanged.
// Credential: { app_key, refresh_token } of the Dropbox app "walios-pkgs" (files.content.write +
// sharing.write).
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const CRED = process.env.DBX_CRED;
if (!CRED) { console.error('DBX_CRED=<walios-pkgs credential json> is required'); process.exit(2); }
let tok = null, tokAt = 0;

async function token() {
  if (tok && Date.now() - tokAt < 3 * 3600e3) return tok;
  const c = JSON.parse(fs.readFileSync(CRED, 'utf8'));
  const r = await fetch('https://api.dropboxapi.com/oauth2/token', { method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.app_key }) });
  const j = await r.json();
  if (!j.access_token) throw new Error('token refresh failed: ' + r.status + ' ' + (j.error || ''));
  tok = j.access_token; tokAt = Date.now(); return tok;
}

async function call(url, { arg, body, json } = {}) {
  for (let i = 0; ; i++) {
    const h = { Authorization: 'Bearer ' + await token() };
    if (arg !== undefined) { h['Dropbox-API-Arg'] = JSON.stringify(arg).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')); h['Content-Type'] = 'application/octet-stream'; }
    if (json !== undefined) h['Content-Type'] = 'application/json';
    const r = await fetch(url, { method: 'POST', headers: h, body: json !== undefined ? JSON.stringify(json) : body });
    if (r.status === 429 || r.status >= 500) {
      if (i >= 6) throw new Error(url + ' ' + r.status);
      const ra = +r.headers.get('retry-after') || 2 ** i; await new Promise((s) => setTimeout(s, ra * 1000)); continue;
    }
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (_) { j = { raw: t }; }
    if (!r.ok) { const e = new Error(url + ' ' + r.status + ' ' + t.slice(0, 300)); e.body = j; throw e; }
    return j;
  }
}

const CHUNK = 128 * 1024 * 1024;
async function upload(buf, dst) {
  if (buf.length <= CHUNK) return call('https://content.dropboxapi.com/2/files/upload', { arg: { path: dst, mode: 'overwrite', mute: true }, body: buf });
  const s = await call('https://content.dropboxapi.com/2/files/upload_session/start', { arg: {}, body: buf.subarray(0, CHUNK) });
  let off = CHUNK;
  while (buf.length - off > CHUNK) { await call('https://content.dropboxapi.com/2/files/upload_session/append_v2', { arg: { cursor: { session_id: s.session_id, offset: off } }, body: buf.subarray(off, off + CHUNK) }); off += CHUNK; }
  return call('https://content.dropboxapi.com/2/files/upload_session/finish', { arg: { cursor: { session_id: s.session_id, offset: off }, commit: { path: dst, mode: 'overwrite', mute: true } }, body: buf.subarray(off) });
}

async function link(p) {
  let url;
  try { url = (await call('https://api.dropboxapi.com/2/sharing/create_shared_link_with_settings', { json: { path: p, settings: { requested_visibility: 'public', audience: 'public', access: 'viewer' } } })).url; }
  catch (e) {
    const ex = e.body && e.body.error && e.body.error.shared_link_already_exists;
    if (ex && ex.metadata && ex.metadata.url) url = ex.metadata.url;
    else url = (await call('https://api.dropboxapi.com/2/sharing/list_shared_links', { json: { path: p, direct_only: true } })).links[0].url;
  }
  const u = new URL(url); u.hostname = 'dl.dropboxusercontent.com'; u.searchParams.delete('dl');
  return u.href;
}

const [SRC, LIST, OUT] = process.argv.slice(2);
if (!OUT) { console.error('usage: node farm/cdn/dropbox-os.js <src dir> <list file> <out.json>'); process.exit(2); }

(async () => {
  const files = fs.readFileSync(LIST, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
  const out = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
  const t0 = Date.now(); let up = 0, bytes = 0;
  for (const rel of files) {
    const buf = fs.readFileSync(path.join(SRC, rel));
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (out[rel] && out[rel].sha256 === sha) { console.log('  have ' + rel); continue; }
    const dst = '/walios-pkgs/os/' + sha.slice(0, 8) + '/' + rel;
    for (let i = 0; ; i++) {
      try { await upload(buf, dst); break; }
      catch (e) { if (i === 2) throw e; console.log('  retry ' + rel + ': ' + e.message); await new Promise((s) => setTimeout(s, 3000 * (i + 1))); }
    }
    out[rel] = { url: await link(dst) + '&v=' + sha.slice(0, 8), sha256: sha, size: buf.length };
    fs.writeFileSync(OUT + '.tmp', JSON.stringify(out, null, 1)); fs.renameSync(OUT + '.tmp', OUT);
    up++; bytes += buf.length;
    console.log(`  up   ${rel} ${(buf.length / 1e6).toFixed(1)} MB`);
  }
  console.log(`DONE ${files.length} files, uploaded ${up} (${(bytes / 1e6).toFixed(0)} MB) in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
})().catch((e) => { console.error('FATAL', e.stack || e); process.exit(1); });
