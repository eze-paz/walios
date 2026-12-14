# walios kernel/ — the single source of truth

This directory is the walios kernel and everything a page needs to run it:

- `wali-worker.js`, `wali-proc-worker.js`, `opfs-worker.js`, `wisp-worker.js`: the kernel and its bridges
- `walios-backend.js`, `walios-sitecustomize.py`, `walios-x11.js`: the boot library (run messages,
  CPython and its bundles, the guest->host channel, the X11 display client)
- `terminal.html`, `selftest.html`: walios's own pages
- `bin/`, `busybox.links`, `aports-catalog.json`

A host serves the walios repo as it is (this folder, and `settings.json` and `package-index.json`
next to it) and loads `walios-backend.js` from here. Host-specific values are settings: a host
overrides any value of `../settings.json` with `self.WALIOS_CONFIG`, set before it loads
`walios-backend.js`; it never edits a file.

## Hosts

- **The public site** (GitHub Pages): `index.html` + `browser/`, edited by hand (see the top-level
  README).
- **An app that embeds walios** serves a checkout of this repo (the repo root: this folder,
  `settings.json`, `package-index.json`) next to its own pages and keeps byte-identical copies of
  the boot library, configured through `self.WALIOS_CONFIG`. Packages and binaries never come from
  the host: the kernel fetches them from the mirrors. Bump `WORKER_V` in `walios-backend.js` with
  any worker change so browsers reload the workers.
