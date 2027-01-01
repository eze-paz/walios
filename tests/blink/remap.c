// Memory whose mapping changes under running threads. What a thread remembers about a page must be gone
// when it learns (by a lock, a futex or a flag in memory) that another thread has unmapped it, mapped
// something else there, moved it, emptied it or changed its protection; and what one thread gives back must
// never be seen or written by the others that got the memory next.
//   remap [rounds]
#define _GNU_SOURCE
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <setjmp.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

#define W 3   // threads that use the pages
#define P 24  // pages
typedef volatile uint64_t u;
static int R = 3000;
static char *at, *other;
static _Atomic int gen, ack[W], stop;
static _Atomic long wrong, faults, churn;
static pthread_barrier_t bar;
static __thread sigjmp_buf jb;
static __thread volatile int mode;  // 1: a store that faults is let through by the handler, 2: jump out
enum { NEWMAP, READONLY, NOACCESS, UNMAPPED, EMPTIED, MOVED, NEWFILE, KINDS };
static const char *kName[] = {"new map", "read only", "no access", "unmapped", "emptied", "moved", "file page"};
static long bad[KINDS];

static void Bad(int k) {
  atomic_fetch_add(&wrong, 1);
  __atomic_fetch_add(&bad[k], 1, __ATOMIC_RELAXED);
}
static void OnSegv(int sig, siginfo_t *si, void *uc) {
  char *p = (char *)((uintptr_t)si->si_addr & -4096);
  atomic_fetch_add(&faults, 1);
  if (mode == 1) {
    if (mprotect(p, 4096, PROT_READ | PROT_WRITE)) abort();
  } else if (mode == 2) {
    siglongjmp(jb, 1);
  } else {
    static const char m[] = "a fault nobody expected\n";
    write(2, m, sizeof(m) - 1);
    _exit(3);
  }
}
static void Fill(char *m, uint64_t v) {
  for (int i = 0; i < P; ++i) for (int j = 0; j < 4096; j += 512) *(u *)(m + i * 4096 + j) = v + i;
}
// every other round the news comes through a futex, else through memory alone
static void Tell(int g) {
  atomic_store_explicit(&gen, g, memory_order_release);
  if (g & 1) pthread_barrier_wait(&bar);
}
static void Hear(int g) {
  if (g & 1) pthread_barrier_wait(&bar);
  while (atomic_load_explicit(&gen, memory_order_acquire) != g) __builtin_ia32_pause();
}
static void *Use(void *arg) {
  int id = (int)(intptr_t)arg, g, i, k;
  uint64_t v;
  char *m;
  for (g = 1; g <= R; ++g) {
    Hear(g);
    k = g / 2 % KINDS;
    v = (uint64_t)g << 32;
    m = k == MOVED ? other : at;
    for (i = id; i < P; i += W) {  // (a page of its own each: the faults below change them)
      u *p = (u *)(m + i * 4096 + (g % 8) * 512);
      switch (k) {
        case NEWMAP: case MOVED: case NEWFILE:
          if (*p != v + i) Bad(k);
          *p = v + i + 1;
          if (*p != v + i + 1) Bad(k);
          break;
        case EMPTIED:
          if (*p) Bad(k);
          *p = 5;
          break;
        case READONLY: {
          long f = faults;
          if (*p != v + i) Bad(k);
          mode = 1;
          *p = v + i + 1;
          mode = 0;
          if (faults == f || *p != v + i + 1) Bad(k);
          break;
        }
        default:
          mode = 2;
          if (!sigsetjmp(jb, 1)) {
            v += *p;
            Bad(k);  // it could still be read
          }
          mode = 0;
          v = (uint64_t)g << 32;
      }
    }
    if (g % 3) syscall(SYS_getppid);  // (the next round may find everything as a system call left it)
    atomic_store_explicit(&ack[id], g, memory_order_release);
  }
  return 0;
}
// maps, writes, protects and unmaps memory of its own all the time, and looks after it
static void *Churn(void *arg) {
  uint64_t me = (uint64_t)(intptr_t)arg << 56, n = 0;
  char *room = mmap(0, 32 * 4096, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  while (!stop) {  // (at fixed places: what main unmaps must stay unmapped)
    size_t z = (1 + n * 7 % 29) * 4096, i;
    char *m = mmap(room + n % 3 * 4096, z, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
    if (m == MAP_FAILED) abort();
    ++n;
    for (i = 0; i < z; i += 256) {
      if (*(u *)(m + i)) atomic_fetch_add(&churn, 1);  // not zero: somebody else's
      *(u *)(m + i) = me | n << 20 | i;
    }
    if (n % 3 == 0) mprotect(m, z, PROT_READ);
    for (int k = 0; k < 4; ++k)
      for (i = 0; i < z; i += 256)
        if (*(u *)(m + i) != (me | n << 20 | i)) atomic_fetch_add(&churn, 1);
    munmap(m, z);
  }
  return 0;
}
int main(int argc, char **argv) {
  pthread_t t[W], c;
  struct timespec a, b;
  struct sigaction sa = {.sa_sigaction = OnSegv, .sa_flags = SA_SIGINFO | SA_NODEFER};
  const int RW = PROT_READ | PROT_WRITE, AN = MAP_PRIVATE | MAP_ANONYMOUS;
  int i, g, k, fd;
  if (argc > 1) R = atoi(argv[1]);
  sigaction(SIGSEGV, &sa, 0);
  at = mmap(0, P * 4096, RW, AN, -1, 0);
  other = mmap(0, P * 4096, RW, AN, -1, 0);
  char *tmp = mmap(0, P * 4096, RW, AN, -1, 0);
  char name[] = "/tmp/remapXXXXXX";
  fd = mkstemp(name);
  unlink(name);
  pthread_barrier_init(&bar, 0, W + 1);
  clock_gettime(CLOCK_MONOTONIC, &a);
  for (i = 0; i < W; ++i) pthread_create(t + i, 0, Use, (void *)(intptr_t)i);
  pthread_create(&c, 0, Churn, (void *)9);
  for (g = 1; g <= R; ++g) {
    uint64_t v = (uint64_t)g << 32;
    k = g / 2 % KINDS;
    switch (k) {
      case NEWMAP:
        if (mmap(at, P * 4096, RW, AN | MAP_FIXED, -1, 0) != at) abort();
        Fill(at, v);
        break;
      case NEWFILE:
        if (mmap(tmp, P * 4096, RW, AN | MAP_FIXED, -1, 0) != tmp) abort();
        Fill(tmp, v);
        if (pwrite(fd, tmp, P * 4096, 0) != P * 4096) abort();
        if (mmap(at, P * 4096, RW, MAP_PRIVATE | MAP_FIXED, fd, 0) != at) abort();
        break;
      case READONLY:
        if (mmap(at, P * 4096, RW, AN | MAP_FIXED, -1, 0) != at) abort();
        Fill(at, v);
        if (mprotect(at, P * 4096, PROT_READ)) abort();
        break;
      case NOACCESS:
        if (mmap(at, P * 4096, RW, AN | MAP_FIXED, -1, 0) != at) abort();
        if (mprotect(at, P * 4096, PROT_NONE)) abort();
        break;
      case UNMAPPED:
        if (munmap(at, P * 4096)) abort();
        break;
      case EMPTIED:
        if (mmap(at, P * 4096, RW, AN | MAP_FIXED, -1, 0) != at) abort();
        Fill(at, v);
        if (madvise(at, P * 4096, MADV_DONTNEED)) abort();
        break;
      case MOVED:
        if (mmap(tmp, P * 4096, RW, AN | MAP_FIXED, -1, 0) != tmp) abort();
        Fill(tmp, v);
        if (mremap(tmp, P * 4096, P * 4096, MREMAP_MAYMOVE | MREMAP_FIXED, other) != other) abort();
        break;
    }
    Tell(g);
    for (i = 0; i < W; ++i)
      while (atomic_load_explicit(&ack[i], memory_order_acquire) != g) sched_yield();
  }
  stop = 1;
  for (i = 0; i < W; ++i) pthread_join(t[i], 0);
  pthread_join(c, 0);
  clock_gettime(CLOCK_MONOTONIC, &b);
  printf("rounds %d, wrong %ld, churn %ld, faults %ld\n", R, wrong, churn, faults);
  for (k = 0; k < KINDS; ++k) if (bad[k]) printf("  %s: %ld\n", kName[k], bad[k]);
  fprintf(stderr, "T wrong %ld churn %ld faults %ld work %.2f\n", (long)wrong, (long)churn, (long)faults,
          b.tv_sec - a.tv_sec + (b.tv_nsec - a.tv_nsec) / 1e9);
  return 0;
}
