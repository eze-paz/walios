# build/

How every Linux program gets compiled to wasm.

- `compiler/`: the compiler and libc.
- `programs/`: one folder per program built by its own script (busybox, CPython, git...).
- `workarounds/`: every package that needs more than its name, and why.
- `farm/`: the GitHub Actions jobs that build Alpine's packages and publish them.
