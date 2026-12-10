// Each script in a fresh powershell.exe (as the desktop shell tool does), hidden, timed from outside.
import cp from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path';
const dir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
const work = path.join(dir, 'pswork'); fs.mkdirSync(work, { recursive: true });
const reps = +process.env.REPEAT || 1;
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.ps1')).sort()) for (let i = 0; i < reps; i++) {
  if (i && /t2|t8/.test(f)) continue;
  const t0 = performance.now();
  const r = cp.spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, f)], { cwd: work, windowsHide: true, encoding: 'utf8' });
  console.log(f.padEnd(16), String(Math.round(performance.now() - t0)).padStart(6), 'ms  ', (r.stdout || r.stderr).trim().slice(0, 60));
}
