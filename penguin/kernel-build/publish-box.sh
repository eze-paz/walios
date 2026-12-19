#!/usr/bin/env bash
# Publishes a kernel release made by penguin-kernel.yml to walios's Dropbox, from the walios server, where the walios-pkgs
# credential lives (it never leaves the server and is never printed):   bash kernel-build/publish-box.sh <release tag>   (in penguin/)
# On the server, in a temporary folder: downloads the release's packages, runs publish.mjs there with the server checkout's Dropbox client
# (/opt/walios/build/farm/cdn/dropbox.mjs), deletes the packages. kernel.json comes back here: commit it.
set -euo pipefail
tag=$1; here=$(cd "$(dirname "$0")" && pwd); SSH=${SSH:-ssh}; [ -x C:/Windows/System32/OpenSSH/ssh.exe ] && SSH=C:/Windows/System32/OpenSSH/ssh.exe
rel=https://github.com/eze-paz/walios/releases/download/$tag
d=/tmp/penguin-kernel-$$
"$SSH" -o BatchMode=yes sandpie "set -e; mkdir -p $d/penguin/kernel-build $d/out; ln -s /opt/walios/build $d/build; cd $d/out
  for v in stock penguin; do curl -fsSL -o penguin-kernel-\$v.tar.gz $rel/penguin-kernel-\$v.tar.gz; mkdir -p \$v; tar -xzf penguin-kernel-\$v.tar.gz -C \$v; done
  cat > $d/penguin/kernel-build/publish.mjs; cd $d; DBX_CRED=/opt/sandpie-server/secrets/dropbox-pkgs.json node penguin/kernel-build/publish.mjs out >&2
  cat penguin/kernel-build/kernel.json; rm -rf $d" < "$here/publish.mjs" > "$here/kernel.json.new"
node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$here/kernel.json.new" && mv "$here/kernel.json.new" "$here/kernel.json"
cat "$here/kernel.json"
