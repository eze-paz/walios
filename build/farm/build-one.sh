#!/bin/bash
# Build ONE Alpine aport to wasm32-wali with the farm toolchain (toolchain.sh):
# no shared state, everything goes to <out>.
#   build-one.sh <pkg> <overlay> <out>
# <overlay>  usr/{include,lib} of already-built deps (read-only input)
# <out>/<pkg>.json            result row (also the last stdout line); status pass|fail|skip
# <out>/<pkg>.wasm            the package's program, if it installs one (smoke-tested)
# <out>/<pkg>.overlay.tar.gz  what package() installed under usr/ (libs + headers for dependents)
# <out>/<pkg>.log             full build log
set -u
pkg="$1"; OVERLAY=$(realpath -m "$2"); OUT=$(realpath -m "$3")
HERE=$(cd "$(dirname "$0")" && pwd)
: "${WALI_TC:?source the toolchain env.sh first}"
TC=${TC:-$WALI_TC}
APORTS="https://git.alpinelinux.org/aports/plain"
HOST="node $HERE/../../tests/host/host.js"
mkdir -p "$OUT" "$OVERLAY/usr/include" "$OVERLAY/usr/lib" "$OVERLAY/lib"
# A static-inline <error.h> some package installs would clash with every gnulib error.c;
# libwali-farm.a provides the real error()/error_at_line().
rm -f "$OVERLAY/usr/include/error.h"
# pkg-config's python3 / python-3.X (-embed), for recipes that build Python bindings or embed
# Python (libxml2 asks for the build host's version): walios Python's headers, i.e. the
# runner's 3.14 include dir once the workflow put walios' pyconfig.h in it. No Libs: an
# extension takes the interpreter's symbols from python_cxx.wasm.
if command -v python3.14 >/dev/null; then
  pinc=$(python3.14 -c 'import sysconfig; print(sysconfig.get_paths()["include"])')
  if grep -q 'define SIZEOF_VOID_P 4' "$pinc/pyconfig.h" 2>/dev/null; then
    [ -f "$OVERLAY/usr/include/python3.14/Python.h" ] ||
      { mkdir -p "$OVERLAY/usr/include/python3.14" && cp -r "$pinc/." "$OVERLAY/usr/include/python3.14/"; }
    mkdir -p "$OVERLAY/usr/lib/pkgconfig"
    # -embed: a program that embeds Python links the interpreter itself, walios python3-dev's
    # libpython3.14.a in the sysroot (toolchain.sh), as Alpine's python3-embed.pc names its
    # libpython3.14.so.
    elibs=; [ -f "${WALI_SYSROOT:-/nonexistent}/lib/libpython3.14.a" ] && elibs="-lpython3.14 -lpython3.14-wali -lffi -lz -lm"
    for n in python3 python-3.14 python-3.13 python-3.12 python-3.11; do for e in "" -embed; do
      l=; [ -n "$e" ] && l=$elibs
      printf 'prefix=/usr
includedir=${prefix}/include/python3.14
Name: Python
Description: walios Python
Version: 3.14
Libs: %s
Cflags: -I${includedir}
' "$l" > "$OVERLAY/usr/lib/pkgconfig/$n$e.pc"
    done; done
    # meson's python module reads the interpreter's own python-3.14.pc (its LIBPC dir), whose
    # includedir is the runner's path -- which PKG_CONFIG_SYSROOT_DIR then puts under the
    # overlay ("Cannot compile `Python.h`", numpy). The same headers, at that path.
    [ -e "$OVERLAY$pinc" ] || { mkdir -p "$(dirname "$OVERLAY$pinc")" && ln -s "$pinc" "$OVERLAY$pinc"; }
  fi
fi
# python3-config of walios Python (toolchain.sh), where the build host's would answer for its
# own x86 interpreter: waf (talloc, samba) and AX_PYTHON_DEVEL read PYTHON_CONFIG.
[ -x "$WALI_TC/bin/python3-config" ] && export PYTHON_CONFIG="$WALI_TC/bin/python3-config"
log="$OUT/$pkg.log"; : > "$log"
[ -n "${FARM_CROSS:-}" ] && echo "farm: native configure (cross_compiling=$FARM_CROSS): the cross build stopped on a check it cannot answer ($pkg.cross.log)" >> "$log"
[ -n "${FARM_SHARED:-}" ] && echo "farm: shared libraries on: libtool could not build a module with them off ($pkg.static.log)" >> "$log"
# (ICU's retry in R46 still found "we are cross compiling": does a wasm program run here at all?)
if [ -n "${FARM_CROSS:-}" ]; then
  p=$(mktemp -d); printf 'int main(void) { return 0; }\n' > "$p/t.c"
  if "${CC:-wali-cc}" "$p/t.c" -o "$p/t" >>"$log" 2>&1; then (cd "$p" && ./t) >>"$log" 2>&1; echo "farm: a wasm test program run through binfmt: rc=$?" >> "$log"
  else echo "farm: the test program did not compile" >> "$log"; fi
  rm -rf "$p"
fi
# R55: configure's own "are we cross compiling" program (fopen conftest.out) exited 3 under wali-run
# (ICU, fontconfig) where the probe's `return 0` ran. That program, traced, without the deps'
# archives (here) and with them (below, as configure links it).
ioprobe() {
  local p; p=$(mktemp -d)
  printf '#include <stdio.h>\nint main(void) { FILE *f = fopen("conftest.out", "w"); if (!f) return 1; return ferror(f) || fclose(f) != 0; }\n' > "$p/conftest.c"
  if "${CC:-wali-cc}" -O2 "$p/conftest.c" -o "$p/conftest" >>"$log" 2>&1; then
    (cd "$p" && WALI_TRACE=1 ./conftest) > "$p/trace" 2>&1; echo "farm: configure's IO test program ($1): rc=$?" >> "$log"
    tail -n 25 "$p/trace" | cut -c1-200 >> "$log"
  else echo "farm: configure's IO test program ($1) did not compile" >> "$log"; fi
  rm -rf "$p"
}
[ -n "${FARM_CROSS:-}" ] && ioprobe "no deps"
# (and every wasm program that exits nonzero in this build -- configure's conftests -- logs its last
# syscalls to <pkg>.exits.log: host.js WALI_EXITLOG)
[ -n "${FARM_CROSS:-}" ] && export WALI_EXITLOG="$OUT/$pkg.exits.log"
bdir=$(mktemp -d); trap 'rm -rf "$bdir"' EXIT
pkgver="?"; BUILD_SECS=0; DEPS=""
# why: the reason a failed build gives -- its first real error line. The first line merely
# containing "error" was the farm's own note listing the deps' archives (libgpg-error.a: 166 of
# R41's 430 failures) or a configure check (strerror_r); the farm's notes, configure's checks
# and recipe progress lines are skipped, and with no error line the log's last line stands.
why() {
  local l
  l=$(grep -v -E '^(farm: |checking |Checking |-- |>>> |  > |configure: WARNING|curl: \([0-9]+\))' "$log" |
      grep -m1 -E '(fatal )?error:|Error:|ERROR[: ]|CMake Error|\*\*\* |undefined (symbol|reference)|[Nn]ot found|No such file|cannot |Unsupported|not supported')
  [ -n "$l" ] || l=$(grep -v -E '^\s*$' "$log" | tail -1)
  printf '%s' "$l" | tr -d '\000-\037"\\' | cut -c1-120
}
emit() {  # status reason kind smoke
  local row deps
  # A failed build ships no overlay unless it holds a real (non-empty) archive or .so: its partial
  # install (headers, .pc, an 8-byte ar) under the package's own name replaced the good overlay
  # of the base release / earlier releases -- for the later waves' links and for e2e's libtest
  # (R110's libx11/libxft/libxmu: "no archive", over farm-91/92's working ones).
  if [ "$1" = fail ] && [ -f "$OUT/$pkg.overlay.tar.gz" ] &&
     ! tar tzvf "$OUT/$pkg.overlay.tar.gz" 2>/dev/null | awk '$1 ~ /^-/ && $3 > 8 && $6 ~ /\.(a|so)$/' | grep -q .; then
    rm -f "$OUT/$pkg.overlay.tar.gz"; echo "farm: failed build -- its overlay (no archive) withheld" >> "${log:-/dev/null}"
  fi
  # A configure that stopped on a check it cannot do in a cross build (AC_RUN_IFELSE without a
  # cross answer, AC_CHECK_FILE: apr's /dev/zero, cgdb's /dev/ptmx, dovecot's epoll test) is built
  # once more in native mode, its test programs run through binfmt (wali-run): config.site's
  # cross_compiling=maybe. Only then -- R43 showed native mode as the default costs packages that
  # build in cross mode (ncurses, flex, pcre2). The first attempt's log stays as <pkg>.cross.log.
  # ICU refuses a cross build outright (it wants a native build of itself, --with-cross-build).
  # (autoconf says "while" for test programs and "when" for file checks)
  # A configure that failed leaves its reason in config.log, not in its output ("C compiler
  # cannot create executables": procps-ng in R46): the last lines before its variable dump.
  if [ "$1" = fail ] && [ -n "${log:-}" ] && [ -d "${bdir:-/nonexistent}" ]; then
    grep -q 'C compiler cannot create executables' "$log" 2>/dev/null &&
      echo "farm: config.log files: $(find "$bdir" -name config.log 2>/dev/null | head -5 | tr '\n' ' ')" >> "$log"
    find "$bdir" -name config.log -type f 2>/dev/null | head -5 | while read -r c; do
      # (procps-ng in R52 had a config.log without a nonzero exit line: the compiler check's
      # failure is shown anyway)
      grep -q '^configure: exit [1-9]' "$c" || grep -q 'C compiler cannot create executables' "$c" || continue
      n=$(grep -n -m1 '^## .*Cache variables' "$c" | cut -d: -f1); [ -n "$n" ] || n=$(wc -l < "$c")
      echo "farm: ${c#"$bdir"/} (configure failed), its last checks:" >> "$log"
      # the last 300 lines minus the test programs' sources ("| " lines, mpc1 in R48: all of it)
      sed -n "$(( n > 300 ? n - 300 : 1 )),$(( n - 1 ))p" "$c" | grep -v '^| ' | tail -n 40 | cut -c1-300 >> "$log"
    done
  fi
  # waf (samba's talloc/tdb/tevent) says only "The configuration failed (complete log in
  # .../bin/config.log)" -- R110's "Testing pyext configuration: Could not build python
  # extensions" had no reason: the failed checks' own commands and errors, from that file.
  if [ "$1" = fail ] && [ -n "${log:-}" ] && [ -d "${bdir:-/nonexistent}" ] && grep -q 'The configuration failed' "$log" 2>/dev/null; then
    find "$bdir" -path '*/bin/config.log' -type f 2>/dev/null | head -2 | while read -r c; do
      # its failed checks: the compiler/linker errors ("err:") and waf's verdict on them, with the
      # commands before them (R111: the last 80 lines were only the config.h it wrote after)
      echo "farm: waf ${c#"$bdir"/}, its failed checks:" >> "$log"
      grep -v '^\s*$' "$c" | grep -B14 -A3 -E '^err:|Test does not build|returned [1-9]|^from .*: ' | grep -v '^#define\|^/\* #undef' | tail -n 90 | cut -c1-400 >> "$log"
    done
  fi
  # libtoolize that saw no LT_INIT (nor AC_CONFIG_AUX_DIR) in a configure.ac that has both
  # (libnl3, gnutls since R46, with Alpine's libtool 2.6.2 and autoconf 2.73): what it finds.
  if [ "$1" = fail ] && [ -n "${log:-}" ] && [ -d "${bdir:-/nonexistent}" ] && grep -q "Remember to add 'LT_INIT'" "$log" 2>/dev/null; then
    ca=$(find "$bdir" -maxdepth 3 -name configure.ac -type f 2>/dev/null | head -1)
    if [ -n "$ca" ]; then
      { echo "farm: libtoolize diagnosis in ${ca%/configure.ac}:"
        for t in libtoolize m4 gm4 sed grep autoconf autom4te; do printf '  %s = %s\n' "$t" "$(command -v $t)"; done
        env | grep -E '^(M4|SED|GREP|EGREP|ECHO|AUTOCONF|AUTOM4TE|AUTOMAKE|ACLOCAL)=' | sed 's/^/  env /'
        (cd "${ca%/configure.ac}" || exit 0
         lt=libtoolize; command -v libtoolize.real >/dev/null && lt=libtoolize.real
         $lt --debug --dry-run --copy --force 2>&1 | grep -E 'func_extract_trace_result=|_G_m4_traces=|export M4|M4=|-daq' | head -20
         # extract-trace's own m4 call, by hand: the trace lines it should have seen, and m4's errors
         echo "  m4 trace by hand:"
         printf 'm4_changequote([,])m4_define([AC_DEFUN],[m4_define([$1],[$2])])AC_DEFUN([LT_INIT])AC_DEFUN([AC_CONFIG_AUX_DIR])AC_DEFUN([AC_PROG_LIBTOOL])\n' |
           m4 -daq --prefix --trace=LT_INIT --trace=AC_CONFIG_AUX_DIR --trace=AC_PROG_LIBTOOL - configure.ac 2>&1 >/dev/null | head -12)
      } 2>&1 | cut -c1-300 >> "$log"
    fi
  fi
  if [ "$1" = fail ] && [ -z "${FARM_RETRY:-}" ] && [ -n "${log:-}" ] &&
     grep -qE 'cannot (run test program|check for file existence) (while|when) cross compiling|Cross compiling but no --with-cross-build' "$log" 2>/dev/null; then
    mv "$log" "$OUT/$pkg.cross.log"; rm -rf "${bdir:-/nonexistent}"
    FARM_CROSS=no FARM_RETRY=1 exec bash "$HERE/build-one.sh" "$pkg" "$OVERLAY" "$OUT"
  fi
  # libtool refuses a -module (always shared) under --disable-shared: once more with shared on
  # (the wrapper makes the "shared" library an archive like any other).
  if [ "$1" = fail ] && [ -z "${FARM_RETRY:-}" ] && [ -n "${log:-}" ] &&
     grep -q 'libtool: *error: cannot build a shared library' "$log" 2>/dev/null; then
    mv "$log" "$OUT/$pkg.static.log"; rm -rf "${bdir:-/nonexistent}"
    FARM_SHARED=yes FARM_RETRY=1 exec bash "$HERE/build-one.sh" "$pkg" "$OVERLAY" "$OUT"
  fi
  # Runtime depends, as plain package names (the index lets `apk add` pull a module's deps).
  deps=$(for d in $DEPS; do d=${d%%[<>=~]*}; case "$d" in ''|*:*|!*) ;; *) printf '"%s",' "$d";; esac; done)
  # abiwarn: format calls whose argument width differs from what the format reads (abiwarn.js);
  # they compile and run, printing garbage, so a built package carries the count.
  row=$(printf '{"pkg":"%s","ver":"%s","status":"%s","reason":"%s","kind":"%s","secs":%s,"smoke":"%s","abiwarn":%s,"deps":[%s]%s}' \
    "$pkg" "$pkgver" "$1" "$2" "${3:-}" "$BUILD_SECS" "$(printf '%s' "${4:-}" | tr -d '\000-\037"\\' | cut -c1-80)" \
    "$(node "$HERE/abiwarn.js" "$log" 2>/dev/null || echo 0)" "${deps%,}" "${BINS:+,\"bins\":[$BINS]}")
  echo "$row" > "$OUT/$pkg.json"; echo "$row"; exit 0
}

