'use strict';
// walios x86 user mode: run a stock i386 Linux ELF as an ordinary walios process.
//
// No VM, no guest kernel, no disk. v86's CPU core (v86.wasm: an x86 interpreter plus a JIT that
// turns hot x86 code into WebAssembly) executes the guest's instructions; THIS file is the
// little kernel around it:
//   - Machine   : instantiates v86.wasm with a minimal host (no BIOS, no devices), puts the
//                 CPU straight into 32-bit protected mode with paging, ring 0, flat segments.
//   - Mem       : physical frames, the 2-level page tables v86 walks, VMAs, demand paging,
//                 mmap/munmap/mprotect/brk, copy in/out of guest memory.
//   - ELF loader: static and dynamic (PT_INTERP) executables, the initial stack + auxv.
// Syscalls (int 0x80) and CPU exceptions land in a 4-byte stub per vector that ends with
// `out` on the last bytes of a page: v86 leaves its run loop there (in_hlt, set by our port
// handler) with every register in memory, and JS handles the trap -- see x86sys.js.
//
// Guest memory never leaves v86's linear memory; the walios kernel sees only the bounce
// buffer of the process (the stub module's shared memory), filled per syscall.

(function (root) {

// ---- v86 globals (src/rust/cpu/global_pointers.rs at v86 cc37f35) ----
const G = {
  reg32: 64, last_op_size: 96, flags_changed: 100, last_op1: 104, state_flags: 108, last_result: 112, flags: 120,
  segment_access_bytes: 512, tss_size_32: 1128, instruction_pointer: 556, previous_ip: 560, idtr_size: 564, idtr_offset: 568,
  gdtr_size: 572, gdtr_offset: 576, cr: 580, cpl: 612, in_hlt: 616, last_virt_eip: 620, eip_phys: 624,
  prefixes: 648, instruction_counter: 664, sreg: 668, segment_is_null: 724, segment_offsets: 736, segment_limits: 768,
  protected_mode: 800, is_32: 804, stack_size_32: 808, memory_size: 812, fpu_stack_empty: 816, mxcsr: 824,
  reg_xmm: 832, fpu_stack_ptr: 1032, fpu_control_word: 1036, fpu_status_word: 1040, fpu_st: 1152, efer: 1280,
};
const EAX = 0, ECX = 1, EDX = 2, EBX = 3, ESP = 4, EBP = 5, ESI = 6, EDI = 7;
const ES = 0, CS = 1, SS = 2, DS = 3, FS = 4, GS = 5;
// What a thread switch saves: general regs + lazy flags, eip, FPU/SSE, and the GS segment (TLS).
const CTX_RANGES = [[64, 124], [556, 564], [816, 828], [832, 960], [1032, 1064], [1152, 1280]];
const CTX_BYTES = CTX_RANGES.reduce((n, [a, b]) => n + (b - a), 0);

const PAGE = 4096;
// physical layout (low frames are ours; guest frames from FRAME0 up)
const P_GDT = 0x1000, P_IDT = 0x2000, P_STUB = 0x3000, P_STUB2 = 0x4000, P_PD = 0x5000, P_PT0 = 0x6000, P_KSTK = 0x7000;
const FRAME0 = 0x100000;
// virtual: the top 64KB holds the descriptor tables and the trap stubs
const K_BASE = 0xFFFF0000, K_GDT = K_BASE, K_IDT = K_BASE + 0x1000, K_STUB = K_BASE + 0x2000, K_TSS = K_GDT + 0x800, K_ESP0 = K_BASE + 0x5000;
// user selectors (CPL3): code 0x1B, data 0x23; the TSS is GDT 5 (0x28)
const USER_CS = 0x1B, USER_DS = 0x23, TSS_SEL = 0x28;
const PORT_TRAP = 0xE9;
const GDT_TLS0 = 6;                 // Linux i386: GDT_ENTRY_TLS_MIN
const ERRCODE_VECS = new Set([8, 10, 11, 12, 13, 14, 17, 21, 29, 30]);

// PTE bits
const PTE_P = 1, PTE_W = 2, PTE_U = 4;
// VMA prot
const PROT_READ = 1, PROT_WRITE = 2, PROT_EXEC = 4;

class Machine {
  constructor(opts) { this.opts = opts || {}; this.trapPending = false; }

  async init(wasmSource, memBytes) {
    const table = new WebAssembly.Table({ element: 'anyfunc', initial: 900 + 1024 });
    let memory = null;
    const self_ = this;
    const t0 = (typeof performance !== 'undefined') ? performance : { now: () => Date.now() };
    this.jitPending = 0;
    const env = {
      __indirect_function_table: table,
      microtick: () => t0.now(),
      run_hardware_timers: () => 100,
      cpu_event_halt: () => {},
      stop_idling: () => {},
      get_rand_int: () => (Math.random() * 0x100000000) | 0,
      io_port_read8: () => 0xFF, io_port_read16: () => 0xFFFF, io_port_read32: () => -1,
      io_port_write8: (port) => { if (port === PORT_TRAP) { self_.trapPending = true; self_.i32[G.in_hlt >> 2] = 1; } },
      io_port_write16: () => {}, io_port_write32: () => {},
      mmap_read8: () => 0xFF, mmap_read32: () => -1,
      mmap_write8: () => {}, mmap_write16: () => {}, mmap_write32: () => {}, mmap_write64: () => {}, mmap_write128: () => {},
      console_log_from_wasm: (off, len) => { try { const s = new TextDecoder().decode(new Uint8Array(memory.buffer, off, len)); (self_.opts.log || console.error)('[v86] ' + s); } catch (_) {} },
      codegen_finalize: (idx, start, sflags, ptr, len) => {
        const code = new Uint8Array(memory.buffer, ptr >>> 0, len >>> 0).slice();
        if (self_.opts.syncJit) {   // a worker may compile synchronously: no wait for an event-loop turn
          try {
            const inst = new WebAssembly.Instance(new WebAssembly.Module(code), { e: self_.jitImports });
            self_.jitCompiled = (self_.jitCompiled || 0) + 1;
            table.set(idx + 1024, inst.exports.f);
            self_.ex.codegen_finalize_finished(idx, start, sflags);
          } catch (e) { (self_.opts.log || console.error)('[x86] jit compile failed: ' + e); }
          return;
        }
        self_.jitPending++;
        WebAssembly.instantiate(code, { e: self_.jitImports }).then((r) => {
          self_.jitPending--; self_.jitCompiled = (self_.jitCompiled || 0) + 1;
          table.set(idx + 1024, r.instance.exports.f);
          self_.ex.codegen_finalize_finished(idx, start, sflags);
        }, (e) => { self_.jitPending--; (self_.opts.log || console.error)('[x86] jit compile failed: ' + e); });
      },
      jit_clear_func: (idx) => { table.set(idx + 1024, null); },
    };
    const mod = wasmSource instanceof WebAssembly.Module ? wasmSource : await WebAssembly.compile(wasmSource);
    const inst = await WebAssembly.instantiate(mod, { env });
    this.ex = inst.exports; memory = this.memory = inst.exports.memory; this.table = table;
    const ji = Object.create(null); ji.m = memory;
    for (const n of Object.keys(this.ex)) { if (n.startsWith('_') || n.startsWith('zstd') || n.endsWith('_js')) continue; ji[n] = this.ex[n]; }
    this.jitImports = ji;
    this.ex.rust_init();
    this.refresh();
    memBytes = Math.min(memBytes || (1024 << 20), 0x7FF00000);
    memBytes = (memBytes + 0x1FFFF) & ~0x1FFFF;
    this.i32[G.memory_size >> 2] = memBytes;
    this.memOff = this.ex.allocate_memory(memBytes) >>> 0;
    this.memBytes = memBytes;
    this.refresh();
    this.ex.reset_cpu();
    this.refresh();
    return this;
  }

  refresh() {
    const b = this.memory.buffer;
    if (b !== this._buf) {
      this._buf = b;
      this.u8 = new Uint8Array(b); this.i32 = new Int32Array(b); this.u32 = new Uint32Array(b); this.dv = new DataView(b);
      if (this.memBytes) this.phys = new Uint8Array(b, this.memOff, this.memBytes);
      if (this.memBytes) this.phys32 = new Int32Array(b, this.memOff, this.memBytes >> 2);
    }
  }

  // ---- registers ----
  reg(r) { return this.i32[(G.reg32 >> 2) + r]; }
  setReg(r, v) { this.i32[(G.reg32 >> 2) + r] = v; }
  get eip() { return this.i32[G.instruction_pointer >> 2] >>> 0; }
  set eip(v) { this.i32[G.instruction_pointer >> 2] = v | 0; this.i32[G.previous_ip >> 2] = v | 0; }
  eflags() { return this.ex.get_eflags() >>> 0; }
  setEflags(v) { this.i32[G.flags >> 2] = (v | 2) & ~0x8000; this.i32[G.flags_changed >> 2] = 0; }

  // ---- protected mode + paging, straight from JS ----
  setupCpu() {
    const P = this.phys, dv = new DataView(P.buffer, P.byteOffset, P.byteLength);
    // GDT: 0 null, 1 code0, 2 data0, 3 code3, 4 data3, 6..8 TLS
    const desc = (i, base, limit, access, flags) => {
      this.refresh(); const P = this.phys, dv = new DataView(P.buffer, P.byteOffset, P.byteLength);
      const o = P_GDT + i * 8;
      dv.setUint16(o, limit & 0xFFFF, true); dv.setUint16(o + 2, base & 0xFFFF, true); P[o + 4] = (base >>> 16) & 0xFF;
      P[o + 5] = access; P[o + 6] = ((limit >>> 16) & 0xF) | (flags << 4); P[o + 7] = (base >>> 24) & 0xFF;
    };
    this.desc = desc;
    desc(1, 0, 0xFFFFF, 0x9A, 0xC); desc(2, 0, 0xFFFFF, 0x92, 0xC);
    desc(3, 0, 0xFFFFF, 0xFA, 0xC); desc(4, 0, 0xFFFFF, 0xF2, 0xC);
    desc(5, K_TSS, 0x67, 0x8B, 0x0);                                  // 32-bit TSS (busy)
    dv.setUint32(P_GDT + 0x800 + 4, K_ESP0, true); dv.setUint32(P_GDT + 0x800 + 8, 0x10, true);   // esp0, ss0
    // trap stubs (ring 0, entered through the TSS stack): [push 0 (no CPU error code)] push v ;
    // jmp tail. The tail is `out 0xE9, al` on the last 2 bytes of the page: v86 ends the block
    // there and our port handler stops the run loop with every register in memory. JS then
    // turns the machine back into the user-mode state (Proc.trap) -- the ring-0 state never
    // outlives a trap, so threads only ever save user-mode registers.
    const tail = P_STUB + PAGE - 2;
    P[tail] = 0xE6; P[tail + 1] = PORT_TRAP;
    P[P_STUB2] = 0xF4;   // hlt (never reached)
    let off = 0;
    const gate = (v, target, dpl) => {
      const o = P_IDT + v * 8;
      dv.setUint16(o, target & 0xFFFF, true); dv.setUint16(o + 2, 0x08, true); P[o + 4] = 0;
      P[o + 5] = 0x8E | (dpl << 5); dv.setUint16(o + 6, target >>> 16, true);
    };
    for (const v of [...Array(32).keys(), 0x80]) {
      const at = P_STUB + off, va = K_STUB + off;
      let k = at;
      if (!ERRCODE_VECS.has(v)) { P[k++] = 0x6A; P[k++] = 0; }
      P[k++] = 0x68; dv.setUint32(k, v, true); k += 4;        // push imm32 v
      P[k] = 0xE9; dv.setInt32(k + 1, tail - (k + 5), true); k += 5;   // jmp rel32
      gate(v, va, (v === 0x80 || v === 3 || v === 4) ? 3 : 0);   // int3/into may be raised from user mode
      off += 16;
    }
    // page directory: the top 4MB -> page table P_PT0, which maps K_BASE.. to our low frames
    // (supervisor-only PTEs: the guest cannot touch them)
    dv.setUint32(P_PD + 1023 * 4, P_PT0 | PTE_P | PTE_W | PTE_U, true);
    const kmap = [P_GDT, P_IDT, P_STUB, P_STUB2, P_KSTK];
    kmap.forEach((pa, i) => dv.setUint32(P_PT0 + (1008 + i) * 4, pa | PTE_P | PTE_W, true));   // 0xFFFF0000 = PT index 1008
    this.ptOf = new Int32Array(1024); this.ptOf[1023] = P_PT0;
    // CPU state: protected mode, paging, CPL3 flat segments, TR = our TSS
    const i32 = this.i32, u8 = this.u8;
    this.setSeg(CS, USER_CS, 0xFB); this.setSeg(SS, USER_DS, 0xF3); this.setSeg(DS, USER_DS, 0xF3); this.setSeg(ES, USER_DS, 0xF3);
    this.setSeg(FS, USER_DS, 0xF3); this.setSeg(GS, USER_DS, 0xF3);
    this.u8[G.segment_is_null + 6] = 0; this.i32[(G.segment_offsets >> 2) + 6] = K_TSS; this.u32[(G.segment_limits >> 2) + 6] = 0x67;
    new Uint16Array(this.memory.buffer)[(G.sreg >> 1) + 6] = TSS_SEL; u8[G.tss_size_32] = 1;
    i32[G.gdtr_offset >> 2] = K_GDT; i32[G.gdtr_size >> 2] = 16 * 8 - 1;
    i32[G.idtr_offset >> 2] = K_IDT; i32[G.idtr_size >> 2] = 256 * 8 - 1;
    i32[(G.cr >> 2) + 0] = (1 | 2 | 0x10 | 0x20 | 0x10000 | 0x80000000) | 0;   // PE MP ET NE WP PG
    i32[(G.cr >> 2) + 3] = P_PD;
    i32[(G.cr >> 2) + 4] = 0x200 | 0x400;                                      // OSFXSR OSXMMEXCPT
    u8[G.cpl] = 3; u8[G.protected_mode] = 1; u8[G.is_32] = 1; u8[G.stack_size_32] = 1; u8[G.in_hlt] = 0;
    this.setEflags(0x202);
    this.ex.update_state_flags();
    this.ex.full_clear_tlb();
  }
  setSeg(s, sel, access) {
    this.u8[G.segment_is_null + s] = 0; this.i32[(G.segment_offsets >> 2) + s] = 0;
    this.u32[(G.segment_limits >> 2) + s] = 0xFFFFFFFF; new Uint16Array(this.memory.buffer)[(G.sreg >> 1) + s] = sel;
    this.u8[G.segment_access_bytes + s] = access;
  }
  // the trap frame on the ring-0 stack: [vec][err][eip][cs][eflags][user esp][user ss]
  trapFrame() {
    const p = this.phys32, o = (P_KSTK + PAGE - 28) >> 2;
    return { vec: p[o] & 0xFF, err: p[o + 1], eip: p[o + 2] >>> 0, eflags: p[o + 4] >>> 0, esp: p[o + 5] >>> 0 };
  }
  // back to user mode as if the trap returned (eip given), without running an iret
  toUser(eip, esp, eflags) {
    this.setSeg(CS, USER_CS, 0xFB); this.setSeg(SS, USER_DS, 0xF3);
    this.u8[G.cpl] = 3; this.u8[G.is_32] = 1; this.u8[G.stack_size_32] = 1;
    this.setReg(4, esp); this.eip = eip; this.setEflags(eflags);
    this.i32[G.last_virt_eip >> 2] = -1;
    this.ex.update_state_flags();
  }

  // GS = a TLS descriptor (GDT 6..8) with this base
  setTls(entry, base, limit, flags) {
    this.desc(entry, base >>> 0, limit, 0xF2, flags);
  }
  loadGs(sel) {
    this.refresh(); const P = this.phys, i = sel >> 3, o = P_GDT + i * 8;
    const base = (P[o + 2] | (P[o + 3] << 8) | (P[o + 4] << 16) | (P[o + 7] << 24)) >>> 0;
    let limit = (P[o] | (P[o + 1] << 8) | ((P[o + 6] & 0xF) << 16)) >>> 0;
    if (P[o + 6] & 0x80) limit = ((limit << 12) | 0xFFF) >>> 0;
    this.u8[G.segment_is_null + GS] = sel < 4 ? 1 : 0; this.i32[(G.segment_offsets >> 2) + GS] = base | 0;
    this.u32[(G.segment_limits >> 2) + GS] = limit; new Uint16Array(this.memory.buffer)[(G.sreg >> 1) + GS] = sel;
    this.u8[G.segment_access_bytes + GS] = P[o + 5] | 1;
  }
  gsSel() { return new Uint16Array(this.memory.buffer)[(G.sreg >> 1) + GS]; }

  saveCtx(buf) {
    this.refresh(); let k = 0; const u8 = this.u8;
    if (!buf) buf = new Uint8Array(CTX_BYTES + 4);
    for (const [a, b] of CTX_RANGES) { buf.set(u8.subarray(a, b), k); k += b - a; }
    new DataView(buf.buffer, buf.byteOffset).setUint16(k, this.gsSel(), true);
    return buf;
  }
  loadCtx(buf) {
    this.refresh(); let k = 0; const u8 = this.u8;
    for (const [a, b] of CTX_RANGES) { u8.set(buf.subarray(k, k + b - a), a); k += b - a; }
    this.loadGs(new DataView(buf.buffer, buf.byteOffset).getUint16(k, true));
    this.i32[G.previous_ip >> 2] = this.i32[G.instruction_pointer >> 2];
    this.ex.update_state_flags();
  }

  // run until a trap (returns true) or the time slice ends (false)
  run() {
    this.ex.main_loop();
    if (this.memory.buffer !== this._buf) this.refresh();
    if (this.trapPending) { this.refresh(); this.trapPending = false; this.i32[G.in_hlt >> 2] = 0; return true; }
    if (this.i32[G.in_hlt >> 2] & 0xFF) { this.refresh(); this.i32[G.in_hlt >> 2] = 0; return 'hlt'; }
    return false;
  }
}

// ======================= memory =======================
// One address space per process. vp = virtual page number (20 bits). frames are physical page
// numbers. vmas: sorted [{s, e, prot, flags, file, foff, name}] in bytes, page aligned.
class Mem {
  constructor(m) {
    this.m = m;
    this.frameOf = new Int32Array(1 << 20);      // vp -> frame (0 = none)
    this.nframes = m.memBytes >>> 12;
    this.nextFrame = FRAME0 >>> 12;
    this.freeFrames = [];
    this.refcnt = new Uint16Array(this.nframes);
    this.used = new Uint8Array(this.nframes);    // frame held real data once (needs zeroing / JIT dirty on reuse)
    this.vmas = [];
    this.brkBase = 0; this.brkEnd = 0;
    this.mmapTop = 0xB7800000;                   // mmap grows down from here
    this.stats = { faults: 0, fileFaults: 0, framesHigh: 0 };
  }
  // ---- frames ----
  allocFrame() {
    let f;
    if (this.freeFrames.length) f = this.freeFrames.pop();
    else {
      if (this.nextFrame >= this.nframes) throw new Error('x86: out of guest physical memory (' + (this.m.memBytes >> 20) + ' MB)');
      f = this.nextFrame++;
      if (this.nextFrame > this.stats.framesHigh) this.stats.framesHigh = this.nextFrame;
    }
    if (this.used[f]) { const o = f << 12; this.m.phys.fill(0, o, o + PAGE); this.m.ex.jit_dirty_cache(o, o + PAGE); }
    this.refcnt[f] = 1; this.used[f] = 1;
    return f;
  }
  dropFrame(f) { if (--this.refcnt[f] === 0) this.freeFrames.push(f); }
  // ---- page tables ----
  ptFor(vp, create) {
    const pdi = vp >>> 10; let pt = this.m.ptOf[pdi];
    if (!pt) {
      if (!create) return 0;
      pt = this.allocFrame() << 12; this.m.ptOf[pdi] = pt;
      this.m.phys32[(P_PD >> 2) + pdi] = pt | PTE_P | PTE_W | PTE_U;
    }
    return pt;
  }
  setPte(vp, frame, prot) {
    const pt = this.ptFor(vp, true);
    let e = 0;
    if (frame && (prot & (PROT_READ | PROT_WRITE | PROT_EXEC))) e = (frame << 12) | PTE_P | PTE_U | ((prot & PROT_WRITE) ? PTE_W : 0);
    this.m.phys32[(pt >> 2) + (vp & 1023)] = e;
  }
  flush() { this.m.ex.clear_tlb(); }
  // ---- vmas ----
  findVma(a) {
    const v = this.vmas; let lo = 0, hi = v.length - 1;
    while (lo <= hi) { const mid = (lo + hi) >> 1, x = v[mid]; if (a < x.s) hi = mid - 1; else if (a >= x.e) lo = mid + 1; else return x; }
    return null;
  }
  insertVma(n) {
    const v = this.vmas; let i = 0; while (i < v.length && v[i].s < n.s) i++;
    v.splice(i, 0, n);
  }
  // cut [s,e) out of every vma; frames freed
  unmapRange(s, e) {
    const out = [];
    for (const x of this.vmas) {
      if (x.e <= s || x.s >= e) { out.push(x); continue; }
      if (x.s < s) out.push(Object.assign({}, x, { e: s }));
      if (x.e > e) out.push(Object.assign({}, x, { s: e, foff: x.foff + (e - x.s) }));
    }
    this.vmas = out;
    let any = false;
    for (let vp = s >>> 12, ve = e >>> 12; vp < ve; vp++) {
      const f = this.frameOf[vp];
      if (f) { this.frameOf[vp] = 0; this.dropFrame(f); this.setPte(vp, 0, 0); any = true; }
    }
    if (any) this.flush();
  }
  // free virtual range of len bytes, top-down below mmapTop
  findFree(len, hint) {
    if (hint && !this.overlaps(hint, hint + len) && hint + len <= 0xC0000000) return hint;
    let top = this.mmapTop;
    const v = this.vmas;
    for (let i = v.length - 1; i >= -1; i--) {
      const x = i >= 0 ? v[i] : null;
      if (x && x.s >= top) continue;
      const lowBound = x ? x.e : 0x10000;
      if (top - lowBound >= len) return top - len;
      if (x) top = Math.min(top, x.s);
    }
    return -1;
  }
  overlaps(s, e) { for (const x of this.vmas) if (x.s < e && x.e > s) return true; return false; }
  map(s, len, prot, flags, file, foff, name) {
    const e = s + len;
    this.unmapRange(s, e);
    this.insertVma({ s, e, prot, flags: flags || 0, file: file || null, foff: foff || 0, name: name || '' });
    if (file && file.retain) file.retain();
    return s;
  }
  protect(s, e, prot) {
    // split vmas at s and e, set prot, update present PTEs
    const out = [];
    for (const x of this.vmas) {
      if (x.e <= s || x.s >= e) { out.push(x); continue; }
      if (x.s < s) out.push(Object.assign({}, x, { e: s }));
      out.push(Object.assign({}, x, { s: Math.max(x.s, s), e: Math.min(x.e, e), foff: x.foff + (Math.max(x.s, s) - x.s), prot }));
      if (x.e > e) out.push(Object.assign({}, x, { s: e, foff: x.foff + (e - x.s) }));
    }
    this.vmas = out;
    for (let vp = s >>> 12, ve = e >>> 12; vp < ve; vp++) { const f = this.frameOf[vp]; if (f) this.setPte(vp, f, prot); }
    this.flush();
  }
  // ---- demand paging: make page vp present (returns false = SIGSEGV) ----
  // code coverage (X86_COVER): which pages of executable mappings are ever fetched from. A fault
  // whose eip is on the faulting page (or the instruction runs into it) is an instruction fetch;
  // pages first touched as data are re-armed (rearmCode) so a later fetch still faults.
  coverKey(x, vp) { return x.file ? (x.file.path || 'file') + ':' + ((x.foff + (((vp << 12) >>> 0) - x.s)) >>> 12) : 'anon:' + vp; }
  noteFetch(x, vp, eip) {
    if (!this.cover || !(x.prot & PROT_EXEC) || eip === undefined) return;
    const ep = eip >>> 12;
    if (ep === vp || (ep + 1 === vp && (eip & 0xFFF) > 0xFF0)) this.cover.exec.add(this.coverKey(x, vp));
  }
  rearmCode() {
    let n = 0;
    for (const x of this.vmas) {
      if (!(x.prot & PROT_EXEC)) continue;
      for (let vp = x.s >>> 12, ve = x.e >>> 12; vp < ve; vp++) {
        const f = this.frameOf[vp]; if (!f || this.cover.exec.has(this.coverKey(x, vp))) continue;
        const pt = this.m.ptOf[vp >>> 10]; if (!pt || !(this.m.phys32[(pt >> 2) + (vp & 1023)] & 1)) continue;
        this.m.phys32[(pt >> 2) + (vp & 1023)] = 0; n++;
      }
    }
    if (n) this.flush();
    return n;
  }
  fault(va, write, eip) {
    const x = this.findVma(va);
    if (!x) return false;
    if (write && !(x.prot & PROT_WRITE)) return false;
    if (!write && !(x.prot & (PROT_READ | PROT_EXEC))) return false;
    const vp = va >>> 12;
    if (this.frameOf[vp]) { this.noteFetch(x, vp, eip); this.setPte(vp, this.frameOf[vp], x.prot); this.flush(); return true; }   // (prot was raised since, or re-armed)
    this.noteFetch(x, vp, eip);
    this.stats.faults++;
    if (x.file && (x.flags & 1) && !(x.flags & 0x20) && x.file.pages) {
      // MAP_SHARED: every mapping of the file shares one frame per file page (shm, memfd)
      const idx = (x.foff + (((vp << 12) >>> 0) - x.s)) / PAGE;
      let f = x.file.pages.get(idx);
      if (!f) {
        f = this.allocFrame();   // the page cache's own reference
        const data = x.file.read(idx * PAGE, PAGE);
        if (data && data.length) this.m.phys.set(data, f << 12);
        x.file.pages.set(idx, f);
      }
      this.refcnt[f]++; this.frameOf[vp] = f; this.setPte(vp, f, x.prot);
      return true;
    }
    if (x.file && !(x.flags & 0x20)) {
      // file-backed: fault around (up to 16 pages within the vma), one read
      let n = 1; const lim = Math.min((this.cover && (x.prot & PROT_EXEC)) ? 1 : 16, (x.e >>> 12) - vp);
      while (n < lim && !this.frameOf[vp + n]) n++;
      const off = x.foff + (((vp << 12) >>> 0) - x.s);
      const data = x.file.read(off, n * PAGE);
      this.stats.fileFaults++;
      for (let i = 0; i < n; i++) {
        const f = this.allocFrame(); this.frameOf[vp + i] = f;
        const a = i * PAGE;
        if (data && a < data.length) this.m.phys.set(data.subarray(a, Math.min(a + PAGE, data.length)), f << 12);
        this.setPte(vp + i, f, x.prot);
      }
      // debug breakpoints (X86_BREAK=path-suffix+hexoff): an int3 in the page as it arrives
      if (this.breaks) for (const b of this.breaks) {
        if (!x.file.path || !x.file.path.endsWith(b.file)) continue;
        const va = x.s + (b.off - x.foff); if (va < (vp << 12) >>> 0 || va >= ((vp + n) << 12) >>> 0 || va >= x.e) continue;
        const pa = (this.frameOf[va >>> 12] << 12) | (va & 0xFFF); b.orig = this.m.phys[pa]; b.va = va; this.m.phys[pa] = 0xCC;
      }
    } else {
      const f = this.allocFrame(); this.frameOf[vp] = f; this.setPte(vp, f, x.prot);
    }
    return true;
  }
  // guest virtual -> physical byte offset (faulting pages in); -1 = bad address
  phys(va, write) {
    const vp = va >>> 12;
    let f = this.frameOf[vp];
    if (!f || (write && !((this.findVma(va) || {}).prot & PROT_WRITE))) { if (!this.fault(va, write)) return -1; f = this.frameOf[vp]; }
    return (f << 12) | (va & 0xFFF);
  }
  // copy guest bytes out (to a Uint8Array)
  read(va, len, into) {
    const out = into || new Uint8Array(len); let k = 0;
    while (k < len) {
      const p = this.phys((va + k) >>> 0, false); if (p < 0) return null;
      const n = Math.min(len - k, PAGE - ((va + k) & 0xFFF));
      out.set(this.m.phys.subarray(p, p + n), k); k += n;
    }
    return out;
  }
  write(va, bytes) {
    let k = 0; const len = bytes.length;
    while (k < len) {
      const p = this.phys((va + k) >>> 0, true); if (p < 0) return false;
      const n = Math.min(len - k, PAGE - ((va + k) & 0xFFF));
      this.m.phys.set(bytes.subarray(k, k + n), p);
      this.m.ex.jit_dirty_cache(p, p + n);
      k += n;
    }
    return true;
  }
  r32(va) { const p = this.phys(va >>> 0, false); if (p < 0) return undefined; if ((va & 0xFFF) <= 0xFFC) return this.m.dvp().getInt32(p, true); const b = this.read(va, 4); return new DataView(b.buffer).getInt32(0, true); }
  w32(va, v) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v, true); return this.write(va, b); }
  cstr(va, max = 4096) {
    const parts = []; let n = 0;
    for (;;) {
      const p = this.phys((va + n) >>> 0, false); if (p < 0) return null;
      const lim = PAGE - ((va + n) & 0xFFF); const ph = this.m.phys;
      let i = 0; while (i < lim && ph[p + i] !== 0) i++;
      parts.push(ph.slice(p, p + i)); n += i;
      if (i < lim || n >= max) break;
    }
    if (parts.length === 1) return parts[0];
    const o = new Uint8Array(n); let k = 0; for (const q of parts) { o.set(q, k); k += q.length; } return o;
  }
}
Machine.prototype.dvp = function () { if (this._dvpBuf !== this.memory.buffer) { this._dvpBuf = this.memory.buffer; this._dvp = new DataView(this.memory.buffer, this.memOff, this.memBytes); } return this._dvp; };

