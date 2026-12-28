// Memory that doesn't fit: every page keeps what was last written to it, whoever reads it (the
// program, a system call, another thread, a forked child) and wherever it was moved.
//   BLINK_SWAP_AT=64 swap [MB] [threads]
#define _GNU_SOURCE
#include <fcntl.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>
#define P 4096L
#define MIN(a, b) ((a) < (b) ? (a) : (b))
typedef uint64_t u64;
static u64 mix(u64 x) { x ^= x >> 31; x *= 0x9E3779B97F4A7C15ull; x ^= x >> 29; return x * 0xBF58476D1CE4E5B9ull; }
static char *map(long n) { char *p = mmap(0, n * P, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); if (p == MAP_FAILED) { puts("no memory"); exit(1); } return p; }
static void put(char *p, long i, u64 k) { u64 *q = (u64 *)(p + i * P); q[0] = mix(i ^ k); q[255] = mix(i + k); q[511] = ~q[0]; }
static int bad(char *p, long i, u64 k) { u64 *q = (u64 *)(p + i * P); return q[0] != mix(i ^ k) || q[255] != mix(i + k) || q[511] != ~q[0]; }
static void fill(char *p, long a, long b, u64 k) { for (long i = a; i < b; i++) put(p, i, k); }
static long check(char *p, long a, long b, u64 k) { long e = 0; for (long i = a; i < b; i++) e += bad(p, i, k); return e; }
static long zero(char *p, long a, long b) { long e = 0; for (long i = a; i < b; i++) for (int j = 0; j < 512; j += 7) e += ((u64 *)(p + i * P))[j] != 0; return e; }
static void rep_stosq(void *d, u64 v, long n) { __asm__ volatile("rep stosq" : "+D"(d), "+c"(n) : "a"(v) : "memory"); }
static void rep_movsb(void *d, void *s, long n) { __asm__ volatile("rep movsb" : "+D"(d), "+S"(s), "+c"(n) : : "memory"); }

static long N; static int T; static char *G; static u64 *ver; static pthread_mutex_t lk[1024]; static volatile long count;
static void *worker(void *a) {   // random pages, each under its lock; some through read() and write()
  long id = (long)a, e = 0; u64 r = mix(id + 99); char tmp[P]; int fd[2]; if (pipe(fd)) return (void *)-1;
  for (long n = 0; n < 20000; n++) {
    r = mix(r + n); long i = r % N; pthread_mutex_lock(&lk[i & 1023]);
    if (ver[i]) e += bad(G, i, ver[i]);
    if (n % 5 == 0) { ver[i]++; put(G, i, ver[i]); }
    if (n % 16 == 1 && ver[i]) { if (write(fd[1], G + i * P, P) != P || read(fd[0], tmp, P) != P || memcmp(tmp, G + i * P, P)) e++;
      ver[i]++; put(tmp - 0 * P, 0, 1); u64 *q = (u64 *)tmp; q[0] = mix(i ^ ver[i]); q[255] = mix(i + ver[i]); q[511] = ~q[0];
      if (write(fd[1], tmp, P) != P || read(fd[0], G + i * P, P) != P) e++; }
    pthread_mutex_unlock(&lk[i & 1023]);
    if (n % 512 == 7) { char *m = map(64); fill(m, 0, 64, n); if (n & 1024) madvise(m, 32 * P, MADV_DONTNEED), e += zero(m, 0, 32); e += check(m, 32, 64, n); munmap(m, 64 * P); }
    __atomic_fetch_add(&count, 1, __ATOMIC_SEQ_CST);
  }
  close(fd[0]); close(fd[1]); return (void *)e;
}

