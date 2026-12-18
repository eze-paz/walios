// node to-block.mjs in.wasm out.wasm: converts a program or .so for the shared memory (to-block.js). NOLOOPS=1 leaves out the loop checks.
import fs from 'node:fs'; import vm from 'node:vm'; import { createHash } from 'node:crypto';
const src = fs.readFileSync(process.env.CONV || new URL('./to-block.js', import.meta.url), 'utf8').replace('export function', 'function');
export const OPT = { loops: !process.env.NOLOOPS, every: +(process.env.EVERY || 1024), hint: !process.env.NOHINT, ...JSON.parse(process.env.OPTS || '{}') };
export const toBlock = vm.runInThisContext('(() => {' + src + '\nreturn toBlock; })()');
if (/\.(wasm|so)$/.test(process.argv[2] || '') && process.argv[3]) { const a = fs.readFileSync(process.argv[2]), t = performance.now(), b = toBlock(a, OPT); console.log(process.argv[2], a.length, '->', b.length, 'bytes,', b.sites, 'accesses,', b.checks, 'checks,', b.loops, 'loops,', Math.round(performance.now() - t), 'ms'); new WebAssembly.Module(b); console.log('valid'); fs.writeFileSync(process.argv[3], b); }
// every .so of an unpacked package, converted once per converter version and kept in bin/blk/
export function convertModules(entries) { fs.mkdirSync('bin/blk', { recursive: true }); return entries.map((e) => { if (!/\.so$/.test(e.path) || !e.data?.length) return e;
  const f = 'bin/blk/' + e.path.split('/').pop() + '.' + createHash('sha1').update(src + JSON.stringify(OPT)).update(e.data).digest('hex').slice(0, 12); if (!fs.existsSync(f)) { fs.writeFileSync(f + process.pid, toBlock(e.data, OPT)); fs.renameSync(f + process.pid, f); } return { ...e, data: fs.readFileSync(f) }; }); }
// Versions to compare side by side (MULTI=a,b in run-chrome.mjs): sep = not converted, own memory; old = the converter in bin/old-to-block.js; others are options joined with +
const WAYS = { sep: null, old: {}, new: {}, noloops: { loops: false }, nofacts: { facts: false }, noLF: { loopFacts: false }, nohint: { hint: false }, nofold: { fold: false }, nocheck: { check: false }, each: { every: 1 }, exp: { own: false }, div: { trap: 'div' }, pick: { trap: 'pick' }, noG: { keepG: false }, L: { keepL: true } };
export const ways = (v) => Object.assign({}, ...v.split('_').map((x) => { if (/^x\d*$/.test(x)) return {}; if (!(x in WAYS)) throw Error('no version ' + x); return WAYS[x]; }));
const codeOf = (v) => { const own = v.split('_').find((x) => /^(old|x\d*)$/.test(x)); return fs.readFileSync(own ? `bin/${own}-to-block.js` : new URL('./to-block.js', import.meta.url), 'utf8').replace('export function', 'function'); }, loaded = {};
export const convert = (v, data) => (loaded[v] ||= vm.runInThisContext('(() => {' + codeOf(v) + '\nreturn toBlock; })()'))(data, ways(v));
export function way(v, name, data) { if (v === 'sep') return data; const f = `bin/ways/${name}.${data.length}.${v}.${createHash('sha1').update(codeOf(v) + JSON.stringify(ways(v))).digest('hex').slice(0, 10)}`; fs.mkdirSync('bin/ways', { recursive: true });
  if (!fs.existsSync(f)) { for (const g of fs.readdirSync('bin/ways')) if (g.startsWith(`${name}.${data.length}.${v}.`)) fs.rmSync('bin/ways/' + g); fs.writeFileSync(f, convert(v, data)); } return fs.readFileSync(f); }
