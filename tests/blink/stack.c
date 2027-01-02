// The stack is where programs expect it, whatever was done to it: code that ran thousands of times,
// on the main stack, in threads and on stacks of the program's own, past what is in one piece in the
// host's memory (blink PlaceStack), and on pages that became read-only, unreadable or empty.
#define _GNU_SOURCE
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <ucontext.h>
#define P 4096L
static __thread sigjmp_buf jb; static __thread volatile long addr;
static void on(int s, siginfo_t *i, void *u) { addr = (long)i->si_addr; siglongjmp(jb, 1); }
__attribute__((noinline)) static long deep(long n, long x) { volatile long a[40]; a[n % 40] = x; a[(n * 7 + 1) % 40] = n; if (n) x = deep(n - 1, x * 31 + n); return x + a[n % 40] + a[(n * 7 + 1) % 40]; }
__attribute__((noinline)) static long wide(long n) { volatile char a[3 * P]; for (int i = 0; i < 3 * P; i += 64) a[i] = n + i; long h = 0; for (int i = 0; i < 3 * P; i += 64) h = h * 31 + a[i]; return h; }
static long work(void) { long h = 0; for (int i = 0; i < 20000; i++) h = h * 31 + deep(i % 9, i); for (int i = 0; i < 200; i++) h = h * 31 + wide(i); return h; }
// a page well below this frame: made prot, then used by deep()
__attribute__((noinline)) static int hit(int prot) {
  char *g = (char *)(((long)__builtin_frame_address(0) - 8 * P) & -P); volatile int r = 0;
  mprotect(g, P, prot);
  if (sigsetjmp(jb, 1)) r = addr >= (long)g && addr < (long)g + P ? 1 : 2; else deep(300, 1);
  mprotect(g, P, PROT_READ | PROT_WRITE); return r;
}
__attribute__((noinline)) static long emptied(void) {
  char *g = (char *)(((long)__builtin_frame_address(0) - 16 * P) & -P); long nz = 0;
  deep(300, 7); madvise(g, 8 * P, MADV_DONTNEED); for (long i = 0; i < 8 * P; i++) nz += g[i] != 0; return nz;
}
static void all(const char *who) {
  char alt[65536]; stack_t st = {.ss_sp = alt, .ss_size = sizeof alt}; sigaltstack(&st, 0);
  printf("%s: work %lx\n", who, work());
  printf("%s: read-only %d none %d\n", who, hit(PROT_READ), hit(PROT_NONE));
  printf("%s: emptied, nonzero %ld, work %lx\n", who, emptied(), work());
  printf("%s: deep %lx, work %lx\n", who, deep(3000, 5), work());
  int bad = 0; for (int i = 0; i < 300; i++) bad += hit(i & 1 ? PROT_READ : PROT_NONE) != 1 || deep(40, i) != deep(40, i); printf("%s: over and over, bad %d\n", who, bad);
  st.ss_flags = SS_DISABLE; sigaltstack(&st, 0);
}
static void *thread(void *p) { all("thread"); return 0; }
static void *quiet(void *p) { long h = 0; for (int i = 0; i < 5; i++) h = h * 31 + work() + (deep(2000, i) & 1); return (void *)h; }
static ucontext_t a, b; static long ch;
static void co(void) { for (;;) { ch = ch * 31 + work(); swapcontext(&b, &a); } }
int main(int argc, char **argv) {
  struct sigaction sa = {0}; sa.sa_sigaction = on; sa.sa_flags = SA_SIGINFO | SA_ONSTACK; sigaction(SIGSEGV, &sa, 0); sigaction(SIGBUS, &sa, 0);
  pthread_t t, q[4]; void *r; long h = 0;
  all("main"); if (argc > 1) {  // (tests/host/host.js has no threads)
  for (int i = 0; i < 3; i++) pthread_create(&t, 0, thread, 0), pthread_join(t, 0);
  for (int i = 0; i < 4; i++) pthread_create(q + i, 0, quiet, 0); for (int i = 0; i < 4; i++) pthread_join(q[i], &r), h = h * 31 + (long)r; printf("four: %lx\n", h); }
  getcontext(&b); b.uc_stack.ss_sp = malloc(1 << 18); b.uc_stack.ss_size = 1 << 18; makecontext(&b, co, 0); for (int i = 0; i < 20; i++) swapcontext(&a, &b), ch += work(); printf("switched: %lx\n", ch);
  char *s = mmap(0, 1 << 20, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_STACK, -1, 0); getcontext(&b); b.uc_stack.ss_sp = s; b.uc_stack.ss_size = 1 << 20; makecontext(&b, co, 0); swapcontext(&a, &b); mremap(s, 1 << 20, 1 << 19, 0); printf("mapped: %lx, rest %d\n", ch, s[100]);
  return 0;
}
