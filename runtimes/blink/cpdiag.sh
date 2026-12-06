#!/usr/bin/env bash
# Which Blink mode gets CoolProp right? Runs one PropsSI call natively and under native Blink
# builds: JIT + linear memory (Blink's default), no JIT + linear, no JIT + -m (page tables,
# the mode blink.wasm runs in).   cpdiag.sh <blink-jit> <blink-nojit>
set -uo pipefail
J=$(realpath "$1"); NJ=$(realpath "$2"); W=$(mktemp -d); cd "$W"
python3 -m pip install -q --break-system-packages --target cp CoolProp 2>&1 | tail -n 1
export PYTHONPATH="$W/cp"
C='from CoolProp.CoolProp import PropsSI; print("rho =", PropsSI("D","T",300,"P",101325,"Water")); print("Tsat =", PropsSI("T","P",101325,"Q",0,"Water"))'
t() { local n=$1; shift; local s=$(date +%s); out=$(timeout -k 5 1500 "$@" 2>&1); rc=$?; echo "== $n rc=$rc $(( $(date +%s) - s ))s"; echo "$out" | tail -n 3 | sed 's/^/   | /'; }
t native python3 -c "$C"
t "blink jit+linear" "$J" python3 -c "$C"
t "blink nojit+linear" "$NJ" python3 -c "$C"
t "blink nojit -m" "$NJ" -m python3 -c "$C"
true
