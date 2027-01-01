// AVX, AVX2, FMA, F16C, BMI1, BMI2, LZCNT and MOVBE probe: every instruction on 1500 inputs
// (random, NaN/inf/-0/denormals), 128 and 256 bits wide, from a register and from memory that is
// not aligned. Prints one hash of the whole 256-bit results per instruction, so a wrong upper half
// shows too. A line that differs between a real CPU and Blink is an emulation bug.
// Not compared: vrsqrt and vrcp (approximations, different on each CPU model). Which NaN comes out
// of plain arithmetic isn't compared either.
#include <immintrin.h>
#include <setjmp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <ucontext.h>
#include <utility>

enum { N = 1500 };
typedef __m256i V;
static V A[N], B[N], C[N], FA[N], FB[N], FC[N], DA[N], DB[N], DC[N], IX[N], SH[N];
static uint8_t raw[N * 32 + 64];
static uint64_t seed = 88172645463325252ull;
static uint64_t rnd() { seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17; return seed; }
struct Hash {
  uint64_t h = 1469598103934665603ull;
  void u(uint64_t v) { h = (h ^ v) * 1099511628211ull; h ^= h >> 29; }
  void v(V x) { uint64_t b[4]; memcpy(b, &x, 32); for (auto q : b) u(q); }
};
static void line(const char *n, int imm, Hash &h) { printf("%s %d %016llx\n", n, imm, (unsigned long long)h.h); }

static uint32_t fbits() {
  static const uint32_t S[] = {0, 0x80000000, 0x7f800000, 0xff800000, 0x7fc00000, 0x7fa00001, 1, 0x3f000000,
                               0xbf000000, 0x3fc00000, 0x40200000, 0xc0200000, 0x4b000001, 0x7f7fffff, 0x33800001, 0x38800000};
  uint64_t r = rnd();
  if (r % 4 == 0) return S[(r >> 8) % 16];
  if (r % 4 == 1) { uint32_t x = rnd() >> 7; return x; }
  float f = (float)((int64_t)(r >> 8) % 100000) / 64.0f; uint32_t b; memcpy(&b, &f, 4); return b;
}
static uint64_t dbits() {
  static const uint64_t S[] = {0, 1ull << 63, 0x7ffull << 52, 0xfffull << 52, 0x7ff8ull << 48, (0x7ffull << 52) + 5, 1,
                               0x3fe0ull << 48, 0xbfe0ull << 48, 0x3ff8ull << 48, 0x4004ull << 48, 0xc004ull << 48};
  uint64_t r = rnd();
  if (r % 4 == 0) return S[(r >> 8) % 12];
  if (r % 4 == 1) return rnd();
  double f = (double)((int64_t)(r >> 8) % 100000000) / 64.0; uint64_t b; memcpy(&b, &f, 8); return b;
}
static void fill() {
  auto rv = [](V *p) { uint64_t q[4] = {rnd(), rnd(), rnd(), rnd()}; memcpy(p, q, 32); };
  auto fv = [](V *p) { uint32_t q[8]; for (auto &x : q) x = fbits(); memcpy(p, q, 32); };
  auto dv = [](V *p) { uint64_t q[4]; for (auto &x : q) x = dbits(); memcpy(p, q, 32); };
  for (int i = 0; i < N; i++) {
    rv(A + i); rv(B + i); rv(C + i); fv(FA + i); fv(FB + i); fv(FC + i); dv(DA + i); dv(DB + i); dv(DC + i);
    if (i % 5 == 0) B[i] = A[i];
    if (i % 5 == 1) { uint8_t b[32]; memcpy(b, A + i, 32); for (int j = 0; j < 32; j += 3) b[j] ^= rnd(); memcpy(B + i, b, 32); }
    uint32_t s[8]; for (auto &x : s) x = rnd() >> 9 & (i & 1 ? 63 : 35); memcpy(SH + i, s, 32);
  }
}
static V nan4(V x) { uint32_t w[8]; memcpy(w, &x, 32); for (auto &v : w) if ((v & 0x7fffffff) > 0x7f800000) v = 0x7fc00000; memcpy(&x, w, 32); return x; }
static V nan2(V x) { uint64_t w[4]; memcpy(w, &x, 32); for (auto &v : w) if ((v & ~(1ull << 63)) > 0x7ffull << 52) v = 0x7ff8ull << 48; memcpy(&x, w, 32); return x; }
static V same(V x) { return x; }
struct __attribute__((packed)) U { V v; };
static V *un(const V &x) { V *p = (V *)(raw + 1 + (rnd() & 31)); memcpy(p, &x, 32); return p; }  // unaligned copy
#define MEM(T, p) (*(T *)(p))

