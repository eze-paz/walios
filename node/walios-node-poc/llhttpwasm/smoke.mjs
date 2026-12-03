// smoke.mjs <llhttp.wasm>: llhttp-binding.js over the built wasm -- a request, a chunked
// response split byte by byte, and the errors node's tests expect (bare CR, two
// Content-Lengths, header overflow).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert';
const require = createRequire(import.meta.url);
const { makeLlhttpBinding } = require('../llhttp-binding.js');
const B = makeLlhttpBinding({ Buffer }, { wasmBytes: readFileSync(process.argv[2]), getBuffer: () => Buffer });
const { HTTPParser } = B;
const mk = (type, max) => {
  const p = new HTTPParser(); const ev = [];
  p[HTTPParser.kOnHeadersComplete] = (maj, min, h, method, url, code, msg, up, ka) => { ev.push({ maj, min, h, method: method === undefined ? undefined : B.methods[method], url, code, msg, up, ka }); return 0; };
  p[HTTPParser.kOnBody] = (b) => ev.push({ body: b.toString() });
  p[HTTPParser.kOnMessageComplete] = () => ev.push('done');
  p.initialize(type, {}, max || 0, 0);
  return { p, ev };
};
{
  const { p, ev } = mk(HTTPParser.REQUEST);
  const r = p.execute(Buffer.from('POST /x?y HTTP/1.1\r\nHost: a\r\nContent-Length: 3\r\n\r\nabc'));
  assert.strictEqual(r, 53);
  assert.strictEqual(ev[0].method, 'POST'); assert.strictEqual(ev[0].url, '/x?y'); assert.deepStrictEqual(ev[0].h, ['Host', 'a', 'Content-Length', '3']);
  assert.deepStrictEqual(ev.slice(1), [{ body: 'abc' }, 'done']);
}
{
  const { p, ev } = mk(HTTPParser.RESPONSE);
  for (const c of Buffer.from('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n')) p.execute(Buffer.from([c]));
  assert.strictEqual(ev[0].code, 200); assert.strictEqual(ev[0].msg, 'OK');
  assert.strictEqual(ev.filter((e) => e.body).map((e) => e.body).join(''), 'abc'); assert.strictEqual(ev.at(-1), 'done');
}
{
  const { p } = mk(HTTPParser.REQUEST);
  const e = p.execute(Buffer.from('GET / HTTP/1.1\rHost: a\r\n\r\n'));
  assert.ok(e instanceof Error); assert.strictEqual(e.message, 'Parse Error'); console.log('bare CR:', e.code, e.reason, e.bytesParsed);
}
{
  const { p } = mk(HTTPParser.RESPONSE);
  const e = p.execute(Buffer.from('HTTP/1.1 200 OK\r\nContent-Length: 1\r\nContent-Length: 2\r\n\r\n'));
  assert.ok(e instanceof Error); console.log('two content-lengths:', e.code, e.reason);
}
{
  const { p } = mk(HTTPParser.REQUEST, 64);
  const e = p.execute(Buffer.from('GET / HTTP/1.1\r\nX: ' + 'a'.repeat(100) + '\r\n\r\n'));
  assert.strictEqual(e.code, 'HPE_HEADER_OVERFLOW'); console.log('overflow:', e.code, e.reason);
}
{ // a throwing callback surfaces at execute()
  const { p } = mk(HTTPParser.REQUEST);
  p[HTTPParser.kOnHeadersComplete] = () => { throw new Error('boom'); };
  assert.throws(() => p.execute(Buffer.from('GET / HTTP/1.1\r\n\r\n')), /boom/);
}
console.log('llhttp smoke OK');
