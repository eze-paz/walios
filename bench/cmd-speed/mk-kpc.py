# KPC = <src> + per-module cache of WebAssembly.Module.imports/exports/customSections.
# Every process start re-read them (3x imports, 2x exports, 2x a custom section): 1.6-4 ms of
# a ~10 ms /bin/true on GitHub runners (fork.plan / exec.plan probes). They never change for
# a compiled Module, and every caller only reads the arrays. SPIKE.
import shutil, sys
src = sys.argv[1] if len(sys.argv) > 1 else 'C:/w/bench-ri/KTR2'
dst = sys.argv[2] if len(sys.argv) > 2 else 'C:/w/bench-ri/KPC'
shutil.rmtree(dst, ignore_errors=True); shutil.copytree(src, dst)
p = dst + '/wali-worker.js'; s = open(p, 'rb').read().decode()
n_imp = s.count('WebAssembly.Module.imports('); n_exp = s.count('WebAssembly.Module.exports('); n_cs = s.count('WebAssembly.Module.customSections(')
s = s.replace('WebAssembly.Module.imports(', 'modImports(').replace('WebAssembly.Module.exports(', 'modExports(').replace('WebAssembly.Module.customSections(', 'modCustom(')
helpers = r"""// per-Module cache of its import/export lists and custom sections (they never change)
const _modMeta = new WeakMap();
function _mm(m) { let x = _modMeta.get(m); if (!x) { x = { cs: new Map() }; _modMeta.set(m, x); } return x; }
function modImports(m) { const x = _mm(m); return x.imp || (x.imp = WebAssembly.Module.imports(m)); }
function modExports(m) { const x = _mm(m); return x.exp || (x.exp = WebAssembly.Module.exports(m)); }
function modCustom(m, name) { const x = _mm(m); let c = x.cs.get(name); if (!c) { c = WebAssembly.Module.customSections(m, name); x.cs.set(name, c); } return c; }
"""
a = 'function compileGuest(key, bytes) {'
assert s.count(a) == 1
s = s.replace(a, helpers + a)
open(p, 'wb').write(s.encode())
print('kpc', n_imp, n_exp, n_cs)
