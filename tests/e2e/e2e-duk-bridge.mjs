// netsurf's Duktape C API on the worker's V8 (kernel/duk-v8.js, wired into wali-proc-worker.js):
// a guest process importing the module "duk" -- the exact import surface the shipped
// netsurf-gtk3.wasm declares -- must run its battery against the bridge. The bridge lives
// in the process worker, so this proves the wiring on the real kernel, no browser needed.
//   node tests/e2e/e2e-duk-bridge.mjs
import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
const here = path.dirname(fileURLToPath(import.meta.url));
const { startRig, checker } = await import(pathToFileURL(path.join(here, '..', 'lib', 'lib-kernel-rig.mjs')).href);
const rig = await startRig({}), c = checker();
await rig.call('boot', 'k', {});
const src = fs.readFileSync(path.join(here, '..', 'duk', 'duktest.c'), 'utf8');
const heredoc = (f, s) => `cat > ${f} <<'XEOF'\n${s}\nXEOF\n`;
const t = Date.now();
const r = await rig.call('run', 'k', 'cd /tmp\n' + heredoc('duktest.c', src)
  + 'cc duktest.c -o duktest.wasm && ./duktest.wasm', 300000);
const o = (r.out + '\n' + r.err).trim();
c.check(`duk bridge: module "duk" answered by the worker's V8 (${Date.now() - t} ms)`,
  r.code === 0 && /DUKTEST OK/.test(o), 'code ' + r.code + '\n' + o.slice(-1200));
await rig.close(); console.log(`${c.passed} passed, ${c.failed} failed`); process.exit(c.failed ? 1 : 0);
