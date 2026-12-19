#!/usr/bin/env bash
# Publishes a look pack made by penguin-look.yml to walios's Dropbox, from the walios server, where the walios-pkgs credential lives (it never
# leaves the server and is never printed), as kernel-build/publish-box.sh does for the kernel:   bash look/publish-box.sh <release tag>   (in penguin/)
# On the server, in a temporary folder: downloads the release's pack, runs publish.mjs there with the server checkout's Dropbox client, deletes
# the folder. look.json comes back here: commit it.
set -euo pipefail
tag=$1; here=$(cd "$(dirname "$0")" && pwd); SSH=${SSH:-ssh}; [ -x C:/Windows/System32/OpenSSH/ssh.exe ] && SSH=C:/Windows/System32/OpenSSH/ssh.exe
rel=https://github.com/eze-paz/walios/releases/download/$tag
d=/tmp/penguin-look-$$
"$SSH" -o BatchMode=yes sandpie "set -e; mkdir -p $d/penguin/look $d/out; ln -s /opt/walios/build $d/build; cd $d/out
  curl -fsSL -o penguin-look.tar.gz $rel/penguin-look.tar.gz
  cat > $d/penguin/look/publish.mjs; cd $d; DBX_CRED=/opt/sandpie-server/secrets/dropbox-pkgs.json node penguin/look/publish.mjs out $tag >&2
  cat penguin/look/look.json; rm -rf $d" < "$here/publish.mjs" > "$here/look.json.new"
node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$here/look.json.new" && mv "$here/look.json.new" "$here/look.json"
cat "$here/look.json"
