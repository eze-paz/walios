// Forks while other threads run new code: the child's copy of their memory is caught in the middle
// of their work, and the child must not depend on it. (Blink's child freed what those threads had:
// now and then a block twice, which ended it with a trap. Go's build tool lost compilers that way.)
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

static volatile int stop;
static void *busy(void *arg) {
  enum { PAGES = 16, EACH = 32 };
  // mov ecx, 2500; 1: dec ecx; jnz 1b; ret: a loop hot enough to be translated, at ever new places
  static const unsigned char code[] = {0xb9, 0xc4, 0x09, 0, 0, 0xff, 0xc9, 0x75, 0xfc, 0xc3};
  struct stat st;
  char *names = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  char *path = strcpy(names + 4094, "/tmp");   // (over two pages: the emulator copies it, and frees the copy after the call)
  while (!stop) {
    unsigned char *p = mmap(0, PAGES * 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    for (int i = 0; i < PAGES * 4096; i += EACH) memcpy(p + i, code, sizeof code);
    for (int i = 0; i < PAGES * 4096 && !stop; i += EACH) ((void (*)(void))(p + i))(), stat(path, &st);
    munmap(p, PAGES * 4096);
  }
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
