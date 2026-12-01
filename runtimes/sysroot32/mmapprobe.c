// mmap at an address on walios, as on Linux: MAP_FIXED replaces what is there, MAP_FIXED_NOREPLACE
// refuses (EEXIST) an occupied range, a hint is honoured when the range is free, mremap grows in
// place when it can, moves only with MREMAP_MAYMOVE, and MREMAP_FIXED moves to a given address.
// Prints one line per check and "mmapprobe: N/M passed".
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <stdint.h>
#include <sys/mman.h>
#ifndef MAP_FIXED_NOREPLACE
#define MAP_FIXED_NOREPLACE 0x100000
#endif
#ifndef MREMAP_FIXED
#define MREMAP_FIXED 2
#endif

static int pass, total;
static void check(const char *what, int ok, uintptr_t v) {
  total++; if (ok) pass++;
  printf("%s %s (0x%lx, errno %d)\n", ok ? "PASS" : "FAIL", what, (unsigned long)v, ok ? 0 : errno);
}
#define ANON (MAP_PRIVATE | MAP_ANONYMOUS)
#define K64 65536

int main(void) {
  char *a = mmap(0, K64, PROT_READ | PROT_WRITE, ANON, -1, 0);
  check("plain mmap", a != MAP_FAILED, (uintptr_t)a);
  memset(a, 0x5a, K64);
  // MAP_FIXED over a live mapping: same address, fresh zero pages
  char *f = mmap(a, K64, PROT_READ | PROT_WRITE, ANON | MAP_FIXED, -1, 0);
  check("MAP_FIXED over a mapping -> same address", f == a, (uintptr_t)f);
  check("MAP_FIXED replaced the contents (zero)", f == a && a[100] == 0 && a[K64 - 1] == 0, (uintptr_t)a[100]);
  // MAP_FIXED_NOREPLACE over it: EEXIST
  errno = 0; char *n = mmap(a, K64, PROT_READ, ANON | MAP_FIXED_NOREPLACE, -1, 0);
  check("MAP_FIXED_NOREPLACE over a mapping = EEXIST", n == MAP_FAILED && errno == EEXIST, (uintptr_t)n);
  // a hint 16 MB past the newest mapping (free, possibly past the end of memory): honoured
  char *want = (char *)(((uintptr_t)a + (16 << 20)) & ~(uintptr_t)4095);
  char *h = mmap(want, K64, PROT_READ | PROT_WRITE, ANON, -1, 0);
  check("hint at a free address is honoured", h == want, (uintptr_t)h);
  h[0] = 1; h[K64 - 1] = 2;
  // MAP_FIXED_NOREPLACE at a free address: taken
  char *want2 = want + 4 * K64;
  char *n2 = mmap(want2, K64, PROT_READ | PROT_WRITE, ANON | MAP_FIXED_NOREPLACE, -1, 0);
  check("MAP_FIXED_NOREPLACE at a free address", n2 == want2, (uintptr_t)n2);
  // a hint on an occupied address: placed elsewhere, nothing clobbered
  char *h2 = mmap(h, K64, PROT_READ | PROT_WRITE, ANON, -1, 0);
  check("hint on a mapping goes elsewhere", h2 != MAP_FAILED && h2 != h && h[0] == 1, (uintptr_t)h2);
  // unaligned MAP_FIXED: EINVAL
  errno = 0; char *u = mmap(a + 1, 4096, PROT_READ, ANON | MAP_FIXED, -1, 0);
  check("unaligned MAP_FIXED = EINVAL", u == MAP_FAILED && errno == EINVAL, (uintptr_t)u);
  // mremap: grow in place (the pages after h are free), keeping the data
  char *g = mremap(h, K64, 2 * K64, 0);
  check("mremap grows in place without MAYMOVE", g == h && g[0] == 1 && g[K64 - 1] == 2, (uintptr_t)g);
  // mremap into an occupied neighbour: ENOMEM without MAYMOVE, moved (data kept) with it
  errno = 0; char *g2 = mremap(want2, K64, 3 * K64, 0);
  char *g3 = mremap(h, 2 * K64, 8 * K64, 0);   // h's pages run into want2's mapping
  check("mremap into a used range without MAYMOVE = ENOMEM", g3 == MAP_FAILED && errno == ENOMEM, (uintptr_t)g3);
  char *g4 = mremap(h, 2 * K64, 8 * K64, MREMAP_MAYMOVE);
  check("mremap MAYMOVE moves and keeps the data", g4 != MAP_FAILED && g4 != h && g4[0] == 1 && g4[K64 - 1] == 2, (uintptr_t)g4);
  (void)g2;
  // MREMAP_FIXED to a chosen free address
  char *dst = want + 64 * K64;
  char *g5 = mremap(g4, 8 * K64, 8 * K64, MREMAP_MAYMOVE | MREMAP_FIXED, dst);
  check("MREMAP_FIXED moves to the given address", g5 == dst && g5[0] == 1, (uintptr_t)g5);
  // a file mapped with MAP_FIXED shows the file
  int fd = open("/tmp/mmapprobe.txt", O_RDWR | O_CREAT | O_TRUNC, 0644); write(fd, "file at a fixed address", 23);
  char *fm = mmap(a, 4096, PROT_READ, MAP_PRIVATE | MAP_FIXED, fd, 0);
  check("file MAP_FIXED", fm == a && !memcmp(fm, "file at a fixed address", 23), (uintptr_t)fm);
  printf("mmapprobe: %d/%d passed\n", pass, total);
  return pass == total ? 0 : 1;
}
