#!/bin/sh
# Penguin's desktop look, as one data package (no programs): penguin-look.tar.gz. Runs in an Alpine container (penguin-look.yml):
#   docker run --rm -v "$PWD:/w" alpine:3.23 sh /w/penguin/look/build.sh /w/out
# From Alpine's noarch packages:
#   - adw-gtk3 (GTK 3 theme in libadwaita's look; plain CSS), light and dark;
#   - Papirus icons (Papirus, Papirus-Dark), each SVG rendered to PNG at its own size: walios's gdk-pixbuf has PNG and JPEG loaders only
#     (the farm renders Adwaita the same way, build/workarounds/aports/community/adwaita-icon-theme). Symbolic icons are left to Adwaita's renders;
#   - Inter (UI) and JetBrains Mono (terminal) fonts, the variable versions (one file each);
# and penguin/look/wallpaper.svg rendered to a JPEG. Config files (xfconf, GTK, fontconfig) are not in here: they are text in penguin/look/config.
set -eu
out=${1:?out dir}; here=$(cd "$(dirname "$0")" && pwd); w=/tmp/look; r=$w/root
SIZES=${SIZES:-16x16 24x24 32x32 48x48}
apk add --no-cache adw-gtk3 papirus-icon-theme font-inter font-jetbrains-mono-vf rsvg-convert py3-pillow findutils tar >/dev/null
rm -rf "$w"; mkdir -p "$r/usr/share/themes" "$r/usr/share/icons" "$r/usr/share/fonts/penguin" "$r/usr/share/backgrounds/penguin" "$out"

# GTK theme
for t in adw-gtk3 adw-gtk3-dark; do cp -a /usr/share/themes/$t "$r/usr/share/themes/"; done
find "$r/usr/share/themes" -name 'gtk-4.0' -prune -exec rm -rf {} +   # GTK 4 is not used here

# icons: each real (not linked) size/context folder; links stay links, to the .png. Of Papirus's thousands of application icons only those
# of programs Penguin has or may run (APPS); any other name falls through to Adwaita's.
APPS=${APPS:-org\.xfce\.|xfce|thunar|Thunar|utilities-|terminal|xterm|system-|preferences-|applications-|accessories-|user-|help-|internet-|web-browser|chromium|chrome|google-chrome|firefox|python|idle|text-editor|gedit|mousepad|org\.gnome\.|file-manager|nautilus|atril|evince|ristretto|image-viewer|eog|netsurf|htop|vim|gvim|emacs|nvim|code|visual-studio-code|calculator|galculator|libreoffice|gimp|inkscape|vlc|mpv|git|xfwm4|xfdesktop|start-here|distributor-logo|tux|linux|dbus|gnome-|kitty|alacritty|foot|xpdf|zathura|okular|dolphin|konsole|qterminal|lxterminal|sqlite|jupyter|node|java|rust|golang|go|bash|lua|ruby|perl|php|octave|r-|rstudio|julia|blender|krita|audacity|obs|steam|tilix|geany|kate|ark|file-roller|archive|xarchiver|abiword|gnumeric|evolution|thunderbird|mail|transmission|qbittorrent|clementine|rhythmbox|totem|cheese|shotwell|darktable|scribus|freecad|kicad|wireshark|filezilla|remmina|virt-|qemu|docker|htop|btop|conky|xclock|xcalc|xeyes|xlogo|xedit|xman|bitmap|display|deepin-|cs-|multimedia-|office-|graphics-|development-|games-|education-|science-|settings-|keyboard|mouse|display|monitor|printer|scanner|network|bluetooth|sound|audio|video|camera|clock|calendar|weather|map|notes|todo|contacts|calc|editor|viewer|player|browser|reader|manager|monitor|tool|config|setting|update|package|software|store|install|xfce4-}
render() { # theme size: renders /usr/share/icons/$1/$2/<ctx>/*.svg into $r
  for c in /usr/share/icons/$1/$2/*/; do c=${c%/}; [ -L "$c" ] && continue; n=${c##*/}; d=$r/usr/share/icons/$1/$2/$n; mkdir -p "$d"; px=${2%%x*}
    keep=.; [ "$n" = apps ] && keep="/($APPS)[^/]*\.svg$"
    # folders in blue only (the other 24 colours are 90 icons each); Papirus's own small actions and panel icons are drawn for light
    # backgrounds, and Papirus-Dark has its own (or does without: Adwaita's)
    [ "$n" = places ] && keep="/([^f]|f[^o]|folder-blue|folder\.|fo[^l]|folder$)[^/]*\.svg$|/(folder|folder-[a-z]+)\.svg$"
    case "$1/$2/$n" in Papirus/16x16/actions|Papirus/24x24/actions|*/panel) continue;; esac
    find "$c" -maxdepth 1 -type l -name '*.svg' | grep -E "$keep" | while read -r f; do t=$(readlink "$f"); ln -sf "${t%.svg}.png" "$d/$(basename "${f%.svg}").png"; done
    find "$c" -maxdepth 1 -type f -name '*.svg' | grep -E "$keep" | tr '\n' '\0' | xargs -0 -r -P "$(nproc)" -n 64 sh -c 'd=$0 px=$1; shift; for f; do b=${f##*/}; rsvg-convert -w $px -h $px "$f" -o "$d/${b%.svg}.png" || echo "skip $f" >&2; done' "$d" "$px"
  done; }
