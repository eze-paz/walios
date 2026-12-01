'use strict';
// ONE walios process whose userspace is a stock i386 Linux ELF, run through x86 user mode
// (x86/x86core.js + x86/x86sys.js on v86's CPU core, x86/v86.wasm).
//
// Same contract as wali-proc-worker.js and walios-node-poc/node-proc-worker.js: the kernel
// sends {t:'init'} with the control-block SAB, the import `names` and the shared memory it
// created from x86/x86-stub.wasm's env.memory import; every syscall is store-args / flip-state
// / Atomics.wait. The stub module is never instantiated -- the guest is x86 code, and the
// shared memory is only the bounce buffer for syscall arguments.
//
// argv: x86run [--argv0 NAME] PATH [ARG...]   (the kernel's binfmt hook writes the --argv0 form)
importScripts('x86/x86core.js?v=x86u1', 'x86/x86sys.js?v=x86u1');

const ARGS = 64, RET = 192, MAXARGS = 16;
const ST_IDLE = 0, ST_REQ = 1, ST_REPLY = 2, ST_DONE = 3, ST_DIE = 4;
const CPU_ACC = 32, CPU_SINCE = 33;
let ctl = null, i32 = null, i64 = null, f64 = null, names = null, sigv = null, memory = null, idx = null;
class ProcExit { constructor(code) { this.code = code; this.isProcExit = true; } }
const nowE = () => performance.timeOrigin + performance.now();

function hostCall(i, args) {
  const n = Math.min(args.length, MAXARGS);
  for (let k = 0; k < n; k++) { const a = args[k]; i64[(ARGS >> 3) + k] = (typeof a === 'bigint') ? a : BigInt(Math.trunc(a)); }
  if (f64) { const s0 = f64[CPU_SINCE]; if (s0 > 0) { f64[CPU_ACC] += nowE() - s0; f64[CPU_SINCE] = 0; } }
  Atomics.store(i32, 2, n); Atomics.store(i32, 1, i); Atomics.store(i32, 0, ST_REQ); Atomics.notify(i32, 0);
  for (;;) {
    const st = Atomics.load(i32, 0);
    if (st === ST_REPLY) break;
    if (st === ST_DIE) throw new ProcExit(Atomics.load(i32, 3) & 0xff);
    Atomics.wait(i32, 0, st);
  }
  const r = i64[RET >> 3];
  Atomics.store(i32, 0, ST_IDLE);
  if (f64) f64[CPU_SINCE] = nowE();
  return r;
}
const warn = (s) => { try { self.postMessage({ t: 'warn', s }); } catch (_) {} };

const B = {
  base: 1 << 20, size: 18 << 20,
  u8() { const b = memory.buffer; if (B._b !== b) { B._b = b; B._u8 = new Uint8Array(b); } return B._u8; },
  has(n) { return idx.has('wali.' + n); },
  call(name, ...a) {
    const i = idx.get('wali.' + name);
    if (i === undefined) return -38;
    return Number(hostCall(i, a));
  },
};

function guestArgsEnv() {
  const argc = Number(B.call('__cl_get_argc'));
  const u = () => B.u8(), argv = [];
  for (let k = 0; k < argc; k++) {
    const n = Number(B.call('__cl_get_argv_len', k)); const p = B.base;
    B.call('__cl_copy_argv', p, k);
    argv.push(new TextDecoder().decode(u().slice(p, p + n)));
  }
  let env = [];
  const fp = B.base; u().fill(0, fp, fp + 256);
  if (Number(B.call('__get_init_envfile0', fp, 256))) {
    let e = fp; while (u()[e]) e++;
    const path = u().slice(fp, e);
    const pp = B.base + 512; u().set(path, pp); u()[pp + path.length] = 0;
    const fd = B.call('SYS_openat', -100, pp, 0, 0);
    if (fd >= 0) {
      const chunks = []; const bp = B.base + 4096;
      for (;;) { const r = B.call('SYS_read', fd, bp, 1 << 16); if (r <= 0) break; chunks.push(u().slice(bp, bp + r)); }
      B.call('SYS_close', fd);
      const all = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0)); let k = 0; for (const c of chunks) { all.set(c, k); k += c.length; }
      env = new TextDecoder().decode(all).split('\0').filter(Boolean);
    }
  }
  return { argv, env };
}

let v86mod = null;
async function loadV86() {
  if (v86mod) return v86mod;
  const r = await fetch(new URL('x86/v86.wasm?v=x86u1', self.location.href));
  if (!r.ok) throw new Error('x86/v86.wasm: HTTP ' + r.status);
  v86mod = await WebAssembly.compileStreaming(r);
  return v86mod;
}

