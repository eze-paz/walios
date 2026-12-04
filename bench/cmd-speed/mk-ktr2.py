# KTR2 = KTR + guest-worker probes (posted as {t:'tp'}) + kernel hop probes
import shutil, sys
src=sys.argv[1] if len(sys.argv)>1 else 'C:/w/bench-ri/KTR'; dst=sys.argv[2] if len(sys.argv)>2 else 'C:/w/bench-ri/KTR2'
shutil.rmtree(dst, ignore_errors=True); shutil.copytree(src, dst)
def patch(fn, pairs):
    p=dst+'/'+fn; s=open(p,'rb').read().decode()
    for a,b in pairs:
        assert s.count(a)==1,(fn,a[:70],s.count(a)); s=s.replace(a,b)
    open(p,'wb').write(s.encode())
patch('wali-proc-worker.js', [
 ("let forkState = 'none', forkRet = 0n, asyncifyBuf = 0;",
  "let forkState = 'none', forkRet = 0n, asyncifyBuf = 0;\nconst ABS = () => performance.timeOrigin + performance.now(); let _wF0 = 0, _wF1 = 0, _wF2 = 0, _wChild = false;\nconst wtp = (k, ms) => self.postMessage({ t: 'tp', k, ms });"),
 ("          if (forkState === 'rewinding') { inst.exports.asyncify_stop_rewind(); forkState = 'none'; return forkRet; }",
  "          if (forkState === 'rewinding') { inst.exports.asyncify_stop_rewind(); forkState = 'none'; if (_wF2) wtp(_wChild ? 'W.child.rewind' : 'W.parent.rewind', performance.now() - _wF2); _wF2 = 0; _wChild = false; return forkRet; }\n          _wF0 = performance.now();"),
 ("      inst.exports.asyncify_stop_unwind();\n",
  "      inst.exports.asyncify_stop_unwind(); wtp('W.parent.unwind', performance.now() - _wF0);\n"),
 ("      cpuPark();\n      Atomics.store(i32, 0, ST_FORKED);",
  "      cpuPark(); _wF1 = performance.now();\n      Atomics.store(i32, 0, ST_FORKED);"),
 ("      forkRet = i64[RET >> 3];\n      Atomics.store(i32, 0, ST_IDLE);",
  "      forkRet = i64[RET >> 3]; wtp('W.parent.parkWait', performance.now() - _wF1); _wF2 = performance.now();\n      Atomics.store(i32, 0, ST_IDLE);"),
 ("    asyncifyBuf = m.asyncifyBuf; forkRet = 0n; forkState = 'rewinding';",
  "    asyncifyBuf = m.asyncifyBuf; forkRet = 0n; forkState = 'rewinding'; if (m.at) wtp('W.child.rewindMsgHop', ABS() - m.at); _wF2 = performance.now(); _wChild = true;"),
 ("  self.postMessage({ t: 'exit', code, dl: dlHandles.length > 0 });",
  "  self.postMessage({ t: 'exit', code, dl: dlHandles.length > 0, at: ABS() });"),
 ("  if (m.t === 'run') {", "  if (m.t === 'run') { if (m.at) wtp('W.runMsgHop', ABS() - m.at);"),
])
patch('wali-worker.js', [
 ("      if (m.t === 'ready') { this._procReady(m); return; }",
  "      if (m.t === 'ready') { this._procReady(m); return; }\n      if (m.t === 'tp') { tpAdd(m.k, m.ms); return; }"),
 ("      if (m.t === 'exit') { st.exit = m.code;",
  "      if (m.t === 'exit') { if (m.at) tpAdd('K.exitMsgHop', performance.timeOrigin + performance.now() - m.at); st.exit = m.code;"),
 ("      w.postMessage({ t: 'rewind', asyncifyBuf: opts.asyncifyBuf,", "      w.postMessage({ t: 'rewind', at: performance.timeOrigin + performance.now(), asyncifyBuf: opts.asyncifyBuf,"),
 ("      w.postMessage({ t: 'run' });", "      w.postMessage({ t: 'run', at: performance.timeOrigin + performance.now() });"),
 ("    _mark(res.replaced !== undefined ? 'run(execd)' : 'run');", "    _mark(res.replaced !== undefined ? 'run(execd)' : 'run'); this._serveEnd = performance.now();"),
 ("            this.reaped.set(childPid, code);\n", "            this.reaped.set(childPid, code); if (child._serveEnd) tpAdd('K.serveEndToReap', performance.now() - child._serveEnd); this._reapAt = performance.now();\n"),
 ("try { return await S.wait4Async(a); } finally { tpAdd('wait4', performance.now() - _w0); }",
  "try { return await S.wait4Async(a); } finally { tpAdd('wait4', performance.now() - _w0); if (S._reapAt) { tpAdd('K.reapToWait4Return', performance.now() - S._reapAt); S._reapAt = 0; } }"),
])
print('ktr2')
