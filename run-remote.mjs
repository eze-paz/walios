// The Mac's side of remote.mjs: makes a copy of the synced folder for this run (instant on APFS), runs the test in it and removes it.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn, execFileSync } from 'node:child_process';
const f = process.argv[2], job = JSON.parse(fs.readFileSync(f, 'utf8')), P = os.homedir() + '/penguin', id = f.slice(5, -5), dir = P + '/runs/' + id; fs.rmSync(f);
for (const g of job.gone) fs.rmSync(g, { force: true });
fs.mkdirSync(P + '/runs', { recursive: true }); execFileSync('cp', ['-cR', '.', dir]); fs.mkdirSync(P + '/blk', { recursive: true }); fs.rmSync(dir + '/bin/blk', { recursive: true, force: true }); fs.symlinkSync(P + '/blk', dir + '/bin/blk');
console.log('[mac] synced');
// macOS's WebKit only starts while somebody is logged in on the screen; 77 tells the PC to run it itself
if (job.env.BROWSER === 'webkit' && execFileSync('stat', ['-f', '%Su', '/dev/console']).toString().trim() === 'root') { fs.rmSync(dir, { recursive: true, force: true }); process.exit(77); }
const c = spawn(process.execPath, [...job.exec, job.script, ...job.args], { cwd: dir, env: { ...process.env, ...job.env, WALIOS: P + '/walios-layout', PATH: path.dirname(process.execPath) + ':' + process.env.PATH }, stdio: ['ignore', 'inherit', 'inherit'], detached: true });
const stop = () => { try { process.kill(-c.pid, 'SIGTERM'); } catch { /* gone */ } setTimeout(() => { try { process.kill(-c.pid, 'SIGKILL'); } catch { /* gone */ } }, 2000); };
process.stdin.on('end', stop).on('error', stop).resume(); for (const s of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.on(s, stop);   // the PC went away: end the run
c.on('exit', (code) => { const want = [...(job.env.PULL || '').split(','), job.env.TRACE || ''].filter((x) => /\./.test(x)).map((x) => path.basename(x)); for (const w of want) if (fs.existsSync(dir + '/' + w)) { fs.mkdirSync(P + '/out/' + id, { recursive: true }); fs.copyFileSync(dir + '/' + w, P + '/out/' + id + '/' + w); }
  try { process.kill(-c.pid, 'SIGKILL'); } catch { /* nothing left */ } fs.rmSync(dir, { recursive: true, force: true }); process.exit(code ?? 1); });
