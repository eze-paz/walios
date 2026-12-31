#!/bin/bash
# WALI cross toolchain for the build farm, from public parts only:
#   - upstream LLVM release binaries (clang, wasm-ld, llvm-ar...), the version walios uses
#   - the walios sysroot (wali-musl libc + openssl + compiler-rt builtins), release pkgs-*
#   - toolchain extras, release toolchain-*: libc++/libc++abi/libunwind for wasm32-wali and
#     the Linux UAPI headers (x86-64 asm layout: WALI is the x86-64 syscall ABI)
# Writes $TC/env.sh, cc/c++/ld wrappers, a meson cross file, a cmake toolchain file and the
# abuild helpers Alpine recipes call (abuild-meson). Idempotent; CI caches $TC.
#   toolchain.sh <dir> [pkgs-tag] [toolchain-tag]
# The default ABI is the walios ILP32 one (build/compiler/sysroot32: 32-bit long like every other
# 32-bit Linux, where WALI's wasm32 has a 64-bit one): its sysroot carries libc++ and openssl,
# and clang compiles for wasm32-unknown-linux-musl (long = 32) while still driving the link
# through the WALI target, which has a link step. WALI_ABI=wali builds for WALI's own.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)   # before any cd: the path may be relative
TC=$(realpath -m "${1:?usage: toolchain.sh <dir> [pkgs-tag] [toolchain-tag]}")
TAG=${2:-pkgs-2026-10-31}
XTAG=${3:-toolchain-2026-10-31}
# the ILP32 sysroot (build/compiler/sysroot32, built by the claude/sysroot32-quiet
# workflow): runtimes-ilp32-2026-11-03-9's, position-independent OpenSSL included, plus
#  - _start ends in exit(): stdio is flushed when main returns (piped output was lost)
#  - syscall() answers ENOSYS without printing "Invalid syscall var call" to stdout
#  - -D__WALI_ASYNCIFY_FORK gives musl's real fork() (build/workarounds/asyncify-fork.txt)
#  - pthread_getattr_np reports the main thread's real stack, the linker's shadow stack
#    [__stack_low, __stack_high) (toolchain-2026-12-01-sb, workflow sysroot32-stack on branch
#    stack-bounds): musl probed pages below the auxv, unrelated memory on wasm
S32TAG=${WALI_SYSROOT32_TAG:-toolchain-2026-12-01-sc}
ABI=${WALI_ABI:-ilp32}
TGT=--target=wasm32-unknown-linux-muslwali
[ "$ABI" = ilp32 ] && TGT="$TGT -Xclang -triple -Xclang wasm32-unknown-linux-musl -fno-pic"
REL=https://github.com/eze-paz/walios/releases/download
LLVM_VER=22.1.3
# the build machine's own LLVM/binaryen builds: GitHub's x86-64 runners, or the arm64 Linux VM on
# the Mac mini (self-hosted runner, label macmini)
case "$(uname -m)" in aarch64|arm64) HOSTARCH=arm64;; *) HOSTARCH=x64;; esac
if [ $HOSTARCH = arm64 ]; then P=LLVM-$LLVM_VER-Linux-ARM64; BN_ARCH=aarch64-linux; GO_ARCH=arm64
else P=LLVM-$LLVM_VER-Linux-X64; BN_ARCH=x86_64-linux; GO_ARCH=amd64; fi
mkdir -p "$TC/bin" && cd "$TC"
# Downloads go to a file with retries, then extract: a reset mid-stream (seen on a runner
# after the cache was evicted) used to kill the job.
# GitHub's release CDN can answer 504 for minutes (R41 lost a job to 6 tries in 30 s).
fetch() { curl -sSfL --retry 12 --retry-all-errors --retry-delay 20 -o "$2" "$1"; }
if [ ! -x $P/bin/clang ]; then
  fetch https://github.com/llvm/llvm-project/releases/download/llvmorg-$LLVM_VER/$P.tar.xz llvm.tar.xz
  tar xJf llvm.tar.xz --wildcards "$P/bin/clang" "$P/bin/clang-22" "$P/bin/clang++" "$P/bin/lld" "$P/bin/wasm-ld" \
      "$P/bin/llvm-ar" "$P/bin/llvm-ranlib" "$P/bin/llvm-nm" "$P/bin/llvm-strip" "$P/bin/llvm-objcopy" "$P/lib/clang/*"
  rm -f llvm.tar.xz
fi
# clang's resource dir carries the ARM intrinsic headers for every target; on wasm they only
# #error. Code that probes __has_include(<arm_neon.h>) then takes a NEON path (xxhash 0.8.3 does
# whenever __wasm_simd128__ is set, expecting Emscripten's SIMDe shim). A Linux x86 toolchain has
# no arm_*.h, so neither does this one.
rm -f $P/lib/clang/*/include/arm_*.h
# binaryen: wasm-opt --asyncify for the build/workarounds/asyncify-fork.txt programs (132 understands
# wasm exceptions, as build/os/busybox needs too).
BINARYEN_VER=132
if [ ! -x binaryen/bin/wasm-opt ]; then
  fetch https://github.com/WebAssembly/binaryen/releases/download/version_$BINARYEN_VER/binaryen-version_$BINARYEN_VER-$BN_ARCH.tar.gz bn.tgz
  mkdir -p binaryen && tar xzf bn.tgz -C binaryen --strip-components=1 && rm bn.tgz
fi
# Fortran: flang 23.1.4 with r-wasm's wasm32 patches and build/compiler/flang/fix-int64.sh (our build,
# release flang-compiler-N), its runtime (flang-rt, PIC) and the drivers in build/compiler/fortran
# (wali-gfortran = FC/F77/F90, wali-fclink + wali-fixsig), packed by build/compiler/fortran/build.sh
# (workflow flang-probe -> release fortran-toolchain-N). The compiler is an x86-64 Linux program:
# the arm64 runner has no Fortran.
FORTRAN_TAG=${WALI_FORTRAN_TAG:-fortran-toolchain-11}
# (none: no Fortran -- build/compiler/fortran/build.sh, which makes it)
if [ $HOSTARCH = x64 ] && [ "$FORTRAN_TAG" != none ] && [ ! -x flang/bin/flang ]; then
  fetch $REL/$FORTRAN_TAG/flang-walios.tar.gz fl.tgz
  rm -rf flang && mkdir flang && tar xzf fl.tgz -C flang --strip-components=1 && rm -f fl.tgz
  flang/bin/flang --version | head -1
fi
# Go for walios (build-one.sh's Go path, makedepends go): the newest go-walios release's
# GOROOT -- the patched toolchain's Linux tools (bin, pkg/tool/linux_amd64) and the
# linux/wasm std (pkg/linux_wasm) it built. Recipes' build() runs GOOS=linux GOARCH=wasm.
if [ ! -x goroot/bin/go ]; then
  # Newest go-walios tag from the repo's tags (git protocol): api.github.com is rate-limited
  # to 60/hr per IP and runner IPs are shared (R108's canary died here on a 403), and the
  # releases atom feed used before lists only the 10 newest releases -- other workflows'
  # releases pushed go-walios out of it, grep found nothing and pipefail ended this script
  # silently on every cache miss (2026-12-01). sort -uV: newest tag wins; no tag is a warning.
  GT=$(git ls-remote --tags --refs https://github.com/eze-paz/walios 'go-walios-*' 2>/dev/null |
       grep -o 'go-walios-[0-9]*$' | sort -uV | tail -1 | grep -o '[0-9]*$' || true)
  if [ -n "$GT" ]; then
    if fetch $REL/go-walios-$GT/go-walios-goroot-linux-$GO_ARCH.tar.gz goroot.tgz; then
      mkdir goroot && tar xzf goroot.tgz -C goroot && rm goroot.tgz
    else echo "WARNING: go-walios-$GT has no linux-$GO_ARCH goroot; Go packages will fail to build" >&2; fi
  else echo "WARNING: no go-walios release found; Go packages will fail to build" >&2; fi
fi
# Rust for walios (build-one.sh's Rust path, makedepends cargo/rust): a pinned nightly on the
# runner builds std itself (-Zbuild-std, hence rust-src) for rustc's own tier-3 target
# wasm32-wali-linux-musl. That target follows WALI's ABI -- 64-bit long, the Rust libc crate's
# "b64" layouts -- so Rust programs link against WALI's own sysroot (sysroot64/, the
# wali-sysroot of release $TAG), never the ILP32 one the C packages use; the kernel tells the
# two apart per process (the ILP32 ones carry the wali.abi marker).
RUST_NIGHTLY=${WALI_RUST_NIGHTLY:-nightly-2026-12-01}
if [ $HOSTARCH = x64 ] && [ ! -x rust/cargo/bin/cargo ]; then
  if fetch https://static.rust-lang.org/rustup/dist/x86_64-unknown-linux-gnu/rustup-init rustup-init; then
    chmod +x rustup-init
    RUSTUP_HOME=$TC/rust/rustup CARGO_HOME=$TC/rust/cargo ./rustup-init -y --no-modify-path --profile minimal \
      --default-toolchain $RUST_NIGHTLY -c rust-src ||
      echo "WARNING: rustup could not install $RUST_NIGHTLY; Rust packages will fail to build" >&2
    rm -f rustup-init
  else echo "WARNING: no rustup-init; Rust packages will fail to build" >&2; fi
fi
# std treats every wasm target as having no fd duplication (BorrowedFd::try_clone_to_owned =
# UNSUPPORTED_PLATFORM), but WALI is Linux: fcntl(F_DUPFD_CLOEXEC) works. Without it ripgrep
# cannot tell that stdin is a pipe and searches ./ instead of `echo hi | rg hi`. The build
# compiles std from this rust-src (-Zbuild-std), so the gate is lifted for target_os linux here.
for f in rust/rustup/toolchains/*/lib/rustlib/src/rust/library/std/src/os/fd/owned.rs; do
  [ -f "$f" ] && sed -i 's/all(target_family = "wasm", not(target_os = "emscripten"))/all(target_family = "wasm", not(any(target_os = "emscripten", target_os = "linux")))/g' "$f"
done
if [ ! -f sysroot64/lib/libc.a ]; then
  mkdir -p sysroot64 && fetch $REL/$TAG/wali-sysroot.tar.gz sr64.tgz && tar xzf sr64.tgz -C sysroot64 && rm sr64.tgz
fi
if [ ! -f sysroot/lib/libc.a ]; then
  mkdir -p sysroot
  if [ "$ABI" = ilp32 ]; then fetch $REL/$S32TAG/wali32-sysroot.tar.gz sr.tgz   # musl, libc++, openssl, builtins
  else fetch $REL/$TAG/wali-sysroot.tar.gz sr.tgz; fi
  tar xzf sr.tgz -C sysroot && rm sr.tgz
