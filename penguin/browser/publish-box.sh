#!/usr/bin/env bash
# Publishes release files of penguin-browser.yml to walios's Dropbox, from the walios server, where the walios-pkgs credential lives (it never
# leaves the server and is never printed), as kernel-build/publish-box.sh does for the kernel:
#   bash browser/publish-box.sh penguin-blink-<n> penguin-chromium-<m>      (in penguin/; one or both)
# For each release, over ssh, in a temporary folder on the server's disk (its /tmp is a small tmpfs): downloads the file, runs publish.mjs there
# with the server checkout's Dropbox client (/opt/walios/build/farm/cdn/dropbox.mjs), deletes the folder. browser.json comes back here: commit it.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); SSH=${SSH:-ssh}; [ -x C:/Windows/System32/OpenSSH/ssh.exe ] && SSH=C:/Windows/System32/OpenSSH/ssh.exe
J=$here/browser.json; [ -s "$J" ] || echo '{}' > "$J"
for tag in "$@"; do
  case $tag in penguin-blink-*) name=blink f=blink.wasm.gz;; penguin-chromium-*) name=chromium f=chromium.tar.gz;; *) echo "not a browser release: $tag"; exit 2;; esac
  d=/var/tmp/penguin-browser-$$-$name
  "$SSH" -o BatchMode=yes sandpie "set -e; rm -rf $d; mkdir -p $d/penguin/browser; ln -s /opt/walios/build $d/build; cd $d
    curl -fsSL -o $f https://github.com/eze-paz/walios/releases/download/$tag/$f
    cat > penguin/browser/publish.mjs; DBX_CRED=/opt/sandpie-server/secrets/dropbox-pkgs.json node penguin/browser/publish.mjs $name $f $tag; cd /; rm -rf $d" \
    < "$here/publish.mjs" > "$J.one"
  node -e 'const fs = require("fs"), [j, o, n] = process.argv.slice(1), x = JSON.parse(fs.readFileSync(j, "utf8")); x[n] = JSON.parse(fs.readFileSync(o, "utf8"));
    fs.writeFileSync(j, JSON.stringify(x, null, 2) + "\n")' "$J" "$J.one" "$name"
  rm -f "$J.one"
done
cat "$J"
