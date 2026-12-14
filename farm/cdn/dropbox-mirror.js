// farm/cdn/dropbox-mirror.js -- mirror a farm index onto Dropbox public links.
//
//   DBX_CRED=<cred.json> node farm/cdn/dropbox-mirror.js \
//     https://github.com/eze-paz/walios/releases/download/<farm tag>/index.json <out-dir>
//   cp <out-dir>/index.json kernel/farm-index/<tag>.json     (served as /walios/farm-index/<tag>.json;
//                                                             then FARM_INDEX in
//                                                             kernel/walios-backend.js)
//
// Dropbox is the walios package server (CLAUDE.md). The farm's GitHub Release is only where a
// farm run leaves its build; this copies it, server-side, to public links in the gasn2 Dropbox
// (/walios-pkgs/<tag>/<file>). No index entry points anywhere else, and there is no fallback
// host. The host serves the index itself, next to the kernel.
// Credential: { app_key, refresh_token } of the Dropbox app "walios-pkgs" (scopes files.content.write
// + sharing.write), kept outside this repo; DBX_CRED is required.
// Run it where a long job may run (~15 min for a full index, 2 GB), e.g. a PC with a copy of the
// credential.
// Resumable: <out-dir>/map.json { release url: dropbox url } is saved as it goes.
// Output index: every `file` = the Dropbox url on dl.dropboxusercontent.com (the one Dropbox host
// that answers CORS) + &v=<sha8> (wali-worker Cache-Stores ?v= urls; Dropbox itself sends
// max-age=60). Downloads are checked against the index's sha256. A file that could not be
// mirrored fails the run: the index is written only when every file is on Dropbox.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const CRED = process.env.DBX_CRED;
if (!CRED) { console.error('DBX_CRED=<cred.json> is required (the walios-pkgs Dropbox app credential)'); process.exit(2); }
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
async function upload(local, path) {
  const size = fs.statSync(local).size;
  if (size <= CHUNK) return call('https://content.dropboxapi.com/2/files/upload', { arg: { path, mode: 'overwrite', mute: true }, body: fs.readFileSync(local) });
  const fd = fs.openSync(local, 'r'); const buf = Buffer.alloc(CHUNK);
  const read = (off) => buf.subarray(0, fs.readSync(fd, buf, 0, CHUNK, off));
  const s = await call('https://content.dropboxapi.com/2/files/upload_session/start', { arg: {}, body: read(0) });
  let off = CHUNK;
  while (size - off > CHUNK) { await call('https://content.dropboxapi.com/2/files/upload_session/append_v2', { arg: { cursor: { session_id: s.session_id, offset: off } }, body: read(off) }); off += CHUNK; }
  const last = read(off); fs.closeSync(fd);
  return call('https://content.dropboxapi.com/2/files/upload_session/finish', { arg: { cursor: { session_id: s.session_id, offset: off }, commit: { path, mode: 'overwrite', mute: true } }, body: last });
}

// Public link -> the dl host (the only Dropbox host that answers CORS), raw bytes.
async function link(path) {
  let url;
  try { url = (await call('https://api.dropboxapi.com/2/sharing/create_shared_link_with_settings', { json: { path, settings: { requested_visibility: 'public', audience: 'public', access: 'viewer' } } })).url; }
  catch (e) {
    const ex = e.body && e.body.error && e.body.error.shared_link_already_exists;
    if (ex && ex.metadata && ex.metadata.url) url = ex.metadata.url;
    else url = (await call('https://api.dropboxapi.com/2/sharing/list_shared_links', { json: { path, direct_only: true } })).links[0].url;
  }
  const u = new URL(url); u.hostname = 'dl.dropboxusercontent.com'; u.searchParams.delete('dl');
  return u.href;
}

