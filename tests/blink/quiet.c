// A server that waits on many quiet pipes with epoll and answers one client (what Wine's server does):
// the time per answer must not grow with the number of calls made before. quiet [pipes] [answers per round]
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#include <time.h>
#include <sys/epoll.h>
#include <sys/wait.h>
static double us(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e6 + t.tv_nsec / 1e3; }
int main(int c, char **v) {
  int quiet = c > 1 ? atoi(v[1]) : 100, n = c > 2 ? atoi(v[2]) : 2000, req[2], rep[2], i, r, q[2], ep, first = -1; char b;
  struct epoll_event e = { EPOLLIN }, got[128];
  if (pipe(req) || pipe(rep)) return 1;
  if (!fork()) {            // the server
    close(req[1]); ep = epoll_create1(0); e.data.fd = req[0]; epoll_ctl(ep, EPOLL_CTL_ADD, req[0], &e);
    for (i = 0; i < quiet; i++) { if (pipe(q)) return 2; e.data.fd = q[0]; epoll_ctl(ep, EPOLL_CTL_ADD, q[0], &e); if (first < 0) first = q[1]; }
    for (;;) { int k = epoll_wait(ep, got, 128, 15000); if (k <= 0) return 3;
      for (i = 0; i < k; i++) { if (got[i].data.fd != req[0]) return 4;
        if (read(req[0], &b, 1) != 1) {   // the client left: a quiet pipe that speaks at last is heard, once
          epoll_ctl(ep, EPOLL_CTL_DEL, req[0], 0); if (quiet && (write(first, "x", 1) != 1 || epoll_wait(ep, got, 128, 1000) != 1)) return 5;
          return 0; }
        if (write(rep[1], &b, 1) != 1) return 6; } }
  }
  close(req[0]);
  for (r = 0; r < 5; r++) { double t = us(); for (i = 0; i < n; i++) if (write(req[1], "a", 1) != 1 || read(rep[0], &b, 1) != 1) return 7;
    printf("%d quiet pipes, round %d: %.0f us per answer\n", quiet, r, (us() - t) / n); fflush(stdout); }
  close(req[1]); wait(&r); printf(r ? "quiet BAD %x\n" : "quiet ok\n", r); return !!r;
}
