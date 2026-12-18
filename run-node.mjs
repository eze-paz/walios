// node run-node.mjs '<shell script>' [cpus] [timeout s]: boots Linux in Node with walios's busybox and runs the script.
import './queue.mjs';
import { rootfs } from './rootfs.mjs'; import { bootMachine, consoleDevice, entropyDevice } from './host/dist/index.js'; import { bootConsole } from './host/dist/plugin.js';
import fs from 'node:fs'; import { untar } from './tar.mjs'; import { WALIOS } from './walios-dir.mjs'; import { convertModules } from './to-block.mjs';
const blkSo = (l) => (process.env.BLOCKS && !process.env.RAWSO ? convertModules(l) : l);
const py = process.env.PY ? [{ path: 'py', dir: true }, ...untar('bin/pylib.tar.gz', 'py/'), { path: 'site-packages', dir: true }, ...(process.env.PKGS || '').split(',').filter(Boolean).flatMap((p) => blkSo(untar('bin/' + p + '.tar.gz', 'site-packages/'))).filter((e) => !/\/(tests|__pycache__)(\/|$)|\.pyi$/.test(e.path)).map((e) => ({ ...e, path: e.path.replace('/./', '/') })).filter((e) => !/\/\.?$/.test(e.path) && new RegExp(process.env.ONLY || '.').test(e.path)), { path: 'usr/bin/python3', data: fs.readFileSync(process.env.BLOCKS ? 'bin/python.blk.wasm' : (process.env.PYBIN || 'bin/python_cxx.wasm')) }, { path: 'root/t.py', data: fs.readFileSync('t-py.py') }, { path: 'root/mods.py', data: fs.readFileSync('t-mods.py') }, { path: 'root/bench.py', data: fs.readFileSync(WALIOS + '/tests/bench/python/bench.py') }] : [];
const NET = process.env.NET && await (await import('./net-hook.mjs')).netHook(), net = NET && await (await import('./host/dist/net-host.js')).createNetwork(NET.cfg);
const [script, cpus = '2', tmo = '20'] = process.argv.slice(2), t0 = performance.now(); let out = '';
const w = (tag) => new WritableStream({ write(b) { const s = new TextDecoder().decode(b); if (tag === 'con') out += s; if (tag === 'con' || process.env.DMESG) process.stdout.write(s); } });
import { createPool, STATS } from './host/dist/pool.js'; import { Worker } from 'node:worker_threads';
const pool = process.env.BLOCKS ? createPool(+process.env.BLOCKS * 16) : undefined; let sw;
if (pool) { sw = new Worker(new URL('./host/dist/swap-worker.js', import.meta.url)); sw.on('error', (e) => console.log('[swap worker]', e)); sw.postMessage(pool); await new Promise((r) => sw.once('message', r)); }
const stats = () => { if (pool) { const c = new Int32Array(pool.ctl); console.log('[pool] ' + Object.entries(STATS).map(([k, i]) => k + '=' + c[i]).join(' ')); } };
const m = await bootMachine({ pool, cpus: +cpus, args: [...(net?.args || []), 'rdinit=/init', ...(process.env.DMESG ? [] : ['quiet'])], initcpio: rootfs((process.env.PY ? 'export PYTHONHOME=/py PYTHONPATH=/site-packages/_shims:/py/Lib:/site-packages PYTHONDONTWRITEBYTECODE=1\n' : '') + script, [...py, ...(NET?.files || [])]), plugins: [bootConsole(w('boot')), consoleDevice(null, w('con')), entropyDevice(), ...(net ? [net.device] : [])] });
const np = NET?.page ? new (async () => {}).constructor('net', 'machine', NET.page)(net, m).then((r) => console.log('[page] ' + r), (e) => console.log('[page] FAIL ' + e.stack)) : null;
const t = setTimeout(() => { console.log('\n[timeout]'); stats(); process.exit(2); }, +tmo * 1000);
try { await m.closed; } catch (e) { console.log('[machine]', e.message); } if (np) await np; clearTimeout(t); if (NET) { console.log(NET.report()); NET.close(); }
stats(); console.log('[' + Math.round(performance.now() - t0) + ' ms, ' + (/__DONE__/.test(out) ? 'script finished' : 'script did NOT finish') + ']'); process.exit(0);
