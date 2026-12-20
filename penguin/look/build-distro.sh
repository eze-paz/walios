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
  for s in gtk-3.0 xfwm4; do [ -d "$x/usr/share/themes/$t/$s" ] && cp -a "$x/usr/share/themes/$t/$s" "$r/usr/share/themes/$t/"; done
  svg2png "$r/usr/share/themes/$t"; done; }
# walios's gdk-pixbuf reads PNG and JPEG only: a theme's SVG pictures (xfwm4 buttons, GTK check boxes) become PNG at their own size, links
# follow, and the CSS asks for the PNG
svg2png() { local f; find "$1" -name '*.svg' -type f | while read -r f; do rsvg-convert "$f" -o "${f%.svg}.png" && rm "$f"; done
  find "$1" -name '*.svg' -type l | while read -r f; do ln -sf "$(readlink "$f" | sed 's/\.svg$/.png/')" "${f%.svg}.png"; rm "$f"; done
  find "$1" -name '*.css' -type f -exec sed -i -E 's/\.svg(["'"'"')])/.png\1/g' {} +; }
icons() { for t; do [ -d "$x/usr/share/icons/$t" ] || { echo "no icons $t; there are: $(ls "$x/usr/share/icons" | tr '\n' ' ')" >&2; exit 1; }
  python3 "$here/icons.py" "$x/usr/share/icons/$t" "$r/usr/share/icons/$t" "$APPS"; done; }
fonts() { local n=0 f; while read -r f; do cp "$f" "$r/usr/share/fonts/penguin/"; n=$((n+1)); done < <(find "$x/usr/share/fonts" -type f \( -name '*.ttf' -o -name '*.otf' \) | grep -E "$1" || true)
  [ $n -gt 0 ] || { echo "no fonts match $1; there are:" >&2; find "$x/usr/share/fonts" -type f | head -40 >&2; exit 1; }; }
sudo apt-get update -qq >/dev/null; sudo apt-get install -y -qq librsvg2-bin python3-pil fontconfig sassc libglib2.0-dev-bin libxml2-utils >/dev/null
# vinceliuice's themes and icons (GPL-3.0), installed by their own install.sh into a folder; GTK themes kept by name (regex), all of them listed
vl() { local repo=$1 dir; dir=$w/src/$repo; shift; mkdir -p "$x/usr/share/themes" "$x/usr/share/icons"; git clone -q --depth 1 https://github.com/vinceliuice/$repo "$dir"; ( cd "$dir" && git log -1 --format="$repo %h %cs" >&2; sed -i 's/^\s*install_app\s*$/  :   # penguin: no theme-switcher app/' install.sh; ./install.sh -d "$x/usr/share/$( [[ $repo == *icon* ]] && echo icons || echo themes)" "$@" >"$w/$repo.log" 2>&1 ) || { echo "install failed: $repo" >&2; tail -60 "$w/$repo.log" | sed 's/\x1b\[[0-9;]*m//g' >&2; exit 1; }
  cp "$dir/COPYING" "$r/usr/share/licenses/penguin-look/$repo.COPYING" 2>/dev/null || cp "$dir/LICENSE" "$r/usr/share/licenses/penguin-look/$repo.LICENSE" 2>/dev/null || true; }
# WhiteSur's install.sh stops on the runner without a message (it sends its errors to a file of its own); its repository has the themes built
wsrel() { local d=$w/src/WhiteSur-gtk-theme c; git clone -q --depth 1 https://github.com/vinceliuice/WhiteSur-gtk-theme "$d"; git -C "$d" log -1 --format="WhiteSur-gtk-theme %h %cs" >&2
  mkdir -p "$x/usr/share/themes"; for c in Light Dark; do tar -xJf "$d/release/WhiteSur-$c.tar.xz" -C "$x/usr/share/themes"; done
  cp "$d/COPYING" "$r/usr/share/licenses/penguin-look/WhiteSur-gtk-theme.COPYING" 2>/dev/null || cp "$d/LICENSE" "$r/usr/share/licenses/penguin-look/WhiteSur-gtk-theme.LICENSE" 2>/dev/null || true; }
