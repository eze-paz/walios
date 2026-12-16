// node run-node.mjs '<shell script>' [cpus] [timeout s]: boots Linux in Node with walios's busybox and runs the script.
import { rootfs } from './rootfs.mjs'; import { bootMachine, consoleDevice, entropyDevice } from './host/dist/index.js'; import { bootConsole } from './host/dist/plugin.js';
import fs from 'node:fs'; import { untar } from './tar.mjs';
const py = process.env.PY ? [{ path: 'py', dir: true }, ...untar('bin/pylib.tar.gz', 'py/'), { path: 'usr/bin/python3', data: fs.readFileSync('bin/python.wasm') }, { path: 'root/t.py', data: fs.readFileSync('t-py.py') }, { path: 'root/bench.py', data: fs.readFileSync('../walios-layout/tests/bench/python/bench.py') }] : [];
const [script, cpus = '2', tmo = '20'] = process.argv.slice(2), t0 = performance.now(); let out = '';
const w = (tag) => new WritableStream({ write(b) { const s = new TextDecoder().decode(b); if (tag === 'con') out += s; if (tag === 'con' || process.env.DMESG) process.stdout.write(s); } });
const m = await bootMachine({ cpus: +cpus, args: ['rdinit=/init', ...(process.env.DMESG ? [] : ['quiet'])], initcpio: rootfs((process.env.PY ? 'export PYTHONHOME=/py PYTHONPATH=/py/Lib PYTHONDONTWRITEBYTECODE=1\n' : '') + script, py), plugins: [bootConsole(w('boot')), consoleDevice(null, w('con')), entropyDevice()] });
const t = setTimeout(() => { console.log('\n[timeout]'); process.exit(2); }, +tmo * 1000);
try { await m.closed; } catch (e) { console.log('[machine]', e.message); } clearTimeout(t);
console.log('[' + Math.round(performance.now() - t0) + ' ms, ' + (/__DONE__/.test(out) ? 'script finished' : 'script did NOT finish') + ']'); process.exit(0);
