#!/bin/sh
# install.sh: runs in an alpine:edge (x86_64) container. For each line "<target> <pkg>..." of
# /out/plan.txt, installs Alpine's own x86-64 build of <pkg>... (and everything it depends on)
# into its own root /out/roots/<target>, as `apk add` would on an x86-64 Alpine machine, and
# lists every installed package's files (/out/roots/<target>.files: "<pkg> contains:" blocks).
# --no-scripts: nothing of the root runs here (post-install hooks would run x86 code in it
# anyway; the pilot is about the files). The packages' own downloads are shared (cache dir).
set -u
mkdir -p /out/roots /out/apkcache
while read -r t pkgs; do
  [ -n "$t" ] || continue
  r=/out/roots/$t
  if apk add -q --root "$r" --initdb --no-scripts --keys-dir /etc/apk/keys \
       --repositories-file /etc/apk/repositories --cache-dir /out/apkcache $pkgs >"$r.apk.log" 2>&1; then
    apk --root "$r" info -q 2>/dev/null | while read -r p; do apk --root "$r" info -L "$p" 2>/dev/null; done >"$r.files"
    echo "ok   $t ($(apk --root "$r" info -q 2>/dev/null | wc -l) packages, $(du -sm "$r" | cut -f1) MB)"
  else
    echo "FAIL $t: $(tail -n 3 "$r.apk.log" | tr '\n' ' ')"
  fi
done < /out/plan.txt
