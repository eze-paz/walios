#!/usr/bin/env bash
# Publishes a desktop release made by penguin-shlibs.yml (job desktop) to walios's Dropbox, from the walios server, where the
# walios-pkgs credential lives (it never leaves the server and is never printed):   bash shlibs/publish-box.sh <release tag>   (in penguin/)
# As kernel-build/publish-box.sh: on the server, in a temporary folder (/var/tmp), downloads the release's files, runs publish.mjs with the
# server checkout's Dropbox client, deletes the files. published.json comes back here: commit it.
set -euo pipefail
tag=$1; here=$(cd "$(dirname "$0")" && pwd); SSH=${SSH:-ssh}; [ -x C:/Windows/System32/OpenSSH/ssh.exe ] && SSH=C:/Windows/System32/OpenSSH/ssh.exe
case "$tag" in pg-shared-libs-[0-9]*) ;; *) echo "not a pg-shared-libs release: $tag" >&2; exit 2;; esac
urls=$(curl -fsSL "https://api.github.com/repos/eze-paz/walios/releases/tags/$tag" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const a of JSON.parse(s).assets)if(/\.tar\.gz$|^sizes\.json$/.test(a.name))console.log(a.browser_download_url)})")
[ -n "$urls" ] || { echo "no files in release $tag" >&2; exit 1; }
d=/var/tmp/penguin-shlibs-$$   # not /tmp: a 222 MB tmpfs on the server, too small for a release
# stdin: published.json, then publish.mjs, then the URLs, split on lines @@1 / @@2
{ [ -f "$here/published.json" ] && cat "$here/published.json" || echo '{}'; echo '@@1'; cat "$here/publish.mjs"; echo '@@2'; echo "$urls"; } |
"$SSH" -o BatchMode=yes sandpie "set -e; mkdir -p $d/penguin/shlibs $d/out; ln -s /opt/walios/build $d/build; cd $d
  awk -v d=$d 'BEGIN{f=d\"/penguin/shlibs/published.json\"} /^@@1\$/{f=d\"/penguin/shlibs/publish.mjs\";next} /^@@2\$/{f=d\"/urls\";next} {print > f}'
  (cd out; while read -r u; do curl -fsSL -O \"\$u\"; done < $d/urls)
  DBX_CRED=/opt/sandpie-server/secrets/dropbox-pkgs.json node penguin/shlibs/publish.mjs $tag out >&2
  cat penguin/shlibs/published.json; rm -rf $d" > "$here/published.json.new"
node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$here/published.json.new" && mv "$here/published.json.new" "$here/published.json"
node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[process.argv[2]];for(const[f,r]of Object.entries(j))console.log(f,r.size,r.sha256.slice(0,8))' "$here/published.json" "$tag"
