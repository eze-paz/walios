#!/usr/bin/env bash
# Phase 1 correctness probes. sse.c bit-exact SSE/SSE3/SSSE3 results and CoolProp step by step,
# natively vs native Blink (JIT) vs blink.wasm (sse only). Prints a count of differing lines
# per operation and the first differing lines.
#   probes.sh <blink.wasm> <host.js> <blink-native-jit>
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); B=$(realpath "$1"); H=$(realpath "$2"); J=$(realpath "$3"); N=$(dirname "$J")/blink-native
W=$(mktemp -d); cd "$W"
gcc -O1 -msse3 -mssse3 -o sse "$HERE/sse.c" -lm
./sse > sse.native
"$J" ./sse > sse.jit 2>&1; echo "== sse: native lines=$(wc -l < sse.native) blink-jit differing=$(diff sse.native sse.jit | grep -c '^<')"
timeout -k 5 900 node "$H" "$B" ./sse > sse.wasm 2>&1; echo "== sse: blink.wasm differing=$(diff sse.native sse.wasm | grep -c '^<')"
echo "   differing ops (blink.wasm):"; diff sse.native sse.wasm | grep '^<' | awk '{print $2}' | sort | uniq -c | sort -rn | head -40 | sed 's/^/   /'
diff sse.native sse.wasm | grep '^[<>]' | head -n 40 | sed 's/^/   | /'

echo "== cpu: $(grep -m1 "model name" /proc/cpuinfo | cut -d: -f2)"
g++ -std=c++20 -O1 -msse4.2 -mno-red-zone -o sse4 "$HERE/sse4.cc"
./sse4 > sse4.native
"$J" ./sse4 > sse4.jit 2>&1; echo "== sse4: native lines=$(wc -l < sse4.native) blink-jit differing=$(diff sse4.native sse4.jit | grep -c '^[<>]')"
timeout -k 5 900 node "$H" "$B" ./sse4 > sse4.wasm 2>&1; echo "== sse4: blink.wasm differing=$(diff sse4.native sse4.wasm | grep -c '^[<>]')"
echo "   differing (blink.wasm):"; diff sse4.native sse4.wasm | grep '^[<>]' | awk '{print $1, $2}' | sort | uniq -c | sort -rn | head -40 | sed 's/^/   /'
diff sse4.native sse4.wasm | grep '^[<>]' | head -n 30 | sed 's/^/   | /'
g++ -std=c++20 -O1 -march=haswell -mno-red-zone -o avx "$HERE/avx.cc" 2> avx.err || { echo "== avx: doesn't compile"; head -40 avx.err; }
./avx > avx.native; echo "== avx: native rc=$? lines=$(wc -l < avx.native)"
timeout 900 "$J" ./avx > avx.jit 2>&1; echo "== avx: blink-jit rc=$? differing=$(diff avx.native avx.jit | grep -c '^>')"
timeout -k 5 1500 node "$H" "$B" ./avx > avx.wasm 2>&1; echo "== avx: blink.wasm rc=$? differing=$(diff avx.native avx.wasm | grep -c '^>')"
# (the translator waits for 2000 runs of a block, more than most loops of these have: once more translating at once)
for p in sse sse4 avx; do
  WALIENV_BLINK_WASMJIT_HOT=1 WALI_JIT_STATS=1 timeout -k 5 900 node "$H" "$B" ./$p > $p.hot 2> $p.err; echo "== $p: blink.wasm, translated, rc=$? differing=$(diff $p.native $p.hot | grep -c '^>') $(grep -h -o '[0-9]* blocks in.*' $p.err | tail -n 1 | cut -c1-160)"
done
diff avx.native avx.hot | grep '^[<>]' | head -n 12
for x in jit wasm hot; do echo "== mavx $x"; diff avx.native avx.$x | grep '^>' | awk '{print $2, $3}' | sort | uniq -c | sort -rn | head -60 | awk '{printf "%s  ", $0}'; echo; done; tail -n 2 avx.wasm | cut -c1-300
gcc -O1 -static -mno-red-zone -o flagcall "$HERE/flagcall.c"
echo "== flags across a call: native: $(./flagcall)"; echo "== flags across a call: blink.wasm: $(timeout -k 5 300 node "$H" "$B" ./flagcall 2>&1 | tail -n 1)"
for t in bytecopy flagloops; do gcc -O1 -static -mno-red-zone -o $t "$HERE/$t.c"; ./$t > t.n; echo "== $t: native lines=$(wc -l < t.n)"
  for hot in 2000 1; do WALIENV_BLINK_WASMJIT_HOT=$hot timeout -k 5 300 node "$H" "$B" ./$t > t.w 2>&1; echo "== $t: blink.wasm, translated after $hot runs, rc=$? differing=$(diff t.n t.w | grep -c "^[<>]")"; diff t.n t.w | head -12; done; done
