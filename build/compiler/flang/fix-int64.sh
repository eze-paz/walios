#!/bin/bash
# fix-int64.sh <llvm-project source>: the 64-bit integer fix on top of r-wasm's flang patches.
#
# r-wasm's "Use i32 for long in MLIR" makes the compiler's model of the C++ types `long` and
# `unsigned long` 32 bits wide (right for wasm32, where they are 32-bit). But the compiler runs
# on x86-64 Linux, where std::int64_t IS long and std::uint64_t IS unsigned long, so every
# runtime argument or result declared std::int64_t / std::uint64_t became i32 as well:
# PRINT of an INTEGER(8), INQUIRE keywords, SIZE/COUNT results, INTEGER(8) reductions...
# (`print *, 5000000000_8` printed 705032704).
#
# Fix: the runtime API headers say `long long` / `unsigned long long` instead. For the runtime
# (built for wasm32, where int64_t is long long) nothing changes; for the compiler they are now
# their own 64-bit types, while std::size_t / std::intptr_t (unsigned long / long) stay 32-bit.
set -euo pipefail
cd "$1"
grep -rlE 'std::u?int64_t' flang/include/flang/Runtime | while read -r f; do
  sed -i -E 's/std::int64_t/long long/g; s/std::uint64_t/unsigned long long/g' "$f"
done
sed -i -E 's/OPERATION_MODEL\(std::int64_t\)/OPERATION_MODEL(long long)/; s/OPERATION_MODEL\(std::uint64_t\)/OPERATION_MODEL(unsigned long long)/' \
  flang/include/flang/Optimizer/Builder/Runtime/RTBuilder.h
! grep -rnE 'std::u?int64_t' flang/include/flang/Runtime
grep -c 'OPERATION_MODEL(\(unsigned \)\?long long)' flang/include/flang/Optimizer/Builder/Runtime/RTBuilder.h
