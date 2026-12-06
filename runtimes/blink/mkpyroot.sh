#!/usr/bin/env bash
# Pack an x86-64 root with the runner's python3 (Ubuntu 24.04), its shared libraries and
# stdlib, plus CoolProp (pip's manylinux wheel, with numpy) under /opt/cp -- the files
# walios needs to run `python3 -c "import CoolProp"` under blink.wasm.
#   mkpyroot.sh <out.tar.gz>
set -euo pipefail
OUT=$(realpath -m "$1"); R=$(mktemp -d)
PY=$(readlink -f /usr/bin/python3); V=$(python3 -c 'import sys; print("%d.%d" % sys.version_info[:2])')
mkdir -p "$R/usr/bin" && cp "$PY" "$R/usr/bin/" && ln -s "$(basename "$PY")" "$R/usr/bin/python3"
copylibs() { { ldd "$1" 2>/dev/null || true; } | { grep -o '/[^ ]*' || true; } | while read -r l; do [ -e "$R$l" ] || { mkdir -p "$R$(dirname "$l")"; cp -L "$l" "$R$l"; }; done; }
copylibs "$PY"
mkdir -p "$R/usr/lib"
tar -C /usr/lib -cf - --exclude="python$V/test" --exclude="python$V/idlelib" --exclude="python$V/tkinter" \
  --exclude="python$V/ensurepip" --exclude="python$V/lib2to3" --exclude="python$V/turtledemo" "python$V" | tar -C "$R/usr/lib" -xf -
for so in "$R/usr/lib/python$V"/lib-dynload/*.so; do copylibs "$so"; done
python3 -m pip install -q --break-system-packages --target "$R/opt/cp" CoolProp
find "$R/opt/cp" -name '*.so*' | while read -r so; do copylibs "$so"; done
mkdir -p "$R/etc" "$R/tmp"
tar czf "$OUT" -C "$R" .
echo "pyroot: $(du -sh "$R" | cut -f1) unpacked, $(du -h "$OUT" | cut -f1) packed, python $V"
