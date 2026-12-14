/* Static-glibc exit probe. glibc stores atexit handlers mangled with the pointer guard at
   fs:[0x30] (rol 0x11 after xor on store, ror 0x11 then xor on call). Under Blink's -m mode
   exit() jumps to garbage, so print every input of that scheme at several points.
   Build: gcc -O1 -static static.c -o static */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/auxv.h>

static uint64_t fs30(void) { uint64_t v; __asm__ volatile("mov %%fs:0x30, %0" : "=r"(v)); return v; }
static uint64_t fs0(void) { uint64_t v; __asm__ volatile("mov %%fs:0x0, %0" : "=r"(v)); return v; }
static uint64_t rol17(uint64_t x) { __asm__("rol $0x11, %0" : "+r"(x)); return x; }
static uint64_t ror17(uint64_t x) { __asm__("ror $0x11, %0" : "+r"(x)); return x; }
static uint64_t xorfs30(uint64_t x) { __asm__ volatile("xor %%fs:0x30, %0" : "+r"(x)); return x; }

static void handler(void) { printf("atexit handler ran, fs30=%016llx\n", (unsigned long long)fs30()); }

int main(void) {
  uint64_t g = fs30();
  printf("fs:0 (tcb self) = %016llx\n", (unsigned long long)fs0());
  printf("fs:0x30 guard   = %016llx (nonzero=%d)\n", (unsigned long long)g, g != 0);
  const unsigned char *r = (const unsigned char *)getauxval(AT_RANDOM);
  printf("AT_RANDOM @%p bytes8..15 =", (void *)r);
  for (int i = 8; i < 16; i++) printf(" %02x", r ? r[i] : 0);
  printf("\nAT_EXECFN @%p '%s'\n", (void *)getauxval(AT_EXECFN), (char *)getauxval(AT_EXECFN));
  uint64_t f = (uint64_t)(uintptr_t)handler;
  uint64_t m = rol17(xorfs30(f));
  uint64_t d = xorfs30(ror17(m));
  printf("rol17(1)=%016llx ror17(1)=%016llx\n", (unsigned long long)rol17(1), (unsigned long long)ror17(1));
  printf("mangle/demangle %016llx -> %016llx -> %016llx ok=%d\n", (unsigned long long)f, (unsigned long long)m, (unsigned long long)d, d == f);
  atexit(handler);
  printf("after atexit fs:0x30 = %016llx same=%d\n", (unsigned long long)fs30(), fs30() == g);
  fflush(stdout);
  return 0;
}
