// walios/opfs-worker.js at the protocol level, no kernel: a client worker speaks the
// MessagePort protocol as wali-worker.js's portBridge does ({t:'call'} -> {t:'reply'}, in order).
//   legacy   a host that knows nothing of channels (the standalone /walios/terminal.html:
//            one {t:'sab', port} without `ch`) gets channel 0 and the full op set works:
//            MKDIR, OPEN(create), WRITE, CLOSE, READDIR, OPEN, READ (aux = size + 1), RELEASE,
//            and its change reports arrive as before ('opfs-changed' with rels)
//   channels two channels on ONE bridge, each with its own port and folder scope, run
//            interleaved: each sees its own folder as the root, and a file one channel is
//            writing reads back through the other (shared writer) with no lock error
//   detach   a detached channel's writer is closed: an exclusive handle can be taken after
// Run: node tests/walios/opfs-bridge-protocol.mjs   (BROWSER=firefox too)
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch (_) { console.log('SKIP: playwright not installed'); process.exit(0); }

const CLIENT = `
const OP = { READDIR: 1, OPEN: 2, READ: 3, WRITE: 4, TRUNC: 5, CLOSE: 6, UNLINK: 7, MKDIR: 8, RMDIR: 9, RENAME: 10, RELEASE: 11 };
const te = new TextEncoder(), td = new TextDecoder();
let port, seq = 0, data = new Uint8Array(0);
const pending = new Map();
// One request on the bridge's port, answered in order: {t:'call', id, op, a0, a1, a1h, a2, bytes}
// -> {t:'reply', id, res, aux, data}. A READ's / READDIR's bytes come back in the reply's data.
function call(op, a0, a1, a2, bytes) {
  return new Promise((resolve) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); resolve({ res: -999, aux: 0 }); }, 10000);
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
    if (s[0] === 'mkdir') out.push((await path(OP.MKDIR, s[1])).res);
    else if (s[0] === 'open') { const r = await path(OP.OPEN, s[1], s[2] || 0); out.push([r.res, r.aux]); self.last = r.res; }
    else if (s[0] === 'write') { const b = te.encode(s[1]); out.push((await call(OP.WRITE, self.last, s[2] || 0, b.length, b)).res); }
    else if (s[0] === 'read') { const r = await call(OP.READ, self.last, s[1] || 0, 4096); out.push([r.res, r.aux, r.res > 0 ? td.decode(data.slice(0, r.res)) : '']); }
    else if (s[0] === 'close') out.push((await call(OP.CLOSE, self.last, 0, 0)).res);
    else if (s[0] === 'readdir') { const r = await path(OP.READDIR, s[1]); out.push(r.res > 0 ? JSON.parse(td.decode(data.slice(0, r.res))).map((x) => x.n).join(',') : 'ERR' + r.res); }
    else if (s[0] === 'release') out.push((await call(OP.RELEASE, 0, 0, 0)).res);
  }
  postMessage(out);
};`;

