// HOOK=./fs-hook.mjs for run-chrome.mjs: boots with storage devices. Settings come from the environment:
//   FS     JSON list of storage() options (fs-page.js), for example '[{"kind":"opfs","tag":"home","folder":"home"}]'
//   BOOTS  how often to boot; the page is reloaded in between, and the same script runs again ($BOOT is 1, 2, ...)
//   ROOTFILES  a=b,c=d: more files for the initramfs; FILES the same, with only busybox besides
//   SMALL  1: only busybox in the initramfs (no Python), to see what an empty start costs
//   WHEN   JavaScript in the page, run when the output first contains a line "@page <name>": a function of (name, st, out) per boot
//   PROFILE  a browser profile folder to keep and use again, so that a later run finds the files (default: a new one, deleted at the end)
// The browser gets a profile on disk, because a private window keeps OPFS in memory and answers much faster than a user's browser.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { rootfs } from './rootfs.mjs';
// remote.mjs passes on the settings it finds written like this: process.env.FS process.env.BOOTS process.env.ROOTFILES process.env.FILES process.env.SMALL process.env.WHEN process.env.STATS process.env.DELAY process.env.PROFILE
const E = process.env, prof = E.PROFILE || fs.mkdtempSync(path.join(os.tmpdir(), 'penguin-fs-')); process.on('exit', () => { if (!E.PROFILE) try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} });
let late;
export const launch = (B) => B.launchPersistentContext(prof, { headless: true }).then((b) => { late = setTimeout(() => { const pg = b.pages().at(-1); if (E.STATS && pg) report(pg, 1); }, (+(E.TMO || 100) - 2) * 1000); return b; });
const extra = (E.FILES || '').split(',').filter(Boolean).map((p) => { const [a, b] = p.split('='); return { path: b, data: fs.readFileSync(a) }; });
export const files = (E.ROOTFILES || '').split(',').filter(Boolean).map((p) => { const [a, b] = p.split('='); return { path: b, data: fs.readFileSync(a) }; });   // added to the usual initramfs
export const init = (script) => (E.SMALL || extra.length ? rootfs(script, extra) : null);
export const page = `
const { storage } = await import('/fs-page.js'); window.__st = {}; window.__boots = (+sessionStorage.boots || 0) + 1; sessionStorage.boots = window.__boots;
window.__plugins = async () => { const t = performance.now(), l = []; for (const o of ${E.FS || '[]'}) l.push(storage(o).then((s) => { window.__st[o.tag || o.kind] = s; return s.device; })); const r = await Promise.all(l); window.__storageMs = performance.now() - t; return r; };
const when = ${E.WHEN || 'null'}; if (when) { const did = new Set(); setInterval(() => { for (const m of (window.__out || '').matchAll(/^@page (\\w+)/gm)) if (!did.has(m[1])) { did.add(m[1]); Promise.resolve(when(m[1], window.__st)).then((x) => x !== undefined && console.log('[out] page ' + m[1] + ': ' + JSON.stringify(x)), (e) => console.log('[out] page ' + m[1] + ' FAILED ' + e)); } }, 20); }
`;
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
// A fake remote store at /fs-api/: files in memory. Names decide what goes wrong: slow (2 s), hang (never answers), denied (403), full (507 on writing), broken (500),
// flaky (503 twice, then fine), cut (the connection is dropped). DELAY=ms: every answer takes that long.
const F = new Map([['', null], ['docs', null], ['docs/hello.txt', mk('hello from far away\n')], ['big.bin', mk(Buffer.alloc(20 << 20, 'abcdefghij'))], ['slow.txt', mk('finally\n')], ['hang.txt', mk('x')], ['denied.txt', mk('x')], ['broken.txt', mk('x')], ['flaky.txt', mk('third time lucky\n')], ['cut.txt', mk('x')], ['many', null], ['denied', null], ...Array.from({ length: 300 }, (_, i) => ['many/' + i, mk('' + i)])]);
let changes = [], asking = [], flaky = 0, revs = 1; const inUse = { now: 0, max: 0 }; function mk(b) { return { b: Buffer.from(b), mtime: 1.6e12, rev: 'r' + (globalThis.__r = (globalThis.__r || 0) + 1) }; }
const tell = (p) => { changes.push(p); for (const f of asking.splice(0)) f(); };
async function api(q, r, H) { const u = new URL(q.url, 'http://x'), op = u.pathname.slice(8), p = u.searchParams.get('p') || '', say = (c, b, h) => { r.writeHead(c, { ...H, ...h }); r.end(typeof b === 'object' && !Buffer.isBuffer(b) ? JSON.stringify(b) : b); }, info = (n, f) => ({ name: n.split('/').pop(), dir: !f, size: f?.b.length, mtime: f?.mtime, rev: f?.rev });
  if (op === 'changes') { const n = +u.searchParams.get('since'); if (n < changes.length) return say(200, { n: changes.length, paths: changes.slice(n) }); const f = () => say(200, { n: changes.length, paths: changes.slice(n) }); asking.push(f); return; }
  const parts = []; for await (const c of q) parts.push(c); const body = Buffer.concat(parts), name = p.split('/').pop(), data = op === 'read' || op === 'write' || op === 'list'; if (op === 'elsewhere') { F.set(p, { ...mk(body), mtime: Date.now() }); tell(p); return say(200, 'ok'); } if (op === 'usage') return say(200, inUse);
  inUse.max = Math.max(inUse.max, ++inUse.now); try { if (+E.DELAY) await new Promise((r) => setTimeout(r, +E.DELAY)); if (data) { if (name.startsWith('slow')) await new Promise((r) => setTimeout(r, 2000)); if (name.startsWith('hang')) return; if (name.startsWith('denied')) return say(403, ''); if (name.startsWith('broken')) return say(500, ''); if (name.startsWith('cut')) return q.socket.destroy(); if (name.startsWith('flaky') && flaky++ < 2) return say(503, ''); if (op === 'write' && name.startsWith('full')) return say(507, ''); }
    const f = F.get(p), have = F.has(p), kids = (d) => [...F.keys()].filter((k) => k && (d ? k.startsWith(d + '/') && !k.slice(d.length + 1).includes('/') : !k.includes('/')));
    if (op === 'stat') return say(200, have ? info(p, f) : 'null'); if (op === 'list') return have && !f ? say(200, kids(p).map((k) => info(k, F.get(k)))) : say(404, '');
    if (op === 'write') { if (!F.has(p.split('/').slice(0, -1).join('/'))) return say(404, ''); const g = { b: body, mtime: Date.now(), rev: 'w' + revs++ }; F.set(p, g); return say(200, info(p, g)); }
    if (op === 'mkdir') { if (have) return say(409, ''); F.set(p, null); return say(200, ''); } if (!have) return say(404, '');
    if (op === 'read') { const m = /bytes=(\d+)-(\d+)/.exec(q.headers.range); return say(206, f.b.subarray(+m[1], +m[2] + 1)); }
    if (op === 'remove') { if (!f && kids(p).length) return say(412, ''); F.delete(p); return say(200, ''); }
    if (op === 'rename') { const to = u.searchParams.get('to'); for (const k of [...F.keys()]) if (k === p || k.startsWith(p + '/')) { F.set(to + k.slice(p.length), F.get(k)); F.delete(k); } return say(200, ''); } say(400, ''); } finally { inUse.now--; } }
