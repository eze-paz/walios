// node release.mjs [out dir]   (in penguin/): the deployable build. A plain checkout cannot start Linux, because host/, kernel/dist/ and bin/
// are made, not kept in git. This makes release/: every script the browser loads, ready to serve from the checkout, in the same layout as
// here (release/kernel/tab.js is what a host loads), and bin/release/: the binaries (Linux, the start image), gzipped, for Dropbox.
// release/files.json names those with their sha256 and link; release-publish.sh fills in the links. .github/workflows/penguin-release.yml
// runs this on every change, tests the result in three browsers and commits release/. Do not edit release/ by hand.
// BINARYEN=<bin folder>: also builds the hibernation kernel (suites/setup.mjs, hib/build.sh); needed unless bin/vmlinux-hib.wasm is there.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import crypto from 'node:crypto'; import { execFileSync } from 'node:child_process';
process.env.BLOCKS ||= '4095';
const OUT = path.resolve(process.argv[2] || 'release'), BIN = path.resolve('bin/release');
execFileSync(process.execPath, ['suites/setup.mjs', 'bin/t/release-setup'], { stdio: 'inherit' });
if (!fs.existsSync('host/vmlinux-hib.wasm')) throw new Error('no hibernation kernel: set BINARYEN to the bin folder of Binaryen 132');

// ---- the scripts: tab.js, the worker it starts, and all they name
const seen = new Set(), todo = ['kernel/tab.js', 'kernel/machine-worker.js', 'host/dist/worker.bundle.js'];
while (todo.length) { const f = todo.pop(); if (seen.has(f)) continue; seen.add(f);
  for (const m of fs.readFileSync(f, 'utf8').matchAll(/['"`](\.{1,2}\/[\w./-]+\.m?js)(?:\?[^'"`]*)?['"`]/g)) { const t = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1])); if (!t.startsWith('..') && fs.existsSync(t)) todo.push(t); } }
for (const f of [...seen]) if (f.endsWith('.mjs')) throw new Error(f + ': many servers do not know .mjs as JavaScript');
const edit = (s, f, a, b, n = 1) => { if (s.split(a).length !== n + 1) throw new Error('anchor (' + f + ', ' + (s.split(a).length - 1) + '): ' + a); return s.split(a).join(b); };
const EDITS = {
  'kernel/tab.js': (s, f) => edit(edit(s, f, "'/walios/penguin/kernel/'", "'/walios/penguin/release/kernel/'", 2), f, "'../../kernel/wali-worker.js'", "'../../../kernel/wali-worker.js'"),
  'kernel/machine.js': (s, f) => "import { releaseFile } from '../release-files.js';\n" + edit(s, f, "fetch(new URL('dist/init.cpio', HERE))", "releaseFile(new URL(/AppleWebKit/.test(navigator.userAgent) && !/Chrom|Android/.test(navigator.userAgent) ? 'dist/init-webkit.cpio' : 'dist/init.cpio', HERE))"),
  'host/dist/platform.js': (s, f) => 'import { releaseFile } from "../../release-files.js";\n' + edit(s, f, 'const response = await fetch(url);', 'const response = await releaseFile(url);'),
};
const old = fs.existsSync(path.join(OUT, 'files.json')) ? JSON.parse(fs.readFileSync(path.join(OUT, 'files.json'), 'utf8')) : {};
if (fs.existsSync(OUT)) for (const f of fs.readdirSync(OUT)) if (f !== 'README.md') fs.rmSync(path.join(OUT, f), { recursive: true, force: true });
seen.add('release-files.js'); let bytes = 0;
for (const f of [...seen].sort()) { let s = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'); if (EDITS[f]) s = EDITS[f](s, f);
  const to = path.join(OUT, f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, s); bytes += s.length; }
fs.writeFileSync(path.join(OUT, 'package.json'), '{"type":"module"}\n');

// ---- the binaries. The start image comes in two forms: WebKit is faster with another form of the memory limit check (TRAP in to-block.js)
const image = (browser) => { execFileSync(process.execPath, ['kernel/build.mjs'], { stdio: 'inherit', env: { ...process.env, BROWSER: browser } }); return fs.readFileSync('kernel/dist/init.cpio'); };
const files = { 'vmlinux-hib.wasm': fs.readFileSync('host/vmlinux-hib.wasm'), 'vmlinux.wasm': fs.readFileSync('host/vmlinux.wasm'), 'init-webkit.cpio': image('webkit'), 'init.cpio': image('chromium') };
fs.rmSync(BIN, { recursive: true, force: true }); fs.mkdirSync(BIN, { recursive: true }); const idx = {}; let missing = 0;
for (const [n, b] of Object.entries(files)) { const sha256 = crypto.createHash('sha256').update(b).digest('hex');
  fs.writeFileSync(path.join(BIN, n + '.gz'), zlib.gzipSync(b, { level: 9 }));
  const link = old[n]?.sha256 === sha256 ? old[n].dropbox : undefined; if (!link) missing++;
  idx[n] = { sha256, size: b.length, ...(link && { dropbox: link }) }; console.log(n + ' ' + sha256 + ' ' + b.length + (link ? '' : '  not on Dropbox yet')); }
for (const d of [OUT, BIN]) fs.writeFileSync(path.join(d, 'files.json'), JSON.stringify(idx, null, 2) + '\n');
console.log('release: ' + seen.size + ' scripts, ' + bytes + ' bytes; ' + (missing ? missing + ' binaries to publish (release-publish.sh)' : 'every binary is on Dropbox'));
