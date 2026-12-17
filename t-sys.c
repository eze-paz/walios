/* Direct system call tests, built for both of walios's layouts (t-sys-cc.mjs): each checks the values inside the structs, not only the return.
   No plain fork here (that needs Asyncify): a second process is this program started again with an argument. */
#include <errno.h>
#include <dirent.h>
#include <fcntl.h>
#include <mqueue.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <semaphore.h>
#include <setjmp.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/file.h>
#include <sys/inotify.h>
#include <sys/ioctl.h>
#include <sys/ipc.h>
#include <sys/mman.h>
#include <sys/msg.h>
#include <sys/prctl.h>
#include <sys/random.h>
#include <sys/resource.h>
#include <sys/select.h>
#include <sys/sem.h>
#include <sys/sendfile.h>
#include <sys/shm.h>
#include <sys/signalfd.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/syscall.h>
#include <sys/sysinfo.h>
#include <sys/sysmacros.h>
#include <sys/time.h>
#include <sys/timerfd.h>
#include <sys/times.h>
#include <sys/timex.h>
#include <sys/uio.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <sys/xattr.h>
#include <time.h>
#include <unistd.h>
#include <utime.h>
#include <netinet/in.h>
#include <net/if.h>
#define STATX_BASIC_STATS 0x7ff   /* this musl has no statx() */
struct stx_ts { long long tv_sec; unsigned tv_nsec; int pad; };
struct statx { unsigned stx_mask, stx_blksize; unsigned long long stx_attributes; unsigned stx_nlink, stx_uid, stx_gid; unsigned short stx_mode, pad1; unsigned long long stx_ino, stx_size, stx_blocks, stx_attributes_mask;
  struct stx_ts stx_atime, stx_btime, stx_ctime, stx_mtime; unsigned stx_rdev_major, stx_rdev_minor, stx_dev_major, stx_dev_minor; unsigned long long pad2[14]; };
static int statx(int d, const char *p, int f, unsigned m, struct statx *x) { return syscall(SYS_statx, d, p, f, m, x); }
extern char **environ;
static int pass, total; static char *self;
#define T(name, cond) do { errno = 0; total++; if (cond) pass++; else printf("FAIL %s:%d %s (errno %d %s)\n", __func__, __LINE__, name, errno, strerror(errno)); } while (0)
static long ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000L + t.tv_nsec / 1000000; }
static pid_t start(const char *what, const char *a) { char *v[] = { self, (char *)what, (char *)a, 0 }; pid_t p = vfork(); if (!p) { execve("/proc/self/exe", v, environ); _exit(127); } return p; }
static int ended(pid_t p) { int s = -1; waitpid(p, &s, 0); return WIFEXITED(s) ? WEXITSTATUS(s) : 1000 + WTERMSIG(s); }

static volatile int gs, gcode, gval, gpid, gn;
static void on_info(int s, siginfo_t *i, void *c) { gs = s; gcode = i->si_code; gval = i->si_value.sival_int; gpid = i->si_pid; gn++; }
static volatile int cst, cpid, ccode, csig;
static void on_chld(int s, siginfo_t *i, void *c) { cst = i->si_status; cpid = i->si_pid; ccode = i->si_code; csig = i->si_signo; }
static void t_siginfo(void) {
  struct sigaction a = { .sa_sigaction = on_info, .sa_flags = SA_SIGINFO }; sigemptyset(&a.sa_mask);
  T("sigaction", !sigaction(SIGUSR1, &a, 0)); T("kill", !kill(getpid(), SIGUSR1));
  T("si_code SI_USER", gs == SIGUSR1 && gcode == SI_USER && gpid == getpid());
  union sigval v = { .sival_int = 4711 }; T("sigqueue", !sigqueue(getpid(), SIGUSR1, v)); T("si_value", gcode == SI_QUEUE && gval == 4711);
  a.sa_sigaction = on_chld; sigaction(SIGCHLD, &a, 0); pid_t p = start("exit", "9"); T("spawn", p > 0); T("exit code", ended(p) == 9);
  T("SIGCHLD siginfo", csig == SIGCHLD && cst == 9 && cpid == p && ccode == CLD_EXITED); signal(SIGCHLD, SIG_DFL);
  T("SIG_IGN", signal(SIGPIPE, SIG_IGN) == SIG_DFL && !raise(SIGPIPE) && signal(SIGPIPE, SIG_DFL) == SIG_IGN); signal(SIGCHLD, SIG_IGN); p = start("exit", "1"); T("no zombie with SIGCHLD ignored", waitpid(p, 0, 0) == -1 && errno == ECHILD); signal(SIGCHLD, SIG_DFL);
  struct sigaction o; a.sa_sigaction = on_info; a.sa_flags = SA_SIGINFO | SA_RESTART; sigaddset(&a.sa_mask, SIGUSR2); sigaction(SIGUSR1, &a, 0);
  T("sigaction reads back", !sigaction(SIGUSR1, 0, &o) && o.sa_sigaction == on_info && (o.sa_flags & (SA_SIGINFO | SA_RESTART)) == (SA_SIGINFO | SA_RESTART) && sigismember(&o.sa_mask, SIGUSR2) && !sigismember(&o.sa_mask, SIGTERM));
  stack_t ss = { .ss_sp = malloc(16384), .ss_size = 16384 }, old; T("sigaltstack", !sigaltstack(&ss, 0) && !sigaltstack(0, &old) && old.ss_sp == ss.ss_sp && old.ss_size == 16384);
}
static void t_waitid(void) {
  pid_t p = start("exit", "5"); siginfo_t i; memset(&i, 0x55, sizeof i); T("waitid", !waitid(P_PID, p, &i, WEXITED | WNOWAIT));
  T("waitid siginfo", i.si_signo == SIGCHLD && i.si_code == CLD_EXITED && i.si_status == 5 && i.si_pid == p && i.si_uid == getuid());
  struct rusage ru; memset(&ru, 0x55, sizeof ru); int st;
  T("wait4 rusage", wait4(p, &st, 0, &ru) == p && WEXITSTATUS(st) == 5 && ru.ru_utime.tv_sec < 100 && ru.ru_utime.tv_usec < 1000000 && ru.ru_maxrss >= 0 && ru.ru_maxrss < 1L << 30 && ru.ru_nivcsw >= 0 && ru.ru_nivcsw < 100000);
}
static pthread_barrier_t bar; static volatile int tgot, mgot, tmask; static pthread_t th_main;
static void on_tgt(int s) { if (pthread_equal(pthread_self(), th_main)) mgot++; else tgot++; }
static void *masker(void *x) {
  sigset_t s, o; sigemptyset(&s); pthread_sigmask(SIG_SETMASK, 0, &o); tmask = sigismember(&o, SIGUSR2); sigaddset(&s, SIGUSR2); pthread_sigmask(SIG_UNBLOCK, &s, 0);
  pthread_barrier_wait(&bar); for (int i = 0; i < 200 && !tgot; i++) usleep(5000); pthread_barrier_wait(&bar); return 0; }
