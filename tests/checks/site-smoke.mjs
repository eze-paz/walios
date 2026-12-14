#!/usr/bin/env node
// Headless smoke test of the built site (index.html + demos/), served the way GitHub
// Pages serves it: under /walios/, with NO COOP/COEP headers, so the coi-sw.js reload path
// is exercised too. Boots the terminal, runs one command per feature, asserts each output,
// and lists every failed request and every OS image fetched from the page host instead of
// the package CDN.
//
//   node tests/checks/site-smoke.mjs [--url https://eze-paz.github.io/walios/]   (default: local)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const urlArg = process.argv.indexOf('--url');
let url = urlArg > 0 ? process.argv[urlArg + 1] : null, server = null;

if (!url) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.wasm': 'application/wasm', '.gz': 'application/gzip' };
  server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (!p.startsWith('/walios/')) { res.writeHead(404); return res.end(); }
    p = path.join(ROOT, p.slice('/walios/'.length));
    if (p.endsWith(path.sep) || p === ROOT) p = path.join(p, 'index.html');
    if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(p).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/walios/`;
}
const host = new URL(url).host;

const STEPS = [
  ['kernel', 'uname -sm', /Linux wasm32/],
  ['python+numpy', `python3 -c "import numpy as np; print('NP', np.__version__, np.arange(10).sum())"`, /NP \d+\.\d+\.\d+ 45/],
  ['node+crypto', `node -e "console.log('NODE', process.version, require('crypto').createHash('sha256').update('x').digest('hex').slice(0,8))"`, /NODE v22\.\S+ 2d711642/],
  ['apk farm pkg', `apk add bash >/dev/null 2>&1; bash -c 'echo BASH \$BASH_VERSION'`, /BASH [45]\./],
  ['catalog', `echo NOTBUILT \$(grep -c 'build-only\$' /etc/apk/packages.tsv)`, /NOTBUILT [1-9]\d*/],
  ['ssh client', 'ssh -V 2>&1', /OpenSSH_10/],
  ['farm tools', `cd /tmp && rm -rf ft && mkdir ft && cd ft; make --version | grep -q 'GNU Make' && printf 'all:\\n\\t@echo recipe-ran\\n' > Makefile && make | grep -q recipe-ran && echo T make; echo '{\"a\":\"abc\"}' | jq -r '.a | test(\"a.c\")' | grep -q true && echo T jq; [ \"\$(sqlite3 :memory: 'select 6*7')\" = 42 ] && echo T sqlite3; echo hello > z.txt && zip -q z.zip z.txt && file z.zip | grep -q 'Zip archive' && echo T zip file; xz -k z.txt && xz -dc z.txt.xz | grep -q hello && echo T xz; mkdir a && cp z.txt a/ && rsync -a a/ b/ && [ -f b/z.txt ] && echo T rsync; nano --version | grep -q 'GNU nano' && echo T nano ; echo END`, /T make\s+T jq\s+T sqlite3\s+T zip file\s+T xz\s+T rsync\s+T nano\s+END/],
  ['cc', `printf '#include <stdio.h>\\nint main(){puts("CC ok");}' > /tmp/h.c && cc /tmp/h.c -o /tmp/h && /tmp/h`, /^CC ok/m],
];
// --show prints each step's output; --rust adds an in-tab rustc compile (slow: a 126 MB module).
const SHOW = process.argv.includes('--show');
if (process.argv.includes('--rust')) STEPS.push(['rustc', "echo 'fn main(){println!(\"RS ok\")}' > /tmp/m.rs && rustc /tmp/m.rs -o /tmp/m && /tmp/m", /^RS ok/m]);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const failed = [], local = [];
page.on('response', (r) => {
  const u = r.url();
  if (r.status() >= 400) failed.push(r.status() + ' ' + u);
  if (new URL(u).host === host && /\.(wasm|tar\.gz)(\?|$)/.test(u) && !/\/(busybox|pkgcache\/|pkgs\/|node\/)/.test(u)) local.push(u);
});
page.on('requestfailed', (r) => failed.push('FAILED ' + r.url() + ' ' + (r.failure() || {}).errorText));
const screen = () => page.evaluate(() => { const b = term.buffer.active, out = [];
  for (let i = 0; i < b.length; i++) out.push(b.getLine(i).translateToString(true)); return out.join('\n'); });

let ok = true;
const t0 = Date.now();
try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof term !== 'undefined' && term.buffer && /walios:\S*\$ $/m.test(
    (() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\n'); })()),
    null, { timeout: 60000 });
  console.log(`prompt   ${((Date.now() - t0) / 1000).toFixed(1)} s  (crossOriginIsolated=${await page.evaluate(() => crossOriginIsolated)})`);
  for (const [name, cmd, re] of STEPS) {
    // Type only at an idle prompt, and end every command with a marker whose echoed input
    // ("@@""END3") differs from its output (@@END3): the output is what lies between them.
    const i = STEPS.findIndex((s) => s[0] === name), mark = '@@END' + i, s0 = Date.now();
    await page.waitForFunction(() => { const b = term.buffer.active, o = [];
      for (let k = 0; k < b.length; k++) o.push(b.getLine(k).translateToString(true));
      return /walios:\S*\$$/.test(o.join('\n').trimEnd()); }, null, { timeout: 30000 });
    await page.keyboard.type(`${cmd}; echo "@@""END${i}"\n`, { delay: 5 });
    let got = 'FAIL', seg = '';
    try {
      await page.waitForFunction((m) => { const b = term.buffer.active, o = [];
        for (let k = 0; k < b.length; k++) o.push(b.getLine(k).translateToString(true));
        return o.some((l) => l.trim() === m); }, mark, { timeout: 90000 });
      const text = await screen(), end = text.lastIndexOf('\n' + mark);
      seg = text.slice(text.lastIndexOf('END' + i + '"', end) + 5 + String(i).length, end);
      if (re.test(seg)) got = 'PASS';
    } catch (_) { seg = (await screen()).split('\n').slice(-8).join('\n'); }
    if (got === 'FAIL') ok = false;
    console.log(`${name.padEnd(14)} ${got}  ${((Date.now() - s0) / 1000).toFixed(1)} s`);
    if (got === 'FAIL' || SHOW) console.log('  output:\n' + seg.trim().split('\n').slice(-8).map((l) => '    ' + l).join('\n'));
  }
} catch (e) { ok = false; console.log('BOOT FAIL: ' + e.message.split('\n')[0]); console.log((await screen().catch(() => '')).slice(-800)); }
console.log(`failed requests: ${failed.length ? '\n  ' + [...new Set(failed)].join('\n  ') : 'none'}`);
console.log(`OS images from the page host (should be none): ${local.length ? '\n  ' + local.join('\n  ') : 'none'}`);
await browser.close();
if (server) server.close();
process.exit(ok && !local.length ? 0 : 1);
