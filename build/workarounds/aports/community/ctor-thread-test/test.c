/* ctor-thread-test: a program's constructors run once, not again when a thread starts
 * (build/compiler/shim/ctors.c). The constructor counts its runs; a thread and main report the count.
 * Prints __CTOR_OK when it is 1 everywhere, __CTOR_BAD otherwise (exit 1). */
#include <pthread.h>
#include <stdio.h>
#include <string.h>

static int ctor_runs;
__attribute__((constructor)) static void count_ctor(void) { ctor_runs++; }

static void *thread_main(void *arg) { (void)arg; printf("thread sees ctor_runs=%d\n", ctor_runs); fflush(stdout); return 0; }

int main(int argc, char **argv)
{
	if (argc > 1 && !strcmp(argv[1], "--version")) { printf("ctor-thread-test 1 (ctor_runs=%d)\n", ctor_runs); return 0; }
	pthread_t th;
	if (pthread_create(&th, 0, thread_main, 0) == 0) pthread_join(th, 0);
	else printf("no threads here\n");
	printf("main sees ctor_runs=%d\n%s\n", ctor_runs, ctor_runs == 1 ? "__CTOR_OK" : "__CTOR_BAD");
	return ctor_runs == 1 ? 0 : 1;
}
