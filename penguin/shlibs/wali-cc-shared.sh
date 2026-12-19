#!/bin/bash
# Stands in for the farm's wali-cc during build-desktop.sh (the real one is wali-cc.real beside it). Everything is done as the farm
# does it (configure checks, helpers, the smoke test all get the static program), and a program link that is not a configure test
# also makes a second program next to it, <out>.shlib, which takes the shared libraries' symbols at load time:
#   the shared libraries' archives left out (by path, and -lfoo finds an empty libfoo.a in $SHLIB_DIR/empty first),
#   undefined symbols become imports (-Wl,--unresolved-symbols=import-dynamic), the libc symbols the libraries use exported
#   ($SHLIB_DIR/libc.rsp), and ldhook.o (the libraries' constructors before the program's).
# $SHLIB_DIR/map gets "<out> <out>.shlib" per program; link.log what the second link said.
REAL="$0.real"
"$REAL" "$@"; r=$?
[ $r = 0 ] && [ -n "${SHLIB_DIR:-}" ] || exit $r
out=; link=1; prev=
for a in "$@"; do [ "$prev" = -o ] && out=$a; case "$a" in -c|-S|-E|-M|-MM|-shared|-r|--version|-v) link=0;; esac; prev=$a; done
[ $link = 1 ] && [ -n "$out" ] && [ -f "$out" ] || exit 0
case "$out" in *.o|*.lo|*.obj|*.a|*.so|*.so.*|/dev/null|*/meson-private/*|*/CMakeFiles/*|*/CMakeTmp/*) exit 0;; esac
case "$(basename "$out")" in conftest*|a.out|cmTC_*|tmp*|_configtest*|*.tmp) exit 0;; esac
[ "$(head -c4 "$out" | od -An -tx1 | tr -d ' \n')" = 0061736d ] || exit 0
shared() { local b; b=$(basename "$1"); case "$b" in *.a) b=${b%.a};; *.so*) b=${b%%.so*};; *) return 1;; esac; [ -f "$SHLIB_DIR/empty/$b.a" ]; }
A=(); prev=
for a in "$@"; do
  if [ "$prev" = -o ]; then A+=("$out.shlib"); prev=; continue; fi
  prev=$a
  case "$a" in -o) A+=("$a"); continue;; *.a|*.so|*.so.*) [ -f "$a" ] && shared "$a" && continue;; esac
  A+=("$a")
done
ov=; for a in ${WALI_OVERLAY_LIBS:-}; do shared "$a" || ov="$ov $a"; done
echo "== $out" >> "$SHLIB_DIR/link.log"
if WALI_OVERLAY_LIBS="$ov" WALI_EXTRA_LDFLAGS="-L$SHLIB_DIR/empty ${WALI_EXTRA_LDFLAGS:-}" "$REAL" -L"$SHLIB_DIR/empty" "${A[@]}" "$SHLIB_DIR/ldhook.o" \
     -Wl,--unresolved-symbols=import-dynamic -Wl,@"$SHLIB_DIR/libc.rsp" >> "$SHLIB_DIR/link.log" 2>&1; then
  echo "$(cd "$(dirname "$out")" && pwd)/$(basename "$out") $(cd "$(dirname "$out")" && pwd)/$(basename "$out").shlib" >> "$SHLIB_DIR/map"
else echo "== FAILED: $out" >> "$SHLIB_DIR/link.log"; fi
exit 0
