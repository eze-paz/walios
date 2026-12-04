#!/usr/bin/env bash
# Speed bench (opt-in, [bench]): bench.py natively, under native Blink JIT / no JIT, and under
# blink.wasm (node host.js, with a V8 CPU profile summarized by profsum.js).
#   bench.sh <blink.wasm> <host.js> <blink-native (no JIT)> <blink-native-jit> [variant.wasm...]
# Each extra blink.wasm variant (build.sh BLINK_XCFLAGS) gets the same bench and profile.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); B=$(realpath "$1"); H=$(realpath "$2"); N=$(realpath "$3"); J=$(realpath "$4"); shift 4
V=(); for v in "$@"; do V+=("$(realpath "$v")"); done
W=$(mktemp -d); cd "$W"
python3 -m pip install -q --break-system-packages --target site CoolProp 2>&1 | tail -n 1
gcc -O1 -mno-red-zone -o alu "$HERE/alu.c" && ./alu > alu.native   # translator correctness: diff vs native
echo "== alu native: $(wc -l < alu.native) lines, last: $(tail -n 1 alu.native | cut -c1-80)"
for m in "$B" "${V[@]}"; do timeout -k 5 600 node "$H" "$m" ./alu > alu.out 2>&1
  echo "== alu $(basename "$m"): differing=$(diff alu.native alu.out | grep -c '^<')"; diff alu.native alu.out | head -n 16 | sed 's/^/   | /'; done
export WALI_JIT_STATS=1 PYTHONPATH="$W/site" WALIENV_PYTHONPATH="$W/site"   # host.js passes WALIENV_* into the guest
prof() { local P; P=$(ls "$W"/prof/*.cpuprofile 2>/dev/null | head -1)
  [ -n "$P" ] && { echo "== $1 profile (self time)"; node "$HERE/profsum.js" "$P" 45 | sed 's/^/   /'; }; }
for m in native jit wasm "${V[@]}" ${V:+"nl:${V[0]}"}; do   # nl: the first variant with V8 told to skip its baseline tier   # nojit native ~= blink.wasm (measured 12-03), skipped for time
  case "$m" in native) R=() ;; jit) R=("$J") ;; wasm) R=(node --cpu-prof --cpu-prof-interval 10000 --cpu-prof-dir="$W/prof" "$H" "$B") ;;
    nl:*) R=(node --no-liftoff "$H" "${m#nl:}") ;;
    *) R=(node --cpu-prof --cpu-prof-interval 10000 --cpu-prof-dir="$W/prof" "$H" "$m") ;; esac
  echo "== $(basename "$m")$(case "$m" in nl:*) echo ' (node --no-liftoff)' ;; esac)"
  s=$(date +%s.%N); timeout -k 5 300 "${R[@]}" /usr/bin/python3 -c pass; echo "   startup $(echo "$(date +%s.%N) - $s" | bc | cut -c1-6) s"
  rm -rf "$W/prof"
  s=$(date +%s); timeout -k 5 1800 "${R[@]}" /usr/bin/python3 "$HERE/bench.py" 2>&1 | grep -v '^[a-z_]* *= ' > out.txt
  grep -v '^check ' out.txt | sed 's/^/   /'
  [ "$m" = native ] && cp out.txt check.ref.txt
  grep '^check ' check.ref.txt | cmp -s - <(grep '^check ' out.txt) && echo "   results: same as native" || echo "   results: DIFFER from native: $(grep '^check ' out.txt)"
  echo "   total $(( $(date +%s) - s )) s"
  case "$m" in native|jit|nl:*) ;; *) prof "$(basename "$m")" ;; esac
done
true
