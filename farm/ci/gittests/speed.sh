#!/bin/bash
# Speed variants of the git.wasm walios ships (build.sh makes the shipped one: -O2, Asyncify on
# SYS_fork + stackhop). Same tree and flags; only the optimization and Asyncify steps vary, so
# index-pack / clone can be A/B-ed in walios. Output: git-<variant>.wasm.
#   speed.sh <toolchain-dir> <out-dir>
set -euo pipefail
TC=$(realpath -m "$1"); OUT=$(realpath -m "$2")
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
mkdir -p "$OUT" work && cd work
bash "$HERE/../toolchain.sh" "$TC"
# shellcheck disable=SC1091
source "$TC/env.sh"
# libc: the walios env reader (musl-patches/src/env/initenv.c: a NUL-separated environment from
# __get_init_envfile0, so values may contain newlines) swapped into this job's libc.a BEFORE
# anything links -- the sysroot release predates it. Every wasm built below (the test helpers,
# git-sh-i18n--envsubst, iconv, git) imports __get_init_envfile0.
bash "$HERE/../libc-envpatch.sh" "$TC"
GITV=2.45.3 ZV=1.3.1
fetch() { curl -sSfL --retry 8 --retry-all-errors --retry-delay 10 -o "$2" "$1"; }

# zlib (static, into a private prefix)
# (GitHub release first: zlib.net once answered a non-gzip page and the build died in tar)
{ fetch https://github.com/madler/zlib/releases/download/v$ZV/zlib-$ZV.tar.gz z.tgz && gzip -t z.tgz; } \
  || { fetch https://zlib.net/fossils/zlib-$ZV.tar.gz z.tgz && gzip -t z.tgz; }
tar xzf z.tgz
( cd zlib-$ZV && CHOST=wasm32 CC="$CC" AR="$AR" RANLIB="$RANLIB" ./configure --static --prefix="$PWD/../zinst" >/dev/null \
  && make -j"$(nproc)" libz.a >/dev/null && make install >/dev/null )

# libcurl (static, OpenSSL from the sysroot) for git's http transport: git-remote-http(s) and
# git-http-fetch below. walios used to ship those as a separate September build in pkgcache,
# which missed every fix since (env reader, real fork, ...). No threads in curl: its threaded
# resolver trapped in WALI; the blocking resolver goes through the kernel's getaddrinfo.
CURLV=8.11.1
fetch https://curl.se/download/curl-$CURLV.tar.gz c.tgz && gzip -t c.tgz && tar xzf c.tgz
( cd curl-$CURLV && cross_compiling=yes ./configure --host=wasm32-unknown-linux-musl --build=x86_64-pc-linux-gnu \
    --prefix="$PWD/../cinst" --disable-shared --enable-static --with-openssl --with-zlib="$PWD/../zinst" \
    --disable-threaded-resolver --disable-pthreads --disable-ldap --disable-ldaps --disable-rtsp --disable-dict \
    --disable-telnet --disable-tftp --disable-pop3 --disable-imap --disable-smtp --disable-gopher --disable-mqtt \
    --disable-smb --disable-manual --disable-docs --disable-unix-sockets \
    --without-libpsl --without-brotli --without-zstd --without-nghttp2 --without-libidn2 --without-libssh2 \
    --with-ca-bundle=/etc/ssl/certs/ca-certificates.crt --with-ca-path=/etc/ssl/certs | tail -40 \
  && make -j"$(nproc)" -C lib >/dev/null && make -C lib install >/dev/null && make -C include install >/dev/null \
  && mkdir -p ../cinst/bin && install -m755 curl-config ../cinst/bin/curl-config )
test -f cinst/lib/libcurl.a || { echo "!! libcurl.a missing"; exit 1; }
"$PWD/cinst/bin/curl-config" --static-libs

fetch https://mirrors.edge.kernel.org/pub/software/scm/git/git-$GITV.tar.gz g.tgz && tar xzf g.tgz
cd git-$GITV
MAKEVARS=(
  CC="$CC" AR="$AR" RANLIB="$RANLIB"
  uname_S=Linux uname_M=x86_64 uname_R=6.0 HOST_CPU=x86_64
  CURL_CONFIG="$PWD/../cinst/bin/curl-config" CURLDIR= NO_OPENSSL=YesPlease NO_GETTEXT=YesPlease NO_EXPAT=YesPlease
  # musl's iconv writes UTF-16/UTF-32 big-endian WITHOUT a byte-order mark (glibc writes one);
  # git adds the BOM itself for working-tree-encoding=UTF-16 files when told (t0028, t2082)
  ICONV_OMITS_BOM=YesPlease
  NO_TCLTK=YesPlease NO_PERL=YesPlease NO_PYTHON=YesPlease NO_GITWEB=YesPlease NO_REGEX=YesPlease
  NO_UNIX_SOCKETS=YesPlease NO_INSTALL_HARDLINKS=YesPlease HAVE_ALLOCA_H=YesPlease
  NO_MMAP= NO_PTHREADS=
  # --export=__stack_pointer / __tls_base: a forked child rewinds on a fresh instance and the
  # kernel hands it the parent's values through these (runtimes/busybox/build.sh, same reason).
  # Without them the child ran on the MAIN thread's TLS: a fork from a thread (git's filters
  # and async helpers run on a pthread) saw pthread_self() as the wrong thread and musl's
  # fork() looped forever walking the thread list.
  ZLIB_PATH="$PWD/../zinst" CFLAGS="-O2 -I$PWD/../zinst/include" LDFLAGS="-L$PWD/../zinst/lib -Wl,--export=__stack_pointer -Wl,--export-if-defined=__tls_base"
  SHELL_PATH=/bin/sh TAR=tar
)
cd "$OLDPWD" 2>/dev/null || true
cd "$(dirname "$OUT")/work/git-$GITV"
( cd "$HERE/.." && [ -d node_modules/binaryen ] || npm i --no-save --no-audit --no-fund binaryen@123.0.0 >/dev/null )
# variant: <name> <cflags opt> <wasm-opt level> <asyncify yes|no>
build_variant() {
  local name=$1 opt=$2 wopt=$3 async=$4
  echo "== variant $name: CFLAGS $opt, wasm-opt $wopt, asyncify $async"
  make "${MAKEVARS[@]}" clean >/dev/null 2>&1 || true
  local t0=$SECONDS
  local zp="${ZP:-$PWD/../zinst}"   # ZP: another zlib prefix (zlib-ng, a SIMD build)
  local ld="-L$zp/lib -Wl,--export=__stack_pointer -Wl,--export-if-defined=__tls_base"
  [ -n "${MI_OBJ:-}" ] && ld="$MI_OBJ $ld"   # mimalloc in front of libc.a: its malloc/free/... replace musl's (musl allows it in a static link)
  make -j"$(nproc)" "${MAKEVARS[@]}" prefix=/usr ZLIB_PATH="$zp" CFLAGS="$opt -I$zp/include -D__WALI_ASYNCIFY_FORK" LDFLAGS="$ld" git >/dev/null
  if [ "$async" = plain ]; then   # neither stackhop nor Asyncify: index-pack only (fork and deep recursion break)
    "$TC/binaryen/bin/wasm-opt" $wopt git -o "$OUT/git-$name.wasm"; ls -la "$OUT/git-$name.wasm"; return
  fi
  STACKHOP_NAMES=$([ "$name" = o2-names ] && echo 1) node "$HERE/../stackhop.mjs" git git.sh.wasm
  if [ "$async" = yes ]; then
    "$TC/binaryen/bin/wasm-opt" --asyncify --pass-arg=asyncify-imports@wali.SYS_fork,wali.__stackhop $wopt git.sh.wasm -o "$OUT/git-$name.wasm"
  else
    "$TC/binaryen/bin/wasm-opt" $wopt git.sh.wasm -o "$OUT/git-$name.wasm"
  fi
  ls -la "$OUT/git-$name.wasm"; echo "   built in $((SECONDS - t0)) s"
}
# gitspeed-1 (o2, o3, o2/o3-noasync) measured: -O3 = -O2 = shipped; stackhop without Asyncify crashes.
# gitspeed-2 (o2-plain): Asyncify + stackhop cost index-pack nothing measurable.
# gitspeed-3..5 (o2-names): the shipped recipe with function names, for a CPU profile.
# o2 vs o2-mi: musl's malloc is ONE lock for every thread (mallocng): a 3-thread index-pack made
# ~60% of its 705,000 futex calls on it, where glibc's per-thread arenas make ~4,000. mimalloc
# (per-thread heaps) linked in front of libc.a; same tree and flags otherwise.
MIV=2.1.7
( cd .. && fetch https://github.com/microsoft/mimalloc/archive/refs/tags/v$MIV.tar.gz mi.tgz && tar xzf mi.tgz \
  && "$CC" -O2 -DNDEBUG -DMI_MALLOC_OVERRIDE -DMI_DEBUG=0 -Imimalloc-$MIV/include -c mimalloc-$MIV/src/static.c -o mimalloc.o )
ls -la ../mimalloc.o; "$TC/llvm/bin/llvm-nm" ../mimalloc.o 2>/dev/null | grep -E " T (malloc|free|calloc|realloc|aligned_alloc|posix_memalign|malloc_usable_size)$" || true
# gitspeed-6: o2-mi beat o2 (ip3 11.3 -> 10.2 s). gitspeed-7: what is left is wasm compute (1 thread:
# guest CPU 15.7 s vs native 11.7 s; SHA-1 collision detection ~65%, zlib ~15% of it natively):
#   o2-mi        the baseline (same job, same toolchain)
#   o2-mi-simd   git and zlib with -msimd128 (autovectorized loops)
#   o2-mi-zng    zlib-ng (zlib-compatible API) in place of zlib
( cd .. && rm -rf zsimd && cp -r zlib-$ZV zsimd && cd zsimd && make distclean >/dev/null 2>&1; \
  CHOST=wasm32 CC="$CC" AR="$AR" RANLIB="$RANLIB" CFLAGS="-O3 -msimd128" ./configure --static --prefix="$PWD/../zinst-simd" >/dev/null \
  && make -j"$(nproc)" libz.a >/dev/null && make install >/dev/null )
ZNGV=2.2.2
( cd .. && fetch https://github.com/zlib-ng/zlib-ng/archive/refs/tags/$ZNGV.tar.gz zng.tgz && tar xzf zng.tgz && cd zlib-ng-$ZNGV \
  && cmake -S . -B b -DCMAKE_C_COMPILER="$CC" -DCMAKE_AR="$AR" -DCMAKE_RANLIB="$RANLIB" -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=wasm32 \
       -DCMAKE_BUILD_TYPE=Release -DZLIB_COMPAT=ON -DBUILD_SHARED_LIBS=OFF -DZLIB_ENABLE_TESTS=OFF -DWITH_GTEST=OFF -DWITH_NATIVE_INSTRUCTIONS=OFF \
       -DCMAKE_INSTALL_PREFIX="$PWD/../zng-inst" >/dev/null && cmake --build b -j"$(nproc)" >/dev/null && cmake --install b >/dev/null ) \
  || echo "!! zlib-ng build failed"
ls ../zinst-simd/lib ../zng-inst/lib* 2>&1 | head
MI_OBJ="$PWD/../mimalloc.o" build_variant o2-mi -O2 -O2 yes
MI_OBJ="$PWD/../mimalloc.o" ZP="$PWD/../zinst-simd" build_variant o2-mi-simd "-O2 -msimd128" -O2 yes
[ -f ../zng-inst/lib/libz.a ] && MI_OBJ="$PWD/../mimalloc.o" ZP="$PWD/../zng-inst" build_variant o2-mi-zng -O2 -O2 yes
