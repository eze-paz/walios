// Compiled shared libraries, kept for the tab: a library is compiled (and converted for the shared memory, to-block.js) once,
// and the WebAssembly.Module goes to every worker, which then only instantiates it.
// Key: the path and what statx says of the file (device, inode, size, change time in ns), so a changed or replaced file is
// compiled again. Sharing goes through the worker fleet (fast.js: 'fast_lib' to the page, 'lib' to every worker, and the
// list for workers made later); without it (Node, a host without fast.js) each worker keeps its own.
const own = (globalThis.__penguinLd ||= new Map());
export const ldCache = {
  get: (k) => own.get(k),
  put: (k, v) => { own.set(k, v); try { globalThis.__penguinLdShare?.(k, v); } catch { /* kept here only */ } },
  add: (k, v) => { own.set(k, v); },   // from another worker
  size: () => own.size,
};
