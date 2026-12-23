// build/farm/cdn/mirrors.mjs -- keep the mirrors in settings.json byte-identical, and prove it.
//
//   GITHUB_TOKEN=... node build/farm/cdn/mirrors.mjs sync     every file of package-index.json that is
//                                                      missing from its Cloudflare release is
//                                                      downloaded from Dropbox, checked against its
//                                                      sha256 and uploaded as that release asset
//   node build/farm/cdn/mirrors.mjs verify [--only <list>]    download every file from every mirror and
//                                                      check it against its sha256; exit 1 on any
//                                                      difference (--only: a file with one key per line)
//
// Run by .github/workflows/mirrors.yml on every change to package-index.json and daily.
// Dropbox is written by publish.mjs / dropbox-mirror.mjs; Cloudflare serves this repo's GitHub
// Release assets (build/farm/cdn/worker.js), so "upload to Cloudflare" = upload a release asset.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { readIndex, readSettings, problems, cloudflareAsset } from './package-index.mjs';

const REPO = process.env.GITHUB_REPOSITORY || 'eze-paz/walios';
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const idx = readIndex(), mirrors = readSettings().mirrors;
const [cmd, opt, optVal] = process.argv.slice(2);

async function get(url, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return Buffer.from(await r.arrayBuffer());
      if (i >= tries || r.status === 404) throw new Error('HTTP ' + r.status);
    } catch (e) { if (i >= tries || /HTTP 404/.test(e.message)) throw e; }
    await new Promise((r) => setTimeout(r, 2000 * i));
  }
}
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const it = items[i++]; await fn(it); } }));
}
async function gh(method, url, body, headers = {}) {
  const r = await fetch(url.startsWith('http') ? url : 'https://api.github.com' + url, {
    method, body, headers: { Authorization: 'Bearer ' + TOKEN, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...headers } });
  if (!r.ok && r.status !== 404) throw new Error(`${method} ${url}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.status === 404 ? null : r.json();
}

const bad = problems(idx, mirrors);
if (bad.length) { console.error('package-index.json is not well formed:\n  ' + bad.join('\n  ')); process.exit(1); }
const entries = Object.entries(idx.files);

if (cmd === 'sync') {
  if (!TOKEN) { console.error('GITHUB_TOKEN is required'); process.exit(2); }
  const byRelease = new Map();
  for (const [k, f] of entries) { if (!f.cloudflare) continue;   // on Dropbox only
    const a = cloudflareAsset(f.cloudflare); (byRelease.get(a.release) || byRelease.set(a.release, []).get(a.release)).push({ k, f, a }); }
  let up = 0;
  for (const [tag, list] of byRelease) {
    let rel = await gh('GET', `/repos/${REPO}/releases/tags/${tag}`);
    if (!rel) rel = await gh('POST', `/repos/${REPO}/releases`, JSON.stringify({ tag_name: tag, name: tag, target_commitish: 'main',
      body: 'walios files served by the Cloudflare mirror (build/farm/cdn/worker.js). Uploaded by build/farm/cdn/mirrors.mjs from the Dropbox mirror; see package-index.json.' }));
    const have = new Set();
    for (let page = 1; ; page++) { const a = await gh('GET', `/repos/${REPO}/releases/${rel.id}/assets?per_page=100&page=${page}`); for (const x of a) have.add(x.name); if (a.length < 100) break; }
    const todo = list.filter((x) => !have.has(x.a.asset));
    if (todo.length) console.log(`${tag}: ${todo.length} of ${list.length} files to upload`);
    await pool(todo, 4, async ({ k, f, a }) => {
      const b = await get(f.dropbox);
      if (sha(b) !== f.sha256) throw new Error(`${k}: the Dropbox copy does not match its sha256`);
      await gh('POST', `https://uploads.github.com/repos/${REPO}/releases/${rel.id}/assets?name=${encodeURIComponent(a.asset)}`, b, { 'Content-Type': 'application/octet-stream' });
      up++; console.log(`  up ${k} -> ${tag}/${a.asset} (${(b.length / 1e6).toFixed(1)} MB)`);
    });
  }
  console.log(`sync: ${up} uploaded; every file with a Cloudflare link is there`);
} else if (cmd === 'verify') {
  const only = opt === '--only' ? new Set(fs.readFileSync(optVal, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean)) : null;
  const list = only ? entries.filter(([k]) => only.has(k)) : entries;
  const fails = []; let bytes = 0, n = 0; const t0 = Date.now();
  await pool(list, 12, async ([k, f]) => {
    for (const m of mirrors) {
      if (!f[m]) continue;   // on Dropbox only (package-index.mjs requires that link)
      try { const b = await get(f[m]); bytes += b.length; if (b.length !== f.size || sha(b) !== f.sha256) fails.push(`${k}: ${m} serves different bytes (${b.length} B, sha256 ${sha(b).slice(0, 8)})`); }
      catch (e) { fails.push(`${k}: ${m}: ${e.message}`); }
    }
    if (++n % 200 === 0) console.log(`  ${n}/${list.length} files, ${(bytes / 1e9).toFixed(2)} GB`);
  });
  console.log(`verify: ${list.length} files x ${mirrors.length} mirrors, ${(bytes / 1e9).toFixed(2)} GB in ${((Date.now() - t0) / 1000).toFixed(0)} s, ${fails.length} differences`);
  if (fails.length) { console.error(fails.join('\n')); process.exit(1); }
} else { console.error('usage: node build/farm/cdn/mirrors.mjs sync | verify [--only <list>]'); process.exit(2); }
