# walios kernel/ — the single source of truth

This directory is the walios kernel and everything a page needs to run it:

- `wali-worker.js`, `wali-proc-worker.js`, `opfs-worker.js`, `wisp-worker.js`: the kernel and its bridges
- `walios-backend.js`, `walios-sitecustomize.py`, `walios-x11.js`: the boot library (run messages,
  CPython and its bundles, the guest->host channel, the X11 display client)
- `terminal.html`, `ssh-terminal.html`, `selftest.html`: walios's own pages
- `bin/`, `busybox.links`, `aports-catalog.json`, `farm-index/`

A host serves this folder as it is and loads `walios-backend.js` from it. Host-specific values
are settings the host sets before loading it (see the top of `walios-backend.js`), never edits.

## Hosts

- **The public site** (GitHub Pages): `index.html` + `browser/`, edited by hand (see the top-level
  README).
- **An app that embeds walios** serves a checkout of this repo (workers, binaries, bundles) next to
  its own pages and keeps byte-identical copies of the boot library, configured through the host
  settings. Bump `WORKER_V` in `walios-backend.js` with any worker change so browsers reload the
  workers; a host that keeps tabs open across a deploy pins the older workers by version.