fi
if [ ! -f sysroot/lib/libc++.a ]; then
  fetch $REL/$XTAG/wali-libcxx.tar.gz x1.tgz && tar xzf x1.tgz -C sysroot && rm x1.tgz          # include/c++/v1, unwind headers, lib/*.a
fi
if [ ! -f sysroot/include/linux/version.h ]; then
  fetch $REL/$XTAG/wali-linux-headers.tar.gz x2.tgz && tar xzf x2.tgz -C sysroot && rm x2.tgz    # include/{linux,asm,asm-generic,...}
fi
# walios perl.wasm's C headers and Config (build/os/perl): what an XS module
# compiles against (build-one.sh points MakeMaker's PERL_INC here).
if [ ! -f perl-core/5.44.0/wasm32-linux/CORE/perl.h ]; then
  mkdir -p perl-core && fetch $REL/$XTAG/perl-core$([ "$ABI" = ilp32 ] && echo 32).tar.gz pc.tgz && tar xzf pc.tgz -C perl-core && rm pc.tgz
fi
# walios python_cxx.wasm's pyconfig.h (CPython 3.14 configured for wasm32-wali): the farm
# workflow puts it into the runner's Python 3.14 so C extensions compile for walios.
[ -f python/pyconfig.h ] || { mkdir -p python && fetch $REL/$XTAG/python-pyconfig$([ "$ABI" = ilp32 ] && echo 32).h python/pyconfig.h; }
# libffi with the WALI port (build/compiler/libffi: calls and closures through the
# kernel): part of the sysroot, like openssl -- Alpine's libffi has an Emscripten-only wasm32.
if [ ! -f sysroot/lib/libffi.a ]; then
  fetch $REL/$XTAG/libffi-wali$([ "$ABI" = ilp32 ] && echo 32).tar.gz ffi.tgz && tar xzf ffi.tgz -C sysroot --strip-components=1 && rm ffi.tgz
fi
# walios Python's python3-dev (runtimes.yml's python-embed.tar.gz, from the CPython recipe that
# builds python_cxx.wasm): libpython3.14.a + libpython3.14-wali.a (its bundled libraries and
# walios glue) and include/python3.14, for programs that embed Python -- samba's waf pyembed
# check links Py_Initialize. python3-config below hands them out. (ILP32 only: the runtimes
# workflow builds that ABI.)
PYEMBED_TAG=${WALI_PYEMBED_TAG:-runtimes-ilp32-2026-11-27-20}
if [ "$ABI" = ilp32 ] && [ ! -f sysroot/lib/libpython3.14.a ]; then
  fetch $REL/$PYEMBED_TAG/python-embed.tar.gz pe.tgz && tar xzf pe.tgz -C sysroot && rm pe.tgz
fi
L=$TC/$P/bin
S=$TC/sysroot
# C++ exceptions need the wasm EH tag __cpp_exception defined once per program (libc
# defines __c_longjmp, the setjmp one); python_cxx.wasm links the same 3-line object.
if [ ! -f $S/lib/libwali-cppexc.a ]; then
  printf '.globl __cpp_exception
.tagtype __cpp_exception i32
__cpp_exception:
' > $S/lib/cpp_exc.s
  $L/clang $TGT -mexception-handling -c $S/lib/cpp_exc.s -o $S/lib/cpp_exc.o
  $L/llvm-ar rcs $S/lib/libwali-cppexc.a $S/lib/cpp_exc.o
fi
# ILP32: a side module (C module a runtime dlopen()s) carries the same wali.abi marker as a
# program, so the kernel refuses to load it into a process of the other ABI.
SIDEOBJ=""
if [ "$ABI" = ilp32 ]; then
  SIDEOBJ=$S/lib/wali-abi-side.o
  [ -f $SIDEOBJ ] || { printf '.section .custom_section.wali.abi,"",@
.ascii "ilp32"
' > $S/lib/wali-abi-side.s
    $L/clang $TGT -c $S/lib/wali-abi-side.s -o $SIDEOBJ; }
fi
# rustc's linker for wasm32-wali-linux-musl (build-one.sh sets linker-flavor wasm-lld-cc):
# clang for WALI's own ABI against sysroot64, with the program flags wali-cc gives C programs
# (imported shared memory: a thread is another instance on the same memory). rustc names the
# start file as a bare "crt1-command.o" (its self-contained crt dir), so that one is the
# sysroot's.
S64=$TC/sysroot64
# std's unwind crate asks for -lunwind on musl even under panic=abort, where nothing unwinds:
# an empty archive answers it.
[ -f $S64/lib/libunwind.a ] || $L/llvm-ar rcs $S64/lib/libunwind.a
cat > bin/wali-rust-cc <<EOF
#!/bin/bash
A=(); for a in "\$@"; do case "\$a" in crt1-command.o|crt1.o) A+=("$S64/lib/\$a");; *) A+=("\$a");; esac; done
exec $L/clang --target=wasm32-unknown-linux-muslwali --sysroot=$S64 "\${A[@]}" -L$S64/lib -nodefaultlibs -lc \
  \$([ -f $S64/lib/libclang_rt.builtins.a ] && echo $S64/lib/libclang_rt.builtins.a) \
  -Wl,--shared-memory,--import-memory,--export-memory,--max-memory=2147483648,-z,stack-size=8388608,--export-table,--growable-table,--export-if-defined=__stack_pointer,--export-if-defined=__tls_base
EOF
chmod +x bin/wali-rust-cc
# Alpine's Rust recipes run `cargo auditable build`: the audit data is only a section, so a
# plain cargo build stands in for it.
mkdir -p rust/shim
printf '#!/bin/sh\n[ "$1" = auditable ] && shift\nexec cargo "$@"\n' > rust/shim/cargo-auditable
chmod +x rust/shim/cargo-auditable
cat > env.sh <<EOF
export WALI_TC=$TC WALI_LLVM=$L WALI_SYSROOT=$S WALI_ABI=$ABI WALI_TARGET="$TGT" WALI_SIDE_OBJ="$SIDEOBJ"
export CC=$TC/bin/wali-cc CXX=$TC/bin/wali-c++ LD=$TC/bin/wali-ld
export AR=$TC/bin/wali-ar RANLIB=$L/llvm-ranlib NM=$L/llvm-nm STRIP=$TC/bin/wali-strip OBJCOPY=$L/llvm-objcopy
export CMAKE_TOOLCHAIN_FILE=$TC/wali.cmake
$( [ -x "$TC/flang/bin/wali-gfortran" ] && echo "export FC=$TC/flang/bin/wali-gfortran F77=$TC/flang/bin/wali-gfortran F90=$TC/flang/bin/wali-gfortran" )
export PATH=$TC/bin:\$PATH
EOF
# One driver for compile and link. Compile flags = the ones python_cxx.wasm is built with
# (build/os/cpython); a link adds the flags every walios guest
# needs: shared+imported memory (the kernel owns it), 8 MB stack (64 KB overflows into
# misleading OOB traps), exported growable table (signal handlers), and libc + builtins.
# Executables are static, so a -shared link (libtool, meson, cmake shared libs) produces a
# static archive under the .so name: wasm-ld reads it by its magic, and dependents link it
# like any -lfoo. $WALI_EXTRA_* let the farm add the overlay of already-built deps, and with
# $WALI_OVERLAY set every overlay archive joins the link: static
# libraries carry no record of their own dependencies (readline needs ncurses' tputs), and
# wasm-ld pulls from each archive exactly the members something needs.
# -fno-builtin-lrint/lround: LLVM's wasm32 backend lowers them as returning i32, but long is
# 64-bit on WALI, so calls disagree with libm's definitions ("function signature mismatch:
# lround") and the module fails to load (found building Perl: build/os/perl).
# PGO flags are dropped: there is no profile runtime (libclang_rt.profile.a) for wasm, so
# Alpine's profile-guided builds (zstd) failed to link and installed half a package. Without
# them the build is the same program, unprofiled.
# -flto is dropped: setjmp/longjmp lowering (-wasm-enable-sjlj) is a compile-time pass, and
# LTO objects reach the linker with it undone ("undefined symbol: longjmp").
# Both that and _MPFR_PREC_FORMAT (below) exist only because of WALI's 64-bit long; the
# ILP32 ABI needs neither.
ABIDEFS="-D_MPFR_PREC_FORMAT=2 -fno-builtin-lrint -fno-builtin-lrintf -fno-builtin-lround -fno-builtin-lroundf -fno-builtin-lrintl -fno-builtin-lroundl"
[ "$ABI" = ilp32 ] && ABIDEFS=""
for d in cc c++; do
  # The C++ runtime archives go on C links too (after everything else): a C program can link a
  # C++ static library, and archives only contribute members something references.
  drv=clang; cxx=""; cxxlibs="-lc++ -lc++abi -lunwind -lwali-cppexc"; cxxdefs=""
  [ $d = c++ ] && { drv=clang++; cxx="-isystem $S/include/c++/v1"; cxxlibs="-lc++ -lc++abi -lunwind -lwali-cppexc"
    # pre-C++17 code still uses std::unary_function/binary_function (removed in C++17).
    # -Wno-c++11-narrowing: GCC only warns on a non-constant narrowing in braces, clang errors,
    # and with 32-bit long more of them narrow (matplotlib: unsigned int -> long).
    cxxdefs="-D_LIBCPP_ENABLE_CXX17_REMOVED_UNARY_BINARY_FUNCTION -Wno-c++11-narrowing"; }
  # C++ in a Python extension: hidden by default (PyInit_* carries its own visibility), see the
  # note at -fvisibility below. Generated into the c++ driver only.
  pyhid=""; [ $d = c++ ] && pyhid='case "${WALI_SIDE:-}" in *python-exports*) F+=(-fvisibility=hidden);; esac'
  cat > bin/wali-$d <<EOF
#!/bin/bash
# --shared is gcc's and clang's other spelling of -shared (newt's _snack.so, R110): one name below
A0=(); for a in "\$@"; do [ "\$a" = --shared ] && a=-shared; A0+=("\$a"); done; set -- "\${A0[@]}"
link=1 shared=0 out=a.out OPT=-O2 io=0
prev=""
for a in "\$@"; do
  case "\$a" in -c|-E|-S|-M|-MM) link=0;; -shared) shared=1;; -O|-O[0-9sgz]*|-Ofast) OPT=;; esac
  case "\$a" in -o|*.c|*.cc|*.cpp|*.cxx|*.C|*.o|*.obj|*.s|*.S|*.a|*.so|*.lo|*.bc|-) io=1;; esac
  [ "\$prev" = -o ] && out="\$a"; prev="\$a"