for t in Papirus Papirus-Dark; do
  for s in $SIZES; do [ -d /usr/share/icons/$t/$s ] && [ ! -L /usr/share/icons/$t/$s ] && render $t $s; done
  # index.theme: only the PNG folders made here; the rest comes from the themes inherited (Papirus-Dark -> Papirus -> Adwaita's PNG renders -> hicolor)
  i=$r/usr/share/icons/$t/index.theme; dirs=$(cd "$r/usr/share/icons/$t" && find . -mindepth 2 -maxdepth 2 -type d | sed 's|^\./||' | sort | tr '\n' , | sed 's/,$//')
  inh=Adwaita,hicolor; [ $t = Papirus-Dark ] && inh=Papirus,Adwaita,hicolor
  { printf '[Icon Theme]\nName=%s\nComment=Papirus (PNG renders for Penguin)\nInherits=%s\nExample=folder\nDirectories=%s\n' $t $inh "$dirs"
    echo "$dirs" | tr , '\n' | while read -r d; do printf '\n[%s]\nSize=%s\nType=Fixed\nContext=%s\n' "$d" "${d%%x*}" "${d#*/}"; done; } > "$i"
  echo "$t: $(find "$r/usr/share/icons/$t" -name '*.png' -type f | wc -l) PNGs, $(find "$r/usr/share/icons/$t" -type l | wc -l) links" >&2
done
# links whose target was not rendered (a symbolic or scalable icon, another size): removed, so the lookup falls through to the inherited themes
find "$r/usr/share/icons" -xtype l -delete

# fonts
find /usr/share/fonts -iname 'InterVariable*.ttf' -exec cp {} "$r/usr/share/fonts/penguin/" \;
find /usr/share/fonts -iname 'JetBrainsMono*\[*.ttf' -exec cp {} "$r/usr/share/fonts/penguin/" \;
ls "$r/usr/share/fonts/penguin" >&2

# wallpaper
rsvg-convert -w 2560 -h 1600 "$here/wallpaper.svg" -o $w/wall.png
python3 -c 'import sys; from PIL import Image; Image.open(sys.argv[1]).convert("RGB").save(sys.argv[2], quality=90, optimize=True, progressive=False)' $w/wall.png "$r/usr/share/backgrounds/penguin/wallpaper.jpg"
cp $w/wall.png "$out/wallpaper-preview.png"

# licences of what is packed
mkdir -p "$r/usr/share/licenses/penguin-look"
for p in adw-gtk3 papirus-icon-theme font-inter font-jetbrains-mono-vf; do apk info -d -L "$p" 2>/dev/null | grep -i -E 'licen|copying' | head -3 | while read -r f; do [ -f "/$f" ] && cp "/$f" "$r/usr/share/licenses/penguin-look/$p-$(basename "$f")"; done; done
apk info -a adw-gtk3 papirus-icon-theme font-inter font-jetbrains-mono-vf 2>/dev/null | grep -E '^(.* description:|.* license:)' -A1 | grep -v -- -- > "$r/usr/share/licenses/penguin-look/PACKAGES" || true

(cd "$r" && tar --owner=0 --group=0 --numeric-owner -czf "$out/penguin-look.tar.gz" usr)
ls -l "$out" >&2; du -sh "$r/usr/share/"* >&2
