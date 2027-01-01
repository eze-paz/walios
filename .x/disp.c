// dispatch styles of an interpreter shaped like fastint.c: switch, tail calls, and the same with fused pairs / sentinels
typedef unsigned char u8; typedef unsigned u32; typedef int i32; typedef unsigned long long u64; typedef long long i64; typedef unsigned short u16;
#define X __attribute__((visibility("default")))
#define UL(x) __builtin_expect(!!(x),0)
__attribute__((import_module("e"),import_name("miss"))) u64 miss(u64 va, u32 lg);
typedef struct { u64 rtag, wtag; u32 delta, p[3]; } Tlb;
typedef struct Insn { u8 k, r, base, sx, len, seg, cc, x; i32 disp, imm; } Insn;
typedef struct { u64 pc; u32 gen, n; i32 jit; u32 cap; Insn *f; void *s; } Block;
typedef struct M { u64 r[16]; u32 flags; volatile u32 att, inv, stale; u64 ip; Tlb *tlb; Block *b; u16 *heat; u32 gen, mask, left, at; u32 *seq; } M;
static M g; static Tlb tlb[4096]; static Block blk[16384]; static Insn pool[16384*24], pool2[16384*26]; static u16 heat[65536]; static u32 seq[65536]; static u8 mem[1<<17];
enum { END, MOV3, MOV2, LD3, LD2, LDX3, ST3, ST2, ADDRI3, ADDRR3, SUBRR3, LEA, LEAX, CMPRR3, CMPRI2, CMPMI2, TESTRR3, TESTRR2, XORRR2, ANDRI2, ZXB, SHL3, JE, JNE, JB, JL, NEXTB,
  F_TEST_JE, F_TEST_JNE, F_CMPRR_JE, F_CMPRR_JNE, F_CMPRI_JE, F_CMPRI_JNE, F_CMPMI_JE, F_CMPMI_JNE, F_LD_TEST, F_MOV_MOV, F_LD_LD, KN };
