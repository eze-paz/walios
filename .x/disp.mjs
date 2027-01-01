import fs from 'fs';
const mod = new WebAssembly.Module(fs.readFileSync('disp.wasm'));
// 0 today's shape; 1 sentinel, no pairs; 2 sentinel + pairs; 3 tail calls; 4 tail calls + pairs
for (const [nb, z] of [[200, 0], [2000, 1], [12000, 1]]) { const out = [];
  const V = { switch: [0, -1], sentinel: [1, 0], pairs: [1, 1], tail: [2, 0], 'tail+pairs': [2, 1] }, best = {}, sum = {};
  for (const k in V) { const X = new WebAssembly.Instance(mod, { e: { miss: () => 0n } }).exports; X.setup(nb, z); if (V[k][1] >= 0) X.fuse(V[k][1], nb); const ins = X.insns(1 << 21);
    V[k].go = () => { const t = performance.now(); const h = X.run(V[k][0], 1 << 21); return [(performance.now() - t) * 1e6 / ins, h]; }; }
  for (let r = 0; r < 8; r++) for (const k in V) { const [ns, h] = V[k].go(); if (r > 2) best[k] = Math.min(best[k] ?? 1e9, ns); if (!r) sum[k] = h; }
  console.log('disp blocks', nb, 'ns per x86 instruction', Object.keys(V).map((k) => k + ' ' + best[k].toFixed(2)).join(', '), new Set(Object.values(sum)).size === 1 ? 'same answers' : 'ANSWERS DIFFER ' + JSON.stringify(sum)); }
