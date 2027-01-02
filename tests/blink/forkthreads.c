// Forks while other threads run: the child's copy of their memory is caught in the middle of their
// work, and the child must not depend on it. (Blink freed what those threads had: now and then a
// block twice, and the child ended with a trap. Go's build tool lost a compiler that way.)
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

static volatile int stop;
static void *busy(void *arg) {
  struct stat st;
  char path[300];
  memset(path, '/', sizeof path), strcpy(path + 200, "tmp");   // (a path is copied by the emulator, and freed after the call)
  while (!stop) stat(path, &st), access(path, R_OK);
  return 0;
}
int main(void) {
  enum { THREADS = 3, FORKS = 400 };
  pthread_t t[THREADS];
  int i, st, bad = 0;
  for (i = 0; i < THREADS; ++i) pthread_create(t + i, 0, busy, 0);
  for (i = 0; i < FORKS; ++i) {
    pid_t p = fork();
    if (!p) _exit(7);
    if (p < 0 || waitpid(p, &st, 0) != p || !WIFEXITED(st) || WEXITSTATUS(st) != 7) ++bad;
  }
  stop = 1;
  for (i = 0; i < THREADS; ++i) pthread_join(t[i], 0);
  printf("%d of %d children ended badly\n", bad, FORKS);
  return !!bad;
}
