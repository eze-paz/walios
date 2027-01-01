// build/farm/cdn/npm.mjs -- the jsDelivr mirror: walios's files as the npm package `@walios/packages`.
//
// jsDelivr serves every file of an npm package: at most 150 MB a version and 50 MiB a file. So the
// files are spread over versions: each version holds other files (a batch), and none is ever
// published again. New files = one more version; the links of the old ones never change.
// A program over 50 MiB is published compressed (<asset>.gz; the kernel unpacks it when it loads it). What is too
// big even so (Chromium, linux-firmware) has no jsDelivr link: the kernel takes the next mirror.
//
//   node build/farm/cdn/npm.mjs plan          the files npm does not have yet
//   node build/farm/cdn/npm.mjs pack <dir>    write them to <dir>/<n>/, one folder per batch, ready for npm:
//                                        each is downloaded from the other mirrors and checked (sha256)
//   node build/farm/cdn/npm.mjs link          after publishing: download from jsDelivr every file that has
//                                        no link yet, check it, and write its link in package-index.json
//
// plan and pack run in .github/workflows/npm.yml.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT, readIndex, writeIndex, cloudflareAsset, jsdelivrUrl, unwrap, NPM_PACKAGE } from './package-index.mjs';
import { pool } from './releases.mjs';

const MAX_VERSION = 145e6, MAX_FILE = 50 * 1024 * 1024;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const mb = (n) => (n / 1e6).toFixed(1) + ' MB';
const assetOf = (f) => cloudflareAsset(f.cloudflare).asset;

async function get(urls, f, open = (b) => b) {
  let last;
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(urls[i % urls.length]);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const b = open(Buffer.from(await r.arrayBuffer()));
      if (b.length !== f.size || sha(b) !== f.sha256) throw new Error('wrong bytes');
      return b;
    } catch (e) { last = e; await new Promise((r) => setTimeout(r, 2000 * (i + 1))); }
  }
  throw last;
}

// What npm has: sha256[0:8] of a file -> { n, asset } (the versions are 1.0.<n>); files jsDelivr
// refuses for their size are left out.
async function published() {
  const api = 'https://data.jsdelivr.com/v1/packages/npm/' + NPM_PACKAGE, json = async (u) => (await fetch(u)).json();
  const have = new Map(); let last = 0;
  await pool((await json(api)).versions.map((v) => v.version).filter((v) => /^1\.0\.\d+$/.test(v)), 6, async (v) => {
    const n = +v.split('.')[2]; last = Math.max(last, n);
    for (const f of (await json(`${api}@${v}?structure=flat`)).files) {
      if (f.name.startsWith('/f/') && f.size <= MAX_FILE) have.set(f.name.slice(3, 11), { n, asset: f.name.slice(3) });
    }
  });
  return { have, last };
}

const [cmd, dir] = process.argv.slice(2);
if (!['plan', 'pack', 'link'].includes(cmd) || (cmd === 'pack' && !dir)) { console.error('usage: node build/farm/cdn/npm.mjs plan | pack <dir> | link'); process.exit(2); }
const idx = readIndex(), { have, last } = await published();

