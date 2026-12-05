#!/bin/bash
# host-build.sh <out-dir>: the build-machine half of the self-port test (selfport.yml).
#  1. the kit the in-tab compiler needs, from the farm's own toolchain ($TC, farm/ci/toolchain.sh):
#     /k/sysroot (ILP32 musl + libc++ headers + python3.14 headers/pyconfig + side-module helper
#     archives) and /k/python-exports.txt -> <out>/kit.tar.gz
#  2. CoolProp (PyPI sdist) configured by CMake for walios -- with /k/bin/wcc and /k/bin/wc++ as
#     the compilers, the same absolute paths the browser has, so every command ninja runs here
#     can be replayed unchanged in the tab -- then built here with the farm's driver (the farm's
#     time, and a control module) -> <out>/cp-src.tar.gz (sources + build tree, no objects),
#     <out>/replay.txt (the compile/archive/link commands, in order), <out>/cp-host.tar.gz
#     (the farm-built package), <out>/pkgmap.txt (build file -> path in site-packages)
set -euo pipefail
OUT=$(realpath -m "$1"); mkdir -p "$OUT"
HERE=$(cd "$(dirname "$0")" && pwd)
: "${TC:?}"; source "$TC/env.sh"
S=$TC/sysroot
sudo mkdir -p /k /w && sudo chown "$(id -u)" /k /w
# ---- 1. kit ----
mkdir -p /k/sysroot/lib /k/bin
cp -r "$S/include" /k/sysroot/
cp "$S"/lib/libwali-side*.a "$S/lib/libclang_rt.builtins.a" "$S/lib/wali-abi-side.o" /k/sysroot/lib/
ls /k/sysroot/include/python3.14/Python.h
cp "$TC/python/pyconfig.h" /k/sysroot/include/python3.14/pyconfig.h
cp "$HERE/../ci/python-exports32.txt" /k/python-exports.txt
(cd /k && tar --format=ustar -czf "$OUT/kit.tar.gz" sysroot python-exports.txt)
du -sh /k/sysroot "$OUT/kit.tar.gz"
# host shims: the same command lines run the farm's own driver here
for d in cc c++; do n=wcc; [ $d = c++ ] && n=wc++
  # (-Xlinker --version-script: the farm driver filters only the -Wl, spelling)
  cat > /k/bin/$n <<EOF
#!/bin/bash
export WALI_SIDE=/k/python-exports.txt
A=(); while [ \$# -gt 0 ]; do
  if [ "\$1" = -Xlinker ] && [[ "\$2" == --version-script* ]]; then shift 2; continue; fi
  A+=("\$1"); shift; done
exec $TC/bin/wali-$d "\${A[@]}"
EOF
done
printf '#!/bin/bash\nexec %s/llvm-ar "$@"\n' "$WALI_LLVM" > /k/bin/war
printf '#!/bin/bash\nexec %s/llvm-ranlib "$@"\n' "$WALI_LLVM" > /k/bin/wranlib
chmod +x /k/bin/*
cat > /k/tc.cmake <<'EOF'
set(CMAKE_SYSTEM_NAME Linux)
set(CMAKE_SYSTEM_PROCESSOR wasm32)
set(CMAKE_C_COMPILER /k/bin/wcc)
set(CMAKE_CXX_COMPILER /k/bin/wc++)
set(CMAKE_AR /k/bin/war CACHE FILEPATH "")
set(CMAKE_RANLIB /k/bin/wranlib CACHE FILEPATH "")
set(CMAKE_FIND_ROOT_PATH /k/sysroot)
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY BOTH)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE BOTH)
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
set(CMAKE_SKIP_RPATH ON CACHE BOOL "")
EOF
# ---- 2. CoolProp ----
V=${COOLPROP_VERSION:-8.1.0}
curl -fsSL -o /w/dl.tgz "$(curl -fsSL https://pypi.org/pypi/CoolProp/$V/json | python3 -c 'import sys,json;print([u["url"] for u in json.load(sys.stdin)["urls"] if u["packagetype"]=="sdist"][0])')"
mkdir -p /w/cp && tar xzf /w/dl.tgz -C /w/cp --strip-components=1
python3 -m pip install -q "cython>=3.1"
PY=$(command -v python3)
cd /w/cp
t0=$(date +%s)
cmake -G Ninja -S wrappers/Python -B build -DCMAKE_TOOLCHAIN_FILE=/k/tc.cmake -DCMAKE_BUILD_TYPE=Release \
  -DCOOLPROP_NANOBIND=OFF -DCMAKE_CXX_FLAGS=-DCOOLPROP_NO_INCBIN -DPython_EXECUTABLE="$PY" -DPython_INCLUDE_DIR=/k/sysroot/include/python3.14 \
  -DCMAKE_INSTALL_PREFIX=/w/inst 2>&1 | tail -25
t1=$(date +%s); echo "== cmake configure: $((t1-t0)) s"
ninja -C build -t commands > "$OUT/all-commands.txt"
grep -c . "$OUT/all-commands.txt"
# what the tab replays: the compiler/archiver commands (cython, cmake -E ... run here)
grep -E '(^|&& )/k/bin/' "$OUT/all-commands.txt" > "$OUT/replay.txt"
echo "replay: $(grep -c . "$OUT/replay.txt") commands, $(grep -c ' -c ' "$OUT/replay.txt") compiles"
# the tab's copy of the tree before anything is compiled here (cython's outputs come from
# ninja's non-compiler steps, run first: -k 0 keeps going past a failing compile)
t0=$(date +%s); ninja -C build -j1 -k 0 > "$OUT/ninja.log" 2>&1 || echo "ninja: some steps failed"; t1=$(date +%s)
echo "== farm build (ninja -j1 -k 0, this runner): $((t1-t0)) s"
grep -n "error:\|PLEASE submit\|Stack dump\|FAILED:\|^[0-9]*\.\s" "$OUT/ninja.log" | head -60 || true
grep -B2 -A25 "PLEASE submit" "$OUT/ninja.log" | head -80 || true
cd / && tar --format=ustar -czf "$OUT/cp-src.tar.gz" --exclude='*.o' --exclude='*.so' --exclude='*.a' --exclude='.git' w/cp
cd /w/cp
cmake --install build >/dev/null || echo "install failed (build incomplete)"
find /w/inst -type f 2>/dev/null | sed 's|^/w/inst/||' | head -60 || true
root=$(dirname "$(dirname "$(find /w/inst -path '*/CoolProp/__init__.py' 2>/dev/null | head -1)")" 2>/dev/null || true)
[ -n "$root" ] && [ -d "$root/CoolProp" ] || root=/w/cp/wrappers/Python
echo "package root: $root"
# the modules the links make (-o *.so), into the package dir
grep -o ' -o [^ ]*\.so' "$OUT/replay.txt" | awk '{print $2}' | while read -r b; do
  echo "build/$b CoolProp/$(basename "$b")"; done > "$OUT/pkgmap.txt"
cat "$OUT/pkgmap.txt"
(cd "$root" && tar --format=ustar -czf "$OUT/cp-pkg.tar.gz" --exclude='*.so' CoolProp)
mkdir -p /w/host/CoolProp && (cd "$root" && tar cf - --exclude='*.so' CoolProp) | tar xf - -C /w/host
while read -r b rel; do [ -f "/w/cp/$b" ] && cp "/w/cp/$b" "/w/host/$rel" || true; done < "$OUT/pkgmap.txt"
(cd /w/host && tar --format=ustar -czf "$OUT/cp-host.tar.gz" CoolProp)
du -sh "$OUT"/*.tar.gz
