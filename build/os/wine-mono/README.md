# Wine and Wine Mono patches

Fixes for .NET programs under Wine. None is specific to walios: each fault also shows on a PC. Not part of any walios release yet.

For wine-mono 11.3.0 (`git apply` in its `mono/` folder, then `make libmono-2.0-x86_64.dll`):

- `loader-lock.patch`: AssemblyLoad handlers run after the loader lock is released (a handler that waits for another thread froze the program).
- `typedef-preload.patch`: a class's libraries are loaded before the loader lock is taken (the same freeze, through AssemblyResolve).
- `aot-rva.patch`: precompiled code finds tables inside an image at run time, not at the address the compiler saw. Needed to precompile Wine Mono's own libraries (`--aot`, natively on Windows): programs then start faster.
- `chain-roots.patch` (System.dll): checking a certificate chain parses only the root and CA certificates it has not seen before; every check parsed all of them again, twice. The stores are still read on every check, so an added or removed certificate counts at once. `test/chain.cs` prints everything a caller can see: the output is the same with and without the patch (74 chains, 554 roots on Windows: 19,904 ms without, 2,260 ms with).

For Wine 11.21 (`git apply` in its folder, then `make dlls/crypt32/x86_64-windows/crypt32.dll`):

- `../wine/cert-cache.patch`: certificates read from the registry are kept until the registry changes; every signature check read all of them again. Wine's own crypt32 and wintrust tests give the same results with and without it.

The GitHub workflows that built and tested these are in this branch's history (c69235d, and 44ce2ee for System.dll).
