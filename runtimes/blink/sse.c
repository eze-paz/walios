/* SSE/SSE2/SSE3/SSSE3 probe: prints the exact bits each operation produces on a fixed set
   of inputs (normal, negative, zero, -0, inf, NaN, denormal). Run natively and under Blink;
   any differing line is an emulation bug. Approximate ops (rcpps, rsqrtps) are left out:
   their results legitimately differ between CPUs. */
#include <emmintrin.h>
#include <pmmintrin.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <tmmintrin.h>
#include <math.h>

static double D[] = {1.5, -2.25, 0.0, -0.0, 1e308, -1e-310, 3.0, 7.0};
static float F[] = {1.5f, -2.25f, 0.0f, -0.0f, 3e38f, 1e-40f, 3.0f, 7.0f};

static void pd(const char *n, int i, int j, __m128d v) {
  uint64_t b[2]; memcpy(b, &v, 16); printf("%s %d %d %016llx %016llx\n", n, i, j, (unsigned long long)b[0], (unsigned long long)b[1]);
}
static void ps(const char *n, int i, int j, __m128 v) {
  uint32_t b[4]; memcpy(b, &v, 16); printf("%s %d %d %08x %08x %08x %08x\n", n, i, j, b[0], b[1], b[2], b[3]);
}
static void pi(const char *n, int i, int j, __m128i v) {
  uint64_t b[2]; memcpy(b, &v, 16); printf("%s %d %d %016llx %016llx\n", n, i, j, (unsigned long long)b[0], (unsigned long long)b[1]);
}