# The recipe dir: from $APORTS_DIR (an aports checkout, what CI ships) or git.alpinelinux.org.
repo_sub=""
if [ -n "${APORTS_DIR:-}" ]; then
  for s in main community; do [ -f "$APORTS_DIR/$s/$pkg/APKBUILD" ] && { repo_sub=$s; cp -r "$APORTS_DIR/$s/$pkg/." "$bdir/"; break; }; done
  [ -z "$repo_sub" ] && emit fail no-recipe
else
  repo_sub=main
  curl -sSfL --retry 3 --max-time 30 "$APORTS/main/$pkg/APKBUILD" -o "$bdir/APKBUILD" 2>>"$log" || {
    repo_sub=community
    curl -sSfL --retry 3 --max-time 30 "$APORTS/community/$pkg/APKBUILD" -o "$bdir/APKBUILD" 2>>"$log" || emit fail no-recipe; }
fi
apk() { (cd "$bdir" && bash -c "CARCH=wasm32; source ./APKBUILD >/dev/null 2>&1; echo \"\$$1\""); }
pkgver=$(apk pkgver)
DEPS=$(apk depends)
# A library linked in statically still needs its package's DATA, which Alpine pulls through the
# shared library (so:libfontconfig.so.1 -> fontconfig: /etc/fonts). build/workarounds/pkg/<pkg>/depends
# names those packages (poppler: fontconfig and a font, or every page renders blank).
[ -f "$HERE/../workarounds/pkg/$pkg/depends" ] && DEPS="$DEPS $(grep -v '^#' "$HERE/../workarounds/pkg/$pkg/depends" | tr '\n' ' ')"
# Not wasm targets: architecture-independent packages (pure perl/python/lua, data, fonts)
# run on a walios interpreter as they are -- but they are still built and packaged, because
# header/data ones (xorgproto, xcb-proto, util-macros) are what C dependents need in the
# overlay. Rust and Go need their own toolchains.
NOARCH=""; [ "$(apk arch)" = noarch ] && NOARCH=1
# Already part of the walios sysroot (libssl/libcrypto, musl, libffi with its WALI port --
# toolchain.sh): dependents
# link those; Alpine's openssl recipe has no wasm32 target ("Unable to determine architecture").
case "$pkg" in openssl|musl|libffi) emit skip in-sysroot;; esac
# Rust recipes build with the farm's nightly (toolchain.sh's rust/) for wasm32-wali-linux-musl.
RUSTPKG=""; case " $(apk makedepends) " in *" cargo "*|*" rust "*|*" cargo-auditable "*) RUSTPKG=1;; esac
[ -n "$RUSTPKG" ] && [ ! -x "$TC/rust/cargo/bin/cargo" ] && emit skip needs-rust
# Go recipes build with the go-walios toolchain (toolchain.sh's goroot/), not skipped.
GOPKG=""; case " $(apk makedepends) " in *" go "*) GOPKG=1;; esac
# A C module must match its interpreter's ABI: under WALI_ABI=ilp32 it links against the
# exports of walios' ILP32 python/perl/lua (the *-exports32.txt lists).
X=""; [ "${WALI_ABI:-ilp32}" = ilp32 ] && X=32
# Python packages (gpep517 + installer) are built as Alpine builds them, on the runner's
# Python 3.14 -- the version walios runs, and the same extension suffix
# (.cpython-314-x86_64-linux-gnu.so) -- whose pyconfig.h the workflow swapped for walios
# Python's (the toolchain's ABI). Its compiler is `gcc`, i.e. the wasm wrapper, so
# with WALI_SIDE a C extension links as a wasm side module importing only python_cxx.wasm's
# exports (python-exports.txt = build/os/cpython/main-exports.txt).
PYPKG=""; grep -qE 'gpep517|python3 -m (build|installer)|python3 setup\.py' "$bdir/APKBUILD" && { PYPKG=1; export WALI_SIDE="$HERE/python-exports$X.txt"
  # (setuptools/meson take these over the compiler recorded in the host Python's sysconfig)
  export LDSHARED="$CC -shared" LDCXXSHARED="$CXX -shared"
  # (meson-python runs $MESON, not the first meson on PATH: the runner's pip one, a native build)
  export MESON="$WALI_TC/bin/meson"
  # (a release tarball has no git metadata for setuptools-scm; Alpine's builds set the same)
  export SETUPTOOLS_SCM_PRETEND_VERSION="$pkgver"; }
