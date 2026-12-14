#!/bin/bash
# make-kit.sh <out-dir>: the build kit `port` uses inside walios (port-kit.yml, run by hand).
# It is the farm's own toolchain ($TC from build/compiler/toolchain.sh), repacked to live at
# /opt/port/kit in the tab, so a package built by `port` in a browser tab gets the same ABI,
# flags and link the farm would give it:
#   sysroot/    the ILP32 sysroot (musl, libc++, openssl, linux + python3.14 headers, the
#               side-module helper archives, libwali-farm)
#   bin/        the farm's drivers (wali-cc, wali-c++, wali-ar, wali-ld, pkg-config,
#               python3-config...), their build-machine paths rewritten to the kit's
#   llvm/       what those drivers call as "$L/<tool>": walios' own clang, ar, nm, ld
#   wali.cmake  the farm's cmake toolchain file
#   python-exports.txt  what walios' python exports (the side-module link's allow-list)
# -> <out>/port-kit.tar.gz (ustar: walios' untar has no GNU long names)
set -euo pipefail
OUT=$(realpath -m "$1"); mkdir -p "$OUT"
HERE=$(cd "$(dirname "$0")" && pwd)
: "${TC:?}"; TC=$(realpath "$TC"); source "$TC/env.sh"; WALI_LLVM=$(realpath "$WALI_LLVM")
K=/opt/port/kit
W=$(mktemp -d); KD=$W$K; mkdir -p "$KD/bin" "$KD/llvm"
# ---- sysroot (docs, man pages and the 64-bit ABI's tree left out)
cp -a "$WALI_SYSROOT" "$KD/sysroot"
rm -rf "$KD/sysroot/share/man" "$KD/sysroot/share/doc"
# libpython (46 MB): an extension is a side module resolved against the running python's
# exports (python-exports.txt), never linked with it
rm -f "$KD"/sysroot/lib/libpython3.14*.a
mkdir -p "$KD/sysroot/include/python3.14"
if [ -d "$TC/python/include" ]; then cp -a "$TC/python/include/." "$KD/sysroot/include/python3.14/"; fi
cp "$TC/python/pyconfig.h" "$KD/sysroot/include/python3.14/pyconfig.h"
ls "$KD/sysroot/include/python3.14/Python.h"
cp "$HERE/../../farm/python-exports32.txt" "$KD/python-exports.txt"
# ---- drivers: every text file of $TC/bin the farm's builds use, paths rewritten
for f in wali-cc wali-c++ wali-ld wali-ar wali-strip wali-noelfasm wali-elfdata pkg-config python3-config; do
  [ -f "$TC/bin/$f" ] || continue
  sed -e "s|$WALI_LLVM/|$K/llvm/kit-|g" -e "s|$WALI_LLVM|$K/llvm|g" -e "s|$TC|$K|g" "$TC/bin/$f" > "$KD/bin/$f"; chmod 755 "$KD/bin/$f"
done
for n in cc gcc clang; do ln -sf wali-cc "$KD/bin/$n"; done
for n in c++ g++ clang++; do ln -sf wali-c++ "$KD/bin/$n"; done
ln -sf wali-ar "$KD/bin/ar"; ln -sf wali-ld "$KD/bin/ld"; ln -sf wali-strip "$KD/bin/strip"
sed -e "s|$WALI_LLVM/|$K/llvm/kit-|g" -e "s|$WALI_LLVM|$K/llvm|g" -e "s|$TC|$K|g" "$TC/wali.cmake" > "$KD/wali.cmake"
cp -r "$HERE/hints" "$KD/hints"   # per-package hints `port` sources (build/programs/port-kit/hints/README)
# ---- $L/<tool>: walios' own tools. /usr/bin/cc adds nothing when --target is given (the
# drivers always give it) and runs clang.wasm's plan step by step; clang++ is the g++ mode.
# Descriptors 3-9 are closed first: clang.wasm is a WASI program whose "/" preopen must be fd 3,
# and a parent that leaves one open (samurai does) made it unable to open any file by path
# ("fd 3 is already open, so no / preopen", then "no such file or directory" for the source).
# Named kit-<tool>: the kernel runs a program whose NAME is in its manifest (llvm-ar, wasm-ld,
# clang-22...) as that manifest entry whatever its path, so a wrapper called llvm-ar was never
# reached and raw llvm-ar got relative paths it resolves against "/".
w() { printf '#!/bin/sh\nexec %s "$@" 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-\n' "$2" > "$KD/llvm/kit-$1"; chmod 755 "$KD/llvm/kit-$1"; }
w clang /usr/bin/cc
w clang++ '/usr/bin/cc --driver-mode=g++'
w wasm-ld /usr/bin/ld
for t in ar ranlib nm objdump strip; do w llvm-$t /usr/bin/$t; done
w llvm-objcopy /bin/false
# what is still a build-machine path is a bug: list it
if grep -rIl -e "$TC" -e "$WALI_LLVM" "$KD/bin" "$KD/wali.cmake"; then echo "make-kit: build-machine paths left (above)" >&2; exit 1; fi
(cd "$W" && tar --format=ustar -czf "$OUT/port-kit.tar.gz" opt)
du -sh "$KD" "$OUT/port-kit.tar.gz"
rm -rf "$W"
