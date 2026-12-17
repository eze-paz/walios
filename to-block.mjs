// node to-block.mjs in.wasm out.wasm: converts a program or .so for the shared memory (to-block.js). NOLOOPS=1 leaves out the loop checks.
import fs from 'node:fs'; import vm from 'node:vm';
const src = fs.readFileSync(process.env.CONV || new URL('./to-block.js', import.meta.url), 'utf8').replace('export function', 'function');
export const OPT = { loops: !process.env.NOLOOPS, every: +(process.env.EVERY || 1024), hint: !process.env.NOHINT, ...JSON.parse(process.env.OPTS || '{}') };
export const toBlock = vm.runInThisContext('(() => {' + src + '\nreturn toBlock; })()');
if (/\.(wasm|so)$/.test(process.argv[2] || '') && process.argv[3]) { const a = fs.readFileSync(process.argv[2]), t = performance.now(), b = toBlock(a, OPT); console.log(process.argv[2], a.length, '->', b.length, 'bytes,', b.sites, 'accesses,', b.checks, 'checks,', b.loops, 'loops,', Math.round(performance.now() - t), 'ms'); new WebAssembly.Module(b); console.log('valid'); fs.writeFileSync(process.argv[3], b); }
// every .so of an unpacked package, converted once and kept in bin/blk/
export function convertModules(entries) { fs.mkdirSync('bin/blk', { recursive: true }); return entries.map((e) => { if (!/\.so$/.test(e.path) || !e.data?.length) return e;
  const f = 'bin/blk/' + e.path.split('/').pop() + '.' + e.data.length + (process.env.VAR ? '.' + process.env.VAR : ''); if (!fs.existsSync(f)) fs.writeFileSync(f, toBlock(e.data, OPT)); return { ...e, data: fs.readFileSync(f) }; }); }
// Versions to compare side by side (MULTI=a,b in run-chrome.mjs): sep = not converted, own memory; old = the converter in bin/old-to-block.js; others are options joined with +
const WAYS = { sep: null, old: { strip: true }, new: {}, noloops: { loops: false }, nofacts: { facts: false }, noG: { keepG: false }, L: { keepL: true }, nostill: { still: false }, nohint: { hint: false }, noLF: { loopFacts: false }, hc: { hintChecks: true }, div: { form: 'div' }, nocheck: { form: 'none' } };
export const ways = (v) => Object.assign({}, ...v.split('_').map((x) => { if (!(x in WAYS)) throw Error('no version ' + x); return WAYS[x]; }));
export function way(v, name, data) { if (v === 'sep') return data; const old = v.split('_').includes('old'), code = fs.readFileSync(old ? 'bin/old-to-block.js' : new URL('./to-block.js', import.meta.url), 'utf8').replace('export function', 'function');
  let h = 0; for (const c of code + JSON.stringify(ways(v))) h = (Math.imul(h, 31) + c.charCodeAt(0)) | 0; const f = `bin/ways/${name}.${data.length}.${v}.${(h >>> 0).toString(36)}`; fs.mkdirSync('bin/ways', { recursive: true });
  if (!fs.existsSync(f)) { for (const g of fs.readdirSync('bin/ways')) if (g.startsWith(`${name}.${data.length}.${v}.`)) fs.rmSync('bin/ways/' + g); fs.writeFileSync(f, vm.runInThisContext('(() => {' + code + '\nreturn toBlock; })()')(data, ways(v))); } return fs.readFileSync(f); }
