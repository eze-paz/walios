# tests/

- `c/`: C regression tests, run under the Node host (`host/`).
- `e2e/`, `vfs/`: the kernel in headless Chromium; the VFS protocol.
- `farm/`: every package a farm release built, run in the real kernel.
- `bench/`: speed and memory benchmarks.
- `checks/`: repo checks run on every push.
- `fuse/`, `x86pilot/`: FUSE and x86 emulation suites.
- `lib/`, `host/`: the rigs and the Node host the tests run on.
