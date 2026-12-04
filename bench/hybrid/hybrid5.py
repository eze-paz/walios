# Hybrid, step 5:
# 1. The loop-checked copy is built off the kernel thread (a helper worker rewrites, then
#    WebAssembly.compile): a cold kernel no longer pays ~30-120 ms per module before its first
#    command (farm e2e A/B #4: COI median 154 -> 198 ms). A program runs on a worker until its
#    copy is ready.
# 2. In-process engine: a syscall made while JS is calling into the guest (dlopen running a side
#    module's constructors) must not take the optional quantum yield or a signal delivery: JSPI
#    cannot suspend through JS frames ("trying to suspend JS frames" -> dlopen failed; lua-cqueues).
# python -I hybrid5.py <kernel dir>
import sys
p = sys.argv[1] + '/wali-worker.js'; s = open(p, 'rb').read().decode()
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:80], s.count(a)); s = s.replace(a, b)

rep("""  if (HYBRID && !INPROC && INPROC_AVAILABLE && !modIrq.has(key)) {
    try { const ib = irqInstrument(b); if (ib) modIrq.set(key, new WebAssembly.Module(ib)); } catch (_) {}
  }""",
"""  if (HYBRID && !INPROC && INPROC_AVAILABLE && !modIrq.has(key)) irqPrepare(key, b);""")

rep("const DEAD_MEM = { buffer: new ArrayBuffer(0) };",
"""const DEAD_MEM = { buffer: new ArrayBuffer(0) };
// the loop-checked copies are made by a helper worker (irqInstrument's own source) and compiled
// off-thread, so the kernel thread never waits for them
let irqHelper = null, irqSeq = 0;
const irqPending = new Set(), irqCbs = new Map();
function irqPrepare(key, bytes) {
  if (irqPending.has(key)) return;
  try {
    if (!irqHelper) {
      const src = irqInstrument.toString() + '\\nonmessage = (e) => { let out = null; try { out = irqInstrument(e.data.b); } catch (_) {} postMessage({ id: e.data.id, out }, out ? [out.buffer] : []); };';
      irqHelper = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      irqHelper.onmessage = (e) => { const cb = irqCbs.get(e.data.id); irqCbs.delete(e.data.id); if (cb) cb(e.data.out); };
    }
    irqPending.add(key);
    const id = ++irqSeq;
    irqCbs.set(id, (out) => {
      if (!out) { irqPending.delete(key); return; }
      WebAssembly.compile(out).then((m) => { modIrq.set(key, m); }, () => {}).finally(() => irqPending.delete(key));
    });
    const copy = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes).slice();
    irqHelper.postMessage({ id, b: copy }, [copy.buffer]);
  } catch (_) { irqPending.delete(key); }
}""")

rep("""      if (inst.exports.__wasm_call_ctors) inst.exports.__wasm_call_ctors();""",
"""      // In-process: V8 refuses any suspending import called from wasm that JS entered directly
      // ("trying to suspend JS frames": the constructor's first syscall), so the constructors
      // run after this returns, on a promising stack of their own (the __wali_dlopen import).
      if (inst.exports.__wasm_call_ctors) { if (this._inproc) (this._ctorsQ = this._ctorsQ || []).push(inst.exports.__wasm_call_ctors); else inst.exports.__wasm_call_ctors(); }""")
rep("""      envI.__wali_dlopen = new WebAssembly.Suspending((p, fl) => {
        try { return dl(p, fl); }
        catch (e) {
          if (!(e instanceof NeedAsync)) throw e;
          return (async () => { let ne = e; for (;;) { await ne.promise; try { return dl(p, fl); } catch (e2) { if (!(e2 instanceof NeedAsync)) throw e2; ne = e2; } } })();
        }
      });""",
"""      // the constructors dlopen queued (see dlopen) run here, each on its own promising stack
      const ctors = (h) => {
        const q = S._ctorsQ; if (!q || !q.length) return h;
        S._ctorsQ = [];
        return (async () => {
          try { for (const f of q) await WebAssembly.promising(f)(); }
          catch (e) { if (e instanceof ExitError) throw e; post('[host] dlopen(' + S.cstr(p0) + ') failed at [call_ctors]: ' + ((e && e.message) || e) + '\\n', 2); return -1; }
          S.refresh(); return h;
        })();
      };
      let p0 = 0;
      envI.__wali_dlopen = new WebAssembly.Suspending((p, fl) => {
        p0 = p;
        try { return ctors(dl(p, fl)); }
        catch (e) {
          if (!(e instanceof NeedAsync)) throw e;
          return (async () => { let ne = e; for (;;) { await ne.promise; try { return await ctors(dl(p, fl)); } catch (e2) { if (!(e2 instanceof NeedAsync)) throw e2; ne = e2; } } })();
        }
      });""")
rep("""|| special || S.sig.pending.size || S.stopped || S._dead !== undefined || Date.now() - S.lastYield >= QUANTUM_MS) return slow(a2);""",
"""|| special || (!S._sync && (S.sig.pending.size || S.stopped || Date.now() - S.lastYield >= QUANTUM_MS)) || S._dead !== undefined) return slow(a2);""")
open(p, 'wb').write(s.encode()); print('hybrid5 patched', p)

s = open(p, 'rb').read().decode()
rep("""    if ('__stackhop' in wali) wali.__stackhop = new WebAssembly.Suspending(async () => {
      const ex = S.inst.exports;
      await WebAssembly.promising(ex.__stackhop_enter)();
      ex.__stackhop_done.value = 0;
    });""",
"""    if ('__stackhop' in wali) wali.__stackhop = new WebAssembly.Suspending(() => {
      const ex = S.inst.exports;
      // JS frames below (dlopen running constructors): no suspension possible -- run on here
      if (S._sync) { ex.__stackhop_enter(); ex.__stackhop_done.value = 0; return; }
      return WebAssembly.promising(ex.__stackhop_enter)().then(() => { ex.__stackhop_done.value = 0; });
    });""")
open(p, 'wb').write(s.encode()); print('hybrid5: stackhop under JS frames')