// three operands
#define T3W(name, W, T, X, Y, F, I) do { Hash h; for (int i = 0; i < N; i++) { V r = C[i], x = X[i], y = Y[i]; \
  asm(name I " %" W "3,%" W "2,%" W "0" : "=x"(r) : "0"(r), "x"(x), "x"(y)); h.v(F(r)); \
  T *p = (T *)un(y); asm(name I " %3,%" W "2,%" W "0" : "=x"(r) : "0"(r), "x"(x), "m"(*p)); h.v(F(r)); } line(name I " " #T, 0, h); } while (0)
struct __attribute__((packed)) M32 { char c[32]; }; struct __attribute__((packed)) M16 { char c[16]; };
struct __attribute__((packed)) M8 { char c[8]; }; struct __attribute__((packed)) M4 { char c[4]; };
struct __attribute__((packed)) M2 { char c[2]; }; struct __attribute__((packed)) M1 { char c[1]; };
#define T3(name, X, Y, F) do { T3W(name, "x", M16, X, Y, F, ""); T3W(name, "t", M32, X, Y, F, ""); } while (0)
#define S3(name, T, X, Y, F) T3W(name, "x", T, X, Y, F, "")
// two operands, D and S: the widths of both registers, T: the memory
#define T2W(name, D, S, T, Y, F, I) do { Hash h; for (int i = 0; i < N; i++) { V r = C[i], y = Y[i]; \
  asm(name " " I "%" S "2,%" D "0" : "=x"(r) : "0"(r), "x"(y)); h.v(F(r)); \
  T *p = (T *)un(y); asm(name " " I "%2,%" D "0" : "=x"(r) : "0"(r), "m"(*p)); h.v(F(r)); } line(name " " I #T, 0, h); } while (0)
#define T2(name, Y, F) do { T2W(name, "x", "x", M16, Y, F, ""); T2W(name, "t", "t", M32, Y, F, ""); } while (0)
// with an immediate
#define I3W(name, W, T, X, Y, F, IMM) do { Hash h; for (int i = 0; i < N / 8; i++) { V r = C[i], x = X[i], y = Y[i]; \
  asm(name " %4,%" W "3,%" W "2,%" W "0" : "=x"(r) : "0"(r), "x"(x), "x"(y), "i"(IMM)); h.v(F(r)); \
  T *p = (T *)un(y); asm(name " %4,%3,%" W "2,%" W "0" : "=x"(r) : "0"(r), "x"(x), "m"(*p), "i"(IMM)); h.v(F(r)); } line(name " " #T, IMM, h); } while (0)
#define I2W(name, D, S, T, Y, F, IMM) do { Hash h; for (int i = 0; i < N / 8; i++) { V r = C[i], y = Y[i]; \
  asm(name " %3,%" S "2,%" D "0" : "=x"(r) : "0"(r), "x"(y), "i"(IMM)); h.v(F(r)); \
  T *p = (T *)un(y); asm(name " %3,%2,%" D "0" : "=x"(r) : "0"(r), "m"(*p), "i"(IMM)); h.v(F(r)); } line(name " " #T, IMM, h); } while (0)
#define I3(name, X, Y, F, IMM) do { I3W(name, "x", M16, X, Y, F, IMM); I3W(name, "t", M32, X, Y, F, IMM); } while (0)
#define I2(name, Y, F, IMM) do { I2W(name, "x", "x", M16, Y, F, IMM); I2W(name, "t", "t", M32, Y, F, IMM); } while (0)
#define ISHIFT(name, IMM) do { Hash h; for (int i = 0; i < N / 8; i++) { V r = C[i]; asm(name " %2,%x1,%x0" : "=x"(r) : "x"(A[i]), "i"(IMM)); h.v(r); \
  asm(name " %2,%t1,%t0" : "=x"(r) : "x"(A[i]), "i"(IMM)); h.v(r); } line(name " imm", IMM, h); } while (0)

template <int I> static void imm256() {
  I3("vshufps", A, B, same, I); I3("vpblendw", A, B, same, I); I3("vblendps", A, B, same, I); I3("vpblendd", A, B, same, I);
  I2("vpshufd", A, same, I); I2("vpshuflw", A, same, I); I2("vpshufhw", A, same, I); I2("vpermilps", A, same, I);
  I2W("vpermq", "t", "t", M32, A, same, I); I2W("vpermpd", "t", "t", M32, A, same, I);
  I3W("vperm2f128", "t", M32, A, B, same, I); I3W("vperm2i128", "t", M32, A, B, same, I);
  I3("vdpps", FA, FB, nan4, I);
  Hash h; for (int i = 0; i < N / 8; i++) { V r = C[i]; asm("vinsertps %4,%x3,%x2,%x0" : "=x"(r) : "0"(r), "x"(A[i]), "x"(B[i]), "i"(I)); h.v(r);
    asm("vinsertps %4,%3,%x2,%x0" : "=x"(r) : "0"(r), "x"(A[i]), "m"(*(M4 *)un(B[i])), "i"(I)); h.v(r); } line("vinsertps", I, h);
}
template <int I> static void imm64() { I3("vmpsadbw", A, B, same, I); }
template <int I> static void shifts() {
  ISHIFT("vpsrlw", I); ISHIFT("vpsrld", I); ISHIFT("vpsrlq", I); ISHIFT("vpsraw", I); ISHIFT("vpsrad", I);
  ISHIFT("vpsllw", I); ISHIFT("vpslld", I); ISHIFT("vpsllq", I); ISHIFT("vpsrldq", I); ISHIFT("vpslldq", I);
  I3("vpalignr", A, B, same, I);
}
template <int I> static void cmp() {
  I3("vcmpps", FA, FB, same, I); I3("vcmppd", DA, DB, same, I); I3W("vcmpss", "x", M4, FA, FB, same, I); I3W("vcmpsd", "x", M8, DA, DB, same, I);
}
template <int I> static void imm16() {
  I3("vblendpd", A, B, same, I); I3("vshufpd", A, B, same, I); I2("vpermilpd", A, same, I);
  I2("vroundps", FA, same, I); I2("vroundpd", DA, same, I); I3W("vroundss", "x", M4, FA, FB, same, I); I3W("vroundsd", "x", M8, DA, DB, same, I);
  I3W("vdppd", "x", M16, DA, DB, nan2, (I | I << 4)); I3W("vpclmulqdq", "x", M16, A, B, same, ((I & 1) | (I >> 1 & 1) << 4));
  Hash h;
  for (int i = 0; i < N / 8; i++) {
    uint64_t r = -1; V x = C[i]; M16 m; memset(&m, 0, 16);
    asm("vpextrb %2,%x1,%k0" : "+r"(r) : "x"(A[i]), "i"(I)); h.u(r); r = -1;
    asm("vpextrw %2,%x1,%k0" : "+r"(r) : "x"(A[i]), "i"(I & 7)); h.u(r); r = -1;
    asm("vpextrd %2,%x1,%k0" : "+r"(r) : "x"(A[i]), "i"(I & 3)); h.u(r);
    asm("vpextrq %2,%x1,%0" : "+r"(r) : "x"(A[i]), "i"(I & 1)); h.u(r);
    asm("vextractps %2,%x1,%k0" : "+r"(r) : "x"(A[i]), "i"(I & 3)); h.u(r);
    asm("vpextrb %2,%x1,%0; vpextrw %3,%x1,2+%0; vpextrd %4,%x1,4+%0; vpextrq %5,%x1,8+%0" : "+m"(m) : "x"(A[i]), "i"(I), "i"(I & 7), "i"(I & 3), "i"(I & 1));
    uint64_t q[2]; memcpy(q, &m, 16); h.u(q[0]); h.u(q[1]);
    asm("vpinsrb %4,%k3,%x2,%x0" : "=x"(x) : "0"(x), "x"(B[i]), "r"(rnd()), "i"(I)); h.v(x);
    asm("vpinsrw %4,%k3,%x2,%x0" : "=x"(x) : "0"(x), "x"(B[i]), "r"(rnd()), "i"(I & 7)); h.v(x);
    asm("vpinsrd %4,%k3,%x2,%x0" : "=x"(x) : "0"(x), "x"(B[i]), "r"(rnd()), "i"(I & 3)); h.v(x);
    asm("vpinsrq %4,%3,%x2,%x0" : "=x"(x) : "0"(x), "x"(B[i]), "r"(rnd()), "i"(I & 1)); h.v(x);
    asm("vpinsrb %4,%3,%x2,%x0" : "=x"(x) : "0"(x), "x"(B[i]), "m"(*(M1 *)&A[i]), "i"(I)); h.v(x);
    asm("vpinsrw %4,%3,%x2,%x0" : "=x"(x) : "0"(x), "x"(B[i]), "m"(*(M2 *)&A[i]), "i"(I & 7)); h.v(x);
    asm("vpinsrd %4,%3,%x2,%x0" : "=x"(x) : "0"(x), "x"(B[i]), "m"(*(M4 *)&A[i]), "i"(I & 3)); h.v(x);
    asm("vpinsrq %4,%3,%x2,%x0" : "=x"(x) : "0"(x), "x"(B[i]), "m"(*(M8 *)&A[i]), "i"(I & 1)); h.v(x);
  }
  line("vpextr/vpinsr", I, h);
}
template <int I> static void imm8() {
  Hash h;
  for (int i = 0; i < N; i++) {
    V x = C[i]; M16 m; memset(&m, 0, 16);
    asm("vcvtps2ph %3,%x2,%x0" : "=x"(x) : "0"(x), "x"(FA[i]), "i"(I)); h.v(x); x = C[i];
    asm("vcvtps2ph %3,%t2,%x0" : "=x"(x) : "0"(x), "x"(FA[i]), "i"(I)); h.v(x);
    asm("vcvtps2ph %2,%x1,%0" : "+m"(m) : "x"(FB[i]), "i"(I)); uint64_t q[2]; memcpy(q, &m, 16); h.u(q[0]); h.u(q[1]);
    asm("vcvtps2ph %2,%t1,%0" : "+m"(m) : "x"(FB[i]), "i"(I)); memcpy(q, &m, 16); h.u(q[0]); h.u(q[1]);
  }
  line("vcvtps2ph", I, h);
}
#define ALL(fn, n) [&]<int... Is>(std::integer_sequence<int, Is...>) { (fn<Is>(), ...); }(std::make_integer_sequence<int, n>{})

