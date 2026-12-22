// Storage for a page that boots Penguin:   const opfs = await storage({ kind: 'opfs', tag: 'home', folder: 'home' });
//   bootMachine({ plugins: [..., opfs.device] })   then in Linux:   mount -t virtiofs home /root
// Every device has its own worker, so neither the page nor another device waits for it.
import { workerDevice } from './host/dist/virtio/remote.js';
export async function storage(options) {
  const w = new Worker(new URL('./fs-worker.js', import.meta.url), { type: 'module', name: 'fs-' + (options.tag || options.kind) }); const { transfer, onEvent, ...o } = options; w.postMessage(o, transfer || []);
  const waiting = new Map(); let next = 1; w.addEventListener('message', (e) => { if (e.data?.fs === 'event') { onEvent?.(e.data.m); return; } if (e.data?.fs === 'answer') { waiting.get(e.data.id)?.(e.data.r); waiting.delete(e.data.id); } });
  const ask = (m) => new Promise((r) => { const id = next++; waiting.set(id, r); w.postMessage({ ...m, id }); });
  const device = await workerDevice(w);
  return { device, worker: w, changed: (path) => ask({ fs: 'changed', path }), stats: () => ask({ fs: 'stats' }), idle: () => ask({ fs: 'idle' }), call: (...args) => ask({ fs: 'call', args }) };
}
