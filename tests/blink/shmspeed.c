// ns per access to private and to shared memory: 8-byte loads and stores over 1 MB, locked adds, memcpy
#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#define SIZE (1 << 20)
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
// best of 5, each long enough for the clock
#define T(name, count, body) do { double best = 1e30; for (int r = 0; r < 5; ++r) { double t = now(); body; t = (now() - t) / (count); if (t < best) best = t; } printf(" %s %.2f", name, best); } while (0)
static void rep(void *d, const void *s) { long c = SIZE / 8; __asm__ volatile("rep movsq" : "+D"(d), "+S"(s), "+c"(c) : : "memory"); }
int main(void) {
  static uint64_t from[SIZE / 8]; uint64_t sum = 0;
  for (int shared = 0; shared < 2; ++shared) {
    volatile uint64_t *p = mmap(0, SIZE, PROT_READ | PROT_WRITE, (shared ? MAP_SHARED : MAP_PRIVATE) | MAP_ANONYMOUS, -1, 0);
    memset((void *)p, 1, SIZE);
    printf("%s:", shared ? "shared" : "private");
    T("load", 8 * SIZE / 8, for (int k = 0; k < 8; ++k) for (int i = 0; i < SIZE / 8; ++i) sum += p[i]);
    T("store", 8 * SIZE / 8, for (int k = 0; k < 8; ++k) for (int i = 0; i < SIZE / 8; ++i) p[i] = i);
    T("lock-add", 500000, for (int i = 0; i < 500000; ++i) __asm__ volatile("lock incl %0" : "+m"(*(uint32_t *)p)));
    T("copy-in-per-KB", 20 * 1024, for (int k = 0; k < 20; ++k) memcpy((void *)p, from, SIZE));
    T("copy-out-per-KB", 20 * 1024, for (int k = 0; k < 20; ++k) memcpy(from, (void *)p, SIZE));
    T("rep-in-per-KB", 100 * 1024, for (int k = 0; k < 100; ++k) rep((void *)p, from));
    T("rep-out-per-KB", 100 * 1024, for (int k = 0; k < 100; ++k) rep(from, (void *)p));
    puts("");
  }
  return sum == 1;
}
