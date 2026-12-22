// The shared-library build of the XFCE desktop (shlibs/published.json: releases on Dropbox), for x11-live.mjs.
import fs from 'node:fs'; import crypto from 'node:crypto'; import { parse, infoOf } from '../ld-parse.js';
const here = new URL('.', import.meta.url);
// fetchShlibs(tag) -> { 'xfwm4.pkg.tar.gz': 'bin/shlibs/<tag>/xfwm4.pkg.tar.gz', ..., 'walios-shlibs.tar.gz': ... }; checked by sha256, kept in
// bin/shlibs/<tag>/. Without a tag, the newest one of published.json. A folder bin/shlibs/<tag>/ that is not in published.json is taken as it is (a build being tried).
export async function fetchShlibs(tag = '') {
  const j = JSON.parse(fs.readFileSync(new URL('published.json', here), 'utf8')); tag ||= Object.keys(j).sort((a, b) => a.match(/\d+$/)[0] - b.match(/\d+$/)[0]).at(-1);
  const dir = new URL('../bin/shlibs/' + tag + '/', here), e = j[tag], out = {}; if (!e) { if (!fs.existsSync(dir)) throw new Error('shlibs/published.json has no ' + tag); for (const n of fs.readdirSync(dir)) if (/\.tar\.gz$/.test(n)) out[n] = 'bin/shlibs/' + tag + '/' + n; return out; }
  fs.mkdirSync(dir, { recursive: true }); const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  await Promise.all(Object.entries(e).filter(([n]) => /\.tar\.gz$/.test(n)).map(async ([n, x]) => { const f = new URL(n, dir); out[n] = 'bin/shlibs/' + tag + '/' + n;
    if (fs.existsSync(f) && sha(fs.readFileSync(f)) === x.sha256) return;
    const b = Buffer.from(await (await fetch(x.dropbox)).arrayBuffer()); if (sha(b) !== x.sha256) throw new Error(n + ': sha256 differs'); fs.writeFileSync(f, b); }));
  return out; }
// the libraries (tar entries) that these programs need, and the ones those need, by name: [{ path: 'libgtk-3.so', data, mode }]
export function neededLibs(entries, programs) {
  const lib = new Map(entries.filter((e) => /\.so$/.test(e.path)).map((e) => [e.path.split('/').pop(), e])), seen = new Map(), q = [];
  for (const d of programs) { const i = infoOf(new WebAssembly.Module(d)); if (i?.dl) q.push(...i.dl.needed); }
  while (q.length) { const n = q.shift(); if (seen.has(n)) continue; const e = lib.get(n); if (!e) throw new Error('no library ' + n); seen.set(n, { path: n, data: e.data, mode: 0o755 }); q.push(...parse(e.data).dl.needed); }
  return [...seen.values()]; }