done
# Fortran in the link (or anything else whose calls disagree with the definition): wasm-ld turns
# a call with another argument list into a trapping "signature_mismatch:<name>" stub; wali-fclink
# runs this link and rewrites those stubs into forwarders (build/compiler/fortran/wali-fixsig). Fortran
# code passes CHARACTER lengths as hidden extra arguments that C definitions (and some Fortran
# callers: MUMPS' mpi_bcast stub) do not take.
[ \$link = 1 ] && [ -z "\${WALI_FCLINK_IN:-}" ] && [ -x $TC/flang/bin/wali-fclink ] && WALI_FCLINK_IN=1 exec $TC/flang/bin/wali-fclink "\$0" "\$@"
# The linker's version, as a GNU-style linker reports it: wasm-ld takes GNU ld's options but says
# only "LLD 22.x", where ELF lld adds "(compatible with GNU linkers)" -- muon picks its linker
# for clang by that word and found none (fribidi, elinks, bubblewrap, quickjs-ng: "unable to
# detect c compiler"). Only a bare version query: CMake's compiler-ABI link also carries -Wl,-v,
# with a source and -o, and must link (R51/R52: "Detecting C compiler ABI info - failed", no
# CMAKE_SIZEOF_VOID_P -- libjpeg-turbo's "math cannot parse the expression: \" * 8\"").
[ \$io = 0 ] && case " \$* " in *" -Wl,--version "*|*" -Wl,-v "*)
  v=\$($L/wasm-ld --version) || exit \$?
  case "\$v" in *GNU*) ;; *) v="\$v (compatible with GNU linkers)";; esac
  echo "\$v"; exit 0;; esac
# gcc's -dumpfullversion (clang has only -dumpversion): boost's b2 asks it of "g++" and stopped
# at "returned an invalid \$kind string ''" (R65), so boost never installed its headers.
[ \$io = 0 ] && case " \$* " in *" -dumpfullversion "*) exec $L/$drv -dumpversion;; esac
# __STDC_ISO_10646__: gcc on musl/glibc pre-includes stdc-predef.h, which defines it (wchar_t
# holds Unicode code points); clang for wasm does not, and libedit refuses to build without
# it. (Not the whole header: it redefines two clang builtins, a warning under -Werror.)
# _MPFR_PREC_FORMAT=2: MPFR's precision type follows GMP's mp_size_t (long), but a precision
# in bytes must fit size_t, which is 32-bit here (MPFR's own static assertion); int is the
# setting MPFR provides for that. Global, so every program including mpfr.h sees the same ABI.
# -O2 unless the command line has its own -O (CFLAGS carry -O2 as abuild's do, so a recipe that
# rewrites or drops it -- libgcrypt's jitter RNG must be -O0 -- is obeyed).
# -msimd128: the baseline vector unit, as SSE2 is on x86-64 (every browser that runs walios has it).
# __builtin_return_address: wasm has no readable return address (clang: "Non-Emscripten
# WebAssembly hasn't implemented __builtin_return_address", gnutls' key_share.c in R52); 0 is
# what GCC gives when it cannot find one, and what Emscripten's emscripten_return_address does.
# XSIMD_WITH_EMULATED=1: xsimd only takes its wasm backend under Emscripten, and with no
# architecture it declares no API at all (pandas' scalar kernels use it); this is its own
# switch for the portable one.
# (Not -idirafter, R66: clang's own headers then come first, autoconf's C23 probe passes, and
# C23 has no implicit declarations -- coreutils' getprogname, libcap's probe.)
# -Wno-error=implicit-int-conversion/shorten-64-to-32: clang's -Wconversion family under a
# package's -Werror, where Alpine's gcc build does not stop (libwebsockets' htons into __be16, R84).
F=($TGT --sysroot=$S -nostdlibinc $cxx -isystem $S/include -D_GNU_SOURCE -DXSIMD_WITH_EMULATED=1
   -D__STDC_ISO_10646__=201206L '-D__builtin_return_address(x)=((void *)0)' \$OPT -mllvm -wasm-enable-sjlj -fwasm-exceptions -matomics -mbulk-memory -mexception-handling -msimd128 -pthread
   -Wno-implicit-function-declaration -Wno-int-conversion -Wno-incompatible-pointer-types
   -Wno-incompatible-function-pointer-types -Wno-unused-command-line-argument -Wno-ignored-optimization-argument
   -Wno-unknown-warning-option -Wno-long-long -Wno-macro-redefined -Wno-error=implicit-int-conversion -Wno-error=shorten-64-to-32 $cxxdefs $ABIDEFS
   \${WALI_EXTRA_CFLAGS:-})
# \$WALI_LATE_CFLAGS go after the package's own flags: the overlay's include dir must not shadow
# a package's bundled headers of the same name (git's, util-linux's, cmake's own copies).
LATE=(\${WALI_LATE_CFLAGS:-})
# \$WALI_SIDE = a runtime's export list (lua-exports.txt, perl-exports.txt): the package is a
# C module that runtime dlopen()s, so objects are PIC with visible symbols and -shared links
# a wasm side module that may import only what the runtime exports.
# Everything else is PIC too: a library's archive may end up inside a side module (lxml links
# libxml2/libxslt, Pillow libjpeg/libtiff), and wasm-ld links PIC objects into a static
# program as well (GOT entries become internal globals).
# C++ in a side module: inline functions (every implicit template instantiation's members:
# vector::emplace_back's slow path, ...) are hidden, so the module calls its own copy directly.
# Left visible they are weak: imported AND exported by the module, and the loader binds that
# import through a JS function -- a JS frame on the stack, so a syscall that has to wait under
# it traps ("trying to suspend JS frames": pymoo's non_dominated_sorting, 2 runs in 7;
# CoolProp.so had 3,447 such imports).
F+=(-fPIC); [ -n "\${WALI_SIDE:-}" ] && F+=(-fvisibility=default${cxx:+ -fvisibility-inlines-hidden})
# (run 213: inlines-hidden alone left the function templates -- vector::__assign_with_size --
#  weak: CoolProp.so 354 self-imports, down from 3,447. Python's C++ extensions export only
#  PyInit_*, so everything else in them is hidden.)
$pyhid
# ELF-linker options wasm-ld rejects: ldtok TOKEN fails (drop it) or succeeds (keep it), for
# -Wl,a,b and -Xlinker a alike. -z/-soname/-rpath/... take the next token as their value (skip).
ldtok() { case "\$1" in
  -z|-soname|-h|-rpath|-rpath-link|--version-script|-Map) skip=1; return 1;;
  --start-group|--end-group|--as-needed|--no-as-needed|--gc-sections|--warn-common|--sort-common|-O1|-O2|--hash-style=*|-soname=*|--version-script=*|-Bsymbolic*|--cref|--no-undefined|--fatal-warnings|--enable-new-dtags|--disable-new-dtags|-rpath=*|-rpath-link=*|--build-id*|-Map=*|-E|--export-dynamic|--icf=*|-znoexecstack|-zrelro|-znow|-zdefs|-warn-common|-stats|--stats|--no-copy-dt-needed-entries|--push-state|--pop-state) return 1;;   # push/pop-state: openssh's "-Wl,--push-state,-Bstatic -lutmps -Wl,--pop-state" (R86: every configure link failed -> "zlib missing")
  esac; return 0; }
