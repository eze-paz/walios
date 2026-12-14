# walios packages: Dropbox

Dropbox is the walios package server, and the only one (see `CLAUDE.md`). Every package and
binary is a public link to a file in the gasn2 Dropbox folder of the `walios-pkgs` app:

- API path `/walios-pkgs/<tag>/<file>`; the owner sees it as `Apps/walios-pkgs/walios-pkgs/`.
- Links are on `dl.dropboxusercontent.com`, the one Dropbox host that answers CORS, with
  `&v=<sha256[0:8]>` so wali-worker keeps them in Cache Storage.
- Credential: `{ app_key, refresh_token }` of the `walios-pkgs` app (scopes `files.content.write`,
  `sharing.write`), kept outside this repo. Every script here needs `DBX_CRED=<that json>`.

There is no fallback host. If Dropbox is unreachable, a download fails.

## OS images (busybox, python_cxx, clang, the Python bundles, ...)

1. Upload: `DBX_CRED=... node farm/cdn/dropbox-os.js <dir> <list> <os-files.json>`. Each file goes
   to `/walios-pkgs/os/<sha8>/<path>`, named by its content, so a new build never overwrites a
   published one. Unchanged files are skipped.
2. Write the links into the boot library: `node farm/cdn/os-files.mjs <os-files.json>` (the
   `OS_FILES` block of `kernel/walios-backend.js`).
3. Push. A host loads every binary through `art()`, which maps its name to the link.

## Farm packages

A farm run leaves its build as a GitHub Release (`farm-*`). Copy it to Dropbox and write the
index the hosts read:

```bash
DBX_CRED=... node farm/cdn/dropbox-mirror.js \
  https://github.com/eze-paz/walios/releases/download/<farm tag>/index.json out/
cp out/index.json kernel/farm-index/<farm tag>.json   # then FARM_INDEX in kernel/walios-backend.js
```

The run fails, and writes no index, unless every file reached Dropbox.
