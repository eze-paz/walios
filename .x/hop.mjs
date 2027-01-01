// what one region-to-region jump costs in V8, by where 4 registers travel. 256 functions in 8 modules; each
// adds to 4 registers, looks the next function up in a list and tail-calls it.
import wabtInit from 'wabt'; const wabt = await wabtInit();
const NF = 256, NM = 8, R = [0, 1, 2, 3], mem = new WebAssembly.Memory({ initial: 32, maximum: 32, shared: true });
const feat = { threads: true, tail_call: true, mutable_globals: true };
const mod = (src) => new WebAssembly.Module(wabt.parseWat('x.wat', src, feat).toBinary({}).buffer);
// mem: 0..31 registers, 64 steps left, 68 position, list of slots at 1024 (4096 entries)
const next = `(i32.store (i32.const 68) (local.tee $p (i32.and (i32.add (i32.load (i32.const 68)) (i32.const 4)) (i32.const 16380))))
 (i32.store (i32.const 64) (local.tee $n (i32.sub (i32.load (i32.const 64)) (i32.const 1))))`;
const slot = '(i32.load offset=1024 (local.get $p))';
const K = {
  memory: { par: '', get: (r) => `(i64.load (i32.const ${r * 8}))`, set: (r, v) => `(i64.store (i32.const ${r * 8}) ${v})`, j: true },
  'memory, table': { par: '', get: (r) => `(i64.load (i32.const ${r * 8}))`, set: (r, v) => `(i64.store (i32.const ${r * 8}) ${v})` },
  'globals, table': { par: '', glob: true, get: (r) => `(global.get $g${r})`, set: (r, v) => `(global.set $g${r} ${v})` },
  'parameters, table': { par: R.map((r) => `(param $r${r} i64)`).join(' '), get: (r) => `(local.get $r${r})`, set: (r, v) => `(local.set $r${r} ${v})`, args: R.map((r) => `(local.get $r${r})`).join(' ') },
  'nothing carried, table': { par: '', get: () => '', set: () => '' },
};
const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
for (const [name, k] of Object.entries(K)) {
  const table = new WebAssembly.Table({ initial: NF, element: 'anyfunc' }), g = R.map(() => new WebAssembly.Global({ value: 'i64', mutable: true }, 1n));
  const imp = { e: { m: mem, t: table, ...Object.fromEntries(g.map((x, i) => ['g' + i, x])) } };
  const im = `(import "e" "m" (memory 32 32 shared)) (import "e" "t" (table 0 funcref))`, gi = k.glob ? R.map((r) => `(import "e" "g${r}" (global $g${r} (mut i64)))`).join(' ') : '';
  const ty = `(type $f (func (param i32) ${k.par.replace(/\$r\d /g, '')}))`;
  if (k.j) imp.e.j = new WebAssembly.Instance(mod(`(module ${ty} (import "e" "t" (table 0 funcref)) (func (export "j") (param i32 i32) (return_call_indirect (type $f) (local.get 0) (local.get 1))))`), imp).exports.j;
  for (let m = 0; m < NM; m++) {
    let s = `(module ${ty} ${im} ${gi} ${k.j ? '(import "e" "j" (func $j (param i32 i32)))' : ''}`;
    for (let f = 0; f < NF / NM; f++) s += `(func (export "${f}") (param $m i32) ${k.par} (local $p i32) (local $n i32)
      ${R.map((r) => k.set(r, k.get(r) && `(i64.add ${k.get(r)} (i64.const ${m * 99 + f * 7 + r}))`)).join('\n')} ${next}
      (if (local.get $n) (then ${k.j ? `(return_call $j (local.get $m) ${slot})` : `(return_call_indirect (type $f) (local.get $m) ${k.args || ''} ${slot})`})))`;
    const x = new WebAssembly.Instance(mod(s + ')'), imp).exports;
    for (let f = 0; f < NF / NM; f++) table.set(m * (NF / NM) + f, x[f]);
  }
  const go = new WebAssembly.Instance(mod(`(module ${ty} ${im} (func (export "go") (call_indirect (type $f) (i32.const 0) ${k.par ? '(i64.const 1) '.repeat(4) : ''} (i32.const 0))))`), imp).exports.go;
  const I = new Int32Array(mem.buffer), N = 2e6, out = [];
  for (const [o, f] of [['one', () => 0], ['round', (i) => i % NF], ['random', () => Math.random() * NF | 0]]) {
    for (let i = 0; i < 4096; i++) I[256 + i] = f(i);
    const t = []; for (let i = 0; i < 25; i++) { I[16] = N; I[17] = 0; const a = performance.now(); go(); t.push((performance.now() - a) * 1e6 / N); }
    out.push(`${o} ${med(t.slice(10)).toFixed(2)}`);
  }
  console.log('out hop ns', name.padEnd(24), out.join('  '));
}
