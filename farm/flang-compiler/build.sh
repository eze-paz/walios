#!/bin/bash
# Builds the flang compiler (x86-64 Linux host, wasm32 code) from r-wasm's patched LLVM at the
# commit their flang-wasm v23.1.4 image was built from, plus fix-int64.sh.
# Output: $OUT/flang-bin.tar.gz (bin/flang).
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SHA=c2d615152b29ddd6efab74ed8be773078d3f9595
W=${RUNNER_TEMP:-/tmp}/fc; OUT=${OUT:-$W/out}; mkdir -p "$W" "$OUT"; cd "$W"
git init -q src && git -C src fetch -q --depth=1 https://github.com/r-wasm/llvm-project "$SHA" && git -C src checkout -q FETCH_HEAD
bash "$HERE/fix-int64.sh" src
git -C src diff --stat | tail -3
cmake -G Ninja -S src/llvm -B b \
  -DCMAKE_BUILD_TYPE=MinSizeRel \
  -DLLVM_DEFAULT_TARGET_TRIPLE=wasm32-unknown-emscripten -DLLVM_TARGETS_TO_BUILD=WebAssembly \
  -DLLVM_ENABLE_PROJECTS="clang;flang;mlir" -DFLANG_ENABLE_FLANG_RT=OFF \
  -DFLANG_INCLUDE_TESTS=OFF -DLLVM_INCLUDE_TESTS=OFF -DMLIR_INCLUDE_TESTS=OFF -DCLANG_INCLUDE_TESTS=OFF \
  -DLLVM_INCLUDE_BENCHMARKS=OFF -DLLVM_INCLUDE_EXAMPLES=OFF -DLLVM_INCLUDE_DOCS=OFF \
  -DLLVM_ENABLE_ZLIB=OFF -DLLVM_ENABLE_ZSTD=OFF -DLLVM_ENABLE_LIBXML2=OFF \
  -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ -DLLVM_USE_LINKER=lld \
  -DLLVM_CCACHE_BUILD=ON -DLLVM_PARALLEL_LINK_JOBS=1 > "$OUT/cmake.log" 2>&1 || { tail -40 "$OUT/cmake.log"; exit 1; }
t0=$SECONDS
ninja -C b flang > "$OUT/ninja.log" 2>&1; rc=$?
echo "ninja rc $rc in $((SECONDS - t0)) s"; { grep -E 'error:|FAILED' "$OUT/ninja.log" || true; } | head -30; tail -3 "$OUT/ninja.log"
[ $rc -eq 0 ] || exit $rc
strip b/bin/flang; b/bin/flang --version; ldd b/bin/flang
mkdir -p pkg/bin && cp b/bin/flang pkg/bin/ && tar czf "$OUT/flang-bin.tar.gz" -C pkg bin && ls -la "$OUT"