const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  const H = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'cross-origin', 'cache-control': 'no-store' };
  if (u === '/client.js') { res.writeHead(200, { ...H, 'content-type': 'text/javascript' }); res.end(CLIENT); return; }
  if (u === '/opfs-worker.js') { res.writeHead(200, { ...H, 'content-type': 'text/javascript' }); res.end(fs.readFileSync(path.join(repoRoot, 'kernel', 'opfs-worker.js'))); return; }
  res.writeHead(200, { ...H, 'content-type': 'text/html' }); res.end('<!doctype html><title>p</title>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const engine = process.env.BROWSER || 'chromium';
const browser = await pw[engine].launch({ headless: true });
let passed = 0, failed = 0;
const check = (n, c, d) => { if (c) { passed++; console.log('  ok  ' + n); } else { failed++; console.log('  FAIL ' + n + (d !== undefined ? '\n        ' + JSON.stringify(d).slice(0, 800) : '')); } };
try {
  const page = await browser.newPage();
  await page.goto('http://localhost:' + server.address().port + '/');
  console.log('engine: ' + engine + ' ' + browser.version());
  const res = await page.evaluate(async () => {
    const R = {};
    const root = await navigator.storage.getDirectory();
    try { await root.removeEntry('proto', { recursive: true }); } catch (_) {}
    // attach(bridge, fields): a channel on the bridge, served over a MessagePort; the client gets the other end
    const attach = (w, f) => { const mc = new MessageChannel(); w.postMessage({ t: 'sab', port: mc.port1, ...f }, [mc.port1]); return mc.port2; };
    const client = async (port) => { const c = new Worker('/client.js'); await new Promise((r) => { c.onmessage = r; c.postMessage({ port }, [port]); }); return c; };
    const run = (c, steps) => new Promise((r) => { c.onmessage = (e) => r(e.data); c.postMessage({ steps }); });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));

    // ---- legacy: one bridge, no channels
    const ob = new Worker('/opfs-worker.js'), msgs = [];
    ob.onmessage = (e) => msgs.push(e.data);
    const c0 = await client(attach(ob, {}));
    R.legacy = await run(c0, [['mkdir', 'proto/leg'], ['open', 'proto/leg/a.txt', 1], ['write', 'hello'], ['close'], ['readdir', 'proto/leg'], ['open', 'proto/leg/a.txt'], ['read'], ['close'], ['release']]);
    await wait(500);
    R.legacyReady = msgs.some((m) => m && m.ready === true && m.ch === undefined);
    R.legacyChanged = msgs.filter((m) => m && m.t === 'opfs-changed').map((m) => m.rels.join(','));

    // ---- channels: two kernels on ONE bridge, scoped to different folders
    const sb = new Worker('/opfs-worker.js'), smsgs = [];
    sb.onmessage = (e) => smsgs.push(e.data);
    const pA = attach(sb, { ch: 1, scope: 'proto/A' }), pB = attach(sb, { ch: 2, scope: 'proto/B' });
    const cA = await client(pA), cB = await client(pB);
    R.mk = await run(cA, [['mkdir', ''], ['open', 'mine.txt', 1], ['write', 'from-A'], ['close']]);
    R.mkB = await run(cB, [['mkdir', ''], ['open', 'mine.txt', 1], ['write', 'from-B'], ['close']]);
    R.lsA = await run(cA, [['readdir', ''], ['open', 'mine.txt'], ['read']]);
    R.lsB = await run(cB, [['readdir', ''], ['open', 'mine.txt'], ['read']]);
    // A third channel, unscoped, writes a file that channel 1 (scope proto/A) holds open for writing.
    const cC = await client(attach(sb, { ch: 3, scope: '' }));
    R.holdA = await run(cA, [['open', 'shared.txt', 1], ['write', 'AAAA']]);           // stays open (writer)
    R.writeC = await run(cC, [['open', 'proto/A/shared.txt', 1], ['write', 'CC'], ['read'], ['close']]);
    R.readA = await run(cA, [['read']]);
    await wait(500);                         // change reports are batched (250ms debounce)
    R.chMsgs = [...new Set(smsgs.filter((m) => m && m.t === 'opfs-changed').map((m) => m.ch))].sort();
    // ---- detach channel 1 (it still holds shared.txt): an exclusive handle can be taken after
    sb.postMessage({ t: 'detach', ch: 1 });
    await wait(300);
    const fh = await (await (await root.getDirectoryHandle('proto')).getDirectoryHandle('A')).getFileHandle('shared.txt');
    const probe = `onmessage = async (e) => { try { const h = await e.data.createSyncAccessHandle(); h.close(); postMessage('ok'); } catch (err) { postMessage('ERR ' + err.name); } };`;
    const pwk = new Worker(URL.createObjectURL(new Blob([probe], { type: 'text/javascript' })));
    R.afterDetach = await new Promise((r) => { pwk.onmessage = (e) => r(e.data); pwk.postMessage(fh); });
    R.final = await (await fh.getFile()).text();
    // the detached channel answers nothing more, the others still work
    R.bStill = await run(cB, [['readdir', '']]);
    try { await root.removeEntry('proto', { recursive: true }); } catch (_) {}
    return R;
  });
  const L = res.legacy;
  check('legacy: mkdir + open(create) + write + close', L[0] === 0 && L[1][0] > 0 && L[2] === 5 && L[3] === 0, L);
  check('legacy: readdir lists the file', L[4] === 'a.txt', L);
  check('legacy: open reports the size, read returns the bytes and aux = size + 1', L[5][0] > 0 && L[5][1] === 5 && L[6][0] === 5 && L[6][1] === 6 && L[6][2] === 'hello', L);
  check('legacy: close + release answer 0', L[7] === 0 && L[8] === 0, L);
  check('legacy: ready message without a channel id', res.legacyReady, res);
  check('legacy: change reports arrive as before', res.legacyChanged.join(';').includes('proto/leg/a.txt'), res.legacyChanged);
  check('channels: each scoped channel lists only its own folder', res.lsA[0] === 'mine.txt' && res.lsB[0] === 'mine.txt', [res.lsA, res.lsB]);
  check('channels: and reads its own file', res.lsA[2][2] === 'from-A' && res.lsB[2][2] === 'from-B', [res.lsA, res.lsB]);
  check('channels: a file one channel holds for writing is written + read by another (no lock error)', res.writeC[0][0] > 0 && res.writeC[1] === 2 && res.writeC[2][2] === 'CCAA', res.writeC);
  check('channels: the holder reads the other channel\'s bytes', res.readA[0][2] === 'CCAA', res.readA);
  check('channels: change reports carry their channel ids', JSON.stringify(res.chMsgs) === '[1,2,3]', res.chMsgs);
  check('detach: the detached channel\'s writer is closed (an exclusive handle can be taken)', res.afterDetach === 'ok', res.afterDetach);
  check('detach: the file has the last bytes', res.final === 'CCAA', res.final);
  check('detach: other channels keep working', res.bStill[0] === 'mine.txt', res.bStill);
} catch (e) { failed++; console.log('  FAIL harness: ' + ((e && e.stack) || e)); }
finally { await browser.close(); server.close(); }
console.log(`\nopfs-bridge-protocol: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