# Its build-time Python deps (makedepends py3-foo, mostly PyPI's foo: build backends,
# expandvars, cython...) run on the HOST Python: installed from PyPI, wheels only -- an sdist
# would compile with `gcc`, which here is the wasm compiler.
if [ -n "$PYPKG" ]; then
  # (PyPI names: numpy-dev is numpy, py3-pybind11-dev pybind11, py3-python-versioneer versioneer)
  for d in $(apk makedepends); do case "$d" in py3-*|numpy-dev)
    n=${d#py3-}; n=${n%-dev}
    python3 -m pip install -q --only-binary=:all: "$n" >>"$log" 2>&1 || python3 -m pip install -q --only-binary=:all: "${n#python-}" >>"$log" 2>&1 ||
      echo "farm: no host wheel for $n" >>"$log";; esac; done
  # Extensions built against numpy (pandas, contourpy, matplotlib) take its headers from the
  # host numpy (numpy.get_include()); they must be walios numpy's, whose config headers record
  # this ABI (NPY_SIZEOF_LONG...) -- like pyconfig.h, swapped in.
  hn=$(python3 -c 'import numpy, os; print(os.path.dirname(numpy.get_include()))' 2>/dev/null)
  wn=$(ls -d "$OVERLAY"/usr/lib/python3*/site-packages/numpy/_core 2>/dev/null | head -1)
  if [ -n "$hn" ] && [ -n "$wn" ] && [ -d "$wn/include" ]; then
    rm -rf "$hn/include" && cp -r "$wn/include" "$hn/include"
    [ -d "$wn/lib" ] && cp -r "$wn/lib/." "$hn/lib/" 2>/dev/null
    echo "farm: host numpy headers <- walios numpy" >>"$log"
  fi
fi
# Build-time Perl modules (makedepends perl-foo-bar: DBI for the DBD::* Makefile.PLs,
# Path::Class, ExtUtils::CChecker, Net::DNS for spamassassin's configure, XML::Parser for
# intltool) run on the HOST perl, as a native build has them installed: Ubuntu's
# libfoo-bar-perl. (Their pure-Perl copies in the overlay are not enough: DBI is XS.)
# (perl-dev is perl itself; perl-libwww is Debian's libwww-perl, no second lib)
PM=""; for d in $DEPS $(apk makedepends); do case "$d" in perl-dev) ;; perl-lib*) n=${d#perl-}; PM="$PM ${n%-dev}-perl";; perl-*) n=${d#perl-}; PM="$PM lib${n%-dev}-perl";; esac; done
for p in $PM; do sudo timeout 120 apt-get install -y -qq --no-install-recommends "$p" >/dev/null 2>&1 ||
  echo "farm: no host perl package $p" >>"$log"; done
# The overlay's Perl dirs go at the END of @INC (WaliInc.pm, loaded through PERL5OPT): in
# front, the walios copy of an XS module (DBI) hid the host's, and `use DBI` failed in the
# DBD::* Makefile.PLs ("DBI 1.57 is required to configure this module").
pinc=$(mktemp -d); printf 'push @INC, grep length, split /:/, ($ENV{WALI_PERL_INC} || "");\n' > "$pinc/WaliInc.pm"
# ExtUtils::HasCompiler (bundled in inc/ by YAML::Syck and others) builds its test object with
# the wasm compiler, then loads it into the HOST perl ("invalid ELF header", "requires a
# compiler", R84). An XS build has a compiler: the probe is answered here, and %INC keeps
# inc/'s copy from replacing the answer.
cat >> "$pinc/WaliInc.pm" <<'EOP'
if ($ENV{WALI_PERLXS}) {
  package ExtUtils::HasCompiler; our $VERSION = '0.025'; require Exporter; our @ISA = ('Exporter');
  our @EXPORT_OK = qw(can_compile_loadable_object can_compile_static_library can_compile_extension);
  our %EXPORT_TAGS = (all => \@EXPORT_OK);
  sub can_compile_loadable_object { 1 } sub can_compile_static_library { 1 } sub can_compile_extension { 1 }
  $INC{'ExtUtils/HasCompiler.pm'} = __FILE__;
}
1;
EOP
export WALI_PERL_INC="$OVERLAY/usr/share/perl5/vendor_perl:$OVERLAY/usr/share/perl5" PERL5LIB="$pinc${PERL5LIB:+:$PERL5LIB}" PERL5OPT="-MWaliInc"
# MakeMaker installs where Alpine's perl has its vendor dirs (the runner's are Debian's
# /usr/share/perl5): spamassassin's package() runs its installed scripts with
# PERL5LIB=$pkgdir/usr/share/perl5/vendor_perl and found no Mail/SpamAssassin.pm.
case "$pkg" in perl-*) ;; *) export PERL_MM_OPT="CC=$CC LD=$CC INSTALLDIRS=vendor INSTALLVENDORLIB=/usr/share/perl5/vendor_perl INSTALLVENDORARCH=/usr/lib/perl5/vendor_perl INSTALLVENDORBIN=/usr/bin INSTALLVENDORSCRIPT=/usr/bin";; esac
# Lua C modules (recipes looping over $_luaversions): built for Lua 5.4 only, what walios'
# lua.wasm is, as wasm side modules it dlopen()s -- PIC, importing only lua.wasm's exports
# (lua-exports.txt, from build/os/lua). Alpine installs them from the
# lua5.X-<name> subpackage functions, so the farm runs the 5.4 one into $pkgdir.
LUAMOD="" LUASUB=""
if [ -z "$NOARCH" ] && grep -q '^_luaversions=' "$bdir/APKBUILD"; then
  LUAMOD=1; export WALI_SIDE="$HERE/lua-exports$X.txt"
fi
# Pure-Lua recipes (noarch) install their .lua files from the same lua5.X-<name> subpackage
# functions; package() alone gave lua-busted only usr/bin/busted ("module 'busted.runner' not
# found", R78). Every _luaversions recipe runs the 5.4 one.
if grep -q '^_luaversions=' "$bdir/APKBUILD"; then
  LUASUB=1; sed -i 's/^_luaversions=.*/_luaversions="5.4"/' "$bdir/APKBUILD"
fi
# The walios sysroot's OpenSSL 3 is built no-engine (ENGINE is deprecated and its engines are
# ELF modules loaded by dlopen). A recipe that asks for it outright stops at configure:
# openssh's --with-ssl-engine -> "OpenSSL ENGINE support not found" (R87). Without the flag
# openssh builds as on any no-engine OpenSSL.
if grep -q '^# *define OPENSSL_NO_ENGINE' "$WALI_SYSROOT/include/openssl/configuration.h" 2>/dev/null; then
  sed -i 's/[[:space:]]*--with-ssl-engine\b//' "$bdir/APKBUILD"
fi
# Perl XS modules (perl-*, not noarch): side modules perl.wasm's DynaLoader dlopen()s,
# importing only its exports (perl-exports.txt, from build/os/perl). The
# recipe's `perl Makefile.PL` runs on the runner's perl and writes the host's Config into
# the Makefile; MakeMaker ignores PERL_INC/CCFLAGS arguments, so make's own command-line
# overrides (through MAKEFLAGS, which every make in the recipe sees) point it at walios
# perl's headers (the toolchain's perl-core), the wasm compiler, no host ccflags, no host
# header deps (PERL_HDRS names 5.38's), and walios' vendor dirs. No value may contain a
# space; perl's -fwrapv -fno-strict-aliasing ride in WALI_EXTRA_CFLAGS instead.
PERLXS="" PERLXS_MAKE=""
if [ -z "$NOARCH" ] && case "$pkg" in perl-*) true;; *) false;; esac; then
  PERLXS=1; export WALI_SIDE="$HERE/perl-exports$X.txt" PERL_MM_OPT="CC=$CC LD=$CC" WALI_PERLXS=1
  # Makefile.PL's compiler probes (ExtUtils::CBuilder, Config::AutoConf) link with $LD, which
  # the toolchain sets to the bare wasm-ld wrapper; and they `use` build-time modules the
  # farm built as pure-Perl packages (Canary::Stability...), in the overlay's noarch dir.
  # (those reach @INC through WaliInc.pm above, after the host's own dirs)
  export LD="$CC"
  pc=$WALI_TC/perl-core/5.44.0/wasm32-linux/CORE
  PERLXS_MAKE="PERL_HDRS= PERL_INC=$pc PERL_INCDEP=$pc CC=$CC LD=$CC CCFLAGS=-D_GNU_SOURCE OPTIMIZE=-O2 CCCDLFLAGS=-fPIC LDDLFLAGS=-shared LDFLAGS= INSTALLVENDORARCH=/usr/lib/perl5/vendor_perl INSTALLVENDORLIB=/usr/share/perl5/vendor_perl"
fi

# Every remote source, like abuild (freetype's second tarball is ft2demos); the first one's
# top directory is $SRC.
srcs=$(apk source | tr ' \t' '\n\n' | grep -E 'https?://')
if [ -n "$srcs" ]; then
  # Upstream first (with a normal user agent: gitlab.alpinelinux.org answers bots 418), then
  # Alpine's own mirror of every recipe's sources, keyed by the same file name.
  # A 200 can still be a bot-check page (gitlab.freedesktop.org serves the runners HTML),
  # which only failed later at extraction: an HTML body counts as a failed download.
  dl() { curl -sSfL --retry 2 --connect-timeout 30 --max-time 300 -A "Mozilla/5.0 (walios farm)" "$1" -o "$bdir/$src_name" 2>>"$log" &&
         ! head -c 512 "$bdir/$src_name" | grep -qiE '<!doctype html|<html'; }
  # Last, distribution mirrors that redistribute the same release file -- Gentoo's distfiles
  # (distfiles/<first byte of blake2b-512(name)>/<name>) and Fedora's lookaside cache (keyed by
  # the sha512) -- accepted only when the file's sha512 is the one the recipe lists. Upstream
  # hosts that turn the runners away (SourceForge answers them with an HTML page; git.kernel.org,
  # salsa.debian.org, gitlab.freedesktop.org a bot check) were most of the dl-failed (52 in R39).
  mirror() { local sha h u; sha=$(apk sha512sums | awk -v n="$src_name" '$2 == n { print $1 }'); [ -n "$sha" ] || return 1
    h=$(printf '%s' "$src_name" | b2sum | cut -c1-2)
    for u in "https://distfiles.gentoo.org/distfiles/$h/$src_name" \
             "https://src.fedoraproject.org/repo/pkgs/$pkg/$src_name/sha512/$sha/$src_name" \
             "https://src.fedoraproject.org/repo/pkgs/${src_name%%[-_]*}/$src_name/sha512/$sha/$src_name"; do
      dl "$u" && [ "$(sha512sum "$bdir/$src_name" | cut -d' ' -f1)" = "$sha" ] && { echo "farm: $src_name from $u (sha512 checked)" >> "$log"; return 0; }
    done; return 1; }
  # Then the farm's own copy (build "sources", cdn/get.sh): files whose hosts never answer the
  # runners (invisible-mirror.net times out for them: ncurses' weekly snapshots, which Alpine's
  # distfiles lag behind). Taken only when the recipe lists its sha512 and it matches.
  ghsrc() { local sha; sha=$(apk sha512sums | awk -v n="$src_name" '$2 == n { print $1 }'); [ -n "$sha" ] || return 1
    bash "$HERE/cdn/get.sh" sources "$src_name" "$bdir/$src_name" &&
      [ "$(sha512sum "$bdir/$src_name" | cut -d' ' -f1)" = "$sha" ] && { echo "farm: $src_name from the farm's own copy (sha512 checked)" >> "$log"; return 0; }
    return 1; }
  # GNU's mirror network for a ftp.gnu.org URL (it timed out for the runners all R80 long:
  # readline's patches, then lua5.4 and bash without readline). Checked like mirror().
  gnumirror() { local sha p u; case "$src_url" in *://ftp.gnu.org/gnu/*|*://ftpmirror.gnu.org/*) ;; *) return 1;; esac
    sha=$(apk sha512sums | awk -v n="$src_name" '$2 == n { print $1 }'); [ -n "$sha" ] || return 1
    p=${src_url#*://*/}; p=${p#gnu/}
    for u in "https://ftpmirror.gnu.org/gnu/$p" "https://mirrors.kernel.org/gnu/$p" "https://mirror.csclub.uwaterloo.ca/gnu/$p" "https://ftp.fau.de/gnu/$p"; do
      dl "$u" && [ "$(sha512sum "$bdir/$src_name" | cut -d' ' -f1)" = "$sha" ] && { echo "farm: $src_name from $u (sha512 checked)" >> "$log"; return 0; }
    done; return 1; }
  SRC=""
  for src_entry in $srcs; do
    src_name="${src_entry%%::*}"; src_url="${src_entry##*::}"
    [ "$src_name" = "$src_url" ] && src_name="$(basename "$src_url")"
    dl "$src_url" || dl "https://distfiles.alpinelinux.org/distfiles/edge/$src_name"     || dl "https://distfiles.alpinelinux.org/distfiles/v3.22/$src_name" || gnumirror || mirror || ghsrc || { echo "farm: dl-failed $src_name <- $src_url" >> "$log"; emit fail dl-failed; }
    # tar first; bsdtar for what GNU tar cannot open (.zip, .tar.lz, .7z...)
    before=$(ls "$bdir")
    case "$src_name" in *.tar*|*.tgz|*.tbz*|*.txz|*.zip|*.7z|*.lz|*.zst)
      tar xf "$bdir/$src_name" -C "$bdir" 2>>"$log" || bsdtar xf "$bdir/$src_name" -C "$bdir" 2>>"$log" || emit fail extract-failed;;
    esac
    [ -z "$SRC" ] && SRC=$(comm -13 <(printf '%s\n' "$before" | sort) <(ls "$bdir" | sort) | while read -r d; do [ -d "$bdir/$d" ] && [ "$d" != pkg ] && echo "$bdir/$d"; done | head -1)
  done
  # a single-file source (a .c, a script) or a tarball without a top dir
  [ -z "$SRC" ] && { SRC="$bdir/$pkg-$pkgver"; mkdir -p "$SRC"; }