template <int I> static void lanes() {
  Hash h;
  for (int i = 0; i < N; i++) {
    V r = C[i]; M16 m;
    asm("vinsertf128 %4,%x3,%t2,%t0" : "=x"(r) : "0"(r), "x"(A[i]), "x"(B[i]), "i"(I)); h.v(r);
    asm("vinserti128 %4,%3,%t2,%t0" : "=x"(r) : "0"(r), "x"(A[i]), "m"(*(M16 *)un(B[i])), "i"(I)); h.v(r); r = C[i];
    asm("vextractf128 %3,%t2,%x0" : "=x"(r) : "0"(r), "x"(A[i]), "i"(I)); h.v(r);
    asm("vextracti128 %2,%t1,%0" : "=m"(m) : "x"(A[i]), "i"(I)); uint64_t q[2]; memcpy(q, &m, 16); h.u(q[0]); h.u(q[1]);
  }
  line("vinsert128/vextract128", I, h);
}

static void moves() {
  Hash h;
  for (int i = 0; i < N; i++) {
    V r = C[i], x = A[i], y = B[i]; alignas(32) uint8_t m[33];
#define ST(ins, W, off) do { memset(m, 7, 33); asm(ins " %" W "1,%0" : "=m"(*(M32 *)(m + off)) : "x"(x)); V z; memcpy(&z, m + off, 32); h.v(z); } while (0)
#define STM(ins, W, off) do { memset(m, 7, 33); asm volatile(ins " %" W "1,(%0)" :: "r"(m + off), "x"(x) : "memory"); V z; memcpy(&z, m + off, 32); h.v(z); } while (0)
    STM("vmovdqu", "x", 1); STM("vmovdqu", "t", 1); STM("vmovdqa", "t", 0); STM("vmovdqa", "x", 0); STM("vmovups", "t", 1); STM("vmovapd", "t", 0);
    STM("vmovntdq", "t", 0); STM("vmovntps", "x", 0); STM("vmovss", "x", 1); STM("vmovsd", "x", 1); STM("vmovlps", "x", 1); STM("vmovhpd", "x", 1);
    STM("vmovd", "x", 1); STM("vmovq", "x", 1);
    asm("vmovss %x3,%x2,%x0" : "=x"(r) : "0"(r), "x"(x), "x"(y)); h.v(r); r = C[i];
    asm("vmovsd %x3,%x2,%x0" : "=x"(r) : "0"(r), "x"(x), "x"(y)); h.v(r); r = C[i];
    asm("vmovhlps %x3,%x2,%x0" : "=x"(r) : "0"(r), "x"(x), "x"(y)); h.v(r); r = C[i];
    asm("vmovlhps %x3,%x2,%x0" : "=x"(r) : "0"(r), "x"(x), "x"(y)); h.v(r); r = C[i];
#define LD(ins) do { r = C[i]; asm(ins " %2,%x0" : "=x"(r) : "0"(r), "m"(*(M8 *)un(y))); h.v(r); } while (0)
#define LD3(ins) do { r = C[i]; asm(ins " %3,%x2,%x0" : "=x"(r) : "0"(r), "x"(x), "m"(*(M8 *)un(y))); h.v(r); } while (0)
    LD("vmovss"); LD("vmovsd"); LD("vmovd"); LD("vmovq"); LD3("vmovlps"); LD3("vmovhps"); LD3("vmovlpd"); LD3("vmovhpd");
    asm("vmovq %x2,%x0" : "=x"(r) : "0"(C[i]), "x"(x)); h.v(r);
    asm("vmovd %k2,%x0" : "=x"(r) : "0"(C[i]), "r"(rnd())); h.v(r);
    asm("vmovq %2,%x0" : "=x"(r) : "0"(C[i]), "r"(rnd())); h.v(r);
    uint64_t g = -1; asm("vmovd %x1,%k0" : "+r"(g) : "x"(x)); h.u(g); asm("vmovq %x1,%0" : "+r"(g) : "x"(x)); h.u(g);
    asm("vmovmskps %x1,%k0" : "+r"(g) : "x"(x)); h.u(g); asm("vmovmskps %t1,%k0" : "+r"(g) : "x"(x)); h.u(g);
    asm("vmovmskpd %x1,%k0" : "+r"(g) : "x"(x)); h.u(g); asm("vmovmskpd %t1,%k0" : "+r"(g) : "x"(x)); h.u(g);
    asm("vpmovmskb %x1,%k0" : "+r"(g) : "x"(x)); h.u(g); asm("vpmovmskb %t1,%k0" : "+r"(g) : "x"(x)); h.u(g);
    r = C[i]; asm("paddd %x2,%x0" : "=x"(r) : "0"(r), "x"(x)); h.v(r);   // a legacy one keeps the upper half
    r = C[i]; asm("movaps %x2,%x0" : "=x"(r) : "0"(r), "x"(x)); h.v(r);
  }
  line("moves", 0, h);
  Hash z;
  V r0 = A[1], r1 = A[2];
  asm volatile("vmovdqa %t2,%%ymm12; vmovdqa %t3,%%ymm3; vzeroupper; vmovdqa %%ymm12,%0; vmovdqa %%ymm3,%1" : "=m"(r0), "=m"(r1) : "x"(r0), "x"(r1) : "xmm12", "xmm3");
  z.v(r0); z.v(r1);
  asm volatile("vzeroall; vmovdqa %%ymm12,%0" : "=m"(r0) :: "xmm0", "xmm1", "xmm2", "xmm3", "xmm4", "xmm5", "xmm6", "xmm7", "xmm8", "xmm9", "xmm10", "xmm11", "xmm12", "xmm13", "xmm14", "xmm15");
  z.v(r0); line("vzero", 0, z);
}

