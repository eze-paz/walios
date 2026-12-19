// What run-chrome.mjs and run-node.mjs load with NET=1: test servers, a relay, and what Linux and the page need for them.
//   NET=1 with net-relay.mjs's relay, NET=walios with walios's own relay, NET=none: no relay runs.   NETPAGE=<file>: JavaScript run in the page (or
//   in Node) once Linux has started, as the body of an async function (net, machine); what it returns is printed at the end.
import fs from 'node:fs'; import { startRelay } from './net-relay.mjs'; import { startServers } from './net-testservers.mjs';
export async function netHook() {
  // Playwright stops with an assertion of its own when a worker in Firefox opens a WebSocket.
  process.on('uncaughtException', (e) => { if (/_onWebSocket/.test(e.stack)) return; console.log(e.stack); process.exit(1); });
  const mode = process.env.NET, s = await startServers(), relay = mode === 'none' ? { url: 'ws://127.0.0.1:1/wisp', seen: {}, close() {} } : await startRelay({ ...s, real: mode === 'walios', streams: 32 });
  // NETCFG='{"wisp":"sab"}': through walios's own kernel/wisp-worker.js, started by the page; names then go to 1.1.1.1, as on walios
  const extra = JSON.parse(process.env.NETCFG || '{}'), sab = extra.wisp === 'sab'; if (sab && !extra.wispWorker) extra.wispWorker = '/walios/kernel/wisp-worker.js';
  const files = [sab ? { path: 'etc/resolv.conf', data: 'nameserver 1.1.1.1\n' } : { path: 'etc/resolv.conf', link: '/proc/net/pnp' }, { path: 'etc/hosts', data: '127.0.0.1\tlocalhost\n' }, { path: 'root/ca.pem', data: s.ca }, ...fs.readdirSync('.').filter((f) => /^t-net.*\.(py|sh)$/.test(f)).map((f) => ({ path: 'root/' + f, data: fs.readFileSync(f) }))];
  return { files, cfg: { relay: relay.url, ...extra }, page: process.env.NETPAGE ? 'const RELAY = ' + JSON.stringify(relay.url) + ';\n' + fs.readFileSync(process.env.NETPAGE, 'utf8') : '', report: () => '[relay] ' + JSON.stringify({ ...relay.seen, ...s.stat }), close() { relay.close(); s.close(); } };
}