else
  # only local files (alpine-keys, bsd-compat-headers...): the recipe builds from $srcdir
  SRC="$bdir/$pkg-$pkgver"; mkdir -p "$SRC"
fi
for f in $(apk source | tr ' \t' '\n\n' | grep -vE 'https?://|^$'); do
  [ -f "$bdir/$f" ] || curl -sSfL --retry 3 --max-time 30 "$APORTS/$repo_sub/$pkg/$f" -o "$bdir/$f" 2>>"$log"
  [ -f "$bdir/$f" ] && cp "$bdir/$f" "$SRC/" 2>/dev/null
done

# Old config.sub/config.guess reject wasm32; abuild's update_config_sub does this per recipe.
for f in $(find "$SRC" -name config.sub 2>/dev/null); do chmod u+w "$f"; cp /usr/share/misc/config.sub "$f"; done
for f in $(find "$SRC" -name config.guess 2>/dev/null); do chmod u+w "$f"; cp /usr/share/misc/config.guess "$f"; done
# gnulib on wasm: no signals, no /proc VMA introspection. (config.h first, like every gnulib
# source: gnulib's own stdint.h/sys/types.h replacements insist on it.) Its __linux__ checks fire for our
# -linux-muslwali triple, so give c-stack/sigsegv their no-op paths (what stackvma-none.c is).
for sv in $(find "$SRC" -name stackvma.c 2>/dev/null); do
  printf '#include <config.h>\n#include "stackvma.h"\nint sigsegv_get_vma (uintptr_t address, struct vma_struct *vma) { (void)address; (void)vma; return -1; }\n' > "$sv"; done
for vi in $(find "$SRC" -path "*/lib/vma-iter.c" 2>/dev/null); do
  printf '#include <config.h>\n#include "vma-iter.h"\nint vma_iterate (vma_iterate_callback_fn callback, void *data) { (void)callback; (void)data; return -1; }\n' > "$vi"; done
for f in $(find "$SRC" -name sigsegv.in.h 2>/dev/null); do
  sed -i 's|#endif /\* _SIGSEGV_H \*/|#if defined __wasm__\n# undef HAVE_SIGSEGV_RECOVERY\n# define HAVE_SIGSEGV_RECOVERY 0\n# undef HAVE_STACK_OVERFLOW_RECOVERY\n# define HAVE_STACK_OVERFLOW_RECOVERY 0\n#endif\n#endif /* _SIGSEGV_H */|' "$f"; done

