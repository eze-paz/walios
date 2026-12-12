#!/bin/bash
# Does the LLVM release the farm uses carry flang, and can it emit wasm32 objects?
set -uo pipefail
V=22.1.3; P=LLVM-$V-Linux-X64; W=${RUNNER_TEMP:-/tmp}/fp; mkdir -p "$W" && cd "$W"
curl -sSfL --retry 8 --retry-all-errors -o llvm.tar.xz https://github.com/llvm/llvm-project/releases/download/llvmorg-$V/$P.tar.xz
echo "== flang files in the release"; tar tJf llvm.tar.xz | grep -iE 'flang|fortran|/f18|\.mod$' | head -80
tar tJf llvm.tar.xz | grep -ciE 'flang' || true
tar xJf llvm.tar.xz --wildcards "$P/bin/flang*" "$P/bin/clang*" "$P/bin/wasm-ld" "$P/bin/lld" "$P/bin/llvm-nm" "$P/bin/llvm-objdump" "$P/lib/clang/*" "$P/include/flang/*" "$P/lib/libflang*" "$P/lib/clang/*/lib/*" 2>&1 | tail -3
B=$PWD/$P/bin; ls -la $B | head -30; $B/flang --version || exit 0
cat > hello.f90 <<'F'
module m
  implicit none
contains
  function dot(a, b) result(s)
    real(8), intent(in) :: a(:), b(:)
    real(8) :: s
    s = sum(a * b)
  end function
end module
program hello
  use m
  implicit none
  real(8), allocatable :: x(:)
  integer :: i
  character(len=20) :: str
  allocate(x(10))
  x = [(real(i, 8), i = 1, 10)]
  write(str, '(F10.3)') dot(x, x)
  print *, 'hello from fortran', dot(x, x), trim(adjustl(str))
  print '(A,I0)', 'size=', size(x)
end program
F
cat > f77.f <<'F'
      SUBROUTINE DAXPYX(N,DA,DX,DY)
      INTEGER N,I
      DOUBLE PRECISION DA,DX(*),DY(*)
      DO 10 I = 1,N
        DY(I) = DY(I) + DA*DX(I)
   10 CONTINUE
      RETURN
      END
F
for T in wasm32-unknown-emscripten wasm32-unknown-linux-musl wasm32-unknown-unknown wasm32-wasip1 wasm32-unknown-linux-muslwali; do
  for src in hello.f90 f77.f; do
    echo "== $T $src"; rm -f o.o o.ll
    $B/flang --target=$T -O2 -c $src -o o.o 2>&1 | head -12
    [ -f o.o ] && { file o.o; $B/llvm-nm o.o | head -40; }
    $B/flang --target=$T -O2 -S -emit-llvm $src -o o.ll 2>&1 | head -6
    [ -f o.ll ] && { grep -E '^target|^declare' o.ll | head -30; }
  done
done
echo "== fPIC"; $B/flang --target=wasm32-unknown-emscripten -fPIC -O2 -c hello.f90 -o pic.o 2>&1 | head; [ -f pic.o ] && $B/llvm-objdump -h pic.o | head -20
echo "== fc1 help (targets)"; $B/flang -fc1 -version 2>&1 | head -5; $B/flang --print-targets 2>&1 | grep -i wasm
