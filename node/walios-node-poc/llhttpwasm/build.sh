#!/bin/bash
# build.sh <workdir> -- llhttp.wasm: the llhttp node v22.23.2 vendors (deps/llhttp, fetched from
# the v22.23.2 tag) + llglue.c, the C half of walios-node's internalBinding('http_parser')
# (llhttp-binding.js is the node_http_parser.cc half). A standalone wasm32-wasip1 reactor with
# its own memory; its one callback import is walios.cb.
#   WASI_SDK=<dir> (default: downloads wasi-sdk $WASI_SDK_VER into <workdir>)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
W=$(mkdir -p "${1:?usage: build.sh <workdir>}" && cd "$1" && pwd)
NODE_TAG=${NODE_TAG:-v22.23.2}
WASI_SDK_VER=${WASI_SDK_VER:-25}
cd "$W"
rm -f "$W/llhttp.wasm" "$W/llhttp.wasm.gz"
if [ -z "${WASI_SDK:-}" ]; then
  WASI_SDK=$W/wasi-sdk-$WASI_SDK_VER.0-x86_64-linux
  [ -x "$WASI_SDK/bin/clang" ] || curl -fsSL --retry 6 --retry-all-errors \
    "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$WASI_SDK_VER/wasi-sdk-$WASI_SDK_VER.0-x86_64-linux.tar.gz" | tar xz
fi
CC="$WASI_SDK/bin/clang --target=wasm32-wasip1 --sysroot=$WASI_SDK/share/wasi-sysroot"
LL=$W/llhttp-$NODE_TAG
mkdir -p "$LL/src" "$LL/include"
for f in src/llhttp.c src/api.c src/http.c include/llhttp.h; do
  [ -s "$LL/$f" ] || curl -fsSL --retry 6 --retry-all-errors -o "$LL/$f" \
    "https://raw.githubusercontent.com/nodejs/node/$NODE_TAG/deps/llhttp/$f"
done
grep -m3 'LLHTTP_VERSION_' "$LL/include/llhttp.h"
$CC -O2 -mexec-model=reactor -I"$LL/include" \
  "$LL/src/llhttp.c" "$LL/src/api.c" "$LL/src/http.c" "$HERE/llglue.c" \
  -Wl,--export=malloc,--export=free,--strip-debug -o "$W/llhttp.wasm"
ls -la "$W/llhttp.wasm"
"$WASI_SDK/bin/llvm-objdump" -x "$W/llhttp.wasm" 2>/dev/null | sed -n '/^Import\[/,/^Export\[/p' | head -20 || true
