// Single-byte string instructions (musl's memcpy and memset end in them): every length and offset around a page
// edge, forwards and backwards, overlapping, and a fault in the middle (of rep movsq and stosq too). Prints a hash per case; compare with native.
#define _GNU_SOURCE
#include <setjmp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <ucontext.h>
static unsigned char *b; static uint64_t h;
static void mix(uint64_t x) { h = (h ^ x) * 1099511628211ull; h ^= h >> 29; }
static void all(void) { for (int i = 0; i < 8192; i += 8) { uint64_t v; memcpy(&v, b + i, 8); mix(v); } }
static void fill(void) { for (int i = 0; i < 8192; i++) b[i] = i * 7 + (i >> 8); }
#define LOOP(op) "test %%edx,%%edx\n\tjz 2f\n1:\t" op "\n\tdec %%edx\n\tjnz 1b\n2:\t"
static void copy(unsigned char *d, unsigned char *s, unsigned n, int back) {
  uint64_t c = n;
  if (back) asm volatile("std\n\t" LOOP("movsb") "cld" : "+D"(d), "+S"(s), "+d"(c) : : "memory", "cc");
  else asm volatile(LOOP("movsb") : "+D"(d), "+S"(s), "+d"(c) : : "memory", "cc");
  mix(d - b), mix(s - b), mix(c); }
static void set(unsigned char *d, unsigned n, int back) {
  uint64_t c = n, a = 0x1122334455667788ull * (n + 1);
  if (back) asm volatile("std\n\t" LOOP("stosb") "cld" : "+D"(d), "+d"(c) : "a"(a) : "memory", "cc");
  else asm volatile(LOOP("stosb") : "+D"(d), "+d"(c) : "a"(a) : "memory", "cc");
  mix(d - b), mix(c); }
static void like_musl(unsigned char *d, unsigned char *s, unsigned long n) {  // memcpy.s: 8 bytes at a time, then bytes
  unsigned long c = n / 8; unsigned r = n & 7;
  asm volatile("rep movsq\n\t" LOOP("movsb") : "+D"(d), "+S"(s), "+c"(c), "+d"(r) : : "memory", "cc"); mix(d - b), mix(s - b), mix(c); }
static void flags(unsigned n) {  // flags live across the instructions
  uint64_t f; unsigned char *d = b + n, *s = b + 100;
  asm volatile("cmp $5,%3\n\tmovsb\n\tstosb\n\tpushfq\n\tpopq %0" : "=&r"(f), "+D"(d), "+S"(s) : "r"(n), "a"(n) : "memory", "cc"); mix(f & 0x8d5), mix(d - b); }
static void rep(unsigned char *d, unsigned char *s, unsigned long n, int set) {
  unsigned long c = n, a = 0x1122334455667788ull;
  if (set) asm volatile("rep stosq" : "+D"(d), "+c"(c) : "a"(a) : "memory"); else asm volatile("rep movsq" : "+D"(d), "+S"(s), "+c"(c) : : "memory");
  mix(d - b), mix(s - b), mix(c); }
static int withcount; static sigjmp_buf jb; static int withsrc; static void onsegv(int sig, siginfo_t *si, void *u) {
  greg_t *g = ((ucontext_t *)u)->uc_mcontext.gregs; mix((unsigned char *)g[REG_RDI] - b), mix(withsrc ? (unsigned char *)g[REG_RSI] - b : 0), mix(withcount ? g[REG_RCX] : g[REG_RDX] & 0xffffffff), mix((unsigned char *)si->si_addr - b); siglongjmp(jb, 1); }
int main(void) {
  b = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); if (b == MAP_FAILED) return 1;
  struct sigaction sa = {.sa_sigaction = onsegv, .sa_flags = SA_SIGINFO}; sigaction(SIGSEGV, &sa, 0);
  for (int back = 0; back < 2; back++) { fill(); for (int n = 0; n < 40; n++) for (int o = -20; o < 20; o += 3) copy(b + 4096 + o, b + 100 + n, n, back), copy(b + 5000, b + 4096 + o, n, back), copy(b + 4096 + o + 3, b + 4096 + o, n, back), copy(b + 4096 + o, b + 4096 + o + 3, n, back);
    all(); printf("copy back=%d %016lx\n", back, h); for (int n = 0; n < 40; n++) for (int o = -20; o < 20; o += 3) set(b + 4096 + o, n, back); all(); printf("set back=%d %016lx\n", back, h); }
  fill(); for (int n = 0; n < 200; n++) like_musl(b + 4000 + n, b + 300 + n * 3, n); all(); printf("like musl %016lx\n", h);
  for (int n = 0; n < 40; n++) flags(n); all(); printf("flags %016lx\n", h);
  for (int i = 0; i < 30; i++) for (int k = 0; k < 3; k++) { fill(); withsrc = k < 2; mprotect(b + 4096, 4096, k == 1 ? PROT_NONE : PROT_READ);
    if (!sigsetjmp(jb, 1)) { if (k == 0) copy(b + 4096 - i, b, 40, 0); else if (k == 1) copy(b, b + 4096 - i, 40, 0); else set(b + 4096 - i, 40, 0); mix(99); }
    mprotect(b + 4096, 4096, PROT_READ | PROT_WRITE); all(); }
  printf("fault %016lx\n", h); withcount = 1;
  for (int i = 0; i < 240; i += 8) for (int k = 0; k < 3; k++) { fill(); withsrc = k < 2; mprotect(b + 4096, 4096, k == 1 ? PROT_NONE : PROT_READ);
    if (!sigsetjmp(jb, 1)) { rep(k == 1 ? b : b + 4096 - i, k == 1 ? b + 4096 - i : b, 40, k == 2); mix(99); }
    mprotect(b + 4096, 4096, PROT_READ | PROT_WRITE); all(); }
  printf("rep fault %016lx\n", h); return 0; }
