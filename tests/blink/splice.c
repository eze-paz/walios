// splice() through a pipe loses nothing, and what stat says about devices.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <sys/wait.h>
#include <unistd.h>
#define N 1000003
static unsigned char b[N], r[N + 1];
int main(void) {
  int p[2], s[2], st, i, f = open("/tmp/spl", O_RDWR | O_CREAT | O_TRUNC, 0600);
  long got = 0, n, in = 0; loff_t off = 7;
  for (i = 0; i < N; ++i) b[i] = i * 2654435761u >> 13;
  if (write(f, b, N) != N || pipe2(p, O_NONBLOCK) || socketpair(AF_UNIX, SOCK_STREAM, 0, s)) return 1;
  fflush(stdout);
  if (!fork()) {  // file -> pipe -> socket, all without waiting, as Go's io.Copy does it
    fcntl(s[1], F_SETFL, O_NONBLOCK); close(s[0]);
    for (;;) {
      n = splice(f, &off, p[1], 0, 65536, SPLICE_F_NONBLOCK);
      if (n > 0) in += n; else if (n == 0 && !in) break; else if (n < 0 && errno != EAGAIN) _exit(2);
      while (in) {
        n = splice(p[0], 0, s[1], 0, in, SPLICE_F_NONBLOCK);
        if (n > 0) in -= n; else if (n < 0 && errno == EAGAIN) { struct pollfd q = {s[1], POLLOUT}; poll(&q, 1, 100); } else _exit(3);
      }
    }
    _exit(off == N ? 0 : 4);
  }
  close(s[1]);
  while ((n = read(s[0], r + got, N + 1 - got)) > 0) got += n;
  wait(&st);
  for (n = 0; n < got && r[n] == b[n + 7];) ++n;
  printf("rc %d got %ld same %ld", WEXITSTATUS(st), got, n);
  printf(" two files %d", splice(f, 0, f, 0, 10, 0) == -1 && errno == EINVAL);
  if (write(p[1], "abc", 3) != 3) return 1;
  int nul = open("/dev/null", O_WRONLY); struct stat a, c;
  printf(" null %ld\n", (long)splice(p[0], 0, nul, 0, 100, SPLICE_F_NONBLOCK));
  const char *d[] = {"/dev/null", "/dev/zero", "/dev/full", "/dev/urandom", "/dev/shm", "/tmp"};
  for (i = 0; i < 6; ++i) { int e = lstat(d[i], &a); printf("%s %d %o %d:%d\n", d[i], e, a.st_mode, major(a.st_rdev), minor(a.st_rdev)); }
  fstat(nul, &c); lstat(d[0], &a); printf("same file %d", a.st_dev == c.st_dev && a.st_ino == c.st_ino);
  lstat(d[1], &a); printf(" other %d\n", a.st_dev == c.st_dev && a.st_ino == c.st_ino);
  return 0;
}
