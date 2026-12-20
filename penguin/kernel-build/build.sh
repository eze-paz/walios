#!/usr/bin/env bash
# Builds Penguin's kernel package with Nix, the way tombl/distro (low.land) builds its own:
#   bash penguin/kernel-build/build.sh <work dir> [toolchain]     (toolchain: only fetch the source and build tombl's clang)
# Needs Nix with flakes and the linuxwasm.cachix.org substituter (its clang fork is a 2-hour build).
# Leaves in <work dir>/out:
#   stock/    low.land's kernel rebuilt from the pinned source: vmlinux.wasm, dist/ (host), bytes/
#             (low.land's guest/ is left out: Penguin does not load it, and it needs the whole userland built)
#   penguin/  the same with penguin.config appended to the kernel's defconfig
#   penguin-kernel-<variant>.tar.gz   static/<variant>-<sha8 of vmlinux>/... (what Penguin's vendor/low holds)
#   report.md
# Runs on GitHub Actions (penguin-kernel.yml) or the Mac mini runner, never on the walios PC.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/pin.env"
work=$(mkdir -p "$1" && cd "$1" && pwd)
out=$work/out; rm -rf "$out"; mkdir -p "$out"
rep=$out/report.md
say() { echo "$*" | tee -a "$rep"; }
sys=$(nix eval --impure --raw --expr builtins.currentSystem)

[ -d "$work/distro" ] || git clone -q https://github.com/tombl/distro "$work/distro"
git -C "$work/distro" fetch -q origin "$DISTRO_REV"; git -C "$work/distro" checkout -q "$DISTRO_REV"
cd "$work/distro"
if [ "${2:-}" = toolchain ]; then nix build -L ".#llvm-toolchain-unwrapped" -o "$work/toolchain"; exit 0; fi

say "# Penguin kernel build"
say ""
say "- tombl/distro $DISTRO_REV, $(grep -o 'rev = "[0-9a-f]*"' distro/by-name/linux/package.nix | head -1 | sed 's/rev = /tombl\/linux /'), system $sys"

# 1. low.land's kernel. A plain build may come from the cache; --rebuild builds it here and fails if the bytes differ.
nix build -L ".#linux" -o "$work/linux-stock"
s0=$(date +%s)
if nix build -L ".#linux" --rebuild -o "$work/linux-stock"; then
  say "- stock kernel rebuilt here and identical to the cached build ($(( $(date +%s) - s0 )) s)"
else
  say "- stock kernel: --rebuild did not reproduce the cached build (see the job log)"
fi
nix build -L ".#kernel" ".#bytes" -o "$work/js"

# 2. With penguin.config appended to the defconfig, and Penguin's patches (patches/*.patch, in name order) applied to the source.
cfg=$here/penguin.config
pat=""; for f in "$here"/patches/*.patch; do if [ -e "$f" ]; then pat="$pat
    patch -p1 --forward < \${$f}"; fi; done
s0=$(date +%s)
nix build -L --impure -o "$work/linux-penguin" --expr "
  let f = builtins.getFlake \"path:$work/distro\"; l = f.packages.$sys.linux; in
  l.overrideAttrs (o: { pname = \"linux-penguin\"; postPatch = (o.postPatch or \"\") + ''
    cat \${$cfg} >> arch/wasm/configs/defconfig$pat
  ''; postBuild = (o.postBuild or \"\") + ''
    cp .config \$out/config
  ''; })"
say "- penguin kernel built in $(( $(date +%s) - s0 )) s"
for f in "$here"/patches/*.patch; do if [ -e "$f" ]; then say "  - patch $(basename "$f")"; fi; done
for o in $(grep -o '^CONFIG_[A-Z0-9_]*' "$cfg"); do
  say "  - $(grep -E "^$o=|^# $o is not set" "$work/linux-penguin/config" || echo "$o missing")"
done
{ echo "<details><summary>penguin .config (set options)</summary>"; echo; echo '```'; grep -v '^#\|^$' "$work/linux-penguin/config"; echo '```'; echo "</details>"; } >> "$rep"

# 3. Packages: the layout of low.land's static/<id>/ folder.
pack() { # variant vmlinux
  local v=$1 sha; sha=$(sha256sum "$2" | cut -c1-64)
  local d=$out/$v/static/$v-${sha:0:8}; mkdir -p "$d"
  cp -L "$2" "$d/vmlinux.wasm"
  cp -rL "$work/js/dist" "$d/dist"                 # @lowland/kernel (the host)
  cp -rL "$work/js-1/dist" "$d/bytes"              # @lowland/bytes
  chmod -R u+w "$out/$v"
  tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -C "$out/$v" -cf - static | gzip -9n > "$out/penguin-kernel-$v.tar.gz"
}
pack stock "$work/linux-stock/vmlinux.wasm"
pack penguin "$work/linux-penguin/vmlinux.wasm"

# 4. Compare with low.land.
say ""
say "## Against low.land ($LOWLAND_STATIC)"
ss=$(sha256sum "$work/linux-stock/vmlinux.wasm" | cut -c1-64)
if [ "$ss" = "$LOWLAND_VMLINUX_SHA256" ]; then say "- vmlinux.wasm: identical ($ss)"; else say "- vmlinux.wasm: DIFFERS: built $ss, low.land $LOWLAND_VMLINUX_SHA256"; fi
same=0; diff=0; miss=0
st=$(ls -d "$out"/stock/static/*)
for f in $(cd "$st" && find dist bytes -name '*.js' | sort); do
  if curl -fsSL "https://low.land/static/$LOWLAND_STATIC/$f" -o "$work/ll.js" 2>/dev/null; then
    if cmp -s "$work/ll.js" "$st/$f"; then same=$((same+1)); else diff=$((diff+1)); say "- differs: $f"; fi
  else miss=$((miss+1)); fi
done
say "- host .js files: $same identical, $diff differ, $miss not on low.land (not loaded by its page)"

# 5. Sizes and the configs.
say ""
say "## Sizes (bytes)"
say ""
say "| | vmlinux.wasm | gzip -9 | brotli -q 11 | package .tar.gz |"
say "|---|---:|---:|---:|---:|"
for v in stock penguin; do
  w=$(ls "$out"/$v/static/*/vmlinux.wasm)
  say "| $v | $(stat -c %s "$w") | $(gzip -9c "$w" | wc -c) | $(brotli -q 11 -c "$w" | wc -c) | $(stat -c %s "$out/penguin-kernel-$v.tar.gz") |"
done
for v in stock penguin; do
  w=$(ls "$out"/$v/static/*/vmlinux.wasm)
  say "- $v: $(grep -a -o 'Linux version [^%]*SMP [0-9-]*' "$w" | head -1), sha256 $(sha256sum "$w" | cut -c1-64)"
done
( cd "$out" && sha256sum penguin-kernel-*.tar.gz ) | sed 's/^/    /' >> "$rep"
