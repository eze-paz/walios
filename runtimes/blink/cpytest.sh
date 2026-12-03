#!/usr/bin/env bash
# CPython test parity: the numeric/text test modules, run by the system python3 natively and under
# native Blink -m (JIT, no linear memory: like blink.wasm, and avoids its mmap crisis). Any test that passes
# natively and fails under Blink is an emulation bug.
#   cpytest.sh <blink-native-jit>
set -uo pipefail
J=$(realpath "$1")
T="test_math test_float test_cmath test_complex test_fractions test_statistics test_struct test_long
   test_int test_strtod test_random test_bisect test_json test_re test_bytes test_unicode test_format
   test_time test_datetime test_decimal test_hashlib test_zlib test_array test_itertools"
W=$(mktemp -d); cd "$W"
python3 -m test -j4 --timeout 600 $T > native.log 2>&1; echo "== native rc=$? $(grep -E '^Result:|^Total tests' native.log | tr '\n' ' ')"
s=$(date +%s)
timeout -k 10 3000 "$J" -m /usr/bin/python3 -m test -j4 --timeout 1200 $T > blink.log 2>&1
echo "== blink-jit rc=$? $(( $(date +%s) - s ))s $(grep -E '^Result:|^Total tests' blink.log | tr '\n' ' ')"
for f in native blink; do echo "-- $f: failed/env-changed/skipped"; sed -n '/tests\? failed:/,/^$/p;/skipped:/,/^$/p' $f.log | head -n 30 | sed 's/^/   /'; done
echo "-- blink.log head"; head -n 30 blink.log | sed 's/^/   /'
echo "-- first failures under blink"; grep -E '^(FAIL|ERROR):|^AssertionError|Error: ' blink.log | head -n 60 | sed 's/^/   /'
true
