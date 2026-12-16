// Fetches walios's published binaries by name from its package index and checks their sha256.
import fs from 'node:fs'; import crypto from 'node:crypto'; import path from 'node:path';
const idx = JSON.parse(fs.readFileSync(new URL('../walios-layout/package-index.json', import.meta.url), 'utf8'));
const walk = (o, n) => { if (o && typeof o === 'object') { if (o[n] && o[n].sha256) return o[n]; for (const k in o) { const r = walk(o[k], n); if (r) return r; } } };
for (const n of process.argv.slice(2)) { const e = walk(idx, n); if (!e) { console.log('not in index: ' + n); continue; }
  const f = new URL('bin/' + path.basename(n), import.meta.url); if (fs.existsSync(f)) { console.log('have ' + n); continue; }
  const b = Buffer.from(await (await fetch(e.dropbox)).arrayBuffer()); const h = crypto.createHash('sha256').update(b).digest('hex');
  if (h !== e.sha256) throw new Error(n + ': sha256 differs (' + b.length + ' bytes)'); fs.writeFileSync(f, b); console.log(b.length, n); }
