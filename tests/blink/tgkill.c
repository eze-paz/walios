// tgkill() of a thread in another process: it runs the handler in that thread, whatever the thread
// does. Prints "<case> ok" per case, as real Linux. (Wine's server suspends its clients' threads so.)
#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static int up[2], never[2], mode, tomain;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static volatile int stop;
static __thread int mine;

static void on(int sig) {
  int got[2] = {(int)syscall(SYS_gettid), mine};
  write(up[1], got, sizeof got);
}
static void *run(void *arg) {
  int tid = syscall(SYS_gettid);
  struct timespec t = {1000, 0};
  char c;
  mine = 1;
  write(up[1], &tid, sizeof tid);
  if (mode == 0) for (;;) nanosleep(&t, 0);
  if (mode == 1) pthread_mutex_lock(&lock);
  if (mode == 2) for (;;) read(never[0], &c, 1);
  if (mode == 3) while (!stop) ;
  if (mode == 4) { sigset_t s; sigfillset(&s); sigdelset(&s, SIGUSR1); for (;;) sigsuspend(&s); }
  return 0;
}
static void *idle(void *arg) {
  for (;;) pause();
}
int main(void) {
  static const char *name[] = {"sleep", "lock", "read", "compute", "sigsuspend"};
  int i, j, k, pid, tid, got[2], bad = 0;
  signal(SIGALRM, SIG_DFL);
  for (i = 0; i < 10; ++i) {
    mode = i % 5; tomain = i > 4;   // the thread is the process's second, then its first
    pipe(up); pipe(never);
    if (!(pid = fork())) {
      pthread_t t;
      struct sigaction a;
      memset(&a, 0, sizeof a);
      a.sa_handler = on; a.sa_flags = SA_RESTART;
      sigaction(SIGUSR1, &a, 0);
      alarm(20);
      if (!tomain) pthread_mutex_lock(&lock);
      pthread_create(&t, 0, tomain ? idle : run, 0);
      if (tomain) {
        if (mode == 1) { pthread_mutex_lock(&lock); }
        run(0);
      }
      for (;;) pause();
    }
    alarm(20);
    read(up[0], &tid, sizeof tid);
    for (j = k = 0; j < 20; ++j) {
      if (j < 3) usleep(100000);
      if (syscall(SYS_tgkill, pid, tid, SIGUSR1)) { printf("%s%s: %s\n", tomain ? "main " : "", name[mode], strerror(errno)); break; }
      if (read(up[0], got, sizeof got) == sizeof got && got[0] == tid && got[1]) ++k;
    }
    printf("%s%s %s", tomain ? "main " : "", name[mode], k == 20 ? "ok" : "WRONG");
    printf(", probe %d", (int)syscall(SYS_tgkill, pid, tid, 0));
    printf(", none %d\n", syscall(SYS_tgkill, pid, tid + 12345, 0) == -1 && errno == ESRCH);
    fflush(stdout);
    bad += k != 20;
    kill(pid, SIGKILL); waitpid(pid, 0, 0);
    close(up[0]); close(up[1]); close(never[0]); close(never[1]);
  }
  return bad;
}
