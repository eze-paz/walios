# docs/

- [Speed and comparison](comparison.md): the benchmark, and Walios next to v86, WebVM, container2wasm, WebContainers and Pyodide
- [What runs](what-runs.md): packages, languages, a sample session, known limits
- [How it works](architecture.md): the kernel, processes, files, networking and hosting
- [Networking](networking.md): give the page internet access with your own relay
- [Development](development.md): layout, running it locally, tests, builds, where help is wanted

`media/` holds the logo and the pictures of the main README.

## Credits

The ABI and the musl port are the [WALI project](https://github.com/arjunr2/WALI) (Arjun
Ramesh et al., CMU, MIT license). `clang.wasm` starts from the [YoWASP](https://yowasp.org/)
LLVM build, and node's JavaScript library is [Node.js](https://nodejs.org)'s own (MIT).
Everything on top is this repository, MIT licensed: the browser kernel and process model,
the OPFS and WISP bridges, the dlopen loader and Python bundles, the node host, the in-tab
toolchain, the farm, the Go port and the tests. Bundled programs keep their own licenses,
listed in [NOTICE](../NOTICE).
