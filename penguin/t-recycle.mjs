// HOOK=./t-recycle.mjs: drives the machine-recycler verification.
// t-tabmem's launch() provides the browser and the @MEM watch loop;
// after() waits for the recycle, prints the footprint drop, boots machine 2.
import { execFileSync } from 'node:child_process';
export { launch, page } from './t-tabmem.mjs';
const mac = process.platform === 'darwin';
const NAMES = /webkit|webcontent|playwright|minibrowser|firefox|plugin-container|chrom|gpu|networking/i;
const list = () => (mac ? execFileSync('ps', ['-axo', 'pid=,rss=,comm=']).toString().trim().split('\n').map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)/); return { id: +m[1], ram: m[2] * 1024, name: m[3] }; })
  : JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | select ProcessId,Name,PrivatePageCount,WorkingSetSize | ConvertTo-Json -Compress']).toString()).map((p) => ({ id: p.ProcessId, name: p.Name, own: +p.PrivatePageCount, ram: +p.WorkingSetSize }))).filter((p) => NAMES.test(p.name));
const print = (id) => { try { const m = execFileSync('footprint', ['-p', String(id)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().match(/Footprint: ([\d.]+) (\w)B/); return m[1] * { K: 1024, M: 1048576, G: 2 ** 30 }[m[2]]; } catch { return 0; } };
let oldPids = new Set(list().map((p) => p.id));
const used = () => { const l = list().filter((p) => !oldPids.has(p.id)); if (mac) for (const p of l) p.own = print(p.id); return [l.reduce((s, p) => s + p.own, 0), l.reduce((s, p) => s + p.ram, 0)].map((x) => Math.round(x / 1048576)); };
export async function after({ pg, TMO }) {
  const t0 = Date.now();
  for (;;) { if (await pg.evaluate(() => window.__recycled).catch(() => false)) break; if (Date.now() - t0 > TMO * 1000) return console.log('[recycle] TIMEOUT waiting'); await new Promise((r) => setTimeout(r, 500)); }
  await new Promise((r) => setTimeout(r, 2500));
  console.log('MEM after-recycle ' + used().join(' '));
  console.log('alive-after-recycle ' + await pg.evaluate(() => window.__alive.size).catch(() => '?'));
  await pg.evaluate(() => window.__boot2());
  const t1 = Date.now();
  for (;;) { if (await pg.evaluate(() => window.__done2).catch(() => false)) break; if (Date.now() - t1 > TMO * 1000) return console.log('[boot2] TIMEOUT waiting'); await new Promise((r) => setTimeout(r, 500)); }
  await new Promise((r) => setTimeout(r, 2500));
  console.log('MEM after-reboot ' + used().join(' '));
  const out = await pg.evaluate(() => window.__out);
  console.log(out.includes('STATE-ROUNDTRIP-OK') ? 'STATE-ROUNDTRIP-OK' : 'STATE-LOST');
  if (!out.includes('STATE-ROUNDTRIP-OK')) console.log('[out-tail] ' + out.slice(-600).replace(/\n/g, ' | '));
  console.log('RECYCLE-TEST-DONE');
}