gcc -O1 -static -o sigfd "$HERE/sigfd.c"
echo "== signalfd: native: $(timeout 20 ./sigfd)"   # (blink.wasm: tests/x86/real, "sigfd"; the node harness has no eventfd; the native build is without epoll and so without signalfd)
gcc -O1 -static -o splice "$HERE/splice.c"; ./splice > spl.n; timeout 60 "$J" ./splice > spl.j 2>&1; echo "== splice: blink-jit differing=$(diff spl.n spl.j | grep -c "^[<>]")"; diff spl.n spl.j | head -20
gcc -O1 -static -pthread -o mremap "$HERE/mremap.c"; ./mremap > mr.n; timeout 60 "$J" -m ./mremap > mr.j 2>&1; echo "== mremap: blink-jit differing=$(diff mr.n mr.j | grep -c "^[<>]")"; diff mr.n mr.j | head -20
timeout 60 node "$H" "$B" ./mremap > mr.w 2>&1; echo "== mremap: blink.wasm differing=$(diff mr.n mr.w | grep -c "^[<>]")"; diff mr.n mr.w | head -20
gcc -O1 -static -pthread -o stack "$HERE/stack.c"; ./stack > st.n; echo "== stack: native rc=$? lines=$(wc -l < st.n)"
for v in X=1 WALIENV_BLINK_WASMJIT_HOT=1 WALIENV_BLINK_WASMJIT_ORDER=1 WALIENV_BLINK_SWAP_AT=16; do env $v timeout 120 node "$H" "$B" ./stack > st.w 2>&1; echo "== stack: blink.wasm $v rc=$? differing=$(diff st.n st.w | grep -c "^[<>]")"; diff st.n st.w | head -12; done
gcc -O1 -static -mno-red-zone -o segtrap "$HERE/segtrap.c"; ./segtrap > seg.n; echo "== segtrap: native rc=$? lines=$(wc -l < seg.n)"; cat seg.n
timeout 60 "$J" -m ./segtrap > seg.j 2>&1; echo "== segtrap: blink-jit differing=$(diff seg.n seg.j | grep -c "^[<>]")"; diff seg.n seg.j | head -40
timeout 60 node "$H" "$B" ./segtrap > seg.w 2>&1; echo "== segtrap: blink.wasm differing=$(diff seg.n seg.w | grep -c "^[<>]")"; diff seg.n seg.w | head -40
WALIENV_BLINK_WASMJIT_HOT=1 timeout 60 node "$H" "$B" ./segtrap > seg.h 2>&1; echo "== segtrap: blink.wasm, translated, differing=$(diff seg.n seg.h | grep -c "^[<>]")"; diff seg.n seg.h | head -10
gcc -O1 -static -o sysvshm "$HERE/sysvshm.c"
echo "== sysv shm: native: $(timeout 20 ./sysvshm)"; echo "== sysv shm: blink-jit: $(timeout 60 "$J" -m ./sysvshm 2>&1 | head -c 1500; echo " rc=${PIPESTATUS[0]}")"; echo "== sysv shm: blink-jit, linear: $(timeout 60 "$J" -e ./sysvshm 2>&1 | head -c 2500; echo " rc=${PIPESTATUS[0]}")"
# memory that doesn't fit: pages go to a file and come back. As if the host had 64 or 128 MB; with threads
# natively (the node harness has none, and neither has fork)
gcc -O1 -static -pthread -o swap "$HERE/swap.c"
NOFORK=1 ./swap 200 > sw.n; NOFORK=1 ./swap 300 8 > sw.t; cat sw.t
for at in 64 128; do
  s=$(date +%s%N); WALIENV_NOFORK=1 WALIENV_BLINK_SWAP_AT=$at timeout -k 5 300 node "$H" "$B" ./swap 200 2>&1 | grep -v "ENOSYS SYS_" > sw.w; echo "== swap at $at MB: blink.wasm rc=${PIPESTATUS[0]} differing=$(diff sw.n sw.w | grep -c "^[<>]") $(( ($(date +%s%N) - s) / 1000000 )) ms"; diff sw.n sw.w | head -12
  WALIENV_BLINK_WASMJIT_HOT=1 WALIENV_NOFORK=1 WALIENV_BLINK_SWAP_AT=$at timeout -k 5 300 node "$H" "$B" ./swap 200 2>&1 | grep -v "ENOSYS SYS_" > sw.w; echo "== swap at $at MB: blink.wasm, translated, rc=${PIPESTATUS[0]} differing=$(diff sw.n sw.w | grep -c "^[<>]")"; diff sw.n sw.w | head -12
  for i in 1 2 3; do NOFORK=1 BLINK_SWAP_AT=$at timeout -k 5 300 "$N" -m ./swap 300 8 > sw.j 2>&1; echo "== swap at $at MB: native Blink, 8 threads, rc=$? differing=$(diff sw.t sw.j | grep -c "^[<>]")"; diff sw.t sw.j | head -12; done
done
[ -z "${PROBES_QUICK:-}" ] || exit 0

gcc -O1 -static -pthread -o smc "$HERE/smc.c"
echo "== self-modifying code: native: $(./smc 2>&1 | tr '\n' ' ')"; echo "== self-modifying code: blink.wasm: $(timeout -k 5 300 node "$H" "$B" ./smc nothreads 2>&1 | tail -n 12 | tr '\n' ' ')"

gcc -O1 -static -o static "$HERE/static.c"
for mode in native "blink-jit" "blink-jit -m" "blink.wasm"; do
  echo "== static probe: $mode"
  case "$mode" in
    native) ./static ;; "blink-jit") "$J" ./static ;; "blink-jit -m") "$J" -m ./static ;;
    blink.wasm) timeout -k 5 300 node "$H" "$B" ./static ;;
  esac 2>&1 | grep -v -E '^[0-9a-f]{12}-|^.\[' | head -n 14 | sed 's/^/   /'
done

python3 -m pip install -q --break-system-packages --target cp CoolProp 2>&1 | tail -n 1
export PYTHONPATH="$W/cp"
python3 "$HERE/cpsteps.py" > cp.native 2>&1
s=$(date +%s); timeout -k 5 1200 "$J" /usr/bin/python3 "$HERE/cpsteps.py" > cp.jit 2>&1; echo "== CoolProp steps under blink-jit: $(( $(date +%s) - s ))s"
diff cp.native cp.jit | sed 's/^/   | /'
echo "   (native:)"; sed 's/^/   . /' cp.native
true
