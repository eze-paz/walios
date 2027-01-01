// build/farm/cdn/mirrors.mjs -- keep the mirrors in settings.json byte-identical, and prove it.
//
//   GITHUB_TOKEN=... node build/farm/cdn/mirrors.mjs sync     every file of package-index.json that is
//                                                      missing from its permanent release is
//                                                      downloaded from Dropbox, checked against its
//                                                      sha256 and uploaded as that release asset
//   node build/farm/cdn/mirrors.mjs verify [--only <list>]    download every file from every mirror and
//                                                      check it against its sha256; exit 1 on any
//                                                      difference (--only: a file with one key per line)
//
// jsDelivr is filled by npm.mjs, and may lack a file (too big for it, or not published there yet).
//
// Run by .github/workflows/mirrors.yml on every change to package-index.json and daily.
// Dropbox is written by publish.mjs / dropbox-mirror.mjs; Cloudflare serves this repo's GitHub
// Release assets (build/farm/cdn/worker.js), so "upload to Cloudflare" = upload a release asset.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { readIndex, readSettings, problems, cloudflareAsset, unwrap } from './package-index.mjs';
import { Releases, pool } from './releases.mjs';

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
const bad = problems(idx, mirrors);
if (bad.length) { console.error('package-index.json is not well formed:\n  ' + bad.join('\n  ')); process.exit(1); }
const entries = Object.entries(idx.files);

if (cmd === 'sync') {
  if (!process.env.GITHUB_TOKEN && !process.env.GH_TOKEN) { console.error('GITHUB_TOKEN is required'); process.exit(2); }
  const rels = new Releases(); let up = 0;
  await pool(entries, 6, async ([k, f]) => {
    const { release, asset } = cloudflareAsset(f.cloudflare);
    if (await rels.has(release, asset)) return;
    const b = await get(f.dropbox);
    if (sha(b) !== f.sha256) throw new Error(`${k}: the Dropbox copy does not match its sha256`);
    await rels.upload(release, asset, b);
    up++; console.log(`  up ${k} -> ${release}/${asset} (${(b.length / 1e6).toFixed(1)} MB)`);
  });
  console.log(`sync: ${up} uploaded; every file is on every mirror`);
} else if (cmd === 'verify') {
  const only = opt === '--only' ? new Set(fs.readFileSync(optVal, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean)) : null;
  const list = only ? entries.filter(([k]) => only.has(k)) : entries;
  const fails = [], absent = []; let bytes = 0, n = 0; const t0 = Date.now();
  await pool(list, 12, async ([k, f]) => {
    for (const m of mirrors) {
      if (!f[m]) { absent.push(`${k} (${m})`); continue; }
      try { const b = unwrap(f[m], k, await get(f[m])); bytes += b.length; if (b.length !== f.size || sha(b) !== f.sha256) fails.push(`${k}: ${m} serves different bytes (${b.length} B, sha256 ${sha(b).slice(0, 8)})`); }
      catch (e) { fails.push(`${k}: ${m}: ${e.message}`); }
    }
    if (++n % 200 === 0) console.log(`  ${n}/${list.length} files, ${(bytes / 1e9).toFixed(2)} GB`);
  });
  console.log(`verify: ${list.length} files x ${mirrors.length} mirrors, ${(bytes / 1e9).toFixed(2)} GB in ${((Date.now() - t0) / 1000).toFixed(0)} s, ${fails.length} differences${absent.length ? `; too big for a mirror: ${absent.join(', ')}` : ''}`);
  if (fails.length) { console.error(fails.join('\n')); process.exit(1); }
} else { console.error('usage: node build/farm/cdn/mirrors.mjs sync | verify [--only <list>]'); process.exit(2); }
