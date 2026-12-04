#!/usr/bin/env bash
# Speed bench (opt-in, [bench]): bench.py natively, under native Blink JIT / no JIT, and under
# blink.wasm (node host.js, with a V8 CPU profile summarized by profsum.js).
#   bench.sh <blink.wasm> <host.js> <blink-native (no JIT)> <blink-native-jit>
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); B=$(realpath "$1"); H=$(realpath "$2"); N=$(realpath "$3"); J=$(realpath "$4")
W=$(mktemp -d); cd "$W"
python3 -m pip install -q --break-system-packages --target site CoolProp 2>&1 | tail -n 1
export PYTHONPATH="$W/site"
for m in native jit wasm; do   # nojit native ~= blink.wasm (measured 12-03), skipped for time
  case "$m" in native) R=() ;; jit) R=("$J") ;; nojit) R=("$N") ;; wasm) R=(node --cpu-prof --cpu-prof-interval 10000 --cpu-prof-dir="$W/prof" "$H" "$B") ;; esac
  echo "== $m"
  s=$(date +%s.%N); timeout -k 5 300 "${R[@]}" /usr/bin/python3 -c pass; echo "   startup $(echo "$(date +%s.%N) - $s" | bc | cut -c1-6) s"
  rm -rf "$W/prof"
  s=$(date +%s); timeout -k 5 1800 "${R[@]}" /usr/bin/python3 "$HERE/bench.py" 2>&1 | sed 's/^/   /'
  echo "   total $(( $(date +%s) - s )) s"
done
P=$(ls "$W"/prof/*.cpuprofile 2>/dev/null | head -1)
[ -n "$P" ] && { echo "== blink.wasm profile (self time)"; node "$HERE/profsum.js" "$P" 60 | sed 's/^/   /'; }
true
