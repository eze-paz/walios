// HOOK=./t-tabmem.mjs node -r ./pw-159.cjs run-chrome.mjs linux|walios "$(cat t-tabmem.sh)" 4: memory of the browser's processes while the script runs.
// The script prints "@MEM <label>"; 2.5 s later the memory of every process the browser started is added up (Mac: footprint, the number the system
// counts against a process; elsewhere private bytes) and printed as "MEM <label> <MB own> <MB in RAM>". Works for both kernels, all three browsers.
import { execFileSync } from 'node:child_process'; import fs from 'node:fs';
const mac = process.platform === 'darwin', NAMES = /webkit|webcontent|playwright|minibrowser|firefox|plugin-container|chrom|gpu|networking/i;
const list = () => (mac ? execFileSync('ps', ['-axo', 'pid=,rss=,comm=']).toString().trim().split('\n').map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)/); return { id: +m[1], ram: m[2] * 1024, name: m[3] }; })
  : JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | select ProcessId,Name,PrivatePageCount,WorkingSetSize | ConvertTo-Json -Compress']).toString()).map((p) => ({ id: p.ProcessId, name: p.Name, own: +p.PrivatePageCount, ram: +p.WorkingSetSize }))).filter((p) => NAMES.test(p.name));
const print = (id) => { try { const m = execFileSync('footprint', ['-p', String(id)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().match(/Footprint: ([\d.]+) (\w)B/); return m[1] * { K: 1024, M: 1048576, G: 2 ** 30 }[m[2]]; } catch { return 0; } };
let old, pg; const used = () => { const l = list().filter((p) => !old.has(p.id)); if (mac) for (const p of l) p.own = print(p.id); return [l.reduce((s, p) => s + p.own, 0), l.reduce((s, p) => s + p.ram, 0)].map((x) => Math.round(x / 1048576)); };
const text = `window.term ? (() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\\n'); })() : (window.__out || '')`;
export async function launch(kind) {
  old = new Set(list().map((p) => p.id));
  const b = process.env.BROWSER === 'webkit' && mac ? await kind.launchPersistentContext(fs.mkdtempSync('/tmp/penguin-webkit-'), { headless: true }) : await kind.launch({ headless: true });
  const nb = b.newPage.bind(b); b.newPage = async () => { pg = await nb(); watch(); return pg; }; return b; }
async function watch() { const done = new Set(); const t0 = Date.now(); console.log(`MEM start ${used().join(' ')}`);
  for (;;) { await new Promise((r) => setTimeout(r, 500)); let s; try { s = await pg.evaluate(text); } catch { return; }
    for (const m of s.matchAll(/^@MEM (\S+)/gm)) if (!done.has(m[1])) { done.add(m[1]); await new Promise((r) => setTimeout(r, 2500)); console.log(`MEM ${m[1]} ${used().join(' ')}  (${((Date.now() - t0) / 1000).toFixed(1)} s)`); } } }
