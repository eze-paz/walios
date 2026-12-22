#!/usr/bin/env bash
# JavaScriptCore's shell `jsc` for walios/Penguin (wasm32, ILP32), interpreter only (CLoop), built with walios's
# toolchain (build/compiler/toolchain.sh). WebKit's own JSCOnly port, the same WebKit as Alpine's webkit2gtk-4.1.
#   WALI_TC=<toolchain dir> bash penguin/browser/build-jsc.sh <out dir>
# Writes <out>/jsc.wasm and <out>/report.md. ICU (JavaScriptCore needs it) is cross-built here, static, from
# Alpine's ICU version. Runs on GitHub Actions only (penguin-browser.yml), never on the PC.
set -euo pipefail
OUT=$(realpath -m "${1:?usage: build-jsc.sh <out dir>}"); HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/pin.env"
mkdir -p "$OUT"; W=$OUT/work; mkdir -p "$W"; R=$OUT/report.md
. "$WALI_TC/env.sh"
J=$(nproc); log() { echo "- $*" | tee -a "$R"; }
echo "# Penguin browser build: jsc (WebKit $WEBKIT_TAG, ICU $ICU_VER)" > "$R"

# --- ICU: a build for the runner first (its tools make the data), then wasm32 against it
ICU=$W/icu-wasm
if [ ! -f "$ICU/lib/libicuuc.a" ]; then
  t0=$SECONDS
  cd "$W"; curl -sSfL --retry 6 -o icu.tgz "https://github.com/unicode-org/icu/releases/download/release-$ICU_VER/icu4c-$ICU_VER-sources.tgz"
  rm -rf icu && tar xzf icu.tgz
  mkdir -p icu/host && (cd icu/host && CC=gcc CXX=g++ ../source/configure --disable-tests --disable-samples --disable-extras >/dev/null && make -j$J >/dev/null)
  mkdir -p icu/wasm && cd icu/wasm
  ../source/configure --host=wasm32-unknown-linux-musl --build=x86_64-pc-linux-gnu --with-cross-build="$W/icu/host" \
    --enable-static --disable-shared --disable-tools --disable-tests --disable-samples --disable-extras \
    --with-data-packaging=static --prefix="$ICU" CC="$CC" CXX="$CXX" >/dev/null
  make -j$J >/dev/null && make install >/dev/null
  log "ICU $ICU_VER for wasm32: $(( SECONDS - t0 )) s, $(du -sh "$ICU/lib" | cut -f1) of static libraries"
fi

# --- WebKit: only the folders JSCOnly needs (a sparse, blob-less clone of the tag)
SRC=$W/WebKit
if [ ! -d "$SRC/Source/JavaScriptCore" ]; then
  git clone -q --depth 1 --filter=blob:none --sparse -b "$WEBKIT_TAG" https://github.com/WebKit/WebKit "$SRC"
  git -C "$SRC" sparse-checkout set Source/bmalloc Source/WTF Source/JavaScriptCore Source/ThirdParty/unifdef Source/ThirdParty/gtest Source/cmake \
    Tools/Scripts Tools/TestWebKitAPI   # JSCOnly always configures its API tests; only the jsc target is built
fi
# walios's port patches (penguin/browser/patches/webkit-*.patch), in name order
bash "$HERE/port-webkit.sh" "$SRC" 2>&1 | tee -a "$R"

# SIMDe takes clang's __FLT16_MIN__ as "_Float16 works", which is true on most targets but not wasm32 (it excludes only Emscripten)
PORTFLAGS="-Wno-error -DSIMDE_FLOAT16_API=1"
t0=$SECONDS
cmake -S "$SRC" -B "$W/build" -G Ninja -DPORT=JSCOnly -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_TOOLCHAIN_FILE="$WALI_TC/wali.cmake" -DCMAKE_SYSTEM_PROCESSOR=wasm32 \
  -DENABLE_STATIC_JSC=ON -DENABLE_JIT=OFF -DENABLE_C_LOOP=ON -DENABLE_WEBASSEMBLY=OFF -DENABLE_SAMPLING_PROFILER=OFF \
  -DENABLE_DFG_JIT=OFF -DENABLE_FTL_JIT=OFF -DENABLE_REMOTE_INSPECTOR=OFF -DUSE_SYSTEM_MALLOC=ON -DDEVELOPER_MODE=OFF \
  -DENABLE_API_TESTS=OFF -DUSE_LIBBACKTRACE=OFF \
  -DICU_ROOT="$ICU" -DICU_INCLUDE_DIR="$ICU/include" \
  -DICU_UC_LIBRARY_RELEASE="$ICU/lib/libicuuc.a" -DICU_I18N_LIBRARY_RELEASE="$ICU/lib/libicui18n.a" -DICU_DATA_LIBRARY_RELEASE="$ICU/lib/libicudata.a" \
  -DCMAKE_C_FLAGS="$PORTFLAGS" -DCMAKE_CXX_FLAGS="$PORTFLAGS" 2>&1 | tail -40
log "configure: $(( SECONDS - t0 )) s"
t0=$SECONDS
set +e; ninja -C "$W/build" -k 0 -j$J jsc > "$W/ninja.log" 2>&1; rc=$?; set -e
log "build: $(( SECONDS - t0 )) s on $J cores, exit $rc"
if [ $rc != 0 ]; then
  { echo; echo "Errors, each once:"; echo '```'; grep -E 'error:|undefined symbol' "$W/ninja.log" | sed 's#^.*/WebKit/##' | sort | uniq -c | sort -rn | head -80 | cut -c1-400; echo '```'; } | tee -a "$R"
  grep -A12 -m3 'error:' "$W/ninja.log" | cut -c1-300; exit 1
fi
cp "$W/build/bin/jsc" "$OUT/jsc.wasm"
log "jsc.wasm: $(stat -c %s "$OUT/jsc.wasm") bytes, gzip -9 $(gzip -9c "$OUT/jsc.wasm" | wc -c) bytes"

# --- on the runner, through walios's host (tests/host/host.js): a first sign of life before Penguin
cat > "$W/t.js" <<'JS'
let s = 0; for (let i = 0; i < 1e6; i++) s += i;
print('sum ' + s);
print([3, 1, 2].sort().join(','), JSON.stringify({ a: [1, 'x'] }), new Intl.NumberFormat('de-DE').format(1234567.5));
class A { #x = 1; get x() { return this.#x; } } print('class ' + new A().x, typeof Promise, typeof WeakRef);
let a = []; for (let i = 0; i < 200000; i++) a.push({ i, s: 'v' + i }); gc(); print('gc ok ' + a[199999].s);
JS
if [ -x /usr/local/bin/wali-run ]; then
  { echo; echo '```'; (cd "$W" && timeout 300 /usr/local/bin/wali-run "$OUT/jsc.wasm" t.js 2>&1 | tail -20) || echo "exit $?"; echo '```'; } | tee -a "$R"
fi
