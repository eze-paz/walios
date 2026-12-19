#!/bin/bash
# The XFCE desktop as wasm shared libraries plus programs that link them at load time (Penguin ld-link.js), on Actions
# (penguin-shlibs.yml, job desktop). Usage: bash build-desktop.sh <toolchain dir> <work dir> <out dir> <report>
#   PKGS    the programs' packages, rebuilt with build/farm/build-one.sh (default below)
#   BASE    the farm releases whose overlays the packages build on, in order (default: the static desktop's own base chain)
# 1. Alpine recipes and the farm's plan for PKGS give the dependency closure.
# 2. The overlays of the base chain the static desktop's packages were built on (BASE, later releases win, as farm-wave.yml), so the
#    libraries are the very archives the static desktop was linked from. They are PIC already (the farm compiles everything -fPIC).
# 3. Each library archive becomes lib<name>.so: wasm-ld -shared --whole-archive --export-all (the farm compiles with hidden
#    visibility), undefined symbols left for the loader. The sysroot's libffi and libc++/libc++abi are not PIC: they are linked
#    into each program as the libc is, exporting what the libraries use. Then --fpcast-emu 32 as
#    every GObject program, and walios.needed (ld-tool.mjs deps).
# 4. PKGS are built by build-one.sh as the farm builds them, with wali-cc-shared.sh in place of wali-cc: each program is also linked
#    a second time against the libraries; those programs replace the static ones in the packages (fpcast-emu, walios.ld, walios.needed).
# Out: <out>/walios-shlibs.tar.gz (usr/lib/*.so), <out>/<pkg>.pkg.tar.gz per package, <out>/sizes.json; the report says what failed.
set -uo pipefail
TC=$1; mkdir -p "$2" "$3"; W=$(cd "$2" && pwd); OUT=$(cd "$3" && pwd); touch "$4"; REPORT=$(cd "$(dirname "$4")" && pwd)/$(basename "$4")
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../.." && pwd)
PKGS=${PKGS:-xfconf exo xfwm4 xfce4-panel xfdesktop thunar xfce4-settings mousepad ristretto xfce4-taskmanager}
BASE=${BASE:-farm-2026-12-02-138 farm-2026-12-03-140 farm-2026-12-03-142 farm-2026-12-03-147 farm-2026-12-03-157 farm-2026-12-03-158 farm-2026-12-03-159 farm-2026-12-03-160 farm-2026-12-03-161 farm-2026-12-03-162 farm-2026-12-03-163 farm-2026-12-03-164 farm-2026-12-03-165 farm-2026-12-03-166 farm-2026-12-03-167 farm-2026-12-03-168 farm-2026-12-03-169 farm-2026-12-04-170}
say() { echo "$*" | tee -a "$REPORT"; }
T0=$(date +%s); el() { echo "$(( $(date +%s) - T0 )) s"; }
source "$TC/env.sh"
WOPT="$TC/binaryen/bin/wasm-opt"; LT="$HERE/ld-tool.mjs"
say "## build-desktop.sh: $PKGS (base $BASE)"

