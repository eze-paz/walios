// build/farm/publish-run.mjs <tag> -- put a farm run into the permanent releases (cdn/releases.mjs).
//
// cwd: res/ from the waves, index.json (make-index.js), logs.tar.gz; GH_TOKEN set. Each package goes
// up as <sha8>-<file>, only if it is not there yet, and index.json then names it
// "../packages-N/<sha8>-<file>". The run's own files go up as <tag>.logs.tar.gz,
// <tag>.overlays.tar.gz (-2, -3, ... : parts under GitHub's 2 GiB per file) and, last, <tag>.index.json:
// its presence means the run is whole. A publish cut short can run again (farm-publish.yml).
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Releases, assetName, pool } from './cdn/releases.mjs';
import { readIndex, cloudflareAsset } from './cdn/package-index.mjs';

const tag = process.argv[2];
if (!tag) { console.error('usage: node build/farm/publish-run.mjs <tag>'); process.exit(2); }
const index = JSON.parse(fs.readFileSync('index.json', 'utf8'));
const rel = await new Releases().open(readIndex(), cloudflareAsset);
const todo = [];
for (const p of Object.values(index.packages)) if (p.file) { const a = assetName(p.file, p.sha256), r = rel.place(a); todo.push([r, a, 'res/' + p.file]); p.file = `../${r}/${a}`; }
let up = 0;
const put = async ([r, a, f]) => { if (await rel.upload(r, a, await fs.openAsBlob(f))) up++; };
await pool(todo, 4, put);
console.log(`${tag}: ${todo.length} packages, ${up} new`);

const parts = [[]]; let sum = 0;
for (const f of fs.readdirSync('res').filter((f) => f.endsWith('.overlay.tar.gz')).sort()) {
  const n = fs.statSync('res/' + f).size;
  if (sum + n > 1.8e9 && parts.at(-1).length) { parts.push([]); sum = 0; }
  parts.at(-1).push(f); sum += n;
}
const own = async (name, f) => { const a = `${tag}.${name}`, r = rel.place(a); await rel.upload(r, a, await fs.openAsBlob(f)); console.log(`  ${r}/${a}`); };
await own('logs.tar.gz', 'logs.tar.gz');
for (const [i, list] of parts.entries()) if (list.length) {
  const n = i ? `overlays-${i + 1}.tar.gz` : 'overlays.tar.gz';
  execFileSync('tar', ['czf', n, '-C', 'res', ...list]); await own(n, n); fs.rmSync(n);
}
fs.writeFileSync('index.json', JSON.stringify(index, null, 1) + '\n');
await own('index.json', 'index.json');
