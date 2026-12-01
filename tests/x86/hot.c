#include <stdio.h>
#include <stdint.h>
#include <string.h>
static uint8_t buf[1 << 16];
int main() {
  uint32_t h = 2166136261u; uint64_t acc = 0;
  for (int r = 0; r < 600; r++) {
    for (int i = 0; i < (int)sizeof buf; i++) { h ^= buf[i] + r; h *= 16777619u; buf[i] = (uint8_t)(h >> 13); }
    acc += h; acc = (acc << 7) | (acc >> 57);
  }
  printf("%08x %016llx\n", h, (unsigned long long)acc);
  return 0;
}
