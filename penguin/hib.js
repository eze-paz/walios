// Hibernation of idle tasks (notes/hibernate.md). The kernel vmlinux-hib.wasm (hib/build.sh) calls kernel.hib_wait where a switched-out
// task waits for a CPU (__switch_to). Without the option it is Atomics.wait, as the original instruction was.
// Option { hibernate: true | { ms, stacks } } (bootMachine, or globalThis.PENGUIN_HIBERNATE): the kernel with the import is loaded, and a
// kernel thread blocked there for `ms` (default 5000) gives up its worker:
//   1. Its stack (new Error().stack) must hold, between this import and start_fast, only kernel functions that Asyncify instrumented
//      (HIB_FUNCS, the same list hib/build.sh was given) and no other frame. Otherwise it keeps waiting, as without the option.
//   2. Asyncify unwinds it into the free part of its own kernel stack (128 KB; the frames' locals take a few hundred bytes), the kernel's
//      globals are saved, and its worker takes other work or ends, as an idle one does.
//   3. The page watches the task's state word (Atomics.waitAsync, or a 10 ms poll where there is none). When the scheduler gives the task
//      a CPU (or asks it for a remote access), an idle worker takes it: same entry, globals restored, Asyncify rewinds to this import.
// keep: true never hibernates (with stacks: only records them).
// stacks: true records the stack of every task blocked longer than ms (step 1 of the design), in the memory report (hib.stacks); 'log': also
// on the console of the page that booted the machine.
const STEP = 1000, RUNNING = 1, UNWINDING = 1, REWINDING = 2;
// the kernel functions on the stacks of idle kernel threads (notes/hibernate.md, step 1); hib/funcs.txt is the same list for the build
export const HIB_FUNCS = ['__switch_to', '__schedule', 'schedule', 'worker_thread', 'kthread_worker_fn', 'smpboot_thread_fn', 'devtmpfs_work_loop', 'devtmpfsd',
  'kswapd', 'khvcd', 'rcu_gp_kthread', 'kthreadd', 'kthread', 'task_entry_inner', 'task_entry'];
const FUNCS = new Set(HIB_FUNCS);
// On by default when the kernel with hib_wait is served (patch-hib.mjs sets HIB_DEFAULT then); false turns it off.
export const HIB_DEFAULT = false;
export const hibOptions = (o) => { if (o === undefined) o = HIB_DEFAULT; return o === true ? { ms: 5000 } : o && typeof o === 'object' ? { ms: 5000, ...o } : null; };

