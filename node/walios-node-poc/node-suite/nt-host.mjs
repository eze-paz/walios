// One of node's own tests, headless, against the mock kernel -- the seconds-long loop for
// fixing what node-suite/ finds in the browser. Seeds test/common, the small fixtures and
// the test itself from the node source tarball into the mock filesystem.
//   node nt-host.mjs <node-vX.tar.gz> test/parallel/test-foo.js [more tests...]
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gunzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const here = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const { makeHostCall, makeArena, makeSyscalls, importNames } = require(join(here, 'syscall-bridge.js'));
const { KernelVfs } = require(join(here, 'kernel-vfs.js'));
const { boot } = require(join(here, 'boot.js'));
const { shimFactories } = require(join(here, 'shims.js'));
const { main } = require(join(here, 'node-main.js'));
const names = importNames();

const LIB = join(here, 'lib');
const sources = {};
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js')) sources[relative(LIB, p).split(/[\\/]/).join('/').replace(/\.js$/, '')] = readFileSync(p, 'utf8');
  }
})(LIB);

// the tarball, read in memory (ustar + GNU long names)
const [tgz, ...tests] = process.argv.slice(2);
const tar = gunzipSync(readFileSync(tgz));
const files = new Map();
for (let off = 0, longName = null; off + 512 <= tar.length;) {
  const h = tar.subarray(off, off + 512);
  if (h.every((b) => b === 0)) break;
  const str = (a, b) => new TextDecoder().decode(h.subarray(a, b)).replace(/\0.*$/s, '');
  let name = str(0, 100); const prefix = str(345, 500);
  if (prefix) name = prefix + '/' + name;
  const size = parseInt(str(124, 136).trim() || '0', 8), type = String.fromCharCode(h[156]);
  const data = tar.subarray(off + 512, off + 512 + size);
  if (type === 'L') longName = new TextDecoder().decode(data).replace(/\0.*$/s, '');
  else {
    if (longName) { name = longName; longName = null; }
    const rel = name.split('/').slice(1).join('/');
    if (type === '0' || type === '\0') {
      if (rel.startsWith('test/common/') || (rel.startsWith('test/fixtures/') && size <= 65536) || tests.includes(rel)) files.set('/nt/' + rel, data);
    }
  }
  off += 512 + Math.ceil(size / 512) * 512;
}

// a local script (an absolute host path) runs too, seeded at /tmp/<name>: for probing
for (let i = 0; i < tests.length; i++) {
  if (/^[A-Za-z]:[\/]|^\//.test(tests[i]) && !tests[i].startsWith('/nt/')) {
    const name = 'tmp/' + tests[i].split(/[\/]/).pop();
    files.set('/nt/' + name, readFileSync(tests[i]));
    tests[i] = name;
  }
}
for (const t of tests) {
  const ctl = new SharedArrayBuffer(256);
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 8192, shared: true });
  // the test's own "// Flags:" line, as tools/test.py passes it
  const src = new TextDecoder().decode(files.get('/nt/' + t) || new Uint8Array(0));
  const fm = /^\/\/ Flags: (.*)$/m.exec(src);
  const argv = ['/bin/node', ...(fm ? fm[1].trim().split(/\s+/) : []), '/nt/' + t];
  const kernel = new Worker(join(here, 'mock-kernel.mjs'), { workerData: { ctl, mem: memory.buffer, names, argv } });
  let out = '';
  kernel.on('message', (m) => { if (m.t === 'out') out += m.s; });
  await new Promise((res) => kernel.once('message', res));
  const sys = makeSyscalls(names, makeHostCall(ctl));
  const arena = makeArena(memory, 1 << 16);
  const vfs = new KernelVfs(sys, arena);
  // crypto.wasm from next to the bundle (or $CRYPTO_WASM), as the worker's sync XHR would fetch it
  const loadWasm = (name) => readFileSync(process.env[name === 'crypto.wasm' ? 'CRYPTO_WASM' : '_'] || join(here, name));
  const rt = boot(null, { sources, vfs, shimFactories, sys, mem: arena, loadWasm });
  const fs = rt.require('fs');
  for (const [p, d] of files) { fs.mkdirSync(p.slice(0, p.lastIndexOf('/')), { recursive: true }); fs.writeFileSync(p, d); }
  let code;
  try { code = await main(rt, sys, arena); } catch (e) { out += '\n[host] main threw: ' + (e && e.stack || e); code = 139; }
  // node's end of process, as the worker does it: drain, 'beforeExit', 'exit'
  const { runToCompletion } = require(join(here, 'event-loop.js'));
  try { await runToCompletion(rt, { quietMs: 60, stuckMs: 20000 }); } catch (e) { if (!(e && e.__waliosProcExit)) out += '\n[host] ' + (e && e.stack || e); }
  if (typeof rt.process.exitCode === 'number') code = rt.process.exitCode;
  if (rt.pending.n > 0 && rt.realm.loop) out += '\n[host] loop still held: ' + JSON.stringify(rt.realm.loop.debug());
  await new Promise((r) => setTimeout(r, 50));
  await kernel.terminate();
  console.log('=== ' + t + ' exit=' + code + '\n' + out.split('\n').slice(0, 30).join('\n'));
}
process.exit(0);
