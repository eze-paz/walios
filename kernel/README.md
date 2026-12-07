# walios kernel/ — the single source of truth
This directory IS the walios kernel served at `https://sandpie.app/walios/*`:
the box serves a git checkout of this repo (`/opt/walios`, `WALIOS_DIR=/opt/walios/kernel`).
Deploy: push to main, then `ssh sandpie 'cd /opt/walios && git fetch && git merge origin/main'`
(merge, never rebase: the checkout has local commits), and bump the client's WORKER_V
(modules/walios-backend.js in eze-paz/sandpie) so browsers reload.

The sandpie client repo keeps no copy: its tests fetch these files from the box
(tests/walios/fetch-assets.sh). `eze-paz/sandpie-server` still carries a copy in `walios/`:

    GITHUB_TOKEN=... node scripts/kernel-sync.mjs push server   # -> sandpie-server/walios

Verify it matches byte-for-byte:

    GITHUB_TOKEN=... node scripts/kernel-sync.mjs check
