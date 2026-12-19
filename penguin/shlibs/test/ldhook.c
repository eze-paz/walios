/* Linked into a program that loads shared libraries: their constructors run here, once the libc is set up
   (thread pointer, environment) and before the program's own (priority 101 comes first). */
__attribute__((import_module("wali"), import_name("__wali_ld_ctors"))) void __wali_ld_ctors(void);
__attribute__((constructor(101))) static void ld_ctors(void) { __wali_ld_ctors(); }
