#!/bin/bash
# build.sh <workdir> -- http2.wasm: nghttp2 (the version node v22.23.2 vendors) + h2glue.c, the
# nghttp2 half of walios-node's internalBinding('http2') (http2-binding.js is the node_http2.cc
# half). A standalone wasm32-wasip1 reactor with its own memory, instantiated synchronously on
# first use like crypto.wasm. WASI imports: clock_time_get (nghttp2's rate limiter) and the stubs
# every wasi-libc reactor links; the nghttp2 callbacks are imports from module "walios".
#   WASI_SDK=<dir> (default: downloads wasi-sdk $WASI_SDK_VER into <workdir>)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
W=$(mkdir -p "${1:?usage: build.sh <workdir>}" && cd "$1" && pwd)
NGHTTP2=${NGHTTP2:-1.69.0}
WASI_SDK_VER=${WASI_SDK_VER:-25}
cd "$W"
rm -f "$W/http2.wasm" "$W/http2.wasm.gz"
if [ -z "${WASI_SDK:-}" ]; then
  WASI_SDK=$W/wasi-sdk-$WASI_SDK_VER.0-x86_64-linux
  [ -x "$WASI_SDK/bin/clang" ] || curl -fsSL --retry 6 --retry-all-errors \
    "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$WASI_SDK_VER/wasi-sdk-$WASI_SDK_VER.0-x86_64-linux.tar.gz" | tar xz
fi
CC="$WASI_SDK/bin/clang --target=wasm32-wasip1 --sysroot=$WASI_SDK/share/wasi-sysroot"
[ -d "nghttp2-$NGHTTP2" ] || curl -fsSL --retry 6 --retry-all-errors \
  "https://github.com/nghttp2/nghttp2/releases/download/v$NGHTTP2/nghttp2-$NGHTTP2.tar.gz" | tar xz
NG=$W/nghttp2-$NGHTTP2
SRCS=$(ls "$NG"/lib/*.c)
SF=$(find "$NG" -name sfparse.c | head -1)
case " $SRCS " in *sfparse.c*) ;; *) [ -n "$SF" ] && SRCS="$SRCS $SF" ;; esac
INC="-I$HERE -I$NG/lib/includes -I$NG/lib"
[ -n "$SF" ] && INC="$INC -I$(dirname "$SF")"
# node's defines for its vendored nghttp2 (deps/nghttp2/nghttp2.gyp) + our config.h
DEFS="-DHAVE_CONFIG_H -DNGHTTP2_STATICLIB -DBUILDING_NGHTTP2 -D_U_= -D_WASI_EMULATED_PROCESS_CLOCKS"
$CC -O2 $DEFS $INC -mexec-model=reactor $SRCS "$HERE/h2glue.c" \
  -Wno-deprecated-declarations \
  -Wl,--export=malloc,--export=free,--export-dynamic,--strip-debug -o "$W/http2.wasm"
ls -la "$W/http2.wasm"
"$WASI_SDK/bin/llvm-objdump" -x "$W/http2.wasm" 2>/dev/null | sed -n '/^Import\[/,/^Export\[/p' | head -40 || true
