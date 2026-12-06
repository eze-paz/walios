# Speed bench for Blink: one python3 process, a lap time per stage. Run natively, under
# native Blink (JIT / no JIT) and under blink.wasm to see where an x86 Python spends its time.
import sys, time
t0 = time.perf_counter()
def lap(name):
    global t0
    t = time.perf_counter(); print("%-16s %8.2f s" % (name, t - t0), flush=True); t0 = t

s = 0
for i in range(200000):
    s += i * i % 7
lap("pyloop")
import math
x = 0.0
for i in range(1, 50001):
    x += math.exp(-i * 1e-5) + math.log(i) + math.sin(i * 0.001) + math.pow(1.0001, i % 100)
lap("libm")
# numpy left out: numpy 2.x needs SSE4.1/4.2 (x86-64-v2), which Blink does not implement
import CoolProp.CoolProp as CP
lap("import CoolProp")
r1 = CP.PropsSI("D", "T", 300, "P", 101325, "Water")
lap("PropsSI 1")
r2 = CP.PropsSI("D", "T", 300, "P", 101325, "Water")
lap("PropsSI 2 same")
r3 = CP.PropsSI("D", "T", 350, "P", 201325, "Water")
lap("PropsSI 3 new")
r4 = CP.PropsSI("H", "T", 300, "P", 101325, "R134a")
lap("PropsSI R134a")
# results, compared with the native run by bench.sh
print("check", s, x.hex(), r1.hex(), r2.hex(), r3.hex(), r4.hex(), flush=True)