// ======================= ELF =======================
function parseElf(hdr) {
  const dv = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
  if (hdr[0] !== 0x7F || hdr[1] !== 0x45 || hdr[2] !== 0x4C || hdr[3] !== 0x46) throw new Error('not an ELF file');
  if (hdr[4] !== 1 || dv.getUint16(18, true) !== 3) throw new Error('not an i386 (ELF32 EM_386) binary');
  const e = { type: dv.getUint16(16, true), entry: dv.getUint32(24, true), phoff: dv.getUint32(28, true), phentsize: dv.getUint16(42, true), phnum: dv.getUint16(44, true), ph: [] };
  for (let i = 0; i < e.phnum; i++) {
    const o = e.phoff + i * e.phentsize;
    if (o + 32 > hdr.length) throw new Error('program headers beyond the first page');
    e.ph.push({ type: dv.getUint32(o, true), off: dv.getUint32(o + 4, true), va: dv.getUint32(o + 8, true), filesz: dv.getUint32(o + 16, true), memsz: dv.getUint32(o + 20, true), flags: dv.getUint32(o + 24, true), align: dv.getUint32(o + 28, true) });
  }
  return e;
}
const trunc = (a) => (a & ~0xFFF) >>> 0, roundUp = (a) => ((a + 0xFFF) & ~0xFFF) >>> 0;
// map one ELF image; file = {read(off,len), size}. Returns {bias, elf, end}
function loadElfImage(mem, file, baseHint) {
  const hdr = file.read(0, Math.min(file.size, 4096));
  const elf = parseElf(hdr);
  const loads = elf.ph.filter((p) => p.type === 1);
  if (!loads.length) throw new Error('ELF has no PT_LOAD');
  const lo = trunc(Math.min(...loads.map((p) => p.va))), hi = roundUp(Math.max(...loads.map((p) => p.va + p.memsz)));
  let bias = 0;
  if (elf.type === 3) {   // ET_DYN
    const at = baseHint ? (mem.overlaps(baseHint, baseHint + hi - lo) ? mem.findFree(hi - lo) : baseHint) : mem.findFree(hi - lo);
    if (at < 0) throw new Error('no room for the ELF image');
    bias = at - lo;
  }
  for (const p of loads) {
    const prot = ((p.flags & 4) ? PROT_READ : 0) | ((p.flags & 2) ? PROT_WRITE : 0) | ((p.flags & 1) ? PROT_EXEC : 0);
    const s = trunc(p.va + bias), fend = p.va + bias + p.filesz, mend = roundUp(p.va + bias + p.memsz);
    const fileEndPage = p.filesz ? roundUp(fend) : s;   // (a filesz-0 segment is all bss, from its first page)
    if (p.filesz) mem.map(s, fileEndPage - s, prot, 0x2, file, p.off - ((p.va + bias) - s), 'elf');
    if (mend > fileEndPage) mem.map(fileEndPage, mend - fileEndPage, prot, 0x22, null, 0, 'bss');
    // zero the tail of the last file page past filesz (it holds the next section's file bytes)
    if (p.filesz && (fend & 0xFFF) && p.memsz > p.filesz) {
      const z = Math.min(fileEndPage, p.va + bias + p.memsz) - fend;
      if (z > 0) mem.write(fend, new Uint8Array(z));
    }
  }
  const interp = elf.ph.find((p) => p.type === 3);
  let interpPath = null;
  if (interp) { const b = file.read(interp.off, interp.filesz); let n = b.indexOf(0); if (n < 0) n = b.length; interpPath = new TextDecoder().decode(b.subarray(0, n)); }
  const phdr = elf.ph.find((p) => p.type === 6);
  return { elf, bias, lo: lo + bias, end: hi + bias, interpPath, phdrVa: phdr ? phdr.va + bias : (lo + bias + elf.phoff) };
}

