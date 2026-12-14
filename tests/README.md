# tests/

- `c/`: C regression tests, run under the Node host (`host/`).
- `e2e/`, `vfs/`: the kernel in headless Chromium; the VFS protocol.
- `farm/`: every package a farm release built, run in the real kernel.
- `bench/`: speed and memory benchmarks.
- `checks/`: repo checks run on every push.
- `fuse/`, `x86/`: FUSE and x86 emulation suites.
- `git/`: git's own test suite, run in the real kernel.
- `blink/`: probes, smoke tests and benchmarks for the x86 emulator (Blink).
- `lib/`, `host/`: the rigs and the Node host the tests run on.
