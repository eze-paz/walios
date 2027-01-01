#!/usr/bin/env bash
# Build blink.wasm: Blink (github.com/jart/blink), an x86-64 Linux user-mode emulator, for
# walios. It runs unmodified x86-64 Linux programs (static or dynamic, with their own
# ld.so/libc) as one walios process: no VM, no guest kernel; guest system calls become
# walios system calls.
#
#   build.sh [workdir]   -> <workdir>/blink.wasm, <workdir>/blink-config.log
#   BLINK_XCFLAGS / BLINK_OUT: extra C flags and output name, for speed A/B variants
#
# Toolchain: $WALI_TC (a farm toolchain dir) or one set up in <workdir>/tc by
# build/compiler/toolchain.sh. Blink's ./configure compiles AND runs probe programs, so the
# host must run wasm (binfmt_misc -> tests/host/host.js, as the farm runners do).
#
# First milestone settings:
#  - 32-bit host mode (Blink's own page tables + TLB, its armv7/i386 path): no linear
#    memory, which would need a 64-bit host address space;
#  - no JIT (Blink's JIT writes native x86-64/aarch64 code; a wasm back end is later work);
#  - no guest fork: the walios sysroot turns fork() into a vfork macro, which would break
#    Blink's fork-the-emulator approach. Guest fork()/clone without CLONE_VM fails until
#    this is solved (threads work: they are host pthreads).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
R=$(realpath -m "${1:-$HOME/blink-wali-build}")
mkdir -p "$R" && cd "$R"

# Our fork (github.com/eze-paz/blink, branch walios = upstream jart/blink + walios fixes).
# BLINK_REF may be overridden with a branch name or commit to try unpinned work.
BLINK_REPO=https://github.com/eze-paz/blink.git
BLINK_REF=04c2f0e3a5a10b7983df0f3962e88ae4a153d72a
WALIOS_REF=main

# ---- toolchain ----
if [ -z "${WALI_TC:-}" ]; then
  if [ ! -d walios-farm ]; then
    git clone -q --depth 1 --branch $WALIOS_REF --filter=blob:none --sparse https://github.com/eze-paz/walios.git walios-farm
    git -C walios-farm sparse-checkout set build
  fi
  bash walios-farm/build/compiler/toolchain.sh "$R/tc" >tc.log 2>&1
  WALI_TC=$R/tc
fi
source "$WALI_TC/env.sh"

# This sysroot's libc prints "== Detached Thread End: unmapself TBD" on stdout whenever a detached
# thread ends (wali-musl pthread_create.c). Every guest thread is one, so the line landed in the
# guest's own output (go build shows whatever its compiler prints). An empty string instead.
perl -0777 -pi -e 's/== (Detached Thread End: unmapself TBD)/\0= $1/' "$WALI_SYSROOT/lib/libc.a"

# ---- source ----
if [ ! -d blink ]; then
  git init -q blink
  git -C blink fetch -q --depth 1 "$BLINK_REPO" "$BLINK_REF"
  git -C blink checkout -q FETCH_HEAD
fi
cd blink
git reset -q --hard && git clean -qfdx

# ---- configure + build ----
# uname -m on the runner says x86_64, which makes configure think the host JIT is possible:
# --disable-jit settles it. Probe programs run through binfmt (wali-run).
# Speed (bench 2026-12-04, CoolProp import on the runner): lock-free 64-bit atomics 753 -> 696 s,
# 8192-slot decoded-instruction cache -> 521 s (1024 now: with the block cache only decoding uses it, 320 KB per thread), block cache (decoded straight-line runs) -> 344 s.
# The TLB at 1024 entries is a small extra. Block cache caveat: stores into code pages go unseen.
BLINK_SPEED="-DBLINK_ICACHE_ENTRIES=1024 -DBLINK_WINDOW -DBLINK_MEMDEF=1273 -DBLINK_BLOCKCACHE -DBLINK_TLB_ENTRIES=1024"
# The translator (fork blink/wasmjit.c): hot blocks become wasm, compiled by the host (walios kernel
# walijitImports, tests/host/host.js jit*); chained exits. CoolProp import on the runner ~40 s vs ~300 s
# interpreted. Not BLINK_WINDOW: its 1 GB guest window is in every x86 process, and an asyncify fork
# copies all of it. -DBLINK_NOJIT (bench variants) builds the interpreter only.
case " ${BLINK_XCFLAGS:-} " in *BLINK_NOJIT*) ;; *) BLINK_SPEED="$BLINK_SPEED -DBLINK_WASMJIT -DBLINK_JITCHAIN" ;; esac
# Guest fork: -D__WALI_ASYNCIFY_FORK links musl's real fork() (build/compiler/sysroot32), and the
# asyncify pass below lets the kernel's SYS_fork unwind, copy and rewind blink.wasm, as for
# perl and the shells (build/workarounds/asyncify-fork.txt). The libc default, a vfork-protocol macro,
# cannot work here: Blink's Fork() returns into the emulator loop before the child execs.
CC="$CC" AR="$AR" CFLAGS="-O2 -D__WALI_ASYNCIFY_FORK $BLINK_SPEED ${BLINK_XCFLAGS:-}" UOPFLAGS="-O2 -D__WALI_ASYNCIFY_FORK $BLINK_SPEED ${BLINK_XCFLAGS:-}" \
  ./configure --disable-jit --disable-metal \
  > ../configure.log 2>&1 || { tail -n 80 ../configure.log; cat config.log 2>/dev/null | tail -n 120; exit 1; }
