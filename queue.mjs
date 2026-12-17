// One queue for every test run of every worktree on this PC: run-node.mjs and run-chrome.mjs import it first.
// Normal runs: two at a time, one when less than 4 GB of memory is free. TIMING=1: alone, for measurements.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), common = path.resolve(here, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: here }).toString().trim()), dir = path.join(common, 'penguin-queue');
fs.mkdirSync(dir, { recursive: true });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// tickets: <time>-<pid>-<t|n>; the oldest goes first, so nobody is overtaken for ever
const list = () => fs.readdirSync(dir).filter((f) => { const pid = +f.split('-')[1]; if (alive(pid)) return true; try { fs.rmSync(path.join(dir, f), { force: true }); } catch {} return false; }).sort();
const me = String(Date.now()).padStart(15, '0') + '-' + process.pid + '-' + (process.env.TIMING ? 't' : 'n'), t0 = Date.now(); let said = false;
fs.writeFileSync(path.join(dir, me), here); process.on('exit', () => fs.rmSync(path.join(dir, me), { force: true }));
for (;;) { const l = list(), i = l.indexOf(me); if (i < 0) { fs.writeFileSync(path.join(dir, me), here); continue; }   // somebody removed our ticket: without it we would wait for ever
  const before = l.slice(0, i), slots = os.freemem() > 4 * 2 ** 30 ? 2 : 1;
  if (i === 0 || (!process.env.TIMING && before.length < slots && !before.some((f) => f.endsWith('-t')))) break;
  if (!said) { said = true; console.log('[queue] waiting for ' + before.length + ' other run(s)'); } await new Promise((r) => setTimeout(r, 500)); }
if (said) console.log('[queue] started after ' + Math.round((Date.now() - t0) / 1000) + ' s');
