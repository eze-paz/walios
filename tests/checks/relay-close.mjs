// The relay lets go of a client that is gone, however it went: a close frame, a reset, or just the end of the
// connection. The last one (Safari's engine when it quits) kept the socket, and the client's connections, for good.
//   node tests/checks/relay-close.mjs [folder of another wisp.js]
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
process.env.WISP_ENABLED = '1';
const dir = path.resolve(process.argv[2] || path.join(import.meta.dirname, '..', '..', 'network'));
const { attachWisp } = createRequire(import.meta.url)(path.join(dir, 'wisp.js'));
const srv = http.createServer(); attachWisp(srv, {});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const open = () => new Promise((r) => srv.getConnections((_, n) => r(n)));
const ways = { 'a close frame': (c) => c.write(Buffer.from([0x88, 0x80, 0, 0, 0, 0])), 'a reset': (c) => c.resetAndDestroy(), 'the end of the connection': (c) => c.end() };
let bad = 0;
for (const [name, leave] of Object.entries(ways)) {
  const c = net.connect(srv.address().port, '127.0.0.1'), before = await open(); c.on('error', () => {});
  c.write('GET /wisp HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: abc\r\n\r\n');
  await new Promise((r) => c.once('data', r)); leave(c);
  let n; for (let i = 0; i < 40 && (n = await open()) > before; i++) await new Promise((r) => setTimeout(r, 50));
  console.log((n > before ? '  FAIL ' : '  ok   ') + name); if (n > before) bad++;
}
process.exit(bad ? 1 : 0);
