// Minimal host API for /app-sync.html. The full application and its workspace
// synchronizer are deliberately not loaded in this document.
(function () {
  'use strict';
  // No workspace event handlers are installed by this transport-only host.
  window.Sandpie = {events: { on() {}, emit() {} },
    registerSyncProvider(provider) { this._provider = provider; },
    syncProvider() { return this._provider || null; },
  };
  async function file(path, create = false) {
    const parts = String(path).replace(/^\/+|\/+$/g, '').split('/');
    const name = parts.pop();
    let dir = await navigator.storage.getDirectory();
    for (const part of parts) dir = await dir.getDirectoryHandle(part, { create });
    return await dir.getFileHandle(name, { create });
  }
  window.opfs = window.Sandpie.opfs = {
    async exists(path) { try { await file(path); return true; } catch (_) { return false; } },
    async readBytes(path) { return new Uint8Array(await (await (await file(path)).getFile()).arrayBuffer()); },
    async write(path, bytes) {
      const w = await (await file(path, true)).createWritable();
      try { await w.write(bytes); } finally { await w.close(); }
    },
    async remove(path) {
      const parts = String(path).replace(/^\/+|\/+$/g, '').split('/');
      const name = parts.pop();
      let dir = await navigator.storage.getDirectory();
      for (const part of parts) dir = await dir.getDirectoryHandle(part);
      await dir.removeEntry(name);
    },
  };
})();