#define kA 0xFF000000u
#define FZ 64u
static inline u32 zsp(u64 z, int lg) { return (u32)!z << 6 | (u32)(z >> ((8u<<lg)-1)) << 7 | (u32)z << 24; }
static inline u32 flsub(u32 f, u64 x, u64 y, u64 z, int lg) { return (f & ~(kA|0x8d1)) | zsp(z,lg) | (x<y) | (u32)((x&15)<(z&15))<<4 | (u32)(((x^y)&(z^x)) >> ((8u<<lg)-1) & 1) << 11; }
static inline u32 fladd(u32 f, u64 x, u64 y, u64 z, int lg) { return (f & ~(kA|0x8d1)) | zsp(z,lg) | (z<y) | (u32)((z&15)<(y&15))<<4 | (u32)(((z^x)&(z^y)) >> ((8u<<lg)-1) & 1) << 11; }
static inline u32 fllog(u32 f, u64 z, int lg) { return (f & ~(kA|0x8d1)) | zsp(z,lg); }
#define R(i) m->r[i]
#define INP(t,va,n) ((u64)(t)-(u64)(va) >= (u64)(i64)((i64)(n)-4097))
#define EAX() va = (i64)e->disp; { unsigned b_ = e->base & 31; if (__builtin_expect(b_<16,1)) va += R(b_); else if (b_==17) va += ip; if (e->sx != 255) va += R(e->sx>>2) << (e->sx&3); if (UL(e->base&32)) va += m->ip; }
#define LOAD(d,lg,T) { Tlb *t = m->tlb + (va>>12&4095); if (__builtin_expect(INP(t->rtag,va,1u<<lg),1)) d = *(T*)((u32)va+t->delta); else d = miss(va,lg); }
#define STORE(v,lg,T) { Tlb *t = m->tlb + (va>>12&4095); if (__builtin_expect(INP(t->wtag,va,1u<<lg),1)) *(T*)((u32)va+t->delta) = v; else miss(va,lg); }
#define CJ(c) if (c) { ip += e->disp; JUMPED; } NEXT
#define TST(lg,T) x = (T)R(e->base) & (T)R(e->r); m->flags = fllog(m->flags,x,lg);
#define HANDLERS(H) \
 H(MOV3, { R(e->base)=R(e->r); NEXT; }) H(MOV2, { R(e->base)=(u32)R(e->r); NEXT; }) \
 H(LD3, { EAX(); LOAD(x,3,u64); R(e->r)=x; NEXT; }) H(LD2, { EAX(); LOAD(x,2,u32); R(e->r)=x; NEXT; }) H(LDX3, { EAX(); LOAD(x,3,u64); R(e->r)=x; NEXT; }) \
 H(ST3, { EAX(); STORE(R(e->r),3,u64); NEXT; }) H(ST2, { EAX(); STORE(R(e->r),2,u32); NEXT; }) \
 H(ADDRI3, { x=R(e->base),y=(i64)e->imm,z=x+y; m->flags=fladd(m->flags,x,y,z,3); R(e->base)=z; NEXT; }) \
 H(ADDRR3, { x=R(e->base),y=R(e->r),z=x+y; m->flags=fladd(m->flags,x,y,z,3); R(e->base)=z; NEXT; }) \
 H(SUBRR3, { x=R(e->base),y=R(e->r),z=x-y; m->flags=flsub(m->flags,x,y,z,3); R(e->base)=z; NEXT; }) \
 H(LEA, { EAX(); R(e->r)=va; NEXT; }) H(LEAX, { EAX(); R(e->r)=va; NEXT; }) \
 H(CMPRR3, { x=R(e->base),y=R(e->r),z=x-y; m->flags=flsub(m->flags,x,y,z,3); NEXT; }) \
 H(CMPRI2, { x=(u32)R(e->base),y=(u32)e->imm,z=(u32)(x-y); m->flags=flsub(m->flags,x,y,z,2); NEXT; }) \
 H(CMPMI2, { EAX(); LOAD(x,2,u32); y=(u32)e->imm,z=(u32)(x-y); m->flags=flsub(m->flags,x,y,z,2); NEXT; }) \
 H(TESTRR3, { TST(3,u64) NEXT; }) H(TESTRR2, { TST(2,u32) NEXT; }) \
 H(XORRR2, { x=(u32)(R(e->base)^R(e->r)); m->flags=fllog(m->flags,x,2); R(e->base)=x; NEXT; }) \
 H(ANDRI2, { x=(u32)R(e->base)&(u32)e->imm; m->flags=fllog(m->flags,x,2); R(e->base)=x; NEXT; }) \
 H(ZXB, { EAX(); LOAD(x,0,u8); R(e->r)=x; NEXT; }) \
 H(SHL3, { x=R(e->base); z=x<<e->r; m->flags=fllog(m->flags,z,3)|(x>>(64-e->r)&1); R(e->base)=z; NEXT; }) \
 H(JE, { CJ(m->flags>>6&1); }) H(JNE, { CJ(!(m->flags>>6&1)); }) H(JB, { CJ(m->flags&1); }) H(JL, { CJ((m->flags>>7^m->flags>>11)&1); })
// pairs: the second instruction's operands are e[1]'s
#define PJ(c) if (c) { ++e; ip += e->len + e->disp; JUMPED; } ++e; ip += e->len; NEXT
#define FUSED(H) \
 H(F_TEST_JE, { TST(3,u64) PJ(!x); }) H(F_TEST_JNE, { TST(3,u64) PJ(x); }) \
 H(F_CMPRR_JE, { x=R(e->base),y=R(e->r),z=x-y; m->flags=flsub(m->flags,x,y,z,3); PJ(!z); }) H(F_CMPRR_JNE, { x=R(e->base),y=R(e->r),z=x-y; m->flags=flsub(m->flags,x,y,z,3); PJ(z); }) \
 H(F_CMPRI_JE, { x=(u32)R(e->base),y=(u32)e->imm,z=(u32)(x-y); m->flags=flsub(m->flags,x,y,z,2); PJ(!z); }) H(F_CMPRI_JNE, { x=(u32)R(e->base),y=(u32)e->imm,z=(u32)(x-y); m->flags=flsub(m->flags,x,y,z,2); PJ(z); }) \
 H(F_CMPMI_JE, { EAX(); LOAD(x,2,u32); y=(u32)e->imm,z=(u32)(x-y); m->flags=flsub(m->flags,x,y,z,2); PJ(!z); }) H(F_CMPMI_JNE, { EAX(); LOAD(x,2,u32); y=(u32)e->imm,z=(u32)(x-y); m->flags=flsub(m->flags,x,y,z,2); PJ(z); }) \
 H(F_LD_TEST, { EAX(); LOAD(x,3,u64); R(e->r)=x; ++e; ip+=e->len; TST(3,u64) NEXT; }) \
 H(F_MOV_MOV, { R(e->base)=R(e->r); ++e; ip+=e->len; R(e->base)=R(e->r); NEXT; }) \
 H(F_LD_LD, { EAX(); LOAD(x,3,u64); R(e->r)=x; ++e; ip+=e->len; EAX(); LOAD(x,3,u64); R(e->r)=x; NEXT; })
