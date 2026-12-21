// HOOK=./t-mem-fs.mjs: storage devices (fs-hook.mjs) and the memory of the browser's processes (t-tabmem.mjs) in one hook.
import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
const mac = process.platform === 'darwin', NAMES = /webkit|webcontent|playwright|minibrowser|firefox|plugin-container|chrom|gpu|networking/i;
const list = () => (mac ? execFileSync('ps', ['-axo', 'pid=,rss=,comm=']).toString().trim().split('\n').map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)/); return { id: +m[1], ram: m[2] * 1024, name: m[3] }; })
  : JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | select ProcessId,Name,PrivatePageCount,WorkingSetSize | ConvertTo-Json -Compress']).toString()).map((p) => ({ id: p.ProcessId, name: p.Name, own: +p.PrivatePageCount, ram: +p.WorkingSetSize }))).filter((p) => NAMES.test(p.name));
const print = (id) => { try { const m = execFileSync('footprint', ['-p', String(id)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().match(/Footprint: ([\d.]+) (\w)B/); return m[1] * { K: 1024, M: 1048576, G: 2 ** 30 }[m[2]]; } catch { return 0; } };
let old, pg; const used = () => { const l = list().filter((p) => !old.has(p.id)); if (mac) for (const p of l) p.own = print(p.id); const r = [l.reduce((s, p) => s + p.own, 0), l.reduce((s, p) => s + p.ram, 0)].map((x) => Math.round(x / 1048576));
  if (process.env.DETAIL) r.push('|', l.filter((p) => p.own > 20 * 1048576).sort((a, b) => b.own - a.own).map((p) => p.name.split('/').pop().slice(0, 24) + ':' + Math.round(p.own / 1048576)).join(' ')); return r; };
const text = `window.term ? (() => { const b = term.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i).translateToString(true)); return o.join('\\n'); })() : (window.__out || '')`;
const memPage = `{ const M = WebAssembly.Memory, W = Worker; window.__mems = []; window.__workers = 0;
  WebAssembly.Memory = function (d) { const m = new M(d); window.__mems.push(m); return m; }; WebAssembly.Memory.prototype = M.prototype;
  window.Worker = function (...a) { window.__workers++; return new W(...a); }; window.Worker.prototype = W.prototype;
  window.__memInfo = () => 'mems=' + window.__mems.map((m) => Math.round(m.buffer.byteLength / 1048576)).join('+') + ' workers=' + window.__workers; }`;
async function watch() { const done = new Set(); const t0 = Date.now(); console.log(`MEM start ${used().join(' ')}`);
  for (;;) { await new Promise((r) => setTimeout(r, 500)); let s; try { s = await pg.evaluate(text); } catch { return; }
    for (const m of s.matchAll(/^@MEM (\S+)/gm)) if (!done.has(m[1])) { done.add(m[1]); await new Promise((r) => setTimeout(r, 2500)); const st = await pg.evaluate(() => window.__stats?.()).catch(() => ''), mi = await pg.evaluate(() => window.__memInfo?.()).catch(() => ''); console.log(`MEM ${m[1]} ${used().join(' ')}  (${((Date.now() - t0) / 1000).toFixed(1)} s)${st ? ' touched=' + st.match(/touched=(\d+)/)[1] : ''} ${mi || ''}`); } } }
const fsh = await import('./fs-hook.mjs');
export const init = fsh.init, files = fsh.files, serve = fsh.serve, after = fsh.after;
export const page = fsh.page + '\n' + memPage;
export async function launch(kind) {
  old = new Set(list().map((p) => p.id));
  const b = await fsh.launch(kind);
  const nb = b.newPage.bind(b); b.newPage = async () => { pg = await nb(); watch(); return pg; }; return b; }
