# walios fallback mirror (Cloudflare Worker)

> **Not the package server.** walios packages live on Dropbox (see CLAUDE.md: `/walios-pkgs/<tag>/`,
> uploaded by `dropbox-mirror.js`). What this page describes, GitHub Releases behind a Cloudflare
> Worker, is only the fallback: the `alt` URL of each index entry.

Public hosting for the walios OS images and Python package bundles, i.e. every `.wasm`
and `.tar.gz` that `modules/walios-backend.js` names. Anyone's page can load them, not
only sandpie.

- **Storage:** GitHub Releases on `eze-paz/walios`, one release per snapshot (tag
  `pkgs-YYYY-MM-DD`). Free, public and versioned, and it works with `curl`, CI and node
  directly.
- **Browser front:** `worker.js`, a Cloudflare Worker. Browsers cannot fetch release
  assets directly: GitHub redirects to `release-assets.githubusercontent.com`, which sends
  no `Access-Control-Allow-Origin`. The Worker follows that redirect server-side and
  re-serves the bytes with `ACAO: *`, `CORP: cross-origin` and an immutable cache.
  - URL shape: `https://<worker>/<tag>/<file>`.
  - Cloudflare does not charge for egress. The free plan allows 100k requests/day.

## Publish a snapshot

1. Copy the files off the box, under their plain names.
2. Upload them as a release:

```bash
node farm/cdn/publish-release.mjs --list > /tmp/arts.txt
mkdir pkgs && ssh sandpie "cd /opt/sandpie-server/walios && tar cf - $(tr '\n' ' ' < /tmp/arts.txt)" | tar xf - -C pkgs
node farm/cdn/publish-release.mjs --tag pkgs-2026-10-31 --src pkgs
```

- **Tags are never edited:** a rebuild is a new tag. That is what makes the immutable
  cache safe.
- **Re-running a tag resumes:** it uploads only the missing assets.
- **Every release carries `SHA256SUMS`.**

## Deploy the Worker (once)

**Live:** `https://walios-pkgs.gasn2-04a.workers.dev`, on the GasN2 Cloudflare account,
deployed 2026-10-31.

To update it, either paste `worker.js` into the dashboard (Workers & Pages →
walios-pkgs → Edit code → Deploy; `REPO` defaults to `eze-paz/walios`), or use the CLI:

```bash
cd farm/cdn
npx wrangler@4.20.0 login
npx wrangler@4.20.0 deploy
```

- **Address:** this serves at `https://walios-pkgs.<account>.workers.dev`.
- **Custom domain (optional):** add a route such as `pkg.walios.dev` in the Cloudflare
  dashboard, or in `wrangler.toml`.
- **Local test without an account:** `npx wrangler@4.20.0 dev` serves on
  `http://127.0.0.1:8787`.

## Switch sandpie to the CDN

`PKG_BASE` in `modules/walios-backend.js`:

```js
const PKG_BASE = 'https://walios-pkgs.gasn2-04a.workers.dev/pkgs-2026-10-31/';
```

- **The default `''` keeps today's behaviour:** files come from this server's `/walios/`.
- **Switching back:** set it to `''` again.
- **What stays on `/walios/` either way:** the workers, `bin/` scripts, `cacert.pem` and
  the package index.
- **Per-page override, no code change:** set `self.WALIOS_PKG_BASE` before
  `walios-backend.js` loads. This is how the e2e tests point at a local proxy.
- **Version caveat:** the snapshot must match the loader's versions. When a `?v=` in
  `walios-backend.js` is bumped, publish a new tag and move `PKG_BASE` to it in the same
  commit.
- **Cache-busters:** the switch commit must also bump `walios-backend.js?v=` in
  `modules/sandpie-worker.js` (and that worker's `?v=` in `sandpie.html`), both in the sandpie repo. Otherwise
  browsers keep the cached loader.

## Test

```bash
node tests/walios/e2e-pkg-cdn.mjs https://walios-pkgs.gasn2-04a.workers.dev/pkgs-2026-10-31/ both
node tests/walios/e2e-pkg-cdn.mjs - both
```

- **First command:** the CDN path, through `wrangler dev` or the deployed Worker.
- **Second command:** the default path. It needs the artifacts copied into `walios/`.
- **Both:** they run the walios shell (python + numpy) and `run_python` (numpy + pandas)
  in both engines, and fail if any artifact came from the wrong origin.

## Dropbox mirror (sandpie's default since 2026-12-08)

The CDN worker is blocked by some Spanish ISPs while Cloudflare IPs are blocked. Then
every cold walios boot waited ~21 s on the farm index. sandpie now reads
`kernel/farm-index/<tag>.json`, served from its own server. In that copy every package is a
public Dropbox link, and the CDN is the fallback. To make one for a new tag, run
`farm/cdn/dropbox-mirror.js` (instructions in its header).
