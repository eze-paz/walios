#!/bin/bash
# walios regression suite. Run from anywhere: tests/c/run.sh [name-filter]
# src/ runs under the Node host, one process at a time. src-kernel/ needs processes that run side
# by side, so it runs in the real kernel: tests/e2e/e2e-c.mjs, headless Chromium (playwright), after
# wasm-opt --asyncify for the ones that fork.
cd "$(dirname "$0")"
HOST=${HOST:-../../tests/host/host.js}
NODE=${NODE:-node}
WASM_OPT=${WASM_OPT:-${WALI_TC:-$HOME/binaryen-version_132}${WALI_TC:+/binaryen}/bin/wasm-opt}
export WALI_BUSYBOX=${WALI_BUSYBOX:-$HOME/busybox-1.36.1/busybox}   # /bin/sh for 25-shebang
FILTER=${1:-}
mkdir -p build
pass=0; fail=0; skip=0

build() { # build <src.c> <out.wasm> [extra cflags...]
  local src="$1" out="$2"; shift 2
  [ "$out" -nt "$src" ] 2>/dev/null && return 0
  ./cc.sh "$@" "$src" -o "$out" 2> "build/$(basename "$out").ccerr" || { cat "build/$(basename "$out").ccerr"; return 1; }
}

run_one() { # run_one <name> <wasm> <node> <extra argv...>
  local name="$1" wasm="$2" nodebin="$3"; shift 3
  local out; out=$(timeout 60 "$nodebin" ${NODEFLAGS:-} "$HOST" "$wasm" "$@" 2> "build/$name.err"); local rc=$?
  if [ $rc -eq 0 ] && [ "$(echo "$out" | tail -1)" = "PASS" ]; then
    echo "ok   $name"; pass=$((pass+1))
  else
    echo "FAIL $name (rc=$rc)"; echo "$out" | sed "s/^/     | /"; tail -3 "build/$name.err" | sed "s/^/     ! /"; fail=$((fail+1))
  fi
}

for src in src/*.c; do
  name=$(basename "$src" .c)
  [ -n "$FILTER" ] && [[ "$name" != *$FILTER* ]] && continue
  [ "$name" = 25-shebang ] && [ ! -f "$WALI_BUSYBOX" ] && { echo "skip $name (no busybox: set WALI_BUSYBOX)"; skip=$((skip+1)); continue; }
  wasm="$PWD/build/$name.wasm"   # absolute: execve(argv[0]) must resolve from any guest cwd
  build "$src" "$wasm" || { echo "FAIL $name (compile)"; fail=$((fail+1)); continue; }
  case "$name" in
    00-hello) run_one "$name" "$wasm" "$NODE" world ;;
    *)        run_one "$name" "$wasm" "$NODE" ;;
  esac
done

# As the farm links a program: the kernel hands it its memory and reads its stack pointer at fork.
KLINK=-Wl,--import-memory,--shared-memory,--export-memory,--max-memory=2147483648,-z,stack-size=8388608,--growable-table,--export-if-defined=__stack_pointer,--export-if-defined=__tls_base
kernel=()
for src in src-kernel/*.c; do
  name=$(basename "$src" .c)
  [ -n "$FILTER" ] && [[ "$name" != *$FILTER* ]] && continue
  wasm="build/k-$name.wasm"
  # real fork(), not the vfork macro (the second define: sysroots older than the first one)
  cflags=("$KLINK"); [[ "$name" == *fork* ]] && cflags+=(-D__WALI_ASYNCIFY_FORK -D__WALI_LIBC_INTERNAL)
  build "$src" "$wasm" "${cflags[@]}" || { echo "FAIL $name (compile)"; fail=$((fail+1)); continue; }
  if [[ "$name" == *fork* ]]; then
    awasm="build/k-$name.async.wasm"
    if [ ! -f "$awasm" ] || [ "$wasm" -nt "$awasm" ]; then
      "$WASM_OPT" --asyncify --pass-arg=asyncify-imports@wali.SYS_fork "$wasm" -o "$awasm" || { echo "FAIL $name (asyncify)"; fail=$((fail+1)); continue; }
    fi
    wasm="$awasm"
  fi
  kernel+=("$wasm")
done
if [ ${#kernel[@]} -gt 0 ]; then
  if (cd ../.. && "$NODE" -e 'require(process.env.PLAYWRIGHT || "playwright")') 2>/dev/null; then
    out=$("$NODE" ../e2e/e2e-c.mjs "${kernel[@]}"); echo "$out" | sed '/^---$/,$d'
    ok=$(echo "$out" | grep -c '^ok '); pass=$((pass+ok)); fail=$((fail+${#kernel[@]}-ok))
  else
    echo "skip src-kernel/* (no playwright here). They are built; from the repository, where it is installed:"
    echo "     node tests/e2e/e2e-c.mjs tests/c/build/k-*-concurrent.wasm tests/c/build/k-*.async.wasm"; skip=$((skip+${#kernel[@]}))
  fi
fi

echo "---"
echo "pass=$pass fail=$fail skip=$skip"
[ $fail -eq 0 ]
