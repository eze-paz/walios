// node fewer-locals.mjs in.wasm out.wasm: see fewer-locals.js
import fs from 'node:fs'; import vm from 'node:vm';
export const fewerLocals = vm.runInThisContext('(() => {' + fs.readFileSync(new URL('./fewer-locals.js', import.meta.url), 'utf8').replace('export function', 'function') + '\nreturn fewerLocals; })()');
if (/fewer-locals\.mjs$/.test(process.argv[1] || '') && process.argv[3]) { const a = fs.readFileSync(process.argv[2]), t = performance.now(), b = fewerLocals(a), s = b.stats; new WebAssembly.Module(b); fs.writeFileSync(process.argv[3], b);
  console.log(`${process.argv[2]}: ${a.length} -> ${b.length} bytes, ${s.functions} functions changed, ${s.before} -> ${s.after} locals, most in one ${s.most[0]} -> ${s.most[1]}, ${Math.round(performance.now() - t)} ms, valid`); }