A=(); skip=0; xl=0
for a in "\$@"; do
  # -Xlinker's argument: one linker token, commas and all (CMake links with
  # "-Xlinker --version-script=..." -- CoolProp's module link stopped at wasm-ld, 12-05)
  if [ \$xl = 1 ]; then xl=0
    if [ \$skip = 1 ]; then skip=0; continue; fi
    ldtok "\$a" && A+=(-Xlinker "\$a"); continue
  fi
  case "\$a" in
  -Xlinker) xl=1;;
  -rdynamic|-static|-s|-fPIC|-fpic|-fPIE|-fpie|-pie|-flto|-flto=*|-fprofile-generate|-fprofile-generate=*|-fprofile-use|-fprofile-use=*|-fprofile-instr-generate*|-fprofile-instr-use*|-fprofile-arcs|-ftest-coverage|--coverage|-ffat-lto-objects|-fuse-linker-plugin|-fstack-protector*|-fstack-clash-protection|-fcommon) ;;   # -fcommon: wasm objects have no common symbols;   # (host perl Config ldflags in Makefile.PL probes)
  # the build host's headers and libraries (Pillow's setup.py adds /usr/include and /usr/lib):
  # a subdirectory means the overlay's copy (lpeg's -I/usr/include/lua5.4), the rest is dropped
  -I/usr/include/*|-I/usr/local/include/*|-L/usr/lib/*|-L/usr/local/lib/*)
    p=\${a:2}; [ -n "\${WALI_OVERLAY:-}" ] && [ -d "\$WALI_OVERLAY\$p" ] && A+=("\${a:0:2}\$WALI_OVERLAY\$p");;
  -I/usr/include|-I/usr/local/include|-L/usr/lib|-L/usr/local/lib|-L/lib|-L/lib/*|-L/lib64) ;;
  # the build host perl's C headers (ExtUtils::CBuilder and Module::Build read the host Config:
  # Params::Util's "can I use the Perl API" probe, Params::Validate, YAML::Syck): walios perl's
  -I/usr/lib/*/perl/*/CORE|-I/usr/lib/perl5/*/CORE|-I/usr/lib/*/perl5/*/CORE|-I/usr/local/lib/*/perl/*/CORE)
    A+=(-I$TC/perl-core/5.44.0/wasm32-linux/CORE);;
  -Wl,*)
    # filtered token by token (ldtok): one -Wl, can carry several (-Wl,-Map=x.map,--cref).
    # A value may come in the next -Wl, or -Xlinker argument (-Wl,-z -Wl,relro): skip carries over.
    IFS=, read -ra t <<< "\${a#-Wl,}"; k=()
    for x in "\${t[@]}"; do
      if [ \$skip = 1 ]; then skip=0; continue; fi
      ldtok "\$x" && k+=("\$x")
    done
    [ \${#k[@]} -gt 0 ] && A+=("-Wl,\$(IFS=,; echo "\${k[*]}")");;
  *) A+=("\$a");; esac; done
# A side-module build (a package with Python/Lua/Perl bindings) still makes its own C libraries
# the walios way: lib*.so (brotli's libbrotlienc.so.1.2.1, R110) is the archive programs link
# statically, as it is outside WALI_SIDE ("attempted static link of dynamic object"). The
# modules themselves (_brotli.cpython-314-*.so, libxml2mod.so, lfs.so, Foo.so) stay side modules.
sidemod=1
case "\${out##*/}" in *.cpython-*|lib*mod.so*) ;; lib*.so|lib*.so.*) sidemod=0;; esac
if [ \$link = 1 ] && [ \$shared = 1 ] && [ -n "\${WALI_SIDE:-}" ] && [ \$sidemod = 1 ]; then
  # libc, libm and the runtime's own library come from the runtime (its exports), not a copy.
  S2=(); for a in "\${A[@]}"; do case "\$a" in -lc|-lm|-ldl|-lpthread|-lrt|-llua*|-lperl) ;; *) S2+=("\$a");; esac; done
  D2=(); for a in \${WALI_OVERLAY_LIBS:-}; do case "\$a" in */liblua*.a|*/libperl.a|*/libpython*.a) ;; *) D2+=("\$a");; esac; done
  # the library search path a program link gets (sysroot: openssl; the overlay: deps' libz,
  # libbz2...), so a module's own -lssl / -lz resolves (Net::SSLeay, Compress::Raw::Zlib)
  LP=(-L$S/lib); for a in \${WALI_EXTRA_LDFLAGS:-}; do case "\$a" in -L*) LP+=("\$a");; esac; done
  # then the deps' archives: a static library carries no record of its own deps (Pillow's
  # -lwebp needs libsharpyuv, -lfreetype libpng; only members something needs are pulled),
  # never an interpreter library the runtime exports. A module with thread-locals gets its own
  # __tls_base, 0 until the loader runs __wasm_init_tls on a block (wasm-ld makes it hidden).
  # __wasm_call_ctors exported: wasm-ld's __wasm_start (relocs, memory) never runs C++ static
  # initializers in a side module, so the loader must; unexported, matplotlib's ft2font kept a
  # zero-filled global unordered_map and its first insert threw "__next_prime overflow".
  # Last, compiler-rt's builtins, as a program link has them: the long-double (IEEE quad)
  # helpers clang calls (__trunctfdf2, __multf3... FCGI) are not among the runtimes' exports.
  # A dependency archive whose own deps are OpenSSL (libmysqlclient -> lua-dbi/lua-sql) gets the
  # sysroot libssl/libcrypto, as a program link does (members only where needed); a runtime
  # without pthread_create (lua, perl) gets the EAGAIN stub (c-ares, SQLite -> lua-curl/sqlite).
  X2=(); for a in $S/lib/libssl.a $S/lib/libcrypto.a; do [ -f "\$a" ] && X2+=("\$a"); done
  grep -qx pthread_create "\$WALI_SIDE" || X2+=($S/lib/libwali-sidenothreads.a)
  grep -qx dladdr "\$WALI_SIDE" || X2+=($S/lib/libwali-sidedladdr.a)   # lua-cqueues, lua-ossl
  grep -qx getprogname "\$WALI_SIDE" || X2+=($S/lib/libwali-sideprogname.a)   # perl-gd (fontconfig)
  exec $L/clang "\${F[@]}" "\${LP[@]}" "\${S2[@]}" "\${LATE[@]}" "\${D2[@]}" "\${X2[@]}" $S/lib/libwali-sideunwind.a $S/lib/libclang_rt.builtins.a -nostdlib -Wl,--no-entry,--experimental-pic,--shared-memory,--allow-undefined-file=\$WALI_SIDE,--export-if-defined=__wasm_call_ctors,--export-if-defined=__wasm_init_tls,--export-if-defined=__tls_size,--export-if-defined=__tls_align $SIDEOBJ