static const uint64_t FL = 0x8d5;
#define FLAGS(name, X, Y, W, T, MASK) do { Hash h; for (int i = 0; i < N; i++) { uint64_t f; \
  asm(name " %" W "2,%" W "1; pushfq; popq %0" : "=r"(f) : "x"(X[i]), "x"(Y[i]) : "cc"); h.u(f & MASK); \
  asm(name " %2,%" W "1; pushfq; popq %0" : "=r"(f) : "x"(X[i]), "m"(*(T *)un(Y[i])) : "cc"); h.u(f & MASK); } line(name " " #T, 0, h); } while (0)
static V Z[N], O[N];

static void ints() {
#define RM(name, SFX, T, MASK) do { Hash h; for (int i = 0; i < N; i++) { T a = pick(), r = 1; uint64_t f; \
  asm(name SFX " %2,%0; pushfq; popq %1" : "=r"(r), "=r"(f) : "r"(a) : "cc"); h.u(r); h.u(f & MASK); \
  asm(name SFX " %2,%0; pushfq; popq %1" : "=r"(r), "=r"(f) : "m"(a) : "cc"); h.u(r); h.u(f & MASK); } line(name SFX, 0, h); } while (0)
#define RRM(name, SFX, T, MASK) do { Hash h; for (int i = 0; i < N; i++) { T a = pick(), b = pick(), r = 1; uint64_t f; \
  asm(name SFX " %2,%3,%0; pushfq; popq %1" : "=r"(r), "=r"(f) : "r"(a), "r"(b) : "cc"); h.u(r); h.u(f & MASK); \
  asm(name SFX " %2,%3,%0; pushfq; popq %1" : "=r"(r), "=r"(f) : "m"(a), "r"(b) : "cc"); h.u(r); h.u(f & MASK); } line(name SFX, 0, h); } while (0)
