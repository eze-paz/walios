// Flags that live across a call: Go compares, calls a routine that leaves the flags alone
// (runtime.duffzero), then branches on the comparison. Blink's translator dropped them, and gh
// failed 18 runs of 30 ("slice bounds out of range"). Enough rounds for the translator.
#include <stdio.h>
asm(".text\n.p2align 4\nzero:\n movups %xmm15,(%rdi)\n movups %xmm15,16(%rdi)\n lea 32(%rdi),%rdi\n ret\n"
    "deeper:\n call zero\n ret\n");
static char buf[64] __attribute__((aligned(16)));
int main(void) {
  long wrong = 0, wrong2 = 0;
  for (long i = 0; i < 300000; i++) {
    long n = i & 63, above, carry;
    asm volatile("lea %2,%%rdi\n\tpxor %%xmm15,%%xmm15\n\tcmp $32,%1\n\tcall zero\n\tmov $0,%k0\n\tjbe 1f\n\tmov $1,%k0\n1:"
                 : "=&r"(above) : "r"(n), "m"(buf) : "rdi", "xmm15", "cc", "memory");
    asm volatile("lea %2,%%rdi\n\tpxor %%xmm15,%%xmm15\n\tcmp $32,%1\n\tcall deeper\n\tmov $0,%k0\n\tjae 1f\n\tmov $1,%k0\n1:"
                 : "=&r"(carry) : "r"(n), "m"(buf) : "rdi", "xmm15", "cc", "memory");
    wrong += above != (n > 32), wrong2 += carry != (n < 32);
  }
  printf("wrong: %ld, two calls deep: %ld, of 300000\n", wrong, wrong2);
  return 0;
}