fi
if [ \$link = 1 ] && [ \$shared = 1 ]; then
  # The objects, and the members of the build's OWN static libraries on the line: a shared
  # library contains those (meson's link_whole: glib's libcharset.a and gnulib's printf, which
  # libglib-2.0's dependents then lacked -- _g_locale_get_charset_aliases undefined). A
  # dependency's archive by absolute path (overlay, sysroot) stays out: it is linked on its own.
  objs=(); ars=()
  for a in "\${A[@]}"; do
    case "\$a" in
      *.o|*.lo|*.obj) objs+=("\$a");;
      /*.a) ;;
      *.a) [ -f "\$a" ] && ars+=("\$a");;
      @*) [ -f "\${a#@}" ] && for x in \$(cat "\${a#@}"); do case "\$x" in *.o|*.lo|*.obj) objs+=("\$x");; /*.a) ;; *.a) [ -f "\$x" ] && ars+=("\$x");; esac; done;;   # cmake/ninja response files
    esac
  done
  # Sources compiled and linked in the same command (RHash: "cc -fpic algorithms.c ... -shared
  # -o librhash.so.1.4.6"): compiled here first, or the archive holds none of them (rhash, R70:
  # "undefined symbol: rhash_ctrl").
  srcs=(); CA=(); sk=0
  for a in "\${A[@]}"; do
    if [ \$sk = 1 ]; then sk=0; continue; fi
    case "\$a" in
      -o) sk=1;;
      -shared|-l*|-L*|-Wl,*|*.o|*.lo|*.obj|*.a|*.so|*.so.*|@*) ;;
      *.c|*.cc|*.cpp|*.cxx|*.C|*.s|*.S) [ -f "\$a" ] && srcs+=("\$a") || CA+=("\$a");;
      *) CA+=("\$a");;
    esac
  done
  sod=""
  if [ \${#srcs[@]} -gt 0 ]; then
    sod=\$(mktemp -d); i=0
    for s in "\${srcs[@]}"; do i=\$((i+1)); o="\$sod/\$i-\$(basename "\$s").o"
      $L/$drv "\${F[@]}" "\${CA[@]}" "\${LATE[@]}" -c "\$s" -o "\$o" || exit 1; objs+=("\$o"); done
  fi
  # What the library itself was linked against -- an ELF .so keeps it as DT_NEEDED + RUNPATH --
  # goes in as a text member, __wali_needed, that program links read back (wali_needed below):
  # a program linking libgio's archive got no -lz, one linking libelf's no -lzstd (glib, R54).
  nd=\$(mktemp -d); : > "\$nd/__wali_needed"
  for a in "\${A[@]}"; do case "\$a" in
    -L*) d=\${a#-L}; [ -d "\$d" ] && echo "-L\$(cd "\$d" && pwd)" >> "\$nd/__wali_needed";;
    -lc|-lm|-ldl|-lpthread|-lrt|-lutil|-lxnet|-lresolv|-lcrypt) ;;
    -l*) echo "\$a" >> "\$nd/__wali_needed";;
    /*.a|/*.so|/*.so.*) [ -f "\$a" ] && echo "\$a" >> "\$nd/__wali_needed";;
    # a sibling library of the same build by relative path (libtool: libpcre2-posix links
    # .libs/libpcre2-8.so), recorded absolute; program links find it again by name
    *.so|*.so.*) [ -f "\$a" ] && echo "\$(cd "\$(dirname "\$a")" && pwd)/\$(basename "\$a")" >> "\$nd/__wali_needed";;
  esac; done
  rm -f "\$out"; $L/llvm-ar rcs "\$out" "\${objs[@]}" || exit 1
  for x in "\${ars[@]}"; do $L/llvm-ar qL "\$out" "\$x" || exit 1; done
  oa=\$(cd "\$(dirname "\$out")" && pwd)/\$(basename "\$out")
  [ -s "\$nd/__wali_needed" ] && (cd "\$nd" && $L/llvm-ar q "\$oa" __wali_needed)
  rm -rf "\$nd"; [ -n "\$sod" ] && rm -rf "\$sod"
  $L/llvm-ranlib "\$out"
  # -lfoo only searches lib*.a here (no dynamic linking), so give the archive that name too.
  case "\$out" in *lib*.so*) cp -f "\$out" "\${out%%.so*}.a";; esac
  exit 0
fi
if [ \$link = 1 ]; then
  # --allow-multiple-definition: a program may define a libc function itself (linux-pam's
  # tests replace getpwnam_r). Against a shared libc on Linux the program's copy wins; in this
  # static link both would collide -- first definition wins, and the program's objects come
  # before every library.
  # --wrap=__main_void: constructors run once, before main, from libwali-farm's ctors.c; without
  # it wasm-ld wraps every export to re-run them, so each thread start ran them all again.
  # --export-if-defined=__stack_pointer / __tls_base: the kernel reuses a finished process's
  # memory only for a program whose stack it can find (layoutOf: deadWhy.layout); without them
  # every run of a farm program took fresh memory -- a git clone held ~70 MB more than the hand
  # build, which exports both. A forked child also gets the parent's values through them.
  LINK=(-L$S/lib \${WALI_EXTRA_LDFLAGS:-} -nodefaultlibs
    -Wl,--shared-memory,--import-memory,--export-memory,--max-memory=2147483648,-z,stack-size=8388608,--export-table,--growable-table,--allow-multiple-definition,--wrap=__main_void,--export-if-defined=__stack_pointer,--export-if-defined=__tls_base)
  # libffi is the sysroot's (WALI port, above), so no package's archives carry it: a program
  # linking a library that uses it (glib's gobject-query, via libgobject's fake .so, which holds
  # no record of its -lffi) gets it here -- an archive only contributes what something needs.
  # Likewise OpenSSL (sysroot): a dep archive using it (cyrus-sasl plugin libdigestmd5.a, pulled
  # in for memcached) holds no record of -lcrypto.
  TAIL=($cxxlibs -lwali-farm \$([ -f $S/lib/libffi.a ] && echo $S/lib/libffi.a) \$([ -f $S/lib/libssl.a ] && echo $S/lib/libssl.a $S/lib/libcrypto.a) -lc $S/lib/libclang_rt.builtins.a)
  G=()
  if [ -n "\${WALI_OVERLAY_LIBS+set}" ]; then
    # the package's own deps' archives (build-one.sh, from the plan's dependency closure)
    ov=(\${WALI_OVERLAY_LIBS})
    [ \${#ov[@]} -gt 0 ] && G=("\${ov[@]}")
  elif [ -n "\${WALI_OVERLAY:-}" ]; then
    ov=(\$(ls "\$WALI_OVERLAY"/usr/lib/*.a "\$WALI_OVERLAY"/lib/*.a 2>/dev/null))
    # No --start-group: wasm-ld rejects it, and like lld it resolves archives in any order.
    [ \${#ov[@]} -gt 0 ] && G=("\${ov[@]}")
  fi
  # The needs the archives on the line recorded at their -shared link (__wali_needed, above),
  # transitively: -L dirs, -l names (found as lib*.a / lib*.so in those dirs, the sysroot's and
  # the overlay's), archives by path.
  NEEDED=(); dirs=($S/lib); [ -n "\${WALI_OVERLAY:-}" ] && dirs+=("\$WALI_OVERLAY/usr/lib" "\$WALI_OVERLAY/lib")
  for a in \${WALI_EXTRA_LDFLAGS:-}; do case "\$a" in -L*) dirs+=("\${a#-L}");; esac; done
  todo=("\${A[@]}" "\${G[@]}"); seen=" "
  while [ \${#todo[@]} -gt 0 ]; do
    x=\${todo[0]}; todo=("\${todo[@]:1}"); f=""
    case "\$x" in
      -L*) dirs+=("\${x#-L}"); continue;;
      -l*) for d in "\${dirs[@]}"; do
             [ -f "\$d/lib\${x#-l}.a" ] && { f=\$d/lib\${x#-l}.a; break; }
             [ -f "\$d/lib\${x#-l}.so" ] && { f=\$d/lib\${x#-l}.so; break; }; done;;
      *.a|*.so|*.so.*) f=\$x;;
    esac
    { [ -n "\$f" ] && [ -f "\$f" ]; } || continue
    case "\$seen" in *" \$f "*) continue;; esac; seen="\$seen\$f "
    # an archive recorded by path that is not there any more (the overlay unpacked somewhere else,
    # as tests/farm/libtest.sh does) is looked for by name in the link's dirs, else left out
    while read -r y; do [ -n "\$y" ] || continue
      case "\$y" in /*) [ -f "\$y" ] || { z=""; for d in "\${dirs[@]}"; do [ -f "\$d/\${y##*/}" ] && { z=\$d/\${y##*/}; break; }; done; [ -n "\$z" ] || continue; y=\$z; };; esac
      NEEDED+=("\$y"); todo+=("\$y"); done < <($L/llvm-ar p "\$f" __wali_needed 2>/dev/null
        # libtool's static lib.a has no record; its fake lib.so beside it (the -shared link) does:
        # libgensioosh.a needs -lsctp, which gensio's configure found in the overlay (ser2net)
        case "\$f" in *.a) [ -f "\${f%.a}.so" ] && $L/llvm-ar p "\${f%.a}.so" __wali_needed 2>/dev/null;; esac)
  done
  # likewise a recorded -l that no dir has (a library this build did not produce: libucontext)
  K=(); for y in "\${NEEDED[@]}"; do
    case "\$y" in -l*) z=""; for d in "\${dirs[@]}"; do [ -f "\$d/lib\${y#-l}.a" ] || [ -f "\$d/lib\${y#-l}.so" ] && { z=1; break; }; done; [ -n "\$z" ] || continue;; esac
    K+=("\$y"); done; NEEDED=("\${K[@]}")
  # A -x <lang> on the line also covers every input after it -- the archives added here and
  # below would be compiled as source (boost's b2: "libffi.a:1:1: error: expected
  # unqualified-id"): they follow -x none.
  for a in "\${A[@]}"; do case "\$a" in -x*) A+=(-x none); break;; esac; done
  A+=("\${NEEDED[@]}")
  # --whole-archive takes every member, the -shared link's __wali_needed record too ("The file
  # was not recognized as a valid object file": mosquitto's libmosquitto_common.a, which its
  # libmosquitto_common.so.1 link had overwritten, R111): such an archive goes in as a copy
  # without the record (its needs are read above all the same).
  wa=0; WT=""; B=()
  for a in "\${A[@]}"; do
    case "\$a" in -Wl,*--no-whole-archive*) wa=0;; -Wl,*--whole-archive*) wa=1;; esac
    c=""
    if [ \$wa = 1 ]; then case "\$a" in *.a|*.so|*.so.*)
      if [ -f "\$a" ] && $L/llvm-ar t "\$a" 2>/dev/null | grep -qx __wali_needed; then
        [ -n "\$WT" ] || WT=\$(mktemp -d); c="\$WT/\${#B[@]}-\${a##*/}"
        cp -f "\$a" "\$c" && $L/llvm-ar d "\$c" __wali_needed || c=""
      fi;; esac; fi
    B+=("\${c:-\$a}")
  done; A=("\${B[@]}")
  if [ \${#G[@]} -gt 0 ]; then
    # With the overlay group first; if anything in it breaks the link, the same link without
    # it (and that attempt's own errors are what the caller sees). When that fails too, the
    # first attempt's errors follow (bash in R45: readline's tputs undefined without ncurses,
    # but why the link WITH ncurses failed was never shown).
    e=\$(mktemp)
    $L/$drv "\${F[@]}" "\${A[@]}" "\${LATE[@]}" "\${LINK[@]}" \${WALI_EXTRA_LIBS:-} "\${G[@]}" "\${TAIL[@]}" 2>"\$e" && { rm -f "\$e"; exit 0; }
    $L/$drv "\${F[@]}" "\${A[@]}" "\${LATE[@]}" "\${LINK[@]}" \${WALI_EXTRA_LIBS:-} "\${TAIL[@]}"; rc=\$?
    if [ \$rc != 0 ]; then echo "farm: the same link with the deps' archives failed with:" >&2; grep -v __wali_needed "\$e" | grep -m12 -E 'error|warning' >&2; fi
    rm -f "\$e"; exit \$rc
  fi
  exec $L/$drv "\${F[@]}" "\${A[@]}" "\${LATE[@]}" "\${LINK[@]}" \${WALI_EXTRA_LIBS:-} "\${TAIL[@]}"
fi
# A compile that fails in ELF-only inline assembly gets one retry without it (wali-noelfasm).
e=\$(mktemp); $L/$drv "\${F[@]}" "\${A[@]}" "\${LATE[@]}" 2>"\$e"; rc=\$?
if [ \$rc != 0 ] && grep -q '<inline asm>' "\$e" && $TC/bin/wali-noelfasm $L/$drv "\${F[@]}" "\${A[@]}" "\${LATE[@]}"; then rm -f "\$e"; exit 0; fi
# An ELF data-only assembly file (ICU's genccode/pkgdata: ".type x,%object" + .long rows) gets
# one retry as the same bytes in C (wali-elfdata).
if [ \$rc != 0 ] && $TC/bin/wali-elfdata $L/$drv "\${F[@]}" "\${A[@]}" "\${LATE[@]}"; then rm -f "\$e"; exit 0; fi
cat "\$e" >&2; rm -f "\$e"; exit \$rc
EOF
  chmod +x bin/wali-$d
done
# pkg-config for the target: the system's (pkgconf, PKG_CONFIG_LIBDIR = the overlay's and the
# sysroot's .pc files; build-one.sh), plus the target's library dir on --libs / --libs-only-L.
# On Alpine /usr/lib is the linker's and make's default, so a .pc may name no -L at all
# (skalibs': "Libs: -lskarnet") -- skarnet's configures build make's vpath from --libs-only-L
# and stopped with "Unable to link against skalibs" (execline, utmps, s6, util-linux...).
# A package found through the recipe's own PKG_CONFIG_PATH, outside the sysroot (glib's
# bootstrap install under the build dir, for its bootstrap gobject-introspection), is not
# under it: pkgconf would put the overlay in front of its paths ("glib.h not found"), so that
# call runs without the sysroot -- the wrapper still maps the deps' /usr/include/... onto it.
cat > bin/pkg-config <<'EOF'
#!/bin/sh
if [ -n "${PKG_CONFIG_SYSROOT_DIR:-}" ] && [ -n "${PKG_CONFIG_PATH:-}" ]; then
  nosys=; oldifs=$IFS; IFS=:
  for p in $PKG_CONFIG_PATH; do
    case "$p" in ''|"$PKG_CONFIG_SYSROOT_DIR"|"$PKG_CONFIG_SYSROOT_DIR"/*) continue;; esac
    for a in "$@"; do case "$a" in -*) continue;; esac; [ -f "$p/${a%%[<>=! ]*}.pc" ] && nosys=1; done
  done
  IFS=$oldifs
  [ -n "$nosys" ] && unset PKG_CONFIG_SYSROOT_DIR
fi
# An install destination asked of a dep (lua5.4's INSTALL_CMOD, bash-completion's
# completionsdir, systemd's unitdirs, gio's giomoduledir) is a path on the TARGET system: with
# the overlay in front, lua-pc and lua-subprocess installed into pkg/<overlay>/usr/lib/lua.
for a in "$@"; do case "$a" in
  --variable=INSTALL_*|--variable=*completionsdir|--variable=*unitdir|--variable=udevdir|--variable=*moduledir|--variable=*modulesdir)
    unset PKG_CONFIG_SYSROOT_DIR;; esac; done
case " $* " in *" --libs "*|*" --libs-only-L "*) ;; *) exec /usr/bin/pkg-config "$@";; esac
out=$(/usr/bin/pkg-config "$@") || exit $?
d=${PKG_CONFIG_SYSROOT_DIR:-}
if [ -n "$d" ] && [ -d "$d/usr/lib" ]; then
  case " $out " in *" -L$d/usr/lib "*) ;; *) out="-L$d/usr/lib${out:+ $out}";; esac
fi
printf '%s\n' "$out"
EOF
chmod +x bin/pkg-config
# python3-config for the target (python3-dev's, for walios Python 3.14): the headers and, with
# --embed, the libraries of the interpreter python_cxx.wasm is (sysroot/lib/libpython3.14*.a).
# The build host's python3-config named its own x86 libpython, and waf's "Testing pyembed
# configuration" stopped talloc, tdb, tevent and samba (R84). build-one.sh exports it as
# PYTHON_CONFIG, the variable waf and autoconf's AX_PYTHON_DEVEL read.
if [ -f $S/lib/libpython3.14.a ]; then
cat > bin/python3-config <<EOF
#!/bin/sh
embed=; for a in "\$@"; do [ "\$a" = --embed ] && embed=1; done
libs="-lm"; [ -n "\$embed" ] && libs="-lpython3.14 -lpython3.14-wali -lffi -lz -lm"
out=
for a in "\$@"; do case "\$a" in
  --prefix|--exec-prefix) out="\$out $S";;
  --includes) out="\$out -I$S/include/python3.14";;
  --cflags) out="\$out -I$S/include/python3.14 -DNDEBUG -O2";;
  --libs) out="\$out \$libs";;
  --ldflags) out="\$out -L$S/lib \$libs";;
  --extension-suffix) out="\$out .cpython-314-x86_64-linux-gnu.so";;
  --abiflags|--embed) ;;
  --help) echo "Usage: \$0 --prefix|--exec-prefix|--includes|--libs|--cflags|--ldflags|--extension-suffix|--help|--abiflags|--configdir|--embed"; exit 0;;
  --configdir) out="\$out $S/lib/python3.14/config-3.14-x86_64-linux-gnu";;
  *) echo "Usage: \$0 --prefix|--exec-prefix|--includes|--libs|--cflags|--ldflags|--extension-suffix|--help|--abiflags|--configdir|--embed" >&2; exit 2;;
esac; done
echo \$out
EOF
chmod +x bin/python3-config && ln -sf python3-config bin/python3.14-config
fi
# ELF-only assembler directives in C sources: symbol versions (.symver, attr's compat
# symbols) and glibc-style link warnings (.gnu.warning.* sections, alsa-lib). wasm objects
# have neither and clang's wasm assembler rejects them. wali-noelfasm <compiler command>:
# preprocess the one source, drop exactly those statements/attributes, compile the result.
cat > bin/wali-noelfasm <<'EOF'
#!/bin/bash
cc=$1; shift
src="" out="" P=() C=() skip=""
for a in "$@"; do
  if [ -n "$skip" ]; then skip=""; P+=("$a"); continue; fi
  case "$a" in
    *.c|*.cc|*.cpp|*.cxx|*.C) [ -f "$a" ] && { [ -n "$src" ] && exit 1; src=$a; continue; } ;;
  esac
  P+=("$a")
  case "$a" in -MF|-MT|-MQ) skip=1;; esac
done
[ -n "$src" ] || exit 1
case "$src" in *.c) ext=i;; *) ext=ii;; esac
t=$(mktemp -d)
# 1. preprocess with the same flags (-c becomes -E; -o names the .i; dependency flags stay
#    here, so make's .d files still name the real headers)
E=(); n=0; for a in "${P[@]}"; do case "$a" in -c) E+=(-E);; *) E+=("$a");; esac; done
oi=0; for i in "${!E[@]}"; do [ "${E[$i]}" = -o ] && { out=${E[$((i+1))]}; E[$((i+1))]=$t/s.$ext; oi=1; }; done
[ $oi = 1 ] || { rm -rf "$t"; exit 1; }
"$cc" "${E[@]}" "$src" 2>/dev/null || { rm -rf "$t"; exit 1; }
# 2. drop the ELF-only pieces
#    A default-version `.symver real, name@@VER` is the library's public name for `real`
#    (lksctp's sctp_connectx, alsa-lib's snd_pcm_forward): it becomes an alias, not nothing.
#    Compat versions (`name@VER`) only matter to an ELF dynamic linker and are dropped.
#    The aliases go at the end of the file, where `real` is defined (libkcapi and numactl put
#    the .symver before it); C only (a C++ alias would need the mangled name). Any other asm
#    statement is kept whole ($& saved first: the inner matches overwrite it).
NOELF_EXT=$ext perl -0pi -e '
  my @al;
  s{\b(?:__asm__|__asm|asm)\s*(?:__volatile__\s*)?\(\s*((?:"(?:[^"\\]|\\.)*"\s*)+)\)\s*;}{
    my ($m, $l) = ($&, $1);
    my $s = join "", ($l =~ /"((?:[^"\\]|\\.)*)"/g);
    $s =~ s/\\t/ /g;
    if ($s =~ /^\s*\.symver\s+(\w+)\s*,\s*(\w+)\@\@[\w.]+\s*$/) {
      push @al, [$1, $2] if $1 ne $2 && $ENV{NOELF_EXT} eq "i"; "" }
    elsif ($s =~ /^\s*\.(?:symver|section\s+\.gnu\.warning|stabs)/) { "" }
    else { $m }
  }ge;
  s/__attribute__\s*\(\(\s*(?:__)?section(?:__)?\s*\(\s*"\.gnu\.warning\.[^)]*\)\s*\)\)//g;
  my $src = $_;   # (not where the name has a definition of its own: a fuse3 static inline)
  @al = grep { my $n = $_->[1]; $src !~ /\b\Q$n\E\s*\([^;{]*\)\s*\{/ } @al;
  $_ .= join "", map { "\nextern __typeof($_->[0]) $_->[1] __attribute__((alias(\"$_->[0]\")));\n" } @al;
' "$t/s.$ext"
# 3. compile the result, without the dependency/preprocessor-only flags
K=(); skip=""
for a in "${P[@]}"; do
  if [ -n "$skip" ]; then skip=""; continue; fi
  case "$a" in -MF|-MT|-MQ) skip=1;; -MD|-MMD|-MP) ;; *) K+=("$a");; esac
done
"$cc" "${K[@]}" -Wno-unused-command-line-argument "$t/s.$ext"; rc=$?
rm -rf "$t"; exit $rc
EOF
chmod +x bin/wali-noelfasm
# ELF data-only assembly (.s/.S): sections, labels, alignment and data directives, nothing
# executable -- what data embedders write (ICU's pkgdata -m static: "Expected label,@type
# declaration, got: %" in clang's wasm assembler, R61). wali-elfdata <compiler command>:
# preprocess the one source, turn each label's bytes into a C array (same name, alignment,
# visibility, const for .rodata), compile that. Anything else in the file: exit 1, no retry.
cat > bin/wali-elfdata <<'EOF'
#!/bin/bash
cc=$1; shift
src="" P=() skip="" dropx=""
for a in "$@"; do
  if [ -n "$dropx" ]; then dropx=""; continue; fi
  if [ -n "$skip" ]; then skip=""; P+=("$a"); continue; fi
  case "$a" in *.s|*.S|*.sx|*.asm) [ -f "$a" ] && { [ -n "$src" ] && exit 1; src=$a; continue; } ;; esac
  case "$a" in -x) dropx=1; continue;; -xassembler*) continue;; esac
  P+=("$a")
  case "$a" in -o|-MF|-MT|-MQ|-include|-I|-D|-U) skip=1;; esac
done
[ -n "$src" ] || exit 1
t=$(mktemp -d)
E=(); oi=0
for a in "${P[@]}"; do case "$a" in -c) E+=(-E);; *) E+=("$a");; esac; done
for i in "${!E[@]}"; do [ "${E[$i]}" = -o ] && { E[$((i+1))]=$t/s.s; oi=1; }; done
[ $oi = 1 ] || E+=(-o "$t/s.s")
case "$src" in *.s) cp "$src" "$t/s.s";; *) "$cc" "${E[@]}" -x assembler-with-cpp "$src" 2>/dev/null || { rm -rf "$t"; exit 1; };; esac
perl -e '
  my (%glob, %hid, @syms, $cur, $sec, $align) = ();
  $sec = ".text";
  sub num { my $v = shift; $v =~ s/^\s+|\s+$//g; return undef unless $v =~ /^-?(0x[0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/; return $v =~ /^-?0x/i ? (($v =~ /^-/) ? -hex(substr($v,1)) : hex($v)) : ($v =~ /^-?0[0-7]/ ? oct($v) : $v + 0); }
  sub put { my ($n, $v) = @_; die "data outside a label\n" unless $cur; for my $i (0..$n-1) { push @{$cur->{b}}, ($v >> (8*$i)) & 0xff; } }
  sub str { my $s = shift; my @o; while (length $s) { if ($s =~ s/^\\([0-7]{1,3})//) { push @o, oct($1) } elsif ($s =~ s/^\\x([0-9a-fA-F]+)//) { push @o, hex($1) & 0xff } elsif ($s =~ s/^\\(.)//s) { my %e = (n=>10,t=>9,r=>13,"0"=>0,"\\"=>92,"\""=>34,b=>8,f=>12); push @o, exists $e{$1} ? $e{$1} : ord($1) } else { $s =~ s/^(.)//s; push @o, ord($1) } } return @o; }
  open my $f, "<", $ARGV[0] or die;
  while (my $l = <$f>) {
    next if $l =~ /^\s*#/;
    $l =~ s{/\*.*?\*/}{}g; $l =~ s/\s+$//; $l =~ s/^\s+//; next if $l eq "";
    while ($l =~ s/^([A-Za-z_.\$][\w.\$]*):\s*//) {
      my $name = $1;
      die "label outside data\n" unless $sec =~ /^\.(rodata|data|bss)/;
      $cur = { n => $name, b => [], a => $align || 1, ro => scalar($sec =~ /^\.rodata/) }; push @syms, $cur; $align = 0;
    }
    next if $l eq "";
    my ($d, $r) = $l =~ /^(\.[\w.]+)\s*(.*)$/ or die "instruction: $l\n";
    if ($d =~ /^\.(globl|global)$/) { $glob{$_} = 1 for split /\s*,\s*/, $r }
    elsif ($d eq ".hidden") { $hid{$_} = 1 for split /\s*,\s*/, $r }
    elsif ($d =~ /^\.(type|size|file|ident|local|weak|cfi_\w+|addrsig|addrsig_sym)$/) {}
    elsif ($d eq ".section") { ($sec) = $r =~ /^"?([^",\s]+)/ }
    elsif ($d =~ /^\.(rodata|data|bss|text)$/) { $sec = $d }
    elsif ($d =~ /^\.(balign|align)$/) { my ($n) = split /\s*,\s*/, $r; $n = num($n); die "align\n" unless defined $n; $cur && @{$cur->{b}} ? do { push @{$cur->{b}}, 0 while @{$cur->{b}} % $n } : ($align = $n) }
    elsif ($d eq ".p2align") { my ($n) = split /\s*,\s*/, $r; $n = 1 << num($n); $cur && @{$cur->{b}} ? do { push @{$cur->{b}}, 0 while @{$cur->{b}} % $n } : ($align = $n) }
    elsif ($sec =~ /^\.(note|comment|gnu|debug)/) {}
    elsif ($d =~ /^\.(long|int|4byte)$/) { for (split /\s*,\s*/, $r) { my $v = num($_); die "value $_\n" unless defined $v; put(4, $v) } }
    elsif ($d =~ /^\.(byte)$/) { for (split /\s*,\s*/, $r) { my $v = num($_); die "value $_\n" unless defined $v; put(1, $v) } }
    elsif ($d =~ /^\.(short|2byte|value|hword)$/) { for (split /\s*,\s*/, $r) { my $v = num($_); die "value $_\n" unless defined $v; put(2, $v) } }
    elsif ($d =~ /^\.(quad|8byte)$/) { for (split /\s*,\s*/, $r) { my $v = num($_); die "value $_\n" unless defined $v; put(8, $v) } }
    elsif ($d =~ /^\.(zero|skip|space)$/) { my ($n, $v) = split /\s*,\s*/, $r; put(1, defined $v ? num($v) : 0) for 1..num($n) }
    elsif ($d =~ /^\.(ascii|asciz|string)$/) { while ($r =~ /"((?:[^"\\]|\\.)*)"/g) { my @c = str($1); push @c, 0 if $d ne ".ascii"; die "data outside a label\n" unless $cur; push @{$cur->{b}}, @c } }
    else { die "directive $d\n" }
  }
  die "no data\n" unless @syms;
  print "/* wali-elfdata: from ELF data-only assembly */\n";
  for my $s (@syms) {
    my $n = @{$s->{b}} || 1; my $vis = $hid{$s->{n}} ? "__attribute__((visibility(\"hidden\"))) " : "";
    printf "%s%s%sunsigned char %s[%d] __attribute__((aligned(%d), used)) = {", ($glob{$s->{n}} ? "" : "static "), $vis, ($s->{ro} ? "const " : ""), $s->{n}, $n, $s->{a};
    my @b = @{$s->{b}}; @b = (0) unless @b;
    for my $i (0..$#b) { print(($i % 24 ? "" : "\n"), $b[$i], ","); }
    print "\n};\n";
  }
' "$t/s.s" > "$t/s.c" 2>/dev/null || { rm -rf "$t"; exit 1; }
K=(); skip=""
for a in "${P[@]}"; do
  if [ -n "$skip" ]; then skip=""; continue; fi
  case "$a" in -MF|-MT|-MQ) skip=1;; -MD|-MMD|-MP) ;; *) K+=("$a");; esac
