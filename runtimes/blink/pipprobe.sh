#!/usr/bin/env bash
# pip install CoolProp (offline, from wheels downloaded natively) under every Blink mode.
# In browser walios the x86 pip died "double free or corruption (out)" at "Installing collected
# packages" (build 17). This finds which mode breaks, and whether a bare zip extract does too.
#   pipprobe.sh <blink.wasm> <host.js> <blink-native (no JIT)> <blink-native-jit>
set -uo pipefail
B=$(realpath "$1"); H=$(realpath "$2"); N=$(realpath "$3"); J=$(realpath "$4")
W=$(mktemp -d); cd "$W"
python3 -m pip download -q --only-binary=:all: -d wh CoolProp >dl.log 2>&1 || tail -5 dl.log
python3 -m pip download -q --no-deps -d . pip >>dl.log 2>&1 || tail -5 dl.log
PIPW=$(ls pip-*.whl | head -1); ls -l wh "$PIPW"
CPW=$(ls wh/[Cc]ool[Pp]rop-*.whl | head -1)
for m in native nojit jit wasm; do
  case "$m" in native) R=() ;; nojit) R=("$N") ;; jit) R=("$J") ;; wasm) R=(node "$H" "$B") ;; esac
  echo "== $m"
  s=$(date +%s)
  timeout -k 5 600 "${R[@]}" /usr/bin/python3 -c "import zipfile; zipfile.ZipFile('$CPW').extractall('x-$m'); print('extract ok')" > ex-$m.log 2>&1
  echo "   extract rc=$? $(( $(date +%s) - s ))s: $(tail -n 2 ex-$m.log | tr '\n' ' ' | cut -c1-200)"
  if [ "$m" != native ]; then diff -rq x-native "x-$m" > exdiff-$m.log 2>&1 && echo "   extract tree == native" || echo "   extract tree DIFFERS: $(head -n 3 exdiff-$m.log | tr '\n' ' ' | cut -c1-200)"; fi
  s=$(date +%s)
  timeout -k 5 1500 "${R[@]}" /usr/bin/python3 "$PIPW/pip" install --no-index --find-links wh --no-cache-dir --disable-pip-version-check --target "t-$m" CoolProp > pip-$m.log 2>&1
  echo "   pip rc=$? $(( $(date +%s) - s ))s: $(tail -n 3 pip-$m.log | tr '\n' ' ' | cut -c1-300)"
  [ -n "${PIPPROBE_OUT:-}" ] && cp pip-$m.log "$PIPPROBE_OUT/pipprobe-$m.log"
  case "$m" in native|jit)
    s=$(date +%s)
    timeout -k 5 600 "${R[@]}" /usr/bin/python3 -c "import sys; sys.path.insert(0, 't-$m'); import CoolProp.CoolProp as CP; print('rho', CP.PropsSI('D', 'T', 300, 'P', 101325, 'Water'))" > cp-$m.log 2>&1
    echo "   PropsSI rc=$? $(( $(date +%s) - s ))s: $(tail -n 2 cp-$m.log | tr '\n' ' ' | cut -c1-200)" ;;
  esac
done
