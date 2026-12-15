#!/bin/sh
# guest-libs.sh <shim dir> <out dir>: run INSIDE walios (its own cc and ar build these). Makes the two
# helper libraries guest.sh packs, from build/compiler/shim:
#   32/libwali-farm.a  the one in /sysroot/lib (the farm's, from the port kit), with today's main3.c
#   64/libwali-farm.a  posix_spawn() for WALI's 64-bit-long libc, which Rust programs link: without
#                      it std::process::Command fails with ENOSYS
set -e
shim=$(cd "$1" && pwd); mkdir -p "$2/32" "$2/64"; out=$(cd "$2" && pwd)
echo 'int main(void){return 0;}' > "$out/x.c"; cc -c "$out/x.c" -o "$out/x.o"; rm "$out/x.c" "$out/x.o"   # (mounts /sysroot)
[ -d /sysroot64/include ] || rustc --print sysroot > /dev/null                                          # (mounts /sysroot64)
cc -c "$shim/main3.c" -o "$out/farm-main3.o"
cp /sysroot/lib/libwali-farm.a "$out/32/"; ar rcs "$out/32/libwali-farm.a" "$out/farm-main3.o"
cc --target=wasm32-unknown-linux-muslwali --sysroot=/sysroot64 -nostdlibinc -isystem /sysroot64/include -D_GNU_SOURCE \
  -O2 -mllvm -wasm-enable-sjlj -fwasm-exceptions -matomics -mbulk-memory -mexception-handling -pthread \
  -c "$shim/spawn.c" -o "$out/farm-spawn.o"
ar rcs "$out/64/libwali-farm.a" "$out/farm-spawn.o"
rm "$out"/*.o; ls -l "$out"/*/*
