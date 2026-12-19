run 50502693134 on ac8fc0f, 2026-12-19T15:08:33Z

toolchain: clang version 22.1.3 (https://github.com/llvm/llvm-project e9846648fd6183ee6d8cbdb4502213fcf902a211); binaryen wasm-opt version 132 (version_132)
$ /home/runner/work/walios/wali-tc/bin/wali-cc -O2 -c /home/runner/work/walios/walios/penguin/shlibs/test/liba.c -o liba.o
    (exit 0)
$ /home/runner/work/walios/wali-tc/bin/wali-cc -O2 -c /home/runner/work/walios/walios/penguin/shlibs/test/libb.c -o libb.o
    (exit 0)
$ /home/runner/work/walios/wali-tc/bin/wali-cc -O2 -c /home/runner/work/walios/walios/penguin/shlibs/test/main.c -o main.o
    (exit 0)
$ /home/runner/work/walios/wali-tc/bin/wali-cc -O2 -c /home/runner/work/walios/walios/penguin/shlibs/test/ldhook.c -o ldhook.o
    (exit 0)
$ /home/runner/work/walios/wali-tc/LLVM-22.1.3-Linux-X64/bin/clang --target=wasm32-unknown-linux-muslwali -Xclang -triple -Xclang wasm32-unknown-linux-musl -fno-pic -nostdlib -shared -Wl,--experimental-pic,--shared-memory,--unresolved-symbols=import-dynamic,--export-if-defined=__wasm_call_ctors,--export-if-defined=__wasm_init_tls,--export-if-defined=__tls_size,--export-if-defined=__tls_align,--export-if-defined=__wasm_apply_data_relocs /home/runner/work/walios/wali-tc/sysroot/lib/wali-abi-side.o /home/runner/work/walios/wali-tc/sysroot/lib/libclang_rt.builtins.a liba.o -o liba.so
    wasm-ld: error: entry symbol not defined (pass --no-entry to suppress): _initialize
    clang: error: linker command failed with exit code 1 (use -v to see invocation)
    (exit 1)
build-test.sh failed: 1
