// Drive node-suite/index.html (node's test suite inside walios) in headless Chromium; print NT| lines.
// Usage: node drive-nt.mjs [max-seconds]     (SH=<script> picks another runner)
// The page comes from this repo's kernel/walios-node-poc/serve.mjs (/walios/ = kernel/).
import { spawn, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(execSync('npm root -g').toString().trim() + '/playwright');
const MAX = Number(process.argv[2] || 280), PORT = 8799;
const server = spawn(process.execPath, [join(fileURLToPath(new URL('..', import.meta.url)), 'serve.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
process.on('exit', () => { try { server.kill(); } catch (_) {} });
await new Promise((r) => setTimeout(r, 1200));
const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext()).newPage();
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(`http://localhost:${PORT}/walios-node-poc/node-suite/` + (process.env.SH ? '?sh=' + process.env.SH : ''), { waitUntil: 'domcontentloaded' });
const t0 = Date.now(); let txt = '';
// Lines are printed as they appear (a wedged page must not hide everything), and each read of
// the page is bounded: page.evaluate on a hung page never returns.
const NL = String.fromCharCode(10);
let printed = 0;
const flush = () => {
  const lines = txt.split(NL).filter((l) => /^NT/.test(l));
  for (; printed < lines.length; printed++) console.log(lines[printed]);
};
const read = () => Promise.race([page.evaluate(() => window.__text()), new Promise((r) => setTimeout(() => r(null), 10000))]);
while (Date.now() - t0 < MAX * 1000) {
  await new Promise((r) => setTimeout(r, 3000));
  const t = await read();
  if (t === null) { console.log('NT-HUNG page did not answer'); break; }
  txt = t; flush();
  if (/NT-END|NT-FATAL|\[process exited/.test(txt)) break;
}
if (!/NT-END/.test(txt)) console.log('NT-TIMEOUT after ' + MAX + 's; tail:' + NL + txt.slice(-1500));
if (errs.length) console.log('PAGEERRORS ' + errs.join(' | '));
setTimeout(() => process.exit(0), 5000);
await browser.close(); process.exit(0);
