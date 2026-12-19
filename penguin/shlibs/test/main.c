/* The program: links libb.so and liba.so at load time (Penguin ld-link.js). Prints "ok N" per check and "N/M ok". */
#include <errno.h>
#include <pthread.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>
extern int a_counter, a_order[], a_norder;
int a_add(int), a_call(int (*)(int), int), a_call_cast(void *, int), a_tls_get(void), a_errno(void);
int (*a_self(void))(int);
void a_log(int), a_tls_set(int), a_jump(jmp_buf *);
char *a_dup(const char *);
extern int *b_ptr;
int b_twice(int), b_same(void), b_call_main(int);
int main_hook(int v) { return v + 1000; }
static int cb(int v) { return v * 3; }
__attribute__((constructor)) static void m_init(void) { a_log(3); }
static void *thr(void *p) { (void)p; a_tls_set(55); return (void *)(long)(a_tls_get() + a_add(0)); }
static int ok, n;
#define T(c) do { n++; if (c) { ok++; printf("ok %d\n", n); } else printf("FAIL %d: %s\n", n, #c); fflush(stdout); } while (0)
int main(void) {
  T(a_norder == 3 && a_order[0] == 1 && a_order[1] == 2 && a_order[2] == 3);   /* constructors: A, B, then the program */
  T(a_add(1) == 11);
  T(b_twice(1) == 22);
  T(*b_ptr == 10 && b_ptr == &a_counter);
  T(b_same());
  T(a_self() == a_add);
  T(a_call(cb, 5) == 15);
  T(a_call_cast((void *)cb, 4) == 12);
  T(b_call_main(1) == 1001);
  char *d = a_dup("x"); T(d && strcmp(d, "x+a") == 0); free(d);
  T(a_tls_get() == 7);
  pthread_t t; void *r = 0; pthread_create(&t, 0, thr, 0); pthread_join(t, &r); T((long)r == 65 && a_tls_get() == 7);
  jmp_buf j; volatile int v = setjmp(j); if (!v) a_jump(&j); T(v == 42);
  T(a_errno() == ENOENT);
  pid_t p = fork(); if (p == 0) _exit(b_twice(2) == 24 ? 7 : 1);
  int st = 0; waitpid(p, &st, 0); T(WIFEXITED(st) && WEXITSTATUS(st) == 7);
  printf("%d/%d ok\n", ok, n); return ok == n ? 0 : 1;
}
