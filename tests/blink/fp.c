/* Floating-point probe: prints results of libm, SSE and x87 operations with full precision.
   Run natively and under blink; any differing line is an emulation bug. */
#include <fenv.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
static volatile double vd[] = {0.5, 1.5, 2.0, 3.141592653589793, 1e-300, 1e300, 101325.0, 300.0, -7.25, 22064000.0};
#define N (sizeof vd / sizeof vd[0])
#define P1(f) for (unsigned i = 0; i < N; i++) printf(#f "(%.17g) = %.17g\n", vd[i], f(vd[i]))
int main(void) {
  P1(exp); P1(log); P1(sqrt); P1(sin); P1(cos); P1(tan); P1(atan); P1(cbrt); P1(expm1); P1(log1p);
  P1(log10); P1(log2); P1(exp2); P1(floor); P1(ceil); P1(rint); P1(nearbyint); P1(trunc); P1(round);
  P1(sinh); P1(tanh); P1(asin); P1(acos); P1(erf); P1(lgamma); P1(tgamma);
  for (unsigned i = 0; i < N; i++) for (unsigned j = 0; j < N; j++) {
    printf("pow(%.17g,%.17g) = %.17g\n", vd[i], vd[j], pow(vd[i], vd[j]));
    printf("atan2 %.17g fmod %.17g hypot %.17g fma %.17g\n", atan2(vd[i], vd[j]), fmod(vd[i], vd[j]), hypot(vd[i], vd[j]), fma(vd[i], vd[j], vd[0]));
    printf("div %.17g mul %.17g add %.17g\n", vd[i] / vd[j], vd[i] * vd[j], vd[i] + vd[j]);
  }
  for (unsigned i = 0; i < N; i++) {  /* x87 long double */
    long double x = vd[i];
    printf("ld %.21Lg %.21Lg %.21Lg %.21Lg %.21Lg\n", x * 3.3L, x / 7.0L, sqrtl(fabsl(x)), expl(x / 1e3L), logl(fabsl(x) + 1));
    printf("cvt %lld %llu %d %.9g\n", (long long)vd[i], (unsigned long long)fabs(vd[i]), (int)(vd[i] / 1e10), (float)vd[i]);
    printf("strtod %.17g\n", strtod("22063999.99999775365", 0) * vd[i]);
  }
  for (unsigned i = 0; i < N; i++) {  /* x87 transcendentals (glibc runs f2xm1/fyl2x/fsin/fpatan...) */
    long double x = vd[i], a = fabsl(x) + 0.25L;
    printf("ldx %La %La %La %La %La %La\n", sinl(x), cosl(x), tanl(x), atanl(x), atan2l(x, 3.0L), exp2l(x / 1e3L));
    printf("ldy %La %La %La %La %La %La\n", log2l(a), log10l(a), expm1l(x / 1e3L), log1pl(a), powl(a, 1.375L), cbrtl(x));
    printf("ldz %La %La %La %La %lld %La\n", fmodl(x, 0.7L), remainderl(x, 0.7L), tgammal(a / 1e2L + 1), sinhl(x / 1e3L), llrintl(x * 3.7L), ldexpl(x, -16400));
  }
  int modes[] = {FE_TONEAREST, FE_UPWARD, FE_DOWNWARD, FE_TOWARDZERO};
  for (int m = 0; m < 4; m++) { fesetround(modes[m]); long double t = vd[1]; printf("ldround %d %La %La %lld\n", m, t / 3, t * 1.1L, llrintl(t * 3.3L)); }
  fesetround(FE_TONEAREST);
  for (int m = 0; m < 4; m++) { fesetround(modes[m]); printf("round %d %.17g %.17g %ld\n", m, vd[1] / 3, rint(vd[1]), lrint(vd[1])); }
  fesetround(FE_TONEAREST);
  return 0;
}
