#!/usr/bin/env node
// htop on the terminal page, in headless Chromium, as a visitor runs it: `apk add htop`, `htop`.
// It must draw its meters and the real processes, redraw by itself, and `q` must give back a
// prompt that works. As root and as uid 1000.
//
//   node tests/e2e/e2e-htop.mjs [--url https://eze-paz.github.io/walios/] [--show] [--shot out.png]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const pw = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const opt = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const SHOW = process.argv.includes('--show');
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

const browser = await pw.chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
// What a person sees now: the visible rows only.
const screen = () => page.evaluate(() => { const b = term.buffer.active, o = [];
  for (let i = 0; i < term.rows; i++) { const l = b.getLine(b.viewportY + i); o.push(l ? l.translateToString(true) : ''); } return o.join('\n'); });
const until = async (what, f, ms = 60000) => { const t = Date.now();
  for (;;) { const s = await screen().catch(() => ''); if (f(s)) return s; if (Date.now() - t > ms) throw new Error(`${what}: not within ${ms / 1000} s`); await new Promise((r) => setTimeout(r, 100)); } };
const prompt = (s) => /walios:\S*[$#]$/.test(s.trimEnd());
const type = (s) => page.keyboard.type(s, { delay: 5 });
const uptime = (s) => (s.match(/Uptime: *(\S+)/) || [])[1];

async function session(name, cmd, user) {
  await until('prompt', prompt); await type(cmd + '\n');
  const s1 = await until(`${name}: first screen`, (s) => { if (/initialize terminal|Error:|not found/.test(s)) throw new Error(`${name}: did not start`); return /Uptime:/.test(s) && /F10 ?Quit/.test(s) && /\d+ +\S+ .*htop/.test(s); }, 30000);
  if (SHOW) console.log(s1);
  const rows = s1.split('\n').filter((l) => /^ *\d+ +\S+ +-?\d+ +-?\d+ /.test(l));
  if (rows.length < 2) throw new Error(`${name}: ${rows.length} process rows, expected htop and its shell`);
  if (!rows.some((l) => l.includes(user) && /htop/.test(l))) throw new Error(`${name}: htop is not listed as ${user}`);
  const s2 = await until(`${name}: redraw`, (s) => uptime(s) && uptime(s) !== uptime(s1), 10000);
  if (SHOW) console.log(s2);
  if (opt('--shot')) await page.screenshot({ path: opt('--shot') });
  await type('q');
  const s3 = await until(`${name}: prompt after q`, prompt, 10000);
  if (/F10 ?Quit/.test(s3)) throw new Error(`${name}: htop's screen is still there after q`);
  await type('echo "BA""CK" $((6*7)); stty -a | grep -o " echo "\n');
  const s4 = await until(`${name}: the prompt works`, (s) => /^BACK 42$/m.test(s) && prompt(s), 10000);
  if (!/^ ?echo ?$/m.test(s4)) throw new Error(`${name}: the terminal was left without echo`);
  if (/unimplemented syscall/.test(s4)) throw new Error(`${name}: unimplemented syscall:\n${s4}`);
  console.log(`ok   ${name}: ${rows.length} processes, uptime ${uptime(s1)} -> ${uptime(s2)}, q gives the prompt back`);
}

let code = 0;
try {
  // The package index comes late, so the fonts always arrive while the start message is being made:
  // the order in which programs were told the size from before the fonts.
  await page.route(/package-index\.json/, async (r) => { await new Promise((f) => setTimeout(f, 2500)); r.continue(); });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await until('boot', prompt); await type('apk add htop; id -u; sleep 300 &\n'); await until('apk', (s) => /^\d+$/m.test(s) && prompt(s), 90000);
  // Programs must be told the size the page draws, also when the fonts came after the first measure.
  await type('stty size\n'); await until('stty', (s) => /^\d+ \d+$/m.test(s) && prompt(s));
  const told = (await screen()).match(/^\d+ \d+$/m)[0], drawn = await page.evaluate(() => term.rows + ' ' + term.cols);
  if (told !== drawn) throw new Error(`terminal size: programs are told ${told}, the page draws ${drawn}`);
  await session('root', 'htop', 'root');
  await until('prompt', prompt); await type('adduser -D tux; id tux\n'); await until('adduser', (x) => /uid=1000\(tux\)/.test(x));
  await session('uid 1000', 'su tux -c htop', 'tux');
} catch (e) { code = 1; console.log('FAIL ' + e.message + '\n' + await screen().catch(() => '')); }
await browser.close(); if (server) server.close();
console.log(code ? 'FAIL' : 'PASS');
process.exit(code);
