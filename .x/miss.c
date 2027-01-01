#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <sys/mman.h>
typedef unsigned long u;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
#define T(name, n, body) { double best = 1e99; for (int r = 0; r < 6; ++r) { double t = now(); body; t = (now() - t) / (n); if (t < best) best = t; } printf(" %s %.2f", name, best); }
int main(void) {
  u N = 64ul << 20, n = N / 8, s = 0; u *a = malloc(N), *b = malloc(N); u x = 88172645463325252ul;
  for (u i = 0; i < n; ++i) a[i] = i * 7, b[i] = i;
  printf("miss");
  T("scan", n, for (u i = 0; i < n; ++i) { s += a[i] ^ i; __asm__("" : "+r"(s)); })
  T("copy", n, for (u i = 0; i < n; ++i) { b[i] = a[i]; __asm__("" : : : "memory"); })
  T("memcpy", n, memcpy(b, a, N))
  T("random", 2000000, for (u i = 0; i < 2000000; ++i) { x ^= x << 13; x ^= x >> 7; x ^= x << 17; s += a[x & (n - 1)]; })
  T("page", 200000, for (u i = 0; i < 200000; ++i) s += a[(i * 513) & (n - 1)])
  T("cross", 2000000, for (u i = 0; i < 2000000; ++i) { s += *(volatile u *)((char *)a + 4092); })
  unsigned char *c = mmap(0, 65536, 7, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); memcpy(c, "\xb8\1\0\0\0\xc3", 6); int (*f)(void) = (void *)c;
  T("codepage", 200000, for (u i = 0; i < 200000; ++i) { s += f(); ((volatile u *)c)[100 + (i & 255)] = i; })
  printf(" end %d\n", (int)(s & 1)); return 0;
}
