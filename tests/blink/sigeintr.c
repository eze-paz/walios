// pthread_kill() wakes a thread out of a blocking call: EINTR (no SA_RESTART), or it goes on
// waiting (SA_RESTART) with the handler run.
#define _GNU_SOURCE
#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <semaphore.h>
#include <signal.h>
#include <stdio.h>
#include <sys/epoll.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>
static volatile int hits, done, res, err;
static int p[2], s[2], ep; static sem_t sem;
static void h(int sig) { (void)sig; hits++; }
static const char *name[] = {"read pipe", "read socket", "poll", "epoll", "nanosleep", "sem_wait", "sigsuspend", "pause"};
static void *thr(void *a) {
  char c; struct pollfd q = {p[0], POLLIN}; struct timespec t = {3, 0}; struct epoll_event e; sigset_t none; sigemptyset(&none);
  errno = 0;
  switch ((int)(long)a) {
    case 0: res = read(p[0], &c, 1); break;
    case 1: res = recv(s[0], &c, 1, 0); break;
    case 2: res = poll(&q, 1, 3000); break;
    case 3: res = epoll_wait(ep, &e, 1, 3000); break;
    case 4: res = nanosleep(&t, 0); break;
    case 5: res = sem_wait(&sem); break;
    case 6: res = sigsuspend(&none); break;
    case 7: res = pause(); break;
  }
  err = errno; done = 1; return 0;
}
int main(void) {
  struct epoll_event e = {.events = EPOLLIN};
  if (pipe(p) || socketpair(AF_UNIX, SOCK_STREAM, 0, s)) return 1;
  ep = epoll_create1(0); epoll_ctl(ep, EPOLL_CTL_ADD, p[0], &e); sem_init(&sem, 0, 0);
  setvbuf(stdout, 0, _IONBF, 0);
  for (int restart = 0; restart < 2; restart++)
    for (long k = 0; k < (restart ? 2 : 8); k++) {
      struct sigaction sa = {.sa_handler = h, .sa_flags = restart ? SA_RESTART : 0}; pthread_t t; char c;
      sigaction(SIGRTMIN + 5, &sa, 0); hits = done = 0;
      pthread_create(&t, 0, thr, (void *)k); usleep(100000);
      pthread_kill(t, SIGRTMIN + 5);
      for (int i = 0; i < 100 && !done; i++) usleep(10000);
      printf("%s%s: hits %d done %d", name[k], restart ? ", restart" : "", hits, done);
      if (done) printf(" %d %s", res, err == EINTR ? "EINTR" : "?");
      printf("\n");
      if (!done) { if (k == 0 || (k > 1 && k < 4)) { write(p[1], "x", 1); } else if (k == 1) write(s[1], "x", 1); else if (k == 5) sem_post(&sem); else if (k > 5) return 1; }
      pthread_join(t, 0); if (k > 1 && k < 4 && !err) read(p[0], &c, 1);
    }
  return 0;
}
