import shutil
import sys; src=sys.argv[1]; dst=sys.argv[2]
shutil.rmtree(dst, ignore_errors=True); shutil.copytree(src, dst)
p=dst+'/wali-worker.js'
s=open(p,'rb').read().decode()
def rep(a,b,cnt=1):
    global s
    assert s.count(a)==cnt,(a[:80],s.count(a)); s=s.replace(a,b)
rep("function statsSnapshot(t0) {", "const TP = {}; function tpAdd(k, ms) { const o = TP[k] || (TP[k] = { n: 0, ms: 0 }); o.n++; o.ms += ms; }\nself.__TP = TP;\nfunction statsSnapshot(t0) {")
rep("{ wisp: wispStat, autostarts:", "{ tp: TP, wisp: wispStat, autostarts:")
i0=s.index("  async runInWorker(opts) {"); i1=s.index("    procCount++;\n", i0)+len("    procCount++;\n")
s=s[:i1]+"    const _t0 = performance.now(), _k = (opts && opts.forkFrom) ? 'fork' : 'exec'; let _t = _t0;\n    const _mark = (ph) => { const n = performance.now(); tpAdd(_k + '.' + ph, n - _t); _t = n; };\n"+s[i1:]
rep("""    this._plan = plan;
    // Staging buffer""", """    this._plan = plan;
    const _src = recw ? 'recw' : spare ? 'spare' : 'cold'; _mark('plan');
    // Staging buffer""")
rep("""    let w = boot0.w, r = boot0.r, ctl = boot0.ctl;""", """    let w = boot0.w, r = boot0.r, ctl = boot0.ctl; _mark('boot.' + _src);""")
rep("""    try { if (!wasmMemPressure) prepareSpare(this.modKey, plan); } catch (_) {}""", """    _mark('oomchk'); try { if (!wasmMemPressure) prepareSpare(this.modKey, plan); } catch (_) {} _mark('prepSpare');""")
rep("""
    if (opts && opts.forkFrom) {
      // Copy the parent's linear memory""", """
    _mark('pristine');
    if (opts && opts.forkFrom) {
      // Copy the parent's linear memory""")
rep("""      const dst8 = new Uint8Array(this.memory.buffer);
      forkCopyPages(dst8, src, hw, deadBelow(this.modKey, opts.sp));""", """      _mark('forkscan');
      const dst8 = new Uint8Array(this.memory.buffer);
      forkCopyPages(dst8, src, hw, deadBelow(this.modKey, opts.sp)); _mark('forkcopy');""")
rep("""    const res = await this._serve(w, ctl, plan, bulk, st, true, this.pid);
    for (const t of this._threads || []) { try { t.terminate(); } catch (_) {} }""", """    _mark('post');
    const res = await this._serve(w, ctl, plan, bulk, st, true, this.pid);
    _mark(res.replaced !== undefined ? 'run(execd)' : 'run'); tpAdd(_k + '.TOTAL', performance.now() - _t0);
    for (const t of this._threads || []) { try { t.terminate(); } catch (_) {} }""")
rep("""        let started;
        const boot = new Promise((res) => { started = res; });""", """        let started; const _f0 = performance.now();
        const boot = new Promise((res) => { started = res; });""")
rep("""        await Promise.race([boot, task]);
        reply(BigInt(childPid));""", """        await Promise.race([boot, task]);
        tpAdd('parent.forkWait', performance.now() - _f0);
        reply(BigInt(childPid));""")
rep("""        const target = await resolveExec(path, av, this.cwd.p, this.modKey, 0);
        // The await above""", """        const _e0 = performance.now();
        const target = await resolveExec(path, av, this.cwd.p, this.modKey, 0);
        tpAdd('execve.resolve', performance.now() - _e0);
        // The await above""")
rep("""      case 'wait4': return await S.wait4Async(a);""", """      case 'wait4': { const _w0 = performance.now(); try { return await S.wait4Async(a); } finally { tpAdd('wait4', performance.now() - _w0); } }""")
open(p,'wb').write(s.encode())
print('patched')
s=open(p,'rb').read().decode()
rep("function offerRecycled(modKey, w, memory) {", "function offerRecycled(modKey, w, memory) { tpAdd('cnt.offerRecycled', 0);")
rep("  const e = q && q.shift();\n  if (!e) return null;", "  const e = q && q.shift();\n  if (!e) { tpAdd('cnt.takeRecycled.miss', 0); return null; } tpAdd('cnt.takeRecycled.hit', 0);")
rep("    const recw = this.sharedMem ? null : takeRecycled(this.modKey);", "    if (this.sharedMem) tpAdd('cnt.hadSharedMem.' + _k, 0);\n    const recw = this.sharedMem ? null : takeRecycled(this.modKey);")
rep("        w.terminate();\n        // NOT retire()", "        tpAdd('cnt.execTerminatesWorker', 0); w.terminate();\n        // NOT retire()")
open(p,'wb').write(s.encode())
print('patched2')
s=open(p,'rb').read().decode()
rep("""  const b = walifyModule(bytes);
  modCache.set(key, new WebAssembly.Module(b));
  modSigs.set(key, parseImportSigs(b));""", """  const _c0 = performance.now();
  const b = walifyModule(bytes); const _c1 = performance.now();
  modCache.set(key, new WebAssembly.Module(b)); const _c2 = performance.now();
  modSigs.set(key, parseImportSigs(b));
  tpAdd('compile.walify ' + key.slice(-40), _c1 - _c0); tpAdd('compile.Module ' + key.slice(-40) + ' ' + (b.length >> 10) + 'K', _c2 - _c1); tpAdd('compile.sigs ' + key.slice(-40), performance.now() - _c2);""")
open(p,'wb').write(s.encode())
print('patched3')