// --- a worker: the import. ctl (fleet workers only): { instance() the kernel instance, kthread() true while it runs a kernel thread,
// sleep(record) it is unwinding: start_fast posts the record once the entry returned }
export function hibWait(memory, opts, post, ctl) {
  const code = { ok: 0, 'not-equal': 1, 'timed-out': 2 };
  return (addr, expected, timeout) => {
    const i32 = new Int32Array(memory.buffer), at = addr >>> 2;
    if (ctl) { const x = ctl.instance().exports; if (x.asyncify_get_state?.() === REWINDING) { x.asyncify_stop_rewind(); ctl.woke(); } }
    if (!opts || timeout >= 0n) return code[Atomics.wait(i32, at, expected, timeout < 0n ? Infinity : Number(timeout) / 1e6)];
    for (let waited = 0, noted = false; ;) {
      const r = Atomics.wait(i32, at, expected, STEP); if (r !== 'timed-out') return code[r];
      waited += STEP; if (waited < opts.ms) continue;
      if (!noted && opts.stacks) { noted = true; post({ type: 'hib', what: 'stack', comm: comm(memory, addr - 16), stack: stackNow() }); }
      if (ctl && ctl.kthread() && !opts.keep && safe(stackNow())) return unwind(memory, ctl, addr);
      waited = -1e9;   // not safe: never asked again in this wait
    }
  };
}
// Every frame between this import and the worker's start_fast is an instrumented kernel function, and nothing else is: Chromium
// "at vmlinux.o.NAME (<url>:wasm-function[N]:0x..)", Firefox "vmlinux.o.NAME@<url>:wasm-function[N]:0x..", WebKit "NAME@vmlinux.o:wasm-function[N]"
// (vmlinux.o: the kernel's module name; programs have other names or none).
export function safe(stack) {
  const lines = stack.split('\n').map((l) => l.trim()).filter((l) => l && l !== 'Error');
  const isWasm = (l) => /wasm-function\[/.test(l), first = lines.findIndex(isWasm);
  if (first < 0) return false;
  let i = first, names = [];
  for (; i < lines.length && isWasm(lines[i]); i++) { const m = lines[i].match(/vmlinux\.o\.([\w.$]+?)[\s@(]/) || lines[i].match(/^([\w.$]+)@vmlinux\.o:wasm-function\[/); if (!m || !FUNCS.has(m[1])) return false; names.push(m[1]); }
  return names[0] === '__switch_to' && names[names.length - 1] === 'task_entry' && /start_fast/.test(lines[i] || '');
}
function unwind(memory, ctl, addr) {
  const x = ctl.instance().exports, u32 = new Uint32Array(memory.buffer), task = addr - 16, bottom = u32[(task + 56) >>> 2], sp = x.hib_g___stack_pointer.value >>> 0;
  const data = bottom + 1024, end = sp - 512; if (!(bottom && end > data + 4096 && sp - bottom <= 131072)) return 1;   // where the frames go: the free part of the task's own stack
  u32[data >>> 2] = data + 8; u32[(data + 4) >>> 2] = end;
  const globals = {}; for (const k of Object.keys(x)) if (k.startsWith('hib_g_')) globals[k] = x[k].value;
  ctl.sleep({ addr, data, globals, comm: comm(memory, task) });
  x.asyncify_start_unwind(data); return 0;
}
// start_fast: the entry returned. Was it the task unwinding?
export function hibUnwound(instance) { const x = instance.exports; if (x.asyncify_get_state?.() !== UNWINDING) return false; x.asyncify_stop_unwind(); return true; }
// start_fast with init.hib: the task's globals back, then the same entry rewinds it
export function hibRewind(instance, rec) { const x = instance.exports; for (const [k, v] of Object.entries(rec.globals)) x[k].value = v; x.asyncify_start_rewind(rec.data); }

const td = new TextDecoder();
export const comm = (memory, task) => td.decode(new Uint8Array(memory.buffer, task + 1124, 16).slice()).replace(/\0.*$/s, '');
export function stackNow() { const l = Error.stackTraceLimit; Error.stackTraceLimit = 1000; const s = new Error().stack; Error.stackTraceLimit = l; return s; }

// a stack in short: kernel functions by name, other wasm functions as #index, JavaScript as js:name
export const frames = (stack) => stack.split('\n').map((l) => l.trim()).filter((l) => l && l !== 'Error' && !/stackNow/.test(l)).map((l) => { let m = l.match(/vmlinux\.o\.([\w.$]+?)[\s@(]/) || l.match(/^([\w.$]+)@vmlinux\.o:wasm-function\[/); if (m) return m[1];
  if ((m = l.match(/wasm-function\[(\d+)\]/))) return '#' + m[1]; m = l.match(/^(?:at )?([^\s@(]*)/); return 'js:' + (m[1] || '?'); });

// --- the page (index.js's fleet): what the workers report; sleeping tasks are watched and handed to a worker when they wake
export function hibPage(base, start) {
  const stacks = new Map(), sleeping = new Map(), memory = base.memory; let slept = 0, woken = 0, poll = null;
  const wake = (rec) => { if (!sleeping.delete(rec.addr)) return; woken++; rec.tWake = performance.now() + performance.timeOrigin; start({ type: 'init', fleet: true, fn: rec.fn, arg: rec.arg, user: null, copy: false, vfork: false, spawn_wait: null, hib: rec }); };
  const view = () => { memory.grow(0); return new Int32Array(memory.buffer); };   // another worker may have enlarged it
  const watch = (rec) => {
    sleeping.set(rec.addr, rec); const i32 = view();
    if (typeof Atomics.waitAsync === 'function') { const w = Atomics.waitAsync(i32, rec.addr >>> 2, -1); if (!w.async) wake(rec); else w.value.then(() => wake(rec)); return; }
    poll ??= setInterval(() => { const v = view(); for (const r of [...sleeping.values()]) if (Atomics.load(v, r.addr >>> 2) !== -1) wake(r); if (!sleeping.size) { clearInterval(poll); poll = null; } }, 10);
  };
  globalThis.__penguinHib = () => ({ sleeping: sleeping.size, slept, woken, wakeMs: lat.length ? { n: lat.length, median: +[...lat].sort((a, b) => a - b)[lat.length >> 1].toFixed(2), max: +Math.max(...lat).toFixed(2) } : null, names: [...sleeping.values()].map((r) => r.comm).join(' '), stacks: [...stacks.entries()].map(([k, n]) => n + 'x ' + k) });
  const lat = [];   // ms from the page seeing the task's state change to the task running again in __switch_to
  return (m) => {
    if (m.what === 'woke') { lat.push(m.ms); if (lat.length > 1000) lat.shift(); return; }
    if (m.what === 'stack') { const k = m.comm + '\n' + m.stack; if (base.hib?.stacks === 'log' && !stacks.has(k)) { const s = m.comm + ': ' + frames(m.stack).join(' < '); for (let i = 0; i < s.length; i += 240) console.log('[hib] ' + (i ? '+ ' : '') + s.slice(i, i + 240)); } stacks.set(k, (stacks.get(k) || 0) + 1); }
    else if (m.what === 'sleep') { slept++; watch(m.rec); }
  };
}
