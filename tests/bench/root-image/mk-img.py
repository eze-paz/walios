# Put img-core.js and its hooks into a walios kernel/wali-worker.js (in place).
#   python -I mk-img.py <kernel dir>
import os, sys
p = sys.argv[1] + '/wali-worker.js'; s = open(p, 'rb').read().decode()
core = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'img-core.js'), 'rb').read().decode().replace('\r\n', '\n')
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:80], s.count(a)); s = s.replace(a, b)
rep("class NeedAsync extends Error {", core
    + "// every structural change of the RAM filesystem counts as a mutation (dskDirty)\n"
    + "for (const M of [files, dirs, dirModes, dirOwners, dirMtimes, dirCtimes]) { const s0 = M.set.bind(M), d0 = M.delete.bind(M); M.set = (k, v) => { if (dskUnder(k)) { dskDirty++; if (M === files && v && typeof v === 'object') v.dsk = 1; } return s0(k, v); }; M.delete = (k) => { if (dskUnder(k)) dskDirty++; return d0(k); }; }\n"
    + "class NeedAsync extends Error {")
rep("  if (f.pages || pos + bytes.length > SPARSE_AT) return sparseWrite(f, pos, bytes);",
    "  f.dv = (f.dv | 0) + 1; if (f.dsk) dskDirty++; if (!(pos >= f.dskBase)) f.dskAO = false;   // the disk image's change test (dskScan); a write before the saved end is not an append\n  if (f.pages || pos + bytes.length > SPARSE_AT) return sparseWrite(f, pos, bytes);")
rep("function sparseWrite(f, pos, bytes) {\n", "function sparseWrite(f, pos, bytes) {\n  f.dv = (f.dv | 0) + 1; if (f.dsk) dskDirty++; if (!(pos >= f.dskBase)) f.dskAO = false;\n")
rep("function truncFile(f, n) {\n", "function truncFile(f, n) {\n  f.dv = (f.dv | 0) + 1; if (f.dsk) dskDirty++; f.dskAO = false;\n")
rep("    manifest = m.manifest || {};\n",
    "    if (m.disk) { if (!dsk) await dskMount(norm(m.disk, '/'), m.diskStore || '.walios-image', { prefix: m.diskPrefix, writable: m.diskWritable, migrate: m.diskMigrate }); else await dskSync('run-start'); }   // /root in a disk image\n    manifest = m.manifest || {};\n")
rep("    straceFlush();\n    self.postMessage({ t: 'exit', code: exitCodeOf(code)",
    "    if (dsk) await dskSync('run-end');\n    straceFlush();\n    self.postMessage({ t: 'exit', code: exitCodeOf(code)")
rep("      const now = performance.now(), lag = Math.max(0, now - tickAt - 1000); tickAt = now;",
    "      const now = performance.now(), lag = Math.max(0, now - tickAt - 1000); tickAt = now;\n      if (dsk && (dsk.tick = (dsk.tick | 0) + 1) % (DSK_TICK_MS / 1000) === 0) dskSync('tick');")
rep("        if (!f || f.br === undefined || !f.brId) return 0n;\n        const br = initOpfs(); if (!br) return err(E.IO);",
    "        if (!f || f.br === undefined || !f.brId) { if (dsk && h.path && underPath(h.path, dsk.mount)) dskSync('fsync', 'always'); return 0n; }\n        const br = initOpfs(); if (!br) return err(E.IO);")
rep("      case 'sync': return 0n;", "      case 'sync': if (dsk) dskSync('sync', 'always'); return 0n;")
rep("      case 'syncfs': return S.fds.has(a[0]) ? 0n : err(E.BADF);", "      case 'syncfs': if (!S.fds.has(a[0])) return err(E.BADF); if (dsk) dskSync('syncfs', 'always'); return 0n;")
rep("const PROC_FILES = ['cpuinfo',", "const PROC_FILES = ['walios-disk', 'cpuinfo',")
rep("function procGlobalText(name) {", "function procGlobalText(name) { if (name === 'walios-disk') return dskStatText();")
rep("  if (m.t !== 'run') return;\n", "  if (m.t === 'fsop') { dskFsop(m); return; }\n  if (m.t !== 'run') return;\n")
sysfn = "  sys0(name, a) {\n" if "  sys0(name, a) {\n    const S = this;\n" in s else "  sys(name, a) {\n"   # sys0 since the inotify wrapper
rep(sysfn + "    const S = this;\n", sysfn + "    const S = this;\n    if (dsk) dskSysHook(name, a);\n")
rep("      else { f.data = new Uint8Array(0); f.mtimeMs = f.ctimeMs = Date.now(); }\n      f.size = 0;",
    "      else { f.data = new Uint8Array(0); f.mtimeMs = f.ctimeMs = Date.now(); }\n      f.size = 0; f.dv = (f.dv | 0) + 1; if (f.dsk) dskDirty++; f.dskAO = false;")
rep("    if (m.disk) { if (!dsk)", "    if (m.diskVerify) { self.__dskVerify = true; if (dsk) dsk.verify = true; }   // tests: scan every pass, count changes the mutation count missed\n    if (m.disk) { if (!dsk)")
rep("    if (m.opfs) {\n      opfsMount = norm(m.opfs, '/'); mkdirp(opfsMount); mountSetOpfs(opfsMount);\n      // Hidden",
    "    if (m.disk && m.opfs && norm(m.opfs, '/') === norm(m.disk, '/')) m.opfs = null;   // the bridge never goes on top of the disk image (a host's default opfs: '/root')\n    if (m.opfs) {\n      opfsMount = norm(m.opfs, '/'); mkdirp(opfsMount); mountSetOpfs(opfsMount);\n      // Hidden")
open(p, 'wb').write(s.encode()); print('img ->', p)
