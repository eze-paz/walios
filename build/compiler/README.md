# build/compiler/

The compiler and libc every walios program is built with.

- `toolchain.sh`: sets up LLVM, the walios sysroot and the `wali-*` drivers (CI caches the result).
- `libc/`: walios's changes to WALI's musl (fork, execve, setjmp, the environment reader).
- `shim/`, `shim-side/`: small C files linked into every program or side module.
- `sysroot32/`, `libffi/`: the ILP32 sysroot and libffi's WALI port.
- `go/`, `fortran/`, `flang/`: the Go port and the Fortran compiler.
- `port-kit/`: this compiler repacked to run inside walios (the `port` command), and its test rig.
