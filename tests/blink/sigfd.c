// signalfd: readiness through poll, a record per signal, EAGAIN when drained, delivery of what
// is unblocked unread, and a forked child that has its own.
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <sys/signalfd.h>
#include <sys/wait.h>
#include <unistd.h>
static volatile int handled;
static void on(int s) { handled = s; }
static int ready(int fd) { struct pollfd p = {fd, POLLIN}; int r; while ((r = poll(&p, 1, 0)) == -1 && errno == EINTR) {} return r; }
int main(void) {
  sigset_t s; struct signalfd_siginfo si[2]; int st, n;
  signal(SIGUSR2, on);
  sigemptyset(&s), sigaddset(&s, SIGURG), sigaddset(&s, SIGUSR1), sigaddset(&s, SIGUSR2);
  sigprocmask(SIG_BLOCK, &s, 0);
  int fd = signalfd(-1, &s, SFD_NONBLOCK | SFD_CLOEXEC);
  printf("idle %d", ready(fd));
  kill(getpid(), SIGURG); printf(" ready %d", ready(fd));
  n = read(fd, si, sizeof(si)); printf(" read %d sig %d", n, si[0].ssi_signo);
  n = read(fd, si, sizeof(si)); printf(" again %d", n == -1 && errno == EAGAIN);
  signal(SIGUSR1, SIG_DFL); kill(getpid(), SIGUSR1); kill(getpid(), SIGURG);
  n = read(fd, si, sizeof(si)); printf(" two %d", n / 128);
  kill(getpid(), SIGUSR2); sigprocmask(SIG_UNBLOCK, &s, 0); printf(" handler %d", handled == SIGUSR2);
  sigprocmask(SIG_BLOCK, &s, 0); fflush(stdout);
  if (!fork()) { kill(getpid(), SIGURG); _exit(ready(fd) == 1 && read(fd, si, 128) == 128 ? 7 : 1); }
  wait(&st); printf(" child %d parent idle %d\n", WEXITSTATUS(st), ready(fd));
  return 0;
}