self.onmessage = async (ev) => {
  const m = ev.data;
  if (m.t === 'init') {
    ctl = m.ctl; names = m.names; sigv = m.sigs; memory = m.memory;
    i32 = new Int32Array(ctl); i64 = new BigInt64Array(ctl); f64 = new Float64Array(ctl);
    idx = new Map(names.map((n, i) => [n, i]));
    if (!memory || !(memory.buffer instanceof SharedArrayBuffer)) { self.postMessage({ t: 'ready', ok: false, error: 'x86-proc-worker needs the shared memory x86-stub.wasm imports' }); return; }
    loadV86().catch(() => {});      // start fetching/compiling the CPU core right away
    self.postMessage({ t: 'ready', ok: true, memory });
    return;
  }
  if (m.t !== 'run') return;
  if (f64) f64[CPU_SINCE] = nowE();
  let code = 0;
  try {
    const t0 = performance.now();
    const { argv, env } = guestArgsEnv();
    let a = argv.slice(1), argv0 = null;
    if (a[0] === '--argv0') { argv0 = a[1]; a = a.slice(2); }
    if (a[0] === '--trace') { a = a.slice(1); self.X86TRACE = true; }
    if (!a.length) { const msg = new TextEncoder().encode('usage: x86run [--argv0 NAME] /path/to/i386-elf [args...]\n'); B.u8().set(msg, B.base); B.call('SYS_write', 2, B.base, msg.length); throw new ProcExit(2); }
    const path = a[0], gargv = [argv0 || path, ...a.slice(1)];
    const traceOn = !!self.X86TRACE || env.includes('X86_TRACE=1');
    const statsOn = env.includes('X86_STATS=1');
    const mem = Number((env.find((e) => e.startsWith('X86_MEM_MB=')) || 'X86_MEM_MB=1536').split('=')[1]) << 20;
    const mod = await loadV86();
    const t1 = performance.now();
    const M = await new self.X86.Machine({ log: warn, syncJit: env.includes('X86_SYNC_JIT=1') }).init(mod, mem);
    M.setupCpu();
    const P = new self.X86SYS.Proc(M, B, { log: warn, trace: traceOn, stats: statsOn, verify: env.includes('X86_VERIFY=1') });
    if (env.includes('X86_COVER=1')) P.mem.cover = { exec: new Set(), samples: new Map(), rearms: 0 };
    // JIT shape: one page and 50 extra blocks per module (default 3 pages / 250). Measured on
    // chromium --dump-dom: CPU 26.5 s -> 16.9 s; v86's default JIT gained nothing over no JIT.
    { const j = env.find((e) => e.startsWith('X86_JIT=')) || 'X86_JIT=1,50,,';   // maxpages,extra_blocks,loop_safety,disabled
      j.slice(8).split(',').forEach((v, i) => { if (v !== '') M.ex.set_jit_config([1, 3, 2, 0][i], +v); }); }
    const brk = env.find((e) => e.startsWith('X86_BREAK='));
    if (brk) P.mem.breaks = brk.slice(10).split(',').map((x) => { const i = x.lastIndexOf('+'); return { file: x.slice(0, i), off: parseInt(x.slice(i + 1), 16) }; });
    P.exec(path, gargv, env);
    const t2 = performance.now();
    code = await P.run();
    const t3 = performance.now();
    if (statsOn) {
      warn(`x86 ${path}: v86 load ${(t1 - t0).toFixed(0)} ms, init+exec ${(t2 - t1).toFixed(0)} ms, run ${(t3 - t2).toFixed(0)} ms, syscalls ${P.nsys}, page faults ${P.mem.stats.faults} (file ${P.mem.stats.fileFaults}), guest frames ${P.mem.stats.framesHigh} (${(P.mem.stats.framesHigh * 4 / 1024).toFixed(0)} MB)`);
      if (P.times) warn(`x86 time: cpu ${P.times.cpu.toFixed(0)} ms, traps ${P.times.trap.toFixed(0)} ms (kernel calls ${P.times.kcalls} = ${P.times.kms.toFixed(0)} ms, of which idle waits ${P.times.idle.toFixed(0)} ms), jit modules ${M.jitCompiled || 0}`);
      warn(`x86 guest instructions ${(P.insns / 1e9).toFixed(2)} G = ${(P.insns / 1e6 / (P.times.cpu / 1000)).toFixed(1)} M/s of CPU time; jit cache entries ${M.ex.jit_get_cache_size ? M.ex.jit_get_cache_size() : '?'}`);
      const C = P.mem.cover;
      if (C) {
        const byFile = new Map(); for (const k of C.exec) { const f = k.slice(0, k.lastIndexOf(':')); byFile.set(f, (byFile.get(f) || 0) + 1); }
        warn(`x86 cover: ${C.exec.size} code pages executed = ${(C.exec.size * 4 / 1024).toFixed(1)} MB (re-arms ${C.rearms}); by file: ` + [...byFile].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([f, n]) => f.split('/').pop() + ' ' + (n * 4 / 1024).toFixed(1) + 'MB').join(', '));
        const ss = [...C.samples.values()].sort((a, b) => b - a), tot = ss.reduce((a, b) => a + b, 0);
        const need = (q) => { let acc = 0; for (let i = 0; i < ss.length; i++) { acc += ss[i]; if (acc >= q * tot) return i + 1; } return ss.length; };
        warn(`x86 cpu-time samples: ${ss.length} distinct pages; pages holding 50% / 90% / 99% of CPU time: ${need(0.5)} / ${need(0.9)} / ${need(0.99)}`);
        const hot = [...C.samples].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => k.split('/').pop() + ' ' + (100 * v / tot).toFixed(1) + '%');
        warn('x86 hottest pages: ' + hot.join(', '));
      }
      if (P.kslow) warn('x86 kernel time by call: ' + [...P.kslow].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([n, d]) => n + ':' + d.toFixed(0)).join(' '));
      warn('x86 top syscalls: ' + [...P.counts].sort((x, y) => y[1] - x[1]).slice(0, 15).map(([n, c]) => (self.X86SYS.NAME[n] || n) + ':' + c).join(' '));
    }
    if (P.exitSig) { B.call('SYS_exit_group', 128 + P.exitSig); }
    else B.call('SYS_exit_group', code);
  } catch (e) {
    if (e && e.isProcExit) code = e.code;
    else { code = 139; self.postMessage({ t: 'trap', error: String((e && e.stack) || e).slice(0, 1500) }); }
  }
  Atomics.store(i32, 3, code | 0); Atomics.store(i32, 0, ST_DONE); Atomics.notify(i32, 0);
  self.postMessage({ t: 'exit', code });
};
