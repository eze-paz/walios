// Runs walios's unchanged kernel/opfs-worker.js in a Node worker thread, on Penguin's stand-in for OPFS (t-fs-fake.js): for fs-walios-test-node.mjs.
import { parentPort } from 'node:worker_threads';
import fs from 'node:fs';
const { install } = await import('./t-fs-fake.js');
install();
{ // the stand-in's File has no slice() and text(), which opfs-worker.js uses: added here
  const d = await navigator.storage.getDirectory(), fh = await d.getFileHandle('.probe', { create: true }), P = Object.getPrototypeOf(fh), g0 = P.getFile;
  P.getFile = async function () { const f = await g0.call(this); f.slice = (s = 0, e = f.size) => ({ arrayBuffer: async () => (await f.arrayBuffer()).slice(s, e) }); f.text = async () => new TextDecoder().decode(await f.arrayBuffer()); return f; };
  await d.removeEntry('.probe');
}
globalThis.self = globalThis;
globalThis.postMessage = (m) => parentPort.postMessage(m);
const src = fs.readFileSync(new URL('../kernel/opfs-worker.js', import.meta.url), 'utf8');
new Function(src)();
parentPort.on('message', (data) => self.onmessage({ data }));
parentPort.postMessage({ loaded: true });
