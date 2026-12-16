// node run-node.mjs '<shell script>' [cpus] [timeout s]: boots Linux in Node with walios's busybox and runs the script.
import { rootfs } from './rootfs.mjs'; import { bootMachine, consoleDevice, entropyDevice } from './host/dist/index.js'; import { bootConsole } from './host/dist/plugin.js';
const [script, cpus = '2', tmo = '20'] = process.argv.slice(2), t0 = performance.now(); let out = '';
const w = (tag) => new WritableStream({ write(b) { const s = new TextDecoder().decode(b); if (tag === 'con') out += s; if (tag === 'con' || process.env.DMESG) process.stdout.write(s); } });
const m = await bootMachine({ cpus: +cpus, args: ['rdinit=/init', ...(process.env.DMESG ? [] : ['quiet'])], initcpio: rootfs(script), plugins: [bootConsole(w('boot')), consoleDevice(null, w('con')), entropyDevice()] });
const t = setTimeout(() => { console.log('\n[timeout]'); process.exit(2); }, +tmo * 1000);
try { await m.closed; } catch (e) { console.log('[machine]', e.message); } clearTimeout(t);
console.log('[' + Math.round(performance.now() - t0) + ' ms, ' + (/__DONE__/.test(out) ? 'script finished' : 'script did NOT finish') + ']'); process.exit(0);
