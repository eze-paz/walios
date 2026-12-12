#!/bin/bash
# Fortran spike, part 2: real Fortran code through wali-gfortran.
#   reference BLAS + LAPACK 3.12.1 (about 2,000 Fortran files) -> a Fortran test program
#   MUMPS 5 (Fortran 90 + C, coin-or's ThirdParty-Mumps build) -> Ipopt 3.14 -> its hs071 example
# Sourced by build.sh: W, OUT, HERE, the toolchain env (CC, CXX, CMAKE_TOOLCHAIN_FILE) are set.
FC=$W/fl/bin/wali-gfortran; PRE=$W/pre; mkdir -p "$PRE"
export FC F77=$FC F90=$FC

step "wrapper"
cp "$HERE/wali-gfortran" "$FC" && cp "$HERE/wali-fclink" "$HERE/wali-fixsig" "$W/fl/bin/" && chmod +x "$W"/fl/bin/wali-* && $FC --version | head -2
"$W/fl/bin/flang" --target=wasm32-unknown-emscripten -S -emit-llvm hello.f90 -o - | grep -n "OutputInteger64\|OutputInteger32" | head -6
$FC -O2 hello.f90 lin.f -o "$OUT/hello-wrap.wasm" 2>&1 | head -10; ls -la "$OUT/hello-wrap.wasm"

step "reference BLAS + LAPACK"
curl -sSfL --retry 6 -o lapack.tgz https://github.com/Reference-LAPACK/lapack/archive/refs/tags/v3.12.1.tar.gz && tar xzf lapack.tgz
# (its Makefile build: cmake's FortranCInterface detection reads symbol names out of a linked
# test binary, and a linked wasm program has none -- "Failed to recognize symbols")
mkdir -p "$PRE/lib"
( cd lapack-3.12.1 && cp make.inc.example make.inc &&
  t0=$SECONDS &&
  make -j4 blaslib lapacklib FC="$FC" FFLAGS="-O2" FFLAGS_DRV="-O2" FFLAGS_NOOPT="-O0" LDFLAGS= \
       AR="$WALI_LLVM/llvm-ar" ARFLAGS=cr RANLIB="$WALI_LLVM/llvm-ranlib" TIMER=INT_CPU_TIME > "$OUT/lapack-build.log" 2>&1
  echo "build rc $? in $((SECONDS - t0)) s"; grep -E 'error' "$OUT/lapack-build.log" | sort | uniq -c | sort -rn | head -20; tail -3 "$OUT/lapack-build.log"
  ls -la *.a; cp librefblas.a "$PRE/lib/libblas.a"; cp liblapack.a "$PRE/lib/liblapack.a" )
"$WALI_LLVM/llvm-ar" t "$PRE/lib/liblapack.a" | wc -l
$FC -O2 lapack_t.f90 -L"$PRE/lib" -llapack -lblas -o "$OUT/lapack_t.wasm" 2>&1 | head -20; ls -la "$OUT/lapack_t.wasm"

step "MUMPS (coin-or ThirdParty-Mumps)"
git clone -q --depth=1 -b stable/3.0 https://github.com/coin-or-tools/ThirdParty-Mumps tpm && cd tpm && ./get.Mumps > "$OUT/mumps-get.log" 2>&1; echo "get rc $?"
./configure --host=wasm32-unknown-linux-musl --build=x86_64-pc-linux-gnu --prefix="$PRE" --disable-shared --enable-static \
  --with-lapack-lflags="-L$PRE/lib -llapack -lblas" --without-metis --disable-openmp \
  CC="$CC" FC="$FC" F77="$FC" CFLAGS="-O2" FCFLAGS="-O2" FFLAGS="-O2" > "$OUT/mumps-configure.log" 2>&1; echo "configure rc $?"
tail -25 "$OUT/mumps-configure.log"
t0=$SECONDS; make -j4 > "$OUT/mumps-make.log" 2>&1; echo "make rc $? in $((SECONDS - t0)) s"; grep -E 'error|Error' "$OUT/mumps-make.log" | head -30; tail -5 "$OUT/mumps-make.log"
make install >> "$OUT/mumps-make.log" 2>&1; echo "install rc $?"; ls -la "$PRE/lib" | head -12
cp config.log "$OUT/mumps-config.log" 2>/dev/null; cd "$W"

step "Ipopt"
curl -sSfL --retry 6 -o ipopt.tgz https://github.com/coin-or/Ipopt/archive/refs/tags/releases/3.14.17.tar.gz && tar xzf ipopt.tgz && cd Ipopt-releases-3.14.17
PKG_CONFIG_PATH="$PRE/lib/pkgconfig" ./configure --host=wasm32-unknown-linux-musl --build=x86_64-pc-linux-gnu --prefix="$PRE" --disable-shared --enable-static \
  --with-lapack-lflags="-L$PRE/lib -llapack -lblas" --without-hsl --without-asl --without-spral --disable-java --disable-linear-solver-loader --disable-sipopt \
  CC="$CC" CXX="$CXX" F77="$FC" FC="$FC" CXXFLAGS="-O2" CFLAGS="-O2" > "$OUT/ipopt-configure.log" 2>&1; echo "configure rc $?"
tail -30 "$OUT/ipopt-configure.log"
t0=$SECONDS; make -j4 > "$OUT/ipopt-make.log" 2>&1; echo "make rc $? in $((SECONDS - t0)) s"; grep -E 'error|Error' "$OUT/ipopt-make.log" | head -30; tail -5 "$OUT/ipopt-make.log"
make install >> "$OUT/ipopt-make.log" 2>&1; echo "install rc $?"
cp config.log "$OUT/ipopt-config.log" 2>/dev/null
"$W/fl/bin/wali-fclink" $CXX -O2 -I"$PRE/include/coin-or" examples/hs071_cpp/hs071_main.cpp examples/hs071_cpp/hs071_nlp.cpp \
  -L"$PRE/lib" -lipopt -lcoinmumps -llapack -lblas "$W/fl/wasm/lib/libflang_rt.runtime.a" -lm -o "$OUT/hs071.wasm" 2>&1 | grep -v "neither Wasm object\|^>>>\|^$" | head -30
ls -la "$OUT/hs071.wasm"; cd "$W"
