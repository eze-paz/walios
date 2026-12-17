// node to-block.mjs in.wasm out.wasm: converts a program or .so for the shared memory (to-block.js). NOLOOPS=1 leaves out the loop checks.
import fs from 'node:fs'; import vm from 'node:vm'; import { createHash } from 'node:crypto'; import { fewerLocals } from './fewer-locals.mjs';
const src = fs.readFileSync(new URL('./to-block.js', import.meta.url), 'utf8').replace('export function', 'function');
export const OPT = { loops: !process.env.NOLOOPS, every: +(process.env.EVERY || 1024), hint: !process.env.NOHINT, strip: !process.env.NOSTRIP };
export const toBlock = vm.runInThisContext('(() => {' + src + '\nreturn toBlock; })()');
if (/\.(wasm|so)$/.test(process.argv[2] || '') && process.argv[3]) { const a = fs.readFileSync(process.argv[2]), t = performance.now(), b = toBlock(fewerLocals(a), OPT); console.log(process.argv[2], a.length, '->', b.length, 'bytes,', b.sites, 'accesses,', b.loops, 'loops,', Math.round(performance.now() - t), 'ms'); new WebAssembly.Module(b); console.log('valid'); fs.writeFileSync(process.argv[3], b); }
// every .so of an unpacked package, converted once per converter version and kept in bin/blk/
export function convertModules(entries) { fs.mkdirSync('bin/blk', { recursive: true }); return entries.map((e) => { if (!/\.so$/.test(e.path) || !e.data?.length) return e;
  const f = 'bin/blk/' + e.path.split('/').pop() + '.' + createHash('sha1').update(src + JSON.stringify(OPT)).update(e.data).digest('hex').slice(0, 12); if (!fs.existsSync(f)) { fs.writeFileSync(f + process.pid, toBlock(e.data, OPT)); fs.renameSync(f + process.pid, f); } return { ...e, data: fs.readFileSync(f) }; }); }
