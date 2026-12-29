// Self-modifying x86-64 code, as a JavaScript compiler does it: functions written next to running ones, rewritten
// after they were translated, patched in the middle, unmapped and mapped again, called by another thread.
//   smc [nothreads]   (tests/host/host.js has no threads)
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
typedef int (*fn)(int);
#define RUNS 5000   /* past the translator's threshold (2000) */
static unsigned char *code; static int bad;
static fn put(int slot, int add) {   /* lea eax,[rdi+add]; ret */
  unsigned char b[7] = {0x8d, 0x87}; memcpy(b + 2, &add, 4); b[6] = 0xc3;
  memcpy(code + slot * 16, b, 7); return (fn)(code + slot * 16);
}
static void is(const char *what, int got, int want) { if (got != want) { ++bad; printf("BAD %s: %d, not %d\n", what, got, want); } }
static int sum(fn f, int n) { int s = 0; for (int i = 0; i < n; ++i) s += f(i & 7) - (i & 7); return s; }
static fn shared; static volatile int turn;
static void *other(void *a) {
  for (int r = 0; r < 20; ++r) {
    while (__atomic_load_n(&turn, __ATOMIC_ACQUIRE) != 2 * r + 1) ;
    __asm__ volatile("cpuid" : : "a"(0) : "rbx", "rcx", "rdx");
    is("another thread", sum(shared, RUNS), RUNS * (100 + r));
    __atomic_store_n(&turn, 2 * r + 2, __ATOMIC_RELEASE);
  }
  return 0;
}
int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IOLBF, 0);
  code = mmap(0, 1 << 20, 7, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  fn f = put(0, 1); is("first", sum(f, RUNS), RUNS);
  for (int k = 1; k < 200; ++k) {   /* new functions on the page of running ones */
    fn g = put(k, k); is("neighbour", sum(g, 50), 50 * k); is("the running one", sum(f, 50), 50);
  }
  for (int k = 2; k < 40; ++k) { put(0, k); is("rewritten, interpreted", f(1), 1 + k); is("rewritten", sum(f, RUNS), RUNS * k); }
  for (int k = 0; k < 40; ++k) { code[2] = k; is("one byte patched", sum(f, k & 1 ? 3 : RUNS), (k & 1 ? 3 : RUNS) * k); }
  fn e = (fn)(code + 4096 * 3 - 3);   /* across two pages: patched on the second */
  unsigned char b[7] = {0x8d, 0x87, 5, 0, 0, 0, 0xc3}; memcpy((void *)e, b, 7);
  is("across pages", sum(e, RUNS), RUNS * 5); code[4096 * 3 + 1] = 1; is("across pages, patched", sum(e, RUNS), RUNS * (5 + 65536));
  munmap(code, 4096); mmap(code, 4096, 7, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
  put(0, 9); is("mapped again", sum(f, RUNS), RUNS * 9);
  for (int k = 0; k < 20; ++k) {   /* writes that begin before the 64 bytes the function is in: one store, one string of a page */
    unsigned char w[4096]; memcpy(w, code + 4096, 4096); fn g = (fn)(code + 4096 + 128); if (!k) { put(256 + 8, 1); is("line", sum(g, RUNS), RUNS); memcpy(w, code + 4096, 4096); }
    w[130] = 3 * k; __asm__ volatile("movups %1,%%xmm0; movups %%xmm0,%0" : "=m"(*(unsigned char (*)[16])(code + 4096 + 120)) : "m"(*(unsigned char (*)[16])(w + 120)) : "xmm0");
    is("a store from the line before", sum(g, k & 1 ? 3 : RUNS), (k & 1 ? 3 : RUNS) * 3 * k);
    w[130] = 3 * k + 1; void *d = code + 4096, *q = w; long c = 4096; __asm__ volatile("rep movsb" : "+D"(d), "+S"(q), "+c"(c) : : "memory");
    is("a page copied over it", sum(g, k & 1 ? 3 : RUNS), (k & 1 ? 3 : RUNS) * (3 * k + 1));
  }
  pthread_t t; if (argc < 2) {
  shared = put(20, 0); pthread_create(&t, 0, other, 0);
  for (int r = 0; r < 20; ++r) { put(20, 100 + r); __atomic_store_n(&turn, 2 * r + 1, __ATOMIC_RELEASE); while (__atomic_load_n(&turn, __ATOMIC_ACQUIRE) != 2 * r + 2) ; }
  pthread_join(t, 0); }
  struct timespec a, z; clock_gettime(CLOCK_MONOTONIC, &a);
  fn hot[64]; for (int k = 0; k < 64; ++k) hot[k] = put(k, k);
  for (int k = 0; k < 64; ++k) sum(hot[k], RUNS);
  for (int k = 0; k < 3000; ++k) { fn g = put(64 + k % 190, k); is("many", g(0), k); for (int j = 0; j < 64; ++j) is("hot", sum(hot[j], 20), 20 * j); }
  clock_gettime(CLOCK_MONOTONIC, &z);
  fprintf(stderr, "3000 functions written beside 64 hot ones: %ld ms\n", (z.tv_sec - a.tv_sec) * 1000 + (z.tv_nsec - a.tv_nsec) / 1000000);
  printf(bad ? "%d bad\n" : "smc ok\n", bad); return !!bad;
}