#define RMR(name, SFX, T, MASK) do { Hash h; for (int i = 0; i < N; i++) { T a = pick(), c = i & 1 ? rnd() >> 5 & 0x3f3f : pick(), r = 1; uint64_t f; \
  asm(name SFX " %3,%2,%0; pushfq; popq %1" : "=r"(r), "=r"(f) : "r"(a), "r"(c) : "cc"); h.u(r); h.u(f & MASK); \
  asm(name SFX " %3,%2,%0; pushfq; popq %1" : "=r"(r), "=r"(f) : "m"(a), "r"(c) : "cc"); h.u(r); h.u(f & MASK); } line(name SFX, 0, h); } while (0)
  auto pick = [] { uint64_t r = rnd(); return r % 7 == 0 ? 0 : r % 7 == 1 ? 1ull << (r >> 9 & 63) : r % 7 == 2 ? ~0ull : rnd() >> (r >> 9 & 63); };
  const uint64_t ZSCO = 0x8c1, ZCO = 0x841, SCO = 0x8c1, ZC = 0x41;
  RM("tzcnt", "l", uint32_t, ZC); RM("tzcnt", "q", uint64_t, ZC); RM("tzcnt", "w", uint16_t, ZC);
  RM("lzcnt", "l", uint32_t, ZC); RM("lzcnt", "q", uint64_t, ZC); RM("lzcnt", "w", uint16_t, ZC);
  RM("blsr", "l", uint32_t, ZSCO); RM("blsr", "q", uint64_t, ZSCO); RM("blsi", "l", uint32_t, ZSCO); RM("blsi", "q", uint64_t, ZSCO);
  RM("blsmsk", "l", uint32_t, SCO); RM("blsmsk", "q", uint64_t, SCO);
  RRM("andn", "l", uint32_t, ZSCO); RRM("andn", "q", uint64_t, ZSCO); RRM("pdep", "l", uint32_t, 0); RRM("pext", "q", uint64_t, 0);
  RMR("bextr", "l", uint32_t, ZCO); RMR("bextr", "q", uint64_t, ZCO); RMR("bzhi", "l", uint32_t, ZSCO); RMR("bzhi", "q", uint64_t, ZSCO);
  RMR("sarx", "l", uint32_t, 0); RMR("shlx", "q", uint64_t, 0); RMR("shrx", "q", uint64_t, 0);
  Hash h;
  for (int i = 0; i < N; i++) {
    uint64_t a = rnd(), r = ~0ull, m = 0;
    uint64_t hi = 0, lo = 0, b = rnd(), f; uint32_t hl = 0, ll = 0;
    asm("mulxq %3,%1,%0" : "=r"(hi), "=r"(lo) : "d"(a), "r"(b)); h.u(hi); h.u(lo); asm("mulxl %3,%1,%0" : "=r"(hl), "=r"(ll) : "d"((uint32_t)a), "m"(b)); h.u(hl); h.u(ll);
    asm("rorxq $13,%1,%0" : "=r"(r) : "r"(a)); h.u(r); asm("rorxl $7,%1,%k0" : "=r"(r) : "m"(a)); h.u(r);
    r = a; asm("addq %2,%0; adcxq %3,%0; adoxq %2,%0; adcxl %k3,%k0; adoxl %k2,%k0; pushfq; popq %1" : "+r"(r), "=r"(f) : "r"(b), "r"(a) : "cc"); h.u(r); h.u(f & 0x801); r = ~0ull;
    asm("movbew %1,%w0" : "+r"(r) : "m"(*(uint16_t *)&a)); h.u(r); asm("movbel %1,%k0" : "+r"(r) : "m"(*(uint32_t *)&a)); h.u(r);
    asm("movbeq %1,%0" : "+r"(r) : "m"(a)); h.u(r); asm("movbew %w1,%0" : "+m"(*(uint16_t *)&m) : "r"(a)); h.u(m);
    asm("movbel %k1,%0" : "+m"(*(uint32_t *)&m) : "r"(a)); h.u(m); asm("movbeq %1,%0" : "+m"(m) : "r"(a)); h.u(m);
    V x = C[i]; asm("vcvtsi2sdl %k3,%x2,%x0" : "=x"(x) : "0"(x), "x"(A[i]), "r"(a)); h.v(x); asm("vcvtsi2sdq %3,%x2,%x0" : "=x"(x) : "0"(x), "x"(A[i]), "m"(a)); h.v(x);
    asm("vcvtsi2ssl %3,%x2,%x0" : "=x"(x) : "0"(x), "x"(A[i]), "m"(*(uint32_t *)&a)); h.v(x); asm("vcvtsi2ssq %3,%x2,%x0" : "=x"(x) : "0"(x), "x"(A[i]), "r"(a)); h.v(x);
    asm("vcvttsd2si %x1,%0" : "=r"(r) : "x"(DA[i])); h.u(r); asm("vcvtss2si %x1,%k0" : "=r"(r) : "x"(FA[i])); h.u(r); asm("vcvtsd2si %1,%0" : "=r"(r) : "m"(*(double *)&DA[i])); h.u(r);
    asm("vcvttss2si %1,%0" : "=r"(r) : "m"(*(float *)&FA[i])); h.u(r);
  }
  line("movbe/vcvtsi", 0, h);
}

static void gathers() {
  static uint64_t tab[1024]; for (auto &x : tab) x = rnd();
  for (int i = 0; i < N; i++) { uint32_t d[8]; for (auto &x : d) x = (int)(rnd() >> 7 & 255) - 100; memcpy(IX + i, d, 32); }
  static V Q[N]; for (int i = 0; i < N; i++) { uint64_t q[4]; for (auto &x : q) x = (int64_t)(rnd() >> 7 & 255) - 100; memcpy(Q + i, q, 32); }
#define G(name, D, IW, X, S) do { Hash h; for (int i = 0; i < N; i++) { V r = C[i], k = B[i]; \
  asm(name " %" D "1,8(%2,%" IW "3," S "),%" D "0" : "+x"(r), "+x"(k) : "r"(tab + 200), "x"(X[i]), "m"(tab)); h.v(r); h.v(k); } line(name " " D IW, 0, h); } while (0)
  G("vpgatherdd", "x", "x", IX, "4"); G("vpgatherdd", "t", "t", IX, "4"); G("vpgatherdq", "x", "x", IX, "8"); G("vpgatherdq", "t", "x", IX, "8");
  G("vpgatherqd", "x", "x", Q, "4"); G("vpgatherqd", "x", "t", Q, "4"); G("vpgatherqq", "x", "x", Q, "8"); G("vpgatherqq", "t", "t", Q, "8");
  G("vgatherdps", "t", "t", IX, "2"); G("vgatherdpd", "t", "x", IX, "1"); G("vgatherqps", "x", "t", Q, "4"); G("vgatherqpd", "t", "t", Q, "8");
}

static void masks() {
  uint8_t *pg = (uint8_t *)mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); mprotect(pg + 4096, 4096, PROT_NONE);
#define MK(name, W, n) do { Hash h; for (int i = 0; i < N; i++) { V r = C[i], k = B[i]; uint8_t *p = pg + 1000 + (i & 7); memcpy(p, &A[i], 32); \
  asm(name " %1,%" W "2,%" W "0" : "=x"(r) : "m"(*(M32 *)p), "x"(k)); h.v(r); \
  asm(name " %" W "2,%" W "1,%0" : "+m"(*(M32 *)p) : "x"(k), "x"(C[i])); V z; memcpy(&z, p, 32); h.v(z); \
  int s = n - 8; uint8_t e[32] = {}; for (int j = 0; j < 8; j++) e[j] = 255; memcpy(&k, e, 32); (void)s;            /* the rest lies in a page that isn't there */ \
  asm(name " %1,%" W "2,%" W "0" : "=x"(r) : "m"(*(M32 *)(pg + 4088)), "x"(k)); h.v(r); asm(name " %" W "2,%" W "1,%0" : "+m"(*(M32 *)(pg + 4088)) : "x"(k), "x"(A[i])); } \
  uint64_t q; memcpy(&q, pg + 4088, 8); h.u(q); line(name " " W, 0, h); } while (0)
  MK("vmaskmovps", "x", 16); MK("vmaskmovps", "t", 32); MK("vmaskmovpd", "x", 16); MK("vmaskmovpd", "t", 32);
  MK("vpmaskmovd", "x", 16); MK("vpmaskmovd", "t", 32); MK("vpmaskmovq", "x", 16); MK("vpmaskmovq", "t", 32);
}