static inline Block *nextblock(M *m, u64 *ip) { // as FastRun's next_block; the program's order is seq
  m->ip = *ip;
  if (UL(m->att || m->inv || m->stale)) return 0;
  if (!m->left--) return 0;
  *ip = (u64)seq[m->at++ & 65535] << 6;
  Block *b = m->b + (*ip >> 6 & m->mask);
  if (UL(b->pc != *ip || b->gen != m->gen)) return 0;
  if (UL(b->jit)) return 0;
  u16 *h = m->heat + ((*ip ^ *ip >> 13) & 65535); if (UL(*h + 1u >= 60000)) *h = 0; ++*h;
  return b; }
__attribute__((noinline)) static void run_switch(M *m) { u64 ip = 0, va, x, y, z; Block *b; Insn *e, *end; goto nb;
  for (;;) { if (UL(e == end)) goto nb; if (UL(e->k == END)) return; ip += e->len;
    switch (e->k) {
#define NEXT { ++e; continue; }
#define JUMPED goto nb
#define H(K, ...) case K: __VA_ARGS__
HANDLERS(H)
#undef H
    default: __builtin_unreachable(); }
   nb: if (!(b = nextblock(m, &ip))) return; e = b->f; end = e + b->n; } }
__attribute__((noinline)) static void run_switch2(M *m) { u64 ip = 0, va, x, y, z; Block *b; Insn *e; goto nb; // sentinel + pairs
  for (;;) { ip += e->len;
    switch (e->k) {
#define H(K, ...) case K: __VA_ARGS__
HANDLERS(H) FUSED(H)
#undef H
#undef NEXT
#undef JUMPED
    case END: nb: if (!(b = nextblock(m, &ip))) return; e = b->f; continue;
    default: __builtin_unreachable(); } } }
