// A signal that comes at any moment before epoll_wait sleeps must end it with EINTR or be seen before it (epoll_pwait with
// the signal blocked outside the wait: none may be lost), and epoll_wait's own mask change must not leak.
#include <stdio.h>
#include <signal.h>
#include <errno.h>
#include <unistd.h>
#include <time.h>
#include <sys/epoll.h>
#include <sys/wait.h>
static volatile sig_atomic_t hits;
static void on(int s) { hits++; }
static double ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
int main(void) {
  struct sigaction a = { 0 }; sigset_t b, none, now; struct epoll_event e; int ep = epoll_create1(0), i, lost = 0, bad = 0, go[2], st; char c;
  a.sa_handler = on; sigaction(SIGUSR1, &a, 0); sigemptyset(&none); sigemptyset(&b); sigaddset(&b, SIGUSR1);
  if (pipe(go)) return 1;
  sigprocmask(SIG_BLOCK, &b, 0);
  int parent = getpid(), k = fork();
  if (!k) { close(go[1]); while (read(go[0], &c, 1) == 1) { for (volatile int j = 0; j < (c & 63) * 400; j++); kill(parent, SIGUSR1); } return 0; }
  close(go[0]);
  for (i = 0; i < 300; i++) { int h = hits; c = i; if (write(go[1], &c, 1) != 1) return 2;
    double t = ms(); int r = epoll_pwait(ep, &e, 1, 1500, &none);
    if (r != -1 || errno != EINTR || hits != h + 1) bad++;
    if (ms() - t > 1000) { lost++; break; }
    sigprocmask(SIG_BLOCK, 0, &now); if (!sigismember(&now, SIGUSR1)) return 3; }
  close(go[1]); waitpid(k, &st, 0);
  printf("epsig: %d rounds, lost %d, wrong %d\n", i, lost, bad); return lost || bad;
}
