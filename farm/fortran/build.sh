#!/bin/bash
# Fortran for walios: the farm's Fortran toolchain (release fortran-toolchain-N, fetched by
# farm/ci/toolchain.sh).
#  1. the compiler: r-wasm's patched LLVM flang (wasm32 code generation; upstream flang answers
#     "target not implemented"), taken out of their Docker image with the shared libraries it
#     needs, so it runs on any x86-64 Linux through its own loader
#  2. the runtime (flang-rt, C++) built from the same patched source with the walios toolchain
#  3. a test program linked for walios
# Output: $OUT/flang-walios.tar.gz (compiler + modules + runtime), $OUT/*.wasm (tests), logs.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
W=${RUNNER_TEMP:-/tmp}/fw; OUT=${OUT:-$W/out}; IMG=ghcr.io/r-wasm/flang-wasm:v23.1.4
mkdir -p "$W" "$OUT" && cd "$W"
step() { echo; echo "======== $*"; }

step "compiler out of $IMG"
docker pull -q $IMG >/dev/null || exit 1
id=$(docker create $IMG); docker cp "$id:/opt/flang" "$W/flang0";
docker run --rm $IMG bash -c 'ldd /opt/flang/host/bin/flang; cat /etc/os-release | head -2; /opt/flang/host/bin/flang --version; cd /root 2>/dev/null; ls /opt/flang /opt/flang/host /opt/flang/wasm/lib; ls /opt/flang/host/include/flang | head -50' 2>&1 | tee "$OUT/image.txt"
mkdir -p fl/bin fl/lib fl/include
for l in $(docker run --rm $IMG bash -c "ldd /opt/flang/host/bin/flang | grep -o '/[^ ]*'"); do docker cp -L "$id:$l" fl/lib/ ; done
docker rm "$id" >/dev/null
cp flang0/host/bin/flang fl/bin/flang && cp -r flang0/host/include/flang fl/include/
# our own build of the same compiler (farm/flang-compiler: r-wasm patches + fix-int64.sh), named
# by compiler.txt (a flang-compiler-N release); the runtime below then gets the same header fix
CREL=$(cat "$HERE/compiler.txt" 2>/dev/null || true)
if [ -n "$CREL" ]; then
  curl -sSfL --retry 6 "https://github.com/eze-paz/walios/releases/download/$CREL/flang-bin.tar.gz" | tar xz -C fl || exit 1
  echo "compiler: $CREL"
  # built on ubuntu-24.04, as the farm's runners are: it runs on their own libraries (the
  # image's loader and libraries are not shipped)
  rm -rf fl/lib
fi
# The compiler was built on a newer glibc than the build machine may have: it gets its own loader
# and libraries. (Not a wrapper around the loader: the driver reads /proc/self/exe for its
# name and install directory, and under the loader it started as clang.) The loader path is
# absolute, so relocate.sh runs again after unpacking elsewhere.
[ -z "$CREL" ] && {
cat > fl/relocate.sh <<'EOF'
#!/bin/sh
D=$(cd "$(dirname "$0")" && pwd)
patchelf --set-interpreter "$D/lib/ld-linux-x86-64.so.2" --set-rpath '$ORIGIN/../lib' "$D/bin/flang"
EOF
chmod +x fl/relocate.sh && sh fl/relocate.sh; }
chmod +x fl/bin/flang; ls -la fl/bin
F=$W/fl/bin/flang; $F --version || { echo "compiler does not run here"; exit 1; }

step "toolchain"
WALI_FORTRAN_TAG=none bash "$HERE/../ci/toolchain.sh" "$W/tc" > "$OUT/toolchain.log" 2>&1 || { tail -20 "$OUT/toolchain.log"; exit 1; }
# shellcheck disable=SC1091
source "$W/tc/env.sh"; env | grep -E '^(CC|CXX|AR|RANLIB|WALI_|CMAKE_TOOLCHAIN|LD)=' | cut -c1-200
cat "$W/tc/wali.cmake" 2>/dev/null | head -30

step "objects"
cp "$HERE"/tests/*.f90 "$HERE"/tests/*.f . 2>/dev/null
for T in wasm32-unknown-emscripten wasm32-unknown-linux-musl; do
  for s in hello.f90 lin.f; do
    echo "-- $T $s"; $F --target=$T -O2 -c $s -o ${s%.*}.$T.o 2>&1 | head -8
    [ -f ${s%.*}.$T.o ] && "$WALI_LLVM/llvm-nm" ${s%.*}.$T.o | grep -v ' [tdbr] ' | head -40
  done
  echo "-- $T pic"; $F --target=$T -fPIC -O2 -c lin.f -o lin.$T.pic.o 2>&1 | head -5; ls -la lin.$T.pic.o 2>/dev/null
done

step "runtime source"
git init -q src && git -C src fetch -q --depth=1 https://github.com/r-wasm/llvm-project c2d615152b29ddd6efab74ed8be773078d3f9595 && git -C src checkout -q FETCH_HEAD || exit 1
[ -n "$CREL" ] && bash "$HERE/../flang-compiler/fix-int64.sh" src
(cd src && git log --oneline -1 && ls flang-rt && ls flang-rt/lib/runtime | head -100 | tr '\n' ' ')

step "runtime build (cmake)"
cmake -G Ninja -S src/runtimes -B rt \
  -DCMAKE_BUILD_TYPE=MinSizeRel -DLLVM_ENABLE_RUNTIMES=flang-rt \
  -DCMAKE_TOOLCHAIN_FILE="$CMAKE_TOOLCHAIN_FILE" \
  -DCMAKE_Fortran_COMPILER="$F" -DCMAKE_Fortran_COMPILER_WORKS=yes -DCMAKE_Fortran_COMPILER_TARGET=wasm32-unknown-emscripten \
  -DCMAKE_C_COMPILER_WORKS=yes -DCMAKE_CXX_COMPILER_WORKS=yes \
  -DLLVM_DEFAULT_TARGET_TRIPLE=wasm32-unknown-emscripten \
  -DFLANG_RT_INCLUDE_TESTS=OFF -DFLANG_RT_FORTRAN_MODULES=OFF -DFLANG_RT_ENABLE_SHARED=OFF -DFLANG_RT_ENABLE_STATIC=ON \
  > "$OUT/rt-cmake.log" 2>&1; echo "cmake rc $?"; tail -40 "$OUT/rt-cmake.log"
cmake --build rt > "$OUT/rt-build.log" 2>&1; echo "build rc $?"; grep -E 'error|Error|FAILED' "$OUT/rt-build.log" | head -40; tail -15 "$OUT/rt-build.log"
RT=$(find rt -name 'libflang_rt.runtime*.a' | head -1); echo "runtime: $RT"; [ -n "$RT" ] && ls -la "$RT"

step "link"
if [ -n "$RT" ]; then
  mkdir -p fl/wasm/lib && cp "$RT" fl/wasm/lib/libflang_rt.runtime.a
  for T in wasm32-unknown-emscripten wasm32-unknown-linux-musl; do
    echo "-- $T"
    $CXX hello.$T.o lin.$T.o "$RT" -lm -o "$OUT/hello.$T.wasm" 2>&1 | head -40
    ls -la "$OUT/hello.$T.wasm" 2>/dev/null
  done
fi
# shellcheck disable=SC1091
[ -n "$RT" ] && source "$HERE/stack.sh"
rm -f "$OUT"/hello.wasm32-*.wasm
(cd "$W" && tar czf "$OUT/flang-walios.tar.gz" fl) && (cd "$W" && tar czf "$OUT/fortran-libs.tar.gz" pre 2>/dev/null); ls -la "$OUT"