const [IDX, OUT] = process.argv.slice(2);
const CONC = +process.env.CONC || 4;
// Pinned outside the index (modules/walios-backend.js overrides an older rclone with it).
const EXTRA = { rclone: { file: '../go-walios-16/rclone.wasm', ver: '1.76.0-sp1', size: 67364658, sha256: 'c9754fb69410d56b0fdd3fa1343c2d62ca4f9de5cc2a0dd0430834bd5278cdd7' } };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const idx = await (await fetch(IDX)).json();
  const rc = idx.packages.rclone, m = rc && /go-walios-(\d+)\//.exec(rc.file || '');
  if (m && +m[1] < 16) idx.packages.rclone = Object.assign({}, rc, EXTRA.rclone);
  const mapF = path.join(OUT, 'map.json');
  const map = fs.existsSync(mapF) ? JSON.parse(fs.readFileSync(mapF, 'utf8')) : {};
  const todo = new Map();                                   // release url -> { size, sha256 }
  for (const e of Object.values(idx.packages)) if (e.file) todo.set(new URL(e.file, IDX).href, e);
  const list = [...todo.keys()].filter((u) => !map[u]).sort((a, b) => todo.get(a).size - todo.get(b).size);
  const total = todo.size; let done = total - list.length, bytes = 0, fails = 0; const t0 = Date.now();
  console.log(`files ${total}, to do ${list.length}`);
  const tmp = path.join(OUT, 'tmp'); fs.mkdirSync(tmp, { recursive: true });
  async function one(u) {
    const rel = new URL(u).pathname.split('/').slice(-2).join('/');   // .../download/farm-2026-11-27-91/x.wasm -> farm-2026-11-27-91/x.wasm
    const local = path.join(tmp, rel.replace(/\//g, '__'));
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetch(u); if (!r.ok) throw new Error('release ' + r.status);
        const buf = Buffer.from(await r.arrayBuffer());
        const want = todo.get(u).sha256;
        if (want && crypto.createHash('sha256').update(buf).digest('hex') !== want) throw new Error('sha256 mismatch');
        fs.writeFileSync(local, buf);
        await upload(local, '/walios-pkgs/' + rel);
        map[u] = await link('/walios-pkgs/' + rel);
        fs.unlinkSync(local); bytes += buf.length; return;
      } catch (e) { try { fs.unlinkSync(local); } catch (_) {} if (i === 2) { fails++; console.log('FAIL', rel, e.message); } else await new Promise((s) => setTimeout(s, 3000 * (i + 1))); }
    }
  }
  let next = 0, lastSave = 0;
  await Promise.all(Array.from({ length: CONC }, async () => {
    while (next < list.length) {
      const u = list[next++]; await one(u); done++;
      if (Date.now() - lastSave > 5000 || next >= list.length) { lastSave = Date.now(); fs.writeFileSync(mapF + '.tmp', JSON.stringify(map)); fs.renameSync(mapF + '.tmp', mapF); }
      if (done % 50 === 0) console.log(`${done}/${total} ${(bytes / 1e6).toFixed(0)} MB ${((Date.now() - t0) / 1000).toFixed(0)} s fails ${fails}`);
    }
  }));
  fs.writeFileSync(mapF, JSON.stringify(map));
  const out = JSON.parse(JSON.stringify(idx)); let miss = 0;
  out.mirror = { from: IDX, host: 'dropbox', made: new Date().toISOString() };
  for (const e of Object.values(out.packages)) {
    if (!e.file) continue;
    const u = new URL(e.file, IDX).href;
    if (!map[u]) { miss++; console.log('NOT MIRRORED', u); continue; }
    e.file = map[u] + '&v=' + String(e.sha256 || 'x').slice(0, 8);
  }
  if (miss) { console.error(`FAIL: ${miss} file(s) not on Dropbox; no index written (re-run to resume)`); process.exit(1); }
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(out));
  console.log(`DONE ${done}/${total} fails ${fails} unmirrored ${miss} ${(bytes / 1e6).toFixed(0)} MB ${((Date.now() - t0) / 1000).toFixed(0)} s`);
})().catch((e) => { console.error('FATAL', e.stack || e); process.exit(1); });