done
"$cc" "${K[@]}" -Wno-unused-command-line-argument -x c "$t/s.c"; rc=$?
rm -rf "$t"; exit $rc
EOF
chmod +x bin/wali-elfdata
# `ld -v` as ELF lld answers it, "(compatible with GNU linkers)": libtool decides by that word
# whether the linker can build shared libraries at all (with_gnu_ld) -- without it every -module
# and every shared library stopped at "cannot build a shared library" or got no archive_cmds
# (util-linux's pam module, then libsmartcols.so.1.1.0 never made). The -shared link itself is
# the compiler wrapper's archive.
cat > bin/wali-ld <<EOF
#!/bin/sh
if [ \$# = 1 ]; then case "\$1" in -v|-V|--version|-version)
  v=\$($L/wasm-ld --version) || exit \$?
  case "\$v" in *GNU*) ;; *) v="\$v (compatible with GNU linkers)";; esac
  echo "\$v"; exit 0;; esac; fi
# --help as GNU ld's names its targets: libtool on linux* builds shared libraries only when
# "\$LD --help" says ": supported targets: ... elf" (else ld_shlibs=no -- util-linux's
# pam_lastlog2 "cannot build a shared library", gpm's libgpm.so link with no -shared, R52).
if [ \$# = 1 ] && [ "\$1" = --help ]; then
  $L/wasm-ld --help; rc=\$?
  echo "wali-ld: supported targets: elf32-wasm32 elf64-wasm64 elf"; exit \$rc; fi
args=""
for a in "\$@"; do [ "\$a" = "-nostdlib" ] || args="\$args \$a"; done
exec $L/wasm-ld \$args
EOF
chmod +x bin/wali-ld
# ar: llvm-ar takes GNU ar's operations, but its --version names no GNU, and muon then took it
# for a Solaris ar and called it with no archive name ("an archive name must be specified":
# quickjs-ng's static library). It answers as the GNU-compatible ar it is.
cat > bin/wali-ar <<EOF
#!/bin/sh
if [ \$# = 1 ]; then case "\$1" in --version|-V)
  $L/llvm-ar --version || exit \$?
  echo "(GNU ar compatible: the GNU Binutils ar interface of the Free Software Foundation)"; exit 0;; esac; fi
exec $L/llvm-ar "\$@"
EOF
chmod +x bin/wali-ar
# BSD headers musl leaves out and Alpine adds with bsd-compat-headers: sys/queue.h (the
# runner's glibc copy, BSD-licensed, self-contained) and a minimal sys/cdefs.h shim.
mkdir -p $S/include/sys
# musl names reserved struct members __unused (bits/stat.h: "long __unused[3]"), the BSD macro
# for __attribute__((unused)) that sys/cdefs.h and libbsd define: any file with both stops at
# "expected member name" (tar's gnulib, libbsd's setmode.c, R52). glibc calls them
# __glibc_reserved; here __wali_reserved (padding, never read).
grep -rl '__unused\[' $S/include 2>/dev/null | while read -r h; do sed -i 's/\b__unused\[/__wali_reserved[/g' "$h"; done
# RELR relocations (musl 1.2.4's elf.h has them; this sysroot's musl is older): elfutils' gelf.h
# uses Elf64_Relr, and glib's gresource tool includes it (R53).
if [ -f $S/include/elf.h ] && ! grep -q 'Elf64_Relr' $S/include/elf.h; then
  cat >> $S/include/elf.h <<'RELR'
#ifndef _WALI_ELF_RELR
#define _WALI_ELF_RELR
typedef Elf32_Word Elf32_Relr;
typedef Elf64_Xword Elf64_Relr;
#ifndef SHT_RELR
#define SHT_RELR 19
#endif
#ifndef DT_RELRSZ
#define DT_RELRSZ 35
#define DT_RELR 36
#define DT_RELRENT 37
#endif
#endif
RELR
fi
# libbsd's queue.h (full BSD set: TAILQ_FOREACH_SAFE...) when the host has libbsd-dev,
# else glibc's, which lacks the _SAFE iterators.
if [ ! -f $S/include/sys/queue.h ]; then
  if [ -f /usr/include/bsd/sys/queue.h ]; then sed 's|#include <bsd/sys/cdefs.h>|#include <sys/cdefs.h>|' /usr/include/bsd/sys/queue.h > $S/include/sys/queue.h
  else cp /usr/include/$(gcc -print-multiarch 2>/dev/null || echo x86_64-linux-gnu)/sys/queue.h $S/include/sys/queue.h; fi
fi
[ -f $S/include/sys/tree.h ] || { [ -f /usr/include/bsd/sys/tree.h ] && sed 's|#include <bsd/sys/cdefs.h>|#include <sys/cdefs.h>|' /usr/include/bsd/sys/tree.h > $S/include/sys/tree.h; } || true
[ -f $S/include/sys/cdefs.h ] || cat > $S/include/sys/cdefs.h <<'EOF'
/* walios farm: the BSD <sys/cdefs.h> macros old code expects (what Alpine's
   bsd-compat-headers provides; musl deliberately ships no cdefs.h). */
#ifndef _SYS_CDEFS_H
#define _SYS_CDEFS_H
#ifdef __cplusplus
# define __BEGIN_DECLS extern "C" {
# define __END_DECLS }
#else
# define __BEGIN_DECLS
# define __END_DECLS
#endif
#define __THROW
#define __NTH(fct) fct
#define __P(args) args
#define __PMT(args) args
#define __CONCAT(x,y) x ## y
#define __STRING(x) #x
#define __ptr_t void *
#define __long_double_t long double
#define __attribute_malloc__ __attribute__((__malloc__))
#define __attribute_pure__ __attribute__((__pure__))
#define __attribute_const__ __attribute__((__const__))
#define __attribute_used__ __attribute__((__used__))
#define __attribute_noinline__ __attribute__((__noinline__))
#define __attribute_deprecated__ __attribute__((__deprecated__))
#define __wur __attribute__((__warn_unused_result__))
#define __nonnull(params) __attribute__((__nonnull__ params))
#define __unused __attribute__((__unused__))
#define __dead2 __attribute__((__noreturn__))
#define __dead __attribute__((__noreturn__))
#define __packed __attribute__((__packed__))
#define __aligned(x) __attribute__((__aligned__(x)))
#define __predict_true(e) __builtin_expect(!!(e), 1)
#define __predict_false(e) __builtin_expect(!!(e), 0)
#define __offsetof(type, field) __builtin_offsetof(type, field)
#define __containerof(x, s, m) ((s *)((char *)(x) - __offsetof(s, m)))
#define __DEQUALIFY(type, var) ((type)(__UINTPTR_TYPE__)(const volatile void *)(var))
#define __DECONST(type, var) ((type)(__UINTPTR_TYPE__)(const void *)(var))
#endif
EOF
# libwali-farm.a: the glibc-isms musl leaves out (error(), closefrom()), the three-argument
# main bridge and musl's cancellation labels (see build/compiler/shim/*.c). An archive, so each
# member links only where something needs it; it goes before -lc on every link.
if [ ! -f $S/lib/libwali-farm.a ]; then
  for c in "$HERE"/shim/*.c; do
    $L/clang $TGT --sysroot=$S -nostdlibinc -isystem $S/include -D_GNU_SOURCE       -O2 -mllvm -wasm-enable-sjlj -fwasm-exceptions -matomics -mbulk-memory -mexception-handling -pthread       -c "$c" -o "$S/lib/farm-$(basename "${c%.c}").o"
  done
  $L/llvm-ar rcs $S/lib/libwali-farm.a $S/lib/farm-*.o
fi
# libwali-sideunwind.a: a side module's own landing-pad context (build/compiler/shim-side/unwind-side.c),
# for C++ exceptions caught inside a C module; PIC like every side-module object.
if [ ! -f $S/lib/libwali-sideunwind.a ]; then
  $L/clang $TGT --sysroot=$S -nostdlibinc -isystem $S/include -O2 -fPIC -fwasm-exceptions -matomics -mbulk-memory -mexception-handling -pthread \
    -c "$HERE"/shim-side/unwind-side.c -o $S/lib/unwind-side.o
  $L/llvm-ar rcs $S/lib/libwali-sideunwind.a $S/lib/unwind-side.o
fi
# libwali-sidenothreads.a: pthread_create -> EAGAIN for modules of runtimes without threads
# (build/compiler/shim-side/nothreads-side.c).
if [ ! -f $S/lib/libwali-sidenothreads.a ]; then
  $L/clang $TGT --sysroot=$S -nostdlibinc -isystem $S/include -O2 -fPIC -matomics -mbulk-memory -pthread \
    -c "$HERE"/shim-side/nothreads-side.c -o $S/lib/nothreads-side.o
  $L/llvm-ar rcs $S/lib/libwali-sidenothreads.a $S/lib/nothreads-side.o
fi
if [ ! -f $S/lib/libwali-sidedladdr.a ]; then
  $L/clang $TGT --sysroot=$S -nostdlibinc -isystem $S/include -O2 -fPIC -matomics -mbulk-memory -pthread \
    -c "$HERE"/shim-side/dladdr-side.c -o $S/lib/dladdr-side.o
  $L/llvm-ar rcs $S/lib/libwali-sidedladdr.a $S/lib/dladdr-side.o
fi
if [ ! -f $S/lib/libwali-sideprogname.a ]; then
  $L/clang $TGT --sysroot=$S -nostdlibinc -isystem $S/include -O2 -fPIC -matomics -mbulk-memory -pthread     -c "$HERE"/shim-side/progname-side.c -o $S/lib/progname-side.o
  $L/llvm-ar rcs $S/lib/libwali-sideprogname.a $S/lib/progname-side.o
fi
# closefrom(), glibc 2.34+'s declaration (libwali-farm.a defines it): xapian-core calls it once
# configure's link test finds it.
grep -q closefrom $S/include/unistd.h || printf '\n#ifndef _WALI_CLOSEFROM\n#define _WALI_CLOSEFROM\n#ifdef __cplusplus\nextern "C"\n#endif\nvoid closefrom(int);\n#endif\n' >> $S/include/unistd.h
[ -f $S/include/error.h ] || cat > $S/include/error.h <<'EOF'
/* glibc <error.h>, implemented by libwali-farm.a (build/compiler/shim/error.c). */
#ifndef _ERROR_H
#define _ERROR_H
#ifdef __cplusplus
extern "C" {
#endif
void error(int status, int errnum, const char *format, ...);
void error_at_line(int status, int errnum, const char *filename, unsigned int linenum, const char *format, ...);
extern void (*error_print_progname)(void);
extern unsigned int error_message_count;
extern int error_one_per_line;
#ifdef __cplusplus
}
#endif
#endif
EOF
# OpenSSL is in the sysroot (libssl.a, libcrypto.a, include/openssl) but has no .pc files,
# so pkg-config-driven configures did not find it. Compiler default paths, so no flags.
mkdir -p $S/lib/pkgconfig
for pc in openssl:"-lssl -lcrypto" libssl:"-lssl" libcrypto:"-lcrypto"; do
  printf 'Name: %s
Description: OpenSSL (walios sysroot)
Version: 3.0.0
Libs: %s
Cflags:
' "${pc%%:*}" "${pc#*:}" > $S/lib/pkgconfig/${pc%%:*}.pc
done
# musl keeps crypt/resolv/util/... in libc; their -l names exist as empty archives (as in musl).
# libatomic too: wasm atomics are instructions, and glib's meson asks for -latomic (R51).
# intl too: musl's libc has gettext (Alpine's -lintl comes from gettext; procps-ng's LIBS).
for l in crypt resolv util xnet atomic intl; do [ -f $S/lib/lib$l.a ] || $L/llvm-ar rcs $S/lib/lib$l.a; done
# -lstdc++ (Alpine's C++ runtime): here libc++ with libc++abi, one archive (elfutils' configure
# looks for __cxa_demangle in it).
if [ ! -f $S/lib/libstdc++.a ] && [ -f $S/lib/libc++.a ]; then
  $L/llvm-ar rcs $S/lib/libstdc++.a
  for x in c++ c++abi; do [ -f $S/lib/lib$x.a ] && $L/llvm-ar qL $S/lib/libstdc++.a $S/lib/lib$x.a; done
  $L/llvm-ar s $S/lib/libstdc++.a
fi
# Recipes and Makefiles that call cc/gcc/c++ directly get the WALI compiler; tools built to
# run during the build use CC_FOR_BUILD/BUILD_CC/HOSTCC, which build-one.sh points at gcc.
for n in cc gcc; do ln -sf wali-cc bin/$n; done
for n in c++ g++; do ln -sf wali-c++ bin/$n; done
# Alpine helpers some recipes call: cmake3.5 (cmake with the 3.5 policy floor), and doc/ELF
# tools the farm does not need (scdoc writes man pages, scanelf audits ELF -- no-ops here).
cat > bin/cmake3.5 <<'EOF'
#!/bin/sh
case "$1" in --build|--install|-E|-P) exec cmake "$@";; esac
exec cmake -DCMAKE_POLICY_VERSION_MINIMUM=3.5 "$@"
EOF
printf '#!/bin/sh
cat >/dev/null
' > bin/scdoc
printf '#!/bin/sh
exit 0
' > bin/scanelf
# strip / install -s: a no-op that still honours -o. llvm-strip drops custom sections, the
# wali.abi marker among them, and the kernel then runs an ILP32 program as the other ABI.
cat > bin/wali-strip <<'EOF'
#!/bin/sh
o=""; f=""
while [ $# -gt 0 ]; do case "$1" in -o) o=$2; shift;; -o*) o=${1#-o};; -*) ;; *) f=$1;; esac; shift; done
[ -n "$o" ] && [ -n "$f" ] && [ "$o" != "$f" ] && cp -f "$f" "$o"
exit 0
EOF
ln -sf wali-strip bin/strip
chmod +x bin/cmake3.5 bin/scdoc bin/scanelf bin/wali-strip

# meson: a cross file, and abuild-meson (Alpine's wrapper around `meson setup`).
cat > wali.meson <<EOF
[binaries]
c = '$TC/bin/wali-cc'
cpp = '$TC/bin/wali-c++'
$( [ -x "$TC/flang/bin/wali-gfortran" ] && echo "fortran = '$TC/flang/bin/wali-gfortran'" )
ar = '$L/llvm-ar'
strip = '$TC/bin/wali-strip'
nm = '$L/llvm-nm'
pkg-config = 'pkg-config'
# (python.find_installation() otherwise takes the interpreter meson runs under: the runner's
# system 3.12, which has no Python.h -- py3-dbus in R56. setup-python's 3.14 is first on PATH.)
python = 'python3'
# (cc.run() checks, and the sanity check, run the wasm program on the build machine: farm-wave.yml)
exe_wrapper = '/usr/local/bin/wali-run'
[host_machine]
system = 'linux'
cpu_family = 'wasm32'
cpu = 'wasm32'
endian = 'little'
[properties]
needs_exe_wrapper = true
# (numpy: clang's wasm32 long double is IEEE binary128)
longdouble_format = 'IEEE_QUAD_LE'
EOF
cat > bin/abuild-meson <<EOF
#!/bin/bash
# The recipe's own library-type/LTO/PIE choices give way to the farm's (static, no LTO).
A=()
# GObject introspection data is made by running g-ir-scanner against the just-built (wasm)
# libraries, and nothing on walios reads it: a recipe's introspection=enabled/true is turned off.
for a in "\$@"; do case "\$a" in -Ddefault_library=*|--default-library=*|-Db_lto=*|-Db_pie=*|-Db_staticpic=*) ;;
  -Dintrospection=enabled) A+=(-Dintrospection=disabled);; -Dintrospection=true) A+=(-Dintrospection=false);;
  *) A+=("\$a");; esac; done
