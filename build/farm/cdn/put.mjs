// build/farm/cdn/put.mjs <build> <file>... -- keep a build's files: assets <build>.<file> of the
// prototypes release (releases.mjs). GH_TOKEN set. <build> names the run, e.g. blink-wali-133;
// get.sh <build> <file> <out> fetches one. Files that are empty or not there are left out.
import fs from 'node:fs';
import path from 'node:path';
import { Releases } from './releases.mjs';
const [build, ...files] = process.argv.slice(2);
if (!build || !files.length) { console.error('usage: node build/farm/cdn/put.mjs <build> <file>...'); process.exit(2); }
const rel = await new Releases().open('prototypes');
for (const f of files) {
  if (!fs.existsSync(f) || !fs.statSync(f).size) { console.log(`  left out: ${f}`); continue; }
  const a = `${build}.${path.basename(f)}`, r = rel.place(a, 'prototypes');
  await rel.upload(r, a, await fs.openAsBlob(f), true); console.log(`  ${r}/${a}`);
}
