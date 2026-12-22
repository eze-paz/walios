// The interrupt bell (pg-keylat). A program running its own code on one of Linux's CPUs enters Linux only at a system call or when it is
// poked (its loop-check word: pool.js poke, to-block.js). The swap worker pokes running programs every 10 ms. So an interrupt for a CPU that
// runs a program waited up to 10 ms: another CPU waking a task there (the reschedule IPI), a device. With every CPU busy, a key typed into
// xfce4-terminal waited for several such ticks on its way (X server, terminal, shell): 70 ms instead of 5 (notes/keylat.md).
// This worker looks at each CPU's pending-interrupt word (irq_pending.summary in arch/wasm/kernel/irq.c, which trigger_irq_for_cpu sets)
// once a millisecond while programs run, and pokes the running programs when one is set; they enter Linux, which takes the interrupt.
// It sleeps with the swap worker when no program runs (pool QUIET, BELL), and does not wait on the kernel's words, so an idle CPU's wake-up
// is never delayed by it. Started by bootMachine({ pool }) (patch-bell.mjs); off when the kernel's code does not have the expected shape.
import { Pool } from './pool.js';
const QUIET = 21, BELL = 22, POLL = 1;

// Where the words are, read from vmlinux.wasm's code: trigger_irq_for_cpu(cpu, irq) begins with
//   i32.const <irq_pending>; call <__percpu_section_remap>; i32.const <__per_cpu_offset>; local.get 0; i32.const 2; i32.shl; i32.add; i32.load
// and __percpu_section_remap(addr) looks addr up in a table of n entries {start, end, new start} (i32.const -12n; local.set 1; ... loads at <end of table> + local 1).
export function irqAddrs(b) {
  try {
    let p = 8; const u = () => { let r = 0, s = 0, x; do { x = b[p++]; r += (x & 127) * 2 ** s; s += 7; } while (x & 128); return r; };
    const sl = () => { let r = 0, s = 0, x; do { x = b[p++]; r |= (x & 127) << s; s += 7; } while (x & 128); if (s < 32 && x & 64) r |= -1 << s; return r; };
    const mod = new WebAssembly.Module(b), nimp = WebAssembly.Module.imports(mod).filter((i) => i.kind === 'function').length;
    let code = 0, fi = -1;
    while (p < b.length) { const id = b[p++], len = u(), end = p + len;
      if (id === 7) { const n = u(); for (let i = 0; i < n; i++) { const l = u(), nm = new TextDecoder().decode(b.subarray(p, p + l)); p += l; const k = b[p++], ix = u(); if (k === 0 && nm === 'trigger_irq_for_cpu') fi = ix; } }
      if (id === 10) code = p; p = end; }
    const body = (f) => { p = code; u(); for (let i = 0; i < f - nimp; i++) { const l = u(); p += l; } const l = u(), e = p + l, nl = u(); for (let i = 0; i < nl; i++) { u(); p++; } return e; };
    if (fi < 0 || !code) return null;
    body(fi); const op = (x) => b[p++] === x;
    if (!op(0x41)) return null; const sym = sl() >>> 0; if (!op(0x10)) return null; const remapFn = u();
    if (!op(0x41)) return null; const offsets = sl() >>> 0;
    if (!(op(0x20) && op(0) && op(0x41) && op(2) && op(0x74) && op(0x6a) && op(0x28))) return null;
    const e = body(remapFn); if (!op(0x41)) return null; const n = -sl(); if (!(op(0x21) && op(1)) || n <= 0 || n % 12) return null;
    // the first `local.get 1; i32.const X; i32.add; i32.load` is the start field: the table is n bytes before X
    for (; p < e - 6; p++) if (b[p] === 0x20 && b[p + 1] === 1 && b[p + 2] === 0x41) { p += 3; const x = sl() >>> 0; if (b[p] === 0x6a && b[p + 1] === 0x28) return { sym, offsets, table: x - n, entries: n / 12 }; p -= 3; }
    return null;
  } catch { return null; }
}

// main side: bootMachine calls it with the pool, the kernel's memory and irqAddrs(vmlinux bytes); returns { stop }
export function startBell({ pool, memory, irq, cpus }) {
  if (!pool || !irq || globalThis.PENGUIN_NOBELL) return null;
  const msg = { pool, memory, irq, cpus }, url = new URL(import.meta.url); url.search = '?bell';
  if (typeof Worker === 'function') { const w = new Worker(url, { type: 'module' }); w.postMessage(msg); return { stop: () => w.terminate() }; }
  let w = null, stopped = false; import('node:worker_threads').then(({ Worker: W }) => { if (stopped) return; w = new W(url); w.unref(); w.postMessage(msg); });
  return { stop: () => { stopped = true; w?.terminate(); } };
}

function ring({ pool, memory, irq, cpus }) {
  const P = new Pool(pool), c = new Int32Array(pool.ctl);
  const words = () => { const u = new Uint32Array(memory.buffer); let a = irq.sym;
    for (let i = 0; i < irq.entries; i++) { const t = (irq.table >>> 2) + 3 * i; if (u[t] <= irq.sym && irq.sym < u[t + 1]) { a = u[t + 2] + irq.sym - u[t]; break; } }
    const r = []; for (let k = 0; k < cpus; k++) r.push((a + u[(irq.offsets >>> 2) + k]) >>> 2); return r; };
  let w = null, i32 = null;
  for (;;) { const bell = Atomics.load(c, BELL);
    if (Atomics.load(c, QUIET)) { Atomics.wait(c, BELL, bell); continue; }   // no program runs: nothing to poke (the next one to run rings BELL)
    Atomics.wait(c, BELL, bell, POLL);
    if (!i32 || i32.buffer !== memory.buffer) { i32 = new Int32Array(memory.buffer); w = null; }
    w ||= words();   // the per-CPU offsets are set while Linux brings its CPUs up; read again until each CPU has its own word
    if (new Set(w).size < w.length) { w = null; continue; }
    let set = false; for (const a of w) if (Atomics.load(i32, a) | Atomics.load(i32, a + 1)) { set = true; break; }
    if (set) P.tickAll(); }
}

if (new URL(import.meta.url).search === '?bell') {
  if (globalThis.process?.versions?.node) { const { parentPort } = await import('node:worker_threads'); parentPort.once('message', ring); } else self.onmessage = (e) => ring(e.data);
}
