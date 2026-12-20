// The interrupt bell (irq-bell.js) in host/: bootMachine({ pool }) starts it once Linux's workers exist and stops it when the machine ends.
// Without a pool (separate memories) nothing changes. globalThis.PENGUIN_NOBELL = true before boot leaves it off (to measure without it).
import fs from 'node:fs';
{
  fs.copyFileSync('irq-bell.js', 'host/dist/irq-bell.js');
  let s = fs.readFileSync('host/dist/index.js', 'utf8'); const sub = (a, b) => { if (s.split(a).length !== 2) throw new Error('anchor (index.js, ' + (s.split(a).length - 1) + '): ' + a); s = s.replace(a, () => b); };
  sub('import { createFleet } from "./fast.js";', 'import { createFleet } from "./fast.js";\nimport { irqAddrs, startBell } from "./irq-bell.js";');
  sub('    return {\n        vmlinux,\n        memory: memory.type,', '    return {\n        vmlinux,\n        irq: irqAddrs(bytes),\n        memory: memory.type,');
  sub('    const finish = () => {', '    let bell = null;\n    const finish = () => {');
  sub('closed = true; stop_fleet();', 'closed = true; stop_fleet(); bell?.stop();');
  sub('        fleet = createFleet(', '        if (options.pool) bell = startBell({ pool: options.pool, memory: wasm_memory, irq: (await load_resources()).irq, cpus: options.cpus || 1 });\n        fleet = createFleet(');
  fs.writeFileSync('host/dist/index.js', s);
}