gtkre() { echo "themes there: $(ls "$x/usr/share/themes" | tr '\n' ' ')" >&2; gtk $(ls "$x/usr/share/themes" | grep -E "^($1)$"); }
# the wallpaper of the second round: a landscape photo (Unsplash License), cropped to 16:10
photo() { curl -fsSL -o "$w/photo.jpg" "https://images.unsplash.com/photo-1559310589-2673bfe16970?w=3840&q=90&fm=jpg"
  python3 - "$w/photo.jpg" "$r/usr/share/backgrounds/penguin/wallpaper.jpg" <<'PY'
import sys; from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB'); w, h = im.size; th = int(w * 10 / 16)
if th <= h: im = im.crop((0, (h - th) // 2, w, (h - th) // 2 + th))
else: tw = int(h * 16 / 10); im = im.crop(((w - tw) // 2, 0, (w - tw) // 2 + tw, h))
im.resize((3200, 2000), Image.LANCZOS).save(sys.argv[2], quality=88, optimize=True); print('photo', w, h, file=sys.stderr)
PY
  printf 'Wallpaper: "A turquoise lake reflecting snow-capped mountains and pine forests under a cloudy sky" by Adam Vradenburg,\nhttps://unsplash.com/photos/turquoise-lake-reflecting-snow-capped-mountains-GA09PKfRIQY, Unsplash License (https://unsplash.com/license).\n' > "$r/usr/share/licenses/penguin-look/wallpaper.txt"; }
case $v in
  mint)    get mint-themes; get mint-y-icons; get fonts-ubuntu; gtk Mint-Y; icons Mint-Y; fonts '/Ubuntu[^/]*$' ;;
  xubuntu) get greybird-gtk-theme; get elementary-xfce-icon-theme; get fonts-noto-core; gtk Greybird; icons elementary-xfce elementary-xfce-dark
           fonts '/NotoSans-(Regular|Bold|Italic|Medium)\.ttf$' ;;
  yaru)    get yaru-theme-gtk; get yaru-theme-icon; get fonts-ubuntu; gtk Yaru; icons Yaru; fonts '/Ubuntu[^/]*$' ;;
  whitesur) wsrel; vl WhiteSur-icon-theme; get fonts-inter; gtkre 'WhiteSur-(Light|Dark)'; icons WhiteSur; fonts '/Inter-(Regular|Medium|SemiBold|Bold|Italic)\.otf$' ;;
  orchis)  vl Orchis-theme -c light -c dark; vl Tela-icon-theme; get fonts-roboto-unhinted; gtkre 'Orchis(-Light|-Dark)?'; icons Tela-dark; fonts '/Roboto-(Regular|Medium|Bold|Italic)\.ttf$' ;;
  fluent)  vl Fluent-gtk-theme -c light -c dark; vl Fluent-icon-theme; get fonts-noto-core; gtkre 'Fluent(-Light|-Dark)?'; icons Fluent; fonts '/NotoSans-(Regular|Bold|Italic|Medium|SemiBold)\.ttf$' ;;
  *) echo "variant: mint, xubuntu, yaru, whitesur, orchis or fluent" >&2; exit 2 ;;
esac
find "$r/usr/share/icons" -xtype l -delete
case $v in whitesur|orchis|fluent) photo ;; *)
rsvg-convert -w 2560 -h 1600 "$here/neutral.svg" -o "$w/wall.png"
python3 -c 'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("RGB").save(sys.argv[2], quality=92)' "$w/wall.png" "$r/usr/share/backgrounds/penguin/wallpaper.jpg" ;; esac
echo "fonts:" >&2; fc-scan --format '  %{file}: %{family} / %{style}\n' "$r/usr/share/fonts/penguin" | sed "s|$r||" >&2
echo "themes: $(ls "$r/usr/share/themes" | tr '\n' ' ')" >&2; for t in "$r"/usr/share/themes/*; do echo "  $(basename "$t"): $(ls "$t" | tr '\n' ' ')" >&2; done
echo "files: $(find "$r" -type f | wc -l), links: $(find "$r" -type l | wc -l)" >&2
(cd "$r" && tar --owner=0 --group=0 --numeric-owner -czf "$out/penguin-look-$v.tar.gz" usr); ls -l "$out/penguin-look-$v.tar.gz" >&2
