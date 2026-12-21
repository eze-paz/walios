// Lighter workers (called by patch-host.mjs after the worker bundle is built): the code only user programs need (wali-adapter.js with
// to-block.js, wasi.js and wali-ffi.js, about two thirds of worker.bundle.js) goes into worker-user.bundle.js, which a worker loads the first
// time it runs a program (synchronously, since exec asks for it inside a kernel call). Workers that only ever run kernel threads never load it:
// in Firefox each worker's copy of the bundle cost 4.2 MB (t-workermem.mjs). LIGHT=0: one bundle, as before.
import fs from 'node:fs';
import { buildSync } from './tools/node_modules/esbuild/lib/main.js';
// pg-mem-opt1: both bundles minified (every worker parses its own copy and keeps it); MINIFY=0 as before, and PROFILE (patch-host.mjs edits the bundle's text)
const MIN = process.env.MINIFY !== '0' && !process.env.PROFILE;
if (process.env.LIGHT !== '0') {
  const A = await import('./host/dist/wali-adapter.js'), names = ['importMemory', 'exportTable', 'isWali', 'makeWali'];
  fs.writeFileSync('host/dist/.user-entry.js', `export { ${names.join(', ')} } from './wali-adapter.js';\n`);
  buildSync({ entryPoints: ['host/dist/.user-entry.js'], bundle: true, format: 'iife', globalName: '__penguinUser', outfile: 'host/dist/worker-user.bundle.js', logLevel: 'error', minify: MIN });
  fs.rmSync('host/dist/.user-entry.js');
  const stub = `export const FORK_ENTRY = ${A.FORK_ENTRY}, THREAD_ENTRY = ${A.THREAD_ENTRY}, VFORK_ENTRY = ${A.VFORK_ENTRY};
let U = null; const user = () => { if (U) return U; const x = new XMLHttpRequest(); x.open('GET', globalThis.__penguinUserUrl || new URL('./worker-user.bundle.js', import.meta.url).href, false); x.send();
  if (x.status !== 200) throw new Error('worker-user.bundle.js: HTTP ' + x.status); (0, eval)(x.responseText + '\\n//# sourceURL=worker-user.bundle.js'); return (U = globalThis.__penguinUser); };
${names.map((n) => `export const ${n} = (...a) => user().${n}(...a);`).join('\n')}\n`;
  const plugin = { name: 'light', setup(b) { b.onResolve({ filter: /\/wali-adapter\.js$/ }, () => ({ path: 'wali-adapter-stub', namespace: 'light' })); b.onLoad({ filter: /.*/, namespace: 'light' }, () => ({ contents: stub, loader: 'js' })); } };
  const r = await (await import('./tools/node_modules/esbuild/lib/main.js')).build({ entryPoints: ['host/dist/worker.js'], bundle: true, format: 'esm', outfile: 'host/dist/worker.bundle.js', logLevel: 'error', plugins: [plugin], minifyWhitespace: MIN, minifySyntax: MIN });   // names kept: hibernation's stack check (hib.js safe) looks for start_fast
  if (r.errors.length) throw new Error('light bundle: ' + r.errors[0].text);
  // the blob the workers load has no base address: tell it where the user part is
  let p = fs.readFileSync('host/dist/platform.js', 'utf8'); const a = 'await (await fetch(new URL("./worker.bundle.js", import.meta.url))).blob()';
  if (p.split(a).length !== 2) throw new Error('light: platform.js anchor');
  p = p.replace(a, () => 'new Blob(["globalThis.__penguinUserUrl = " + JSON.stringify(new URL("./worker-user.bundle.js", import.meta.url).href) + ";\\n", await (await fetch(new URL("./worker.bundle.js", import.meta.url))).text()], { type: "text/javascript" })');
  fs.writeFileSync('host/dist/platform.js', p);
}
