// One queue for every test run of every worktree on this PC: run-node.mjs and run-chrome.mjs import it first.
// On this PC a run goes to the Mac mini (remote.mjs), and waits in the Mac's queue: four at a time. With HERE=1 it runs on this PC:
// two at a time, one when less than 4 GB of memory is free. TIMING=1: alone, for measurements.
// Shared memory is the only design (owner, 2026-12-17): every run gets BLOCKS=4095 unless it asks for another size; empty or unset is not 'separate' any more.
if (!+process.env.BLOCKS) process.env.BLOCKS = '4095';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
if (process.platform === 'win32' && !process.env.HERE) { const { runRemote } = await import('./remote.mjs'); const code = await runRemote(); if (code !== 77) process.exit(code); console.log('[mac] nobody is logged in on its screen, so WebKit runs on this PC'); }
const mac = process.platform === 'darwin';
const here = path.dirname(fileURLToPath(import.meta.url)), dir = mac ? os.homedir() + '/penguin/queue' : path.join(path.resolve(here, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: here }).toString().trim()), 'penguin-queue');
fs.mkdirSync(dir, { recursive: true });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// tickets: <time>-<pid>-<t|n>; the oldest goes first, so nobody is overtaken for ever
const list = () => fs.readdirSync(dir).filter((f) => { const pid = +f.split('-')[1]; if (alive(pid)) return true; try { fs.rmSync(path.join(dir, f), { force: true }); } catch {} return false; }).sort();
const me = String(Date.now()).padStart(15, '0') + '-' + process.pid + '-' + (process.env.TIMING ? 't' : 'n'), t0 = Date.now(); let said = false, first, since = Date.now();
fs.writeFileSync(path.join(dir, me), here); process.on('exit', () => fs.rmSync(path.join(dir, me), { force: true }));
for (;;) { const l = list(), i = l.indexOf(me); if (i < 0) { fs.writeFileSync(path.join(dir, me), here); continue; }   // somebody removed our ticket: without it we would wait for ever
  const before = l.slice(0, i), slots = mac ? 4 : os.freemem() > 4 * 2 ** 30 ? 2 : 1;
  // a run that is first for 7 minutes hangs, in a worktree whose queue.mjs has no time limit yet: take its place away
  if (l[0] !== first) { first = l[0]; since = Date.now(); } else if (i > 0 && Date.now() - since > +(process.env.STALE || 420) * 1000) { console.log('[queue] gave up on a hung run: ' + first); try { fs.rmSync(path.join(dir, first), { force: true }); } catch {} continue; }
  if (i === 0 || (!process.env.TIMING && before.length < slots && !before.some((f) => f.endsWith('-t')))) break;
  if (!said) { said = true; console.log('[queue] waiting for ' + before.length + ' other run(s)'); } await new Promise((r) => setTimeout(r, 500)); }
if (said) console.log('[queue] started after ' + Math.round((Date.now() - t0) / 1000) + ' s');
// A run whose main thread hangs (a test that blocks it) would hold its place for ever: this thread ends it after 60 s without a sign of life,
// and any run after MAXRUN seconds (240) counted from its start, for example when a browser hangs.
const { Worker } = await import('node:worker_threads'), beat = new Int32Array(new SharedArrayBuffer(4)); setInterval(() => Atomics.add(beat, 0, 1), 1000).unref();
const dog = new Worker(`const { workerData: b } = require('worker_threads'); let last = 0, n = 0; const t0 = Date.now(), end = (why) => { require('fs').writeSync(1, '\\n[queue] this run ' + why + ' and was ended\\n'); process.kill(process.pid, 'SIGKILL'); }; setInterval(() => { if (Date.now() - t0 > ${+(process.env.MAXRUN || 240)}000) end('took longer than ${+(process.env.MAXRUN || 240)} s'); const v = Atomics.load(b, 0); n = v === last ? n + 1 : 0; last = v; if (n >= 12) end('hung for 60 s'); }, 5000);`, { eval: true, workerData: beat }); dog.unref();