set -- "\${A[@]}"
exec meson setup --cross-file $TC/wali.meson --prefix=/usr --libdir=/usr/lib --libexecdir=/usr/libexec \
  --bindir=/usr/bin --sbindir=/usr/sbin --includedir=/usr/include --datadir=/usr/share --mandir=/usr/share/man \
  --sysconfdir=/etc --localstatedir=/var --buildtype=plain --default-library=static --wrap-mode=nodownload \
  -Db_lto=false -Db_pie=false -Db_staticpic=true "\$@"
# (b_staticpic=true: with it false meson refuses a recipe's explicit shared_library() over a
#  static helper -- linux-pam; the wrapper drops -fPIC anyway, outside WALI_SIDE builds.)
EOF
chmod +x bin/abuild-meson
# A recipe calling `meson setup` directly (glib) would get a NATIVE build, whose sanity check
# runs a compiled wasm test program and stops ("Executables created by c compiler ... are
# not runnable"). This meson, first on PATH, adds the cross file when the call has none.
cat > bin/meson <<EOF
#!/bin/bash
real=""; IFS=:
for d in \$PATH; do [ "\$d" = "$TC/bin" ] && continue; [ -x "\$d/meson" ] && { real="\$d/meson"; break; }; done
unset IFS
# a package that brings its own meson (numpy's vendored-meson, with its "features" module)
# keeps it: meson-python passes the source dir to setup and runs later steps in a build dir
# inside it
for d in "\$@" "\$PWD" "\$(dirname "\$PWD")"; do
  [ -f "\$d/vendored-meson/meson/meson.py" ] && { real="python3 \$d/vendored-meson/meson/meson.py"; break; }; done
