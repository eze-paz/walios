#!/bin/bash
# vmlinux-hib.wasm for hibernation (notes/hibernate.md). Runs on the Mac mini (Binaryen), never on the walios PC:
#   bash build.sh <vmlinux.wasm> <out.wasm> [onlylist file]   (BIN: Binaryen's bin folder)
# 1. The wait in __switch_to (a task waits there for a CPU while it is switched out) calls the import kernel.hib_wait instead of
#    memory.atomic.wait32 (same operands and result), so JavaScript sees the task block and its stack.
# 2. The kernel's mutable globals are exported (hib_g_<name>), to save and restore them.
# 3. With an onlylist: Asyncify for those functions only (every other function is left as it is).
# Binaryen's text form drops custom sections: the kernel's own (.linux.*) are copied from the input onto the end of the output.
set -euo pipefail
FEAT="--enable-threads --enable-mutable-globals --enable-nontrapping-float-to-int --enable-simd --enable-bulk-memory --enable-sign-ext --enable-exception-handling --enable-reference-types --enable-multivalue --enable-extended-const --enable-bulk-memory-opt --enable-call-indirect-overlong"   # the input's own (wasm-opt --print-features)
in=$1; out=$2; list=${3:-}; BIN=${BIN:-$HOME/penguin/asyncify-xfce/binaryen/bin}; NODE=${NODE:-$HOME/.local/node/bin/node}
t=$(mktemp -d); trap 'rm -rf $t' EXIT
$BIN/wasm-dis "$in" -o $t/a.wat
$NODE - $t/a.wat <<'JS'
const fs = require('fs'), f = process.argv[2]; let s = fs.readFileSync(f, 'utf8');
const imp = s.indexOf('\n (import "virtio" "set_features"'); if (imp < 0) throw new Error('import anchor');
const eol = s.indexOf('\n', imp + 1); s = s.slice(0, eol) + '\n (import "kernel" "hib_wait" (func $hib_wait (param i32 i32 i64) (result i32)))' + s.slice(eol);
const a = s.indexOf('\n (func $__switch_to '), b = s.indexOf('\n (func ', a + 10), body = s.slice(a, b);
if (body.split('(memory.atomic.wait32').length !== 2) throw new Error('wait anchor');
s = s.slice(0, a) + body.replace('(memory.atomic.wait32', '(call $hib_wait') + s.slice(b);
const globs = [...s.matchAll(/\n \(global \$(\S+) \(mut i32\)/g)].map((m) => m[1]); if (!globs.includes('__stack_pointer')) throw new Error('globals');
const ex = s.indexOf('\n (export "syscall"'); s = s.slice(0, ex) + globs.map((g) => `\n (export "hib_g_${g}" (global $${g}))`).join('') + s.slice(ex);
fs.writeFileSync(f, s); console.log('globals exported: ' + globs.join(' '));
JS
$BIN/wasm-as $FEAT -g $t/a.wat -o $t/b.wasm
if [ -n "$list" ]; then
  $BIN/wasm-opt $FEAT -g $t/b.wasm --asyncify --pass-arg=asyncify-onlylist@@"$list" \
    --pass-arg=asyncify-imports@kernel.hib_wait -o $t/c.wasm
else cp $t/b.wasm $t/c.wasm; fi
$NODE - "$in" $t/c.wasm "$out" <<'JS'
const fs = require('fs'), [src, mid, dst] = process.argv.slice(2), b = fs.readFileSync(src), keep = [];
const leb = (p) => { let r = 0, s = 0, x; do { x = b[p.i++]; r |= (x & 127) << s; s += 7; } while (x & 128); return r >>> 0; };
for (let i = 8; i < b.length;) { const st = i, id = b[i++], p = { i }, n = leb(p), end = p.i + n;
  if (id === 0) { const q = { i: p.i }, l = leb(q), name = b.toString('utf8', q.i, q.i + l); if (name.startsWith('.linux.')) keep.push(b.subarray(st, end)); }
  i = end; }
fs.writeFileSync(dst, Buffer.concat([fs.readFileSync(mid), ...keep])); console.log('custom sections kept: ' + keep.length + ', bytes ' + fs.statSync(dst).size);
JS
