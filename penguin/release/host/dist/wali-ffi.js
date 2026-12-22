export function waliFfiImports(exp) {
  const VT = { i: 0x7f, j: 0x7e, f: 0x7d, d: 0x7c };
  const freeIdx = [];
  const dv = () => new DataView(exp().memory.buffer, exp().__at || 0);
  const tbl = () => exp().__indirect_function_table;
  const sigOf = (p) => { const u = new Uint8Array(exp().memory.buffer, exp().__at || 0); let s = ''; while (u[p]) s += String.fromCharCode(u[p++]); return s; };
  const rd = (d, c, o) => (c === 'i' ? d.getInt32(o, true) : c === 'j' ? d.getBigInt64(o, true) : c === 'f' ? d.getFloat32(o, true) : d.getFloat64(o, true));
  const wr = (d, c, o, v) => { if (c === 'i') d.setInt32(o, v, true); else if (c === 'j') d.setBigInt64(o, BigInt(v), true); else if (c === 'f') d.setFloat32(o, v, true); else if (c === 'd') d.setFloat64(o, v, true); };
  const args = (sig, slots) => { const d = dv(), a = []; for (let i = 1; i < sig.length; i++) a.push(rd(d, sig[i], slots + 8 * (i - 1))); return a; };
  // A wasm function of signature sig that calls f: the only way to put a JS function in a
  // wasm table is to import it into a module of its own and take the export.
  const leb = (n) => { const b = []; do { let x = n & 0x7f; n >>>= 7; if (n) x |= 0x80; b.push(x); } while (n); return b; };
  const sec = (id, body) => [id, ...leb(body.length), ...body];
  const wasmFn = (sig, f) => {
    const ps = [...sig.slice(1)].map((c) => VT[c]), rs = sig[0] === 'v' ? [] : [VT[sig[0]]];
    const bytes = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
      ...sec(1, [1, 0x60, ...leb(ps.length), ...ps, ...leb(rs.length), ...rs]),
      ...sec(2, [1, 1, 0x65, 1, 0x66, 0, 0]),            // import e.f : type 0
      ...sec(7, [1, 1, 0x66, 0, 0])]);                    // export f = function 0
    return new WebAssembly.Instance(new WebAssembly.Module(bytes), { e: { f } }).exports.f;
  };
  // binaryen --fpcast-emu (build/workarounds/fpcast-all.txt: every GObject program) gives every table
  // entry ONE type: N i64 params -> i64 (N = max-func-params, 16 or 32), values converted as
  // binaryen's toABI/fromABI do (i32 zero-extended, floats reinterpreted). Calls into such a
  // table, and closures put in it, use that type: else GTK's generic marshaller hands
  // BigInts back where C expects an int ("Cannot convert a BigInt value to a number").
  const cv = new DataView(new ArrayBuffer(8));
  const fpN = (f, expect) => (f.length !== expect && (f.length === 16 || f.length === 32) ? f.length : 0);
  const toAbi = (c, v) => (c === 'i' ? BigInt(v >>> 0) : c === 'j' ? BigInt.asIntN(64, BigInt(v))
    : c === 'f' ? (cv.setFloat32(0, v, true), BigInt(cv.getUint32(0, true))) : (cv.setFloat64(0, v, true), cv.getBigInt64(0, true)));
  const fromAbi = (c, v) => (c === 'i' ? Number(BigInt.asIntN(32, v)) : c === 'j' ? BigInt.asIntN(64, v)
    : c === 'f' ? (cv.setUint32(0, Number(BigInt.asUintN(32, v)), true), cv.getFloat32(0, true)) : (cv.setBigInt64(0, v, true), cv.getFloat64(0, true)));
  const abiArgs = (sig, vals, N) => { const a = vals.map((v, i) => toAbi(sig[i + 1], v)); while (a.length < N) a.push(0n); return a; };
  // f(vals) where f is a table entry of C signature sig (fpcast-aware); r = raw result
  const invoke = (f, sig, vals) => { const N = fpN(f, sig.length - 1);
    if (!N) return f(...vals);
    const r = f(...abiArgs(sig, vals, N)); return sig[0] === 'v' ? undefined : fromAbi(sig[0], r); };
  // A variadic C function called without its variadic part declared: ctypes passes every
  // argument as a fixed one unless argtypes names the fixed ones (libc.printf(b"%d", 7): the
  // usual way on Linux, where x86-64 and arm64 pass variadic and fixed arguments alike). In wasm a
  // variadic function takes its fixed parameters plus ONE i32, the address of a buffer holding
  // the rest (clang's wasm32 ABI) -- so the extra values became that address ('%d' printed 0,
  // '%s' "(null)"). When the table entry takes fewer parameters than the call carries, the
  // values past its last-but-one go in such a buffer, laid out as walios' libffi lays out a
  // declared variadic call (build/compiler/libffi/ffi.c va_layout: each aligned to max(4, its size)),
  // on the caller's stack below __stack_pointer, as alloca would.
  // Only for libc's variadic functions, known by their exported function object: a table
  // entry's parameter count alone does not tell (CPython's ctypes cast() takes fewer wasm
  // parameters than ctypes passes it, and is not variadic).
  const VA_NAMES = 'printf fprintf sprintf snprintf dprintf asprintf scanf fscanf sscanf syslog open open64 openat openat64 fcntl fcntl64 ioctl execl execlp execle prctl mremap semctl ulimit err errx warn warnx error error_at_line strfmon swprintf wprintf fwprintf wscanf fwscanf swscanf'.split(' ');
  let vaFns = null;
  const isVa = (f) => { if (!vaFns) { vaFns = new Set(); const X = exp(); for (const nm of VA_NAMES) if (typeof X[nm] === 'function') vaFns.add(X[nm]); } return vaFns.has(f); };
  const vaPack = (f, sig, vals) => {
    const n = sig.length - 1, k = f.length - 1;
    if (k < 0 || f.length >= n || fpN(f, n) || !isVa(f)) return null;   // (a call that matches the arity was declared variadic: argtypes)
    const sp = exp().__stack_pointer;
    if (!(sp instanceof WebAssembly.Global)) return null;
    let off = 0; const offs = [];
    for (let i = k; i < n; i++) { const c = sig[i + 1], sz = c === 'j' || c === 'd' ? 8 : 4; off = (off + sz - 1) & ~(sz - 1); offs.push(off); off += sz; }
    const old = sp.value, buf = (old - off - 16) & ~15, d = dv();
    for (let i = k; i < n; i++) wr(d, sig[i + 1], buf + offs[i - k], vals[i]);
    sp.value = buf;
    return { sig: sig.slice(0, k + 1) + 'i', vals: [...vals.slice(0, k), buf], done: () => { sp.value = old; } };
  };
  const call = (fn, sigP, slots, ret) => {
    let sig = sigOf(sigP), f = tbl().get(fn), vals = args(sig, slots);
    const va = vaPack(f, sig, vals); if (va) { sig = va.sig; vals = va.vals; }
    let r; try { r = invoke(f, sig, vals); } finally { if (va) va.done(); }
    if (sig[0] !== 'v') wr(dv(), sig[0], ret, r);
  };
  const closure = (idx, sigP, clo, bufFn, enterFn) => {
    const sig = sigOf(sigP), n = sig.length - 1, T = tbl();
    const N = fpN(T.get(bufFn), 2);   // the guest is fpcast-emu'd: the closure takes the uniform type too
    // slots come from the guest's malloc (bufFn), so a closure may re-enter itself
    const fill = (a) => { if (N) a = a.map((v, i) => fromAbi(sig[i + 1], v));
      const b = invoke(T.get(bufFn), 'iii', [0, 8 * (n + 1)]), d = dv(); a.forEach((v, i) => wr(d, sig[i + 1], b + 8 * (i + 1), v)); return b; };
    const done = (b) => { const r = sig[0] === 'v' ? undefined : rd(dv(), sig[0], b); invoke(T.get(bufFn), 'iii', [b, 0]);
      return N ? (sig[0] === 'v' ? 0n : toAbi(sig[0], r)) : r; };
    const h = (...a) => { const b = fill(a); invoke(T.get(enterFn), 'vii', [clo, b]); return done(b); };
    T.set(idx, wasmFn(N ? 'j' + 'j'.repeat(N) : sig, h));
    return 0;
  };
  return {
    __wali_ffi_call: call,
    __wali_ffi_table_alloc: () => { return freeIdx.length ? freeIdx.pop() : tbl().grow(1); },
    __wali_ffi_closure: closure,
    __wali_ffi_closure_free: (idx) => { tbl().set(idx, null); freeIdx.push(idx); },
  };
}
