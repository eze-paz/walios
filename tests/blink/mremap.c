// mremap(): shrink, grow in place, move with the data, and the errors programs steer by.
#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#define P 4096L
static char *map(long n) { return mmap(0, n * P, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); }
static int bad(char *p, long from, long to, int k) { int b = 0; for (long i = from; i < to; i++) b += *(long *)(p + i * P + 8 * k) != i * 31 + 7; return b; }
static void fill(char *p, long n) { for (long i = 0; i < n; i++) for (int k = 0; k < 3; k++) *(long *)(p + i * P + 8 * k) = i * 31 + 7; }
static long zero(char *p, long from, long to) { long b = 0; for (long i = from; i < to; i++) b += p[i * P] != 0; return b; }
static void *thr(void *a) { volatile long *v = a; long n = 0; do n++; while (!__atomic_load_n(v, __ATOMIC_SEQ_CST)); return (void *)(size_t)(n != 0); }
int main(void) {
  char *a = map(64), *q; errno = 0;
  fill(a, 64);
  q = mremap(a, 64 * P, 40 * P, 0); printf("shrink %d bad %d\n", q == a, bad(a, 0, 40, 1));
  q = mremap(a + 50 * P, P, 2 * P, 0); printf("unmapped %d %d\n", q == MAP_FAILED, errno == EFAULT);
  q = mremap(a, 40 * P, 64 * P, 0); printf("in place %d bad %d nonzero %ld\n", q == a, bad(a, 0, 40, 2), zero(a, 40, 64));
  q = mremap(a, P, 2 * P, 0); printf("no room %d %d\n", q == MAP_FAILED, errno == ENOMEM);
  q = mremap(a + 1, P, 2 * P, 1); printf("unaligned %d %d\n", q == MAP_FAILED, errno == EINVAL);
  char *big = map(3000); fill(big, 1500);   // half of it untouched
  char *to = map(5000); munmap(to, 5000 * P);
  q = mremap(big, 3000 * P, 4000 * P, MREMAP_MAYMOVE | MREMAP_FIXED, to);
  printf("fixed %d bad %d %d nonzero %ld\n", q == to, bad(q, 0, 1500, 0), bad(q, 0, 1500, 2), zero(q, 1500, 4000));
  printf("old gone %d %d\n", mremap(big, P, P, 0) == MAP_FAILED, errno == EFAULT);
  fill(q, 4000); printf("written %d\n", bad(q, 0, 4000, 1));
  volatile long stop = 0; pthread_t t; void *r; pthread_create(&t, 0, thr, (void *)&stop);
  char *v = map(8); int e = 0; fill(v, 8);   // over and over, with a page behind it in the way
  for (long n = 8; n < 4000; n += 57) { char *w = mremap(v, n * P, (n + 57) * P, MREMAP_MAYMOVE); if (w == MAP_FAILED) { e++; break; } e += bad(w, 0, 8, 0) + (int)zero(w, 8, n + 57); mmap(w + (n + 57) * P, P, PROT_READ, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED_NOREPLACE, -1, 0); v = w; }
  __atomic_store_n(&stop, 1, __ATOMIC_SEQ_CST); pthread_join(t, &r); printf("moves %d thread %d\n", e, r != 0);
  char *h = malloc(300000); memset(h, 5, 300000); for (long n = 300000; n < 40000000; n = n * 3 / 2) { h = realloc(h, n * 3 / 2); e += h[0] != 5 || h[299999] != 5; } printf("realloc %d\n", e); free(h);
  pthread_attr_t at; size_t sz; void *lo; pthread_getattr_np(pthread_self(), &at); pthread_attr_getstack(&at, &lo, &sz); printf("stack %d\n", (char *)&at > (char *)lo && (char *)&at < (char *)lo + sz);
  return 0;
}
