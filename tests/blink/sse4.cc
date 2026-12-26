// SSE4.1 / SSE4.2 probe: every instruction, every immediate of the string compares, on 3000
// inputs each (random, small alphabets, NaN/inf/-0/denormals). Prints one hash per
// instruction+immediate; a line that differs between a real CPU and Blink is an emulation bug.
// Enough rounds per loop that Blink's translator takes over. Results with flags hash those too.
#include <smmintrin.h>
#include <nmmintrin.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <utility>

enum { N = 3000 };
static __m128i A[N], B[N], M[N], FA[N], FB[N], DA[N], DB[N];
static uint64_t seed = 88172645463325252ull;
static uint64_t rnd() { seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17; return seed; }

struct Hash {
  uint64_t h = 1469598103934665603ull;
  void u(uint64_t v) { h = (h ^ v) * 1099511628211ull; h ^= h >> 29; }
  void v(__m128i x) { uint64_t b[2]; memcpy(b, &x, 16); u(b[0]); u(b[1]); }
};
static void line(const char *n, int imm, Hash &h) { printf("%s %d %016llx\n", n, imm, (unsigned long long)h.h); }
static const uint64_t FL = 0x8d5;  // CF PF AF ZF SF OF

static uint32_t fbits() {
  static const uint32_t S[] = {0, 0x80000000, 0x7f800000, 0xff800000, 0x7fc00000, 0x7fa00001, 1, 0x3f000000,
                               0xbf000000, 0x3fc00000, 0x40200000, 0xc0200000, 0x4b000001, 0x7f7fffff};
  uint64_t r = rnd();
  if (r % 3 == 0) return S[(r >> 8) % 14];
  float f = (float)((int64_t)(r >> 8) % 100000) / 64.0f * (r & 64 ? 1 : -1);
  uint32_t b; memcpy(&b, &f, 4); return b;
}
static uint64_t dbits() {
  static const uint64_t S[] = {0, 1ull << 63, 0x7ffull << 52, 0xfffull << 52, 0x7ff8ull << 48, (0x7ffull << 52) + 5, 1,
                               0x3fe0ull << 48, 0xbfe0ull << 48, 0x3ff8ull << 48, 0x4004ull << 48, 0xc004ull << 48};
  uint64_t r = rnd();
  if (r % 3 == 0) return S[(r >> 8) % 12];
  double f = (double)((int64_t)(r >> 8) % 100000000) / 64.0 * (r & 64 ? 1 : -1);
  uint64_t b; memcpy(&b, &f, 8); return b;
}
static void fill() {
  for (int i = 0; i < N; i++) {
    uint8_t a[16], b[16], c[16]; uint32_t fa[4], fb[4]; uint64_t da[2], db[2];
    int k = i % 4;   // 0: random; else small alphabets, with zeros, so strings match and end
    for (int j = 0; j < 16; j++) {
      a[j] = k ? "abcd\0\x80\xff" "e"[rnd() >> 9 & (k == 1 ? 3 : 7)] : rnd() >> 11;
      b[j] = k ? "abcd\0\x80\xff" "e"[rnd() >> 9 & (k == 1 ? 3 : 7)] : rnd() >> 11;
      c[j] = rnd() >> 13;
    }
    if (k == 2) for (int j = 1; j < 16; j += 2) a[j] = b[j] = 0;   // 16-bit strings
    if (i % 7 == 0) memcpy(b, a, 16);
    for (int j = 0; j < 4; j++) fa[j] = fbits(), fb[j] = fbits();
    for (int j = 0; j < 2; j++) da[j] = dbits(), db[j] = dbits();
    memcpy(&A[i], a, 16); memcpy(&B[i], b, 16); memcpy(&M[i], c, 16);
    memcpy(&FA[i], fa, 16); memcpy(&FB[i], fb, 16); memcpy(&DA[i], da, 16); memcpy(&DB[i], db, 16);
  }
}

