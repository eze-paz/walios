/* main(argc, argv, envp): clang names a two-argument main __main_argc_argv, which is what
   the WALI crt1 calls; a three-argument main stays plain `main` and nothing would call it.
   This member is pulled from the archive when nothing defines __main_argc_argv: a main that takes
   envp, or one that takes nothing (which never gets here: it defines __main_void itself, and its
   `main` has another signature). Called through a pointer: wasm-ld checks the signature of a
   direct call only, and warned "function signature mismatch: main" on every `int main()`. */
extern char **environ;
int main(int, char **, char **);
int __main_argc_argv(int argc, char **argv)
{
	int (*volatile m)(int, char **, char **) = main;
	return m(argc, argv, environ);
}
