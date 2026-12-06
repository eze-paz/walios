// profsum.js <file.cpuprofile> [n]: top functions by self time from a V8 CPU profile
// (node --cpu-prof), so a blink.wasm run shows which Blink functions the time goes to.
// blink.wasm keeps its function names (build.sh wasm-opt -g).
'use strict';
const p = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
const n = +(process.argv[3] || 50);
const dt = p.timeDeltas.reduce((a, b) => a + b, 0) / 1e6 / Math.max(1, p.samples.length);
const self = new Map(); let total = 0;
for (const node of p.nodes) {
  const f = node.callFrame; const key = (f.functionName || '(anon)') + (f.url && !f.url.startsWith('wasm') ? ' ' + f.url.split('/').pop() : '');
  const h = node.hitCount || 0; total += h; self.set(key, (self.get(key) || 0) + h);
}
console.log(`samples ${total}, ${(total * dt).toFixed(1)} s sampled`);
for (const [k, h] of [...self].sort((a, b) => b[1] - a[1]).slice(0, n))
  console.log(`${(h * dt).toFixed(2).padStart(9)} s  ${k}`);
