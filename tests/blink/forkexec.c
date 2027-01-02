// A program with busy threads starts others, as Go's build tool does: fork, move descriptors, exec.
// A child that stops on the way says where: it writes a letter for each step.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static volatile int stop;
static void *code(void *arg) {
  static const unsigned char loop[] = {0xb9, 0xc4, 0x09, 0, 0, 0xff, 0xc9, 0x75, 0xfc, 0xc3};
  // (new code for as long as it forks would fill the memory)
  for (int round = 0; round < 100 && !stop; ++round) {
    unsigned char *p = mmap(0, 65536, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    for (int i = 0; i < 65536; i += 64) memcpy(p + i, loop, sizeof loop);
    for (int i = 0; i < 65536 && !stop; i += 64) ((void (*)(void))(p + i))();
    munmap(p, 65536), usleep(50000);
  }
  return 0;
}
static void *files(void *arg) {
  char name[64], b[4096];
  struct stat st;
  sprintf(name, "/tmp/fe%ld", (long)arg);
  while (!stop) {
    int fd = open(name, O_RDWR | O_CREAT | O_CLOEXEC, 0600);
    if (fd < 0) continue;
    if (write(fd, b, sizeof b) < 0) continue;
    fcntl(fd, F_GETFL), fstat(fd, &st), lseek(fd, 0, SEEK_SET);
    char *p = mmap(0, 4096, PROT_READ, MAP_PRIVATE, fd, 0);
    if (p != MAP_FAILED) *(volatile char *)p, munmap(p, 4096);
    close(fd);
  }
  return 0;
}
static void *none(void *arg) { return 0; }
static void *threads(void *arg) {
  pthread_t t;
  while (!stop) if (!pthread_create(&t, 0, none, 0)) pthread_join(t, 0);
  return 0;
}
static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + t.tv_nsec / 1e9;
}
int main(int argc, char **argv) {
  enum { FORKS = 400 };
  if (argc > 1) return 7;
  setvbuf(stdout, 0, _IONBF, 0);
  pthread_t t[5];
  pthread_create(t, 0, code, 0), pthread_create(t + 1, 0, code, 0);
  pthread_create(t + 2, 0, files, (void *)1), pthread_create(t + 3, 0, files, (void *)2);
  pthread_create(t + 4, 0, threads, 0);
  int i, st, bad = 0, hung = 0;
  double slow = 0, begin = now();
  for (i = 0; i < FORKS && hung < 3 && now() - begin < 120; ++i) {
    int p[2], n = 0;
    char step[32] = "";
    if (pipe2(p, O_CLOEXEC)) return perror("pipe2"), 1;
    double t0 = now();
    pid_t c = fork();
    if (!c) {
      char *a[] = {argv[0], "child", 0};
      write(p[1], "f", 1);
      int nul = open("/dev/null", O_RDWR);
      write(p[1], "o", 1);
      dup2(nul, 0);
      write(p[1], "d", 1);
      fcntl(0, F_SETFD, 0);
      write(p[1], "s", 1);
      close(nul);
      write(p[1], "c", 1);
      execv(argv[0], a);
      _exit(1);
    }
    close(p[1]);
    for (;;) {
      struct pollfd q = {p[0], POLLIN};
      int r = poll(&q, 1, 20000);
      if (!r) {
        ++hung, printf("fork %d: child stopped for 20 s after '%s'\n", i, step);
        kill(c, SIGKILL);
        break;
      }
      if (r < 0) continue;
      r = read(p[0], step + n, sizeof step - 1 - n);
      if (r <= 0) break;
      step[n += r] = 0;
    }
    close(p[0]);
    if (waitpid(c, &st, 0) != c || !WIFEXITED(st) || WEXITSTATUS(st) != 7) ++bad;
    if (now() - t0 > slow) slow = now() - t0;
  }
  stop = 1;
  for (i = 0; i < 5; ++i) pthread_join(t[i], 0);
  fprintf(stderr, "T %d forks, %.1f s, slowest %.1f s\n", i, now() - begin, slow);
  printf("%d children ended badly, %d hung\n", bad, hung);
  return !!bad;
}
