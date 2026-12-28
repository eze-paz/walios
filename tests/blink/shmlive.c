// Memory shared by two processes is the same memory: a store by one is seen by the other while
// neither makes a system call, atomics add up, and a futex wakes the other process.
// One line per way to share: 1 = the child saw the parent's store, 1 = the parent saw the child's, + = the counter is
// right (natively all 11+). Every wait has a limit, so a kind that is not live says so.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/shm.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define SIZE 65536
struct S { _Atomic int go, back, count; int pad[13]; pthread_mutex_t mu; pthread_cond_t cv; int turn; };

static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
// no system call for a million looks at a time (the clock may be one)
static int see(_Atomic int *p, int want) {
  for (double end = now() + 4; now() < end;)
    for (int i = 0; i < 1000000; ++i) if (*p == want) return 1;
  return 0;
}

enum { ANON, FILE_BOTH, FILE_INHERIT, MEMFD, SHM_OPEN, SYSV, KINDS };
static const char *names[] = {"anon", "file", "file-fork", "memfd", "shm_open", "sysv"};
static int fd = -1, id = -1;

static struct S *map(int kind) {
  if (kind == SYSV) { void *p = shmat(id, 0, 0); return p == (void *)-1 ? 0 : p; }
  void *p = mmap(0, SIZE, PROT_READ | PROT_WRITE, MAP_SHARED | (kind == ANON ? MAP_ANONYMOUS : 0), kind == ANON ? -1 : fd, 0);
  return p == MAP_FAILED ? 0 : p;
}
static int setup(int kind) {
  if (kind == FILE_BOTH || kind == FILE_INHERIT) fd = open("/tmp/shmlive", O_RDWR | O_CREAT | O_TRUNC, 0600);
  if (kind == MEMFD) fd = memfd_create("shmlive", 0);
  if (kind == SHM_OPEN) fd = shm_open("/shmlive", O_RDWR | O_CREAT | O_TRUNC, 0600);
  if (kind == SYSV) return id = shmget(IPC_PRIVATE, SIZE, IPC_CREAT | 0600);
  return kind == ANON ? 0 : fd == -1 ? -1 : ftruncate(fd, SIZE);
}

static int child(struct S *s, int adds) {
  int seen = see(&s->go, 1);
  s->back = seen ? 7 : 8;
  for (int i = 0; i < adds; ++i) __asm__ volatile("lock incl %0" : "+m"(s->count));
  return seen;
}

int main(void) {
  setvbuf(stdout, 0, _IOLBF, 0);
  for (int kind = 0; kind < KINDS; ++kind) {
    fd = id = -1;
    if (setup(kind) == -1) { printf("%s: setup %s\n", names[kind], strerror(errno)); continue; }
    int early = kind == ANON || kind == FILE_INHERIT, st = 0, adds = 50000;
    struct S *s = early ? map(kind) : 0;
    pid_t pid = fork();
    if (!pid) { if (!s) s = map(kind); _exit(s ? child(s, adds) : 9); }
    if (!s) s = map(kind);
    if (!s) { printf("%s: map %s\n", names[kind], strerror(errno)); waitpid(pid, &st, 0); continue; }
    usleep(100000);
    s->go = 1;
    int back = see(&s->back, 7);
    for (int i = 0; i < adds; ++i) __asm__ volatile("lock incl %0" : "+m"(s->count));
    waitpid(pid, &st, 0);
    printf("%s %d%d%s\n", names[kind], WEXITSTATUS(st), back, s->count == 2 * adds ? "+" : "-");
    if (kind == SYSV) shmctl(id, IPC_RMID, 0);
    if (fd != -1) close(fd);
  }
  // a lock and a condition shared by two processes (futexes)
  struct S *s = map(ANON);
  pthread_mutexattr_t ma; pthread_condattr_t ca;
  pthread_mutexattr_init(&ma); pthread_mutexattr_setpshared(&ma, PTHREAD_PROCESS_SHARED); pthread_mutex_init(&s->mu, &ma);
  pthread_condattr_init(&ca); pthread_condattr_setpshared(&ca, PTHREAD_PROCESS_SHARED); pthread_cond_init(&s->cv, &ca);
  pid_t pid = fork();
  int me = !pid, ok = 1;
  for (int i = 0; i < 100 && ok; ++i) {
    struct timespec t; clock_gettime(CLOCK_REALTIME, &t); t.tv_sec += 4;
    pthread_mutex_lock(&s->mu);
    while (s->turn % 2 != me && ok) if (pthread_cond_timedwait(&s->cv, &s->mu, &t)) ok = 0;
    if (ok) s->turn++;
    pthread_cond_signal(&s->cv);
    pthread_mutex_unlock(&s->mu);
  }
  if (me) _exit(ok);
  int st = 0; waitpid(pid, &st, 0);
  printf("lock %d%d %d\n", ok, WEXITSTATUS(st), s->turn);
}