if (cmd === 'link') {
  const todo = Object.entries(idx.files).filter(([, f]) => !f.jsdelivr && have.has(f.sha256.slice(0, 8))), bad = [];
  await pool(todo, 12, async ([k, f]) => {
    const { n, asset } = have.get(f.sha256.slice(0, 8)), url = jsdelivrUrl(n, asset, f.sha256);
    try { await get([url], f, (b) => unwrap(url, k, b)); f.jsdelivr = url; } catch (e) { bad.push(`${k}: ${url}: ${e.message}`); }
  });
  writeIndex(idx);
  const none = Object.keys(idx.files).filter((k) => !idx.files[k].jsdelivr);
  console.log(`${todo.length - bad.length} links added; ${none.length} files are not on jsDelivr: ${none.join(', ')}`);
  if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
} else {
  // what the demos load first, then the rest; the same bytes under two names are one file
  const d = idx.desktop || {}, first = new Set([...(d.tars || []).map((t) => t.file), ...Object.values(d.programs || {})]);
  const rank = (k) => (first.has(k) ? 0 : k.startsWith('farm-') ? 2 : 1);
  const todo = new Map();
  for (const [k, f] of Object.entries(idx.files)) {
    const packed = /\.(gz|xz|zst|zip)$/.test(k);
    if (have.has(f.sha256.slice(0, 8)) || todo.has(f.sha256) || (packed && f.size > MAX_FILE)) continue;
    todo.set(f.sha256, { k, f, size: f.size, asset: assetOf(f) + (f.size > MAX_FILE ? '.gz' : '') });
  }
  const files = [...todo.values()];
  console.log(`npm has ${have.size} files in ${last} versions; ${files.length} to publish${files.map((x) => `\n  ${x.asset} ${mb(x.size)}`).join('')}`);
  if (cmd === 'pack' && files.length) {
    const tmp = path.join(dir, 'all'); fs.mkdirSync(tmp, { recursive: true });
    await pool(files, 8, async (x) => {
      let b = await get([x.f.cloudflare, x.f.dropbox], x.f);
      if (x.size > MAX_FILE) b = zlib.gzipSync(b, { level: 9 });
      x.size = b.length; fs.writeFileSync(path.join(tmp, x.asset), b);
    });
    const batches = [];
    for (const x of files.sort((x, y) => rank(x.k) - rank(y.k) || y.size - x.size)) {
      if (x.size > MAX_FILE) { console.log(`too big even compressed: ${x.k}`); continue; }
      let b = batches.find((b) => b.size + x.size <= MAX_VERSION);
      if (!b) batches.push(b = { n: last + 1 + batches.length, size: 0, files: [] });
      b.size += x.size; b.files.push(x);
    }
    for (const b of batches) writeBatch(b, tmp, path.join(dir, String(b.n)));
    fs.rmSync(tmp, { recursive: true });
  }
}

function writeBatch(b, from, to) {
  fs.mkdirSync(path.join(to, 'f'), { recursive: true });
  for (const x of b.files) fs.renameSync(path.join(from, x.asset), path.join(to, 'f', x.asset));
  for (const f of ['LICENSE', 'NOTICE']) fs.copyFileSync(path.join(ROOT, f), path.join(to, f));
  fs.writeFileSync(path.join(to, 'package.json'), JSON.stringify({
    name: NPM_PACKAGE, version: `1.0.${b.n}`,
    description: 'Linux programs compiled to WebAssembly, for Walios: a Linux that runs in a browser tab',
    keywords: ['webassembly', 'wasm', 'linux', 'browser', 'walios'],
    homepage: 'https://eze-paz.github.io/walios/', bugs: 'https://github.com/eze-paz/walios/issues',
    repository: { type: 'git', url: 'git+https://github.com/eze-paz/walios.git' },
    license: 'SEE LICENSE IN NOTICE', files: ['f', 'NOTICE'],
  }, null, 1) + '\n');
  fs.writeFileSync(path.join(to, 'README.md'), `# Walios packages

[Walios](https://github.com/eze-paz/walios) is a Linux that runs in a browser tab. This package holds the
programs it runs: Alpine packages, Python, git, a C compiler and a desktop, compiled to WebAssembly.
Walios loads them from jsDelivr when a program is first used. There is nothing here to \`npm install\`.

**Each version holds different files**, so a newer version does not replace an older one.
[package-index.json](https://github.com/eze-paz/walios/blob/main/package-index.json) says where each file is.

Every program keeps its own licence: see NOTICE, which also says where the source is.

## In this version

${b.files.map((x) => `- \`${x.asset}\``).sort().join('\n')}
`);
  console.log(`1.0.${b.n}: ${b.files.length} files, ${mb(b.size)}`);
}
