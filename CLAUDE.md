# walios: rules for anyone (or any agent) working in this repo

## Packages live on Dropbox, and only there

- **Dropbox is the walios package server.** Every package and binary (farm packages and the OS
  images: busybox, python_cxx, clang, the Python bundles, ...) is uploaded to the gasn2 Dropbox
  folder of the `walios-pkgs` app, `/walios-pkgs/<tag>/<file>` (the owner sees it as
  `Apps/walios-pkgs/walios-pkgs/`), and served from its public `dl.dropboxusercontent.com` links.
  `farm/cdn/dropbox-mirror.js` does the upload and writes the index. If Dropbox is unreachable, a
  download fails: that is accepted.
- **No Cloudflare, not even as a fallback.** Nothing fetches packages through Cloudflare (the old
  `walios-pkgs` Worker), no index entry carries an `alt` URL, and no fallback host exists. Never
  add one back.
- **Never put packages on a host's server.** No binaries in a server's walios checkout, no
  commits made on a server, no "same-origin fallback" copies. A server serves this repo's files as
  they are in `main`, nothing else.
