# walios: rules for anyone (or any agent) working in this repo

## Packages live on Dropbox, and only there

- **Dropbox is the walios package server.** Every package and binary (farm packages and the OS
  images: busybox, python_cxx, clang, the Python bundles, ...) is uploaded to the gasn2 Dropbox
  folder of the `walios-pkgs` app, `/walios-pkgs/<tag>/<file>` (the owner sees it as
  `Apps/walios-pkgs/walios-pkgs/`), and served from its public `dl.dropboxusercontent.com` links.
  `farm/cdn/dropbox-mirror.js` does the upload and writes the index.
- **Cloudflare is not the server.** The `walios-pkgs` Worker in front of GitHub Releases
  (`farm/cdn/worker.js`) is only the fallback mirror: the `alt` of an index entry. Never call it
  the package host or the CDN, and never plan a change around it.
- **Never put packages on the sandpie box.** No binaries in the box's walios checkout, no
  commits made on the box, no "same-origin fallback" copies. The box serves this repo's files as
  they are in `main`, nothing else.
