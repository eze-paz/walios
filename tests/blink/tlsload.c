// Thread-local variables of shared libraries while other threads load and unload libraries and threads
// come and go: each thread has its own, they start at their initial value, and keep what was written.
//   gcc -shared -fPIC -DLIB=n -o l<n>.so tlsload.c;  tlsload <dir of l0.so ... l5.so> [rounds]
#ifdef LIB
static __thread long pad[LIB * 5 + 1];
__thread long tls_var = 1000 + LIB;
static __thread long more = 7;
long *Var(void) { return &tls_var; }
long Next(void) { pad[LIB] += 1; more += 1; return tls_var++ + pad[LIB] + more; }
#else
#define _GNU_SOURCE
#include <dlfcn.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#define W 3
#define KEEP 2   // libraries that stay
typedef long F(void);
typedef long *V(void);
static int R = 400, N = 3000;
static const char *dir;
static F *keep[KEEP], *plug;
static V *plugvar;
static int plugid;
static _Atomic long wrong, loads;
static _Atomic int stop;
static pthread_barrier_t bar;

static void *Load(int k) {
  char p[256];
  void *h;
  snprintf(p, sizeof(p), "%s/l%d.so", dir, k);
  if (!(h = dlopen(p, RTLD_NOW | RTLD_LOCAL))) { puts(dlerror()); exit(2); }
  atomic_fetch_add(&loads, 1);
  return h;
}
// what Next() gives a thread the nth time (from 0): tls_var 1000 + lib + n, pad n + 1, more 8 + n
static inline long Want(int lib, long n) { return 1000 + lib + 9 + 3 * n; }
static void *Work(void *arg) {
  long c[KEEP] = {0};
  for (int r = 0; r < R; ++r) {
    pthread_barrier_wait(&bar);  // plug is there
    long *v = plugvar();
    for (long n = 0; n < N; ++n) {
      if (plug() != Want(plugid, n)) ++wrong;
      if (keep[n & 1]() != Want(n & 1, c[n & 1]++)) ++wrong;
    }
    if (plugvar() != v || *v != 1000 + plugid + N) ++wrong;
    pthread_barrier_wait(&bar);  // it may go
  }
  return 0;
}
static void *Short(void *arg) {  // a thread that only lives for a few calls
  for (long n = 0; n < 50; ++n) if (keep[0]() != Want(0, n)) ++wrong;
  return 0;
}
static void *Churn(void *arg) {  // loads and unloads another library, and starts threads, all the time
  while (!stop) {
    void *h = Load(5);
    F *f = (F *)dlsym(h, "Next");
    for (long n = 0; n < 20; ++n) if (f() != Want(5, n)) ++wrong;
    dlclose(h);
    pthread_t t;
    pthread_create(&t, 0, Short, 0);
    pthread_join(t, 0);
  }
  return 0;
}
static double Now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
int main(int argc, char **argv) {
  pthread_t t[W], c;
  double a, b, best = 1e18;
  dir = argv[1];
  if (argc > 2) R = atoi(argv[2]);
  for (int i = 0; i < KEEP; ++i) keep[i] = (F *)dlsym(Load(i), "Next");
  pthread_barrier_init(&bar, 0, W + 1);
  a = Now();
  for (int i = 0; i < W; ++i) pthread_create(t + i, 0, Work, 0);
  pthread_create(&c, 0, Churn, 0);
  for (int r = 0; r < R; ++r) {
    plugid = KEEP + r / 8 % 3;  // (the same one again: often at the same place, where its translated code is still there)
    void *h = Load(plugid);
    plug = (F *)dlsym(h, "Next"), plugvar = (V *)dlsym(h, "Var");
    pthread_barrier_wait(&bar);
    pthread_barrier_wait(&bar);
    dlclose(h);
  }
  for (int i = 0; i < W; ++i) pthread_join(t[i], 0);
  stop = 1;
  pthread_join(c, 0);
  b = Now();
  V *v = (V *)dlsym(Load(1), "Var");
  volatile long s = 0;
  for (int k = 0; k < 6; ++k) {
    double x = Now();
    for (int i = 0; i < 1000000; ++i) s += *v();
    x = Now() - x;
    if (x < best) best = x;
  }
  printf("rounds %d, wrong %ld\n", R, wrong);
  fprintf(stderr, "T wrong %ld loads %ld work %.2f access %.1f ns\n", (long)wrong, (long)loads, (b - a) / 1e9, best / 1e6);
  return 0;
}
#endif
