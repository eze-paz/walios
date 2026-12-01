#!/bin/bash
# build.sh <workdir> -- crypto.wasm: OpenSSL 3.0 (libcrypto) + ncrypto.c for walios-node's
# internalBinding('crypto'). A standalone wasm32-wasip1 reactor with its own memory: the node
# worker instantiates it on first use and calls it synchronously (crypto-binding.js). WASI
# imports it needs: random_get (entropy), clock_time_get, fd_write (OpenSSL's rare stderr), and
# the environ/proc_exit stubs every wasi-libc program links; crypto-binding.js answers them.
#   WASI_SDK=<dir> (default: downloads wasi-sdk $WASI_SDK_VER into <workdir>)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
W=$(mkdir -p "${1:?usage: build.sh <workdir>}" && cd "$1" && pwd)
OSSL=${OSSL:-3.0.16}
WASI_SDK_VER=${WASI_SDK_VER:-25}
cd "$W"
if [ -z "${WASI_SDK:-}" ]; then
  WASI_SDK=$W/wasi-sdk-$WASI_SDK_VER.0-x86_64-linux
  [ -x "$WASI_SDK/bin/clang" ] || curl -fsSL --retry 6 --retry-all-errors \
    "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$WASI_SDK_VER/wasi-sdk-$WASI_SDK_VER.0-x86_64-linux.tar.gz" | tar xz
fi
CC="$WASI_SDK/bin/clang --target=wasm32-wasip1 --sysroot=$WASI_SDK/share/wasi-sysroot"
# wasi-libc's emulations OpenSSL's portable code reaches for (signals, getpid, clocks, mmap)
EMU="-D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_MMAN -D_WASI_EMULATED_GETPID -DNO_SYSLOG -include $HERE/wasi-compat.h"
if [ ! -f "$W/openssl-$OSSL/libcrypto.a" ]; then
  [ -d "openssl-$OSSL" ] || curl -fsSL --retry 6 --retry-all-errors "https://github.com/openssl/openssl/releases/download/openssl-$OSSL/openssl-$OSSL.tar.gz" | tar xz
  ( cd "openssl-$OSSL"
    # linux-generic32: a portable 32-bit target, no assembly. No threads (one node thread = one
    # instance), no sockets/DSO/engines/async/secure heap: none exist in a wasi reactor.
    CC="$CC" AR="$WASI_SDK/bin/llvm-ar" RANLIB="$WASI_SDK/bin/llvm-ranlib" \
    CFLAGS="-O2 $EMU" \
    ./Configure linux-generic32 no-asm no-threads no-sock no-dso no-shared no-afalgeng no-async no-engine \
      no-secure-memory no-ui-console no-tests no-apps no-stdio-deprecated 2>/dev/null \
      || CC="$CC" AR="$WASI_SDK/bin/llvm-ar" RANLIB="$WASI_SDK/bin/llvm-ranlib" CFLAGS="-O2 $EMU" \
         ./Configure linux-generic32 no-asm no-threads no-sock no-dso no-shared no-afalgeng no-async no-engine \
           no-secure-memory no-ui-console no-tests
    make -j"$(nproc)" build_generated libcrypto.a > "$W/openssl-make.log" 2>&1 || { tail -40 "$W/openssl-make.log"; exit 1; } )
fi
$CC -O2 $EMU -mexec-model=reactor -I"$W/openssl-$OSSL/include" \
  "$HERE/ncrypto.c" "$W/openssl-$OSSL/libcrypto.a" \
  -lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-mman -lwasi-emulated-getpid \
  -Wl,--export=malloc,--export=free,--export-dynamic,--strip-debug -o "$W/crypto.wasm"
ls -la "$W/crypto.wasm"
# what it imports (the JS side must answer every one)
"$WASI_SDK/bin/llvm-objdump" -x "$W/crypto.wasm" 2>/dev/null | sed -n '/^Import\[/,/^Export\[/p' | head -40 || true