typedef void (*Fn)(M *, Insn *, u64, Tlb *);
extern const Fn T[KN];
#define NEXT { ++e; __attribute__((musttail)) return T[e->k](m, e, ip + e->len, tl); }
#define JUMPED __attribute__((musttail)) return T[END](m, e, ip, tl)
#undef LOAD
#undef STORE
#define LOAD(d,lg,T) { Tlb *t = tl + (va>>12&4095); if (__builtin_expect(INP(t->rtag,va,1u<<lg),1)) d = *(T*)((u32)va+t->delta); else d = miss(va,lg); }
#define STORE(v,lg,T) { Tlb *t = tl + (va>>12&4095); if (__builtin_expect(INP(t->wtag,va,1u<<lg),1)) *(T*)((u32)va+t->delta) = v; else miss(va,lg); }
static void h_END(M *m, Insn *e, u64 ip, Tlb *tl) { Block *b = nextblock(m, &ip); if (!b) return; e = b->f; __attribute__((musttail)) return T[e->k](m, e, ip + e->len, tl); }
#define H(K, ...) static void h_##K(M *m, Insn *e, u64 ip, Tlb *tl) { u64 va, x, y, z; __VA_ARGS__ }
HANDLERS(H) FUSED(H)
#undef H
#define H(K, ...) [K] = h_##K,
const Fn T[KN] = { [END] = h_END, HANDLERS(H) FUSED(H) };
static u32 rs = 12345; static u32 rnd(void) { rs ^= rs << 13; rs ^= rs >> 17; rs ^= rs << 5; return rs; }
X void setup(u32 nblocks, u32 zipf) { M *m = &g; rs = 12345; static const u8 w[] = { MOV3,MOV3,MOV3,MOV3,MOV2,MOV2,LD3,LD3,LD3,LD3,LD3,LD3,LD2,LD2,LDX3,LDX3,ST3,ST3,ST3,ST2,ADDRI3,ADDRI3,ADDRR3,SUBRR3,LEA,LEA,LEAX,XORRR2,ANDRI2,ZXB,SHL3,TESTRR2 };
  static const u8 c[] = { CMPRR3, CMPRI2, CMPRI2, CMPMI2, TESTRR3, TESTRR3 }; static const u8 jj[] = { JE, JNE, JE, JNE, JE, JNE, JB, JL };
  for (int i = 0; i < 4096; i++) tlb[i].rtag = tlb[i].wtag = -1;
  for (u32 p = 0; p < 32; p++) { u64 v = 0x10000 + p; tlb[v & 4095].rtag = tlb[v & 4095].wtag = (v << 12) - 1; tlb[v & 4095].delta = (u32)mem + (p << 12) - (u32)(v << 12); }
  for (int i = 0; i < 16; i++) m->r[i] = rnd(); m->r[4] = 0x10000000; m->r[5] = 0x10008000; m->r[6] = 8;
  Insn *p = pool, *q = pool2; m->tlb = tlb; m->b = blk; m->heat = heat; m->gen = 1; m->mask = 16383; m->seq = seq;
  for (u32 i = 0; i < nblocks; i++) { Block *b = blk + i; b->pc = (u64)i << 6; b->gen = 1; b->jit = 0; b->f = p; u32 n = 0, want = 2 + rnd() % 8;
    while (n < want) { Insn e = {0}; if (rnd() % 6 == 0) { e.k = c[rnd() % 6]; } else e.k = w[rnd() % 32];
      do e.base = rnd() & 15; while (e.base == 4 || e.base == 5 || e.base == 6); e.r = rnd() & 15; if (e.k == SHL3) e.r = 1 + e.r % 15; e.sx = 255; e.len = 2 + rnd() % 5; e.imm = (i32)(rnd() % 64) - 8;
      if (e.k == LD3||e.k==LD2||e.k==LDX3||e.k==ST3||e.k==ST2||e.k==LEA||e.k==LEAX||e.k==CMPMI2||e.k==ZXB) { while ((e.r >= 4 && e.r <= 6) && e.k != ST3 && e.k != ST2) e.r = rnd() & 15; e.base = 4 + (rnd() & 1); e.disp = rnd() % 32000; if (e.k == LDX3 || e.k == LEAX) e.sx = 6 << 2 | 3; }
      p[n++] = e;
      if (e.k == CMPRR3 || e.k == CMPRI2 || e.k == CMPMI2 || e.k == TESTRR3) { Insn j = {0}; j.k = jj[rnd() & 7]; j.len = 2; j.disp = 64; p[n++] = j; } }
    b->n = n; p += n; }
  for (int i = 0; i < 65536; i++) { u32 a = rnd() % nblocks; for (u32 k = 0; k < zipf; k++) { u32 d = rnd() % nblocks; if (d < a) a = d; } seq[i] = a; } (void)q; }
static u32 N;
X void fuse(u32 on, u32 nblocks) { Insn *q = pool2; for (u32 i = 0; i < nblocks; i++) { Block *b = blk + i; Insn *f = b->f; b->f = q; u32 n = b->n; for (u32 k = 0; k < n; k++) q[k] = f[k]; q[n].k = END; q[n].len = 0;
    if (on) for (u32 k = 0; k + 1 < n; k++) { u32 a = q[k].k, c = q[k+1].k, o = 0;
      if (a == TESTRR3) o = c == JE ? F_TEST_JE : c == JNE ? F_TEST_JNE : 0; if (a == CMPRR3) o = c == JE ? F_CMPRR_JE : c == JNE ? F_CMPRR_JNE : 0;
      if (a == CMPRI2) o = c == JE ? F_CMPRI_JE : c == JNE ? F_CMPRI_JNE : 0; if (a == CMPMI2) o = c == JE ? F_CMPMI_JE : c == JNE ? F_CMPMI_JNE : 0;
      if (a == LD3 && c == TESTRR3) o = F_LD_TEST; if (a == MOV3 && c == MOV3) o = F_MOV_MOV; if (a == LD3 && c == LD3) o = F_LD_LD; if (o) { q[k].k = o; k++; } }
    q += n + 1; } }
X u32 insns(u32 blocks) { u32 s = 0; for (u32 i = 0; i < blocks; i++) s += blk[seq[i & 65535]].n; return s; }
X u32 run(u32 how, u32 blocks) { M *m = &g; m->left = blocks; m->at = 0; m->att = 0; if (how == 0) run_switch(m); else if (how == 1) run_switch2(m); else T[END](m, 0, 0, tlb); u32 h = 0; for (int i = 0; i < 16; i++) h = h * 31 + (u32)m->r[i]; return h; }
