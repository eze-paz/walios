// node pick-overlays.mjs <closure.txt> <cutoff tag> <out.json>   (on Actions; GH_TOKEN and GITHUB_REPOSITORY set)
// For each package of the closure, the newest farm release no newer than the cutoff whose index.json lists it as built (or skipped:
// noarch packages still ship an overlay): the overlays build-desktop.sh links against, the same ones the static desktop was built from.
// Writes [{ tag, created, pkgs: [...], parts: [overlays*.tar.gz asset names] }], oldest first, and prints what it found nowhere.
import fs from 'node:fs';
const [closureFile, cutoff, out] = process.argv.slice(2), repo = process.env.GITHUB_REPOSITORY, H = { authorization: 'Bearer ' + process.env.GH_TOKEN, accept: 'application/vnd.github+json' };
const want = fs.readFileSync(closureFile, 'utf8').split(/\s+/).filter(Boolean);
const rels = []; for (let page = 1; ; page++) { const r = await (await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`, { headers: H })).json(); if (!Array.isArray(r) || !r.length) break; rels.push(...r); }
const farm = rels.filter((r) => /^farm-\d{4}-\d\d-\d\d-/.test(r.tag_name)).sort((a, b) => a.created_at.localeCompare(b.created_at));
const cut = farm.find((r) => r.tag_name === cutoff); if (!cut) throw new Error('no release ' + cutoff);
const cands = farm.filter((r) => r.created_at <= cut.created_at).reverse();   // newest first
const pick = new Map(), left = new Set(want);
for (const r of cands) {
  if (!left.size) break;
  const ix = r.assets.find((a) => a.name === 'index.json'), parts = r.assets.filter((a) => /^overlays(-\d+)?\.tar\.gz$/.test(a.name)).map((a) => a.name);
  if (!ix || !parts.length) continue;
  let j; try { j = await (await fetch(ix.browser_download_url)).json(); } catch { continue; }
  for (const p of [...left]) if ((j.packages && j.packages[p]) || (j.skipped && j.skipped[p])) { left.delete(p); if (!pick.has(r.tag_name)) pick.set(r.tag_name, { tag: r.tag_name, created: r.created_at, pkgs: [], parts }); pick.get(r.tag_name).pkgs.push(p); }
}
const res = [...pick.values()].sort((a, b) => a.created.localeCompare(b.created));
fs.writeFileSync(out, JSON.stringify(res, null, 1));
console.log(res.map((x) => x.tag + ': ' + x.pkgs.length).join(', '));
console.log('found nowhere (up to ' + cutoff + '): ' + ([...left].join(' ') || 'none'));
