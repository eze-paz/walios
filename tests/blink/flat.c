// Loads from pages that may not be read, in code that ran thousands of times before: every one must
// fault, whatever its size, and the page's bytes must be there again when it may be read.
#define _GNU_SOURCE
#include <immintrin.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#define P 4096L
static sigjmp_buf jb; static volatile long addr;
static void on(int s, siginfo_t *i, void *u) { addr = (long)i->si_addr; siglongjmp(jb, 1); }
#define LD(name, type, load) __attribute__((noinline, target("avx2"))) static unsigned long name(const char *p) { type v = load; unsigned long r = 0; memcpy(&r, &v, sizeof(v) < 8 ? sizeof(v) : 8); return r; }
LD(l1, char, *(volatile char *)p) LD(l2, short, *(volatile short *)p) LD(l4, int, *(volatile int *)p) LD(l8, long, *(volatile long *)p)
LD(sd, __m128d, _mm_load_sd((double *)p)) LD(ss, __m128, _mm_load_ss((float *)p)) LD(x16, __m128i, _mm_loadu_si128((__m128i *)p)) LD(y32, __m256i, _mm256_loadu_si256((__m256i *)p))
static unsigned long (*const f[])(const char *) = {l1, l2, l4, l8, sd, ss, x16, y32}; static const int size[] = {1, 2, 4, 8, 8, 4, 16, 32};
static int faults(int k, char *p, char *page) { if (sigsetjmp(jb, 1)) return addr >= (long)page && addr < (long)page + P ? 1 : 2; f[k](p); return 0; }
static char *map(long n) { return mmap(0, n * P, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); }
static char want(long i) { return i % 7 ? i * 31 : 0xF7; }
static long bad(char *a, long from, long to) { long b = 0; for (long i = from; i < to; i++) b += a[i] != want(i); return b; }
int main(void) {
  struct sigaction sa = {0}; sa.sa_sigaction = on; sa.sa_flags = SA_SIGINFO; sigaction(SIGSEGV, &sa, 0); sigaction(SIGBUS, &sa, 0);
  char *a = map(64); for (long i = 0; i < 64 * P; i++) a[i] = want(i);
  unsigned long h = 0; for (int r = 0; r < 20000; r++) for (int k = 0; k < 8; k++) h = h * 31 + f[k](a + (r * 61L + k) % (20 * P));
  printf("read %lx\n", h);
  for (int how = 0; how < 3; how++) {
    char *g = a + (30 + how) * P;
    if (how == 0) mprotect(g, P, PROT_NONE); else if (how == 1) munmap(g, P); else mmap(g, P, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
    for (int k = 0; k < 8; k++) printf("%d %d: in %d end %d before %d after %d into %d\n", how, size[k], faults(k, g + 64, g), faults(k, g + P - size[k], g), faults(k, g - size[k], g), how ? 9 : faults(k, g + P, g), size[k] > 1 && !how ? faults(k, g - 1, g) : 9);
  }
  mprotect(a + 30 * P, P, PROT_READ); printf("back: bad %ld\n", bad(a, 0, 31 * P));
  mprotect(a + 30 * P, P, PROT_READ | PROT_WRITE); a[30 * P] = 5; printf("written %d bad %ld\n", a[30 * P], bad(a, 30 * P + 1, 31 * P));
  munmap(a + 40 * P, 8 * P); char *b = mmap(a + 40 * P, 8 * P, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0); long nz = 0; for (long i = 0; i < 8 * P; i++) nz += b[i] != 0; printf("new: nonzero %ld\n", nz);
  long e = 0; for (int r = 0; r < 3000; r++) { char *g = a + (r % 20) * P; mprotect(g, P, PROT_NONE); e += faults(r & 7, g + 8, g) != 1; mprotect(g, P, r & 1 ? PROT_READ : PROT_READ | PROT_WRITE); e += f[r & 7](g + 8) == 0x1234; e += g[9] != want(g + 9 - a); } printf("over and over: bad %ld %ld\n", e, bad(a, 0, 20 * P));
  char *m = map(3); memset(m, 0xF7, 3 * P); mprotect(m + P, P, PROT_NONE); m = mremap(m, P, 5 * P, MREMAP_MAYMOVE); printf("moved: %d %d %d\n", (unsigned char)m[0], (unsigned char)m[P - 1], m[P]);
  return 0;
}
