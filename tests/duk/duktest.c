/* duk bridge smoke test: exercises the exact import surface netsurf uses
 * (module "duk"), following duk-v8.js's stack semantics. Run in the real
 * kernel or under a duk-aware host. */
#include <stdio.h>
#include <string.h>
#include <unistd.h>

__attribute__((import_module("duk"), import_name("create")))
extern int dv_create(void);
__attribute__((import_module("duk"), import_name("pushstr")))
extern void dv_pushstr(int ctx, int p, int n);
__attribute__((import_module("duk"), import_name("top")))
extern int dv_top(int ctx);
__attribute__((import_module("duk"), import_name("type")))
extern int dv_type(int ctx, int idx);
__attribute__((import_module("duk"), import_name("str")))
extern int dv_str(int ctx, int idx, int mode);
__attribute__((import_module("duk"), import_name("stage")))
extern void dv_stage(int dst);
__attribute__((import_module("duk"), import_name("pushnum")))
extern void dv_pushnum(int ctx, double v);
__attribute__((import_module("duk"), import_name("num")))
extern double dv_num(int ctx, int idx, int mode);

int main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  write(1, "[duktest] entered main\n", 23);
  int fails = 0;
  int ctx = dv_create();
  printf("%s: dv_create -> ctx %d\n", ctx >= 0 ? "PASS" : "FAIL", ctx);
  fails += (ctx < 0);

  static const char msg[] = "hello duk bridge";
  dv_pushstr(ctx, (int)(long)msg, sizeof msg - 1);
  int t = dv_top(ctx);
  printf("%s: dv_top after pushstr = %d (expect 1)\n", t == 1 ? "PASS" : "FAIL", t);
  fails += (t != 1);

  int ty = dv_type(ctx, -1);
  printf("%s: dv_type(-1) = %d (expect 5 = DT_STRING)\n", ty == 5 ? "PASS" : "FAIL", ty);
  fails += (ty != 5);

  int len = dv_str(ctx, -1, 0);           /* stage the string bytes */
  printf("%s: dv_str(-1,0) = %d (expect %d)\n", len == (int)sizeof msg - 1 ? "PASS" : "FAIL", len, (int)sizeof msg - 1);
  fails += (len != (int)sizeof msg - 1);

  char out[64];
  memset(out, 0, sizeof out);
  dv_stage((int)(long)out);
  int same = memcmp(out, msg, sizeof msg - 1) == 0;
  printf("%s: staged bytes = \"%s\"\n", same ? "PASS" : "FAIL", out);
  fails += !same;

  dv_pushnum(ctx, 40.5);
  double d = dv_num(ctx, -1, 0);          /* f64 across the import boundary */
  printf("%s: dv_num(-1,0) = %.1f (expect 40.5)\n", d == 40.5 ? "PASS" : "FAIL", d);
  fails += (d != 40.5);

  printf("%s (%d failures)\n", fails ? "DUKTEST FAILED" : "DUKTEST OK", fails);
  return fails;
}
