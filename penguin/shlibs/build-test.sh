#!/bin/bash
# Builds the load-time linking test (test/*.c) with the farm's toolchain, on Actions (penguin-shlibs.yml):
#   liba.so, libb.so (needs liba.so): wasm side modules (dylink.0), linked as the farm links Python/Lua/Perl C modules but with
#   undefined symbols left for the loader (--unresolved-symbols=import-dynamic) instead of a runtime's export list;
#   main.wasm: a farm program (wali-cc) whose undefined symbols become imports, which exports the libc symbols the libraries use.
# The farm compiles with hidden visibility (only WALI_SIDE builds get default), so a library is linked with --export-all.
# Each in two forms: plain (out/plain/) and through wasm-opt --fpcast-emu max-func-params 32 as every GObject program (out/fpcast/).
# Writes what it did to $REPORT. Usage: bash build-test.sh <toolchain dir> <out dir> <report>
set -uo pipefail
TC=$1; mkdir -p "$2"; OUT=$(cd "$2" && pwd); touch "$3"; REPORT=$(cd "$(dirname "$3")" && pwd)/$(basename "$3"); HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../.." && pwd)
source "$TC/env.sh"
mkdir -p "$OUT/plain" "$OUT/fpcast"; W=$(mktemp -d); cd "$W"
say() { echo "$*" | tee -a "$REPORT"; }
run() { say "\$ ${*}"; "$@" > log 2>&1; local r=$?; sed 's/^/    /' log | head -40 | tee -a "$REPORT"; say "    (exit $r)"; return $r; }
say "toolchain: $($WALI_LLVM/clang --version | head -1); binaryen $($TC/binaryen/bin/wasm-opt --version)"
for f in liba libb main ldhook; do run $CC -O2 -c "$HERE/test/$f.c" -o $f.o || exit 1; done
SIDE=($WALI_LLVM/clang $WALI_TARGET -fPIC -matomics -mbulk-memory -mexception-handling -fwasm-exceptions -pthread -nostdlib -shared -Wl,--no-entry,--experimental-pic,--shared-memory,--unresolved-symbols=import-dynamic,--export-all,--export-if-defined=__wasm_call_ctors,--export-if-defined=__wasm_init_tls,--export-if-defined=__tls_size,--export-if-defined=__tls_align,--export-if-defined=__wasm_apply_data_relocs $WALI_SIDE_OBJ $WALI_SYSROOT/lib/libclang_rt.builtins.a)
run "${SIDE[@]}" liba.o -o liba.so || exit 1
# libb against liba.so as an input (wasm-ld then writes dylink.0's needed list), else without it (walios.needed is added below anyway)
run "${SIDE[@]}" libb.o liba.so -o libb.so || run "${SIDE[@]}" libb.o -o libb.so || exit 1
node "$ROOT/build/os/libc-closure.js" "$WALI_LLVM/llvm-nm" "$WALI_SYSROOT/lib/libc.a" > closure.txt 2> closure.log; say "libc closure: $(wc -l < closure.txt) symbols"
run node "$HERE/ld-tool.mjs" wants closure.txt libc.rsp liba.so libb.so
# the program: undefined symbols become imports; three ways tried, the first that links is kept
ok=
for mode in "--unresolved-symbols=import-dynamic" "--allow-undefined"; do
  run $CC -O2 main.o ldhook.o -o main.wasm -Wl,$mode -Wl,@$W/libc.rsp -Wl,--export=main_hook && { ok=$mode; break; }
done
[ -n "$ok" ] || { say "no link mode worked for the program"; exit 1; }
say "program linked with -Wl,$ok"
for f in liba.so libb.so main.wasm; do cp $f "$OUT/plain/$f"; run $TC/binaryen/bin/wasm-opt --fpcast-emu --pass-arg=max-func-params@32 -O2 -g $f -o "$OUT/fpcast/$f" && node "$HERE/ld-tool.mjs" fpcast "$OUT/fpcast/$f" 32; done
for d in plain fpcast; do
  node "$HERE/ld-tool.mjs" slots "$OUT/$d/liba.so" "$OUT/$d/libb.so"; node "$HERE/ld-tool.mjs" needed "$OUT/$d/libb.so" liba.so; node "$HERE/ld-tool.mjs" needed "$OUT/$d/main.wasm" libb.so liba.so; node "$HERE/ld-tool.mjs" ldinfo "$OUT/$d/main.wasm"
  run node "$HERE/ld-tool.mjs" info "$OUT/$d/liba.so" "$OUT/$d/libb.so" "$OUT/$d/main.wasm"
done
# what the modules import and export, for the loader's author
for f in liba.so libb.so main.wasm; do say "--- $f imports (not wali.*)"; node -e '
  const m = new WebAssembly.Module(require("fs").readFileSync(process.argv[1]));
  for (const i of WebAssembly.Module.imports(m)) if (i.module !== "wali") console.log("    " + i.module + "." + i.name + " " + i.kind);
  console.log("    exports: " + WebAssembly.Module.exports(m).map((e) => e.name + ":" + e.kind[0]).filter((x) => !/^(SYS|asyncify)/.test(x)).slice(0, 80).join(" "));' "$OUT/plain/$f" | head -120 | tee -a "$REPORT"; done
$WALI_LLVM/llvm-objdump -h main.wasm 2>/dev/null | head -30 | sed 's/^/    /' | tee -a "$REPORT"
rm -rf "$W"
