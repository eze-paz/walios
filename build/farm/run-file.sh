#!/bin/bash
# run-file.sh <farm run tag> <index.json | overlays.tar.gz | overlays-N.tar.gz | logs.tar.gz> <out>
# Fetches a farm run's own file. Runs up to December 2026 have a release each (<tag>/<file>); later
# ones are in the permanent releases (packages-N/<tag>.<file>, build/farm/publish-run.mjs). Public
# download links, not the API (a dozen jobs at once spend its rate limit). Exit 1: no such file.
R="https://github.com/${GITHUB_REPOSITORY:-eze-paz/walios}/releases/download"
get() { curl -fsSL --retry 5 --retry-delay 5 -o "$2" "$1" 2>/dev/null; }
get "$R/$1/$2" "$3" && exit 0
for n in $(seq 1 99); do
  get "$R/packages-$n/$1.$2" "$3" && exit 0
  [ "$(curl -s -o /dev/null -w '%{http_code}' "https://github.com/${GITHUB_REPOSITORY:-eze-paz/walios}/releases/tag/packages-$n")" = 200 ] || exit 1
done; exit 1
