// The worker that runs one storage device. fs-page.js starts it; the first message says which: { kind, tag, ... }.
import { serveDevice, serveDeviceError } from './host/dist/virtio/remote.js';
import { fuseDevice } from './fs-fuse.js';
const KINDS = {
  opfs: async (o) => (await import('./fs-opfs.js')).opfsBackend(o),
  packages: async (o) => (await import('./fs-packages.js')).packagesBackend(o),
  remote: async (o) => { const { remoteBackend } = await import('./fs-remote.js'), m = await import(o.module); return remoteBackend(await m.default(o.options || {}), o); },
  'walios-bridge': async (o) => (await import('./fs-walios-bridge.js')).waliosBridgeBackend(o),
  'walios-image': async (o) => (await import('./fs-walios-image.js')).waliosImageBackend(o),
  // one device for all of a tab's conversations, a folder each (fs-walios-multi.js)
  // each conversation's bridge in a worker of its own (fs-walios-bridge-worker.js): one that waits holds up no other conversation
  'walios-bridges': async (o) => { const [{ multiBackend }, { bridgeInWorker }] = await Promise.all([import('./fs-walios-multi.js'), import('./fs-walios-bridge-worker.js')]); return multiBackend((so) => bridgeInWorker(so), { ...o, freshDirs: true, locks: true }); },
  'walios-images': async (o) => { const [{ multiBackend }, { waliosImageBackend }] = await Promise.all([import('./fs-walios-multi.js'), import('./fs-walios-image.js')]); return multiBackend((so) => waliosImageBackend(so), o); },
};
// Messages a backend has for the host (walios's 'bridge-dead', 'disk-changed', its notes...): { fs: 'event', m }
// Messages from the page that are not for the device protocol have `fs` in them: { fs: 'changed', path }, { fs: 'stats', id }
addEventListener('message', async function first(e) {
  removeEventListener('message', first); const o = e.data; o.emit = (m) => postMessage({ fs: 'event', m });
  try {
    if (o.before) await import(o.before);   // for tests
    let dev; const times = new Map();
    if (o.kind === 'disk') dev = { device: await (await import('./fs-disk.js')).diskDevice(o), backend: {} };
    else { const backend = await KINDS[o.kind](o); dev = { ...fuseDevice(backend, { tag: o.tag, writeback: o.writeback, trace: o.trace ? (op, ms) => { const t = times.get(op) || [0, 0]; t[0]++; t[1] += ms; times.set(op, t); } : null }), backend }; }
    addEventListener('message', async (m) => { const d = m.data; if (!d?.fs) return; let r;
      try { if (d.fs === 'changed') dev.backend.changed?.(d.path); if (d.fs === 'idle') await dev.backend.idle?.(); if (d.fs === 'call') r = await dev.backend.call?.(...d.args);
        if (d.fs === 'stats') r = { ops: [...(dev.stats?.ops || [])], maxAtOnce: dev.stats?.maxAtOnce, backend: dev.backend.stats, waiting: dev.waiting?.(), state: dev.backend.state?.(), ms: [...times].map(([k, [n, t]]) => [k, n, +(t / n).toFixed(3)]) }; } catch (x) { r = { error: String(x) }; }
      postMessage({ fs: 'answer', id: d.id, r }); });
    serveDevice(self, dev.device);
  } catch (err) { console.error('[fs] ' + o.kind + ': ' + (err.stack || err)); serveDeviceError(self, err); }
});