# The aport's own prepare()/build()/package(), unmodified, with our toolchain and the abuild
# environment it expects (CARCH, CHOST, the helper functions), under fakeroot so package()
# may chown/install -o root. Not under `set -u`: recipes read optional variables freely.
pkgdir="$bdir/pkg"; mkdir -p "$pkgdir"
# A dep's own data dir under usr/lib (skalibs/sysdeps, read by dependents' configure at
# /usr/lib/skalibs/sysdeps as on Alpine) at that path on the build host too, when the host has
# none of its own. Programs and libraries stay in the overlay only.
for d in "$OVERLAY"/usr/lib/*/; do
  [ -d "$d" ] || continue; n=$(basename "$d")
  case "$n" in pkgconfig|cmake|python*|perl*|lua*|girepository-1.0) continue;; esac
  [ -e "/usr/lib/$n" ] || sudo -n ln -s "$OVERLAY/usr/lib/$n" "/usr/lib/$n" 2>/dev/null || true
done
# Likewise a dep's <name>Config.sh (tclConfig.sh, tkConfig.sh, itclConfig.sh): TEA configures
# take --with-tcl=/usr/lib, Alpine's path, and stop "/usr/lib directory doesn't contain
# tclConfig.sh" (expect, pgtcl, postgresql). A copy, its /usr/include and -L/usr/lib pointed
# at the overlay: TEA tests the header's path with the shell ("/usr/include directory does not
# contain tcl.h", R85), not through the compiler that also sees the overlay.
for f in "$OVERLAY"/usr/lib/*Config.sh; do
  [ -f "$f" ] || continue; n=$(basename "$f")
  # TCL_SHARED_BUILD=1: a module linking the static tcl archive is a side module that carries
  # it, which postgresql's PL/Tcl refused ("Tcl is not a shared library", R85).
  [ -e "/usr/lib/$n" ] || { sed -e "s|/usr/include|$OVERLAY/usr/include|g" -e "s|-L/usr/lib|-L$OVERLAY/usr/lib|g" -e "s|^TCL_SHARED_BUILD=0|TCL_SHARED_BUILD=1|" "$f" | sudo -n tee "/usr/lib/$n" >/dev/null 2>&1 && echo "farm: /usr/lib/$n from overlay" >> "$log"; }
done
# apr's build tree (libtool, make_exports.awk, apr_rules.mk) sits at /usr/share/build-1 on
# Alpine and apr-1-config --installbuilddir names that path: apr-util ran "/usr/share/build-1/
# libtool: No such file" (R85). Symlinked like the lib dirs above.
# Apache's (rules.mk, config_vars.mk at /usr/share/apache2/build): apache-mod-fcgid "rules.mk:
# No such file" (R85). And com_err's et/ awk scripts, which the overlay's compile_et reads from
# /usr/share/et (krb5, R85); mk_cmds's ct_c.awk/ct_c.sed in /usr/share/ss (krb5's kadmin_ct.c, R111:
# "Couldn't find mk_cmds's template files").
# Where the runner has the directory itself (its image ships Ubuntu's apache2, without the
# -dev build/ dir: mod_fcgid still found no rules.mk, R86), the overlay's entries go into it.
for d in "$OVERLAY"/usr/share/build-*/ "$OVERLAY"/usr/share/apache2/ "$OVERLAY"/usr/share/et/ "$OVERLAY"/usr/share/ss/; do
  [ -d "$d" ] || continue; n=${d#"$OVERLAY"/usr/}; n=${n%/}
  if [ ! -e "/usr/$n" ]; then sudo -n ln -s "$OVERLAY/usr/$n" "/usr/$n" 2>/dev/null && echo "farm: /usr/$n -> overlay" >> "$log"
  else for c in "$d"*; do [ -e "$c" ] || continue; m=$n/${c##*/}
    [ -e "/usr/$m" ] || { sudo -n ln -s "$c" "/usr/$m" 2>/dev/null && echo "farm: /usr/$m -> overlay" >> "$log"; }; done; fi
done
# Alpine's system groups, which recipes name in install -g (apache2: "install: invalid group
# 'wheel'" stopped its package() before the MPMs and conf, R85/R86).
for g in wheel abuild adm dialout audio video netdev; do
  getent group "$g" >/dev/null || sudo -n groupadd -r "$g" 2>/dev/null || true
done
# Deps' headers at their Alpine path, where the host has none: configures that test the file
# with the shell, not the compiler -- ngx_brotli's /usr/include/brotli/encode.h, nsd's
# --with-libevent=/usr event.h, apxs -q INCLUDEDIR's /usr/include/apache2 (R85). wali-cc never
# reads /usr/include (-nostdlibinc; -I/usr/include/<dir> maps to the overlay), so only these
# shell tests and host-compiler builds see them, and only names the host lacks.
for h in "$OVERLAY"/usr/include/*; do
  n=${h##*/}; [ -e "/usr/include/$n" ] || [ -L "/usr/include/$n" ] || sudo -n ln -s "$h" "/usr/include/$n" 2>/dev/null || true
done
# A dep's *-config script where recipes name it by its Alpine path: --with-apr=/usr is
# /usr/bin/apr-1-config (apr-util, apache2 and its modules: "the --with-apr parameter is
# incorrect"). A wrapper, not a symlink: apr-1-config finds its tree from its own path ($0),
# so it must run from the overlay. Only shell scripts, and only where the host has none.
for c in "$OVERLAY"/usr/bin/*-config "$OVERLAY"/usr/bin/apxs; do   # apxs: mod_wsgi "apxs is required"
  [ -f "$c" ] && head -c2 "$c" | grep -q '#!' || continue; n=$(basename "$c")
  if [ ! -e "/usr/bin/$n" ]; then
    printf '#!/bin/sh\nexec "%s" "$@"\n' "$c" | sudo -n tee "/usr/bin/$n" >/dev/null 2>&1 && sudo -n chmod 755 "/usr/bin/$n" 2>/dev/null
    echo "farm: /usr/bin/$n -> overlay" >> "$log"
  fi
done
# A static library's CMake targets name its deps' imported targets ($<LINK_ONLY:libjpeg-turbo::jpeg>)
# that its *-config.cmake never imports (libtiff's: "TODO: import dependencies" unless shared), so
# every find_package(TIFF) stopped: "the target was not found" (poppler, farm-2026-12-15-239). The
# deps' archives are linked anyway (WALI_OVERLAY_LIBS): such a target is named only if it exists.
find "$OVERLAY/usr/lib/cmake" "$OVERLAY/usr/share/cmake" -name '*.cmake' -type f 2>/dev/null |
  xargs -r grep -lE 'LINK_ONLY:[A-Za-z0-9_.+-]+::' |
  xargs -r sed -i -E 's/\$<LINK_ONLY:([A-Za-z0-9_.+-]+::[A-Za-z0-9_.+-]+)>/$<LINK_ONLY:$<TARGET_NAME_IF_EXISTS:\1>>/g'
cat > "$bdir/.farm-build.sh" <<'EOS'
set +u
# (Lua modules: 5.4's headers before /usr/include, which holds lua5.1's lua.h.)
export WALI_EXTRA_CFLAGS="${LUAMOD:+-I$OVERLAY/usr/include/lua5.4 }${PERLXS:+-fwrapv -fno-strict-aliasing}${ABIFLAGS:+ $ABIFLAGS}" WALI_LATE_CFLAGS="-I$OVERLAY/usr/include" WALI_EXTRA_LDFLAGS="-L$OVERLAY/usr/lib -L$OVERLAY/lib" WALI_OVERLAY="$OVERLAY"
# Deps' *-config scripts (gpgrt-config, pcre2-config, xml2-config...) are shell scripts the
# recipes look up on PATH -- last, so host tools still win over the overlay's wasm binaries.
# (No CMAKE_PREFIX_PATH: cmake searches PREFIX/bin for programs and took the overlay's wasm ninja.)
export PATH="$PATH:$OVERLAY/usr/bin"
# walios links statically (wali.cmake: BUILD_SHARED_LIBS OFF). A recipe that also turns static
# libraries off (-DBUILD_STATIC_LIBS=OFF, qpdf) left cmake neither: "At least one of static or
# shared libraries must be built" (farm-2026-12-15-239). And one that asks for shared libraries
# (-DBUILD_SHARED_LIBS=ON: brotli configures twice, static then shared) linked its own programs
# against them -- wasm-ld "attempted static link of dynamic object" -- and its install failed, so
# brotli's overlay had no library or header and mupdf found no brotli/encode.h. Static, always.
cmake() {
  local a=() x
  for x in "$@"; do case "$x" in
    -DBUILD_STATIC_LIBS=OFF|-DBUILD_STATIC_LIBS:BOOL=OFF) a+=(-DBUILD_STATIC_LIBS=ON);;
    -DBUILD_SHARED_LIBS=ON|-DBUILD_SHARED_LIBS:BOOL=ON) a+=(-DBUILD_SHARED_LIBS=OFF);;
    *) a+=("$x");; esac; done
  command cmake "${a[@]}"
}
# -O2 in CFLAGS, as abuild.conf's: a recipe that changes the level sees it (libgcrypt -> -O0).
export CFLAGS="-O2" CXXFLAGS="-O2" LDFLAGS="" CPPFLAGS="" CONFIG_SITE="$HERE/config.site" FARM_CI_DIR="$HERE"
# LIBDIR, not PATH: the build host's own .pc files (the runner's libyaml, zlib...) must not
# be found, or a recipe enables a feature whose wasm library does not exist.
export PKG_CONFIG_LIBDIR="$OVERLAY/usr/lib/pkgconfig:$OVERLAY/usr/share/pkgconfig:$OVERLAY/lib/pkgconfig:$WALI_SYSROOT/lib/pkgconfig" PKG_CONFIG_PATH="" PKG_CONFIG_SYSROOT_DIR="$OVERLAY"
# The deps' libdir is /usr/lib, a "system" dir pkg-config leaves out of --libs (-L/usr/lib) -- but
# under the sysroot it is the overlay's: keep it (skarnet's configures build make's vpath from
# --libs-only-L: "Unable to link against skalibs"; utmps, execline, s6-*).
export PKG_CONFIG_ALLOW_SYSTEM_LIBS=1
# Alpine's libtool macros (/usr/local, farm-wave.yml) before Ubuntu's older ones in /usr/share/aclocal
# -- which stays on the path: Alpine's automake (also /usr/local) has /usr/local/share/aclocal as its
# own system dir, and the third-party macros (pkg.m4, gettext's, autoconf-archive) are Ubuntu's.
[ -d /usr/local/share/aclocal ] && export ACLOCAL_PATH="/usr/local/share/aclocal:/usr/share/aclocal${ACLOCAL_PATH:+:$ACLOCAL_PATH}"
export CARCH=wasm32 CLIBC=musl CBUILD=x86_64-pc-linux-gnu CHOST=wasm32-unknown-linux-musl CTARGET=wasm32-unknown-linux-musl
export CTARGET_ARCH=wasm32 CBUILD_ARCH=x86_64 cross_compiling=${FARM_CROSS:-yes} JOBS=$(nproc) MAKEFLAGS="-j$(nproc)${PERLXS_MAKE:+ -- $PERLXS_MAKE}"
# A Go recipe (GOPKG, from build-one.sh): the go-walios toolchain (toolchain.sh's
# $TC/goroot) with GOOS=linux GOARCH=wasm through the recipe's own build(). CGO off:
# no wasm C toolchain wiring for Go yet. GOTOOLCHAIN=local: never fetch another Go.
[ -n "${GOPKG:-}" ] && export GOROOT="$TC/goroot" PATH="$GOROOT/bin:$PATH" \
  GOOS=linux GOARCH=wasm CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=-buildvcs=false \
  GOCACHE="$BDIR/gocache" GOMODCACHE="$BDIR/gomodcache" GOPATH="$BDIR/gopath"
# A Rust recipe (RUSTPKG): the farm's nightly (toolchain.sh's $TC/rust) cross-builds for
# wasm32-wali-linux-musl, building std itself (tier 3: no prebuilt std), linked by
# wali-rust-cc against WALI's own sysroot. Outputs land in target/wasm32-wali-linux-musl/.
# Build scripts and proc macros run on the runner: their link and host C compiles use the
# real gcc, not the farm's cc (the wasm wrapper on PATH).
# rustix has no raw-Linux backend for wasm32: --cfg rustix_use_libc takes its libc one (fd).
# Release builds ship without debug info or symbols (ripgrep's profile keeps debug=1: 25.8 MB, 21 of it DWARF).
# CTARGET is the Rust triple here: Alpine's prepare() runs `cargo fetch --target=$CTARGET`.
[ -n "${RUSTPKG:-}" ] && export RUSTUP_HOME="$TC/rust/rustup" CARGO_HOME="$BDIR/cargo-home" \
  PATH="$TC/rust/cargo/bin:$TC/rust/shim:$PATH" CTARGET=wasm32-wali-linux-musl \
  CARGO_BUILD_TARGET=wasm32-wali-linux-musl CARGO_UNSTABLE_BUILD_STD=std,panic_abort \
  CARGO_TARGET_WASM32_WALI_LINUX_MUSL_LINKER="$TC/bin/wali-rust-cc" \
  CARGO_TARGET_WASM32_WALI_LINUX_MUSL_RUSTFLAGS="-Z unstable-options -C linker-flavor=wasm-lld-cc -C target-feature=+atomics,+bulk-memory,+mutable-globals -C panic=abort --cfg rustix_use_libc" \
  CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=/usr/bin/gcc CC_x86_64_unknown_linux_gnu=/usr/bin/gcc \
  CXX_x86_64_unknown_linux_gnu=/usr/bin/g++ AR_x86_64_unknown_linux_gnu=/usr/bin/ar HOST_CC=/usr/bin/gcc HOST_CXX=/usr/bin/g++ \
  CARGO_TERM_COLOR=never CARGO_NET_RETRY=10 CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=symbols
export CC_FOR_BUILD=/usr/bin/gcc CXX_FOR_BUILD=/usr/bin/g++ BUILD_CC=/usr/bin/gcc BUILD_CXX=/usr/bin/g++ HOSTCC=/usr/bin/gcc HOSTCXX=/usr/bin/g++
# Shell variables, not environment, as in abuild: tools read some of these names themselves
# (gtkdocize takes $srcdir as the source tree: "neither configure.ac nor configure.in exist",
# gnutls in R46).
srcdir="$BDIR" builddir="$SRC" pkgdir="$PKGDIR" subpkgdir="$BDIR/subpkg" startdir="$BDIR"
msg() { echo ">>> $*"; }; msg2() { echo "  > $*"; }; warning() { echo "WARNING: $*"; }; warning2() { warning "$@"; }
error() { echo "ERROR: $*"; }; die() { error "$@"; exit 1; }
update_config_sub() { find "${1:-.}" -name config.sub -exec chmod u+w {} \; -exec cp /usr/share/misc/config.sub {} \; ; }
update_config_guess() { find "${1:-.}" -name config.guess -exec chmod u+w {} \; -exec cp /usr/share/misc/config.guess {} \; ; }
want_check() { return 1; }; amove() { :; }; default_check() { :; }; default_doc() { :; }; default_dev() { :; }; default_libs() { :; }
default_prepare() { cd "$builddir"; for p in $source; do case "${p%%::*}" in
    *.patch) [ -f "$srcdir/${p%%::*}" ] && { msg "applying $p"; patch -p1 <"$srcdir/${p%%::*}" || return 1; };; esac; done; }
cd "$BDIR"
source ./APKBUILD
: "${builddir:=$SRC}"
# build/workarounds/pkg/<pkg>/recipe.sh: walios' own build()/package() for a recipe that cannot cross-build
# as written (cmake: bootstrap runs the cmake it just compiled).
[ -f "$HERE/../workarounds/pkg/$pkgname/recipe.sh" ] && { echo "farm: recipe override pkg/$pkgname/recipe.sh"; . "$HERE/../workarounds/pkg/$pkgname/recipe.sh"; }
# abuild runs prepare() in $builddir too (nspr's "mkdir build inst" there, then build()'s
# cd "$builddir"/build: "No such file or directory" when prepare ran in $srcdir)
( cd "$builddir" 2>/dev/null; if type prepare >/dev/null 2>&1; then prepare; else default_prepare; fi )
cd "$builddir" 2>/dev/null || cd "$SRC"
# build/workarounds/patches/<pkg>/*.patch: walios' own changes to a package that keeps Alpine's recipe
for p in "$HERE/../workarounds/patches/$pkgname"/*.patch; do
  [ -f "$p" ] && { echo "farm: applying ${p##*/}"; patch -p1 < "$p" || exit 1; }; done