cp config.log ../blink-config.log 2>/dev/null || true
# Probes that fail only because the build host (node host.js) lacks them, not walios:
# threads (walios has pthreads in libc; host.js has no thread support).
sed -i 's|^#define DISABLE_THREADS|// #define DISABLE_THREADS|' config.h
grep -q '^// #define DISABLE_THREADS' config.h || { echo "config.h: threads toggle not found" >&2; exit 1; }
# fork: the probe forks under host.js, which has no fork; walios has it (asyncify, below).
sed -i 's|^// *#define HAVE_FORK$|#define HAVE_FORK|' config.h
grep -q '^#define HAVE_FORK$' config.h || { echo "config.h: HAVE_FORK not set" >&2; grep -n FORK config.h >&2; exit 1; }
grep -E "yes$|no$" ../configure.log | sed 's/^/configure: /' || true
make -j"$(nproc)" o//blink/blink > ../build.log 2>&1 || { tail -n 80 ../build.log; exit 1; }
# Asyncify only the fork path. Direct callers of SYS_fork (musl fork, Fork, SysFork/SysVfork/
# SysClone, OpSyscall) are found by the analysis; the dispatcher reaches OpSyscall through the
# opcode table (an indirect call, ignored for speed), so it is listed and its callers up to
# main are added by propagation. Every other instruction handler stays uninstrumented.
# -DBLINK_BLOCKCACHE dispatches through BlockDispatch (also an indirect caller of OpSyscall).
ASYNC_EXTRA=; case " $BLINK_SPEED ${BLINK_XCFLAGS:-} " in *BLINK_BLOCKCACHE*) ASYNC_EXTRA=,BlockDispatch ;; esac
# A guest thread may fork too (Go and Rust start every program from one): the unwind has to go
# through musl's thread entry, which calls OnSpawn through a pointer. Uninstrumented, it went on
# as if OnSpawn had returned: the thread ended and the program waited for it forever.
ASYNC_EXTRA=$ASYNC_EXTRA,__wasm_thread_start_libc_C
for f in JitlessDispatch OpSyscall Fork ${ASYNC_EXTRA//,/ }; do
  "$WALI_TC/binaryen/bin/wasm-opt" o//blink/blink --print 2>/dev/null | grep -q "^ *(func \$$f " || echo "warning: $f not found by name (inlined?)" >&2
done
ASYNC=(--asyncify --pass-arg=asyncify-imports@wali.SYS_fork
  --pass-arg=asyncify-ignore-indirect --pass-arg=asyncify-propagate-addlist
  --pass-arg=asyncify-addlist@JitlessDispatch,ExecuteInstruction,Actor,Blink${ASYNC_EXTRA})
# -DBLINK_NOASYNC (bench only): no asyncify, so no guest fork; measures what asyncify costs.
case " ${BLINK_XCFLAGS:-} " in *BLINK_NOASYNC*) ASYNC=() ;; esac
"$WALI_TC/binaryen/bin/wasm-opt" "${ASYNC[@]}" \
  -O2 -g o//blink/blink -o o//blink/blink.async   # -g: keep function names, so a trap's stack is readable
echo "blink asyncify: $(stat -c %s o//blink/blink) -> $(stat -c %s o//blink/blink.async) bytes"
"$WALI_LLVM/llvm-strip" --strip-debug -o "../${BLINK_OUT:-blink.wasm}" o//blink/blink.async
cd ..
ls -l "${BLINK_OUT:-blink.wasm}"
