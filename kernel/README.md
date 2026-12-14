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
- **sandpie** serves a checkout of this repo at `/walios/` (workers, binaries, bundles; not the
  pages) and keeps byte-identical copies of the boot library in its `modules/`
  (`node tools/walios-boot-sync.mjs` in eze-paz/sandpie copies them from here). Deploy there:
  push to main, then `ssh sandpie 'cd /opt/walios && git fetch && git merge origin/main'`
  (merge, never rebase: the checkout has local commits), and bump `WORKER_V` in
  `walios-backend.js` so browsers reload the workers. `eze-paz/sandpie-server` also carries a copy
  in `walios/`:

      GITHUB_TOKEN=... node scripts/kernel-sync.mjs push server   # -> sandpie-server/walios
      GITHUB_TOKEN=... node scripts/kernel-sync.mjs check         # byte-for-byte
