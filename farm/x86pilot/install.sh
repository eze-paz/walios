#!/bin/sh
# install.sh: runs in an alpine:edge (x86_64) container. For each line "<target> <arch> <pkg>..."
# of /out/plan.txt, installs Alpine's own build of <pkg>... (and everything it depends on) into
# its own root /out/roots/<target>, as `apk add` would on such a machine, plus the base every
# Alpine system has (alpine-baselayout, busybox with its applet links, /bin/sh), and lists
# every installed package's files (/out/roots/<target>.files: "<pkg> contains:" blocks).
# --no-scripts: post-install hooks stay out; busybox's applet links (its trigger) are made by
# running that root's busybox --install here (x86-64 roots only: this container is x86-64).
set -u
mkdir -p /out/roots /out/apkcache
E=https://dl-cdn.alpinelinux.org/alpine/edge
while read -r t arch pkgs; do
  [ -n "$t" ] || continue
  r=/out/roots/$t
  if [ "$arch" = x86_64 ]; then
    set -- --keys-dir /etc/apk/keys --repositories-file /etc/apk/repositories --cache-dir /out/apkcache
    base="alpine-baselayout busybox busybox-binsh"
  else   # another architecture's files (firmware, kernels): data only
    set -- --arch "$arch" --allow-untrusted --repositories-file /dev/null -X $E/main -X $E/community
    base=""
  fi
  if apk add -q --root "$r" --initdb --no-scripts "$@" $base $pkgs >"$r.apk.log" 2>&1; then
    [ "$arch" = x86_64 ] && [ -x "$r/bin/busybox" ] && chroot "$r" /bin/busybox --install -s 2>/dev/null
    apk --root "$r" info -q 2>/dev/null | while read -r p; do apk --root "$r" info -L "$p" 2>/dev/null; done >"$r.files"
    echo "ok   $t [$arch] ($(apk --root "$r" info -q 2>/dev/null | wc -l) packages, $(du -sm "$r" | cut -f1) MB)"
  else
    echo "FAIL $t [$arch]: $(tail -n 3 "$r.apk.log" | tr '\n' ' ')"
  fi
done < /out/plan.txt
