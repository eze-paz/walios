#!/usr/bin/env bash
# bash release-publish.sh <release tag>   (in penguin/): publishes the binaries that penguin-release.yml put on a GitHub release to walios's
# Dropbox, from the walios server, where the walios-pkgs credential lives (it never leaves the server and is never printed).
# release/files.json comes back with the links: commit and push it, and the workflow tests it and commits the scripts next to it.
set -euo pipefail
tag=$1; here=$(cd "$(dirname "$0")" && pwd); SSH=${SSH:-ssh}; [ -x C:/Windows/System32/OpenSSH/ssh.exe ] && SSH=C:/Windows/System32/OpenSSH/ssh.exe
rel=https://github.com/eze-paz/walios/releases/download/$tag; d=/tmp/penguin-release-$$
"$SSH" -o BatchMode=yes sandpie "set -e; trap 'rm -rf $d' EXIT; mkdir -p $d/penguin $d/out; ln -s /opt/walios/build $d/build; cd $d/out
  for f in files.json vmlinux-hib.wasm.gz vmlinux.wasm.gz init.cpio.gz init-webkit.cpio.gz; do curl -fsSL --retry 3 -o \$f $rel/\$f; done
  cat > $d/penguin/release-publish.mjs; cd $d; DBX_CRED=/opt/sandpie-server/secrets/dropbox-pkgs.json node penguin/release-publish.mjs out
  cat out/files.json" < "$here/release-publish.mjs" > "$here/release/files.json.new"
node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$here/release/files.json.new" && mv "$here/release/files.json.new" "$here/release/files.json"
cat "$here/release/files.json"
