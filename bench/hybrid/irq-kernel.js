// ---- loop checks for the in-process lane (HYBRID) ----
// A guest on the in-process lane shares the kernel thread: a loop that makes no syscalls would
// hold it for good (no kill, no timeout, no other conversation work). irqInstrument rewrites a
// module so that every loop header does `if (irq[0]) sched_yield()`, irq being an
// imported shared 1-page memory (wali.irq) that a ticker worker sets every IRQ_TICK_MS. The
// sched_yield then takes the in-process slow path once QUANTUM_MS is up (event-loop turn,
// signals, kills). The worker engine keeps the module as it was. -> new bytes, or null when the
// module cannot take it (no SYS_sched_yield import, a memory of its own, an unknown opcode).
const IRQ_TICK_MS = 10;
let IRQ_MEMORY = null, IRQ_I32 = null;
function irqMemory() {
  if (IRQ_MEMORY) return IRQ_MEMORY;
  IRQ_MEMORY = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  IRQ_I32 = new Int32Array(IRQ_MEMORY.buffer, 0, 1);
  const src = 'onmessage = (e) => { const f = new Int32Array(e.data, 0, 1); setInterval(() => Atomics.store(f, 0, 1), ' + IRQ_TICK_MS + '); };';
  const tw = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  tw.postMessage(IRQ_MEMORY.buffer);
  return IRQ_MEMORY;
}
function irqInstrument(buf) {
  const rdU = (b, p) => { let r = 0, s = 0, x; do { x = b[p++]; r += (x & 0x7f) * 2 ** s; s += 7; } while (x & 0x80); return [r, p]; };
  const skipLeb = (b, p) => { while (b[p++] & 0x80); return p; };
  const encU = (n) => { const o = []; do { let x = n % 128; n = Math.floor(n / 128); if (n) x |= 0x80; o.push(x); } while (n); return o; };
  const cat = (arr) => { let n = 0; for (const a of arr) n += a.length; const o = new Uint8Array(n); let i = 0; for (const a of arr) { o.set(a, i); i += a.length; } return o; };
  const blockType = (b, p) => { const x = b[p]; if (x === 0x40 || (x >= 0x6f && x <= 0x7f)) return p + 1; return skipLeb(b, p); };
  const memarg = (b, p) => { let a; [a, p] = rdU(b, p); if (a & 0x40) p = skipLeb(b, p); return skipLeb(b, p); };
  const valType = (b, p) => { const x = b[p]; if (x === 0x63 || x === 0x64) return skipLeb(b, p + 1); return p + 1; };
  if (buf[0] !== 0 || buf[1] !== 0x61 || buf[2] !== 0x73 || buf[3] !== 0x6d) return null;
  const secs = []; let p = 8;
  while (p < buf.length) { const id = buf[p]; let len; [len, p] = rdU(buf, p + 1); secs.push({ id, body: buf.subarray(p, p + len) }); p += len; }
  const sec = (id) => secs.find((s) => s.id === id);
  const is = sec(2), cs = sec(10); if (!is || !cs) return null;
  if (sec(5)) { const [nm] = rdU(sec(5).body, 0); if (nm) return null; }   // a memory of its own: an appended import would take index 0
  // the call at a check: a wali syscall taking no arguments (sched_yield, else getpid...); any
  // syscall reaches the in-process slow path once QUANTUM_MS is up
  const types = []; const ts = sec(1);
  if (ts) { const b = ts.body; let [n, q] = rdU(b, 0);
    for (let i = 0; i < n; i++) { if (b[q++] !== 0x60) return null; let np, nr; [np, q] = rdU(b, q); for (let j = 0; j < np; j++) q = valType(b, q); [nr, q] = rdU(b, q); for (let j = 0; j < nr; j++) q = valType(b, q); types.push([np, nr]); } }
  const PREF = ['SYS_sched_yield', 'SYS_getpid', 'SYS_gettid', 'SYS_getppid', 'SYS_getuid'];
  let nImpFunc = 0, nImpMem = 0, yieldIdx = -1, yieldRank = 99, yieldRes = 0;
  { const b = is.body; let [n, q] = rdU(b, 0);
    const str = () => { let l; [l, q] = rdU(b, q); const s = new TextDecoder().decode(b.subarray(q, q + l)); q += l; return s; };
    for (let i = 0; i < n; i++) {
      const mod = str(), name = str(), kind = b[q++];
      if (kind === 0) { let ti; [ti, q] = rdU(b, q); const rk = mod === 'wali' ? PREF.indexOf(name) : -1;
        if (rk >= 0 && rk < yieldRank && types[ti] && types[ti][0] === 0 && types[ti][1] <= 1) { yieldIdx = nImpFunc; yieldRank = rk; yieldRes = types[ti][1]; }
        nImpFunc++; }
      else if (kind === 1) { q++; const fl = b[q++]; q = skipLeb(b, q); if (fl & 1) q = skipLeb(b, q); }
      else if (kind === 2) { if (mod === 'wali' && name === 'irq') return null; nImpMem++; const fl = b[q++]; q = skipLeb(b, q); if (fl & 1) q = skipLeb(b, q); }
      else if (kind === 3) q += 2;
      else if (kind === 4) { q++; q = skipLeb(b, q); }
      else return null;
    } }
  if (yieldIdx < 0) return null;
  const IRQ_MEM = nImpMem;
  { const [n, q] = rdU(is.body, 0); const te = new TextEncoder();
    is.body = cat([new Uint8Array(encU(n + 1)), is.body.subarray(q), new Uint8Array([...encU(4), ...te.encode('wali'), ...encU(3), ...te.encode('irq'), 0x02, 0x03, 0x01, 0x01])]); }
  const CHECK = new Uint8Array([0x41, 0x00, 0x28, 0x42, ...encU(IRQ_MEM), 0x00, 0x04, 0x40, 0x10, ...encU(yieldIdx), ...(yieldRes ? [0x1a] : []), 0x0b]);
  const NOIMM = new Set([0x00, 0x01, 0x05, 0x0b, 0x0f, 0x19, 0x1a, 0x1b, 0x0a, 0xd1, 0xd3, 0xd4]);
  const instr = (b, p) => {
    const op = b[p++];
    if (NOIMM.has(op) || (op >= 0x45 && op <= 0xc4)) return p;
    switch (op) {
      case 0x02: case 0x03: case 0x04: case 0x06: return blockType(b, p);
      case 0x07: case 0x08: case 0x09: case 0x18: case 0x0c: case 0x0d: case 0x10: case 0x12: case 0x14: case 0x15:
      case 0x20: case 0x21: case 0x22: case 0x23: case 0x24: case 0x25: case 0x26: case 0xd2: case 0xd5: case 0xd6:
        return skipLeb(b, p);
      case 0x0e: { let n; [n, p] = rdU(b, p); for (let i = 0; i <= n; i++) p = skipLeb(b, p); return p; }
      case 0x11: case 0x13: return skipLeb(b, skipLeb(b, p));
      case 0x1c: { let n; [n, p] = rdU(b, p); for (let i = 0; i < n; i++) p = valType(b, p); return p; }
      case 0x1f: { p = blockType(b, p); let n; [n, p] = rdU(b, p); for (let i = 0; i < n; i++) { const k = b[p++]; if (k < 2) p = skipLeb(b, p); p = skipLeb(b, p); } return p; }
      case 0x3f: case 0x40: case 0x41: case 0x42: return skipLeb(b, p);
      case 0x43: return p + 4;
      case 0x44: return p + 8;
      case 0xd0: return skipLeb(b, p);
      case 0xfc: { let s; [s, p] = rdU(b, p);
        if (s <= 7) return p;
        if (s === 8 || s === 12 || s === 14 || s === 10) return skipLeb(b, skipLeb(b, p));
        if (s === 9 || s === 11 || s === 13 || s === 15 || s === 16 || s === 17) return skipLeb(b, p);
        throw new Error('0xfc ' + s); }
      case 0xfd: { let s; [s, p] = rdU(b, p);
        if (s <= 11 || s === 92 || s === 93) return memarg(b, p);
        if (s === 12 || s === 13) return p + 16;
        if (s >= 21 && s <= 34) return p + 1;
        if (s >= 84 && s <= 91) return memarg(b, p) + 1;
        return p; }
      case 0xfb: { let s; [s, p] = rdU(b, p);   // GC
        if (s === 15 || (s >= 26 && s <= 30)) return p;
        if ((s >= 2 && s <= 5) || s === 8 || s === 9 || s === 10 || s === 17 || s === 18 || s === 19) return skipLeb(b, skipLeb(b, p));
        if (s <= 1 || s === 6 || s === 7 || (s >= 11 && s <= 14) || s === 16 || (s >= 20 && s <= 23)) return skipLeb(b, p);
        if (s === 24 || s === 25) return skipLeb(b, skipLeb(b, skipLeb(b, p + 1)));
        throw new Error('0xfb ' + s); }
      case 0xfe: { let s; [s, p] = rdU(b, p); if (s === 3) return p + 1; return memarg(b, p); }
      default: if (op >= 0x28 && op <= 0x3e) return memarg(b, p);
        throw new Error('opcode 0x' + op.toString(16));
    }
  };
  try {
    const b = cs.body; let [n, q] = rdU(b, 0); const out = [new Uint8Array(encU(n))];
    for (let f = 0; f < n; f++) {
      let size; [size, q] = rdU(b, q); const end = q + size; let r = q;
      let nl; [nl, r] = rdU(b, r); for (let i = 0; i < nl; i++) { r = skipLeb(b, r); r = valType(b, r); }
      const parts = [b.subarray(q, r)]; let last = r; const stk = [];
      while (r < end) { const op = b[r]; const nr = instr(b, r);
        if (op === 0x03) { parts.push(b.subarray(last, nr), CHECK); last = nr; stk.push('L'); }
        else if (op === 0x02 || op === 0x04 || op === 0x06 || op === 0x1f) stk.push('B');
        else if (op === 0x0b || op === 0x18) stk.pop();
        r = nr; }
      if (r !== end) return null;
      parts.push(b.subarray(last, end));
      const body = cat(parts);
      out.push(new Uint8Array(encU(body.length)), body); q = end;
    }
    cs.body = cat(out);
  } catch (_) { return null; }
  const outBuf = cat([buf.subarray(0, 8), ...secs.flatMap((s) => [new Uint8Array([s.id, ...encU(s.body.length)]), s.body])]);
  return WebAssembly.validate(outBuf) ? outBuf : null;
}
const modIrq = new Map();   // key -> the loop-checked module the in-process lane runs (HYBRID)
const inprocMod = (key) => (!INPROC && modIrq.get(key)) || modCache.get(key);
