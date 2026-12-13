#!/bin/bash
# build.sh <workdir> -- zlib.wasm: zlib 1.3.1 + brotli 1.1.0 + zstd 1.5.7 (the versions node
# v22.23.2 bundles) + nzlib.c, the native half of walios-node's internalBinding('zlib')
# (zlib-binding.js). A standalone wasm32-wasip1 reactor with its own memory, instantiated on
# first use and called synchronously, like crypto.wasm. It does no I/O: its WASI imports are the
# environ/proc_exit/fd_write stubs every wasi-libc program links; zlib-binding.js answers them.
#   WASI_SDK=<dir> (default: downloads wasi-sdk $WASI_SDK_VER into <workdir>)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
W=$(mkdir -p "${1:?usage: build.sh <workdir>}" && cd "$1" && pwd)
ZLIB=${ZLIB:-1.3.1}
BROTLI=${BROTLI:-1.1.0}
ZSTD=${ZSTD:-1.5.7}
WASI_SDK_VER=${WASI_SDK_VER:-25}
cd "$W"
if [ -z "${WASI_SDK:-}" ]; then
  WASI_SDK=$W/wasi-sdk-$WASI_SDK_VER.0-x86_64-linux
  [ -x "$WASI_SDK/bin/clang" ] || curl -fsSL --retry 6 --retry-all-errors \
    "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$WASI_SDK_VER/wasi-sdk-$WASI_SDK_VER.0-x86_64-linux.tar.gz" | tar xz
fi
CC="$WASI_SDK/bin/clang --target=wasm32-wasip1 --sysroot=$WASI_SDK/share/wasi-sysroot"
[ -d "zlib-$ZLIB" ] || curl -fsSL --retry 6 --retry-all-errors "https://github.com/madler/zlib/releases/download/v$ZLIB/zlib-$ZLIB.tar.gz" | tar xz
[ -d "brotli-$BROTLI" ] || curl -fsSL --retry 6 --retry-all-errors "https://github.com/google/brotli/archive/refs/tags/v$BROTLI.tar.gz" | tar xz
[ -d "zstd-$ZSTD" ] || curl -fsSL --retry 6 --retry-all-errors "https://github.com/facebook/zstd/releases/download/v$ZSTD/zstd-$ZSTD.tar.gz" | tar xz

Z=zlib-$ZLIB; B=brotli-$BROTLI/c; S=zstd-$ZSTD/lib
# zlib without gz* (file I/O: node never uses it)
SRCS="$Z/adler32.c $Z/compress.c $Z/crc32.c $Z/deflate.c $Z/infback.c $Z/inffast.c $Z/inflate.c $Z/inftrees.c $Z/trees.c $Z/uncompr.c $Z/zutil.c"
SRCS="$SRCS $(ls $B/common/*.c $B/dec/*.c $B/enc/*.c)"
SRCS="$SRCS $(ls $S/common/*.c $S/compress/*.c $S/decompress/*.c)"
# zstd: no threads (ZSTD_MULTITHREAD left undefined), no x86 asm (huf_decompress_amd64.S), no legacy formats
$CC -O2 -mexec-model=reactor -DZSTD_DISABLE_ASM=1 -DZSTD_LEGACY_SUPPORT=0 \
  -DHAVE_UNISTD_H -I"$Z" -I"$B/include" -I"$S" -I"$S/common" \
  "$HERE/nzlib.c" $SRCS \
  -Wl,--export-dynamic,--strip-debug -o "$W/zlib.wasm"
ls -la "$W/zlib.wasm"
"$WASI_SDK/bin/llvm-objdump" -x "$W/zlib.wasm" 2>/dev/null | sed -n '/^Import\[/,/^Export\[/p' | head -20 || true