export function serve(q, r, p, H) {
  if (p.startsWith('/fs-api/')) { api(q, r, H).catch((e) => { console.log('[fake store] ' + e); try { r.writeHead(500); r.end(); } catch {} }); return true; }
  const m = /^\/(fs-[\w-]+\.m?js|t-fs[\w-]*\.js|bin\/[\w.\/-]+)$/.exec(p); if (!m || !fs.existsSync(m[1])) return false;
  const size = fs.statSync(m[1]).size, range = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range || ''), a = range ? +range[1] : 0, b = range && range[2] ? Math.min(+range[2], size - 1) : size - 1;
  r.writeHead(range ? 206 : 200, { ...H, 'Content-Type': types[path.extname(p)] || 'application/octet-stream', 'Content-Length': b - a + 1, 'Accept-Ranges': 'bytes', ...(range ? { 'Content-Range': `bytes ${a}-${b}/${size}` } : {}) }); fs.createReadStream(m[1], { start: a, end: b }).pipe(r); return true;
}
const report = async (pg, n) => { const s = await pg.evaluate(async () => ({ ms: Math.round(window.__storageMs), boot: Math.round(window.__boot), st: Object.fromEntries(await Promise.all(Object.entries(window.__st).map(async ([k, s]) => [k, await Promise.race([s.stats(), new Promise((r) => setTimeout(() => r('no answer'), 3000))])]))) })).catch((e) => ({ e: String(e).slice(0, 200) })); if (E.STATS) console.log('[fs] boot ' + n + ' ' + JSON.stringify(s)); };
export async function after({ pg, TMO }) {
  clearTimeout(late);
  await report(pg, 1); for (let i = 2; i <= +(E.BOOTS || 1); i++) { console.log(await pg.evaluate(() => window.__out)); await pg.reload(); try { await pg.waitForFunction(() => window.__done, null, { timeout: TMO, polling: 250 }); } finally { await report(pg, i); } }
}
