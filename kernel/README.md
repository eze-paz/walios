# walios kernel/ — the single source of truth
This directory IS the walios kernel served at `https://sandpie.app/walios/*`.
The server (`eze-paz/sandpie-server`, dir `walios/`) and the client
(`eze-paz/sandpie`, dir `walios/`) carry SYNCED COPIES. Never edit those
copies — edit here, then run the sync script:

    GITHUB_TOKEN=... node scripts/kernel-sync.mjs push server   # -> sandpie-server/walios
    GITHUB_TOKEN=... node scripts/kernel-sync.mjs push client   # -> sandpie/walios (core files only)

Then deploy production: `bash /opt/mirror.sh` on the server (as admin), and
bump the client's WORKER_V (modules/walios-backend.js) so browsers reload.

Verify all three match byte-for-byte:

    GITHUB_TOKEN=... node scripts/kernel-sync.mjs check
