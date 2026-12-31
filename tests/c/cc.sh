#!/bin/bash
# Compile one C file to wasm32-wali (same flags the farm uses, minus overlay).
# Usage: cc.sh <in.c> -o <out.wasm> [extra flags]
# With the farm's toolchain (build/compiler/toolchain.sh): source its env.sh first, and its
# $CC is used. --table-base=16 keeps handlers off the table's first slots.
[ -n "${WALI_TC:-}" ] && exec "$CC" -O1 -Wl,--export-table,--table-base=16 "$@"
W=~/wali/build
exec "$W/llvm/bin/clang" --target=wasm32-unknown-linux-muslwali --sysroot="$W/sysroot" -O1 \
  -pthread -fwasm-exceptions -mllvm -wasm-enable-sjlj -matomics -mbulk-memory -mexception-handling \
  -L"$W/sysroot/lib" -Wl,--shared-memory,--export-memory,--export-table,--table-base=16,--max-memory=2147483648,-z,stack-size=1048576 \
  "$@"
