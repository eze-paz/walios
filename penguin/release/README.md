# The deployable build

Made by `penguin/release.mjs` (`.github/workflows/penguin-release.yml`). Do not edit anything here except this file.

A checkout of walios can serve this folder as it is. A host loads `kernel/tab.js`:

```js
importScripts('/walios/penguin/release/kernel/tab.js');   // PenguinTab.base = '<url of this kernel/ folder>/' for another place
PenguinTab.patch();                                       // from now on `new Worker('.../wali-worker.js')` is a conversation on Linux
```

Linux (`vmlinux-hib.wasm`; `vmlinux.wasm` with `hibernate: false`) and the start image (`init.cpio`,
`init-webkit.cpio` for WebKit) are not in git. `files.json` holds
their sha256 and Dropbox link; `release-files.js` downloads, checks and caches them.

To update: push the change to `penguin/`. If only scripts changed, the workflow tests and commits this folder. If a binary changed too, it
makes a GitHub release `penguin-release-<n>`: run `bash release-publish.sh penguin-release-<n>` in `penguin/`, commit `release/files.json`, push.
