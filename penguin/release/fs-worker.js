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
  // ... and the machine's scratch folder (/tmp of every conversation, fs-walios.js): add { sid: '.tmp', tmpFolder } -> browser storage (fs-opfs.js)
  'walios-images': async (o) => { const [{ multiBackend }, { waliosImageBackend }] = await Promise.all([import('./fs-walios-multi.js'), import('./fs-walios-image.js')]); return multiBackend((so) => (so.tmpFolder ? tmpBackend(so.tmpFolder) : waliosImageBackend(so)), o); },
};
// A machine's scratch folder in browser storage (<top>/<machine>): folders of machines that are gone (their tab closed; nobody holds
// fs-opfs.js's lock on them) are deleted first, so scratch files never outlive their tab for long. A folder's name starts with its
// time (base 36): one made in the last 2 minutes may be a tab that is starting now, before it holds its lock, and is left alone.
async function tmpBackend(folder) {
  const { opfsBackend } = await import('./fs-opfs.js'), i = folder.lastIndexOf('/'), top = folder.slice(0, i);
  try { let d = await navigator.storage.getDirectory(); for (const p of top.split('/').filter(Boolean)) d = await d.getDirectoryHandle(p, { create: true });
    const held = new Set(((await navigator.locks?.query())?.held || []).map((l) => l.name));
    for await (const n of d.keys()) if (top + '/' + n !== folder && !held.has('penguin-fs:' + top + '/' + n) && !(Date.now() - parseInt(n, 36) < 120000)) await d.removeEntry(n, { recursive: true }).catch(() => {});
  } catch (_) { /* leftovers stay; not worth failing the device for */ }
  return opfsBackend({ folder });
}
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