int main(int argc, char **argv) {
  long mb = argc > 1 ? atol(argv[1]) : 300; T = argc > 2 ? atoi(argv[2]) : 0; N = mb * 256;
  char *p = map(N); setvbuf(stdout, 0, _IOLBF, 0);
  fill(p, 0, N, 1); printf("written, read back: bad %ld\n", check(p, 0, N, 1));
  for (long i = 0; i < N; i += 3) put(p, i, 2);
  long e = 0; for (long i = N; i--;) e += bad(p, i, i % 3 ? 1 : 2); printf("every third changed, backwards: bad %ld\n", e);
  fill(p, 0, N, 3);
  char *q = map(N + 64); munmap(q, (N + 64) * P);
  q = mremap(p, N * P, (N + 32) * P, MREMAP_MAYMOVE | MREMAP_FIXED, q); printf("moved: bad %ld nonzero %ld\n", q == MAP_FAILED ? -1 : check(q, 0, N, 3), zero(q, N, N + 32));
  p = q; madvise(p, N / 4 * P, MADV_DONTNEED); printf("given back: nonzero %ld, rest bad %ld\n", zero(p, 0, N / 4), check(p, N / 4, N, 3));
  munmap(p + N / 4 * P, N / 4 * P); q = mmap(p + N / 4 * P, N / 4 * P, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
  printf("mapped again: nonzero %ld, rest bad %ld\n", zero(p, N / 4, N / 2), check(p, N / 2, N, 3));
  mprotect(p + N / 2 * P, N / 2 * P, PROT_READ); printf("read-only: bad %ld\n", check(p, N / 2, N, 3)); mprotect(p + N / 2 * P, N / 2 * P, PROT_READ | PROT_WRITE);
  char name[] = "/tmp/swapXXXXXX"; int fd = mkstemp(name); unlink(name); long len = MIN(N / 2, 8192) * P;
  long w = write(fd, p + N / 2 * P, len); lseek(fd, 0, SEEK_SET); char *b = map(len / P); long r = 0, k; while (r < len && (k = read(fd, b + r, len - r)) > 0) r += k;
  e = 0; for (long i = 0; i < len / P; i++) { u64 *x = (u64 *)(b + i * P); e += x[0] != mix((N / 2 + i) ^ 3); } printf("through a file: %d %d bad %ld\n", w == len, r == len, e);
  rep_stosq(p, 0x1122334455667788, N / 2 * 512); e = 0; for (long i = 0; i < N / 2 * 512; i += 61) e += ((u64 *)p)[i] != 0x1122334455667788; printf("rep stosq: bad %ld\n", e);
  rep_movsb(p, p + N / 2 * P, N / 2 * P); e = 0; for (long i = 0; i < N / 2; i++) e += ((u64 *)(p + i * P))[0] != mix((N / 2 + i) ^ 3); printf("rep movsb: bad %ld, source %ld\n", e, check(p, N / 2, N, 3));
  if (!getenv("NOFORK")) {
    fill(p, 0, N, 5); int pid = fork();
    if (!pid) { long c = check(p, 0, N, 5); fill(p, 0, N, 6); c += check(p, 0, N, 6); _exit(c ? 1 : 0); }
    fill(p, 0, N / 2, 7); int st = -1; waitpid(pid, &st, 0); printf("forked: child %d, parent bad %ld %ld\n", st, check(p, 0, N / 2, 7), check(p, N / 2, N, 5));
  }
  munmap(p, (N + 32) * P);
  if (T) {
    G = map(N); ver = calloc(N, 8); pthread_t t[64]; e = 0; void *x; for (int i = 0; i < 1024; i++) pthread_mutex_init(&lk[i], 0);
    for (long i = 0; i < N; i++) ver[i] = 1, put(G, i, 1);
    for (long i = 0; i < T; i++) pthread_create(&t[i], 0, worker, (void *)i);
    for (int i = 0; i < T; i++) pthread_join(t[i], &x), e += (long)x;
    long f = 0; for (long i = 0; i < N; i++) f += bad(G, i, ver[i]); printf("%d threads: bad %ld, at the end %ld, steps %ld\n", T, e, f, count);
  }
  return 0;
}
