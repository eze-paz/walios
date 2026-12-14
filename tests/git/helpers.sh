#!/bin/bash
# git's own test suite for walios: the git source of the version walios serves (the farm's git
# package, package-index.json packages.git), built with the farm's WALI toolchain only for its
# test helpers (t/helper/test-tool, test-fake-ssh) and GIT-BUILD-OPTIONS. The suite then runs
# INSIDE walios against walios's own git (GIT_TEST_INSTALLED), as a measure of how well the kernel
# serves git (suite.mjs). Built by .github/workflows/git-tests.yml (helpers-request.json).
#   helpers.sh <toolchain-dir> <out-dir>      -> <out>/git-tests-<ver>.tar.gz
set -euo pipefail
TC=$(realpath -m "$1"); OUT=$(realpath -m "$2")
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); ROOT=$(cd "$HERE/../.." && pwd)
GITV=$(node -p "require('$ROOT/package-index.json').packages.git.ver"); ZV=1.3.1
mkdir -p "$OUT" work && cd work
bash "$ROOT/build/compiler/toolchain.sh" "$TC"
# shellcheck disable=SC1091
source "$TC/env.sh"
# libc: walios's env reader (NUL-separated environment), as for every farm build (farm-wave.yml)
bash "$ROOT/build/compiler/libc-envpatch.sh" "$TC"
fetch() { curl -sSfL --retry 8 --retry-all-errors --retry-delay 10 -o "$2" "$1"; }

# zlib (static, into a private prefix; GitHub release first: zlib.net once answered a non-gzip page)
{ fetch https://github.com/madler/zlib/releases/download/v$ZV/zlib-$ZV.tar.gz z.tgz && gzip -t z.tgz; } \
  || { fetch https://zlib.net/fossils/zlib-$ZV.tar.gz z.tgz && gzip -t z.tgz; }
tar xzf z.tgz
( cd zlib-$ZV && CHOST=wasm32 CC="$CC" AR="$AR" RANLIB="$RANLIB" ./configure --static --prefix="$PWD/../zinst" >/dev/null \
  && make -j"$(nproc)" libz.a >/dev/null && make install >/dev/null )

fetch https://mirrors.edge.kernel.org/pub/software/scm/git/git-$GITV.tar.gz g.tgz && tar xzf g.tgz
cd git-$GITV
MAKEVARS=(
  CC="$CC" AR="$AR" RANLIB="$RANLIB"
  uname_S=Linux uname_M=x86_64 uname_R=6.0 HOST_CPU=x86_64
  # the helpers need none of git's transports: no curl, OpenSSL, expat or gettext
  NO_CURL=YesPlease NO_OPENSSL=YesPlease NO_GETTEXT=YesPlease NO_EXPAT=YesPlease
  # musl's iconv writes UTF-16/UTF-32 big-endian WITHOUT a byte-order mark (glibc writes one)
  ICONV_OMITS_BOM=YesPlease
  NO_TCLTK=YesPlease NO_PERL=YesPlease NO_PYTHON=YesPlease NO_GITWEB=YesPlease NO_REGEX=YesPlease
  NO_UNIX_SOCKETS=YesPlease NO_INSTALL_HARDLINKS=YesPlease HAVE_ALLOCA_H=YesPlease NO_RUST=YesPlease
  NO_MMAP= NO_PTHREADS=
  ZLIB_PATH="$PWD/../zinst" CFLAGS="-O2 -I$PWD/../zinst/include" LDFLAGS="-L$PWD/../zinst/lib"
  SHELL_PATH=/bin/sh TAR=tar
)
make -j"$(nproc)" "${MAKEVARS[@]}" t/helper/test-tool t/helper/test-fake-ssh GIT-BUILD-OPTIONS
# the unit-test binaries t0080 and the unit-tests script check against (names change between
# git versions: whatever this version's Makefile builds)
make -j"$(nproc)" "${MAKEVARS[@]}" build-unit-tests 2>/dev/null || make -j"$(nproc)" "${MAKEVARS[@]}" t/unit-tests/bin/t-basic 2>/dev/null || echo "(no unit-test binaries in git $GITV)"
# templates/blt: test-lib.sh points GIT_TEMPLATE_DIR there (and bails out without it)
make "${MAKEVARS[@]}" -C templates SHELL_PATH=/bin/sh PERL_PATH=/usr/bin/perl
test -d templates/blt || { echo "!! templates/blt missing"; exit 1; }
for b in t/helper/test-tool t/helper/test-fake-ssh; do
  head -c4 "$b" | od -An -tx1 | grep -qi "00 61 73 6d" || { echo "!! $b is not wasm"; exit 1; }
done
ls -la t/helper/test-tool t/helper/test-fake-ssh
# GIT-BUILD-OPTIONS names this build tree by absolute path (GIT_TEST_TEMPLATE_DIR, GIT_TEST_GITPERLLIB...,
# since git 2.4x): point it at where suite.mjs mounts the package in walios.
sed -i "s#$PWD#/tmp/gt#g" GIT-BUILD-OPTIONS
grep -q /tmp/gt/templates/blt GIT-BUILD-OPTIONS || { echo "!! GIT-BUILD-OPTIONS has no /tmp/gt template dir"; exit 1; }
# t/ (minus perf), the helpers in place, GIT-BUILD-OPTIONS, templates. Paths stay relative to the
# git tree (test-lib.sh expects ../ layout). contrib, Makefile, COPYING, mergetools, po/is.po:
# tests read them as sample data or source them from $GIT_BUILD_DIR.
tar czf "$OUT/git-tests-$GITV.tar.gz" --exclude='t/perf' t GIT-BUILD-OPTIONS templates contrib Makefile COPYING mergetools $(ls po/is.po 2>/dev/null)
ls -la "$OUT"
