#!/usr/bin/env bash
# blink.wasm (walios's x86-64 emulator, eze-paz/blink) with Penguin's browser fixes (penguin/browser/blink-patches/*.patch) on top of the
# commit walios pins in build/os/blink/build.sh, built by that same script.   WALI_TC=<toolchain> bash build-blink.sh <out dir>
# The patches belong in the fork (eze-paz/blink, branch walios) once they are proven; until then they live here.
set -euo pipefail
OUT=$(realpath -m "${1:?usage: build-blink.sh <out dir>}"); HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../.." && pwd)
REF=$(grep -oP '^BLINK_REF=\K[0-9a-f]+' "$ROOT/build/os/blink/build.sh"); mkdir -p "$OUT/w"; R=$OUT/report-blink.md
echo "# Penguin browser build: blink.wasm (eze-paz/blink $REF + $(ls "$HERE"/blink-patches/*.patch | wc -l) patches)" > "$R"
cd "$OUT/w"; rm -rf blink; git init -q blink; git -C blink fetch -q --depth 1 https://github.com/eze-paz/blink.git "$REF"; git -C blink checkout -q FETCH_HEAD
for p in "$HERE"/blink-patches/*.patch; do git -C blink apply "$p"; echo "- patch $(basename "$p")" | tee -a "$R"; done
git -C blink -c user.name=penguin -c user.email=penguin@localhost commit -qam "Penguin browser patches"   # build.sh resets to HEAD
t0=$SECONDS; bash "$ROOT/build/os/blink/build.sh" "$OUT/w" 2>&1 | tail -30
cp "$OUT/w/blink.wasm" "$OUT/blink.wasm"
# the compiled objects, config.h, build log and libc: enough to recompile one file of Blink and link it again without this build
(cd "$OUT/w/blink" && find o -name '*.o' -o -name '*.a' > ../objs.txt && cp ../build.log build.log && find -L "$WALI_TC" \( -name libc.a -o -name 'crt*.o' -o -name 'libclang_rt*' -o -name 'libcompiler_rt*' -o -name env.sh \) -path '*' > ../sys.txt || true
 tar czf "$OUT/blink-objs.tar.gz" -T ../objs.txt config.h build.log -T ../sys.txt 2>/dev/null || true)
echo "- config.h: $(grep -hE "SCM_CREDENTIALS|DISABLE_THREADS|HAVE_FORK" "$OUT/w/blink/config.h" | tr "\n" " ")" | tee -a "$R"
echo "- blink.wasm: $(stat -c %s "$OUT/blink.wasm") bytes, $(( SECONDS - t0 )) s" | tee -a "$R"