# ---- 1. recipes and plan
rm -rf "$W/aports"; git clone -q --depth 1 https://github.com/alpinelinux/aports.git "$W/aports" || exit 1
for d in "$ROOT"/build/workarounds/aports/*/*/; do r=${d#$ROOT/build/workarounds/aports/}; r=${r%/}; rm -rf "$W/aports/$r"; mkdir -p "$W/aports/$r"; cp -r "$d." "$W/aports/$r"; done
say "aports $(git -C "$W/aports" log -1 --format='%h %cs')"
(cd "$ROOT" && APORTS_DIR="$W/aports" APORTS_LIST="$W/aports-list.txt" DEPS_OUT="$W/aports/deps.json" ALIASES_OUT="$W/aliases.json" PKGS="$PKGS" MAX=800 WAVES=28 CHUNK=1000 GITHUB_OUTPUT= node build/farm/plan.js > "$W/plan.out") && tail -n +2 "$W/plan.out" > "$W/plan.json" && head -1 "$W/plan.out" | tee -a "$REPORT" || { say "plan.js failed"; exit 1; }
node -e 'const p=require(process.argv[1]); const all=p.waves.flat(2).flatMap((c)=>String(c).split(/\s+/)).filter(Boolean); console.log([...new Set(all)].join("\n"))' "$W/plan.json" > "$W/closure-all.txt"
grep -vxF -f <(echo "$PKGS" | tr ' ' '\n') "$W/closure-all.txt" > "$W/closure.txt"
say "closure: $(wc -l < "$W/closure-all.txt") packages ($(wc -l < "$W/closure.txt") besides PKGS) [$(el)]"

# ---- 2. overlays: the base chain the static desktop's packages were built on (walios farm/ci/request.json, 2026-12-04), fetched
# as farm-wave.yml's base step does: every overlays*.tar.gz of each release in order, later releases win
mkdir -p "$W/ov" "$W/overlay" "$W/overlay-idx"
for b in $BASE; do
  for n in "" -2 -3 -4 -5 -6 -7 -8; do
    curl -fsSL --retry 5 --retry-delay 10 -o "$W/o.tgz" "https://github.com/$GITHUB_REPOSITORY/releases/download/$b/overlays$n.tar.gz" || break
    tar xzf "$W/o.tgz" -C "$W/ov"; rm -f "$W/o.tgz"
  done
  say "  base $b: $(ls "$W/ov" | wc -l) overlays so far"
done
for t in "$W/ov"/*.overlay.tar.gz; do [ -f "$t" ] || continue; tar xzf "$t" -C "$W/overlay"; tar tzf "$t" | grep '\.a$' > "$W/overlay-idx/$(basename "$t" .overlay.tar.gz).list" || true; done
for p in $(cat "$W/closure-all.txt"); do [ -f "$W/overlay-idx/$p.list" ] || miss="${miss:-} $p"; done; say "closure packages without an overlay:${miss:- none}"
du -sh "$W/overlay" | sed 's/^/overlay: /' | tee -a "$REPORT"

# ---- 3. the libraries
SO="$W/so"; EMPTY="$W/shlib/empty"; mkdir -p "$SO" "$EMPTY" "$W/shlib"
SIDE=($WALI_LLVM/clang $WALI_TARGET -fPIC -matomics -mbulk-memory -mexception-handling -fwasm-exceptions -pthread -nostdlib -shared
      -Wl,--no-entry,--experimental-pic,--shared-memory,--unresolved-symbols=import-dynamic,--export-all,--no-gc-sections,--allow-multiple-definition)
mkso() {  # mkso <name> <archive>...: lib<name>.so from whole archives (their __wali_needed text member taken out)
  local n=$1; shift; local t; t=$(mktemp -d); local ars=()
  for a in "$@"; do cp "$a" "$t/"; "$WALI_LLVM/llvm-ar" d "$t/$(basename "$a")" __wali_needed 2>/dev/null; ars+=("$t/$(basename "$a")"); done
  if "${SIDE[@]}" -Wl,--whole-archive "${ars[@]}" -Wl,--no-whole-archive $WALI_SIDE_OBJ "$WALI_SYSROOT/lib/libclang_rt.builtins.a" -o "$SO/lib$n.so" > "$t/log" 2>&1; then
    printf '!<arch>\n' > "$EMPTY/lib$n.a"; echo "  lib$n.so $(stat -c %s "$SO/lib$n.so") bytes"
  else echo "  lib$n.so FAILED: $(grep -m3 error "$t/log" | tr '\n' ' ')"; fi
  rm -rf "$t"; }
say "libraries [$(el)]:"
# the packages the programs link (deps.json of PKGS, as build-one.sh links them, and their deps in turn: freetype needs zlib) and PKGS themselves (libxfconf, libexo, ...)
node -e 'const j=require(process.argv[1]),s=new Set(),add=(p)=>{if(s.has(p))return;s.add(p);for(const d of j[p]||[])add(d);};process.argv[2].split(" ").forEach(add);console.log([...s].join("\n"))' "$W/aports/deps.json" "$PKGS" > "$W/libpkgs.txt"
# and the packages whose archives the chosen archives record in __wali_needed (-lz in libfreetype.a: zlib is in no deps.json list)
for round in 1 2 3 4 5; do
  for p in $(cat "$W/libpkgs.txt"); do [ -f "$W/overlay-idx/$p.list" ] && for a in $(cat "$W/overlay-idx/$p.list"); do "$WALI_LLVM/llvm-ar" p "$W/overlay/$a" __wali_needed 2>/dev/null; echo; done; done |
    tr ' ' '\n' | sed -n 's|^-l\(.*\)$|/lib\1.a|p; s|^.*\(/lib[^/]*\.a\)$|\1|p' | sort -u > "$W/needed-ars.txt"
  grep -lF -f "$W/needed-ars.txt" "$W/overlay-idx"/*.list 2>/dev/null | xargs -r -n1 basename | sed 's/\.list$//' | cat "$W/libpkgs.txt" - | awk '!s[$0]++' > "$W/libpkgs.new"
  cmp -s "$W/libpkgs.new" "$W/libpkgs.txt" && break; mv "$W/libpkgs.new" "$W/libpkgs.txt"
done
say "library packages: $(wc -l < "$W/libpkgs.txt"); libz.a in: $(grep -l "/libz\.a$" "$W/overlay-idx"/*.list 2>/dev/null | xargs -r -n1 basename | tr '\n' ' ')"
for p in $(cat "$W/libpkgs.txt"); do
  [ -f "$W/overlay-idx/$p.list" ] || continue
  for a in $(cat "$W/overlay-idx/$p.list"); do
    f="$W/overlay/$a"; b=$(basename "$a" .a); [ -f "$f" ] || continue
    # cairo's LD_PRELOAD tracers wrap cairo and FreeType functions: never a provider, and never in a program (cairo's archive records them
    # as needed, and a program's own cairo_save, the tracer's, would shadow libcairo's): an empty stand-in makes the relink drop them
    case "$b" in libcairo-trace|libcairo-fdr) printf '!<arch>\n' > "$EMPTY/$b.a"; continue;; lib*) ;; *) continue;; esac
    [ -f "$SO/$b.so" ] && continue
    # an empty or text-only archive has no member but __wali_needed (members may be .lo: zlib's are; no grep -q: with pipefail an early exit fails a large archive)
    [ "$("$WALI_LLVM/llvm-ar" t "$f" 2>/dev/null | grep -vc '^__wali_needed$')" -gt 0 ] || { echo "  $b skipped: no object in $a"; continue; }
    mkso "${b#lib}" "$f"
  done
done 2>&1 | tee -a "$REPORT"
n=$(ls "$SO" | grep -c '\.so$'); [ "$n" -gt 0 ] || { say "no library made"; exit 1; }
# the sysroot's libffi and libc++/libc++abi are not PIC (built with the toolchain): they stay in each program, as the libc does
STATIC=(); for a in libffi.a libc++.a libc++abi.a libssl.a libcrypto.a; do [ -f "$WALI_SYSROOT/lib/$a" ] && STATIC+=("$WALI_SYSROOT/lib/$a"); done
# what the program has to export for them: anything the libc defines (a program links all of libc.a, pthread_create and dl* included;
# libc-closure.js leaves those out for side modules, not for a program), the farm's own shims (libwali-farm.a) and STATIC
"$WALI_LLVM/llvm-nm" -g --defined-only "$WALI_SYSROOT/lib/libc.a" "$WALI_SYSROOT/lib/libwali-farm.a" "${STATIC[@]}" 2>/dev/null | awk 'NF>=3{print $3}' > "$W/closure-libc.txt"
sort -u -o "$W/closure-libc.txt" "$W/closure-libc.txt"
node "$LT" wants "$W/closure-libc.txt" "$W/shlib/libc.rsp" "$SO"/*.so 2>&1 | tee -a "$REPORT"
sed -n 's/^-u //p' "$W/shlib/libc.rsp" > "$W/shlib/exported.txt"; printf '%s\n' "${STATIC[@]}" >> "$W/shlib/libc.rsp"
say "needed lists:"; node "$LT" deps "$W/shlib/exported.txt" "$SO" "$SO"/*.so 2>&1 | tail -80 | tee -a "$REPORT"
say "fpcast-emu of the libraries [$(el)]"
for f in "$SO"/*.so; do "$WOPT" --fpcast-emu --pass-arg=max-func-params@32 -O2 -g "$f" -o "$f.fpc" 2>>"$W/fpcast.log" && mv "$f.fpc" "$f" && node "$LT" fpcast "$f" 32 && node "$LT" slots "$f" || say "  fpcast FAILED: $f"; done
node "$LT" table "$SO"/*.so | wc -l | sed "s/^/table imports added: /" | tee -a "$REPORT"   # (wasm-ld -shared refuses --import-table)
"$WALI_LLVM/llvm-objcopy" --version >/dev/null 2>&1 && for f in "$SO"/*.so; do "$WALI_LLVM/llvm-objcopy" --wildcard --remove-section='.debug*' "$f" "$f.nd" 2>/dev/null && mv "$f.nd" "$f"; done
$CC -O2 -c "$HERE/test/ldhook.c" -o "$W/shlib/ldhook.o" || exit 1
say "libraries without a table import: $(node -e 'const fs=require("fs");const n=process.argv.slice(1).filter(f=>!WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(f))).some(i=>i.kind==="table")).map(f=>f.replace(/.*\//,""));console.log(n.length+(n.length?": "+n.join(" "):""))' "$SO"/*.so)"
say "libraries done: $(ls "$SO" | wc -l), $(du -cb "$SO"/*.so | tail -1 | cut -f1) bytes [$(el)]"

# ---- 4. the programs
[ -f "$TC/bin/wali-cc.real" ] || mv "$TC/bin/wali-cc" "$TC/bin/wali-cc.real"; install -m 755 "$HERE/wali-cc-shared.sh" "$TC/bin/wali-cc"
# this runner's copy of wali-cc (not walios's toolchain.sh): with WALI_SHLIB_EMPTY set (the second link only), an archive that has an
# empty stand-in there is dropped after the archives' recorded needs are added -- a package's own archive records -lgtk-3 or the
# overlay path of libgtk-3.a, which would put the static GTK back into the program
grep -q WALI_SHLIB_EMPTY "$TC/bin/wali-cc.real" || sed -i 's|^  A+=("${NEEDED\[@\]}")$|&\n  [ -n "${WALI_SHLIB_EMPTY:-}" ] \&\& { K=(); for a in "${A[@]}"; do case "$a" in *.a) [ -f "$WALI_SHLIB_EMPTY/${a##*/}" ] \&\& continue;; -l*) [ -f "$WALI_SHLIB_EMPTY/lib${a#-l}.a" ] \&\& continue;; esac; K+=("$a"); done; A=("${K[@]}"); }|' "$TC/bin/wali-cc.real"
grep -q WALI_SHLIB_EMPTY "$TC/bin/wali-cc.real" || { say "could not patch wali-cc (needs line not found)"; exit 1; }
export SHLIB_DIR="$W/shlib" APORTS_DIR="$W/aports" WALI_OVERLAY_IDX="$W/overlay-idx"; : > "$SHLIB_DIR/map"; : > "$SHLIB_DIR/link.log"
mkdir -p "$W/res"
order=$(node -e 'const p=require(process.argv[1]), want=new Set(process.argv[2].split(" ")); const all=p.waves.flat(2).flatMap((c)=>String(c).split(/\s+/)); console.log([...new Set(all)].filter((x)=>want.has(x)).join(" "))' "$W/plan.json" "$PKGS")
for p in $order; do
  say "build $p [$(el)]"
  (cd "$ROOT" && setsid bash build/farm/build-one.sh "$p" "$W/overlay" "$W/res" > /dev/null < /dev/null) & bp=$!
  ( sleep 1500; kill -KILL -- -$bp 2>/dev/null ) & wp=$!; wait $bp; kill $wp 2>/dev/null; wait $wp 2>/dev/null
  cat "$W/res/$p.json" 2>/dev/null | tee -a "$REPORT"; echo | tee -a "$REPORT"
done
say "second links: $(wc -l < "$SHLIB_DIR/map") made, $(grep -c '^== FAILED' "$SHLIB_DIR/link.log") failed"
grep -A4 '^== FAILED' "$SHLIB_DIR/link.log" | head -40 | tee -a "$REPORT"
mv "$TC/bin/wali-cc.real" "$TC/bin/wali-cc"

# ---- 5. packages with the shared programs
echo '{' > "$OUT/sizes.json"; first=1
for p in $PKGS; do
  pk="$W/res/$p.pkg.tar.gz"; [ -f "$pk" ] || { say "$p: no package"; continue; }
  st="$W/stage-$p"; rm -rf "$st"; mkdir -p "$st"; tar xzf "$pk" -C "$st"
  for f in $(cd "$st" && find . -type f); do
    [ "$(head -c4 "$st/$f" | od -An -tx1 | tr -d ' \n')" = 0061736d ] || continue
    n=$(basename "$f"); s=$(awk -v n="$n" '{ k=$1; sub(/.*\//, "", k); sub(/^lt-/, "", k); if (k == n) m=$2 } END { print m }' "$SHLIB_DIR/map")
    if [ -z "$s" ] || [ ! -f "$s" ]; then say "  $p: $f stays static (no second link)"; continue; fi
    old=$(stat -c %s "$st/$f"); cp "$s" "$W/x.wasm"
    "$WALI_LLVM/llvm-objcopy" --wildcard --remove-section='.debug*' "$W/x.wasm" "$W/x.nd" 2>/dev/null && mv "$W/x.nd" "$W/x.wasm"
    if grep -qx "$p" "$ROOT/build/workarounds/fpcast-all.txt"; then "$WOPT" --fpcast-emu --pass-arg=max-func-params@32 -O2 -g "$W/x.wasm" -o "$W/x.fpc" && mv "$W/x.fpc" "$W/x.wasm"; fi
    "$WALI_LLVM/llvm-objcopy" --wildcard --remove-section='.debug*' "$W/x.wasm" "$W/x.nd" 2>/dev/null && mv "$W/x.nd" "$W/x.wasm"
    node "$LT" deps "$SHLIB_DIR/exported.txt" "$SO" "$W/x.wasm" | head -1 | sed "s|^|  $p $f: |" | tee -a "$REPORT"
    node "$LT" ldinfo "$W/x.wasm"; chmod 755 "$W/x.wasm"; mv "$W/x.wasm" "$st/$f"
    say "  $p $f: $old -> $(stat -c %s "$st/$f") bytes"
    [ $first = 1 ] || echo ',' >> "$OUT/sizes.json"; first=0; echo "\"$p:${f#./}\": [$old, $(stat -c %s "$st/$f")]" >> "$OUT/sizes.json"
  done
  tar czf "$OUT/$p.pkg.tar.gz" -C "$st" --owner=0 --group=0 $(cd "$st" && ls -A); rm -rf "$st"
  say "$p.pkg.tar.gz: $(stat -c %s "$pk") -> $(stat -c %s "$OUT/$p.pkg.tar.gz") bytes"
done
echo '}' >> "$OUT/sizes.json"
mkdir -p "$W/libstage/usr/lib"; cp "$SO"/*.so "$W/libstage/usr/lib/"; tar czf "$OUT/walios-shlibs.tar.gz" -C "$W/libstage" --owner=0 --group=0 usr
say "walios-shlibs.tar.gz: $(stat -c %s "$OUT/walios-shlibs.tar.gz") bytes, $(du -cb "$SO"/*.so | tail -1 | cut -f1) unpacked [$(el)]"
cp "$SHLIB_DIR/link.log" "$OUT/link.log"; for p in $PKGS; do [ -f "$W/res/$p.log" ] && cp "$W/res/$p.log" "$OUT/$p.log"; done
# every program resolved against the libraries, offline, as Penguin's loader would (missing library or symbol, a library to-block
# breaks): all problems of the build at once, in the report
mkdir -p "$W/check"; for t in "$OUT"/*.tar.gz; do tar xzf "$t" -C "$W/check"; done
say "link check:"; node "$HERE/check-links.mjs" "$W/check" 2>&1 | grep -v "MODULE_TYPELESS\|Reparsing\|eliminate this\|trace-warnings" | head -150 | tee -a "$REPORT"; rm -rf "$W/check"
