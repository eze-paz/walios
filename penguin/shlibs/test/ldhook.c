/* Linked into a program that loads shared libraries: their constructors run here, once the libc is set up
   (thread pointer, environment) and before the program's own (priority 101 comes first). */
__attribute__((import_module("wali"), import_name("__wali_ld_ctors"))) void __wali_ld_ctors(void);
__attribute__((constructor(101))) static void ld_ctors(void) { __wali_ld_ctors(); }
/* musl's exit() walks __fini_array_start..__fini_array_end, weak and undefined in a wasm program (no .fini_array): with
   --unresolved-symbols=import-dynamic an undefined data symbol becomes an import, which libc's non-PIC exit.o cannot use
   ("relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol __fini_array_end"). Both here, at one address: nothing to run. */
__asm__(".section .data.__ldhook_fini,\"\",@\n"
        ".globl __fini_array_start\n.hidden __fini_array_start\n.globl __fini_array_end\n.hidden __fini_array_end\n"
        "__fini_array_start:\n__fini_array_end:\n.int32 0\n.size __fini_array_start, 0\n.size __fini_array_end, 0\n");
