// node t-locals.mjs [programs] [seed]: makes random functions that read and write a few locals between jumps, loops and exceptions, and compares
// what they do before and after fewer-locals.js.
import { fewerLocals } from './fewer-locals.mjs';
const N = +(process.argv[2] || 3000); let seed = +(process.argv[3] || 1); const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const U = (n) => { const r = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; r.push(b); } while (n); return r; }, S = (id, b) => [id, ...U(b.length), ...b], s = (t) => [t.length, ...Buffer.from(t)];
const NP = 2, NL = 14, total = NP + NL, isI = (x) => x < NP || x % 4 !== 3; // every fourth local is an i64
const LOG = [0x10, 0], RND = [0x10, 1], THROW = [0x10, 2];
function body(modern) { const get = (x) => [0x20, ...U(x), ...(isI(x) ? [] : [0xa7])], put = (x, v, op = 0x21) => [...v, ...(isI(x) ? [] : [0xac]), op, ...U(x)], val = () => (rnd(3) ? [...get(rnd(total)), 0x41, rnd(60), 0x6a] : [0x41, rnd(60)]);
  const some = (d, labels) => { const o = []; for (let i = 1 + rnd(5); i > 0; i--) o.push(...stmt(d, labels)); return o; };
  const stmt = (d, labels) => { const k = rnd(d > 0 ? 17 : 9), target = () => rnd(labels.length);   // labels: innermost last; true = a loop
    if (k < 3) return put(rnd(total), val()); if (k < 6) return [...get(rnd(total)), ...LOG]; if (k === 6) { const x = rnd(total); return [...put(x, val(), 0x22), 0x1a]; }
    if (k === 7) return THROW; if (k === 8) { const t = target(); return [...RND, ...(labels[labels.length - 1 - t] ? [] : [0x45]), 0x0d, t]; }
    if (k === 9) return [...RND, 0x04, 0x40, ...some(d - 1, [...labels, false]), 0x0b]; if (k === 10) return [...RND, 0x04, 0x40, ...some(d - 1, [...labels, false]), 0x05, ...some(d - 1, [...labels, false]), 0x0b];
    if (k === 11) return [0x02, 0x40, ...some(d - 1, [...labels, false]), 0x0b]; if (k === 12) return [0x03, 0x40, ...some(d - 1, [...labels, true]), ...RND, 0x0d, 0, 0x0b];
    if (k === 13) { const f = [0, 1, 2].map(target).map((t) => (labels[labels.length - 1 - t] ? labels.length - 1 : t)); return [0x02, 0x40, ...RND, 0x0e, 2, ...f.map((t) => t + 1), 0x0b]; }
    if (k === 14) return [...RND, 0x04, 0x40, ...(rnd(2) ? [0x0f] : [0x08, 0]), ...some(d - 1, [...labels, false]), 0x0b];
    if (modern) return [0x02, 0x40, 0x1f, 0x40, 2, 0, 0, 0, 2, rnd(labels.length) && !labels[labels.length - 1] ? 1 : 0, ...some(d - 1, [...labels, false, false]), 0x0b, 0x0b];
    if (rnd(5) === 0) return [0x06, 0x40, 0x06, 0x40, ...some(d - 1, [...labels, false, false]), 0x18, 0, 0x07, 0, ...some(d - 1, [...labels, false]), 0x0b];
    return [0x06, 0x40, ...some(d - 1, [...labels, false]), ...(rnd(2) ? [0x07, 0, ...some(d - 1, [...labels, false]), ...(rnd(3) ? [] : [0x09, 0])] : []), ...(rnd(2) ? [0x19, ...some(d - 1, [...labels, false])] : []), 0x0b]; };
  const o = []; for (let i = 0; i < 12; i++) o.push(...stmt(4, [false])); const groups = []; for (let x = NP; x < total; x++) groups.push(1, isI(x) ? 0x7f : 0x7e); return [NL, ...groups, ...o, 0x0b]; }
const make = (modern) => { const b = body(modern); return new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, ...S(1, [4, 0x60, 1, 0x7f, 0, 0x60, 0, 1, 0x7f, 0x60, 0, 0, 0x60, 2, 0x7f, 0x7f, 0]),
  ...S(2, [4, ...s('e'), ...s('log'), 0, 0, ...s('e'), ...s('rnd'), 0, 1, ...s('e'), ...s('thr'), 0, 2, ...s('e'), ...s('tag'), 4, 0, 2]), ...S(3, [1, 3]), ...S(7, [1, ...s('f'), 0, 3]), ...S(10, [1, ...U(b.length), ...b])]); };
const tag = new WebAssembly.Tag({ parameters: [] });
function run(m, sd) { const log = []; let n = 0, r = sd; const next = (k) => { r = (Math.imul(r, 1103515245) + 12345) >>> 0; return (r >>> 8) % k; };
  const e = { tag, log: (v) => { log.push(v); }, rnd: () => (n++ > 300 ? 0 : +(next(2) > 0)), thr: () => { const k = n++ > 300 ? 9 : next(6); if (k === 0) throw new WebAssembly.Exception(tag, []); if (k === 1) throw Error('js'); } };
  try { new WebAssembly.Instance(m, { e }).exports.f(1000, 2000); log.push('end'); } catch (x) { log.push(x instanceof WebAssembly.Exception ? 'tag' : x.message); } return log.join(); }
let bad = 0, values = 0, before = 0, after = 0, left = 0;
for (let i = 0; i < N; i++) { const a = make(i % 2 === 1), b = fewerLocals(a, { from: 1 }), ma = new WebAssembly.Module(a); if (!b.stats.functions) { left++; continue; } const mb = new WebAssembly.Module(b); before += b.stats.before; after += b.stats.after;
  for (let k = 1; k <= 12; k++) { const x = run(ma, i * 100 + k), y = run(mb, i * 100 + k); values += x.split(',').length; if (x !== y) { bad++; if (bad < 4) console.log('program ' + i + ': ' + x.slice(0, 100) + ' | ' + y.slice(0, 100)); break; } } }
console.log(`${bad ? 'FAIL' : 'ok  '} ${N} random functions, ${bad} differ; ${left} left alone; ${before} -> ${after} locals, ${values} values compared`); process.exit(bad ? 1 : 0);
