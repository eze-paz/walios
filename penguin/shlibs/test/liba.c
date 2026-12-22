/* Library A of the load-time linking test (shlibs/build-test.sh): data, a constructor, TLS, libc from the program,
   function pointers both ways, a call through a pointer of another type (GObject style), longjmp out of a library. */
#include <errno.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
int a_counter = 5;
_Thread_local int a_tls = 7;
int a_order[8], a_norder;
void a_log(int id) { if (a_norder < 8) a_order[a_norder++] = id; }
__attribute__((constructor)) static void a_init(void) { a_counter = 10; a_log(1); }
int a_add(int x) { return x + a_counter; }
int (*a_self(void))(int) { return a_add; }
int a_call(int (*f)(int), int v) { return f(v); }
int a_call_cast(void *f, int v) { return ((int (*)(int, int))f)(v, 99); }
char *a_dup(const char *s) { char *p = malloc(strlen(s) + 8); strcpy(p, s); strcat(p, "+a"); return p; }
int a_tls_get(void) { return a_tls; }
void a_tls_set(int v) { a_tls = v; }
void a_jump(jmp_buf *j) { longjmp(*j, 42); }
int a_errno(void) { errno = 0; FILE *f = fopen("/nonexistent/x", "r"); if (f) fclose(f); return errno; }