[ -n "\$real" ] || { echo "meson: not installed" >&2; exit 127; }
if [ "\$1" = setup ]; then
  # Alpine builds offline (abuild-meson: --wrap-mode=nodownload): a dependency the recipe does not
  # list is disabled, not fetched and built as a subproject (glib's bootstrap fetched sysprof).
  W=--wrap-mode=nodownload; case " \$* " in *" --wrap-mode"*) W=;; esac
  case " \$* " in *" --cross-file"*) shift; exec \$real setup \$W "\$@";; *) shift; exec \$real setup --cross-file $TC/wali.meson \$W "\$@";; esac
fi
exec \$real "\$@"
EOF
chmod +x bin/meson
# cmake: CMAKE_TOOLCHAIN_FILE (env) is honoured by cmake >= 3.21.
cat > wali.cmake <<EOF
set(CMAKE_SYSTEM_NAME Linux)
set(CMAKE_SYSTEM_PROCESSOR wasm32)
# try_run() and check_c_source_runs() run the wasm program on the build machine (farm-wave.yml's
# wali-run), instead of failing as an unanswered cross-compile run.
set(CMAKE_CROSSCOMPILING_EMULATOR /usr/local/bin/wali-run)
set(CMAKE_C_COMPILER $TC/bin/wali-cc)
set(CMAKE_CXX_COMPILER $TC/bin/wali-c++)
$( [ -x "$TC/flang/bin/wali-gfortran" ] && echo "set(CMAKE_Fortran_COMPILER $TC/flang/bin/wali-gfortran)" )
set(CMAKE_AR $L/llvm-ar CACHE FILEPATH "")
set(CMAKE_RANLIB $L/llvm-ranlib CACHE FILEPATH "")
# The farm's overlay of already-built deps (build-one.sh exports WALI_OVERLAY), so
# find_package/find_library see them as well as the sysroot.
set(CMAKE_FIND_ROOT_PATH $S \$ENV{WALI_OVERLAY} \$ENV{WALI_OVERLAY}/usr)
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY BOTH)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE BOTH)
# Config packages (find_package's <Name>Config.cmake) only from the sysroot and overlay: the
# runner's own /usr/lib/llvm-17/cmake is an x86 LLVM (clang2x/lld2x/lldb built against its
# headers and AddLLVM.cmake and failed).
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "")
# Not ELF: cmake cannot rewrite RPATHs at install time, and walios binaries are static anyway.
set(CMAKE_SKIP_RPATH ON CACHE BOOL "")
set(CMAKE_BUILD_WITH_INSTALL_RPATH ON CACHE BOOL "")
set(CMAKE_POSITION_INDEPENDENT_CODE OFF CACHE BOOL "")
EOF
echo "toolchain ready: $TC (LLVM $LLVM_VER, sysroot $TAG, extras $XTAG)"
