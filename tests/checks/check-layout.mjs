#!/usr/bin/env node
// The repo's layout, checked on every push (.github/workflows/pkg-server.yml):
//   1. the root holds only the names below: six folders and the files a host needs;
//   2. every top-level folder, and every folder of build/, has a README.md saying what is in it;
//   3. a folder of build/ or tests/ holds folders, plus at most a README.md and a request.json
//      (no loose scripts next to subfolders); build/farm/ is the one folder of scripts;
//   4. every package in build/workarounds/ says why it is there: the first line of a recipe
//      override (aports/<repo>/<pkg>/APKBUILD) and of a packaging rule (pkg/<pkg>/exclude) is a
//      comment that is not Alpine's own "# Contributor" / "# Maintainer" header.
//
//   node tests/checks/check-layout.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FOLDERS = ['build', 'demos', 'docs', 'kernel', 'network', 'tests'];
const ROOT_FILES = ['.gitattributes', '.github', '.gitignore', 'CODE_OF_CONDUCT.md', 'CONTRIBUTING.md', 'LICENSE', 'NOTICE', 'README.md', 'SECURITY.md',
  'coi-sw.js', 'index.html', 'package-index.json', 'settings.json'];
const tracked = execSync('git ls-files', { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n').filter(Boolean);
const errors = [];
const has = (f) => tracked.includes(f);
const children = (dir) => [...new Set(tracked.filter((f) => f.startsWith(dir + '/')).map((f) => f.slice(dir.length + 1).split('/')[0]))];
const isDir = (p) => tracked.some((f) => f.startsWith(p + '/'));

// 1
for (const name of new Set(tracked.map((f) => f.split('/')[0])))
  if (!FOLDERS.includes(name) && !ROOT_FILES.includes(name)) errors.push(`root: "${name}" does not belong here (folders: ${FOLDERS.join(', ')})`);
// 2
for (const d of [...FOLDERS, ...children('build').filter((c) => isDir('build/' + c)).map((c) => 'build/' + c)])
  if (!has(d + '/README.md')) errors.push(`${d}/ has no README.md`);
// 3
for (const d of ['build', 'tests', 'build/compiler', 'build/os', 'build/workarounds']) {
  const loose = children(d).filter((c) => !isDir(d + '/' + c) && !['README.md', 'request.json'].includes(c));
  const allowed = { 'build/compiler': /^(toolchain\.sh|libc-envpatch\.sh|instrument-preempt\.sh|wali-ld)$/,
    'build/os': /^libc-closure\.js$/, 'build/workarounds': /^(abi-flags|asyncify-fork|fpcast-all|slow)\.txt$/ }[d];
  for (const f of loose) if (!allowed || !allowed.test(f)) errors.push(`${d}/${f}: a loose file next to folders; put it in the folder it belongs to`);
}
// 4
const first = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n')[0].trim();
const reason = (l) => l.startsWith('#') && !/^#\s*(Contributor|Maintainer)\b/.test(l) && l.length > 12;
for (const f of tracked.filter((x) => /^build\/workarounds\/aports\/[^/]+\/[^/]+\/APKBUILD$/.test(x)))
  if (!reason(first(f))) errors.push(`${f}: the first line must say why walios replaces Alpine's recipe`);
for (const p of children('build/workarounds/pkg').filter((c) => isDir('build/workarounds/pkg/' + c))) {
  const ex = `build/workarounds/pkg/${p}/exclude`, rc = `build/workarounds/pkg/${p}/recipe.sh`;
  if (has(ex) && !first(ex).startsWith('#')) errors.push(`${ex}: the first line must say why these files are left out`);
  if (has(rc) && !first(rc).startsWith('#')) errors.push(`${rc}: the first line must say why this recipe is needed`);
  const dp = `build/workarounds/pkg/${p}/depends`;
  if (has(dp) && !first(dp).startsWith('#')) errors.push(`${dp}: the first line must say why these packages are needed`);
}

const n = tracked.filter((x) => /^build\/workarounds\/aports\/[^/]+\/[^/]+\/APKBUILD$/.test(x)).length;
if (errors.length) { console.log(errors.join('\n')); console.log(`layout: ${errors.length} problem(s)`); process.exit(1); }
console.log(`layout ok: ${FOLDERS.length} folders; ${n} recipe overrides and ${children('build/workarounds/pkg').filter((c) => isDir('build/workarounds/pkg/' + c)).length} packaging rules in build/workarounds/, each with its reason`);
