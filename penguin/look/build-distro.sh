#!/usr/bin/env bash
# Look packs in the looks of popular distributions, for the owner to compare (notes/look.md): only the distributions' own themes, icons and fonts
# (GPL, CC-BY-SA, Ubuntu Font Licence), no logos, no wallpapers of theirs (all use look/neutral.svg). Runs on an Ubuntu 24.04 GitHub runner:
#   bash penguin/look/build-distro.sh <mint|xubuntu|yaru> <out dir>     -> <out>/penguin-look-<variant>.tar.gz
# Packages: Ubuntu's archive (apt-get download), else Linux Mint's own pool. Icons go through icons.py (PNG only, 16-48 px, trimmed).
set -euo pipefail
v=$1; out=$(realpath -m "$2"); here=$(cd "$(dirname "$0")" && pwd); w=$(mktemp -d); x=$w/x; r=$w/root
mkdir -p "$out" "$w/debs" "$x" "$r/usr/share/themes" "$r/usr/share/icons" "$r/usr/share/fonts/penguin" "$r/usr/share/backgrounds/penguin" "$r/usr/share/licenses/penguin-look"
APPS=$(sed -n 's/^APPS=\${APPS:-\(.*\)}$/\1/p' "$here/build.sh")
get() { local p=$1; ( cd "$w/debs" && apt-get download "$p" >/dev/null 2>&1 ) || {
    local u=http://packages.linuxmint.com/pool/main/${p:0:1}/$p/ f; f=$(curl -fsSL "$u" | grep -o -E "${p}_[^\"<>]*_all\.deb" | sort -uV | tail -1)
    [ -n "$f" ] || { echo "no package $p" >&2; return 1; }; curl -fsSL -o "$w/debs/$f" "$u$f"; }
  local d; d=$(ls "$w/debs/${p}_"*.deb | head -1); echo "$(basename "$d")" >&2; dpkg-deb -x "$d" "$x"
  [ -f "$x/usr/share/doc/$p/copyright" ] && cp "$x/usr/share/doc/$p/copyright" "$r/usr/share/licenses/penguin-look/$p.copyright" || true; }
gtk() { for t; do [ -d "$x/usr/share/themes/$t" ] || { echo "no theme $t; there are: $(ls "$x/usr/share/themes" | tr '\n' ' ')" >&2; exit 1; }
  mkdir -p "$r/usr/share/themes/$t"; cp -a "$x/usr/share/themes/$t/index.theme" "$r/usr/share/themes/$t/" 2>/dev/null || true
  for s in gtk-3.0 xfwm4; do [ -d "$x/usr/share/themes/$t/$s" ] && cp -a "$x/usr/share/themes/$t/$s" "$r/usr/share/themes/$t/"; done; done; }
icons() { for t; do [ -d "$x/usr/share/icons/$t" ] || { echo "no icons $t; there are: $(ls "$x/usr/share/icons" | tr '\n' ' ')" >&2; exit 1; }
  python3 "$here/icons.py" "$x/usr/share/icons/$t" "$r/usr/share/icons/$t" "$APPS"; done; }
fonts() { find "$x/usr/share/fonts" -type f \( -name '*.ttf' -o -name '*.otf' \) | grep -E "$1" | while read -r f; do cp "$f" "$r/usr/share/fonts/penguin/"; done; }
sudo apt-get update -qq >/dev/null; sudo apt-get install -y -qq librsvg2-bin python3-pil fontconfig >/dev/null
case $v in
  mint)    get mint-themes; get mint-y-icons; get fonts-ubuntu; gtk Mint-Y; icons Mint-Y; fonts '/Ubuntu[^/]*$' ;;
  xubuntu) get greybird-gtk-theme; get elementary-xfce-icon-theme; get fonts-noto-core; gtk Greybird; icons elementary-xfce elementary-xfce-dark
           fonts '/NotoSans-(Regular|Bold|Italic|Medium)\.ttf$' ;;
  yaru)    get yaru-theme-gtk; get yaru-theme-icon; get fonts-ubuntu; gtk Yaru; icons Yaru; fonts '/Ubuntu[^/]*$' ;;
  *) echo "variant: mint, xubuntu or yaru" >&2; exit 2 ;;
esac
find "$r/usr/share/icons" -xtype l -delete
rsvg-convert -w 2560 -h 1600 "$here/neutral.svg" -o "$w/wall.png"
python3 -c 'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("RGB").save(sys.argv[2], quality=92)' "$w/wall.png" "$r/usr/share/backgrounds/penguin/wallpaper.jpg"
echo "fonts:" >&2; fc-scan --format '  %{file}: %{family} / %{style}\n' "$r/usr/share/fonts/penguin" | sed "s|$r||" >&2
echo "themes: $(ls "$r/usr/share/themes" | tr '\n' ' ')" >&2; for t in "$r"/usr/share/themes/*; do echo "  $(basename "$t"): $(ls "$t" | tr '\n' ' ')" >&2; done
echo "files: $(find "$r" -type f | wc -l), links: $(find "$r" -type l | wc -l)" >&2
(cd "$r" && tar --owner=0 --group=0 --numeric-owner -czf "$out/penguin-look-$v.tar.gz" usr); ls -l "$out/penguin-look-$v.tar.gz" >&2