static void t_threadmask(void) {
  th_main = pthread_self(); pthread_barrier_init(&bar, 0, 2); signal(SIGUSR2, on_tgt); sigset_t s, o; sigemptyset(&s); sigaddset(&s, SIGUSR2);
  T("block in main", !pthread_sigmask(SIG_BLOCK, &s, 0)); pthread_t t; T("create", !pthread_create(&t, 0, masker, 0)); pthread_barrier_wait(&bar);
  T("main still blocks it", !pthread_sigmask(SIG_SETMASK, 0, &o) && sigismember(&o, SIGUSR2)); T("kill process", !kill(getpid(), SIGUSR2)); pthread_barrier_wait(&bar);
  T("new thread inherits the mask", tmask == 1); T("the thread that allows it gets it", tgot == 1 && mgot == 0); pthread_join(t, 0);
  raise(SIGUSR2); sigset_t pe; T("sigpending", !sigpending(&pe) && sigismember(&pe, SIGUSR2) && !sigismember(&pe, SIGUSR1)); int g = 0; T("sigwait", !sigwait(&s, &g) && g == SIGUSR2);
  siginfo_t i; struct timespec ts = { 0, 60000000 }; long t0 = ms(); T("sigtimedwait times out", sigtimedwait(&s, &i, &ts) == -1 && errno == EAGAIN && ms() - t0 >= 50);
  union sigval v = { .sival_int = 99 }; sigqueue(getpid(), SIGUSR2, v); ts.tv_sec = 2; T("sigtimedwait", sigtimedwait(&s, &i, &ts) == SIGUSR2 && i.si_value.sival_int == 99 && i.si_code == SI_QUEUE);
  pthread_sigmask(SIG_UNBLOCK, &s, 0);
}
static void *later(void *fd) { usleep(60000); write((int)(size_t)fd, "x", 1); return 0; }
static void *poker(void *t) { usleep(80000); pthread_kill(*(pthread_t *)t, SIGUSR1); return 0; }
static void t_ppoll(void) {
  int p[2]; pipe(p); struct pollfd f = { p[0], POLLIN, 0 }; struct timespec ts = { 0, 120000000 }; long t0 = ms();
  T("ppoll timeout", ppoll(&f, 1, &ts, 0) == 0 && ms() - t0 >= 110 && ms() - t0 < 1500); t0 = ms(); T("poll timeout", poll(&f, 1, 70) == 0 && ms() - t0 >= 65);
  pthread_t t; pthread_create(&t, 0, later, (void *)(size_t)p[1]); ts.tv_sec = 3; T("ppoll wakes", ppoll(&f, 1, &ts, 0) == 1 && f.revents == POLLIN); pthread_join(t, 0); char c; read(p[0], &c, 1);
  sigset_t none, all, old; sigemptyset(&none); sigfillset(&all); struct sigaction a = { .sa_sigaction = on_info, .sa_flags = SA_SIGINFO }; sigaction(SIGUSR1, &a, 0); pthread_sigmask(SIG_BLOCK, &all, &old);
  gs = 0; kill(getpid(), SIGUSR1); T("blocked", gs == 0); T("ppoll with a mask lets it in", ppoll(&f, 1, &ts, &none) == -1 && errno == EINTR && gs == SIGUSR1);
  gs = 0; kill(getpid(), SIGUSR1); fd_set r; FD_ZERO(&r); FD_SET(p[0], &r); T("pselect with a mask", pselect(p[0] + 1, &r, 0, 0, &ts, &none) == -1 && errno == EINTR && gs == SIGUSR1);
  gs = 0; kill(getpid(), SIGUSR1); T("sigsuspend", sigsuspend(&none) == -1 && errno == EINTR && gs == SIGUSR1); pthread_sigmask(SIG_SETMASK, &old, 0);
  struct timeval tv = { 0, 90000 }; FD_ZERO(&r); FD_SET(p[0], &r); t0 = ms(); T("select timeout", select(p[0] + 1, &r, 0, 0, &tv) == 0 && ms() - t0 >= 80 && !FD_ISSET(p[0], &r));
  pthread_create(&t, 0, later, (void *)(size_t)p[1]); tv.tv_sec = 3; FD_SET(p[0], &r); T("select wakes", select(p[0] + 1, &r, 0, 0, &tv) == 1 && FD_ISSET(p[0], &r)); pthread_join(t, 0);
  pthread_t me = pthread_self(); pthread_create(&t, 0, poker, &me); gs = 0; T("EINTR in a sleep", usleep(3000000) == -1 && errno == EINTR && gs == SIGUSR1); pthread_join(t, 0); close(p[0]); close(p[1]);
}
static void t_epoll(void) {
  int e = epoll_create1(EPOLL_CLOEXEC), p[2], q[2]; T("epoll_create1", e >= 0); pipe(p); pipe(q); struct epoll_event ev = { EPOLLIN, { .u64 = 0x1122334455667788ull } }, out[4];
  T("add", !epoll_ctl(e, EPOLL_CTL_ADD, p[0], &ev)); ev.data.u64 = 42; T("add 2", !epoll_ctl(e, EPOLL_CTL_ADD, q[0], &ev)); long t0 = ms(); T("timeout", epoll_wait(e, out, 4, 60) == 0 && ms() - t0 >= 55);
  write(p[1], "a", 1); T("one event with its 64-bit data", epoll_wait(e, out, 4, 1000) == 1 && out[0].data.u64 == 0x1122334455667788ull && out[0].events == EPOLLIN);
  write(q[1], "a", 1); T("two events", epoll_wait(e, out, 4, 1000) == 2 && (out[0].data.u64 ^ out[1].data.u64) == (0x1122334455667788ull ^ 42));
  ev.events = EPOLLIN | EPOLLONESHOT; ev.data.u64 = 7; T("mod", !epoll_ctl(e, EPOLL_CTL_MOD, q[0], &ev)); T("del", !epoll_ctl(e, EPOLL_CTL_DEL, p[0], 0)); T("oneshot", epoll_wait(e, out, 4, 1000) == 1 && out[0].data.u64 == 7 && epoll_wait(e, out, 4, 0) == 0);
  sigset_t s; sigemptyset(&s); T("epoll_pwait", epoll_pwait(e, out, 4, 10, &s) == 0); T("bad fd", epoll_ctl(e, EPOLL_CTL_ADD, 999, &ev) == -1 && errno == EBADF); close(e);
  int f = eventfd(3, EFD_NONBLOCK); uint64_t v = 0; T("eventfd", f >= 0 && read(f, &v, 8) == 8 && v == 3 && read(f, &v, 8) == -1 && errno == EAGAIN); v = 5; write(f, &v, 8); v = 6; write(f, &v, 8); read(f, &v, 8); T("eventfd adds", v == 11); close(f);
}
static void t_fds(void) {
  sigset_t s; sigemptyset(&s); sigaddset(&s, SIGUSR2); pthread_sigmask(SIG_BLOCK, &s, 0); int f = signalfd(-1, &s, SFD_CLOEXEC); T("signalfd", f >= 0); union sigval v = { .sival_int = 31 }; sigqueue(getpid(), SIGUSR2, v);
  struct signalfd_siginfo i; memset(&i, 0, sizeof i); if (f >= 0) T("signalfd read", read(f, &i, sizeof i) == sizeof i && i.ssi_signo == SIGUSR2 && i.ssi_pid == getpid() && i.ssi_int == 31); close(f); pthread_sigmask(SIG_UNBLOCK, &s, 0);
  f = timerfd_create(CLOCK_MONOTONIC, TFD_CLOEXEC); T("timerfd", f >= 0); struct itimerspec it = { { 0, 20000000 }, { 0, 30000000 } }, o; T("settime", !timerfd_settime(f, 0, &it, 0)); usleep(95000); uint64_t n = 0;
  T("timerfd counts", read(f, &n, 8) == 8 && n >= 2 && n < 50); T("gettime", !timerfd_gettime(f, &o) && o.it_interval.tv_nsec == 20000000 && o.it_interval.tv_sec == 0 && o.it_value.tv_nsec <= 20000000); close(f);
  mkdir("/tmp/ino", 0755); f = inotify_init1(IN_NONBLOCK); if (f < 0 && errno == ENOSYS) printf("NOTE inotify is not in this kernel\n"); else { int w = inotify_add_watch(f, "/tmp/ino", IN_CREATE | IN_DELETE | IN_MOVED_TO); T("watch", w > 0);
  close(open("/tmp/ino/abc", O_CREAT | O_WRONLY, 0644)); rename("/tmp/ino/abc", "/tmp/ino/abd"); unlink("/tmp/ino/abd"); char b[1024] __attribute__((aligned(8))); int k = read(f, b, sizeof b), m = 0, names = 0;
  for (int p = 0; p < k;) { struct inotify_event *e = (void *)(b + p); m |= e->mask; if (e->wd == w && e->len && !strncmp(e->name, "ab", 2)) names++; p += sizeof *e + e->len; }
  T("inotify events", m == (IN_CREATE | IN_MOVED_TO | IN_DELETE) && names == 3); T("rm_watch", !inotify_rm_watch(f, w)); close(f); }
  f = memfd_create("m", MFD_CLOEXEC); T("memfd", f >= 0 && write(f, "abc", 3) == 3 && lseek(f, 0, SEEK_END) == 3); close(f);
}
static void t_sendmsg(void) {
  int s[2], p[2]; T("socketpair", !socketpair(AF_UNIX, SOCK_STREAM, 0, s)); pipe(p); union { struct cmsghdr h; char b[CMSG_SPACE(2 * sizeof(int))]; } u; memset(&u, 0, sizeof u); char x[4] = "ab", y[4] = "cd";
  struct iovec io[2] = { { x, 2 }, { y, 2 } }; struct msghdr m = { .msg_iov = io, .msg_iovlen = 2, .msg_control = u.b, .msg_controllen = sizeof u.b };
  struct cmsghdr *c = CMSG_FIRSTHDR(&m); c->cmsg_level = SOL_SOCKET; c->cmsg_type = SCM_RIGHTS; c->cmsg_len = CMSG_LEN(2 * sizeof(int)); memcpy(CMSG_DATA(c), p, sizeof p);
  T("sendmsg with two fds", sendmsg(s[0], &m, 0) == 4); char r[9] = ""; struct iovec in = { r, 8 }; struct msghdr g = { .msg_iov = &in, .msg_iovlen = 1, .msg_control = u.b, .msg_controllen = sizeof u.b }; memset(&u, 0, sizeof u); int q[2] = { -1, -1 };
  T("recvmsg", recvmsg(s[1], &g, MSG_CMSG_CLOEXEC) == 4 && !strcmp(r, "abcd") && !(g.msg_flags & MSG_CTRUNC)); c = CMSG_FIRSTHDR(&g); T("cmsg", c && c->cmsg_level == SOL_SOCKET && c->cmsg_type == SCM_RIGHTS && c->cmsg_len == CMSG_LEN(8)); if (c) memcpy(q, CMSG_DATA(c), 8);
  T("received fds work", q[0] > 2 && write(q[1], "z", 1) == 1 && read(p[0], r, 1) == 1 && r[0] == 'z' && fcntl(q[0], F_GETFD) == FD_CLOEXEC);
  int on = 1; T("SO_PASSCRED", !setsockopt(s[1], SOL_SOCKET, SO_PASSCRED, &on, sizeof on)); write(s[0], "q", 1); char cb[256] __attribute__((aligned(8))); g.msg_control = cb; g.msg_controllen = sizeof cb; T("recvmsg creds", recvmsg(s[1], &g, 0) == 1);
  struct ucred uc = { 0 }; int nc = 0; for (c = CMSG_FIRSTHDR(&g); c; c = CMSG_NXTHDR(&g, c), nc++) if (c->cmsg_type == SCM_CREDENTIALS) memcpy(&uc, CMSG_DATA(c), sizeof uc); T("credentials", uc.pid == getpid() && nc == 1);
  struct timeval tv = { 0, 80000 }, t2 = { 9, 9 }; socklen_t l = sizeof t2; T("SO_RCVTIMEO", !setsockopt(s[1], SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv)); long t0 = ms(); T("recv times out", recv(s[1], r, 1, 0) == -1 && errno == EAGAIN && ms() - t0 >= 60 && ms() - t0 < 2000);
  T("SO_RCVTIMEO back", !getsockopt(s[1], SOL_SOCKET, SO_RCVTIMEO, &t2, &l) && t2.tv_sec == 0 && t2.tv_usec >= 80000 && t2.tv_usec <= 90000 && l == sizeof t2);
  struct mmsghdr mm[2]; memset(mm, 0, sizeof mm); struct iovec i0 = { "12", 2 }, i1 = { "345", 3 }; mm[0].msg_hdr.msg_iov = &i0; mm[0].msg_hdr.msg_iovlen = 1; mm[1].msg_hdr.msg_iov = &i1; mm[1].msg_hdr.msg_iovlen = 1; int d[2]; socketpair(AF_UNIX, SOCK_DGRAM, 0, d);
  T("sendmmsg", sendmmsg(d[0], mm, 2, 0) == 2 && mm[0].msg_len == 2 && mm[1].msg_len == 3); char b0[8], b1[8]; struct iovec j0 = { b0, 8 }, j1 = { b1, 8 }; mm[0].msg_hdr.msg_iov = &j0; mm[1].msg_hdr.msg_iov = &j1; mm[0].msg_len = mm[1].msg_len = 0;
  struct timespec ts = { 1, 0 }; T("recvmmsg", recvmmsg(d[1], mm, 2, 0, &ts) == 2 && mm[0].msg_len == 2 && mm[1].msg_len == 3 && b1[2] == '5');
  struct sockaddr_un a = { AF_UNIX, "/tmp/sock-a" }; unlink(a.sun_path); int ls = socket(AF_UNIX, SOCK_STREAM, 0); T("bind listen", !bind(ls, (void *)&a, sizeof a) && !listen(ls, 5)); int cs = socket(AF_UNIX, SOCK_STREAM, 0); T("connect", !connect(cs, (void *)&a, sizeof a));
  struct sockaddr_un n; l = sizeof n; int as = accept4(ls, (void *)&n, &l, SOCK_CLOEXEC); T("accept4", as >= 0); l = sizeof n; T("getpeername", !getpeername(cs, (void *)&n, &l) && !strcmp(n.sun_path, a.sun_path));
  int us = socket(AF_INET, SOCK_DGRAM, 0); struct sockaddr_in sa = { AF_INET, 0, { htonl(INADDR_LOOPBACK) } }; T("inet socket", us >= 0);
  struct ifreq ir; memset(&ir, 0, sizeof ir); strcpy(ir.ifr_name, "lo"); T("SIOCGIFFLAGS", !ioctl(us, SIOCGIFFLAGS, &ir) && (ir.ifr_flags & IFF_LOOPBACK)); ir.ifr_flags |= IFF_UP; T("loopback up", !ioctl(us, SIOCSIFFLAGS, &ir));
  l = sizeof sa; T("bind loopback", !bind(us, (void *)&sa, sizeof sa) && !getsockname(us, (void *)&sa, &l) && sa.sin_port); on = 1; T("SO_TIMESTAMP", !setsockopt(us, SOL_SOCKET, SO_TIMESTAMP, &on, sizeof on));
  T("udp sendto", sendto(us, "hey", 3, 0, (void *)&sa, sizeof sa) == 3); struct pollfd pf = { us, POLLIN, 0 }; poll(&pf, 1, 1000); struct iovec v = { r, 8 }; struct sockaddr_in fr; struct msghdr h = { .msg_name = &fr, .msg_namelen = sizeof fr, .msg_iov = &v, .msg_iovlen = 1, .msg_control = cb, .msg_controllen = sizeof cb };
  T("udp recvmsg", recvmsg(us, &h, MSG_DONTWAIT) == 3 && h.msg_namelen == sizeof fr && fr.sin_port == sa.sin_port); struct timeval st = { 0 }; for (c = CMSG_FIRSTHDR(&h); c; c = CMSG_NXTHDR(&h, c)) if (c->cmsg_type == SCM_TIMESTAMP) memcpy(&st, CMSG_DATA(c), sizeof st);
  T("SCM_TIMESTAMP", llabs((long long)st.tv_sec - time(0)) < 5 && st.tv_usec < 1000000);
  char ib[512]; struct ifconf ic; ic.ifc_len = sizeof ib; ic.ifc_buf = ib; T("SIOCGIFCONF", !ioctl(us, SIOCGIFCONF, &ic) && ic.ifc_len >= sizeof(struct ifreq) && ic.ifc_len % sizeof(struct ifreq) == 0 && !strcmp(ic.ifc_req[0].ifr_name, "lo"));
}
static void t_locks(void) {
  int f = open("/tmp/lk", O_RDWR | O_CREAT | O_TRUNC, 0644); write(f, "0123456789", 10); struct flock l = { .l_type = F_WRLCK, .l_whence = SEEK_SET, .l_start = 2, .l_len = 3 }; T("F_SETLK", !fcntl(f, F_SETLK, &l));
  char me[16]; sprintf(me, "%d", getpid()); pid_t p = start("lock", me); T("another process sees the lock", ended(p) == 0); l.l_type = F_UNLCK; T("unlock", !fcntl(f, F_SETLK, &l));
  int g = open("/tmp/lk", O_RDWR); T("flock", !flock(f, LOCK_EX) && flock(g, LOCK_EX | LOCK_NB) == -1 && errno == EWOULDBLOCK); struct flock o = { .l_type = F_WRLCK, .l_whence = SEEK_SET }; T("open file lock", !fcntl(f, 37 /* F_OFD_SETLK */, &o)); o.l_type = F_WRLCK; o.l_pid = 0; T("open file lock held", fcntl(g, 37, &o) == -1 && (errno == EAGAIN || errno == EACCES));
  T("F_DUPFD_CLOEXEC", fcntl(f, F_DUPFD_CLOEXEC, 50) >= 50); T("F_GETFL", (fcntl(f, F_GETFL) & O_ACCMODE) == O_RDWR); int pp[2]; pipe(pp); T("F_SETPIPE_SZ", fcntl(pp[1], F_SETPIPE_SZ, 8192) >= 8192 && fcntl(pp[1], F_GETPIPE_SZ) >= 8192); close(f); close(g);
}
static void t_files(void) {
  mkdir("/tmp/gd", 0755); for (int i = 0; i < 300; i++) { char n[40]; sprintf(n, "/tmp/gd/file-%03d", i); close(open(n, O_CREAT | O_WRONLY, 0644)); } symlink("x", "/tmp/gd/ln"); mkdir("/tmp/gd/sub", 0755);
  DIR *d = opendir("/tmp/gd"); struct dirent *e; int n = 0, ln = 0, su = 0, inos = 0; long pos = -1; char at[64] = "";
  while ((e = readdir(d))) { n++; if (e->d_ino) inos++; if (e->d_type == DT_LNK) ln++; if (e->d_type == DT_DIR) su++; if (n == 101) strcpy(at, e->d_name); if (n == 100) pos = telldir(d); }
  T("getdents64", n == 304 && ln == 1 && su == 3 && inos == n); seekdir(d, pos); e = readdir(d); T("seekdir", e && !strcmp(e->d_name, at)); closedir(d);
  int f = open("/tmp/sx", O_RDWR | O_CREAT | O_TRUNC, 0640); write(f, "hello world", 11); struct statx x; memset(&x, 0x55, sizeof x); T("statx", !statx(AT_FDCWD, "/tmp/sx", 0, STATX_BASIC_STATS, &x) && x.stx_size == 11 && (x.stx_mode & 07777) == 0640 && llabs(x.stx_mtime.tv_sec - time(0)) < 5 && x.stx_nlink == 1);
  struct stat st; T("fstat agrees", !fstat(f, &st) && st.st_ino == x.stx_ino && st.st_size == 11 && st.st_dev == makedev(x.stx_dev_major, x.stx_dev_minor) && st.st_mtim.tv_sec == x.stx_mtime.tv_sec && st.st_mtim.tv_nsec == x.stx_mtime.tv_nsec);
  struct stat nd; T("stat of a device", !stat("/dev/null", &nd) && S_ISCHR(nd.st_mode) && nd.st_rdev == makedev(1, 3));
  struct timespec tt[2] = { { 1000000000, 111 }, { 1100000000, 222 } }; T("utimensat", !utimensat(AT_FDCWD, "/tmp/sx", tt, 0) && !stat("/tmp/sx", &st) && st.st_atim.tv_sec == 1000000000 && st.st_mtim.tv_sec == 1100000000 && st.st_mtim.tv_nsec == 222);
  struct timeval tv[2] = { { 1200000000, 5 }, { 1300000000, 6 } }; T("utimes", !utimes("/tmp/sx", tv) && !stat("/tmp/sx", &st) && st.st_atim.tv_sec == 1200000000 && st.st_mtim.tv_sec == 1300000000 && st.st_mtim.tv_nsec == 6000);
  struct timespec om[2] = { { 0, UTIME_OMIT }, { 0, UTIME_NOW } }; T("UTIME_OMIT", !futimens(f, om) && !fstat(f, &st) && st.st_atim.tv_sec == 1200000000 && llabs((long long)st.st_mtim.tv_sec - time(0)) < 5);
  struct statfs sf; memset(&sf, 0x55, sizeof sf); T("statfs", !statfs("/tmp", &sf) && sf.f_bsize >= 4096 && sf.f_namelen == 255 && sf.f_frsize == sf.f_bsize && sf.f_blocks >= sf.f_bfree && sf.f_type); T("fstatfs", !fstatfs(f, &sf) && sf.f_namelen == 255);
  int p[2]; pipe(p); off_t off = 6; T("splice file to pipe", splice(f, &off, p[1], 0, 5, 0) == 5 && off == 11); int g = open("/tmp/sy", O_RDWR | O_CREAT | O_TRUNC, 0644), q[2]; pipe(q); T("tee", tee(p[0], q[1], 5, 0) == 5); T("splice pipe to file", splice(p[0], 0, g, 0, 5, 0) == 5);
  char b[32] = ""; fcntl(p[0], F_SETFL, O_NONBLOCK); fcntl(q[0], F_SETFL, O_NONBLOCK); pread(g, b, 31, 0); T("spliced data", !strcmp(b, "world")); memset(b, 0, 32); read(q[0], b, 31); T("teed data", !strcmp(b, "world"));
  struct iovec vm = { "vm!", 3 }; T("vmsplice", vmsplice(p[1], &vm, 1, 0) == 3 && read(p[0], b, 8) == 3 && !strncmp(b, "vm!", 3)); off = 0; T("sendfile", sendfile(p[1], f, &off, 5) == 5 && off == 5 && read(p[0], b, 8) == 5 && !strncmp(b, "hello", 5));
  off_t oi = 0, oo = 100; T("copy_file_range", copy_file_range(f, &oi, g, &oo, 11, 0) == 11 && oi == 11 && oo == 111 && lseek(g, 0, SEEK_END) == 111); struct iovec iv[2] = { { b, 2 }, { b + 2, 3 } }; T("preadv", preadv(f, iv, 2, 6) == 5 && !strncmp(b, "world", 5)); T("pwritev", pwritev(g, iv, 2, 200) == 5 && lseek(g, 0, SEEK_END) == 205);
  off_t big = 5000000000ll; T("offsets over 4 GB", lseek(g, big, SEEK_SET) == big && write(g, "!", 1) == 1 && !fstat(g, &st) && st.st_size == big + 1 && pread(g, b, 1, big) == 1 && b[0] == '!'); T("truncate", !truncate("/tmp/sy", 10) && !fstat(g, &st) && st.st_size == 10);
  T("ftruncate large", !ftruncate(g, big) && !fstat(g, &st) && st.st_size == big); ftruncate(g, 0); T("fallocate", !fallocate(g, 0, 0, 8192) && !fstat(g, &st) && st.st_size == 8192); T("posix_fallocate", !posix_fallocate(g, 0, 10000)); T("fadvise", !posix_fadvise(g, 0, 100, POSIX_FADV_DONTNEED)); T("readahead", readahead(g, 0, 100) == 0);
  T("O_TMPFILE", (n = open("/tmp", O_TMPFILE | O_RDWR, 0600)) >= 0); T("faccessat2", !faccessat(AT_FDCWD, "/tmp/sx", R_OK, AT_EACCESS)); T("rename", !rename("/tmp/sy", "/tmp/sz") && access("/tmp/sy", F_OK) == -1); unlink("/tmp/ffo"); unlink("/tmp/nul"); T("mknod fifo", !mknod("/tmp/ffo", S_IFIFO | 0600, 0) && !stat("/tmp/ffo", &st) && S_ISFIFO(st.st_mode));
  T("mknod device", !mknod("/tmp/nul", S_IFCHR | 0600, makedev(1, 3)) && !stat("/tmp/nul", &st) && st.st_rdev == makedev(1, 3)); T("setxattr", !setxattr("/tmp/sx", "user.k", "val", 3, 0) || errno == ENOTSUP); T("FS_IOC_GETFLAGS", !ioctl(f, _IOR('f', 1, long), &n) || errno == ENOTTY || errno == EOPNOTSUPP); n = -1; write(p[1], "1234", 4); T("FIONREAD", !ioctl(p[0], FIONREAD, &n) && n == 4);
}
static void t_info(void) {
  struct sysinfo i; memset(&i, 0x55, sizeof i); T("sysinfo", !sysinfo(&i) && i.uptime >= 0 && i.uptime < 100000 && (unsigned long long)i.totalram * i.mem_unit >= 16u << 20 && i.freeram <= i.totalram && i.procs > 0 && i.procs < 5000 && i.mem_unit && i.mem_unit <= 65536);
  volatile unsigned z = 0; long t0 = ms(); while (ms() - t0 < 80) for (int k = 0; k < 100000; k++) z += k; struct rusage r; memset(&r, 0x55, sizeof r);
  T("getrusage", !getrusage(RUSAGE_SELF, &r) && r.ru_utime.tv_sec < 100 && r.ru_stime.tv_sec < 100 && r.ru_utime.tv_usec < 1000000 && r.ru_utime.tv_sec * 1000000ll + r.ru_utime.tv_usec + r.ru_stime.tv_sec * 1000000ll + r.ru_stime.tv_usec > 20000 && r.ru_maxrss >= 0 && r.ru_maxrss < 1L << 30 && r.ru_nvcsw >= 0 && r.ru_nvcsw < 1000000);
  struct tms m; memset(&m, 0x55, sizeof m); clock_t c = times(&m); T("times", c != (clock_t)-1 && m.tms_utime + m.tms_stime >= 2 && m.tms_utime < 100000 && m.tms_cutime >= 0 && m.tms_cstime < 100000); struct timespec ts; T("cpu clock", !clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &ts) && ts.tv_sec * 1000 + ts.tv_nsec / 1000000 >= 20);
  T("thread cpu clock", !clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts) && ts.tv_nsec < 1000000000); T("getres", !clock_getres(CLOCK_REALTIME, &ts) && ts.tv_sec == 0 && ts.tv_nsec > 0);
  struct itimerval it = { { 0, 0 }, { 100, 250000 } }, o; T("setitimer", !setitimer(ITIMER_REAL, &it, 0)); memset(&o, 0x55, sizeof o); T("getitimer", !getitimer(ITIMER_REAL, &o) && o.it_value.tv_sec >= 99 && o.it_value.tv_sec <= 100 && o.it_value.tv_usec < 1000000 && o.it_interval.tv_sec == 0); memset(&it, 0, sizeof it); T("setitimer old", !setitimer(ITIMER_REAL, &it, &o) && o.it_value.tv_sec >= 99);
  gs = 0; struct sigaction a = { .sa_sigaction = on_info, .sa_flags = SA_SIGINFO }; sigaction(SIGALRM, &a, 0); it.it_value.tv_usec = 40000; setitimer(ITIMER_REAL, &it, 0); t0 = ms(); while (!gs && ms() - t0 < 2000); T("SIGALRM in a loop", gs == SIGALRM && ms() - t0 < 1500);
  struct rlimit l, l2; T("getrlimit", !getrlimit(RLIMIT_NOFILE, &l) && l.rlim_cur >= 256 && l.rlim_cur <= l.rlim_max); l.rlim_cur = 200; T("setrlimit", !setrlimit(RLIMIT_NOFILE, &l) && !getrlimit(RLIMIT_NOFILE, &l2) && l2.rlim_cur == 200); T("RLIMIT_STACK", !getrlimit(RLIMIT_STACK, &l) && l.rlim_cur >= 65536);
  struct timex tx; memset(&tx, 0, sizeof tx); T("adjtimex", adjtimex(&tx) >= 0 && llabs((long long)tx.time.tv_sec - time(0)) < 5 && tx.tick == 10000); cpu_set_t cs; T("affinity", !sched_getaffinity(0, sizeof cs, &cs) && CPU_COUNT(&cs) >= 1); T("sysconf cpus", sysconf(_SC_NPROCESSORS_ONLN) >= 1); int cpu = sched_getcpu(); T("getcpu", cpu >= 0 && cpu < 64);
  T("getpriority", getpriority(PRIO_PROCESS, 0) == 0 && !setpriority(PRIO_PROCESS, 0, 3) && getpriority(PRIO_PROCESS, 0) == 3); T("getscheduler", syscall(SYS_sched_getscheduler, 0) == SCHED_OTHER || errno == ENOSYS); struct timespec rr; T("rr_interval", !sched_rr_get_interval(0, &rr) && rr.tv_nsec < 1000000000);
  umask(022); T("umask", umask(022) == 022); char h[65]; T("gethostname", !gethostname(h, 64)); T("mlock", !mlock(h, 10) && !munlock(h, 10)); T("mlockall", !mlockall(MCL_CURRENT) && !munlockall()); unsigned char vec[4]; void *mp = mmap(0, 65536, 3, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); T("mincore", !mincore(mp, 8192, vec) && (vec[0] & 1)); T("mprotect", !mprotect(mp, 4096, PROT_READ));
  T("prctl name", !prctl(15, "renamed") && !prctl(16, h) && !strcmp(h, "renamed")); T("getrandom", getrandom(h, 16, 0) == 16);
}
/* POSIX timers: walios's libc has timer_settime and the others but no timer_create (it returns EINVAL without a system call), so no program can have one. */
static void t_ipc(void) {
  int q = msgget(IPC_PRIVATE, 0600 | IPC_CREAT); if (q < 0 && errno == ENOSYS) printf("NOTE System V semaphores and queues are not in this kernel\n"); else {
    struct { long t; char b[32]; } m = { 7, "message" }, r = { 0 }; T("msgsnd", !msgsnd(q, &m, 8, 0)); struct msqid_ds ds; memset(&ds, 0x55, sizeof ds);
    T("msgctl", !msgctl(q, IPC_STAT, &ds) && ds.msg_qnum == 1 && ds.msg_qbytes >= 1024 && ds.msg_qbytes < 1 << 24 && ds.msg_lspid == getpid() && (ds.msg_perm.mode & 0777) == 0600 && llabs((long long)ds.msg_stime - time(0)) < 5); T("msgrcv", msgrcv(q, &r, 32, 7, 0) == 8 && r.t == 7 && !strcmp(r.b, "message")); T("msg rmid", !msgctl(q, IPC_RMID, 0));
    int s = semget(IPC_PRIVATE, 3, 0600 | IPC_CREAT); union semun { int val; struct semid_ds *buf; unsigned short *array; } u; T("semget", s >= 0); unsigned short v[3] = { 1, 2, 3 }; u.array = v; T("SETALL", !semctl(s, 0, SETALL, u)); T("GETVAL", semctl(s, 1, GETVAL) == 2); struct semid_ds sd; memset(&sd, 0x55, sizeof sd); u.buf = &sd;
    T("semctl IPC_STAT", !semctl(s, 0, IPC_STAT, u) && sd.sem_nsems == 3 && (sd.sem_perm.mode & 0777) == 0600 && llabs((long long)sd.sem_ctime - time(0)) < 5); struct sembuf so[2] = { { 0, -1, 0 }, { 1, 5, 0 } }; T("semop", !semop(s, so, 2) && semctl(s, 1, GETVAL) == 7 && semctl(s, 0, GETVAL) == 0);
    struct timespec ts = { 0, 40000000 }; long t0 = ms(); T("semtimedop", semtimedop(s, so, 1, &ts) == -1 && errno == EAGAIN && ms() - t0 >= 30); T("sem rmid", !semctl(s, 0, IPC_RMID)); }
  int k = shmget(0x1234, 10000, 0600 | IPC_CREAT); T("shmget", k >= 0); char *p = shmat(k, 0, 0); T("shmat", p != (void *)-1); if (p != (void *)-1) {
    T("shm starts zero", p[0] == 0); strcpy(p, "parent"); pid_t c = start("shm", 0); T("child saw it", ended(c) == 0); usleep(1000); T("parent sees the child's write", !strcmp(p + 100, "child"));
    struct shmid_ds sd; memset(&sd, 0x55, sizeof sd); T("shmctl IPC_STAT", !shmctl(k, IPC_STAT, &sd) && sd.shm_segsz == 10000 && sd.shm_nattch == 1 && (sd.shm_perm.mode & 0777) == 0600); T("shmdt", !shmdt(p)); T("shm rmid", !shmctl(k, IPC_RMID, 0)); }
  struct mq_attr at = { 0, 4, 64 }, g; mqd_t mq = mq_open("/tq", O_RDWR | O_CREAT | O_NONBLOCK, 0600, &at); if (mq == (mqd_t)-1) { printf("NOTE mq_open: errno %d\n", errno); T("mq_open", errno == ENOSYS || (mq == -1 && 0)); } else {
    T("mq_send", !mq_send(mq, "hi", 2, 5)); T("mq_getattr", !mq_getattr(mq, &g) && g.mq_maxmsg == 4 && g.mq_msgsize == 64 && g.mq_curmsgs == 1 && g.mq_flags == O_NONBLOCK); char b[64]; unsigned pr; T("mq_receive", mq_receive(mq, b, 64, &pr) == 2 && pr == 5); mq_close(mq); mq_unlink("/tq"); }
}
static void t_shared(void) {
  int f = open("/tmp/map", O_RDWR | O_CREAT | O_TRUNC, 0644); ftruncate(f, 200000); char *p = mmap(0, 200000, PROT_READ | PROT_WRITE, MAP_SHARED, f, 0), b[32] = ""; T("mmap shared", p != MAP_FAILED); strcpy(p + 70000, "written"); T("msync", !msync(p, 200000, MS_SYNC)); pread(f, b, 8, 70000); T("msync writes to the file", !strcmp(b, "written"));
  strcpy(p + 5, "later"); pread(f, b, 6, 5); T("read() sees a write without msync", !strcmp(b, "later")); pwrite(f, "fromfile", 9, 150000); T("the map sees write()", !strcmp(p + 150000, "fromfile"));
  pid_t c = start("map", 0); T("child saw the map", ended(c) == 0); usleep(1000); T("parent sees the child's map", !strcmp(p + 100, "childmap")); strcpy(p + 199000, "end"); T("munmap", !munmap(p, 200000)); memset(b, 0, 32); pread(f, b, 4, 199000); T("munmap writes", !strcmp(b, "end"));
  struct stat st; fstat(f, &st); T("size kept", st.st_size == 200000); p = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE, f, 0); strcpy(p, "private"); msync(p, 4096, MS_SYNC); pread(f, b, 8, 0); T("private stays private", strcmp(b, "private")); munmap(p, 4096);
  p = mmap(0, 65536, PROT_READ, MAP_SHARED, f, 65536); T("map with an offset", p != MAP_FAILED && !strcmp(p + 70000 - 65536, "written")); munmap(p, 65536);
  f = shm_open("/shmt", O_RDWR | O_CREAT, 0600); T("shm_open", f >= 0); ftruncate(f, 4096); p = mmap(0, 4096, 3, MAP_SHARED, f, 0); close(f); strcpy(p, "x"); munmap(p, 4096); f = shm_open("/shmt", O_RDWR, 0); memset(b, 0, 32); pread(f, b, 1, 0); T("written back after close", b[0] == 'x'); shm_unlink("/shmt");
  T("mmap bad fd", mmap(0, 100, 3, MAP_SHARED, 77, 0) == MAP_FAILED && errno == EBADF); void *an = mmap(0, 65536, 3, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); T("munmap anon", !munmap(an, 65536));
  char *g = mmap(0, 65536, 3, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); strcpy(g, "grow"); g = mremap(g, 65536, 400000, MREMAP_MAYMOVE); T("mremap", g != MAP_FAILED && !strcmp(g, "grow") && g[399999] == 0);
}
static sem_t sem; static pthread_mutex_t mx = PTHREAD_MUTEX_INITIALIZER; static pthread_cond_t cv = PTHREAD_COND_INITIALIZER; static int cnt; static __thread int tl = 5;
static void *adder(void *x) { for (int i = 0; i < 2000; i++) { pthread_mutex_lock(&mx); cnt++; pthread_mutex_unlock(&mx); } tl++; pthread_mutex_lock(&mx); pthread_cond_signal(&cv); pthread_mutex_unlock(&mx); sem_post(&sem); return (void *)(size_t)tl; }
static void *big(void *x) { char b[300000]; memset(b, 1, sizeof b); return (void *)(size_t)(b[299999] + 1); }
const char __cp_begin[1], __cp_end[1], __cp_cancel[1]; /* walios builds its packages with the same three (build/compiler/shim/cancel.c) */
static int cp[2]; static void *c_read(void *a) { char b; int r = read(cp[0], &b, 1); return (void *)(long)(r == -1 && errno == EINTR ? 7 : 1); }
static void t_threads(void) {
  sem_init(&sem, 0, 0); pthread_t t[8]; int ok = 1; for (int i = 0; i < 8; i++) ok &= !pthread_create(t + i, 0, adder, 0); T("8 threads", ok); for (int i = 0; i < 8; i++) sem_wait(&sem); for (int i = 0; i < 8; i++) { void *r; pthread_join(t[i], &r); ok &= r == (void *)6; } T("count and thread locals", cnt == 16000 && ok && tl == 5);
  struct timespec ts; clock_gettime(CLOCK_REALTIME, &ts); ts.tv_nsec += 60000000; if (ts.tv_nsec >= 1000000000) ts.tv_sec++, ts.tv_nsec -= 1000000000; pthread_mutex_lock(&mx); long t0 = ms(); T("cond timedwait", pthread_cond_timedwait(&cv, &mx, &ts) == ETIMEDOUT && ms() - t0 >= 40 && ms() - t0 < 2000); pthread_mutex_unlock(&mx);
  /* In walios's libc a cancelled call only answers EINTR and the thread goes on: its read() does not end the thread. The signal must not come for ever. */
  void *r = 0; pipe(cp); pthread_create(t, 0, c_read, 0); usleep(50000); pthread_cancel(t[0]); T("pthread_cancel interrupts a read", !pthread_join(t[0], &r) && (r == (void *)7 || r == PTHREAD_CANCELED));
  pthread_attr_t at; pthread_attr_init(&at); pthread_attr_setstacksize(&at, 1 << 20); pthread_create(t, &at, big, 0); pthread_join(t[0], &r); T("thread with a large stack", r == (void *)2); T("setuid with threads", !setuid(getuid()));
}
static jmp_buf jb; static void on_jump(int s) { siglongjmp(jb, 3); }
static void t_jump(void) {
  signal(SIGUSR1, on_jump); volatile int n = 0; int r = sigsetjmp(jb, 1); if (!r) { n = 1; raise(SIGUSR1); n = 2; } T("siglongjmp out of a handler", r == 3 && n == 1); sigset_t o; pthread_sigmask(SIG_SETMASK, 0, &o); T("mask restored", !sigismember(&o, SIGUSR1));
  pid_t p = start("abort", 0); T("abort", ended(p) == 1000 + SIGABRT); p = start("trap", 0); int e = ended(p); T("a trap ends by a signal", e == 1000 + SIGSEGV || e == 1000 + SIGILL || e == 1000 + SIGTRAP || e == 1000 + SIGBUS); }

