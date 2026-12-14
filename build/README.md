# build/

How every Linux program gets compiled to wasm.

- `compiler/`: the compiler and libc.
- `os/`: what every walios starts with, each built by its own script (busybox, CPython, perl, lua, the root filesystem).
- `workarounds/`: every package that needs more than its name, and why.
- `farm/`: the GitHub Actions jobs that build Alpine's packages and publish them.