const AT = { NULL: 0, PHDR: 3, PHENT: 4, PHNUM: 5, PAGESZ: 6, BASE: 7, FLAGS: 8, ENTRY: 9, UID: 11, EUID: 12, GID: 13, EGID: 14, PLATFORM: 15, HWCAP: 16, CLKTCK: 17, SECURE: 23, RANDOM: 25, HWCAP2: 26, EXECFN: 31, MINSIGSTKSZ: 51 };
const STACK_TOP = 0xBFFFF000, STACK_SIZE = 8 << 20;
// exe = loadElfImage result; interp = same or null. Returns initial esp.
function setupStack(mem, exe, interp, argv, envp, execfn, ids) {
  mem.map(STACK_TOP - STACK_SIZE, STACK_SIZE, PROT_READ | PROT_WRITE, 0x22, null, 0, '[stack]');
  mem.stackLo = STACK_TOP - STACK_SIZE;
  const te = new TextEncoder();
  let sp = STACK_TOP;
  const pushBytes = (b) => { sp -= b.length; mem.write(sp, b); return sp; };
  const pushStr = (s) => { const b = typeof s === 'string' ? te.encode(s) : s; const z = new Uint8Array(b.length + 1); z.set(b); return pushBytes(z); };
  const fnp = pushStr(execfn);
  const envP = envp.map(pushStr).reverse().reverse();
  const argP = argv.map(pushStr);
  const plat = pushStr('i686');
  const rnd = new Uint8Array(16); (globalThis.crypto || require('crypto').webcrypto).getRandomValues(rnd);
  const rndP = pushBytes(rnd);
  sp &= ~15;
  const aux = [
    [AT.PHDR, exe.phdrVa], [AT.PHENT, 32], [AT.PHNUM, exe.elf.phnum], [AT.PAGESZ, PAGE], [AT.BASE, interp ? interp.bias + 0 : 0],
    [AT.FLAGS, 0], [AT.ENTRY, exe.elf.entry + exe.bias], [AT.UID, ids.uid], [AT.EUID, ids.uid], [AT.GID, ids.gid], [AT.EGID, ids.gid],
    [AT.SECURE, 0], [AT.RANDOM, rndP], [AT.HWCAP, 0x0789FBFF], [AT.HWCAP2, 0], [AT.CLKTCK, 100], [AT.PLATFORM, plat], [AT.EXECFN, fnp],
    [AT.NULL, 0],
  ];
  if (interp) aux[4][1] = interp.lo;
  const words = [argv.length, ...argP, 0, ...envP, 0, ...aux.flat()];
  sp -= words.length * 4; sp &= ~15;
  const b = new Uint8Array(words.length * 4), dv = new DataView(b.buffer);
  words.forEach((w, i) => dv.setUint32(i * 4, w >>> 0, true));
  mem.write(sp, b);
  return sp;
}

const X86 = { Machine, Mem, G, EAX, ECX, EDX, EBX, ESP, EBP, ESI, EDI, GS, PAGE, PROT_READ, PROT_WRITE, PROT_EXEC, K_BASE, GDT_TLS0, ERRCODE_VECS,
  parseElf, loadElfImage, setupStack, STACK_TOP, STACK_SIZE, CTX_BYTES, trunc, roundUp };
root.X86 = X86;
if (typeof module !== 'undefined' && module.exports) module.exports = X86;
})(typeof self !== 'undefined' ? self : globalThis);
