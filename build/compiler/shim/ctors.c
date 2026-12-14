/* Constructors once, before main -- not again on every thread start.
   crt1 never calls __wasm_call_ctors, so wasm-ld took every farm program for a WASI "command"
   and wrapped EACH export to run the constructors first, the thread entry included
   (__wasm_thread_start_libc.command_export): every pthread_create re-ran them all. GTK's
   GObject constructor then registered its fundamental types a second time on pango's
   fontconfig thread and aborted ("cannot register existing fundamental type 'gchar'").
   Referencing __wasm_call_ctors here turns those wrappers off (CPython's runtime does the
   same: build/programs/cpython/wali_start.c). Every program link wraps __main_void
   (-Wl,--wrap=__main_void, toolchain.sh), which pulls this member in. */
extern void __wasm_call_ctors(void);
extern int __real___main_void(void);
int __wrap___main_void(void)
{
	static int done;
	if (!done) { done = 1; __wasm_call_ctors(); }
	return __real___main_void();
}
