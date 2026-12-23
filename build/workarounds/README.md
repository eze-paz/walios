# build/workarounds/

Every package that needs more than its name to build or ship. The rule of walios is to fix
the OS or the compiler, not the package, so each entry here is a debt: it names a gap in
walios, and the folder is meant to shrink.

- `aports/<repo>/<pkg>/`: replaces Alpine's recipe of that package. Its first comment says why.
- `patches/<pkg>/`: patches applied to the package on top of its recipe's own.
- `pkg/<pkg>/`: what a package ships (`exclude`), files added to it (`root/`), see `pkg/README.md`.
- `abi-flags.txt`, `asyncify-fork.txt`, `fpcast-all.txt`: packages built with special flags.
- `slow.txt`: packages that need longer than the farm's 1500 s per package.