# Samba's waf (talloc, tdb, tevent, ldb) refuses --build != --host without its own cross options;
# the build host runs wasm (binfmt wali-run), so it configures as a native build and runs its
# test programs through that, as autoconf could not be trusted to (R43) but waf's few checks can.
[ -d "$builddir/buildtools/wafsamba" ] && export CBUILD="$CHOST"
( if type build >/dev/null 2>&1; then build; else make; fi )
cd "$builddir" 2>/dev/null || cd "$SRC"
( if type package >/dev/null 2>&1; then package; fi )
if [ -n "$LUASUB" ]; then for sp in $subpackages; do case "$sp" in
  lua5.4-*:*) ( subpkgname=${sp%%:*}; subpkgdir="$PKGDIR"; cd "$builddir" 2>/dev/null || cd "$SRC"; "${sp##*:}" );; esac; done; fi
EOS
# Link against this package's deps' archives only (plan.js deps.json + the wave job's
# per-package archive lists); without both, the wrapper falls back to every overlay archive.
if [ -n "${WALI_OVERLAY_IDX:-}" ] && [ -f "${APORTS_DIR:-}/deps.json" ]; then
  WALI_OVERLAY_LIBS=$(for d in $(node -e 'const j=require(process.argv[1]);console.log((j[process.argv[2]]||[]).join(" "))' "$APORTS_DIR/deps.json" "$pkg"); do
    [ -f "$WALI_OVERLAY_IDX/$d.list" ] && sed "s|^|$OVERLAY/|" "$WALI_OVERLAY_IDX/$d.list"; done | tr '\n' ' ')
  # Not an archive that defines main (flex's libfl, bison's liby): it is linked when asked for
  # (-lfl), and in the group it gave a program that has its own main libfl's, whose yylex is
  # then missing -- every link of bash failed so (R46), falling back to a link without ncurses.
  keep=""; for a in $WALI_OVERLAY_LIBS; do
    if "${NM:-llvm-nm}" -g --defined-only "$a" 2>/dev/null | grep -qE ' T (main|__main_argc_argv|__main_void)$'; then
      echo "farm: not in the deps' group (defines main): $a" >> "$log"; else keep="$keep$a "; fi
  done; WALI_OVERLAY_LIBS=$keep
  export WALI_OVERLAY_LIBS
  echo "farm: linking against deps' archives: $WALI_OVERLAY_LIBS" >> "$log"
fi
[ -n "${FARM_CROSS:-}" ] && ioprobe "deps linked"
# WALI ABI (32-bit pointers, 64-bit long) flags for this package, from abi-flags.txt; the
# ILP32 ABI needs none.
ABIFLAGS=""
[ "${WALI_ABI:-ilp32}" = wali ] && ABIFLAGS=$(awk -v p="$pkg" '$1 == p { $1 = ""; print substr($0, 2) }' "$HERE/../workarounds/abi-flags.txt")
[ -n "$ABIFLAGS" ] && echo "farm: ABI flags: $ABIFLAGS" >> "$log"
# Real fork (build/workarounds/asyncify-fork.txt): the define rides in ABIFLAGS into every compile.
ASYNCFORK=""
if grep -qx "$pkg" "$HERE/../workarounds/asyncify-fork.txt" 2>/dev/null; then
  ASYNCFORK=1; ABIFLAGS="${ABIFLAGS:+$ABIFLAGS }-D__WALI_ASYNCIFY_FORK"; echo "farm: real fork() (asyncify)" >> "$log"
fi
_t0=$(date +%s)
# stdin is /dev/null and the perl/test knobs say "no questions": a Makefile.PL prompt used to
# hang a job until its timeout.
ABIFLAGS="$ABIFLAGS" LUAMOD="$LUAMOD" LUASUB="$LUASUB" PERLXS="$PERLXS" PERLXS_MAKE="$PERLXS_MAKE" OVERLAY="$OVERLAY" HERE="$HERE" BDIR="$bdir" SRC="$SRC" PKGDIR="$pkgdir" GOPKG="$GOPKG" RUSTPKG="$RUSTPKG" TC="$TC"   PERL_MM_USE_DEFAULT=1 AUTOMATED_TESTING=1 NONINTERACTIVE_TESTING=1 DEBIAN_FRONTEND=noninteractive   fakeroot -- bash "$bdir/.farm-build.sh" >>"$log" 2>&1 </dev/null
BUILD_SECS=$(( $(date +%s) - _t0 ))
# A Makefile that asks pkg-config where Lua modules go (lua5.4.pc's INSTALL_LMOD) gets the
# overlay's path, so DESTDIR held $OVERLAY/usr/... (lua-curl, R85): those files belong at /usr.
if [ -d "$pkgdir$OVERLAY" ]; then
  cp -a "$pkgdir$OVERLAY/." "$pkgdir/" && rm -rf "${pkgdir:?}${OVERLAY:?}" && echo "farm: install under the overlay path moved to /" >> "$log"
  d="$pkgdir${OVERLAY%/*}"; while [ "$d" != "$pkgdir" ] && rmdir "$d" 2>/dev/null; do d="${d%/*}"; done
fi

# A recipe whose package() deletes the static archives (leptonica: rm "$pkgdir"/usr/lib/*.a, as
# Alpine ships the .so) left walios -- static only -- a .pc naming -lfoo and no libfoo.a: every
# dependent failed "unable to find library -lleptonica" (tesseract-ocr, farm-2026-12-15-239).
# The archive is taken back from the build tree.
for pc in $(find "$pkgdir" -path '*/pkgconfig/*.pc' -type f 2>/dev/null); do
  for l in $(sed -n 's/^Libs:\(.*\)/\1/p' "$pc" | tr ' ' '\n' | sed -n 's/^-l//p'); do
    [ -n "$(find "$pkgdir" \( -name "lib$l.a" -o -name "lib$l.so*" \) 2>/dev/null | head -1)" ] && continue
    a=$(find "$bdir" -path "$pkgdir" -prune -o -name "lib$l.a" -type f -print 2>/dev/null | head -1)
    [ -n "$a" ] || continue
    install -Dm644 "$a" "$pkgdir/usr/lib/lib$l.a" && echo "farm: lib$l.a taken from the build tree (package() removed it)" >> "$log"
    # Its .la went too, so the record of its deps (below) comes from the .pc's Libs.private
    # (tesseract-ocr: libleptonica.a's undefined jpeg_*).
    $AR t "$pkgdir/usr/lib/lib$l.a" 2>/dev/null | grep -qx __wali_needed && continue
    rec=$(mktemp -d); sed -n 's/^Libs.private:\(.*\)/\1/p' "$pc" | tr ' ' '\n' | grep '^-l' |
      grep -vxE -- '-l(c|m|dl|pthread|rt|util|xnet|resolv|crypt)' > "$rec/__wali_needed"
    [ -s "$rec/__wali_needed" ] && (cd "$rec" && $AR q "$pkgdir/usr/lib/lib$l.a" __wali_needed) && echo "farm: lib$l.a records $(tr '\n' ' ' < "$rec/__wali_needed")" >> "$log"
    rm -rf "$rec"
  done
done
# Only wasm archives may reach the overlay: every later link pulls all overlay archives into
# one group, and a native one (a recipe that built a helper library with the host gcc) made
# wasm-ld fail every link -- configure's "C compiler cannot create executables".
for a in $(find "$pkgdir" -name '*.a' 2>/dev/null); do
  m=$($AR t "$a" 2>/dev/null | grep -v '^/' | head -1)
  { [ -n "$m" ] && [ "$($AR p "$a" "$m" 2>/dev/null | head -c4 | od -An -tx1 | tr -d ' \n')" = "0061736d" ]; } || { echo "farm: dropping non-wasm archive $a" >> "$log"; rm -f "$a"; }
done
# A recipe that installs only lib*.so* (our -shared output is an ar archive under that name)
# leaves dependents' -lfoo unresolved: wasm-ld's -l searches lib*.a only. Add the .a beside it.
for f in $(find "$pkgdir" -name 'lib*.so*' \( -type f -o -type l \) 2>/dev/null); do
  a="${f%%.so*}.a"
  [ -e "$a" ] || { [ "$(head -c7 "$f" 2>/dev/null)" = '!<arch>' ] && cp -L "$f" "$a"; }
done
# CMake package files that name absolute /usr/... paths (libjpeg-turbo's targets: "/usr/lib/
# libjpeg.so.8.3.2") point dependents at the build host's /usr, not the overlay (tiff, R53:
# "references the file ... but this file does not exist"): relative to the file itself instead.
find "$pkgdir" -path '*/cmake/*' -name '*.cmake' -type f 2>/dev/null | while read -r c; do
  grep -q '"/usr/' "$c" || continue
  rel=$(dirname "${c#"$pkgdir"/}" | sed 's|[^/][^/]*|..|g')
  sed -i -e "s|\"/usr/|\"\${CMAKE_CURRENT_LIST_DIR}/$rel/usr/|g" -e "s|;/usr/|;\${CMAKE_CURRENT_LIST_DIR}/$rel/usr/|g" "$c"
