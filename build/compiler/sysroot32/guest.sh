#!/bin/bash
# guest.sh <wali32-sysroot.tar.gz> <wali-sysroot.tar.gz> <libs dir> <out dir>: the sysroots of
# walios' own compilers.
#   <wali32-sysroot.tar.gz>  build.sh's, as released (toolchain.sh's S32TAG): the farm's libc
#   <wali-sysroot.tar.gz>    WALI's own, 64-bit long (release pkgs-2026-10-31)
#   <libs dir>               guest-libs.sh's output
# -> <out>/wali32-sysroot.tar.gz  /sysroot, what cc (kernel/bin/cc) compiles against. Left out: libc++
#      and its headers (14 MB unpacked; the guest has no c++, `port` brings its own)
#    <out>/wali64-sysroot.tar.gz  /sysroot64, what rustc (kernel/bin/rustc) links: std's libc, and the
#      headers guest-libs.sh needs
# Publish: build/farm/cdn/publish.mjs <out> wali32-sysroot.tar.gz wali64-sysroot.tar.gz
set -euo pipefail
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
mkdir "$W/32" "$W/64" "$W/in"
tar xzf "$1" -C "$W/32"; rm -rf "$W"/32/include/c++ "$W"/32/lib/libc++* "$W/32/share"
cp "$3/32/libwali-farm.a" "$W/32/lib/"
tar xzf "$2" -C "$W/in"; mkdir "$W/64/lib"
cp "$W"/in/lib/{crt1.o,libc.a,libclang_rt.builtins.a} "$3/64/libwali-farm.a" "$W/64/lib/"
cp -r "$W/in/include" "$W/64/include"; rm -rf "$W/64/include/openssl"
mkdir -p "$4"
for b in 32 64; do tar czf "$4/wali$b-sysroot.tar.gz" -C "$W/$b" .; done
ls -l "$4"/wali*-sysroot.tar.gz
