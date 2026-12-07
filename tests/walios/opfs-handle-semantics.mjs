// What a HELD FileSystemDirectoryHandle sees after other code changes the tree under it.
// The OPFS bridge (walios opfs-worker.js) caches directory handles to skip re-walking a
// path from the root on every listing; that is only safe if a held handle behaves like a
// fresh walk of its path. This pins the browser behaviour the cache relies on, in a
// dedicated worker (where the bridge runs), with every mutation made through OTHER handle
// objects, as another bridge or the host app would.
//
// Run: node tests/walios/opfs-handle-semantics.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch (_) { console.log('SKIP: playwright not installed'); process.exit(0); }

const WORKER = `
const root = await navigator.storage.getDirectory();
const T = 'handle-semantics-' + Math.random().toString(36).slice(2);
const top = await root.getDirectoryHandle(T, { create: true });
const fresh = async (p) => { let d = root; for (const s of [T, ...p.split('/').filter(Boolean)]) d = await d.getDirectoryHandle(s); return d; };
const names = async (d) => { const n = []; for await (const [k] of d.entries()) n.push(k); return n.sort().join(','); };
const err = async (f) => { try { const v = await f(); return 'ok:' + v; } catch (e) { return e.name; } };
const mk = async (p, files = []) => { let d = top; for (const s of p.split('/').filter(Boolean)) d = await d.getDirectoryHandle(s, { create: true }); for (const f of files) await d.getFileHandle(f, { create: true }); return d; };
const out = {};
// 1. deleted under a held handle
await mk('a', ['x']); let A = await fresh('a');
await (await fresh('')).removeEntry('a', { recursive: true });
out.deleted_entries = await err(() => names(A));
out.deleted_child = await err(async () => (await A.getDirectoryHandle('sub'), 'x'));
// 2. re-created with different content
await mk('a', ['y']);
out.recreated_entries = await err(() => names(A));
out.recreated_fresh = await err(() => fresh('a').then(names));
// 3. a subdir created later is reachable from the held parent
await mk('a/sub', ['z']);
out.recreated_child = await err(async () => names(await A.getDirectoryHandle('sub')));
// 4. moved away through ANOTHER handle object
await mk('m', ['q']); const M = await fresh('m'); const M2 = await fresh('m');
out.move_supported = typeof M2.move === 'function';
if (out.move_supported) {
  out.move_result = await err(async () => (await M2.move(top, 'm2'), 'moved'));
  out.moved_old_handle = await err(() => names(M));
  out.moved_mover_handle = await err(() => names(M2));
  out.moved_fresh_old = await err(() => fresh('m').then(names));
  out.moved_fresh_new = await err(() => fresh('m2').then(names));
}
// 5. replaced by a FILE of the same name
await mk('r', ['w']); const R = await fresh('r');
await (await fresh('')).removeEntry('r', { recursive: true });
await top.getFileHandle('r', { create: true });
out.replaced_by_file_entries = await err(() => names(R));
out.replaced_by_file_child = await err(async () => (await R.getDirectoryHandle('w'), 'x'));
// 6. middle ancestor deleted: a held DEEP handle, and a held ancestor of it
await mk('p/q/s', ['f']); const P = await fresh('p'); const Q = await fresh('p/q');
await P.removeEntry('q', { recursive: true });
out.ancestor_deleted_deep = await err(() => names(Q));
out.ancestor_deleted_lookup = await err(async () => (await P.getDirectoryHandle('q'), 'x'));
await mk('p/q', ['g']);
out.ancestor_recreated_deep = await err(() => names(Q));
// 7. case: names are case-sensitive
await mk('C', ['c']);
out.case_lookup = await err(async () => (await top.getDirectoryHandle('c'), 'found'));
await root.removeEntry(T, { recursive: true });
postMessage(out);
`;

const server = http.createServer((req, res) => {
  const body = req.url.startsWith('/w.js') ? WORKER : '<!doctype html><title>t</title>';
  res.writeHead(200, { 'content-type': req.url.startsWith('/w.js') ? 'text/javascript' : 'text/html' });
  res.end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ headless: true });
let failed = 0;
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/');
  const out = await page.evaluate(() => new Promise((res, rej) => {
    const w = new Worker('/w.js', { type: 'module' });
    w.onmessage = (e) => res(e.data); w.onerror = (e) => rej(e.message);
  }));
  console.log('chromium ' + browser.version());
  for (const [k, v] of Object.entries(out)) console.log('  ' + k.padEnd(28) + String(v));
  // What the bridge cache needs: a held handle resolves its PATH at use time.
  const want = {
    deleted_entries: 'NotFoundError', deleted_child: 'NotFoundError',
    recreated_entries: 'ok:y', recreated_child: 'ok:z',
    ancestor_deleted_deep: 'NotFoundError', ancestor_recreated_deep: 'ok:g',
    case_lookup: 'NotFoundError',
  };
  // Directory move() is not in every Chromium (absent in 149): a host that moves a folder
  // then copies + deletes, which the deleted/re-created cases above cover.
  if (out.move_supported) want.moved_old_handle = 'NotFoundError';
  for (const [k, v] of Object.entries(want)) if (out[k] !== v) { failed++; console.log('  MISMATCH ' + k + ': want ' + v + ', got ' + out[k]); }
  console.log(failed ? '\nhandle semantics: ' + failed + ' mismatches' : '\nhandle semantics: path-based (as the bridge cache requires)');
} finally { await browser.close(); server.close(); }
process.exit(failed ? 1 : 0);
