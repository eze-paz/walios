# build.sh <name> <blink commit> [extra flags]: o/<name>.wasm
echo "N=$1" >> $GITHUB_ENV; export BLINK_XCFLAGS="${*:3}"; sed -i "s/^BLINK_REF=.*/BLINK_REF=$2/" build/os/blink/build.sh
(sudo apt-get update -qq && sudo apt-get install -y -qq libbsd-dev libxml2) >/dev/null; bash build/compiler/toolchain.sh "$RUNNER_TEMP/tc" >/dev/null; bash build/compiler/libc-envpatch.sh "$RUNNER_TEMP/tc"
printf '#!/bin/sh\nWALI_HOST_ENV=1 exec timeout -k 5 120 node %s "$@"\n' "$PWD/tests/host/host.js" | sudo tee /usr/local/bin/wali-run >/dev/null; sudo chmod +x /usr/local/bin/wali-run
[ -e /proc/sys/fs/binfmt_misc/register ] || sudo mount -t binfmt_misc binfmt_misc /proc/sys/fs/binfmt_misc
echo ':wasm:M::\x00asm::/usr/local/bin/wali-run:' | sudo tee /proc/sys/fs/binfmt_misc/register >/dev/null || true
WALI_TC="$RUNNER_TEMP/tc" bash build/os/blink/build.sh "$RUNNER_TEMP/out" 2>&1 | tail -30; mkdir -p o; cp "$RUNNER_TEMP/out/blink.wasm" o/$1.wasm
