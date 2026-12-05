#!/usr/bin/env bash
# alpineprobe.sh <blink.wasm> <host.js> <native-blink> <native-blink-jit> [<native-blink-asan>]:
# Alpine edge x86-64 programs (musl) that fail under blink.wasm in the x86 pilot, run natively,
# under native Blink (-m = blink.wasm's page-table mode; and the JIT) and under blink.wasm, with
# an strace tail, and (given) under an AddressSanitizer build of Blink: its first report.
# Says whether a failure is Blink's (native Blink fails too) or the wasm port's.
set -uo pipefail
B=$(realpath "$1"); H=$(realpath "$2"); N=$(realpath "$3"); J=$(realpath "$4"); A=$(realpath -m "${5:-/nonexistent}")
R=$(mktemp -d)/root
docker run --rm -v "$(dirname "$R"):/o" alpine:edge sh -c "apk add -q --root /o/root --initdb --no-scripts --keys-dir /etc/apk/keys --repositories-file /etc/apk/repositories alpine-baselayout busybox busybox-binsh ruby ruby-bigdecimal hugo valgrind lxc delve guile 2>&1 | tail -3; chroot /o/root /bin/busybox --install -s" || true
sudo chown -R "$(id -u)" "$R" 2>/dev/null
export BLINK_OVERLAYS="$R:/"
# glibc's abort dumps the host process's maps: noise here
nomaps() { grep -v -E '^[0-9a-f]{8,}-[0-9a-f]+ '; }
probe() {  # probe <name> <guest argv...>
  local name=$1; shift
  echo "== $name"
  echo "-- native";  (sudo chroot "$R" "$@" 2>&1 | tail -n 3); echo "   rc=${PIPESTATUS[0]}"
  echo "-- blink -m"; (timeout 300 "$N" -m "$@" 2>&1 | nomaps | tail -n 6); echo "   rc=${PIPESTATUS[0]}"
  echo "-- blink jit"; (timeout 300 "$J" "$@" 2>&1 | nomaps | tail -n 6); echo "   rc=${PIPESTATUS[0]}"
  echo "-- blink.wasm"; (timeout 600 node "$H" "$B" "$@" 2>&1 | tail -n 6); echo "   rc=${PIPESTATUS[0]}"
  echo "-- blink -m -s (strace tail)"; (timeout 300 "$N" -m -s "$@" 2>&1 | grep -v '^$' | nomaps | tail -n 25)
  if [ -x "$A" ]; then
    echo "-- blink asan"
    (ASAN_OPTIONS=detect_leaks=0 timeout 300 "$A" -m "$@" 2>&1 | nomaps | grep -A 45 -m1 -E "ERROR: AddressSanitizer|AddressSanitizer:DEADLYSIGNAL" | head -n 50)
    echo "   (end asan)"
  fi
}
probe "ruby -e puts" /usr/bin/ruby -e 'puts 6*7'
probe "ruby bigdecimal" /usr/bin/ruby -e 'require "bigdecimal"; puts BigDecimal("1.5")*2'
probe "ruby --disable-gems" /usr/bin/ruby --disable-gems -e 'puts 6*7'
probe "hugo version (go)" /usr/bin/hugo version
probe "valgrind --version" /usr/bin/valgrind --version
probe "lxc-attach --version (memfd rexec)" /usr/bin/lxc-attach --version
probe "dlv version (fork/exec of itself)" /usr/bin/dlv version
probe "guile --version" /usr/bin/guile --version
probe "busybox env + exec chain" /usr/bin/env sh -c 'echo exec-ok'
