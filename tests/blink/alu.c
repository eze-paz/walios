// alu.c: integer ALU/flags/branch probe for Blink's wasm translator (bench.sh runs it
// natively and under every blink.wasm and diffs the output). Every translated form
// (add/sub/and/or/xor/cmp/test, 32/64-bit, register/memory/immediate operands,
// push/pop, call/ret, all 16 jcc conditions) runs on pseudo-random operands in loops
// long enough to be translated; flags are read back with pushf and folded into a hash.
#include <stdint.h>
#include <stdio.h>
#include <string.h>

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

// byte ALU/test/mov (incl. ah..bh, which stay interpreted), movsx/movzx, imul,
// shifts, inc/dec, and SSE scalar double/float: moves, add/sub/mul/div, cvtsi2sd,
// xorpd/andpd, unpcklpd, movq; checked bit-exactly
#define B8(op)                                                                  \
  static void b8_##op(uint64_t x, uint64_t y) {                                \
    uint64_t f, a = x, c = y;                                                  \
    asm volatile(#op "b %b2,%b0\n\tpushfq\n\tpopq %1" : "+q"(a), "=r"(f) : "q"(c) : "cc"); \
    mix(a), mix(f & FL);                                                       \
    a = x;                                                                     \
    asm volatile(#op "b $0x5a,%b0\n\tpushfq\n\tpopq %1" : "+q"(a), "=r"(f) : : "cc"); \
    mix(a), mix(f & FL);                                                       \
    a = x;                                                                     \
    asm volatile(#op "b %%ah,%b0\n\tpushfq\n\tpopq %1" : "+a"(a), "=r"(f) : : "cc"); \
    mix(a), mix(f & FL);                                                       \
  }
B8(add) B8(sub) B8(and) B8(or) B8(xor) B8(cmp) B8(test)
static uint64_t sub[10];  // per-check hashes inside ints(), printed for early rounds
#define SUB(k, v) (sub[k] = (sub[k] ^ (uint64_t)(v)) * 1099511628211ull)
__attribute__((noinline)) static uint64_t ints(uint64_t x, uint64_t y) {
  volatile uint8_t mb[4] = {(uint8_t)x, (uint8_t)y, 0x80, 0x7f};
  volatile int16_t mw = (int16_t)y;
  uint64_t r = 0, f;
  int64_t sx = (int8_t)mb[(x >> 3) & 3] + (int16_t)mw + (int8_t)x;
  r += sx * (int64_t)y;              // imul
  r += (uint32_t)x * (uint32_t)(y | 1) * 77u;
  SUB(0, r);
  r ^= (x << (y & 63)) ^ (x >> 13) ^ (uint64_t)((int64_t)x >> 7) ^ ((uint32_t)x >> 5);
  r ^= (uint64_t)((int32_t)x >> 9) ^ ((uint32_t)y << 3);
  SUB(1, r);
  mb[y & 3] += (uint8_t)x;           // byte memory ops
  mb[x & 3] = mb[(y >> 2) & 3];
  r += mb[0] | mb[1] << 8 | mb[2] << 16 | (uint64_t)mb[3] << 24;
  SUB(2, r);
  {  // defined flags of imul (CF OF), shifts (CF ZF SF PF; OF too for count 1)
    uint64_t a = x, c = y & 63;
    asm volatile("imulq %2,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y) : "cc");
    mix(a), mix(f & 0x801), SUB(3, a), SUB(3, f & 0x801);
    a = x;
    asm volatile("imull %k2,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y) : "cc");
    mix(a), mix(f & 0x801), SUB(4, a), SUB(4, f & 0x801);
    a = x;
    asm volatile("shlq %%cl,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "c"(c) : "cc");
    if (c) mix(a), mix(f & 0xc5), SUB(5, a), SUB(5, f & 0xc5);
    a = x;
    asm volatile("shrq $13,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : : "cc");
    mix(a), mix(f & 0xc5), SUB(6, a), SUB(6, f & 0xc5);
    a = x;
    asm volatile("sarl $1,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : : "cc");
    mix(a), mix(f & 0x8c5), SUB(7, a), SUB(7, f & 0x8c5);
    // more shift forms with flags read (OF only where defined: count 1)
    a = x;
    asm volatile("shrq $1,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : : "cc");
    mix(a), mix(f & 0x8c5), SUB(7, f & 0x8c5);
    a = x;
    asm volatile("shll $1,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : : "cc");
    mix(a), mix(f & 0x8c5), SUB(7, f & 0x8c5);
    a = x;
    asm volatile("shrl $1,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : : "cc");
    mix(a), mix(f & 0x8c5), SUB(7, f & 0x8c5);
    a = x;
    asm volatile("shll $7,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : : "cc");
    mix(a), mix(f & 0xc5), SUB(7, f & 0xc5);
    a = x;
    asm volatile("shrl %%cl,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "c"(c) : "cc");
    if (c & 31) mix(a), mix(f & 0xc5), SUB(7, f & 0xc5);
    a = x;
    asm volatile("sarq %%cl,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "c"(c) : "cc");
    if (c) mix(a), mix(f & 0xc5), SUB(7, f & 0xc5);
    a = x;
    asm volatile("sarl %%cl,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "c"(c) : "cc");
    if (c & 31) mix(a), mix(f & 0xc5), SUB(7, f & 0xc5);
  }
  {  // adc / sbb with the carry in from y's low bit: reg, memory source, memory dest, sbb r,r
    uint64_t a = x;
    volatile uint64_t mq = y >> 3;
    asm volatile("btq $0,%3\n\tadcq %2,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y), "r"(y >> 9) : "cc");
    mix(a), mix(f & FL), SUB(8, f & FL);
    a = x;
    asm volatile("btq $0,%3\n\tsbbq %2,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y), "r"(y >> 9) : "cc");
    mix(a), mix(f & FL), SUB(8, f & FL);
    a = x;
    asm volatile("btq $0,%3\n\tadcl %k2,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y), "r"(y >> 5) : "cc");
    mix(a), mix(f & FL), SUB(8, f & FL);
    a = x;
    asm volatile("btq $0,%3\n\tsbbl %k2,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y), "r"(y >> 5) : "cc");
    mix(a), mix(f & FL), SUB(8, f & FL);
    a = x;
    asm volatile("btq $0,%3\n\tsbbq %2,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "m"(mq), "r"(y >> 1) : "cc");
    mix(a), mix(f & FL), SUB(8, f & FL);
    asm volatile("btq $0,%3\n\tadcq %2,%0\n\tpushfq\n\tpopq %1" : "+m"(mq), "=r"(f) : "r"(x), "r"(x >> 2) : "cc");
    mix(mq), mix(f & FL), SUB(8, f & FL);
    asm volatile("btq $0,%2\n\tsbbq %0,%0" : "=r"(a) : "0"(x), "r"(y >> 4) : "cc");
    mix(a), SUB(8, a);
    asm volatile("btq $0,%2\n\tsbbl %k0,%k0" : "=r"(a) : "0"(x), "r"(y >> 6) : "cc");
    mix(a), SUB(8, a);
    a = x;  // adc/sbb with an immediate
    asm volatile("btq $0,%2\n\tadcq $77,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y >> 8) : "cc");
    mix(a), mix(f & FL), SUB(8, f & FL);
    a = x;
    asm volatile("btq $0,%2\n\tsbbl $-3,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y >> 10) : "cc");
    mix(a), mix(f & FL), SUB(8, f & FL);
    asm volatile("btq $0,%2\n\tsbbq $0x12345,%0\n\tpushfq\n\tpopq %1" : "+m"(mq), "=r"(f) : "r"(y >> 11) : "cc");
    mix(mq), mix(f & FL), SUB(8, f & FL);
  }
  {  // shld/shrd (imm, cl; reg, memory) and bt/bts/btr/btc (reg, imm, memory imm)
    uint64_t a, c = y & 63;
    volatile uint64_t mq = x ^ 0x5555;
    a = x;
    asm volatile("shldq $13,%2,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y) : "cc");
    mix(a), mix(f & 0xc5), SUB(9, f & 0xc5);
    a = x;
    asm volatile("shrdq $1,%2,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y) : "cc");
    mix(a), mix(f & 0x8c5), SUB(9, f & 0x8c5);
    a = x;
    asm volatile("shldl $1,%k2,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y) : "cc");
    mix(a), mix(f & 0x8c5), SUB(9, f & 0x8c5);
    a = x;
    asm volatile("shrdl $7,%k2,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y) : "cc");
    mix(a), mix(f & 0xc5), SUB(9, f & 0xc5);
    a = x;
    asm volatile("shldq %%cl,%2,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y), "c"(c) : "cc");
    if (c) mix(a), mix(f & 0xc5), SUB(9, f & 0xc5);
    a = x;
    asm volatile("shrdq %%cl,%2,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y), "c"(c) : "cc");
    if (c) mix(a), mix(f & 0xc5), SUB(9, f & 0xc5);
    a = x;
    asm volatile("shldl %%cl,%k2,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y), "c"(c) : "cc");
    if (c & 31) mix(a), mix(f & 0xc5), SUB(9, f & 0xc5);
    a = x;
    asm volatile("shrdl %%cl,%k2,%k0" : "+r"(a) : "r"(y), "c"(c) : "cc");
    mix(a), SUB(9, a);
    asm volatile("shldq $5,%1,%0" : "+m"(mq) : "r"(y) : "cc");
    mix(mq), SUB(9, mq);
    a = x;
    asm volatile("btq %2,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y) : "cc");
    mix(f & 1), SUB(9, f & 1);
    a = x;
    asm volatile("btsq %2,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y) : "cc");
    mix(a), mix(f & 1), SUB(9, f & 1);
    a = x;
    asm volatile("btrl %k2,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : "r"(y) : "cc");
    mix(a), mix(f & 1), SUB(9, f & 1);
    a = x;
    asm volatile("btcq $43,%0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : : "cc");
    mix(a), mix(f & 1), SUB(9, f & 1);
    a = x;
    asm volatile("btl $9,%k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : : "cc");
    mix(f & 1), SUB(9, f & 1);
    asm volatile("btsq $50,%0\n\tpushfq\n\tpopq %1" : "+m"(mq), "=r"(f) : : "cc");
    mix(mq), mix(f & 1), SUB(9, f & 1);
  }
  asm volatile("clc\n\tincq %0\n\tpushfq\n\tpopq %1" : "+r"(x), "=r"(f) : : "cc");
  mix(f & FL), SUB(8, x), SUB(8, f & FL);
  asm volatile("stc\n\tdecl %k0\n\tpushfq\n\tpopq %1" : "+r"(y), "=r"(f) : : "cc");
  mix(f & FL), SUB(9, y), SUB(9, f & FL);
  return r + x + y;
}
static double dv[64];
static float fv[64];
__attribute__((noinline)) static uint64_t fp(uint64_t x, uint64_t y) {
  int k;
  double a = (double)(int64_t)x / 1e9, b = (double)(int32_t)y, c = 0;
  float fa = (float)(int32_t)x, fb = (float)(int64_t)y * 1e-6f, fc = 0;
  uint64_t u;
  for (k = 0; k < 64; ++k) {
    dv[k] = a * k - b / (k + 1) + dv[(k * 7) & 63] * 0.5;
    fv[k] = fa / (k + 1) + fb * k - fv[(k * 5) & 63] * 0.5f;  // bounded: no inf-inf NaN
    c += -dv[k] + __builtin_fabs(dv[(k + 3) & 63]);
    fc += fv[k] * fb;
  }
  memcpy(&u, &c, 8), mix(u);
  { uint32_t w; memcpy(&w, &fc, 4); mix(w); }
  return (uint64_t)(int64_t)(c * 1e-3);
}
typedef uint64_t (*fn_t)(uint64_t, uint64_t);
__attribute__((noinline)) static uint64_t vla(uint64_t n) {  // leave
  volatile uint64_t a[(n & 15) + 1];
  a[0] = n, a[n & 15] = n * 3;
  return a[0] + a[n & 15];
}

// packed SSE2 math, (u)comisd/ss incl. NaN, sqrtsd, unpckhpd, cmov, setcc, cdq/cqo,
// not/neg, cl shifts
static __attribute__((aligned(16))) double pd[8];
static __attribute__((aligned(16))) float ps[8];
static uint64_t ms[11];  // per-section hashes of more(), xor-accumulated
#define PART(k) (ms[k] ^= h, h = 1)
__attribute__((noinline)) static void more(uint64_t x, uint64_t y) {
  uint64_t f, a, b;
  double d1, d2;
  float f1, f2;
  int k;
  d1 = (double)(int64_t)x * 1e-12, d2 = (x & 15) == 3 ? __builtin_nan("") : (double)(int32_t)y;
  f1 = (float)d1, f2 = (float)d2;
  for (k = 0; k < 8; ++k) pd[k] = d1 + k, ps[k] = f2 - k;
  asm volatile("movapd %2,%%xmm0\n\tmulpd %3,%%xmm0\n\taddpd %%xmm0,%%xmm0\n\t"
               "subpd %3,%%xmm0\n\tdivpd %2,%%xmm0\n\tmovapd %%xmm0,%0\n\t"
               "unpckhpd %3,%%xmm0\n\tmovapd %%xmm0,%1"
               : "=m"(pd[4]), "=m"(pd[6]) : "m"(pd[0]), "m"(pd[2]) : "xmm0");
  asm volatile("movaps %1,%%xmm1\n\tmulps %1,%%xmm1\n\taddps %1,%%xmm1\n\t"
               "subps %1,%%xmm1\n\tdivps %1,%%xmm1\n\tmovaps %%xmm1,%0"
               : "=m"(ps[4]) : "m"(ps[0]) : "xmm1");
  for (k = 0; k < 8; ++k) {  // NaN sign/payload differ under wasm: count NaN as one value
    if (pd[k] != pd[k]) mix(1); else memcpy(&a, &pd[k], 8), mix(a);
    if (ps[k] != ps[k]) mix(2); else memcpy(&a, &ps[k], 4), mix(a & 0xffffffff);
  }
  PART(0);
  asm volatile("sqrtsd %1,%%xmm2\n\tmovq %%xmm2,%0" : "=r"(a) : "x"(d1 < 0 ? -d1 : d1) : "xmm2");
  mix(a);
  PART(1);
  asm volatile("ucomisd %2,%1\n\tpushfq\n\tpopq %0" : "=r"(f) : "x"(d1), "x"(d2) : "cc");
  mix(f & FL);
  PART(2);
  asm volatile("comisd %2,%1\n\tpushfq\n\tpopq %0" : "=r"(f) : "x"(d2), "x"(d1) : "cc");
  mix(f & FL);
  PART(3);
  asm volatile("ucomiss %2,%1\n\tpushfq\n\tpopq %0" : "=r"(f) : "x"(f1), "x"(f2) : "cc");
  mix(f & FL);
  PART(4);
  a = x, b = y;
  asm volatile("cmpq %3,%2\n\tcmovlq %3,%0\n\tcmovbel %k2,%k1"
               : "+r"(a), "+r"(b) : "r"(x), "r"(y) : "cc");
  mix(a), mix(b);
  PART(5);
  asm volatile("cmpq %2,%1\n\tsetg %b0\n\tsetp %h0\n\tsetae %%dl\n\tmovzbl %%dl,%%edx\n\t"
               "addq %%rdx,%0" : "+Q"(a) : "r"(x), "r"(y) : "rdx", "cc");
  mix(a);
  PART(6);
  a = x;
  asm volatile("cqto\n\tmovq %%rdx,%0" : "+a"(a) : : "rdx");
  mix(a);
  PART(7);
  a = x;
  asm volatile("cltd\n\tmovq %%rdx,%0" : "+a"(a) : : "rdx");
  mix(a);
  PART(8);
  a = x, b = y;
  asm volatile("notq %0\n\tnegl %k1\n\tpushfq\n\tpopq %2" : "+r"(a), "+r"(b), "=r"(f) : : "cc");
  mix(a), mix(b), mix(f & FL);
  PART(9);
  a = x, b = y;
  asm volatile("sarq %%cl,%0\n\tshrl %%cl,%k1" : "+r"(a), "+r"(b) : "c"(y) : "cc");
  mix(a), mix(b);
  PART(10);
}

static uint64_t xs[8];  // per-section hashes of more2()
#define XPART(k) (xs[k] ^= h, h = 1)
static __attribute__((aligned(16))) uint64_t mv[72];
__attribute__((noinline)) static void more2(uint64_t x, uint64_t y) {
  uint64_t a, d, f, q;
  uint8_t bm = (uint8_t)x;
  double d1, d2, r1;
  float f1, f2, r2;
  int k;
  // 0: div/idiv, 32/64, register and memory divisors (no divide errors)
  q = y | 1;
  a = x, d = (x >> 7) % q;
  asm volatile("divq %2" : "+a"(a), "+d"(d) : "r"(q) : "cc");
  mix(a), mix(d);
  a = x, d = 0;
  asm volatile("divq %2" : "+a"(a), "+d"(d) : "m"(q) : "cc");
  mix(a), mix(d);
  q = (y & 4) ? y | 1 : -(y | 1);
  if (q == (uint64_t)-1 && x == 1ull << 63) q = 3;
  a = x, d = (uint64_t)((int64_t)x >> 63);
  asm volatile("idivq %2" : "+a"(a), "+d"(d) : "r"(q) : "cc");
  mix(a), mix(d);
  q = (uint32_t)y | 1;
  a = x, d = ((x >> 32) % q) | 0xdead00000000ull;  // upper halves are ignored
  asm volatile("divl %k2" : "+a"(a), "+d"(d) : "r"(q) : "cc");
  mix(a), mix(d);
  q = (uint32_t)((y & 8) ? (uint32_t)y | 1 : -((uint32_t)y | 1));
  if ((uint32_t)q == 0xffffffffu && (uint32_t)x == 0x80000000u) q = 5;
  a = x, d = (int32_t)x < 0 ? 0xffffffffull : 0;
  asm volatile("idivl %k2" : "+a"(a), "+d"(d) : "r"(q) : "cc");
  mix(a), mix(d);
  XPART(0);
  // 1: mul/imul one-operand, flags CF/OF read back
  a = x;
  asm volatile("mulq %3\n\tpushfq\n\tpopq %2" : "+a"(a), "=d"(d), "=r"(f) : "r"(y) : "cc");
  mix(a), mix(d), mix(f & 0x801);
  a = x;
  asm volatile("imulq %3\n\tpushfq\n\tpopq %2" : "+a"(a), "=d"(d), "=r"(f) : "r"(y) : "cc");
  mix(a), mix(d), mix(f & 0x801);
  a = x;
  asm volatile("mull %k3\n\tpushfq\n\tpopq %2" : "+a"(a), "=d"(d), "=r"(f) : "r"(y) : "cc");
  mix(a), mix(d), mix(f & 0x801);
  a = x;
  asm volatile("imull %k3\n\tpushfq\n\tpopq %2" : "+a"(a), "=d"(d), "=r"(f) : "r"(y) : "cc");
  mix(a), mix(d), mix(f & 0x801);
  a = y;
  asm volatile("mulq %2" : "+a"(a), "=d"(d) : "m"(x) : "cc");
  mix(a), mix(d);
  XPART(1);
  // 2: inc/dec with flags read (CF kept), 64/32/8-bit, register and memory
  a = x;
  asm volatile("stc\n\tincq %0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : : "cc");
  mix(a), mix(f & FL);
  a = y;
  asm volatile("clc\n\tdecl %k0\n\tpushfq\n\tpopq %1" : "+r"(a), "=r"(f) : : "cc");
  mix(a), mix(f & FL);
  asm volatile("stc\n\tdecb %0\n\tpushfq\n\tpopq %1" : "+m"(bm), "=r"(f) : : "cc");
  mix(bm), mix(f & FL);
  a = x;
  asm volatile("clc\n\tincb %b0\n\tpushfq\n\tpopq %1" : "+q"(a), "=r"(f) : : "cc");
  mix(a), mix(f & FL);
  mv[0] = y;
  asm volatile("stc\n\tincq %0\n\tpushfq\n\tpopq %1" : "+m"(mv[0]), "=r"(f) : : "cc");
  mix(mv[0]), mix(f & FL);
  XPART(2);
  // 3: small rep movs/stos, and single movs/stos
  for (k = 0; k < 32; ++k) mv[k] = x * (k + 1) ^ y;
  {
    uint64_t *D = mv + 32, *S = mv, c = x & 31;
    asm volatile("rep movsq" : "+D"(D), "+S"(S), "+c"(c) : : "memory");
    mix(D - mv), mix(S - mv), mix(c);
    D = mv + 40, c = y & 15;
    asm volatile("rep stosq" : "+D"(D), "+c"(c) : "a"(x) : "memory");
    mix(D - mv), mix(c);
    D = mv + 64, S = mv + 3;
    asm volatile("movsq\n\tmovsl\n\tstosl\n\tstosq" : "+D"(D), "+S"(S) : "a"(y) : "memory");
    mix((char *)D - (char *)mv), mix((char *)S - (char *)mv);
    D = mv + 50, S = mv + 5;
    asm volatile("movsb\n\tmovsb\n\tstosb\n\tmovsb" : "+D"(D), "+S"(S) : "a"(y) : "memory");
    mix((char *)D - (char *)mv), mix((char *)S - (char *)mv);
    D = mv + 2, c = (y >> 8) & 7;
    asm volatile("rep stosl" : "+D"(D), "+c"(c) : "a"(x) : "memory");
    for (k = 0; k < 72; ++k) mix(mv[k]);
  }
  XPART(3);
  // 4: minsd/maxsd/minss/maxss, minpd/maxps (both zeros and NaN pick the source)
  d1 = (x & 7) == 1 ? 0.0 : (double)(int64_t)x * 1e-9;
  d2 = (x & 7) == 1 ? -0.0 : (x & 15) == 6 ? __builtin_nan("") : (double)(int32_t)y;
  f1 = (float)d1, f2 = (float)d2;
  asm("maxsd %2,%0" : "=x"(r1) : "0"(d1), "x"(d2));
  memcpy(&a, &r1, 8), mix(a);
  asm("minsd %2,%0" : "=x"(r1) : "0"(d2), "x"(d1));
  memcpy(&a, &r1, 8), mix(a);
  asm("maxss %2,%0" : "=x"(r2) : "0"(f2), "x"(f1));
  a = 0, memcpy(&a, &r2, 4), mix(a);
  asm("minss %2,%0" : "=x"(r2) : "0"(f1), "x"(f2));
  a = 0, memcpy(&a, &r2, 4), mix(a);
  asm("maxsd %2,%0" : "=x"(r1) : "0"(d1), "m"(d2));
  memcpy(&a, &r1, 8), mix(a);
  for (k = 0; k < 4; ++k) pd[k] = k & 1 ? d1 : d2, pd[k + 4] = k & 2 ? d2 - k : d1;
  for (k = 0; k < 4; ++k) ps[k] = k & 1 ? f2 : f1, ps[k + 4] = f1 + k;
  asm volatile("movapd %1,%%xmm4\n\tminpd %2,%%xmm4\n\tmovapd %%xmm4,%0"
               : "=m"(pd[0]) : "m"(pd[0]), "m"(pd[4]) : "xmm4");
  asm volatile("movaps %1,%%xmm5\n\tmaxps %1,%%xmm5\n\tmaxps %2,%%xmm5\n\tmovaps %%xmm5,%0"
               : "=m"(ps[0]) : "m"(ps[0]), "m"(ps[4]) : "xmm5");
  for (k = 0; k < 4; ++k) {
    memcpy(&a, &pd[k], 8), mix(a);
    a = 0, memcpy(&a, &ps[k], 4), mix(a);
  }
  XPART(4);
  // 5: rol/ror imm and cl, 64/32
  a = x, d = y;
  asm volatile("rolq $13,%0\n\trorl $7,%k1" : "+r"(a), "+r"(d) : : "cc");
  mix(a), mix(d);
  a = x, d = y;
  asm volatile("rorq %%cl,%0\n\troll %%cl,%k1" : "+r"(a), "+r"(d) : "c"(x >> 3) : "cc");
  mix(a), mix(d);
  mv[1] = x;
  asm volatile("rolq $1,%0" : "+m"(mv[1]) : : "cc");
  mix(mv[1]);
  XPART(5);
  // 6: movdqu/movdqa
  for (k = 0; k < 8; ++k) mv[k] = x + k * y;
  // outputs are %0 %1, inputs %2 %3: unaligned mv+5 -> aligned mv[2], aligned mv[4] -> mv+37
  asm volatile("movdqu %2,%%xmm6\n\tmovdqa %%xmm6,%0\n\tmovdqa %3,%%xmm7\n\tmovdqu %%xmm7,%1"
               : "=m"(*(char(*)[16])&mv[2]), "=m"(*(char(*)[16])((char *)mv + 37))
               : "m"(*(char(*)[16])((char *)mv + 5)), "m"(*(char(*)[16])&mv[4])
               : "xmm6", "xmm7");
  for (k = 0; k < 8; ++k) mix(mv[k]);
  XPART(6);
  // 7: bswap 64/32
  a = x, d = y;
  asm volatile("bswapq %0\n\tbswapl %k1" : "+r"(a), "+r"(d));
  mix(a), mix(d);
  XPART(7);
}

// more3(): SSE2 integer ops (translated with wasm SIMD), bsf/bsr, 16-bit mov/test,
// 8-bit alu Eb,Gb / Gb,Eb
typedef long long v2 __attribute__((vector_size(16)));
static uint64_t ys[8];
#define YPART(k) (ys[k] ^= h, h = 1)
static __attribute__((aligned(16))) uint64_t vm[16];
static void mixv(v2 v) {
  mix((uint64_t)v[0]), mix((uint64_t)v[1]);
}
#define V2(a, b) ((v2){(long long)(a), (long long)(b)})
#define VOP(insn, a, b) ({ v2 _r = (a); asm(insn " %1,%0" : "+x"(_r) : "x"(b)); _r; })
#define VOPM(insn, a, m) ({ v2 _r = (a); asm(insn " %1,%0" : "+x"(_r) : "m"(m)); _r; })
#define VIMM(insn, imm, a) ({ v2 _r = (a); asm(insn " $" #imm ",%0" : "+x"(_r)); _r; })
#define VSHUF(insn, imm, a) ({ v2 _r; asm(insn " $" #imm ",%1,%0" : "=x"(_r) : "x"(a)); _r; })
__attribute__((noinline)) static void more3(uint64_t x, uint64_t y) {
  v2 a = V2(x, y), b = V2(y ^ (x << 8), x), c;
  uint64_t d, f, q;
  uint32_t w;
  uint16_t hw;
  uint8_t bm;
  int k;
  // byte patterns with some equal lanes
  if (y & 1) b = V2((x & 0xff00ff00ff00ff00ull) | (y & 0x00ff00ff00ff00ffull), y);
  vm[0] = (uint64_t)b[0], vm[1] = (uint64_t)b[1];
  // 0: pcmpeq/pcmpgt, pmovmskb, movmskps/pd
  c = VOP("pcmpeqb", a, b), mixv(c);
  asm("pmovmskb %1,%k0" : "=r"(d) : "x"(c)); mix(d);
  c = VOP("pcmpeqw", a, b), mixv(c);
  c = VOP("pcmpeqd", a, b), mixv(c);
  c = VOPM("pcmpeqb", a, vm[0]), mixv(c);
  asm("pmovmskb %1,%k0" : "=r"(d) : "x"(c)); mix(d);
  asm("pmovmskb %1,%q0" : "=r"(d) : "x"(a)); mix(d);
  c = VOP("pcmpgtb", a, b), mixv(c);
  c = VOP("pcmpgtw", a, b), mixv(c);
  c = VOP("pcmpgtd", a, b), mixv(c);
  asm("movmskps %1,%k0" : "=r"(d) : "x"(a)); mix(d);
  asm("movmskpd %1,%k0" : "=r"(d) : "x"(b)); mix(d);
  YPART(0);
  // 1: lane arithmetic
  mixv(VOP("pminub", a, b)), mixv(VOP("pmaxub", a, b));
  mixv(VOP("pminsw", a, b)), mixv(VOP("pmaxsw", a, b));
  mixv(VOP("paddb", a, b)), mixv(VOP("paddw", a, b));
  mixv(VOP("paddd", a, b)), mixv(VOP("paddq", a, b));
  mixv(VOP("psubb", a, b)), mixv(VOP("psubw", a, b));
  mixv(VOP("psubd", a, b)), mixv(VOP("psubq", a, b));
  mixv(VOP("paddusb", a, b)), mixv(VOP("paddusw", a, b));
  mixv(VOP("psubusb", a, b)), mixv(VOP("psubusw", a, b));
  mixv(VOP("paddsb", a, b)), mixv(VOP("paddsw", a, b));
  mixv(VOP("psubsb", a, b)), mixv(VOP("psubsw", a, b));
  mixv(VOP("pavgb", a, b)), mixv(VOP("pavgw", a, b));
  mixv(VOP("pmullw", a, b));
  mixv(VOPM("pminub", a, vm[0])), mixv(VOPM("paddq", a, vm[0]));
  YPART(1);
  // 2: unpack and shuffle
  mixv(VOP("punpcklbw", a, b)), mixv(VOP("punpcklwd", a, b));
  mixv(VOP("punpckldq", a, b)), mixv(VOP("punpcklqdq", a, b));
  mixv(VOP("punpckhbw", a, b)), mixv(VOP("punpckhwd", a, b));
  mixv(VOP("punpckhdq", a, b)), mixv(VOP("punpckhqdq", a, b));
  mixv(VOPM("punpcklbw", a, vm[0]));
  mixv(VSHUF("pshufd", 0x1b, a)), mixv(VSHUF("pshufd", 0xe4, b));
  mixv(VSHUF("pshufd", 0x4e, a)), mixv(VSHUF("pshufd", 0x00, b));
  mixv(VSHUF("pshuflw", 0x1b, a)), mixv(VSHUF("pshufhw", 0xb1, b));
  YPART(2);
  // 3: immediate shifts
  mixv(VIMM("psrldq", 3, a)), mixv(VIMM("pslldq", 5, a)), mixv(VIMM("psrldq", 8, b));
  mixv(VIMM("pslldq", 15, b)), mixv(VIMM("psrldq", 1, b));
  mixv(VIMM("psrlq", 7, a)), mixv(VIMM("psllq", 33, a)), mixv(VIMM("psrlq", 63, b));
  mixv(VIMM("psrld", 5, a)), mixv(VIMM("pslld", 31, a)), mixv(VIMM("psrad", 9, b));
  mixv(VIMM("psrlw", 3, a)), mixv(VIMM("psllw", 15, a)), mixv(VIMM("psraw", 4, b));
  YPART(3);
  // 4: half moves
  c = a;
  asm("movhps %1,%0" : "+x"(c) : "m"(vm[0])); mixv(c);
  c = a;
  asm("movlps %1,%0" : "+x"(c) : "m"(vm[1])); mixv(c);
  c = a;
  asm("movhpd %1,%0" : "+x"(c) : "m"(vm[1])); mixv(c);
  c = a;
  asm("movlpd %1,%0" : "+x"(c) : "m"(vm[0])); mixv(c);
  c = a;
  asm("movhlps %1,%0" : "+x"(c) : "x"(b)); mixv(c);
  c = a;
  asm("movlhps %1,%0" : "+x"(c) : "x"(b)); mixv(c);
  asm("movhps %1,%0" : "=m"(vm[4]) : "x"(b)); mix(vm[4]);
  asm("movlps %1,%0" : "=m"(vm[5]) : "x"(a)); mix(vm[5]);
  YPART(4);
  // 5: bsf/bsr (zero source: only ZF; the destination is undefined then)
  q = x | (y & 1 ? 0 : 1ull << (y & 63));
  if (q) {
    asm("bsfq %2,%0\n\tpushfq\n\tpopq %1" : "=r"(d), "=r"(f) : "r"(q) : "cc");
    mix(d), mix(f & 0x40);
    asm("bsrq %2,%0\n\tpushfq\n\tpopq %1" : "=r"(d), "=r"(f) : "r"(q) : "cc");
    mix(d), mix(f & 0x40);
  }
  w = (uint32_t)(y >> 7);
  if (w) {
    asm("bsfl %2,%k0\n\tpushfq\n\tpopq %1" : "=r"(d), "=r"(f) : "r"(w) : "cc");
    mix(d), mix(f & 0x40);
    asm("bsrl %2,%k0\n\tpushfq\n\tpopq %1" : "=r"(d), "=r"(f) : "r"(w) : "cc");
    mix(d), mix(f & 0x40);
  }
  d = 77, q = 0;
  asm("bsfq %2,%0\n\tpushfq\n\tpopq %1" : "+r"(d), "=r"(f) : "r"(q) : "cc");
  mix(f & 0x40);
  vm[6] = x;
  asm("bsfq %2,%0\n\tpushfq\n\tpopq %1" : "=r"(d), "=r"(f) : "m"(vm[6]) : "cc");
  if (x) mix(d);
  mix(f & 0x40);
  YPART(5);
  // 6: 16-bit mov/test, 8-bit alu Eb,Gb and Gb,Eb with flags
  d = x;
  asm("movw %w1,%w0" : "+r"(d) : "r"(y)); mix(d);
  hw = 0;
  asm("movw %w1,%0" : "=m"(hw) : "r"(x)); mix(hw);
  d = y;
  asm("movw %1,%w0" : "+r"(d) : "m"(hw)); mix(d);
  asm("testw %w2,%w1\n\tpushfq\n\tpopq %0" : "=r"(f) : "r"(x), "r"(y) : "cc"); mix(f & FL);
  asm("testw %w2,%1\n\tpushfq\n\tpopq %0" : "=r"(f) : "m"(hw), "r"(y) : "cc"); mix(f & FL);
#define B8(insn)                                                                     \
  d = x;                                                                             \
  asm(insn " %b2,%b0\n\tpushfq\n\tpopq %1" : "+q"(d), "=r"(f) : "q"(y) : "cc");     \
  mix(d), mix(f & FL);                                                               \
  bm = (uint8_t)y;                                                                   \
  asm(insn " %b2,%0\n\tpushfq\n\tpopq %1" : "+m"(bm), "=r"(f) : "q"(x) : "cc");     \
  mix(bm), mix(f & FL);                                                              \
  d = y;                                                                             \
  asm(insn " %2,%b0\n\tpushfq\n\tpopq %1" : "+q"(d), "=r"(f) : "m"(bm) : "cc");     \
  mix(d), mix(f & FL);
  B8("addb") B8("orb") B8("andb") B8("subb") B8("xorb") B8("cmpb")
  for (k = 0; k < 4; ++k) mix(vm[k]);
  YPART(6);
}

__attribute__((noinline)) static uint64_t fib(uint64_t n) {  // call/ret/push/pop
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}

int main(void) {
  int i;
  setvbuf(stdout, NULL, _IOLBF, 0);  // a crash keeps every line printed so far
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
  {
    static volatile fn_t tab[2] = {ints, fp};  // indirect calls through memory
    for (i = 0; i < 20000; ++i) {
      uint64_t x = pick(), y = pick();
#define CALLB(op) b8_##op(x, y);
      uint64_t c[4], s0 = h;  // per-part hashes locate a difference
      h = 1, ALL(CALLB) c[0] = h;
      h = 1, mix(tab[0](x, y)), c[1] = h;
      h = 1, mix(tab[1](x, y)), c[2] = h;
      h = 1, mix(vla(x)), c[3] = h;
      h = s0, mix(c[0]), mix(c[1]), mix(c[2]), mix(c[3]);
      if (i < 48 || !(i % 5000))
        printf("mix %d b8 %016llx ints %016llx fp %016llx vla %016llx\n", i,
               (unsigned long long)c[0], (unsigned long long)c[1],
               (unsigned long long)c[2], (unsigned long long)c[3]);
      if (i < 48) {
        int q;
        printf("sub %d", i);
        for (q = 0; q < 10; ++q) printf(" %d:%016llx", q, (unsigned long long)sub[q]);
        printf("\n");
      }
    }
  }
  for (i = 0; i < 20000; ++i) {
    uint64_t s0 = h;
    h = 1, more(pick(), pick());
    if (i < 16 || !(i % 5000)) printf("more %d %016llx\n", i, (unsigned long long)h);
    if (i < 16) {
      int q;
      printf("msub %d", i);
      for (q = 0; q < 11; ++q) printf(" %d:%016llx", q, (unsigned long long)ms[q]);
      printf("\n");
    }
    h ^= s0;
  }
  for (i = 0; i < 20000; ++i) {
    uint64_t s0 = h;
    h = 1, more2(pick(), pick());
    if (i < 16 || !(i % 5000)) printf("more2 %d %016llx\n", i, (unsigned long long)h);
    if (i < 16) {
      int q;
      printf("xsub %d", i);
      for (q = 0; q < 8; ++q) printf(" %d:%016llx", q, (unsigned long long)xs[q]);
      printf("\n");
    }
    h ^= s0;
  }
  for (i = 0; i < 20000; ++i) {
    uint64_t s0 = h;
    h = 1, more3(pick(), pick());
    if (i < 16 || !(i % 5000)) printf("more3 %d %016llx\n", i, (unsigned long long)h);
    if (i < 16) {
      int q;
      printf("ysub %d", i);
      for (q = 0; q < 7; ++q) printf(" %d:%016llx", q, (unsigned long long)ys[q]);
      printf("\n");
    }
    h ^= s0;
  }
  printf("fib %llu\n", (unsigned long long)fib(24));
  printf("alu end %016llx\n", (unsigned long long)h);
  return 0;
}
