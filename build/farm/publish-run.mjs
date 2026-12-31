// build/farm/publish-run.mjs <tag> -- keep a farm run: the prototypes release (cdn/releases.mjs).
//
// cwd: res/ from the waves, index.json (make-index.js), logs.tar.gz; GH_TOKEN set. The run is a few
// files: <tag>.logs.tar.gz, <tag>.packages.tar.gz (the files index.json names), <tag>.overlays.tar.gz
// and, last, <tag>.index.json: its presence means the run is whole. Archives come in parts (-2, -3,
// ...) under GitHub's 2 GiB per file. A publish cut short can run again (farm-publish.yml).
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const tag = process.argv[2];
if (!tag) { console.error('usage: node build/farm/publish-run.mjs <tag>'); process.exit(2); }
const put = (f) => execFileSync('node', [new URL('cdn/put.mjs', import.meta.url).pathname, tag, f], { stdio: 'inherit' });
function pack(name, files) {
  const parts = [[]]; let sum = 0;
  for (const f of files) {
    const n = fs.statSync('res/' + f).size;
    if (sum + n > 1.8e9 && parts.at(-1).length) { parts.push([]); sum = 0; }
    parts.at(-1).push(f); sum += n;
  }
  for (const [i, list] of parts.entries()) if (list.length) {
    const f = i ? `${name}-${i + 1}.tar.gz` : `${name}.tar.gz`;
    fs.writeFileSync('list', list.join('\n')); execFileSync('tar', ['czf', f, '-C', 'res', '-T', fs.realpathSync('list')]); put(f); fs.rmSync(f);
  }
}
put('logs.tar.gz');
pack('packages', Object.values(JSON.parse(fs.readFileSync('index.json', 'utf8')).packages).filter((p) => p.file).map((p) => p.file));
pack('overlays', fs.readdirSync('res').filter((f) => f.endsWith('.overlay.tar.gz')).sort());
put('index.json');
