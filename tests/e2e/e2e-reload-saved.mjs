#!/usr/bin/env node
// What a command wrote is there after a reload the moment its prompt is back (/root in the disk
// image is saved when the shell waits for the terminal again), and typing while a background job
// writes does not save on every key.
//
//   node tests/e2e/e2e-reload-saved.mjs [--url https://eze-paz.github.io/walios/]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const pw = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const opt = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
let url = opt('--url'), server = null;
if (!url) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm' };
  server = http.createServer((req, res) => {
    let p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/walios\//, ''));
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
    if (!p.startsWith(ROOT) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(p).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/walios/`;
}

const b = await pw[process.env.BROWSER || 'chromium'].launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
const p = await (await b.newContext()).newPage();
const txt = () => p.evaluate(() => { try { const t = term.buffer.active, o = []; for (let i = 0; i < t.length; i++) o.push(t.getLine(i).translateToString(true)); return o.join('\n').trimEnd(); } catch { return ''; } }).catch(() => '');
const until = async (f, ms = 40000) => { const t = Date.now(); while (Date.now() - t < ms) { if (f(await txt())) return; await p.waitForTimeout(15); } throw new Error('timeout; the screen:\n' + await txt()); };
const prompt = (x) => /walios:\S*[$#] ?$/.test(x);
const cmd = async (c) => { await p.keyboard.type('clear; ' + c + '\n'); await p.waitForTimeout(60); await until((x) => prompt(x) && !x.includes('clear; ')); return (await txt()).split('\n').slice(0, -1).join(' ').trim(); };
const reload = async () => { await p.reload(); await p.waitForTimeout(250); await until(prompt); };
let bad = 0; const chk = (n, ok, got) => { if (!ok) bad++; console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (ok ? '' : ': ' + got)); };
try {
  await p.goto(url + 'demos/terminal.html?wisp=off'); await p.waitForTimeout(1500); await until(prompt);
  for (let k = 0; k < 4; k++) {
    await p.waitForTimeout(k * 350);   // anywhere between two of the 2 s saves
    await cmd(`mkdir -p w; i=0; while [ $i -lt 150 ]; do echo ${k} > w/$i; i=$((i+1)); done`); await reload();
    let r = await cmd('cat w/* | sort -u; ls w | wc -l'); chk(`150 new files, round ${k}`, r === k + ' 150', r);
    await cmd('rm -rf w'); await reload();
    r = await cmd('ls -d w 2>/dev/null | wc -l'); chk(`a deleted folder, round ${k}`, r === '0', r);
  }
  await p.keyboard.type('sh\n'); await p.waitForTimeout(600); await cmd('echo nested > n'); await reload();
  let r = await cmd('cat n'); chk('written in a nested shell', r === 'nested', r);
  const passes = async () => +/passes (\d+)/.exec(await cmd('grep passes /proc/walios-disk'))[1];
  await cmd('(while :; do echo x > bg; sleep 0.05; done) &'); const p0 = await passes(), t0 = Date.now();
  for (let i = 0; i < 60; i++) await p.keyboard.type('a', { delay: 40 });
  await p.keyboard.press('Control+u'); const n = await passes() - p0, timer = Math.ceil((Date.now() - t0) / 2000);
  chk('60 keys beside a job that writes: no save per key', n <= timer + 4, n + ' saves');
} finally { await b.close(); server?.close(); }
process.exit(bad ? 1 : 0);
