// walios/opfs-worker.js sweeps over a dehydrated (cloud-only) tree, at the protocol level (no
// kernel): a client worker speaks the MessagePort protocol like wali-worker.js's portBridge; the page plays the host
// (answers 'host-req' cloud-ls); a fake cloud module serves downloads from this server with a
// delay, and the server counts every download.
//   sweep    a walk (3 folder listings) lists the tree ONCE recursively, and later folders come
//            from it; opening 3 cloud-only files starts the read-ahead: every file downloaded
//            exactly once, contents right, much faster than one-at-a-time, each 'hydrated'
//            report carries the listing's rev
//   unlink   files deleted while their read-ahead is queued or downloading never come back
//   capped   a tree too big to list in one go (capped answer) is not used: per-folder listings
//            go on and every open still works
//   budget   the per-command download budget still holds: read-ahead stops at it, the next
//            open is EDQUOT
//   cf       a Dropbox-folder project's channel (scope = its cache, cf = the folder): lists and
//            reads the folder (team namespace), a file changed there is downloaded again, one
//            deleted there goes (listing and storage), a write is reported for upload, an mkdir
//            too, and the cache never shows at the workspace root
// Run: node tests/walios/opfs-readahead.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch (_) { console.log('SKIP: playwright not installed'); process.exit(0); }

const CLIENT = `
const OP = { READDIR: 1, OPEN: 2, READ: 3, WRITE: 4, CLOSE: 6, UNLINK: 7, MKDIR: 8, RENAME: 10 };
const te = new TextEncoder(), td = new TextDecoder();
let port, seq = 0, data = new Uint8Array(0);
const pending = new Map();
// One request on the bridge's port, answered in order: {t:'call', id, op, a0, a1, a1h, a2, bytes}
// -> {t:'reply', id, res, aux, data}. A READ's / READDIR's bytes come back in the reply's data.
function call(op, a0, a1, a2, bytes) {
  return new Promise((resolve) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); resolve({ res: -999, aux: 0 }); }, 60000);
    pending.set(id, (m) => { clearTimeout(timer); data = new Uint8Array(m.data || new ArrayBuffer(0)); resolve({ res: m.res, aux: m.aux }); });
    const copy = bytes ? bytes.slice() : null;
    port.postMessage({ t: 'call', id, op, a0: a0 | 0, a1: a1 | 0, a1h: 0, a2: a2 | 0, bytes: copy ? copy.buffer : null }, copy ? [copy.buffer] : []);
  });
}
const path = (op, p, a1 = 0) => { const b = te.encode(p); return call(op, b.length, a1, 0, b); };
onmessage = async (e) => {
  const m = e.data;
  if (m.port) { port = m.port; port.onmessage = (ev) => { const r = ev.data; if (!r || r.t !== 'reply') return; const f = pending.get(r.id); if (f) { pending.delete(r.id); f(r); } }; postMessage({ ok: 1 }); return; }
  const out = [];
  for (const s of m.steps) {
    if (s[0] === 'time') out.push(Date.now());
    else if (s[0] === 'cat') {            // open + read whole + close -> text, or 'ERR<n>'
      const o = await path(OP.OPEN, s[1]);
      if (o.res < 0) { out.push('ERR' + o.res); continue; }
      const r = await call(OP.READ, o.res, 0, 65536);
      out.push(r.res >= 0 ? td.decode(data.slice(0, r.res)) : 'ERR' + r.res);
      await call(OP.CLOSE, o.res, 0, 0);
    }
    else if (s[0] === 'unlink') out.push((await path(OP.UNLINK, s[1])).res);
    else if (s[0] === 'mkdir') out.push((await path(OP.MKDIR, s[1])).res);
    else if (s[0] === 'put') { const o = await path(OP.OPEN, s[1], 1); if (o.res < 0) { out.push('ERR' + o.res); continue; } const b = te.encode(s[2]); out.push((await call(OP.WRITE, o.res, 0, b.length, b)).res); await call(OP.CLOSE, o.res, 0, 0); }
    else if (s[0] === 'readdir') { const r = await path(OP.READDIR, s[1]); out.push(r.res > 0 ? JSON.parse(td.decode(data.slice(0, r.res))).map((x) => x.n).join(',') : 'ERR' + r.res); }
  }
  postMessage(out);
};`;

// The fake cloud (self.SandpieCloud): downloads come from this server.
const FAKE = `self.SandpieCloud = { cfg: null, configure(c) { this.cfg = c; }, connected() { return !!(this.cfg && this.cfg.auth && this.cfg.auth.token); },
  id() { return 'fake'; }, displayName() { return 'Fake'; }, workingRoot() { return '/ws'; },
  async download(p) { const r = await fetch('/dl?p=' + encodeURIComponent(p)); if (!r.ok) throw new Error('dl ' + r.status); return new Uint8Array(await r.arrayBuffer()); } };`;