#define OP2(name, X, Y) do { Hash h; for (int i = 0; i < N; i++) { __m128i x = X[i]; \
  asm(name " %1,%0" : "+x"(x) : "x"(Y[i])); h.v(x); x = X[i]; asm(name " %1,%0" : "+x"(x) : "m"(Y[i])); h.v(x); } line(name, 0, h); } while (0)
#define BLENDV(name, X, Y) do { Hash h; for (int i = 0; i < N; i++) { __m128i x = X[i]; \
  asm(name " %%xmm0,%1,%0" : "+x"(x) : "x"(Y[i]), "Yz"(M[i])); h.v(x); } line(name, 0, h); } while (0)
#define OPI(name, X, Y, I) do { Hash h; for (int i = 0; i < N; i++) { __m128i x = X[i]; \
  asm(name " %2,%1,%0" : "+x"(x) : "x"(Y[i]), "i"(I)); h.v(x); x = X[i]; asm(name " %2,%1,%0" : "+x"(x) : "m"(Y[i]), "i"(I)); h.v(x); } line(name, I, h); } while (0)

// dpps/dppd add in an order, and pick among several NaNs, that differ from one CPU model to the
// next (GitHub's runners have both kinds): any NaN counts as the same one.
static __m128i nan4(__m128i x) { uint32_t w[4]; memcpy(w, &x, 16); for (auto &v : w) if ((v & 0x7fffffff) > 0x7f800000) v = 0x7fc00000; memcpy(&x, w, 16); return x; }
static __m128i nan2(__m128i x) { uint64_t w[2]; memcpy(w, &x, 16); for (auto &v : w) if ((v & ~(1ull << 63)) > 0x7ffull << 52) v = 0x7ff8ull << 48; memcpy(&x, w, 16); return x; }
#define OPN(name, X, Y, I, F) do { Hash h; for (int i = 0; i < N; i++) { __m128i x = X[i]; \
  asm(name " %2,%1,%0" : "+x"(x) : "x"(Y[i]), "i"(I)); h.v(F(x)); x = X[i]; asm(name " %2,%1,%0" : "+x"(x) : "m"(Y[i]), "i"(I)); h.v(F(x)); } line(name, I, h); } while (0)

