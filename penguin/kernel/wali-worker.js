// Penguin's kernel/wali-worker.js: walios's kernel messages, answered by the real Linux kernel. Two ways to use it:
//  - as walios's per-conversation worker, unchanged for the host (new Worker('.../wali-worker.js')): it boots a Linux of its own
//    and serves that one conversation (simple, but one Linux per conversation);
//  - through tab.js (PenguinTab.kernel() or PenguinTab.patch()): one Linux for the whole tab, each conversation a session of it.
// Both run machine.js; see notes/core.md.
(() => {
  const q = []; let s = null, failed = null;
  self.onmessage = (e) => { if (s) s.handle(e.data); else if (failed) fail(e.data); else q.push(e.data); };
  const fail = (m) => { if (m && m.t === 'run') { self.postMessage({ t: 'out', fd: 2, s: '[host] fatal: Linux did not start: ' + failed + '\n' }); self.postMessage({ t: 'exit', code: 127, ms: 0, syscalls: 0, procs: 0 }); } };
  import(new URL('./node-host.js', self.location.href).href).then(() => import(new URL('./machine.js', self.location.href).href))
    .then(async ({ startMachine }) => startMachine({ post: (m) => self.postMessage(m), plugs: await (await import(new URL('./walios-plugs.js', self.location.href).href)).wiredPlugs() }))
    .then((M) => { s = M.session('one', (m, tr) => self.postMessage(m, tr || [])); for (const m of q) s.handle(m); q.length = 0; },
      (e) => { failed = String((e && e.message) || e); for (const m of q) fail(m); q.length = 0; });
})();
