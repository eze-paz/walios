#!/usr/bin/env bash
# Run real x86-64 Linux programs under blink.wasm on a Linux runner, through tests/host/host.js
# (node), and print each result with its wall time next to the native run.
#   smoke.sh <blink.wasm> <host.js> [native-blink]
# native-blink (optional): Blink built natively with the same configure flags, run with -m
# (page tables, no linear memory: the mode blink.wasm is in). A case that fails there too is
# a Blink bug, not a wasm-port bug.
# Every case runs even if an earlier one fails; the exit code is the number of failures.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); B=$(realpath "$1"); H=$(realpath "$2"); N=${3:+$(realpath "$3")}
W=$(mktemp -d); cd "$W"
fails=0
run() {  # run <name> <timeout s> <cmd...>   (cmd is run natively, then under blink)
  local name=$1 t=$2; shift 2
  local t0 t1 out rc
  t0=$(date +%s.%N); out=$("$@" 2>&1); rc=$?; t1=$(date +%s.%N)
  printf '== %s\n   native  rc=%s %6.2fs  %s\n' "$name" "$rc" "$(echo "$t1 - $t0" | bc)" "$(echo "$out" | tail -n 1 | cut -c1-100)"
  t0=$(date +%s.%N); out=$(timeout -k 5 "$t" node "$H" "$B" "$@" 2>&1); rc=$?; t1=$(date +%s.%N)
  printf '   blink   rc=%s %6.2fs  %s\n' "$rc" "$(echo "$t1 - $t0" | bc)" "$(echo "$out" | tail -n 1 | cut -c1-200)"
  [ "$rc" = 0 ] || { fails=$((fails + 1)); echo "$out" | grep -v -E '^[0-9a-f]{12}-|^.\[' | head -n 40 | sed 's/^/   | /'; }
  if [ -n "$N" ]; then
    t0=$(date +%s.%N); out=$(timeout -k 5 "$t" "$N" -m "$@" 2>&1); rc=$?; t1=$(date +%s.%N)
    printf '   nat-m   rc=%s %6.2fs  %s
' "$rc" "$(echo "$t1 - $t0" | bc)" "$(echo "$out" | tail -n 1 | cut -c1-200)"
  fi
}

cp "$HERE/hello.c" hello.c
gcc -O2 -static -o hello-static hello.c
gcc -O2 -o hello-dyn hello.c
cp "$HERE/fp.c" fp.c && gcc -O2 -o fp fp.c -lm
file hello-static hello-dyn | sed 's/^/   /'

echo "blink: $(timeout 60 node "$H" "$B" -v 2>&1 | head -n 3 | tr '\n' ' ')"
run "static hello (glibc -static, 10M-iteration loop)" 300 ./hello-static
run "dynamic hello (ld.so + libc.so.6)" 300 ./hello-dyn
# fp: every line that differs from the native run is a floating-point emulation bug.
./fp > fp.native
timeout -k 5 600 node "$H" "$B" ./fp > fp.blink 2>&1; echo "== fp probe: blink.wasm rc=$? lines=$(wc -l < fp.native) differing=$(diff fp.native fp.blink | grep -c '^<')"
diff fp.native fp.blink | head -n 40 | sed 's/^/   | /'
echo "   by kind: $(diff fp.native fp.blink | grep '^<' | awk '{print $2}' | sed 's/(.*//' | sort | uniq -c | tr -s ' ' | tr '\n' ',')"
grep -h -E '^(round|ldround)' fp.native fp.blink | sed 's/^/   r /'
if [ -n "$N" ]; then "$N" -m ./fp > fp.natm 2>&1; echo "== fp probe: native blink -m differing=$(diff fp.native fp.natm | grep -c '^<') by kind: $(diff fp.native fp.natm | grep '^<' | awk '{print $2}' | sed 's/(.*//' | sort | uniq -c | tr -s ' ' | tr '\n' ',')"; fi
run "/bin/echo" 300 /bin/echo hi from x86-64
run "sha256sum" 300 /usr/bin/sha256sum hello.c
run "python3 -c print" 600 /usr/bin/python3 -c 'import sys; print(sys.version.split()[0], sum(range(10**5)))'

# CoolProp: the manylinux x86-64 wheel, as pip would install it on any Linux PC.
/usr/bin/python3 -m pip install -q --break-system-packages --target cp CoolProp 2>&1 | tail -n 2
ls cp | head -n 5 | sed 's/^/   cp: /'
# (not `env ...`: that would be an execve inside the guest; host.js passes WALIENV_* to the guest)
export PYTHONPATH="$W/cp" WALIENV_PYTHONPATH="$W/cp"
N=   # (native blink -m already measured: 643 s, then a NaN error -- see the fp probe)
[ -n "${SMOKE_COOLPROP:-}" ] && run "python3 + CoolProp PropsSI" 2400 /usr/bin/python3 -c \
  'from CoolProp.CoolProp import PropsSI; print("rho water 300K 1atm =", PropsSI("D","T",300,"P",101325,"Water"))'

echo "failures: $fails"
exit "$fails"
