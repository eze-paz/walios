/* x86-64 smoke program: a 10M-iteration loop (CPU time) and stdio. */
#include <stdio.h>
int main(void) {
  long s = 0;
  for (long i = 0; i < 10000000; i++) s += i ^ (i >> 3);
  printf("hello x86-64 %ld\n", s);
  return 0;
}