done
# Under --disable-shared libtool makes lib.a with plain ar (never wali-cc -shared), so the archive
# has no __wali_needed record (toolchain.sh) -- its deps live only in the .la's dependency_libs:
# libpcre2-posix.a needs libpcre2-8, libgensioosh.a -lsctp (patchutils, ser2net: undefined
# pcre2_compile_8 / sctp_bindx). Copy them in as the record, by name (-lfoo), before the .la goes.
for la in $(find "$pkgdir" -name 'lib*.la' 2>/dev/null); do
  a="${la%.la}.a"; [ -f "$a" ] || continue
  $AR t "$a" 2>/dev/null | grep -qx __wali_needed && continue
  dl=$(sed -n "s/^dependency_libs='\(.*\)'.*/\1/p" "$la")
  rec=$(mktemp -d); : > "$rec/__wali_needed"
  for d in $dl; do case "$d" in
    -lc|-lm|-ldl|-lpthread|-lrt|-lutil|-lxnet|-lresolv|-lcrypt) ;;
    -l*) echo "$d" >> "$rec/__wali_needed";;
    *.la) n=$(basename "$d" .la); echo "-l${n#lib}" >> "$rec/__wali_needed";;
    /*.a) echo "$d" >> "$rec/__wali_needed";;
  esac; done
  [ -s "$rec/__wali_needed" ] && (cd "$rec" && $AR q "$(cd "$(dirname "$a")" && pwd)/$(basename "$a")" __wali_needed) && echo "farm: $(basename "$a") records $(tr '\n' ' ' < "$rec/__wali_needed")" >> "$log"
  rm -rf "$rec"
done
# libtool .la files name /usr/lib/... paths, which then break every dependent's libtool link
# ("'/usr/lib/libXdmcp.la' is not a valid libtool archive"); Alpine deletes them too.
find "$pkgdir" -name '*.la' -delete 2>/dev/null
# Perl modules installed by the runner's (Debian's) perl land in its arch dirs; walios perl
# reads Alpine's (PERL5LIB in kernel/walios-backend.js), so they move there.
for d in "$pkgdir"/usr/lib/x86_64-linux-gnu/perl5/5.* "$pkgdir"/usr/lib/x86_64-linux-gnu/perl/5.* "$pkgdir"/usr/local/lib/x86_64-linux-gnu/perl/5.*; do
  [ -d "$d" ] || continue
  mkdir -p "$pkgdir/usr/lib/perl5/vendor_perl" && cp -a "$d/." "$pkgdir/usr/lib/perl5/vendor_perl/" && rm -rf "$d"
done
rmdir -p "$pkgdir/usr/lib/x86_64-linux-gnu/perl5" "$pkgdir/usr/lib/x86_64-linux-gnu/perl" 2>/dev/null
# Some recipes install libraries under /lib (zlib, ncurses' terminfo libs), not /usr/lib.
ovdirs=$(cd "$pkgdir" && ls -d usr lib 2>/dev/null)
# Wherever the build host's Python installed it: Debian's is usr/local/lib/python3.X/
# dist-packages, a venv's is under the venv path, Alpine's is usr/lib/python3.X/site-packages.
pyd=$(cd "$pkgdir" && find . -type d \( -name site-packages -o -name dist-packages \) 2>/dev/null | head -1 | sed 's|^\./||')
# A Python package reaches later waves too, at Alpine's path: a package built against numpy
# takes walios numpy's C headers from there (the runner's Python prefix is no overlay dir,
# so pandas compiled against x86-64 numpy's, where npy_int64 is a long -- 4 bytes here).
pyov=; [ -n "$pyd" ] && [ -n "$PYPKG" ] && case "$pyd" in usr/*) ;; *) pyov=$pyd;; esac
# GObject programs (build/workarounds/fpcast-all.txt): EVERY installed program gets fpcast-emu, not only a
# main exe whose --version trapped. GObject calls class_init/instance_init and GList/GCompare
# callbacks through casts to another signature; a wasm call_indirect traps on them, but usually
# only once the program does real work (gio monitor trapped in g_list_insert_sorted, --version
# ran fine). max-func-params 32: GTK has a 17-parameter function. Before asyncify (gtk3-hello's order).
# -g keeps the name section (wasm-opt drops it otherwise): traps in these GUI programs name functions.
if grep -qx "$pkg" "$HERE/../workarounds/fpcast-all.txt" 2>/dev/null; then
  for f in $(find "$pkgdir/usr/bin" "$pkgdir/bin" "$pkgdir/usr/sbin" "$pkgdir/sbin" "$pkgdir/usr/lib" "$pkgdir/usr/libexec" -type f 2>/dev/null); do
    [ "$(head -c4 "$f" 2>/dev/null | od -An -tx1 | tr -d ' \n')" = "0061736d" ] || continue
    node -e "const m=new WebAssembly.Module(require('fs').readFileSync(process.argv[1]));process.exit(WebAssembly.Module.exports(m).some(e=>e.name==='_start')?0:1)" "$f" 2>/dev/null || continue
    "${TC:?}/binaryen/bin/wasm-opt" --fpcast-emu --pass-arg=max-func-params@32 -O2 -g "$f" -o "$f.fpc" >> "$log" 2>&1 \
      && mv "$f.fpc" "$f" && echo "farm: fpcast-emu ${f#$pkgdir/}" >> "$log" || { rm -f "$f.fpc"; echo "farm: fpcast-emu FAILED ${f#$pkgdir/}" >> "$log"; }
  done
fi
# Real fork: EVERY program the package installs is asyncified, not just the one the index
# names -- openssh's ssh-agent daemonizes and sshd-session forks its session child, while
# the index's program is scp. (A wasm program = magic bytes + a _start export.)
ASYNCDONE=""
if [ -n "$ASYNCFORK" ]; then
  for f in $(find "$pkgdir/usr/bin" "$pkgdir/bin" "$pkgdir/usr/sbin" "$pkgdir/sbin" "$pkgdir/usr/lib" "$pkgdir/usr/libexec" -type f 2>/dev/null); do
    [ "$(head -c4 "$f" 2>/dev/null | od -An -tx1 | tr -d ' \n')" = "0061736d" ] || continue
    node -e "const m=new WebAssembly.Module(require('fs').readFileSync(process.argv[1]));process.exit(WebAssembly.Module.exports(m).some(e=>e.name==='_start')?0:1)" "$f" 2>/dev/null || continue
    "${TC:?}/binaryen/bin/wasm-opt" --asyncify --pass-arg=asyncify-imports@wali.SYS_fork -O2 "$f" -o "$f.async" >> "$log" 2>&1 \
      && mv "$f.async" "$f" && echo "farm: asyncified ${f#$pkgdir/}" >> "$log" || { rm -f "$f.async"; echo "farm: asyncify FAILED ${f#$pkgdir/}" >> "$log"; }
  done
  ASYNCDONE=1
fi
[ -n "$ovdirs$pyov" ] && tar czf "$OUT/$pkg.overlay.tar.gz" -C "$pkgdir" ${pyov:+--transform "s|^$pyov|usr/lib/python3/site-packages|"} $ovdirs $pyov
# Scripts the build host's pip/setuptools installed start with ITS interpreter
# (#!/opt/hostedtoolcache/Python/3.14.9/x64/bin/python3.14): Alpine's say /usr/bin/python3.
fix_shebangs() {
  for f in $(cd "$pkgdir" && find usr/bin bin usr/sbin sbin -type f 2>/dev/null); do
    head -c2 "$pkgdir/$f" 2>/dev/null | grep -q '#!' || continue
    sed -i -E '1s|^#![^ ]*/python[0-9.]*( .*)?$|#!/usr/bin/python3\1|' "$pkgdir/$f"
  done
}
# noarch_files <reason>: the whole of what package() installed, docs aside, as a mod.
noarch_files() {
  local top; top=$(cd "$pkgdir" && find . -mindepth 1 -maxdepth 1 | sed 's|^\./||' | sort)
  [ -n "$top" ] || return 0
  (cd "$pkgdir" && find $top -type f ! -path 'usr/share/man/*' ! -path 'usr/share/doc/*' ! -path 'usr/share/info/*' | grep -q .) || return 0
  fix_shebangs
  tar czf "$OUT/$pkg.mod.tar.gz" -C "$pkgdir" --exclude=usr/share/man --exclude=usr/share/doc --exclude=usr/share/info --exclude=__pycache__ $top
  emit pass "$1" mod "$(cd "$pkgdir" && find usr/bin bin usr/sbin sbin -maxdepth 1 -type f 2>/dev/null | head -3 | tr '\n' ' ')"
}
# A pure-Perl or pure-Lua module (noarch, installs into Alpine's module paths) is a package in
# its own right on walios: those files, as a tarball `apk add` mounts at /.
# Python: site-packages built with the runner's Python goes to walios Python's /site-packages
# (on its PYTHONPATH), C extensions included when every one is a wasm side module.
if [ -n "$pyd" ] && { [ -n "$PYPKG" ] || [ -n "$NOARCH" ]; }; then   # not a C library's bindings
  for so in $(cd "$pkgdir/$pyd" && find . -name '*.so' -o -name '*.pyd'); do
    if ! e=$(node -e "process.exit(WebAssembly.Module.customSections(new WebAssembly.Module(require('fs').readFileSync(process.argv[1])),'dylink.0').length?0:1)" "$pkgdir/$pyd/$so" 2>&1); then
      echo "farm: $so ($(stat -c %s "$pkgdir/$pyd/$so") bytes): ${e:0:600}" >> "${log:-/dev/stderr}"
      emit fail "python-c-extension:$(basename "$so") is not a wasm side module"
    fi
  done
  if (cd "$pkgdir/$pyd" && find . -name '*.py' | grep -q .); then
    # (no __pycache__: compiled for the build host's Python, not walios'), with the package's
    # commands (meson, scons, cython... are Python programs as much as modules)
    fix_shebangs
    bins=$(cd "$pkgdir" && ls -d usr/bin bin usr/sbin sbin 2>/dev/null)
    tar czf "$OUT/$pkg.mod.tar.gz" -C "$pkgdir" --exclude=__pycache__ --transform "s|^$pyd|site-packages|" "$pyd" $bins; emit pass module mod
  fi
fi
if [ -n "$LUAMOD" ]; then
  # Only real side modules (a dylink.0 section) count: lua.wasm cannot load anything else.
  sm=$(cd "$pkgdir" && find usr/lib/lua/5.4 -name '*.so' 2>/dev/null | while read -r f; do
    node -e "process.exit(WebAssembly.Module.customSections(new WebAssembly.Module(require('fs').readFileSync(process.argv[1])),'dylink.0').length?0:1)" "$f" 2>/dev/null && echo "$f"; done)
  if [ -n "$sm" ]; then
    tar czf "$OUT/$pkg.mod.tar.gz" -C "$pkgdir" $(cd "$pkgdir" && ls -d usr/lib/lua/5.4 usr/share/lua/5.4 usr/share/lua/common 2>/dev/null); emit pass module mod
  fi
  emit fail "lua-no-module:$(why)"
