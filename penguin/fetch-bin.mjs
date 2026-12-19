// Fetches walios's published files by name from its package index and checks their sha256.
//   node fetch-bin.mjs busybox.wasm            an OS file -> bin/busybox.wasm
//   node fetch-bin.mjs pkg:bash pkg:git        a package -> bin/pkg/bash/bash.wasm, bin/pkg/git/git.pkg.tar.gz (with :deps also its module packages)
//   node fetch-bin.mjs kernel kernel:stock     Penguin's kernel package (kernel-build/kernel.json) -> bin/penguin-kernel-<variant>.tar.gz
import fs from 'node:fs'; import crypto from 'node:crypto'; import path from 'node:path'; import { pathToFileURL } from 'node:url'; import { WALIOS } from './walios-dir.mjs';
export const index = JSON.parse(fs.readFileSync(WALIOS + '/package-index.json', 'utf8'));
const walk = (o, n) => { if (o && typeof o === 'object') { if (o[n] && o[n].sha256) return o[n]; for (const k in o) { const r = walk(o[k], n); if (r) return r; } } };
// where a package's file is kept: each one in a folder of its own
export const pkgFile = (p) => { const e = index.packages[p]; return e?.file && new URL('bin/pkg/' + p + '/' + path.basename(e.file), import.meta.url); };
const kj = new URL('kernel-build/kernel.json', import.meta.url); export const kernels = fs.existsSync(kj) ? JSON.parse(fs.readFileSync(kj, 'utf8')) : {};
export async function fetchOne(n) {
  const k = /^kernel(?::(.+))?$/.exec(n);
  const pkg = /^pkg:([^:]+)(:deps)?$/.exec(n); let e, f;
  if (pkg) { const p = index.packages[pkg[1]]; e = p && index.files[p.file]; f = pkgFile(pkg[1]);
    if (pkg[2]) for (const d of p?.deps || []) if (index.packages[d]?.kind === 'mod') await fetchOne('pkg:' + d + ':deps'); }
  else if (k) { e = kernels[k[1] || 'penguin']; f = e && new URL('bin/' + e.file, import.meta.url); }
  else { e = walk(index, n); f = new URL('bin/' + path.basename(n), import.meta.url); }
  if (!e) return console.log('not in index: ' + n); if (fs.existsSync(f) && (!e.sha256 || crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') === e.sha256)) { console.log('have ' + n); return f; }   // a file of an older release is fetched again
  const b = Buffer.from(await (await fetch(e.dropbox)).arrayBuffer()), h = crypto.createHash('sha256').update(b).digest('hex');
  if (h !== e.sha256) throw new Error(n + ': sha256 differs (' + b.length + ' bytes)'); fs.mkdirSync(new URL('.', f), { recursive: true }); fs.writeFileSync(f, b); console.log(b.length, n); return f;
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) for (const n of process.argv.slice(2)) await fetchOne(n);