// the upper halves live through a signal, and the handler finds and can change them
static volatile int got;
static V seen;
static void onsig(int, siginfo_t *, void *u) {
  ucontext_t *c = (ucontext_t *)u; uint8_t *f = (uint8_t *)c->uc_mcontext.fpregs; uint32_t magic, size;
  memcpy(&magic, f + 464, 4); memcpy(&size, f + 480, 4);
  got = magic == 0x46505853 && size >= 832;
  memcpy(&seen, f + 160 + 7 * 16, 16); memcpy((char *)&seen + 16, f + 576 + 7 * 16, 16);
  V n = A[9]; memcpy(f + 576 + 6 * 16, (char *)&n + 16, 16);
  asm volatile("vzeroall" ::: "xmm0", "xmm1", "xmm2", "xmm3", "xmm4", "xmm5", "xmm6", "xmm7", "xmm8", "xmm9", "xmm10", "xmm11", "xmm12", "xmm13", "xmm14", "xmm15");
}
static void state() {
  Hash h; struct sigaction s = {}; s.sa_sigaction = onsig; s.sa_flags = SA_SIGINFO; sigaction(SIGILL, &s, 0); 
  struct sigaction t = s; sigaction(SIGUSR1, &t, 0);
  V a, b;
  long me; asm volatile("syscall" : "=a"(me) : "a"(39) : "rcx", "r11", "memory");
  asm volatile("vmovdqa %2,%%ymm7; vmovdqa %3,%%ymm6; movl $62,%%eax; syscall; vmovdqa %%ymm7,%0; vmovdqa %%ymm6,%1"
               : "=m"(a), "=m"(b) : "m"(A[3]), "m"(A[4]), "D"(me), "S"((long)SIGUSR1) : "rax", "rcx", "r11", "xmm6", "xmm7", "memory");
  h.u(got); h.v(seen); h.v(a); h.v(b); line("signal", 0, h);
  alignas(64) static uint8_t area[4096]; Hash x; uint32_t lo, hi;
  asm volatile("xgetbv" : "=a"(lo), "=d"(hi) : "c"(0)); x.u(lo & 7);
  asm volatile("vmovdqa %1,%%ymm5; xsave %0; vzeroall; xrstor %0; vmovdqa %%ymm5,%2" : "+m"(area) : "m"(A[5]), "m"(a), "a"(7), "d"(0)
               : "xmm0", "xmm1", "xmm2", "xmm3", "xmm4", "xmm5", "xmm6", "xmm7", "xmm8", "xmm9", "xmm10", "xmm11", "xmm12", "xmm13", "xmm14", "xmm15", "memory");
  x.v(a); memcpy(&b, area + 160 + 80, 16); memcpy((char *)&b + 16, area + 576 + 80, 16); x.v(b);
  asm volatile("vmovdqa %1,%%ymm5; xrstor %0; vmovdqa %%ymm5,%2" : "+m"(area) : "m"(A[6]), "m"(a), "a"(2), "d"(0) : "xmm5", "memory"); x.v(a);   // sse only
  asm volatile("vmovdqa %1,%%ymm5; xrstor %0; vmovdqa %%ymm5,%2" : "+m"(area) : "m"(A[6]), "m"(a), "a"(4), "d"(0) : "xmm5", "memory"); x.v(a);   // avx only
  line("xsave", 0, x);
}

