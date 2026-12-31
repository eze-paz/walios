#!/bin/bash
# get.sh <build> <file> <out>: fetch a file of a build, e.g. get.sh blink-wali-135 blink.wasm blink.wasm.
# It is asset <build>.<file> of the prototypes release (put.mjs), or of packages-N for what the
# toolchain needs. A fork's own builds come first, then eze-paz/walios's. Public download links, not
# the API (a dozen jobs at once spend its rate limit). Exit 1: there is no such file.
for repo in $(printf '%s\n' "${GITHUB_REPOSITORY:-eze-paz/walios}" eze-paz/walios | uniq); do
  R="https://github.com/$repo/releases"
  for k in prototypes packages; do
    for n in $(seq 1 99); do
      r=$k-$n; [ "$r" = prototypes-1 ] && r=prototypes
      curl -fsSL --retry 5 --retry-delay 5 -o "$3" "$R/download/$r/$1.$2" 2>/dev/null && exit 0
      [ "$(curl -sL -o /dev/null -w '%{http_code}' "$R/tag/$r")" = 404 ] && break
    done
  done
done
echo "get.sh: no $2 of $1" >&2; exit 1
