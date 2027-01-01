# Walios packages: the mirrors

Every Walios package and binary is downloaded from the **mirrors** that `settings.json` lists, in
that order, and from nowhere else. Each file is listed once in `package-index.json` (the repo root)
with its sha256, size and its link on every mirror. Both files are the only place this is set.

| mirror | where the files are | written by |
|---|---|---|
| `jsdelivr` | the npm package [`@walios/packages`](https://www.npmjs.com/package/@walios/packages), which jsDelivr serves for free. Each version (`1.0.<n>`) holds other files, named by content: `f/<sha8>-<name>`. jsDelivr takes at most 50 MiB a file and 150 MB a version, so a bigger program is there compressed (`.wasm.gz`), and Chromium, linux-firmware and a few others are not there at all. | `.github/workflows/npm.yml` (`npm.mjs`) |
| `dropbox` | the gasn2 Dropbox folder of the `walios-pkgs` app, `/walios-pkgs/` (the owner sees `Apps/walios-pkgs/walios-pkgs/`): OS images in `os/<sha8>/`, farm files in `<release>/`, the release they were first put in. Public links on `dl.dropboxusercontent.com`. | `publish.mjs`, `dropbox-mirror.mjs` |
| `cloudflare` | this repo's GitHub Release assets in the stable releases `packages-1`, `packages-2`, ... (`releases.mjs`), named by content: `<sha8>-<name>`, served by the `walios-pkgs` Worker (`worker.js`) with the headers a browser needs | `.github/workflows/mirrors.yml` (`mirrors.mjs sync`) |

The mirrors hold byte-identical files. Dropbox and Cloudflare hold every file; the kernel skips a mirror that has no link for one. `.github/workflows/mirrors.yml` proves it on every change to
`package-index.json` and daily: it downloads every file from every mirror and checks its sha256.
`tests/checks/check-pkg-server.mjs` (every push) checks that the index is complete and that nothing
loads a package from anywhere else or commits a binary. Never put a package on a host's server.

The Dropbox credential is `{ app_key, refresh_token }` of the `walios-pkgs` app (scopes
`files.content.write`, `sharing.write`), kept outside this repo: `DBX_CRED=<that json>`.

## Stable and prototypes

This repo has two kinds of releases, and no workflow makes another:

- **`packages-1`, `packages-2`, ...:** stable. What Walios installs, and what its toolchain is made of.
- **`prototypes`:** every new build (farm runs, Blink, Go, runtimes, test files), named `<build>.<file>`.
  A build gets into the stable releases when it is added to `package-index.json`.

Nothing is deleted automatically.

## Publish an OS image or tool (busybox, python_cxx, clang, a bundle, pkgcache/git.wasm, ...)

```bash
DBX_CRED=... node build/farm/cdn/publish.mjs <dir> busybox.wasm openssh/ssh.wasm
git commit package-index.json && git push        # mirrors.yml fills Cloudflare and checks both
```

A file is stored under its content hash and never overwritten, so a published link never changes.
The boot library names files by their index name (`pkg:busybox.wasm`); the kernel fetches them.

## Publish a farm build

A farm run (`.github/workflows/farm.yml`) leaves its build in the `prototypes` release, under the run's
tag (`farm-YYYY-MM-DD-<run>`). Make it the packages Walios installs:

```bash
DBX_CRED=... node build/farm/cdn/dropbox-mirror.mjs <farm run tag>
git commit package-index.json && git push
```

## Put new files on jsDelivr

A new file works at once from Dropbox. To put it on jsDelivr too:

1. Push `main` to the branch `npm/stage`. The workflow sends every file npm does not have as new versions.
2. Approve each version on npmjs.com (the owner of `@walios/packages`).
3. `node build/farm/cdn/npm.mjs link`, then commit `package-index.json`. It checks each file before it writes its link.

A published version stays for ever and its number cannot be used again. Push to `npm/try` first to see what would be sent.

## Files here

- `package-index.mjs`: read/write/check `package-index.json`; `--url <file> [mirror]` prints a link (CI).
- `releases.mjs`: the releases, stable (`packages-N`) and `prototypes`: where a file goes, uploads, GitHub's limits (1000 files a release, API rate).
- `put.mjs <build> <file>...` keeps a build's files in `prototypes`; `get.sh <build> <file> <out>` fetches one.
- `publish.mjs`, `dropbox-mirror.mjs`, `dropbox.mjs`: put files on Dropbox and in the index.
- `split-desktop.mjs`: takes the programs the XFCE session does not start out of the desktop demo's packages; the kernel fetches each when it is first run.
- `mirrors.mjs`: `sync` (fill Cloudflare from Dropbox) and `verify` (every file, every mirror).
- `npm.mjs`: `plan` and `pack` (the files npm does not have yet) and `link` (their links in the index).
- `worker.js`, `wrangler.toml`: the Cloudflare Worker (`npx wrangler deploy` here).