#define FMA1(op, o, S, D) do { T3F("vf" op o "ps", "x", M16, FA, FB, FC); T3F("vf" op o "ps", "t", M32, FA, FB, FC); T3F("vf" op o "pd", "x", M16, DA, DB, DC); T3F("vf" op o "pd", "t", M32, DA, DB, DC); } while (0)
#define FMAS(op, o) do { T3F("vf" op o "ss", "x", M4, FA, FB, FC); T3F("vf" op o "sd", "x", M8, DA, DB, DC); } while (0)
// of two NaN operands in a lane either may come out (which one the browser's fused multiply-add takes
// is its own choice): then any NaN will do. All else is compared to the bit
template <class U> static V one_nan(V r, V a, V b, V c) {
  U x[4][32 / sizeof(U)]; V *v[4] = {&r, &a, &b, &c}; const U inf = sizeof(U) == 8 ? (U)(0x7ffull << 52) : (U)0x7f800000;
  for (int i = 0; i < 4; i++) memcpy(x[i], v[i], 32);
  for (int i = 0; i < 32 / (int)sizeof(U); i++) { int n = 0; for (int j = 1; j < 4; j++) n += (U)(x[j][i] << 1) > (U)(inf << 1); if (n > 1 && (U)(x[0][i] << 1) > (U)(inf << 1)) x[0][i] = inf | 1; }
  memcpy(&r, x[0], 32); return r;
}
#define FN(r, a, b, c) (name_[strlen(name_) - 1] == 'd' ? one_nan<uint64_t>(r, a, b, c) : one_nan<uint32_t>(r, a, b, c))
#define T3F(name, W, T, X, Y, Q) do { const char *name_ = name; Hash h; for (int i = 0; i < N; i++) { V r = Q[i]; \
  asm(name " %" W "3,%" W "2,%" W "0" : "=x"(r) : "0"(r), "x"(X[i]), "x"(Y[i])); h.v(FN(r, X[i], Y[i], Q[i])); r = Q[i]; \
  asm(name " %3,%" W "2,%" W "0" : "=x"(r) : "0"(r), "x"(X[i]), "m"(*(T *)un(Y[i]))); h.v(FN(r, X[i], Y[i], Q[i])); } line(name " " #T, round_, h); } while (0)
static int round_;
static void fma_() {
#define FMAO(o) FMA1("madd", o, , ); FMA1("msub", o, , ); FMA1("nmadd", o, , ); FMA1("nmsub", o, , ); FMA1("maddsub", o, , ); FMA1("msubadd", o, , ); \
  FMAS("madd", o); FMAS("msub", o); FMAS("nmadd", o); FMAS("nmsub", o)
  for (round_ = 0; round_ < 4; round_++) {
    _mm_setcsr(0x1f80 | round_ << 13);
    FMAO("132"); FMAO("213"); FMAO("231");
  }
  _mm_setcsr(0x1f80);
}

static void floats() {
  T3("vaddps", FA, FB, nan4); T3("vsubps", FA, FB, nan4); T3("vmulps", FA, FB, nan4); T3("vdivps", FA, FB, nan4); T3("vminps", FA, FB, same); T3("vmaxps", FA, FB, same);
  T3("vaddpd", DA, DB, nan2); T3("vsubpd", DA, DB, nan2); T3("vmulpd", DA, DB, nan2); T3("vdivpd", DA, DB, nan2); T3("vminpd", DA, DB, same); T3("vmaxpd", DA, DB, same);
  S3("vaddss", M4, FA, FB, nan4); S3("vsubss", M4, FA, FB, nan4); S3("vmulss", M4, FA, FB, nan4); S3("vdivss", M4, FA, FB, nan4); S3("vminss", M4, FA, FB, same); S3("vmaxss", M4, FA, FB, same);
  S3("vaddsd", M8, DA, DB, nan2); S3("vsubsd", M8, DA, DB, nan2); S3("vmulsd", M8, DA, DB, nan2); S3("vdivsd", M8, DA, DB, nan2); S3("vminsd", M8, DA, DB, same); S3("vmaxsd", M8, DA, DB, same);
  S3("vsqrtss", M4, FA, FB, nan4); S3("vsqrtsd", M8, DA, DB, nan2); S3("vcvtss2sd", M4, FA, FB, nan2); S3("vcvtsd2ss", M8, DA, DB, nan4);
  T3("vhaddps", FA, FB, nan4); T3("vhaddpd", DA, DB, nan2); T3("vhsubps", FA, FB, nan4); T3("vhsubpd", DA, DB, nan2); T3("vaddsubps", FA, FB, nan4); T3("vaddsubpd", DA, DB, nan2);
  T2("vsqrtps", FA, nan4); T2("vsqrtpd", DA, nan2); T2("vcvtdq2ps", A, same); T2("vcvtps2dq", FA, same); T2("vcvttps2dq", FA, same);
  T2W("vcvtps2pd", "x", "x", M8, FA, nan2, ""); T2W("vcvtps2pd", "t", "x", M16, FA, nan2, ""); T2W("vcvtdq2pd", "x", "x", M8, A, same, ""); T2W("vcvtdq2pd", "t", "x", M16, A, same, "");
  T2W("vcvtpd2psx", "x", "x", M16, DA, nan4, ""); T2W("vcvtpd2psy", "x", "t", M32, DA, nan4, ""); T2W("vcvtpd2dqx", "x", "x", M16, DA, same, ""); T2W("vcvtpd2dqy", "x", "t", M32, DA, same, "");
  T2W("vcvttpd2dqx", "x", "x", M16, DA, same, ""); T2W("vcvttpd2dqy", "x", "t", M32, DA, same, "");
  T2W("vcvtph2ps", "x", "x", M8, A, same, ""); T2W("vcvtph2ps", "t", "x", M16, A, same, "");
}

int main() {
  fill();
  for (int i = 0; i < N; i++) { memset(Z + i, 0, 32); uint64_t q[4]; memcpy(q, A + i, 32); if (i & 1) for (auto &x : q) x &= ~(1ull << 63 | 1ull << 31); memcpy(O + i, q, 32); }
  moves(); state(); ints(); floats(); fma_(); gathers(); masks();
#define L3(name) T3(name, A, B, same)
  L3("vandps"); L3("vandpd"); L3("vandnps"); L3("vandnpd"); L3("vorps"); L3("vorpd"); L3("vxorps"); L3("vxorpd"); L3("vpand"); L3("vpandn"); L3("vpor"); L3("vpxor");
  L3("vunpcklps"); L3("vunpcklpd"); L3("vunpckhps"); L3("vunpckhpd"); L3("vpunpcklbw"); L3("vpunpcklwd"); L3("vpunpckldq"); L3("vpunpcklqdq"); L3("vpunpckhbw"); L3("vpunpckhwd"); L3("vpunpckhdq"); L3("vpunpckhqdq");
  L3("vpacksswb"); L3("vpackssdw"); L3("vpackuswb"); L3("vpackusdw"); L3("vpcmpeqb"); L3("vpcmpeqw"); L3("vpcmpeqd"); L3("vpcmpeqq"); L3("vpcmpgtb"); L3("vpcmpgtw"); L3("vpcmpgtd"); L3("vpcmpgtq");
  L3("vpaddb"); L3("vpaddw"); L3("vpaddd"); L3("vpaddq"); L3("vpsubb"); L3("vpsubw"); L3("vpsubd"); L3("vpsubq"); L3("vpaddsb"); L3("vpaddsw"); L3("vpaddusb"); L3("vpaddusw"); L3("vpsubsb"); L3("vpsubsw"); L3("vpsubusb"); L3("vpsubusw");
  L3("vpmullw"); L3("vpmulhw"); L3("vpmulhuw"); L3("vpmulhrsw"); L3("vpmulld"); L3("vpmuldq"); L3("vpmuludq"); L3("vpmaddwd"); L3("vpmaddubsw"); L3("vpsadbw"); L3("vpavgb"); L3("vpavgw");
  L3("vpminub"); L3("vpminuw"); L3("vpminud"); L3("vpminsb"); L3("vpminsw"); L3("vpminsd"); L3("vpmaxub"); L3("vpmaxuw"); L3("vpmaxud"); L3("vpmaxsb"); L3("vpmaxsw"); L3("vpmaxsd");
  L3("vpshufb"); L3("vphaddw"); L3("vphaddd"); L3("vphaddsw"); L3("vphsubw"); L3("vphsubd"); L3("vphsubsw"); L3("vpsignb"); L3("vpsignw"); L3("vpsignd"); L3("vpermilps"); L3("vpermilpd");
  T3("vpsrlvd", A, SH, same); T3("vpsrlvq", A, SH, same); T3("vpsllvd", A, SH, same); T3("vpsllvq", A, SH, same); T3("vpsravd", A, SH, same); L3("vpsrlvq"); L3("vpsllvd"); L3("vpsravd");
  T3W("vpermd", "t", M32, A, B, same, ""); T3W("vpermps", "t", M32, A, B, same, "");
  T2("vpabsb", A, same); T2("vpabsw", A, same); T2("vpabsd", A, same); T2("vmovsldup", A, same); T2("vmovshdup", A, same); T2("vmovdqu", A, same); T2("vmovups", A, same);
#define MEMONLY(name, W, T) do { Hash h; for (int i = 0; i < N; i++) { V r = C[i]; asm(name " %2,%" W "0" : "=x"(r) : "0"(r), "m"(*(T *)un(A[i]))); h.v(r); } line(name " " W, 0, h); } while (0)
  MEMONLY("vlddqu", "x", M16); MEMONLY("vlddqu", "t", M32); MEMONLY("vbroadcastf128", "t", M16); MEMONLY("vbroadcasti128", "t", M16);
  T2W("vmovddup", "x", "x", M8, A, same, ""); T2W("vmovddup", "t", "t", M32, A, same, ""); T2W("vphminposuw", "x", "x", M16, A, same, "");
#define SX(name, m1, T1, m2, T2_) do { T2W(name, "x", "x", T1, A, same, ""); T2W(name, "t", "x", T2_, A, same, ""); } while (0)
  SX("vpmovsxbw", , M8, , M16); SX("vpmovsxbd", , M4, , M8); SX("vpmovsxbq", , M2, , M4); SX("vpmovsxwd", , M8, , M16); SX("vpmovsxwq", , M4, , M8); SX("vpmovsxdq", , M8, , M16);
  SX("vpmovzxbw", , M8, , M16); SX("vpmovzxbd", , M4, , M8); SX("vpmovzxbq", , M2, , M4); SX("vpmovzxwd", , M8, , M16); SX("vpmovzxwq", , M4, , M8); SX("vpmovzxdq", , M8, , M16);
  SX("vpbroadcastb", , M1, , M1); SX("vpbroadcastw", , M2, , M2); SX("vpbroadcastd", , M4, , M4); SX("vpbroadcastq", , M8, , M8); SX("vbroadcastss", , M4, , M4);
  T2W("vbroadcastsd", "t", "x", M8, A, same, "");
  for (int i = 0; i < N; i++) { uint64_t q[4]; memcpy(q, SH + i, 32); q[0] = i % 9 == 0 ? rnd() : rnd() % 70; memcpy(SH + i, q, 32); }
#define SHV(name) do { T3W(name, "x", M16, A, SH, same, ""); Hash h; for (int i = 0; i < N; i++) { V r = C[i]; asm(name " %x3,%t2,%t0" : "=x"(r) : "0"(r), "x"(A[i]), "x"(SH[i])); h.v(r); \
  asm(name " %3,%t2,%t0" : "=x"(r) : "0"(r), "x"(A[i]), "m"(*(M16 *)un(SH[i]))); h.v(r); } line(name " t", 0, h); } while (0)
  SHV("vpsrlw"); SHV("vpsrld"); SHV("vpsrlq"); SHV("vpsraw"); SHV("vpsrad"); SHV("vpsllw"); SHV("vpslld"); SHV("vpsllq");