template <int I> static void round_() {
  OPI("roundps", FA, FB, I); OPI("roundpd", DA, DB, I); OPI("roundss", FA, FB, I); OPI("roundsd", DA, DB, I);
}
template <int I> static void imm256() {
  OPN("dpps", FA, FB, I, nan4); OPI("insertps", A, B, I); OPI("pblendw", A, B, I);
}
template <int I> static void imm16() {
  OPI("blendps", A, B, I); 
  Hash h;
  for (int i = 0; i < N; i++) {
    uint64_t r = -1; uint8_t m1 = 0; uint16_t m2 = 0; uint32_t m4 = 0;
    asm("pextrb %2,%1,%k0" : "+r"(r) : "x"(A[i]), "i"(I)); h.u(r);
    r = -1; asm(".byte 0x66,0x0f,0x3a,0x15,0xc0,%c2" : "+a"(r) : "Yz"(A[i]), "i"(I)); h.u(r);
    r = -1; asm("pextrd %2,%1,%k0" : "+r"(r) : "x"(A[i]), "i"(I)); h.u(r);
    r = -1; asm("extractps %2,%1,%k0" : "+r"(r) : "x"(A[i]), "i"(I)); h.u(r);
    asm("pextrb %2,%1,%0" : "=m"(m1) : "x"(A[i]), "i"(I)); h.u(m1);
    asm("pextrw %2,%1,%0" : "=m"(m2) : "x"(A[i]), "i"(I)); h.u(m2);
    asm("extractps %2,%1,%0" : "=m"(m4) : "x"(A[i]), "i"(I)); h.u(m4);
    __m128i x = A[i];
    asm("pinsrb %2,%k1,%0" : "+x"(x) : "r"(rnd()), "i"(I)); h.v(x);
    asm("pinsrb %2,%1,%0" : "+x"(x) : "m"(*(uint8_t *)&B[i]), "i"(I)); h.v(x);
    asm("pinsrd %2,%k1,%0" : "+x"(x) : "r"(rnd()), "i"(I)); h.v(x);
    asm("pinsrd %2,%1,%0" : "+x"(x) : "m"(*(uint32_t *)&B[i]), "i"(I)); h.v(x);
  }
  line("pextr/pinsr", I, h);
}
template <int I> static void imm8() { OPI("mpsadbw", A, B, I); }
template <int I> static void imm4() { OPI("blendpd", A, B, I); }
template <int I> static void dppd() { OPN("dppd", DA, DB, I * 17, nan2); OPN("dppd", DA, DB, 0x30 | I, nan2); OPN("dppd", DA, DB, I << 4 | 3, nan2); }
template <int I> static void imm2() {
  Hash h;
  for (int i = 0; i < N; i++) {
    uint64_t r = 0, m = 0; __m128i x = A[i];
    asm("pextrq %2,%1,%0" : "=r"(r) : "x"(x), "i"(I)); h.u(r);
    asm("pextrq %2,%1,%0" : "=m"(m) : "x"(x), "i"(I)); h.u(m);
    asm("pinsrq %2,%1,%0" : "+x"(x) : "r"(rnd()), "i"(I)); h.v(x);
    asm("pinsrq %2,%1,%0" : "+x"(x) : "m"(*(uint64_t *)&B[i]), "i"(I)); h.v(x);
  }
  line("pextrq/pinsrq", I, h);
}
template <int I> static void str() {
  Hash ii, im, ei, em, eq;
  for (int i = 0; i < N; i++) {
    uint64_t c = -1, f = 0; __m128i r;
    int64_t la = (int64_t)(rnd() % 41) - 20, lb = (int64_t)(rnd() % 41) - 20;
    asm("pcmpistri %4,%3,%2; pushfq; popq %1" : "=c"(c), "=r"(f) : "x"(A[i]), "x"(B[i]), "i"(I) : "cc"); ii.u(c); ii.u(f & FL);
    asm("pcmpistrm %4,%3,%2; pushfq; popq %1" : "=Yz"(r), "=r"(f) : "x"(A[i]), "x"(B[i]), "i"(I) : "cc"); im.v(r); im.u(f & FL);
    asm("pcmpestri %4,%3,%2; pushfq; popq %1" : "=c"(c), "=r"(f) : "x"(A[i]), "x"(B[i]), "i"(I), "a"(la), "d"(lb) : "cc"); ei.u(c); ei.u(f & FL);
    asm("pcmpestrm %4,%3,%2; pushfq; popq %1" : "=Yz"(r), "=r"(f) : "x"(A[i]), "x"(B[i]), "i"(I), "a"(la), "d"(lb) : "cc"); em.v(r); em.u(f & FL);
    if (i & 1) la += 1ll << 32;   // only the 64-bit form sees the high half
    asm("pcmpestriq %4,%3,%2; pushfq; popq %1" : "=c"(c), "=r"(f) : "x"(A[i]), "x"(B[i]), "i"(I), "a"(la), "d"(lb) : "cc"); eq.u(c); eq.u(f & FL);
  }
  line("pcmpistri", I, ii); line("pcmpistrm", I, im); line("pcmpestri", I, ei); line("pcmpestrm", I, em); line("pcmpestriq", I, eq);
}
#define ALL(fn, n) [&]<int... Is>(std::integer_sequence<int, Is...>) { (fn<Is>(), ...); }(std::make_integer_sequence<int, n>{})

