# walios: rules for anyone (or any agent) working in this repo

## Packages live on Dropbox, and only there

- **Dropbox is the walios package server.** Every package and binary (farm packages and the OS
  images: busybox, python_cxx, clang, the Python bundles, ...) is uploaded to the gasn2 Dropbox
  folder of the `walios-pkgs` app, `/walios-pkgs/` (the owner sees it as
  `Apps/walios-pkgs/walios-pkgs/`): OS images in `os/<sha8>/`, farm packages in `<farm tag>/`.
  Hosts fetch the public `dl.dropboxusercontent.com` links listed in this repo: `OS_FILES` in
  `kernel/walios-backend.js` and `kernel/farm-index/`. How to upload: `farm/cdn/README.md`.
  If Dropbox is unreachable, a download fails: that is accepted.
- **No Cloudflare, not even as a fallback.** Nothing fetches packages through Cloudflare (the old
  `walios-pkgs` Worker), no index entry carries an `alt` URL, and no fallback host exists. Never
  add one back.
- **Never put packages on a host's server.** No binaries in a server's walios checkout, no
  commits made on a server, no "same-origin fallback" copies. A server serves this repo's files as
  they are in `main`, nothing else.
- **Enforced on every push.** `scripts/check-pkg-server.mjs` (workflow `pkg-server`) fails a push
  that loads a binary from anywhere but Dropbox, gives a package a second host, names the
  Cloudflare worker, or commits a binary anywhere in the repo (only `kernel/walios-node-poc/`'s
  small wasm pieces are allowed). Do not weaken or skip it.
