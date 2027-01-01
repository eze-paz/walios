// what one piece of x86 costs: ns per operation
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
typedef uint64_t u64; typedef uint8_t u8;
#define NI __attribute__((noinline, noclone, noipa))
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
#define R2(x) x(0) x(1)
#define F(n) static NI u64 f##n(u64 a) { return a * 5 + n; } static NI u64 g##n(u64 a) { u64 b = f##n(a), c = f##n(a ^ b); return b + c; }
#define T4(x, n) x(n##0) x(n##1) x(n##2) x(n##3) x(n##4) x(n##5) x(n##6) x(n##7)
#define T64(x) T4(x, 1) T4(x, 2) T4(x, 3) T4(x, 4) T4(x, 5) T4(x, 6) T4(x, 7) T4(x, 8)
T64(F)
typedef u64 (*fn)(u64);
#define N1(n) f##n,
#define N2(n) g##n,
static fn tf[64] = {T64(N1)}, tg[64] = {T64(N2)};
static u8 seq[4096]; static u64 arr[4096 * 64]; typedef struct O { u64 rc; struct O *n; u64 v[6]; } O; static O ob[20000];
static NI u64 alu(int n) { u64 s = 1; for (int i = 0; i < n; i++) { s = s * 5 + i; s ^= s >> 7; s += s << 3; s ^= s >> 11; asm("" : "+r"(s)); } return s; }
static NI u64 load1(int n) { u64 s = 0; for (int i = 0; i < n; i++) s += arr[(i * 7) & 4095]; return s; }
static NI u64 store1(int n) { for (int i = 0; i < n; i++) arr[(i * 7) & 4095] = i; return arr[7]; }
static NI u64 chase(int n) { O *p = ob; u64 s = 0; for (int i = 0; i < n; i++) { s += p->v[1]; p = p->n; } return s; }
static NI u64 incdec(int n) { u64 s = 0; for (int i = 0; i < n; i++) { O *p = &ob[(i * 31) & 1023]; p->rc++; s += p->v[0]; if (--p->rc == 0) s++; } return s; }
static NI u64 call1(int n) { u64 s = 0; for (int i = 0; i < n; i++) s = f10(s); return s; }
static NI u64 ind(int n, int mask, fn *t) { u64 s = 0; for (int i = 0; i < n; i++) s = t[seq[i & 4095] & mask](s); return s; }
static NI u64 br(int n) { u64 s = 0; for (int i = 0; i < n; i++) { if (seq[i & 4095] & 1) s += i; else s ^= i; if (seq[i & 4095] & 2) s += 3; else s ^= 5; asm("" : "+r"(s)); } return s; }
static NI u64 sw(int n, int mask) { u64 a = 1, b = 2, c = 3; for (int i = 0; i < n; i++) { static void *L[16] = {&&l0, &&l1, &&l2, &&l3, &&l4, &&l5, &&l6, &&l7, &&l8, &&l9, &&la, &&lb, &&lc, &&ld, &&le, &&lf}; goto *L[seq[i & 4095] & mask];
 l0: a += b; continue; l1: b += c; continue; l2: c ^= a; continue; l3: a -= c; continue; l4: b ^= a; continue; l5: c += 7; continue; l6: a ^= 9; continue; l7: b -= 3; continue;
 l8: a *= 3; continue; l9: b *= 5; continue; la: c *= 7; continue; lb: a += c; continue; lc: b += a; continue; ld: c += b; continue; le: a ^= b; continue; lf: b ^= c; continue; } return a + b + c; }
static NI u64 rec(int d) { volatile u64 x[2]; x[0] = d; if (!d) return 1; return rec(d - 1) + x[0]; }
static u64 t(int k, int n) { switch (k) { case 0: return alu(n); case 1: return load1(n); case 2: return store1(n); case 3: return chase(n); case 4: return incdec(n); case 5: return br(n); case 6: return sw(n, 15); case 7: return call1(n); case 8: return ind(n, 0, tf); case 9: return ind(n, 7, tf); case 10: return ind(n, 63, tf); case 11: return ind(n, 63, tg); case 12: { u64 s = 0; for (int i = 0; i < n / 32; i++) s += rec(31); return s; } } return 0; }
int main(void) {
  static const char *nm[] = {"alu x7", "load", "store", "chase", "refcount", "2 branches", "switch 16", "call", "call ptr 1", "call ptr 8", "call ptr 64", "call ptr 64x3", "recursion"};
  u64 x = 88172645463325252ull, s = 0; for (int i = 0; i < 4096; i++) { x ^= x << 13; x ^= x >> 7; x ^= x << 17; seq[i] = x >> 20; }
  for (int i = 0; i < 20000; i++) { ob[i].rc = 5; ob[i].n = &ob[(i * 7919 + 1) % 20000]; }
  for (int k = 0; k < 13; k++) { double best = 1e9, end = now() + 1.2e9; while (now() < end) { double a = now(); s += t(k, 200000); double d = (now() - a) / 200000; if (d < best) best = d; } printf("mic %-14s %.2f\n", nm[k], best); fflush(stdout); }
  return s == 42; }
