// A shared library is compiled by one worker, not by every program that starts at about the same moment. The desktop starts five programs in a row:
// each found no compiled library in ld-cache.js and compiled the 19 MB of its own, and (Firefox, WebKit) five copies of the machine code stayed.
// Before a program loads its libraries (wali-adapter.js ldLoad) it claims each one that nobody compiled yet. One that another program has claimed it
// waits for, asleep in Linux (there may be only one CPU, and the other one needs it). A compiled module arrives as a message, which a worker
// reads only between two programs: so the program then starts itself again (execve; none of its code has run yet), and the
// worker lets the message in before that start (patch-once.mjs). Names are claimed in sorted order, so two programs never wait for each other.
// A claim whose program ended without compiling is given back.
const N = 512, dec = new TextDecoder();   // N name hashes, then N states: 0 nobody has it, 1 being compiled, 2 compiled and posted
export const claimsBuffer = () => new SharedArrayBuffer(N * 8);
const have = (n) => { for (const k of globalThis.__penguinLd?.keys() || []) if (k.includes('/' + n + ':')) return true; return false; };   // ld-cache.js, libReader: 'b:<path>:<stat>'
export class Once {
  constructor(buf) { this.c = new Int32Array(buf); this.mine = []; }
  at(n) { let h = 0x811c9dc5; for (let i = 0; i < n.length; i++) h = Math.imul(h ^ n.charCodeAt(i), 16777619); h |= 1; for (let i = (h >>> 1) % N, k = 0; k < N; k++, i = (i + 1) % N) { const v = Atomics.compareExchange(this.c, i, 0, h); if (v === 0 || v === h) return N + i; } return -1; }
  lacking(module) { const s = module ? WebAssembly.Module.customSections(module, 'walios.needed') : []; return s.length ? [...new Set(s.flatMap((x) => dec.decode(x).split('\n')))].filter((n) => n && !have(n)).sort() : []; }
  // before the libraries are loaded; sleep(): some ms in Linux. true: start again, the module is on its way
  claim(module, sleep) { for (const n of this.lacking(module)) { const i = this.at(n); if (i < 0) continue; let v; for (let k = 0; (v = Atomics.compareExchange(this.c, i, 0, 1)) === 1 && k < 4000; k++) sleep(); if (v === 0) this.mine.push([n, i]); else if (v === 2) return true; } return false; }
  // the libraries are loaded, or the program ended without: what it claimed is there for all, or free again
  settle() { for (const [n, i] of this.mine) Atomics.store(this.c, i, have(n) ? 2 : 0); this.mine.length = 0; }
  // before a program begins: null, or a promise to wait for (a module that was posted; not here after 3 s: this program may compile it)
  due(module) { const l = this.lacking(module).map((n) => [n, this.at(n)]).filter(([, i]) => i >= 0 && Atomics.load(this.c, i) === 2); return l.length ? this.arrive(l) : null; }
  async arrive(l) { const end = performance.now() + 3000; for (const [n, i] of l) { while (!have(n) && performance.now() < end) await new Promise((r) => setTimeout(r, 0)); if (!have(n)) Atomics.store(this.c, i, 0); } }
}
