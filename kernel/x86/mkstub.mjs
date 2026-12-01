// Emits x86-stub.wasm: a WALI module that only DECLARES imports (every SYS_* walios binaries
// use, with their real signatures, from walisigs.json) and a shared env.memory, so the kernel's
// _workerPlan() derives names/sigs/memory for an x86 process exactly as for any guest. The
// x86 process worker (x86-proc-worker.js) never instantiates it. Same trick as node-stub.wasm.
//   node mkstub.mjs   (run from kernel/x86)
import { readFileSync, writeFileSync } from 'node:fs';
const sigs = JSON.parse(readFileSync(new URL('./walisigs.json', import.meta.url)));
const T = { i: 0x7f, j: 0x7e, f: 0x7d, d: 0x7c };
const MISC = { __cl_get_argc: '>i', __cl_get_argv_len: 'i>i', __cl_copy_argv: 'ii>i', __get_init_envfile0: 'ii>i', __proc_exit: 'i>v' };
const all = { ...Object.fromEntries(Object.entries(sigs).filter(([n]) => n.startsWith('SYS_'))), ...MISC };
const uleb = (n) => { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return o; };
const str = (s) => { const b = [...Buffer.from(s)]; return [...uleb(b.length), ...b]; };
const sec = (id, body) => [id, ...uleb(body.length), ...body];
const types = [], tix = new Map();
const typeOf = (sig) => { if (tix.has(sig)) return tix.get(sig); const [p, r] = sig.split('>');
  types.push([0x60, ...uleb(p.length), ...[...p].map((c) => T[c]), ...(r === 'v' ? [0] : [1, T[r]])]); tix.set(sig, types.length - 1); return types.length - 1; };
const imps = Object.entries(all).sort().map(([n, s]) => [...str('wali'), ...str(n), 0, ...uleb(typeOf(s))]);
// bounce memory: 20 MB initial (the x86 layer's arena is 1..19 MB), 64 MB max
imps.push([...str('env'), ...str('memory'), 0x02, 0x03, ...uleb(320), ...uleb(1024)]);
const tStart = typeOf('>v');
const nImp = imps.length - 1;
const body = [0, 0x0b];
const abi = [...str('wali.abi'), ...Buffer.from('ilp32')];
const bytes = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
  ...sec(1, [...uleb(types.length), ...types.flat()]),
  ...sec(2, [...uleb(imps.length), ...imps.flat()]),
  ...sec(3, [1, ...uleb(tStart)]),
  ...sec(7, [1, ...str('_start'), 0, ...uleb(nImp)]),
  ...sec(10, [1, ...uleb(body.length), ...body]),
  ...sec(0, abi)]);
new WebAssembly.Module(bytes);
writeFileSync(new URL('./x86-stub.wasm', import.meta.url), bytes);
console.log('x86-stub.wasm', bytes.length, 'bytes,', nImp, 'imports');