#define BV(name, W, T) do { Hash h; for (int i = 0; i < N; i++) { V r = C[i]; asm(name " %" W "4,%" W "3,%" W "2,%" W "0" : "=x"(r) : "0"(r), "x"(A[i]), "x"(B[i]), "x"(IX[i])); h.v(r); \
  asm(name " %" W "4,%3,%" W "2,%" W "0" : "=x"(r) : "0"(r), "x"(A[i]), "m"(*(T *)un(B[i])), "x"(FA[i])); h.v(r); } line(name " " W, 0, h); } while (0)
  BV("vblendvps", "x", M16); BV("vblendvps", "t", M32); BV("vblendvpd", "x", M16); BV("vblendvpd", "t", M32); BV("vpblendvb", "x", M16); BV("vpblendvb", "t", M32);
#define PT(name) do { FLAGS(name, A, Z, "x", M16, FL); FLAGS(name, A, O, "t", M32, FL); FLAGS(name, O, A, "t", M32, FL); FLAGS(name, O, O, "x", M16, FL); FLAGS(name, O, B, "x", M16, FL); } while (0)
  PT("vptest"); PT("vtestps"); PT("vtestpd");
  FLAGS("vucomiss", FA, FB, "x", M4, FL); FLAGS("vcomiss", FA, FB, "x", M4, FL); FLAGS("vucomisd", DA, DB, "x", M8, FL); FLAGS("vcomisd", DA, DB, "x", M8, FL);
  Hash p;
  for (int i = 0; i < N; i++) {
    uint64_t c = -1, f; asm("vpcmpistri $0x1a,%x3,%x2; pushfq; popq %1" : "=c"(c), "=r"(f) : "x"(A[i]), "x"(B[i]) : "cc"); p.u(c); p.u(f & FL);
    V r = C[i]; asm("vmovdqa %t1,%%ymm0; vpcmpistrm $0x40,%x2,%x1; vmovdqa %%ymm0,%0" : "=m"(r) : "x"(A[i]), "x"(B[i]) : "xmm0", "cc"); p.v(r);
  }
  line("vpcmpistr", 0, p);
  ALL(lanes, 2); ALL(imm8, 8); ALL(imm16, 16); ALL(cmp, 32); ALL(imm64, 64); ALL(shifts, 70); ALL(imm256, 256);
  return 0;
}
