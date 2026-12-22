// How x11-live.mjs and launch-shell.mjs serve their files for a fast launch (notes/launch.md):
// - gzip on the wire (Content-Encoding: the browser unpacks it, compileStreaming still streams), packed once and kept in bin/blk/gz/ by content;
// - bytes with a version in their URL (the image, programs) are immutable: a second visit takes them from the browser's cache;
// - files without one (the kernel, scripts) carry an ETag: a second visit asks and gets 304, no body.
// RATE=<Mbit/s>: all bodies share one link of that speed (to measure a launch over a network from this Mac's 127.0.0.1). GZ=0 sends everything as it is; NOCACHE=1 sends everything with no-store (the old way, for comparisons).
import fs from 'node:fs'; import zlib from 'node:zlib'; import crypto from 'node:crypto'; import path from 'node:path';
const dir = new URL('bin/blk/gz/', import.meta.url), packed = new Map(), GZ = process.env.GZ !== '0', NOCACHE = !!process.env.NOCACHE;
export const version = (b) => crypto.createHash('sha1').update(b).digest('hex').slice(0, 16);
// the gzip of b, kept on disk by content: level 6, the size/time balance (the image packs in ~3 s once)
export function gz(b, v = version(b)) { let g = packed.get(v); if (g) return g; const f = new URL(v + '.gz', dir);
  if (fs.existsSync(f)) g = fs.readFileSync(f); else { g = zlib.gzipSync(b, { level: 6 }); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, g); }
  packed.set(v, g); return g; }
// bytes sent with a body (not 304s), for t-launch.mjs: GET /__sent on either server
export const sent = { bytes: 0, files: 0 };
const RATE = +(process.env.RATE || 0) * 125000; let linkFree = 0;   // bytes per ms... per second here; linkFree: when the link has sent all it was given
function body(r, b) { if (!RATE) return r.end(b); let o = 0; const next = () => { if (o >= b.length) return r.end(); const n = Math.min(65536, b.length - o), now = Date.now(); linkFree = Math.max(now, linkFree) + n / RATE * 1000;
  const part = b.subarray(o, o + n); o += n; setTimeout(() => { r.write(part); next(); }, Math.max(0, linkFree - now)); }; next(); }
const wantsGz = (q, type) => GZ && /\bgzip\b/.test(q.headers['accept-encoding'] || '') && !/^image\/|\/gzip$/.test(type || '');   // images and .gz files are packed already
// bytes: immutable when the URL has a version (?v=), else an ETag of their content
export function sendBytes(q, r, b, head, { type = 'application/octet-stream', immutable = /[?&]v=/.test(q.url) } = {}) {
  const v = version(b), h = { ...head, 'Content-Type': type, Vary: 'Accept-Encoding' };
  if (NOCACHE) h['Cache-Control'] = 'no-store'; else if (immutable) h['Cache-Control'] = 'public, max-age=31536000, immutable'; else { h['Cache-Control'] = 'no-cache'; h.ETag = '"' + v + '"'; if (q.headers['if-none-match'] === h.ETag) { r.writeHead(304, h); return r.end(); } }
  if (wantsGz(q, type) && b.length > 1024) { const g = gz(b, v); sent.bytes += g.length; sent.files++; r.writeHead(200, { ...h, 'Content-Encoding': 'gzip', 'Content-Length': g.length }); return body(r, g); }
  sent.bytes += b.length; sent.files++; r.writeHead(200, { ...h, 'Content-Length': b.length }); body(r, b); }
// a file: its bytes are read once per change (size and time), then as sendBytes
const files = new Map();
export function sendFile(q, r, f, head, type) { const s = fs.statSync(f), k = f + ' ' + s.size + ' ' + s.mtimeMs; let b = files.get(f);
  if (!b || b.k !== k) { b = { k, d: fs.readFileSync(f) }; files.set(f, b); } sendBytes(q, r, b.d, head, { type: type || 'application/octet-stream', immutable: false }); }
export const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
export const typeOf = (f) => types[path.extname(f)] || 'application/octet-stream';
