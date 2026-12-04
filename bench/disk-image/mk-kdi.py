# KDI = a kernel + the disk image mount (SPIKE, option F): kdi-core.js plus its hooks.
#   python -I mk-kdi.py <src kernel dir> <dst dir>
import os, shutil, sys
src, dst = sys.argv[1], sys.argv[2]
shutil.rmtree(dst, ignore_errors=True); shutil.copytree(src, dst)
p = dst + '/wali-worker.js'; s = open(p, 'rb').read().decode()
core = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'kdi-core.js'), 'rb').read().decode().replace('\r\n', '\n')
def rep(a, b):
    global s
    assert s.count(a) == 1, (a[:80], s.count(a)); s = s.replace(a, b)
rep("class NeedAsync extends Error {", core + "class NeedAsync extends Error {")
# data versions: every write/truncate of a RAM file bumps f.dv (the sync scan's change test)
rep("  if (f.pages || pos + bytes.length > SPARSE_AT) return sparseWrite(f, pos, bytes);",
    "  f.dv = (f.dv | 0) + 1;\n  if (f.pages || pos + bytes.length > SPARSE_AT) return sparseWrite(f, pos, bytes);")
rep("function sparseWrite(f, pos, bytes) {\n", "function sparseWrite(f, pos, bytes) {\n  f.dv = (f.dv | 0) + 1;\n")
rep("function truncFile(f, n) {\n", "function truncFile(f, n) {\n  f.dv = (f.dv | 0) + 1;\n")
# mount at run time
rep("    manifest = m.manifest || {};\n", "    if (m.disk && !dsk) await dskMount(norm(m.disk, '/'), m.diskStore || 'walios-disk');\n    manifest = m.manifest || {};\n")
# sync at the end of every run, and on a timer while one is going
rep("    straceFlush();\n    self.postMessage({ t: 'exit', code: exitCodeOf(code)",
    "    if (dsk) dskSync('run-end');\n    straceFlush();\n    self.postMessage({ t: 'exit', code: exitCodeOf(code)")
rep("      const now = performance.now(), lag = Math.max(0, now - tickAt - 1000); tickAt = now;",
    "      const now = performance.now(), lag = Math.max(0, now - tickAt - 1000); tickAt = now;\n      if (dsk && (dsk.tick = (dsk.tick | 0) + 1) % (DSK_TICK_MS / 1000) === 0) dskSync('tick');")
# fsync / fdatasync on a mount file, sync, syncfs
rep("        if (!f || f.br === undefined || !f.brId) return 0n;\n        const br = initOpfs(); if (!br) return err(E.IO);",
    "        if (!f || f.br === undefined || !f.brId) { if (dsk && h.path && underPath(h.path, dsk.mount) && dskSync('fsync')) return err(E.IO); return 0n; }\n        const br = initOpfs(); if (!br) return err(E.IO);")
rep("      case 'sync': return 0n;", "      case 'sync': if (dsk) dskSync('sync'); return 0n;")
rep("      case 'syncfs': return S.fds.has(a[0]) ? 0n : err(E.BADF);", "      case 'syncfs': if (!S.fds.has(a[0])) return err(E.BADF); if (dsk) dskSync('syncfs'); return 0n;")
# /proc/walios-disk: the image's numbers
rep("const PROC_FILES = ['cpuinfo',", "const PROC_FILES = ['walios-disk', 'cpuinfo',")
rep("function procGlobalText(name) {", "function procGlobalText(name) { if (name === 'walios-disk') return dskStatText();")
open(p, 'wb').write(s.encode()); print('kdi ->', dst)
