// Flags that live through loops: set before one, left alone inside it (dec, inc, lea, mov keep CF), read after it.
// The translator works out which flags to make real by looking ahead, and must not lose these. A hash per case.
#include <stdint.h>
#include <stdio.h>
static uint64_t h = 14695981039346656037ull;
static void mix(uint64_t x) { h = (h ^ x) * 1099511628211ull; h ^= h >> 29; }
#define NI __attribute__((noinline))
#define FL 0x8d5
#define CASE(name, ...) static NI void name(uint64_t a, uint64_t b, uint32_t n) { uint64_t f = 0, r = 0, m[4] = {a, b, a ^ b, n}; void *p = m; (void)p; \
  asm volatile(__VA_ARGS__ : "+a"(a), "+b"(b), "+c"(n), "+d"(r), "+D"(p), "=&S"(f) : : "r8", "r9", "cc", "memory"); mix(a), mix(b), mix(n), mix(r), mix(f), mix(m[0] ^ m[1] ^ m[2]); }
CASE(carry_dec, "add %%rbx,%%rax\n1: dec %%ecx\n jnz 1b\n adc $0,%%rdx\n xor %%esi,%%esi\n")                                  // CF through dec/jnz
CASE(carry_inc, "sub %%rbx,%%rax\n neg %%ecx\n cmp %%rbx,%%rax\n1: inc %%ecx\n jnz 1b\n setc %%dl\n xor %%esi,%%esi\n")
CASE(bignum, "xor %%edx,%%edx\n mov %%rdi,%%r8\n mov $3,%%ecx\n clc\n1: adcq %%rax,(%%r8)\n lea 8(%%r8),%%r8\n dec %%ecx\n jnz 1b\n adc $0,%%rdx\n xor %%esi,%%esi\n")  // CF round the loop
CASE(nested, "cmp %%rbx,%%rax\n mov $3,%%r8d\n2: mov %%ecx,%%r9d\n1: dec %%r9d\n jnz 1b\n dec %%r8d\n jnz 2b\n sbb %%rdx,%%rdx\n xor %%esi,%%esi\n")
CASE(twoways, "add %%rbx,%%rax\n1: dec %%ecx\n jz 3f\n test $1,%%cl\n lea 1(%%rdx),%%rdx\n jz 1b\n lea 2(%%rdx),%%rdx\n jmp 1b\n3: adc $0,%%rdx\n pushfq\n pop %%rsi\n and $0x8d5,%%esi\n")
CASE(jumpback, "add %%rbx,%%rax\n jmp 2f\n1: lea 3(%%rdx),%%rdx\n2: dec %%ecx\n jnz 1b\n pushfq\n pop %%rsi\n and $0x8d5,%%esi\n")  // all flags, after the loop
CASE(inloop, "add %%rbx,%%rax\n1: setc %%r8b\n movzbl %%r8b,%%r8d\n lea (%%r8,%%rdx,2),%%rdx\n dec %%ecx\n jnz 1b\n xor %%esi,%%esi\n")  // read in it each time
CASE(zeroafter, "1: lea -1(%%rcx),%%ecx\n sub %%rbx,%%rax\n movb %%al,(%%rdi)\n jrcxz 2f\n jmp 1b\n2: sete %%dl\n sets %%r8b\n movzbl %%r8b,%%esi\n")  // not from the last jump
CASE(calls, "sub $128,%%rsp\n add %%rbx,%%rax\n1: call 5f\n dec %%ecx\n jnz 1b\n adc $0,%%rdx\n add $128,%%rsp\n xor %%esi,%%esi\n jmp 6f\n5: lea 1(%%rdx),%%rdx\n ret\n6:\n")
CASE(bytes, "add %%rbx,%%rax\n mov %%rdi,%%r9\n and $7,%%ecx\n lea 1(%%rcx),%%ecx\n add %%rbx,%%rax\n lea 8(%%rdi),%%rsi\n1: movsb\n dec %%ecx\n jnz 1b\n adc $0,%%rdx\n xor %%esi,%%esi\n mov %%r9,%%rdi\n")
int main(void) {
  static void (*const f[])(uint64_t, uint64_t, uint32_t) = {carry_dec, carry_inc, bignum, nested, twoways, jumpback, inloop, zeroafter, calls, bytes};
  uint64_t s = 88172645463325252ull;
  for (unsigned k = 0; k < sizeof f / sizeof *f; k++) {
    for (int i = 0; i < 6000; i++) { s ^= s << 13, s ^= s >> 7, s ^= s << 17; uint64_t a = s, b = s * 0x9e3779b97f4a7c15ull; if (i % 4 == 1) b = -a; if (i % 4 == 2) b = a; f[k](a, b, 1 + i % 9); }
    printf("%u %016lx\n", k, h); }
  return 0; }