fi
if [ -n "$PERLXS" ]; then
  # auto/**/*.so side modules + the .pm files that bootstrap them, under walios' vendor dirs.
  sm=$(cd "$pkgdir" && find usr/lib/perl5 -name '*.so' 2>/dev/null | while read -r f; do
    node -e "process.exit(WebAssembly.Module.customSections(new WebAssembly.Module(require('fs').readFileSync(process.argv[1])),'dylink.0').length?0:1)" "$f" 2>/dev/null && echo "$f"; done)
  # (an arch=all recipe with no .xs at all is pure Perl after all)
  if [ -n "$sm" ] || { ! find "$SRC" -name '*.xs' | grep -q . && (cd "$pkgdir" && find usr -name '*.pm' 2>/dev/null) | grep -q .; }; then
    tar czf "$OUT/$pkg.mod.tar.gz" -C "$pkgdir" $(cd "$pkgdir" && ls -d usr/lib/perl5 usr/share/perl5 2>/dev/null); emit pass module mod
  fi
  emit fail "perl-no-xs-module:$(why)"
fi
[ -n "$PYPKG" ] && emit fail "python-no-output:$(why)"
if [ -n "$NOARCH" ]; then
  mdirs=$(cd "$pkgdir" && ls -d usr/share/perl5 usr/lib/perl5 usr/share/lua 2>/dev/null)
  if [ -n "$mdirs" ] && (cd "$pkgdir" && find $mdirs -type f \( -name '*.pm' -o -name '*.pl' -o -name '*.lua' \)) | grep -q .; then
    tar czf "$OUT/$pkg.mod.tar.gz" -C "$pkgdir" $mdirs; emit pass module mod
  fi
  # Anything else architecture-independent (scripts, data, fonts, web apps) is the same files on
  # walios as on any Linux: what package() installed, as a tarball `apk add` mounts at /. The
  # docs stay out (Alpine splits them into -doc subpackages).
  noarch_files files
  emit skip noarch-empty
fi

# The package's program: what it INSTALLS -- usr/bin/<pkg> first, then its other bin dirs.
# A wasm left in the source tree (an example, a test helper) is not the package.
is_exe() { [ "$(head -c4 "$1" 2>/dev/null | od -An -tx1 | tr -d ' \n')" = "0061736d" ] &&
  node -e "const m=new WebAssembly.Module(require('fs').readFileSync(process.argv[1]));process.exit(WebAssembly.Module.exports(m).some(e=>e.name==='_start')?0:1)" "$1" 2>/dev/null; }
# A package is also published whole, as kind 'pkg' -- <pkg>.pkg.tar.gz, which `apk add` mounts at /,
# its programs listed in "bins" -- when one program is not all of it:
#  - it installs helpers it runs itself (anything in usr/libexec or libexec): git runs
#    git-remote-https for an https URL and its scripted commands (git-submodule...) from
#    libexec/git-core; as one program, `git clone https://` and `git submodule` failed;
#  - it installs more than one program (poppler: pdftotext, pdftoppm, pdfinfo...; as one program,
#    only pdfattach was published, farm-2026-12-15-241);
#  - or build/workarounds/pkg/<pkg>/ adds files to it or leaves some out (README there).
PKGDEF="$HERE/../workarounds/pkg/$pkg"; BINS=""
has_helpers() { (cd "$pkgdir" && find usr/libexec libexec -type f 2>/dev/null | grep -q .); }
many_programs() {
  local f n=0
  for f in $(find "$pkgdir/usr/bin" "$pkgdir/bin" "$pkgdir/usr/sbin" "$pkgdir/sbin" -maxdepth 1 -type f 2>/dev/null); do
    is_exe "$f" && n=$((n + 1)); [ $n -gt 1 ] && return 0
  done; return 1
}
# DWARF out of every published program, as abuild strips its ELF binaries: a RelWithDebInfo recipe
# (poppler) shipped 16-25 MB per program, 15 of them .debug_*. Only the .debug sections go --
# wali-strip stays a no-op, as llvm-strip also drops the wali.abi marker (toolchain.sh).
strip_debug() {
  "${OBJCOPY:-llvm-objcopy}" --wildcard --remove-section='.debug*' "$1" "$1.nodebug" 2>>"$log" &&
    mv -f "$1.nodebug" "$1" || rm -f "$1.nodebug"
}
make_pkg() {
  local st="$bdir/pkgstage" p f; rm -rf "$st"; mkdir -p "$st"
  cp -a "$pkgdir/." "$st/" && { [ ! -d "$PKGDEF/root" ] || cp -a "$PKGDEF/root/." "$st/"; } || return 1
  local ex=(--exclude=usr/include --exclude='*.a' --exclude='*.la' --exclude=usr/lib/pkgconfig
            --exclude=usr/share/doc --exclude=usr/share/info --exclude=__pycache__)
  if [ -f "$PKGDEF/exclude" ]; then
    while read -r p; do case "$p" in ''|'#'*) ;; *) ex+=("--exclude=$p");; esac; done < "$PKGDEF/exclude"
  fi
  for f in $(find "$st" -type f); do
    [ "$(head -c4 "$f" 2>/dev/null | od -An -tx1 | tr -d ' \n')" = "0061736d" ] && { chmod 755 "$f"; strip_debug "$f"; }
  done
  tar czf "$OUT/$pkg.pkg.tar.gz" -C "$st" --owner=0 --group=0 "${ex[@]}" $(cd "$st" && ls -A) || return 1
  BINS=$(tar tzf "$OUT/$pkg.pkg.tar.gz" | grep -E '^(usr/(local/)?)?s?bin/[^/]+$' | sed 's|.*/||' | sort -u | sed 's/.*/"&"/' | paste -sd, -)
  echo "farm: pkg $pkg.pkg.tar.gz: $(tar tzf "$OUT/$pkg.pkg.tar.gz" | grep -vc '/$') files, programs $BINS" >> "$log"
  rm -rf "$st"; [ -n "$BINS" ]
}
exe=""
for f in "$pkgdir/usr/bin/$pkg" "$pkgdir/bin/$pkg" "$pkgdir/usr/sbin/$pkg" "$pkgdir/sbin/$pkg" \
         $(find "$pkgdir/usr/bin" "$pkgdir/bin" "$pkgdir/usr/sbin" "$pkgdir/sbin" -type f 2>/dev/null | sort); do
  [ -f "$f" ] && is_exe "$f" && { exe="$f"; break; }
done
if [ -n "$exe" ]; then
  cp "$exe" "$OUT/$pkg.wasm"; strip_debug "$OUT/$pkg.wasm"
  if [ -n "$ASYNCFORK" ] && [ -z "$ASYNCDONE" ]; then   # (already done above when it came from pkgdir)
    "${TC:?}/binaryen/bin/wasm-opt" --asyncify --pass-arg=asyncify-imports@wali.SYS_fork -O2 \
      "$OUT/$pkg.wasm" -o "$OUT/$pkg.async.wasm" >> "$log" 2>&1 && mv "$OUT/$pkg.async.wasm" "$OUT/$pkg.wasm" \
      || { rm -f "$OUT/$pkg.wasm" "$OUT/$pkg.async.wasm"; emit fail asyncify-failed exe ""; }
  fi
  st=$(cd /tmp && WALI_HOST_STATS=1 timeout 60 $HOST "$OUT/$pkg.wasm" --version </dev/null 2>&1)
  printf '%s\n' "$st" | head -30 | sed "s/^/farm smoke: /" >> "$log"  # a trap's message, for the log (the index keeps only the reason)
  # C that calls through a function pointer cast to another type (rhash's option table) is
  # fine on every native ABI but a wasm call_indirect traps on it. binaryen's fpcast-emu
  # gives every table entry one uniform signature (Emscripten's EMULATE_FUNCTION_POINTER_CASTS).
  if printf '%s' "$st" | grep -q 'function signature mismatch'; then
    "${TC:?}/binaryen/bin/wasm-opt" --fpcast-emu --pass-arg=max-func-params@16 -O2 \
      "$OUT/$pkg.wasm" -o "$OUT/$pkg.fpc.wasm" >> "$log" 2>&1 && mv "$OUT/$pkg.fpc.wasm" "$OUT/$pkg.wasm" &&
      { echo "farm: function pointer casts emulated (fpcast-emu)" >> "$log"
        st=$(cd /tmp && WALI_HOST_STATS=1 timeout 60 $HOST "$OUT/$pkg.wasm" --version </dev/null 2>&1)
        printf '%s\n' "$st" | head -30 | sed "s/^/farm smoke (fpcast): /" >> "$log"; }
    rm -f "$OUT/$pkg.fpc.wasm"
  fi
  smoke="$(basename "$exe"): $(printf '%s\n' "$st" | grep -vE 'wali-host\]|ENOSYS|stub' | head -1)"
  if printf '%s' "$st" | grep -qE 'trap in pid|LinkError|CompileError|RuntimeError'; then rm -f "$OUT/$pkg.wasm"; emit fail smoke-trap exe "$smoke"
  elif printf '%s' "$st" | grep -qE 'exit=[0-9]+ procs'; then
    if [ -d "$PKGDEF" ] || has_helpers || many_programs; then
      make_pkg && emit pass ok pkg "$smoke"
      rm -f "$OUT/$pkg.pkg.tar.gz"; BINS=""; echo "farm: pkg $pkg FAILED to pack, published as exe" >> "$log"
    fi
    emit pass ok exe "$smoke"
  else rm -f "$OUT/$pkg.wasm"; emit fail smoke-crash exe "$smoke"; fi
fi
# A NON-EMPTY archive or shared object: a failed compile still leaves `ar` an empty libfoo.a
# (8 bytes, xxhash), which used to count as built and broke every dependent's configure.
if [ -f "$OUT/$pkg.overlay.tar.gz" ] && tar tzvf "$OUT/$pkg.overlay.tar.gz" | awk '$1 ~ /^-/ && $3 > 8 && $6 ~ /\.(a|so)$/' | grep -q .; then emit pass lib-built lib; fi
# A recipe with an arch list but nothing to compile (alpine-keys, firmware blobs, sound sets,
# pure-Lua lua-resty-*, shell-script tools): its installed files ARE the package, as for noarch.
# Only when the source has no C/C++/asm at all -- a compiled package that produced no program
# is a failure, not data.
if [ -z "$(find "$SRC" \( -name '*.c' -o -name '*.cc' -o -name '*.cpp' -o -name '*.cxx' -o -name '*.S' -o -name '*.s' -o -name '*.rs' -o -name '*.go' \) -print -quit 2>/dev/null)" ] &&
   ! (cd "$pkgdir" && find . -type f -exec sh -c 'head -c4 "$1" | od -An -tx1 | tr -d " \n" | grep -qE "^(7f454c46|0061736d)$"' _ {} \; -print 2>/dev/null | grep -q .); then
  noarch_files data-only
fi
emit fail "no-wasm-output:$(why)"