// The cloud tree: workspace rel -> content. proj (3 folders x 20), proj2 (40 in one folder),
// proj3 (2 folders x 5, "too big" to list recursively), proj4 (30 in one folder, budget).
const files = new Map();
const pad = (i) => String(i).padStart(2, '0');
for (const d of ['a', 'b', 'c']) for (let i = 0; i < 20; i++) files.set(`proj/${d}/f${pad(i)}.txt`, `proj ${d} ${i}`);
for (let i = 0; i < 40; i++) files.set(`proj2/d/f${pad(i)}.txt`, `proj2 ${i}`);
for (const d of ['x', 'y']) for (let i = 0; i < 5; i++) files.set(`proj3/${d}/f${pad(i)}.txt`, `proj3 ${d} ${i}`);
for (let i = 0; i < 30; i++) files.set(`proj4/e/f${pad(i)}.txt`, `proj4 ${i}`);
// The Dropbox folder (team space) of the cf case, by absolute path: content + rev.
const cfFiles = new Map([['/Team/Acme/a.txt', ['A1', 'r1']], ['/Team/Acme/sub/b.txt', ['B1', 'b1']]]);
const downloads = new Map();   // rel -> count
const DELAY = Number(process.env.DL_DELAY_MS || 150);

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const H = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'cross-origin', 'cache-control': 'no-store' };
  if (u.pathname === '/client.js') { res.writeHead(200, { ...H, 'content-type': 'text/javascript' }); res.end(CLIENT); return; }
  if (u.pathname === '/fakecloud.js') { res.writeHead(200, { ...H, 'content-type': 'text/javascript' }); res.end(FAKE); return; }
  if (u.pathname === '/opfs-worker.js') { res.writeHead(200, { ...H, 'content-type': 'text/javascript' }); res.end(fs.readFileSync(path.join(repoRoot, 'kernel', 'opfs-worker.js'))); return; }
  if (u.pathname === '/tree') { res.writeHead(200, { ...H, 'content-type': 'application/json' }); res.end(JSON.stringify([...files.keys()])); return; }
  if (u.pathname === '/downloads') { res.writeHead(200, { ...H, 'content-type': 'application/json' }); res.end(JSON.stringify(Object.fromEntries(downloads))); return; }
  if (u.pathname === '/cf') { res.writeHead(200, { ...H, 'content-type': 'application/json' }); res.end(JSON.stringify([...cfFiles])); return; }
  if (u.pathname === '/cfset') { const p = u.searchParams.get('p'); if (u.searchParams.get('del')) cfFiles.delete(p); else cfFiles.set(p, [u.searchParams.get('c'), u.searchParams.get('r')]); res.writeHead(200, H); res.end('ok'); return; }
  if (u.pathname === '/dl' && cfFiles.has(String(u.searchParams.get('p')))) { const p = String(u.searchParams.get('p')); downloads.set(p, (downloads.get(p) || 0) + 1); res.writeHead(200, { ...H, 'content-type': 'application/octet-stream' }); res.end(cfFiles.get(p)[0]); return; }
  if (u.pathname === '/dl') {
    const rel = String(u.searchParams.get('p') || '').replace(/^\/ws\//, '');
    downloads.set(rel, (downloads.get(rel) || 0) + 1);
    setTimeout(() => { if (!files.has(rel)) { res.writeHead(404, H); res.end(); return; } res.writeHead(200, { ...H, 'content-type': 'application/octet-stream' }); res.end(files.get(rel)); }, DELAY);
    return;
  }
  res.writeHead(200, { ...H, 'content-type': 'text/html' }); res.end('<!doctype html><title>ra</title>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await pw.chromium.launch({ headless: true });
let passed = 0, failed = 0;
const check = (n, c, d) => { if (c) { passed++; console.log('  ok  ' + n); } else { failed++; console.log('  FAIL ' + n + (d !== undefined ? '\n        ' + JSON.stringify(d).slice(0, 900) : '')); } };
try {
  const page = await browser.newPage();
  await page.goto('http://localhost:' + server.address().port + '/');
  const R = await page.evaluate(async () => {
    const R = {};
    const root = await navigator.storage.getDirectory();
    for (const n of ['proj', 'proj2', 'proj3', 'proj4']) { try { await root.removeEntry(n, { recursive: true }); } catch (_) {} }
    const tree = await (await fetch('/tree')).json();
    // The host: cloud-ls answered from the tree, counted; proj3 is "too big" recursively.
    const ls = { dir: [], rec: [] };
    const listing = (rel, recursive, cap) => {
      const lo = rel.toLowerCase(), out = {}, dirs = new Set();
      for (const f of tree) {
        if (lo && !f.toLowerCase().startsWith(lo + '/')) continue;
        const rest = lo ? f.slice(lo.length + 1) : f, segs = rest.split('/');
        if (!recursive && segs.length > 1) { dirs.add((lo ? rel + '/' : '') + segs[0]); continue; }
        if (recursive) for (let i = 1; i < segs.length; i++) dirs.add((lo ? rel + '/' : '') + segs.slice(0, i).join('/'));
        out[f] = { kind: 'file', name: segs[segs.length - 1], path: '/ws/' + f, size: 20, serverModified: '2026-12-01T00:00:00Z', rev: 'r-' + f };
      }
      for (const d of dirs) out[d] = { kind: 'folder', name: d.split('/').pop(), path: '/ws/' + d, size: 0, serverModified: '' };
      return out;
    };
    const ob = new Worker('/opfs-worker.js'), msgs = [];
    ob.onmessage = (e) => {
      const m = e.data; msgs.push(m);
      if (m && m.t === 'host-req' && m.kind === 'cloud-ls') {
        const rel = String(m.rel || '');
        if (m.cf) {   // a Dropbox-folder channel: the folder's listing, keys from the folder
          (async () => {
            const all = await (await fetch('/cf')).json(), base = m.cf.path, out = {}, dirs = new Set();
            for (const [abs, [, rev]] of all) {
              const r0 = abs.slice(base.length + 1); if (rel && !r0.startsWith(rel + '/')) continue;
              const rest = rel ? r0.slice(rel.length + 1) : r0, segs = rest.split('/');
              if (!m.recursive && segs.length > 1) { dirs.add((rel ? rel + '/' : '') + segs[0]); continue; }
              out[r0] = { kind: 'file', name: segs[segs.length - 1], path: abs, size: 2, serverModified: '2026-12-01T00:00:00Z', rev, team: !!m.cf.team };
            }
            for (const d of dirs) out[d] = { kind: 'folder', name: d.split('/').pop(), path: base + '/' + d, size: 0, serverModified: '', team: !!m.cf.team };
            ob.postMessage({ t: 'host-res', id: m.id, payload: { ok: true, list: out, capped: false } });
          })();
          return;
        }
        (m.recursive ? ls.rec : ls.dir).push(rel);
        const capped = !!m.recursive && rel === 'proj3';
        ob.postMessage({ t: 'host-res', id: m.id, payload: { ok: true, list: listing(rel, !!m.recursive, m.cap), capped } });
      }
    };
    ob.postMessage({ t: 'cloud', provider: { workerModule: '/fakecloud.js', auth: { token: 'x' }, displayName: 'Fake' }, dehydrated: true, ls: true });
    const attach = (f) => { const mc = new MessageChannel(); ob.postMessage({ t: 'sab', port: mc.port1, ...f }, [mc.port1]); return mc.port2; };
    const port0 = attach({});
    const c = new Worker('/client.js'); await new Promise((r) => { c.onmessage = r; c.postMessage({ port: port0 }, [port0]); });
    const run = (steps) => new Promise((r) => { c.onmessage = (e) => r(e.data); c.postMessage({ steps }); });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const has = async (rel) => { try { let d = root; const s = rel.split('/'); for (const x of s.slice(0, -1)) d = await d.getDirectoryHandle(x); await d.getFileHandle(s[s.length - 1]); return true; } catch (_) { return false; } };

    // ---- sweep
    R.walk = await run([['readdir', 'proj'], ['readdir', 'proj/a'], ['readdir', 'proj/b'], ['readdir', 'proj/c']]);
    await wait(300);
    const cats = [['time']];
    for (const d of ['a', 'b', 'c']) for (let i = 0; i < 20; i++) cats.push(['cat', `proj/${d}/f${String(i).padStart(2, '0')}.txt`]);
    cats.push(['time']);
    R.cats = await run(cats);
    R.lsAfter = { dir: ls.dir.slice(), rec: ls.rec.slice() };
    R.again = await run([['readdir', 'proj/b']]);
    R.lsAgain = ls.dir.length;
    await wait(500);
    R.hydrated = msgs.filter((m) => m && m.t === 'hydrated' && /^proj\//.test(m.rel)).map((m) => [m.rel, m.rev]);

    // ---- unlink while read-ahead is queued / downloading
    R.u1 = await run([['readdir', 'proj2/d'], ['cat', 'proj2/d/f00.txt'], ['cat', 'proj2/d/f01.txt'], ['cat', 'proj2/d/f02.txt'],
      ['unlink', 'proj2/d/f04.txt'], ['unlink', 'proj2/d/f39.txt']]);
    await wait(2500);
    R.u2 = await run([['readdir', 'proj2/d'], ['cat', 'proj2/d/f04.txt'], ['cat', 'proj2/d/f20.txt']]);
    R.u3 = { f04: await has('proj2/d/f04.txt'), f39: await has('proj2/d/f39.txt'), f20: await has('proj2/d/f20.txt') };

    // ---- capped tree
    await wait(10500);                       // the earlier walk and sweeps go idle
    const d0 = ls.dir.length;
    R.c1 = await run([['readdir', 'proj3'], ['readdir', 'proj3/x'], ['readdir', 'proj3/y']]);
    await wait(300);
    await wait(5200);                        // past the 5 s per-folder TTL: no tree to answer from
    R.c2 = await run([['readdir', 'proj3/x'], ['cat', 'proj3/x/f00.txt'], ['cat', 'proj3/y/f04.txt']]);
    R.cls = { dirCalls: ls.dir.length - d0, rec: ls.rec.filter((r) => r === 'proj3').length };

    // ---- budget
    ob.postMessage({ t: 'dl-budget', budget: { files: 10, bytes: 1e9 } });
    ob.postMessage({ t: 'flush' });          // a new command: the budget counts from zero
    await wait(10500);
    const b = [['readdir', 'proj4/e']];
    for (let i = 0; i < 3; i++) b.push(['cat', `proj4/e/f${String(i).padStart(2, '0')}.txt`]);
    R.b1 = await run(b);
    await wait(2000);
    const bl = [];
    for (let i = 0; i < 30; i++) bl.push(await has(`proj4/e/f${String(i).padStart(2, '0')}.txt`));
    R.bLocal = bl.filter(Boolean).length;
    const firstMissing = bl.findIndex((x) => !x);
    R.bNext = firstMissing < 0 ? 'none missing' : (await run([['cat', `proj4/e/f${String(firstMissing).padStart(2, '0')}.txt`]]))[0];
    // ---- cf: a Dropbox-folder project's channel on the same bridge
    const CACHE = '.sandpie-cloudcache/t-1';
    const portF = attach({ ch: 7, scope: CACHE, cf: { team: true, path: '/Team/Acme' } });
    const cf = new Worker('/client.js'); await new Promise((r) => { cf.onmessage = r; cf.postMessage({ port: portF }, [portF]); });
    const runF = (steps) => new Promise((r) => { cf.onmessage = (e) => r(e.data); cf.postMessage({ steps }); });
    R.f1 = await runF([['readdir', ''], ['cat', 'a.txt'], ['readdir', 'sub'], ['cat', 'sub/b.txt']]);
    await fetch('/cfset?p=' + encodeURIComponent('/Team/Acme/a.txt') + '&c=A2&r=r2');
    await wait(5600);                        // past the per-folder listing TTL
    R.f2 = await runF([['cat', 'a.txt']]);
    await fetch('/cfset?p=' + encodeURIComponent('/Team/Acme/sub/b.txt') + '&del=1');
    await wait(5600);
    R.f3 = await runF([['readdir', 'sub'], ['cat', 'sub/b.txt']]);
    R.f3local = await has(CACHE + '/sub/b.txt');
    const before = msgs.length;
    R.f4 = await runF([['put', 'new.txt', 'hello'], ['mkdir', 'empty']]);
    await wait(600);
    const after = msgs.slice(before);
    R.f4changed = after.filter((m) => m && m.t === 'opfs-changed' && m.ch === 7).flatMap((m) => m.rels);
    R.f4mkdir = after.filter((m) => m && m.t === 'cf-mkdir' && m.ch === 7).map((m) => m.rel);
    R.f5 = await run([['readdir', '']]);   // the workspace root (channel 0)
    try { await root.removeEntry('.sandpie-cloudcache', { recursive: true }); } catch (_) {}
    R.recAll = ls.rec.slice();
    for (const n of ['proj', 'proj2', 'proj3', 'proj4']) { try { await root.removeEntry(n, { recursive: true }); } catch (_) {} }
    return R;
  });
  const dl = await (await fetch('http://localhost:' + server.address().port + '/downloads')).json();

  // sweep
  check('sweep: the walk lists every folder', R.walk[1].split(',').length === 20 && R.walk[0] === 'a,b,c', R.walk);
  const texts = R.cats.slice(1, -1), ms = R.cats[R.cats.length - 1] - R.cats[0];
  const want = []; for (const d of ['a', 'b', 'c']) for (let i = 0; i < 20; i++) want.push(`proj ${d} ${i}`);
  check('sweep: all 60 files read back right', JSON.stringify(texts) === JSON.stringify(want), texts.filter((t, i) => t !== want[i]).slice(0, 5));
  const projDl = Object.entries(dl).filter(([k]) => k.startsWith('proj/'));
  check('sweep: every file downloaded exactly once', projDl.length === 60 && projDl.every(([, n]) => n === 1), projDl.filter(([, n]) => n !== 1));
  check(`sweep: read-ahead beat one-at-a-time (${ms} ms for 60 files; one at a time >= ${60 * 150} ms)`, ms < 60 * 150 / 3, ms);
  check('sweep: the tree was listed once, recursively', R.lsAfter.rec.filter((r) => r === 'proj').length === 1, R.lsAfter);
  check('sweep: a folder listed again during the walk comes from the tree (no call)', R.lsAgain === R.lsAfter.dir.length && R.again[0].split(',').length === 20, [R.lsAgain, R.lsAfter.dir.length]);
  check('sweep: every hydrated report carries the listing rev', R.hydrated.length === 60 && R.hydrated.every(([rel, rev]) => rev === 'r-' + rel), R.hydrated.filter(([rel, rev]) => rev !== 'r-' + rel).slice(0, 5));
  check('walks: commands in other projects right after never merge into a whole-workspace listing', !R.recAll.includes('') && R.recAll.every((r) => r === 'proj' || r === 'proj3'), R.recAll);
  // cf
  check('cf: lists and reads the Dropbox folder', R.f1[0] === 'a.txt,sub' && R.f1[1] === 'A1' && R.f1[2] === 'b.txt' && R.f1[3] === 'B1', R.f1);
  check('cf: a file changed in the folder is downloaded again', R.f2[0] === 'A2' && dl['/Team/Acme/a.txt'] === 2, [R.f2, dl['/Team/Acme/a.txt']]);
  check('cf: a file deleted in the folder is not listed any more', !/b\.txt/.test(R.f3[0]), R.f3);
  check('cf: ... opening it is ENOENT and its cached copy is gone', /^ERR-2$/.test(R.f3[1]) && !R.f3local, [R.f3, R.f3local]);
  check('cf: a write is reported for upload (cache rel)', R.f4[0] === 5 && R.f4changed.includes('.sandpie-cloudcache/t-1/new.txt'), [R.f4, R.f4changed]);
  check('cf: an mkdir is reported too', R.f4mkdir.includes('.sandpie-cloudcache/t-1/empty'), R.f4mkdir);
  check('cf: the cache never shows at the workspace root', !/sandpie-cloudcache/.test(R.f5[0]), R.f5);
  // unlink
  check('unlink: both deletes answered 0', R.u1[4] === 0 && R.u1[5] === 0, R.u1);
  check('unlink: deleted files are not listed afterwards', !/f04\.txt|f39\.txt/.test(R.u2[0]) && R.u2[0].split(',').length === 38, R.u2[0]);
  check('unlink: deleted files were not resurrected in storage', !R.u3.f04 && !R.u3.f39, R.u3);
  check('unlink: opening a deleted file is ENOENT; others read fine (and were read ahead)', /^ERR-2$/.test(R.u2[1]) && R.u2[2] === 'proj2 20' && R.u3.f20, R.u2);
  // capped
  check('capped: the recursive listing was asked once and not used (per-folder calls go on)', R.cls.rec === 1 && R.cls.dirCalls >= 4, R.cls);
  check('capped: listings and opens still work', R.c2[0] === 'f00.txt,f01.txt,f02.txt,f03.txt,f04.txt' && R.c2[1] === 'proj3 x 0' && R.c2[2] === 'proj3 y 4', R.c2);
  // budget
  check('budget: the guest\'s first 3 opens read fine', R.b1[1] === 'proj4 0' && R.b1[3] === 'proj4 2', R.b1);
  check(`budget: read-ahead stopped at the budget (${R.bLocal} local of 30, budget 10)`, R.bLocal <= 10 && R.bLocal >= 3, R.bLocal);
  check('budget: the next cloud-only open is EDQUOT', R.bNext === 'ERR-122', R.bNext);
} catch (e) { failed++; console.log('  FAIL harness: ' + ((e && e.stack) || e)); }
finally { await browser.close(); server.close(); }
console.log(`\nopfs-readahead: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
