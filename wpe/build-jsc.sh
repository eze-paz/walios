#!/bin/bash
# WPE spike, step 1: JavaScriptCore (WebKit's JS engine) for walios, with no JIT -- the CLoop
# interpreter (portable C++), so nothing generates machine code at run time. Port JSCOnly, static.
#   build-jsc.sh <toolchain dir> <work dir> <out dir>
# Needs: farm/ci/toolchain.sh output, ICU from the farm (overlay), host ruby/perl/python/gperf.
set -uo pipefail
TC=$1; W=$(realpath -m "$2"); OUT=$(realpath -m "$3")
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
WK_TAG=${WK_TAG:-wpewebkit-2.54.3}
mkdir -p "$W" "$OUT"
source "$TC/env.sh"
export WALI_OVERLAY=$W/overlay

# WebKit source: Source/ only (no LayoutTests), shallow, at a WPE release tag
if [ ! -d "$W/WebKit/Source/JavaScriptCore" ]; then
  git clone -q --depth 1 --filter=blob:none --sparse --branch "$WK_TAG" https://github.com/WebKit/WebKit "$W/WebKit"
  git -C "$W/WebKit" sparse-checkout set Source Tools/Scripts
fi
cd "$W/WebKit"
for p in "$HERE"/patches/*.patch; do
  [ -f "$p" ] || continue
  git apply --check "$p" 2>/dev/null && git apply "$p" && echo "applied $(basename "$p")" || echo "patch skipped (applied already or stale): $(basename "$p")"
done

B=$W/build-jsc
mkdir -p "$B" && cd "$B"
cmake -G Ninja "$W/WebKit" \
  -DCMAKE_TOOLCHAIN_FILE="$TC/wali.cmake" \
  -DCMAKE_BUILD_TYPE=Release \
  -DPORT=JSCOnly \
  -DENABLE_STATIC_JSC=ON \
  -DENABLE_JIT=OFF -DENABLE_C_LOOP=ON -DENABLE_DFG_JIT=OFF -DENABLE_FTL_JIT=OFF \
  -DENABLE_WEBASSEMBLY=OFF -DENABLE_SAMPLING_PROFILER=OFF -DENABLE_REMOTE_INSPECTOR=OFF \
  -DENABLE_RESOURCE_USAGE=OFF -DENABLE_API_TESTS=OFF -DENABLE_TOOLS=OFF -DDEVELOPER_MODE=OFF \
  -DUSE_SYSTEM_MALLOC=ON -DUSE_LIBBACKTRACE=OFF \
  -DICU_ROOT="$WALI_OVERLAY/usr" \
  -DCMAKE_C_FLAGS="-DSIMDE_FLOAT16_API=1" -DCMAKE_CXX_FLAGS="-DSIMDE_FLOAT16_API=1" \
  > "$OUT/cmake.log" 2>&1
echo "cmake exit $?" | tee -a "$OUT/cmake.log"
tail -40 "$OUT/cmake.log"
[ -f build.ninja ] || exit 1
grep -E "WTF_CPU|ENABLE_C_LOOP|ENABLE_JIT|USE_SYSTEM_MALLOC" CMakeCache.txt > "$OUT/cache-flags.txt" 2>/dev/null || true

# keep going past failures: the spike wants the list of what breaks, not the first error
ninja -k 0 jsc > "$OUT/ninja.log" 2>&1
echo "ninja exit $?" | tee -a "$OUT/ninja.log"
grep -E "error:|FAILED:" "$OUT/ninja.log" | sort | uniq -c | sort -rn | head -200 > "$OUT/errors.txt"
echo "distinct error lines: $(wc -l < "$OUT/errors.txt")"
head -60 "$OUT/errors.txt"
J=$(find "$B" -maxdepth 2 -name jsc -type f | head -1)
[ -n "$J" ] && cp "$J" "$OUT/jsc.wasm" && ls -l "$OUT/jsc.wasm"
exit 0
