# node on walios (mirror)

`walios-node-poc/` is Node.js v22 running inside walios: node's own `lib/*.js` on the page's V8,
with the native half (bindings, event loop, fs, net, child_process, worker_threads...) in JS over
walios syscalls. `modules/walios-backend.js` is the loader that boots a walios kernel in a page
(`runMessage`). The source of truth is the sandpie repo (`walios-node-poc/`, `modules/`); this
directory mirrors it so the node test suite can run here in public CI.

`walios-extra/` holds the two runtime files the served kernel has that `kernel/` does not track
(`bin/npm-lite`, `busybox.links`).

**Test suite:** `.github/workflows/node-suite.yml` runs node v22.23.2's whole `test/parallel`
(3,856 tests) inside walios, 40 shards, and publishes `summary.md` + `results.tsv` as release
`node-suite-<run>`. Trigger: change `walios-node-poc/node-suite/request.json`.
Locally: `walios-node-poc/node-suite/README.md`.
