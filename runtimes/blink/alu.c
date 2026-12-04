// alu.c: integer ALU/flags/branch probe for Blink's wasm translator (bench.sh runs it
// natively and under every blink.wasm and diffs the output). Every translated form
// (add/sub/and/or/xor/cmp/test, 32/64-bit, register/memory/immediate operands,
// push/pop, call/ret, all 16 jcc conditions) runs on pseudo-random operands in loops
// long enough to be translated; flags are read back with pushf and folded into a hash.
#include <stdint.h>
#include <stdio.h>

static uint64_t s = 0x9E3779B97F4A7C15ull;
static uint64_t rnd(void) {
  s ^= s << 13, s ^= s >> 7, s ^= s << 17;
  return s;
}
static uint64_t h = 1469598103934665603ull;
static void mix(uint64_t v) {
  h = (h ^ v) * 1099511628211ull;
}

#define FL 0x8d5  // CF PF AF ZF SF OF

#define R64(op)                                                           \
  static void r64_##op(uint64_t x, uint64_t y) {                         \
    uint64_t f;                                                           \
    asm volatile(#op "q %2,%0\n\tpushfq\n\tpopq %1" : "+r"(x), "=r"(f) : "r"(y) : "cc"); \
    mix(x), mix(f & FL);                                                  \
  }
#define R32(op)                                                           \
  static void r32_##op(uint32_t x, uint32_t y) {                         \
    uint64_t f;                                                           \
    asm volatile(#op "l %2,%0\n\tpushfq\n\tpopq %1" : "+r"(x), "=r"(f) : "r"(y) : "cc"); \
    mix(x), mix(f & FL);                                                  \
  }
#define M64(op)                                                           \
  static void m64_##op(uint64_t x, uint64_t y) {                         \
    uint64_t f;                                                           \
    volatile uint64_t mem = x;                                            \
    asm volatile(#op "q %2,%0\n\tpushfq\n\tpopq %1" : "+m"(mem), "=r"(f) : "r"(y) : "cc"); \
    mix(mem), mix(f & FL);                                                \
  }
#define G64(op)                                                           \
  static void g64_##op(uint64_t x, uint64_t y) {                         \
    uint64_t f;                                                           \
    volatile uint64_t mem = y;                                            \
    asm volatile(#op "q %2,%0\n\tpushfq\n\tpopq %1" : "+r"(x), "=r"(f) : "m"(mem) : "cc"); \
    mix(x), mix(f & FL);                                                  \
  }
#define I64(op, imm)                                                      \
  static void i64_##op(uint64_t x) {                                     \
    uint64_t f;                                                           \
    asm volatile(#op "q $" #imm ",%0\n\tpushfq\n\tpopq %1" : "+r"(x), "=r"(f) : : "cc"); \
    mix(x), mix(f & FL);                                                  \
  }
#define I32(op, imm)                                                      \
  static void i32_##op(uint32_t x) {                                     \
    uint64_t f;                                                           \
    asm volatile(#op "l $" #imm ",%0\n\tpushfq\n\tpopq %1" : "+r"(x), "=r"(f) : : "cc"); \
    mix(x), mix(f & FL);                                                  \
  }
#define ALL(M) M(add) M(sub) M(and) M(or) M(xor) M(cmp) M(test)
ALL(R64) ALL(R32) ALL(M64) ALL(G64)
I64(add, -5) I64(sub, 0x7f) I64(and, -256) I64(or, 0x1234) I64(xor, -1) I64(cmp, 100)
I32(add, -5) I32(sub, 0x7fffffff) I32(and, 0xff00) I32(or, 1) I32(xor, -1) I32(cmp, 7)

// all 16 conditions after a cmp: each sets one bit
#define JCC(cc, bit) \
  "cmpq %2,%1\n\tj" #cc " 1f\n\tjmp 2f\n1:\torq $" #bit ",%0\n2:\n\t"
static void jcc(uint64_t x, uint64_t y) {
  uint64_t r = 0;
  asm volatile(JCC(o, 1) JCC(no, 2) JCC(b, 4) JCC(ae, 8) JCC(e, 16) JCC(ne, 32)
               JCC(be, 64) JCC(a, 128) JCC(s, 256) JCC(ns, 512) JCC(p, 1024)
               JCC(np, 2048) JCC(l, 4096) JCC(ge, 8192) JCC(le, 16384) JCC(g, 32768)
               : "+r"(r) : "r"(x), "r"(y) : "cc");
  mix(r);
}

static uint64_t pick(void) {  // operands with interesting edges
  uint64_t v = rnd();
  switch (v & 7) {
    case 0: return 0;
    case 1: return v >> 60;
    case 2: return 0x8000000000000000ull >> (v >> 58);
    case 3: return (uint32_t)v | 0x80000000;
    case 4: return -(v & 15);
    default: return v;
  }
}

// rep movs/stos of 1/2/4/8-byte elements: page-crossing, overlapping, zero counts
static unsigned char buf[3 * 4096] __attribute__((aligned(4096)));
static void reps(uint64_t r) {
  uint64_t c = r % 513, d = (r >> 10) % 8192, s = (r >> 24) % 8192, v = r * 3, k;
  unsigned char *D = buf + d, *S = buf + s;
  switch ((r >> 40) & 7) {
    case 0: asm volatile("rep movsq" : "+D"(D), "+S"(S), "+c"(c) : : "memory"); break;
    case 1: asm volatile("rep movsl" : "+D"(D), "+S"(S), "+c"(c) : : "memory"); break;
    case 2: asm volatile("rep movsw" : "+D"(D), "+S"(S), "+c"(c) : : "memory"); break;
    case 3: asm volatile("rep movsb" : "+D"(D), "+S"(S), "+c"(c) : : "memory"); break;
    case 4: asm volatile("rep stosq" : "+D"(D), "+c"(c) : "a"(v) : "memory"); break;
    case 5: asm volatile("rep stosl" : "+D"(D), "+c"(c) : "a"(v) : "memory"); break;
    case 6: asm volatile("rep stosw" : "+D"(D), "+c"(c) : "a"(v) : "memory"); break;
    default: asm volatile("rep stosb" : "+D"(D), "+c"(c) : "a"(v) : "memory"); break;
  }
  mix(D - buf), mix(S - buf), mix(c);
  for (k = 0; k < sizeof(buf); k += 8) mix(*(uint64_t *)(buf + k));
}

__attribute__((noinline)) static uint64_t fib(uint64_t n) {  // call/ret/push/pop
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}

int main(void) {
  int i;
  for (i = 0; i < 20000; ++i) {
    uint64_t x = pick(), y = pick();
#define CALL2(op) r64_##op(x, y); r32_##op(x, y); m64_##op(x, y); g64_##op(x, y);
    ALL(CALL2)
    i64_add(x), i64_sub(x), i64_and(x), i64_or(x), i64_xor(x), i64_cmp(x);
    i32_add(x), i32_sub(x), i32_and(x), i32_or(x), i32_xor(x), i32_cmp(x);
    jcc(x, y), jcc(y, x), jcc(x, x);
    if (!(i % 5000)) printf("alu %d %016llx\n", i, (unsigned long long)h);
  }
  for (i = 0; i < (int)sizeof(buf); ++i) buf[i] = i * 7;
  for (i = 0; i < 3000; ++i) {
    reps(rnd());
    if (!(i % 1000)) printf("rep %d %016llx\n", i, (unsigned long long)h);
  }
  printf("fib %llu\n", (unsigned long long)fib(24));
  printf("alu end %016llx\n", (unsigned long long)h);
  return 0;
}
