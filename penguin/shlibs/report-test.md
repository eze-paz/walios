run 50503428800 on a61dc2e, 2026-12-19T15:16:04Z

toolchain: clang version 22.1.3 (https://github.com/llvm/llvm-project e9846648fd6183ee6d8cbdb4502213fcf902a211); binaryen wasm-opt version 132 (version_132)
$ /home/runner/work/walios/wali-tc/bin/wali-cc -O2 -c /home/runner/work/walios/walios/penguin/shlibs/test/liba.c -o liba.o
    (exit 0)
$ /home/runner/work/walios/wali-tc/bin/wali-cc -O2 -c /home/runner/work/walios/walios/penguin/shlibs/test/libb.c -o libb.o
    (exit 0)
$ /home/runner/work/walios/wali-tc/bin/wali-cc -O2 -c /home/runner/work/walios/walios/penguin/shlibs/test/main.c -o main.o
    (exit 0)
$ /home/runner/work/walios/wali-tc/bin/wali-cc -O2 -c /home/runner/work/walios/walios/penguin/shlibs/test/ldhook.c -o ldhook.o
    (exit 0)
$ /home/runner/work/walios/wali-tc/LLVM-22.1.3-Linux-X64/bin/clang --target=wasm32-unknown-linux-muslwali -Xclang -triple -Xclang wasm32-unknown-linux-musl -fno-pic -fPIC -matomics -mbulk-memory -mexception-handling -fwasm-exceptions -pthread -nostdlib -shared -Wl,--no-entry,--experimental-pic,--shared-memory,--unresolved-symbols=import-dynamic,--export-if-defined=__wasm_call_ctors,--export-if-defined=__wasm_init_tls,--export-if-defined=__tls_size,--export-if-defined=__tls_align,--export-if-defined=__wasm_apply_data_relocs /home/runner/work/walios/wali-tc/sysroot/lib/wali-abi-side.o /home/runner/work/walios/wali-tc/sysroot/lib/libclang_rt.builtins.a liba.o -o liba.so
    (exit 0)
$ /home/runner/work/walios/wali-tc/LLVM-22.1.3-Linux-X64/bin/clang --target=wasm32-unknown-linux-muslwali -Xclang -triple -Xclang wasm32-unknown-linux-musl -fno-pic -fPIC -matomics -mbulk-memory -mexception-handling -fwasm-exceptions -pthread -nostdlib -shared -Wl,--no-entry,--experimental-pic,--shared-memory,--unresolved-symbols=import-dynamic,--export-if-defined=__wasm_call_ctors,--export-if-defined=__wasm_init_tls,--export-if-defined=__tls_size,--export-if-defined=__tls_align,--export-if-defined=__wasm_apply_data_relocs /home/runner/work/walios/wali-tc/sysroot/lib/wali-abi-side.o /home/runner/work/walios/wali-tc/sysroot/lib/libclang_rt.builtins.a libb.o liba.so -o libb.so
    (exit 0)
libc closure: 1882 symbols
$ node /home/runner/work/walios/walios/penguin/shlibs/ld-tool.mjs wants closure.txt libc.rsp liba.so libb.so
    0 libc symbols for the program to export; 1 wanted elsewhere: a_log
    (exit 0)
$ /home/runner/work/walios/wali-tc/bin/wali-cc -O2 main.o ldhook.o -o main.wasm -Wl,--unresolved-symbols=import-dynamic -Wl,@/tmp/tmp.i7HaRUXM3D/libc.rsp -Wl,--export=main_hook
    wasm-ld: warning: dynamic imports are not yet stable (--unresolved-symbols=import-dynamic)
    wasm-ld: error: /home/runner/work/walios/wali-tc/sysroot/lib/libc.a(exit.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `__fini_array_end`; recompile with -fPIC
    wasm-ld: error: /home/runner/work/walios/wali-tc/sysroot/lib/libc.a(exit.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `__fini_array_end`; recompile with -fPIC
    wasm-ld: error: /home/runner/work/walios/wali-tc/sysroot/lib/libc.a(exit.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `__fini_array_start`; recompile with -fPIC
    wasm-ld: error: /home/runner/work/walios/wali-tc/sysroot/lib/libc.a(exit.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `__fini_array_start`; recompile with -fPIC
    clang: error: linker command failed with exit code 1 (use -v to see invocation)
    (exit 1)
$ /home/runner/work/walios/wali-tc/bin/wali-cc -O2 main.o ldhook.o -o main.wasm -Wl,--experimental-pic,--unresolved-symbols=import-dynamic -Wl,@/tmp/tmp.i7HaRUXM3D/libc.rsp -Wl,--export=main_hook
    wasm-ld: error: /home/runner/work/walios/wali-tc/sysroot/lib/libc.a(exit.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `__fini_array_end`; recompile with -fPIC
    wasm-ld: error: /home/runner/work/walios/wali-tc/sysroot/lib/libc.a(exit.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `__fini_array_end`; recompile with -fPIC
    wasm-ld: error: /home/runner/work/walios/wali-tc/sysroot/lib/libc.a(exit.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `__fini_array_start`; recompile with -fPIC
    wasm-ld: error: /home/runner/work/walios/wali-tc/sysroot/lib/libc.a(exit.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `__fini_array_start`; recompile with -fPIC
    clang: error: linker command failed with exit code 1 (use -v to see invocation)
    (exit 1)
$ /home/runner/work/walios/wali-tc/bin/wali-cc -O2 main.o ldhook.o -o main.wasm -Wl,--allow-undefined -Wl,@/tmp/tmp.i7HaRUXM3D/libc.rsp -Wl,--export=main_hook
    (exit 0)
program linked with -Wl,--allow-undefined
$ /home/runner/work/walios/walios/../wali-tc/binaryen/bin/wasm-opt --fpcast-emu --pass-arg=max-func-params@32 -O2 -g liba.so -o /home/runner/work/walios/walios/penguin/shlibs/out-test/fpcast/liba.so
    (exit 0)
$ /home/runner/work/walios/walios/../wali-tc/binaryen/bin/wasm-opt --fpcast-emu --pass-arg=max-func-params@32 -O2 -g libb.so -o /home/runner/work/walios/walios/penguin/shlibs/out-test/fpcast/libb.so
    (exit 0)
$ /home/runner/work/walios/walios/../wali-tc/binaryen/bin/wasm-opt --fpcast-emu --pass-arg=max-func-params@32 -O2 -g main.wasm -o /home/runner/work/walios/walios/penguin/shlibs/out-test/fpcast/main.wasm
    (exit 0)
$ node /home/runner/work/walios/walios/penguin/shlibs/ld-tool.mjs info /home/runner/work/walios/walios/penguin/shlibs/out-test/plain/liba.so /home/runner/work/walios/walios/penguin/shlibs/out-test/plain/libb.so /home/runner/work/walios/walios/penguin/shlibs/out-test/plain/main.wasm
    /home/runner/work/walios/walios/penguin/shlibs/out-test/plain/liba.so 663 bytes; imports {"env:memory":1,"env:table":1,"env:global":2} exports {"function":2,"global":2} dylink 1 needed [] fpcast 
    /home/runner/work/walios/walios/penguin/shlibs/out-test/plain/libb.so 738 bytes; imports {"env:memory":1,"env:table":1,"env:global":2,"env:function":1} exports {"function":2,"global":2} dylink 1 needed ["liba.so"] fpcast 
    /home/runner/work/walios/walios/penguin/shlibs/out-test/plain/main.wasm 73594 bytes; imports {"env:memory":1,"env:function":13,"wali:function":33} exports {"memory":1,"global":2,"function":3,"table":1} dylink 0 needed ["libb.so\nliba.so"] fpcast 
    (exit 0)
$ node /home/runner/work/walios/walios/penguin/shlibs/ld-tool.mjs info /home/runner/work/walios/walios/penguin/shlibs/out-test/fpcast/liba.so /home/runner/work/walios/walios/penguin/shlibs/out-test/fpcast/libb.so /home/runner/work/walios/walios/penguin/shlibs/out-test/fpcast/main.wasm
    /home/runner/work/walios/walios/penguin/shlibs/out-test/fpcast/liba.so 557 bytes; imports {} exports {"function":2,"global":2} dylink 1 needed [] fpcast 32
    /home/runner/work/walios/walios/penguin/shlibs/out-test/fpcast/libb.so 617 bytes; imports {"env:function":1} exports {"function":2,"global":2} dylink 1 needed ["liba.so"] fpcast 32
    /home/runner/work/walios/walios/penguin/shlibs/out-test/fpcast/main.wasm 72413 bytes; imports {"env:memory":1,"env:function":13,"wali:function":33} exports {"memory":1,"global":2,"function":3,"table":1} dylink 0 needed ["libb.so\nliba.so"] fpcast 32
    (exit 0)
--- liba.so imports (not wali.*)
    env.memory memory
    env.__indirect_function_table table
    env.__memory_base global
    env.__table_base global
    exports: __wasm_call_ctors:f __tls_size:g __tls_align:g __wasm_init_tls:f
--- libb.so imports (not wali.*)
    env.memory memory
    env.__indirect_function_table table
    env.__memory_base global
    env.__table_base global
    env.a_log function
    exports: __wasm_call_ctors:f __tls_size:g __tls_align:g __wasm_init_tls:f
--- main.wasm imports (not wali.*)
    env.memory memory
    env.a_log function
    env.a_add function
    env.b_twice function
    env.b_same function
    env.a_self function
    env.a_call function
    env.a_call_cast function
    env.b_call_main function
    env.a_dup function
    env.a_tls_get function
    env.a_jump function
    env.a_errno function
    env.a_tls_set function
    exports: memory:m __stack_pointer:g __tls_base:g _start:f __indirect_function_table:t main_hook:f __wasm_thread_start_libc:f