static void crc() {
  Hash h; uint64_t c = ~0ull;
  for (int i = 0; i < N; i++) {
    uint64_t r = rnd();
    asm("crc32b %b1,%k0" : "+r"(c) : "q"(r)); h.u(c); asm("crc32w %w1,%k0" : "+r"(c) : "r"(r)); h.u(c);
    asm("crc32l %k1,%k0" : "+r"(c) : "r"(r)); h.u(c); asm("crc32q %1,%0" : "+r"(c) : "r"(r)); h.u(c);
    asm("crc32w %1,%k0" : "+r"(c) : "m"(*(uint16_t *)&A[i])); h.u(c);
    asm("popcntq %1,%0" : "=r"(r) : "r"(r) : "cc"); h.u(r);
  }
  line("crc32/popcnt", 0, h);
}
static void ptest() {
  Hash h; __m128i z = _mm_setzero_si128();
  for (int i = 0; i < N; i++) {
    uint64_t f; __m128i y = i % 5 == 0 ? z : i % 5 == 1 ? _mm_andnot_si128(A[i], B[i]) : i % 5 == 2 ? _mm_and_si128(A[i], B[i]) : B[i];
    asm("ptest %2,%1; pushfq; popq %0" : "=r"(f) : "x"(A[i]), "x"(y) : "cc"); h.u(f & FL);
  }
  line("ptest", 0, h);
}
// memory operands narrower than 16 bytes, up against an unmapped page
static void edge() {
  uint8_t *p = (uint8_t *)mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0) + 4096;
  mprotect(p, 4096, PROT_NONE);
  Hash h;
  for (int i = 0; i < N; i++) {
    __m128i x = A[i]; memcpy(p - 16, &B[i], 16);
#define E(name, n) asm(name " %1,%0" : "+x"(x) : "m"(*(p - n))); h.v(x)
    E("pmovsxbw", 8); E("pmovsxbd", 4); E("pmovsxbq", 2); E("pmovsxwd", 8); E("pmovsxwq", 4); E("pmovsxdq", 8);
    E("pmovzxbw", 8); E("pmovzxbd", 4); E("pmovzxbq", 2); E("pmovzxwd", 8); E("pmovzxwq", 4); E("pmovzxdq", 8);
    E("roundss $1,", 4); E("roundsd $2,", 8); E("insertps $0x10,", 4); E("pinsrb $3,", 1); E("pinsrd $2,", 4); E("pinsrq $1,", 8);
    asm("pextrb $5,%1,%0" : "=m"(*(p - 1)) : "x"(x)); h.u(p[-1]); asm("pextrq $1,%1,%0" : "=m"(*(uint64_t *)(p - 8)) : "x"(x)); h.u(p[-3]);
  }
  line("edge", 0, h);
}

int main() {
  fill();
  BLENDV("pblendvb", A, B); BLENDV("blendvps", A, B); BLENDV("blendvpd", A, B);
  OP2("pmovsxbw", A, B); OP2("pmovsxbd", A, B); OP2("pmovsxbq", A, B); OP2("pmovsxwd", A, B); OP2("pmovsxwq", A, B); OP2("pmovsxdq", A, B);
  OP2("pmovzxbw", A, B); OP2("pmovzxbd", A, B); OP2("pmovzxbq", A, B); OP2("pmovzxwd", A, B); OP2("pmovzxwq", A, B); OP2("pmovzxdq", A, B);
  OP2("pmuldq", A, B); OP2("pcmpeqq", A, B); OP2("packusdw", A, B); OP2("pcmpgtq", A, B); OP2("pmulld", A, B); OP2("phminposuw", A, B);
  OP2("pminsb", A, B); OP2("pminsd", A, B); OP2("pminuw", A, B); OP2("pminud", A, B);
  OP2("pmaxsb", A, B); OP2("pmaxsd", A, B); OP2("pmaxuw", A, B); OP2("pmaxud", A, B);
  ptest(); crc(); edge();
  for (int rc = 0; rc < 4; rc++) { _mm_setcsr((_mm_getcsr() & ~0x6000) | rc << 13); printf("rc%d\n", rc); ALL(round_, 16); OPN("dpps", FA, FB, 0xf1, nan4); }
  _mm_setcsr(_mm_getcsr() & ~0x6000);
  ALL(imm256, 256); ALL(imm16, 16); ALL(imm8, 8); ALL(imm4, 4); ALL(dppd, 4); ALL(imm2, 2); ALL(str, 128);
  return 0;
}
