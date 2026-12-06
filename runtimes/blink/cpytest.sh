#!/usr/bin/env bash
# CPython test parity: the numeric/text test modules, run by the system python3 natively and under
# native Blink -m (JIT, no linear memory: like blink.wasm, and avoids its mmap crisis). Any test that passes
# natively and fails under Blink is an emulation bug.
#   cpytest.sh <blink-native-jit>
set -uo pipefail
J=$(realpath "$1"); HERE=$(cd "$(dirname "$0")" && pwd)
T="test_math test_float test_cmath test_complex test_fractions test_statistics test_struct test_long
   test_int test_strtod test_random test_bisect test_json test_re test_bytes test_unicode test_format
   test_time test_datetime test_decimal test_hashlib test_zlib test_array test_itertools"
W=$(mktemp -d); cd "$W"
python3 -m test -j4 --timeout 600 $T > native.log 2>&1; echo "== native rc=$? $(grep -E '^Result:|^Total tests' native.log | tr '\n' ' ')"
s=$(date +%s)
timeout -k 10 3000 "$J" -m /usr/bin/python3 -m test -j4 --timeout 1200 $T > blink.log 2>&1
echo "== blink-jit rc=$? $(( $(date +%s) - s ))s $(grep -E '^Result:|^Total tests' blink.log | tr '\n' ' ')"
for f in native blink; do echo "-- $f: failed/env-changed/skipped"; sed -n '/tests\? failed:/,/^$/p;/skipped:/,/^$/p' $f.log | head -n 30 | sed 's/^/   /'; done
[ -n "${CPYTEST_OUT:-}" ] && grep -v 'unsupported futex' blink.log > "$CPYTEST_OUT/cpytest-blink.log"
echo "-- fresh process: isnan(float('NAN'))"
"$J" -m /usr/bin/python3 -c 'import math; print(math.isnan(float("NAN")), float("nan"))' 2>&1 | tail -n 2 | sed 's/^/   /'
# re-run each failed module alone, verbose and single-process, for the tracebacks
F=$(sed -n '/tests\? failed:/,/^$/p' blink.log | grep -v failed: | tr -s ' \n' ' ')
for t in $F; do
  echo "-- $t alone under blink -m (verbose)"
  timeout -k 10 900 "$J" -m /usr/bin/python3 -m test -v "$t" > "re-$t.log" 2>&1
  grep -v 'unsupported futex' "re-$t.log" | sed -n '/^\(FAIL\|ERROR\):/,/^-\{20,\}$/p;/^Failed example:/,/^Got:/{p;n;p}' | head -n 80 | sed 's/^/   /'
  grep -E '^(Ran|OK|FAILED)' "re-$t.log" | sed 's/^/   /'
  [ -n "${CPYTEST_OUT:-}" ] && cp "re-$t.log" "$CPYTEST_OUT/cpytest-$t.log"
  # same module without the JIT (blink.wasm has none): a pass here means a JIT bug
  timeout -k 10 1800 "$J" -jm /usr/bin/python3 -m test "$t" > "nojit-$t.log" 2>&1
  grep -E '^(FAIL|ERROR):' "nojit-$t.log" | sed 's/^/   no-JIT /'
  echo "   no-JIT (-jm): rc=$? $(grep -E '^Result:|^Total tests' "nojit-$t.log" | tr '\n' ' ')"
done
python3 "$HERE/fint.py" > fint.native 2>&1
"$J" -m /usr/bin/python3 "$HERE/fint.py" > fint.jit 2>&1
"$J" -jm /usr/bin/python3 "$HERE/fint.py" > fint.nojit 2>&1
echo "-- float->int probe: jit differing=$(diff fint.native fint.jit | grep -c '^<') nojit differing=$(diff fint.native fint.nojit | grep -c '^<')"
diff fint.native fint.jit | head -n 12 | cut -c1-200 | sed 's/^/   jit /'
diff fint.native fint.nojit | head -n 12 | cut -c1-200 | sed 's/^/   nojit /'
echo "-- fresh process, no JIT: isnan(float('NAN'))"
"$J" -jm /usr/bin/python3 -c 'import math, random; print(math.isnan(float("NAN")), random.SG_MAGICCONST)' 2>&1 | tail -n 2 | sed 's/^/   /'
echo "-- fresh process, JIT: isnan, SG_MAGICCONST"
"$J" -m /usr/bin/python3 -c 'import math, random; print(math.isnan(float("NAN")), random.SG_MAGICCONST)' 2>&1 | tail -n 2 | sed 's/^/   /'
true