int main(int argc, char **argv) {
  self = argv[0]; const char *w = argc > 1 ? argv[1] : ""; setvbuf(stdout, 0, _IOLBF, 0);
  if (!strcmp(w, "exit")) _exit(atoi(argv[2])); if (!strcmp(w, "abort")) abort(); if (!strcmp(w, "trap")) __builtin_trap();
  if (!strcmp(w, "lock")) { int f = open("/tmp/lk", O_RDWR); struct flock l = { .l_type = F_WRLCK, .l_whence = SEEK_SET, .l_start = 0, .l_len = 0 }; if (fcntl(f, F_GETLK, &l)) return 1; if (l.l_type != F_WRLCK || l.l_start != 2 || l.l_len != 3 || l.l_pid != atoi(argv[2])) return 2;
    l = (struct flock){ .l_type = F_WRLCK, .l_start = 3, .l_len = 1 }; return fcntl(f, F_SETLK, &l) == -1 && (errno == EAGAIN || errno == EACCES) ? 0 : 3; }
  if (!strcmp(w, "shm")) { char *p = shmat(shmget(0x1234, 0, 0), 0, 0); if (p == (void *)-1) return 1; if (strcmp(p, "parent")) return 2; strcpy(p + 100, "child"); return 0; }
  if (!strcmp(w, "map")) { int f = open("/tmp/map", O_RDWR); char *p = mmap(0, 200000, 3, MAP_SHARED, f, 0); if (strcmp(p + 5, "later") || strcmp(p + 70000, "written")) return 2; strcpy(p + 100, "childmap"); return 0; }
  struct { const char *n; void (*f)(void); } L[] = { { "siginfo", t_siginfo }, { "waitid", t_waitid }, { "threadmask", t_threadmask }, { "ppoll", t_ppoll }, { "epoll", t_epoll }, { "fds", t_fds }, { "sendmsg", t_sendmsg }, { "locks", t_locks }, { "files", t_files }, { "ipc", t_ipc }, { "shared", t_shared }, { "threads", t_threads }, { "jump", t_jump }, { "info", t_info } };
  for (int i = 0; i < sizeof L / sizeof *L; i++) if (!*w || strstr(w, L[i].n)) { int p0 = pass, n0 = total; L[i].f(); printf("%s %d of %d\n", L[i].n, pass - p0, total - n0); }
  printf("t-sys long%d: %d of %d ok\n", (int)sizeof(long) * 8, pass, total); return pass != total;
}
