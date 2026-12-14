# float -> int edge cases from CPython's test_time / test_statistics failures under Blink.
# Printed natively and under Blink (JIT and no JIT); any differing line is a bug.
import math
from fractions import Fraction
v = [-8388608.000000002, -8589934592.0, 2.5, -2.5, 1e50, -1e18, 4503599627370497.0, 0.1, 9.2e18]
for x in v:
    print(repr(x), math.floor(x), math.ceil(x), math.trunc(x), int(x), x.as_integer_ratio(), round(x))
print(Fraction(1e50), Fraction(3) + Fraction(2.25) + Fraction(-0.5), sum([3, 2.25, 4.5, -0.5, 0.25]))
try:
    import _testcapi
    for x in (-8589934592.0, -8388608.000000002, 1e9 + 0.5, -1e9 - 0.5):
        print("pytime", x, [(_testcapi.pytime_object_to_time_t(x, r), _testcapi.pytime_object_to_timespec(x, r)) for r in range(4)])
except Exception as e:
    print("no _testcapi:", e)
