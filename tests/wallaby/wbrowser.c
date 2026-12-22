/* wbrowser -- the XFCE menu browser: fetch with the guest's own networking
 * (busybox wget over wisp), hand the page to the tab's real engine (wallaby).
 * The tab paints it in a live, clickable panel; this process just drives. */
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

static int load(int argc, char **argv) {
  const char *url = argc > 1 ? argv[1] : "";
  if (!*url) url = "https://eze-paz.github.io/walios/demos/duk-jstest.html";   /* menu launch: the proof page */
  if (!strncmp(url, "file://", 7)) {
    const char *path = url + 7;
    FILE *f = fopen(path, "r");
    if (!f) { printf("wbrowser: cannot open %s\n", path); return -1; }
    int n = (int)fread(html, 1, sizeof html - 1, f);
    fclose(f);
    return n;
  }
  char cmd[4096];
  snprintf(cmd, sizeof cmd, "curl -s -L -o /tmp/.wb.html '%s' && echo WB_FETCH_OK", url);
  int rc = system(cmd);
  if (rc != 0) {   /* no curl in this disk? busybox wget (no TLS: http only) as the fallback */
    snprintf(cmd, sizeof cmd, "wget -q -O /tmp/.wb.html '%s' && echo WB_FETCH_OK", url);
    rc = system(cmd);
  }
  if (rc != 0) {   /* never silent: show the failure in the panel itself */
    const char *fmt = "<html><body style=\"font-family:sans-serif;background:#2b2f36;color:#eee;padding:40px\">"
                      "<h2>wbrowser could not fetch this page</h2><p>%s</p>"
                      "<p style=\"color:#9ab\">The guest's fetch failed (curl + wget). Networking needs a working wisp relay.</p></body></html>";
    char err[6400];
    int n = snprintf(err, sizeof err, fmt, url);
    printf("wbrowser: fetch failed (%s) -- showing the error in the panel\n", url);
    wb_submit((int)(long)err, n, (int)(long)"", 0);   /* the error page is now in the panel */
    return -2;
  }
  FILE *f = fopen("/tmp/.wb.html", "r");
  if (!f) { printf("wbrowser: no /tmp/.wb.html\n"); return -1; }
  int n = (int)fread(html, 1, sizeof html - 1, f);
  fclose(f);
  return n;
}

int main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IONBF, 0);
  int hl = load(argc, argv);
  if (hl == -1) return 1;           /* nothing shown */
  if (hl < 0) return 0;             /* -2-n: the error page is already in the panel */
  const char *base = argc > 2 ? argv[2] : "";
  printf("wbrowser: %d bytes, rendering in the tab engine\n", hl);
  int id = wb_submit((int)(long)html, hl, (int)(long)base, (int)strlen(base));
  if (id < 0) { printf("wbrowser: submit failed\n"); return 1; }
  int meta[2] = {0, 0};
  for (int i = 0; i < 300; i++) {
    int st = wb_poll(id, (int)(long)meta);
    if (st == 1) {
      if (meta[0] && argc > 3) {   /* pixels wanted (screenshot mode) */
        int n = wb_copy(id, (int)(long)pix, (int)sizeof pix);
        FILE *f = fopen(argv[3], "wb");
        if (f) { fprintf(f, "P6\n%d %d\n255\n", meta[0], meta[1]);
                 for (int i = 0; i < meta[0] * meta[1]; i++) fwrite(pix + i * 4, 1, 3, f); fclose(f); }
      }
      printf("wbrowser: rendered%s\n", meta[0] ? "" : " (live panel)");
      return 0;
    }
    if (st < 0) { printf("wbrowser: render failed\n"); return 1; }
    usleep(20000);
  }
  printf("wbrowser: timed out\n");
  return 1;
}
