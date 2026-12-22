/* wallaby -- the hybrid renderer guest half: hand the page to the tab's real
 * engine, get the pixels back into guest memory. Non-blocking protocol:
 * submit -> poll (usleep loop) -> copy. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

__attribute__((import_module("wallaby"), import_name("submit")))
extern int wb_submit(int hp, int hlen, int bp, int blen);
__attribute__((import_module("wallaby"), import_name("poll")))
extern int wb_poll(int id, int metaP);
__attribute__((import_module("wallaby"), import_name("copy")))
extern int wb_copy(int id, int dst, int cap);

static char html[4 << 20];
static unsigned char pix[16 << 20];

int main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IONBF, 0);
  if (argc < 2) { printf("usage: wallaby PAGE.html [BASE_URL]\n"); return 2; }
  FILE *f = fopen(argv[1], "r");
  if (!f) { printf("FAIL: no %s\n", argv[1]); return 2; }
  int hl = (int)fread(html, 1, sizeof html - 1, f);
  fclose(f);
  const char *base = argc > 2 ? argv[2] : "";
  int id = wb_submit((int)(long)html, hl, (int)(long)base, (int)strlen(base));
  if (id < 0) { printf("FAIL: submit\n"); return 1; }
  int meta[2] = {0, 0};
  for (int i = 0; i < 3000; i++) {                 /* up to 60 s */
    int st = wb_poll(id, (int)(long)meta);
    if (st < 0) { printf("FAIL: poll state %d\n", st); return 1; }
    if (st == 1) break;
    usleep(20000);
  }
  int w = meta[0], h = meta[1];
  if (!w) { printf("FAIL: render never completed\n"); return 1; }
  int n = wb_copy(id, (int)(long)pix, (int)sizeof pix);
  printf("wallaby: %dx%d, %d bytes of pixels into guest memory\n", w, h, n);
  long lo = 255, hi = 0, sum = 0;
  for (int i = 0; i < n; i++) { if (pix[i] < lo) lo = pix[i]; if (pix[i] > hi) hi = pix[i]; sum += pix[i]; }
  printf("wallaby: pixel spread %ld..%ld sum %ld (blank would be 0..0)\n", lo, hi, sum);
  if (argc > 3) {
    f = fopen(argv[3], "wb");
    if (f) {
      fprintf(f, "P6\n%d %d\n255\n", w, h);
      for (int i = 0; i < w * h; i++) fwrite(pix + i * 4, 1, 3, f);
      fclose(f);
      printf("wallaby: wrote %s\n", argv[3]);
    }
  }
  printf("WALLABY OK\n");
  return 0;
}