int main(void) {
  double dn = NAN, di = INFINITY;
  D[4] = (D[4] > 0) ? D[4] : dn;  /* keep the compiler honest */
  double DD[10]; memcpy(DD, D, sizeof D); DD[8] = dn; DD[9] = -di;
  float FF[10]; memcpy(FF, F, sizeof F); FF[8] = NAN; FF[9] = -INFINITY;
  for (int i = 0; i < 10; i++) for (int j = 0; j < 10; j++) {
    __m128d a = _mm_set_pd(DD[j], DD[i]), b = _mm_set_pd(DD[(i + 3) % 10], DD[j]);
    __m128 x = _mm_set_ps(FF[j], FF[i], FF[(j + 1) % 10], FF[(i + 7) % 10]), y = _mm_set_ps(FF[i], FF[(j + 5) % 10], FF[j], FF[(i + 2) % 10]);
    pd("addpd", i, j, _mm_add_pd(a, b)); pd("subpd", i, j, _mm_sub_pd(a, b));
    pd("mulpd", i, j, _mm_mul_pd(a, b)); pd("divpd", i, j, _mm_div_pd(a, b));
    pd("minpd", i, j, _mm_min_pd(a, b)); pd("maxpd", i, j, _mm_max_pd(a, b));
    pd("minsd", i, j, _mm_min_sd(a, b)); pd("maxsd", i, j, _mm_max_sd(a, b));
    pd("sqrtpd", i, j, _mm_sqrt_pd(a)); pd("sqrtsd", i, j, _mm_sqrt_sd(a, b));
    pd("haddpd", i, j, _mm_hadd_pd(a, b)); pd("hsubpd", i, j, _mm_hsub_pd(a, b));
    pd("addsubpd", i, j, _mm_addsub_pd(a, b)); pd("movddup", i, j, _mm_movedup_pd(a));
    pd("unpcklpd", i, j, _mm_unpacklo_pd(a, b)); pd("unpckhpd", i, j, _mm_unpackhi_pd(a, b));
    pd("shufpd1", i, j, _mm_shuffle_pd(a, b, 1)); pd("shufpd2", i, j, _mm_shuffle_pd(a, b, 2));
    pd("andnpd", i, j, _mm_andnot_pd(a, b)); pd("xorpd", i, j, _mm_xor_pd(a, b));
    for (int p = 0; p < 8; p++) {
      __m128d c;
      switch (p) {
        case 0: c = _mm_cmpeq_pd(a, b); break; case 1: c = _mm_cmplt_pd(a, b); break;
        case 2: c = _mm_cmple_pd(a, b); break; case 3: c = _mm_cmpunord_pd(a, b); break;
        case 4: c = _mm_cmpneq_pd(a, b); break; case 5: c = _mm_cmpnlt_pd(a, b); break;
        case 6: c = _mm_cmpnle_pd(a, b); break; default: c = _mm_cmpord_pd(a, b); break;
      }
      char n[16]; snprintf(n, sizeof n, "cmppd%d", p); pd(n, i, j, c);
    }
    pd("cmpsd1", i, j, _mm_cmplt_sd(a, b)); pd("cmpsd3", i, j, _mm_cmpunord_sd(a, b));
    ps("cmpps2", i, j, _mm_cmple_ps(x, y)); ps("cmpps4", i, j, _mm_cmpneq_ps(x, y));
    ps("cmpss0", i, j, _mm_cmpeq_ss(x, y)); ps("cmpss7", i, j, _mm_cmpord_ss(x, y));
    printf("comisd %d %d %d %d %d %d\n", i, j, _mm_comieq_sd(a, b), _mm_comilt_sd(a, b), _mm_ucomile_sd(a, b), _mm_ucomineq_sd(a, b));
    ps("addps", i, j, _mm_add_ps(x, y)); ps("mulps", i, j, _mm_mul_ps(x, y)); ps("divps", i, j, _mm_div_ps(x, y));
    ps("minps", i, j, _mm_min_ps(x, y)); ps("maxps", i, j, _mm_max_ps(x, y)); ps("sqrtps", i, j, _mm_sqrt_ps(x));
    ps("haddps", i, j, _mm_hadd_ps(x, y)); ps("hsubps", i, j, _mm_hsub_ps(x, y)); ps("addsubps", i, j, _mm_addsub_ps(x, y));
    ps("movshdup", i, j, _mm_movehdup_ps(x)); ps("movsldup", i, j, _mm_moveldup_ps(x));
    ps("shufps", i, j, _mm_shuffle_ps(x, y, 0x9c)); ps("unpcklps", i, j, _mm_unpacklo_ps(x, y));
    ps("cvtpd2ps", i, j, _mm_cvtpd_ps(a)); pd("cvtps2pd", i, j, _mm_cvtps_pd(x));
    pi("cvttpd2dq", i, j, _mm_cvttpd_epi32(a)); pi("cvtpd2dq", i, j, _mm_cvtpd_epi32(a));
    pi("cvttps2dq", i, j, _mm_cvttps_epi32(x)); pd("cvtdq2pd", i, j, _mm_cvtepi32_pd(_mm_castpd_si128(a)));
    ps("cvtdq2ps", i, j, _mm_cvtepi32_ps(_mm_castpd_si128(b)));
    printf("cvtsd2si %d %d %lld %lld %d\n", i, j, (long long)_mm_cvtsd_si64(a), (long long)_mm_cvttsd_si64(a), _mm_cvtsd_si32(a));
    pd("cvtsi2sd", i, j, _mm_cvtsi64_sd(a, (long long)(i * 1000003 - j * 77777) << (i * 5)));
    __m128i u = _mm_castpd_si128(a), v = _mm_castpd_si128(b);
    pi("pshufb", i, j, _mm_shuffle_epi8(u, v)); pi("palignr", i, j, _mm_alignr_epi8(u, v, 5));
    pi("phaddd", i, j, _mm_hadd_epi32(u, v)); pi("phsubw", i, j, _mm_hsub_epi16(u, v));
    pi("pmaddubsw", i, j, _mm_maddubs_epi16(u, v)); pi("pmulhrsw", i, j, _mm_mulhrs_epi16(u, v));
    pi("psignd", i, j, _mm_sign_epi32(u, v)); pi("pabsw", i, j, _mm_abs_epi16(u));
    pi("pmuludq", i, j, _mm_mul_epu32(u, v)); pi("pmaddwd", i, j, _mm_madd_epi16(u, v));
    pi("psadbw", i, j, _mm_sad_epu8(u, v)); pi("packssdw", i, j, _mm_packs_epi32(u, v));
    pi("packuswb", i, j, _mm_packus_epi16(u, v)); pi("pcmpgtd", i, j, _mm_cmpgt_epi32(u, v));
    pi("psrlq", i, j, _mm_srl_epi64(u, _mm_cvtsi32_si128(j * 7))); pi("psraw", i, j, _mm_sra_epi16(u, _mm_cvtsi32_si128(j * 2)));
    pi("pslldq", i, j, _mm_slli_si128(u, 3)); pi("psrldq", i, j, _mm_srli_si128(v, 9));
  }
  printf("movmskpd %d movmskps %d pmovmskb %d\n", _mm_movemask_pd(_mm_set_pd(-1.0, 2.0)), _mm_movemask_ps(_mm_set_ps(-1, 2, -0.0f, 4)), _mm_movemask_epi8(_mm_set_epi32(-1, 0x80, 0, 0x8000)));
  return 0;
}
