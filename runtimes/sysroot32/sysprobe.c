// Raw syscall(n, ...) for numbers WALI's dispatcher did not map (syscalls-extra.py): each must
// reach the kernel and behave as on Linux, not answer ENOSYS from libc. Prints one line per
// check and "sysprobe: N/M passed".
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <signal.h>
#include <time.h>
#include <sys/syscall.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <sys/times.h>

static int pass, total;
static void check(const char *what, int ok, long r) {
  total++; if (ok) pass++;
  printf("%s %s (ret %ld, errno %d)\n", ok ? "PASS" : "FAIL", what, r, ok ? 0 : errno);
}
#define NOT_ENOSYS(r) ((r) >= 0 || errno != ENOSYS)

int main(void) {
  long r;
  errno = 0; r = syscall(SYS_tgkill, getpid(), syscall(SYS_gettid), 0); check("tgkill(self, 0)", r == 0, r);
  unsigned ru[3] = {9, 9, 9}; r = syscall(SYS_getresuid, &ru[0], &ru[1], &ru[2]); check("getresuid", r == 0 && ru[0] != 9, r);
  unsigned rg[3] = {9, 9, 9}; r = syscall(SYS_getresgid, &rg[0], &rg[1], &rg[2]); check("getresgid", r == 0 && rg[0] != 9, r);
  r = syscall(SYS_getpgrp); check("getpgrp", r > 0, r);
  int tfd = syscall(SYS_timerfd_create, CLOCK_MONOTONIC, 0); check("timerfd_create", tfd >= 0, tfd);
  struct { long long s, ns; } its[2] = {{0, 0}, {0, 1000000}};   // (ILP32 timespec: 64-bit time_t, long ns + pad)
  r = syscall(SYS_timerfd_settime, tfd, 0, &its, 0); check("timerfd_settime", NOT_ENOSYS(r), r);
  r = syscall(SYS_membarrier, 0, 0, 0); check("membarrier(QUERY)", r >= 0, r);
  r = syscall(SYS_epoll_create, 4); check("epoll_create", r >= 0, r);
  struct tms tm; r = syscall(SYS_times, &tm); check("times", NOT_ENOSYS(r), r);
  int mfd = syscall(SYS_memfd_create, "probe", 1 /*MFD_CLOEXEC*/); check("memfd_create", mfd >= 0, mfd);
  if (mfd >= 0) {
    r = write(mfd, "hello memfd", 11); r = (r == 11) ? ftruncate(mfd, 4096) : -1;
    struct stat st; fstat(mfd, &st); char buf[16] = {0}; pread(mfd, buf, 11, 0);
    check("memfd write/ftruncate/fstat/pread", r == 0 && st.st_size == 4096 && !strcmp(buf, "hello memfd"), st.st_size);
    char link[64] = {0}, p[32]; snprintf(p, sizeof p, "/proc/self/fd/%d", mfd); readlink(p, link, sizeof link - 1);
    check("memfd /proc/self/fd name", !strncmp(link, "/memfd:probe", 12), 0);
  }
  r = syscall(SYS_memfd_create, "x", ~0u); check("memfd_create(bad flags) = EINVAL", r < 0 && errno == EINVAL, r);
  int fd = open("/tmp/sysprobe.txt", O_RDWR | O_CREAT | O_TRUNC, 0644); write(fd, "0123456789", 10);
  r = syscall(SYS_fallocate, fd, 0, 0LL, 4096LL); check("fallocate", NOT_ENOSYS(r), r);
  r = syscall(SYS_readahead, fd, 0LL, 10); check("readahead", NOT_ENOSYS(r), r);
  char a[4] = {0}, b[4] = {0}; struct iovec iov[2] = {{a, 3}, {b, 3}};
  r = syscall(SYS_preadv, fd, iov, 2, 2L, 0L); check("preadv(off 2)", r == 6 && !memcmp(a, "234", 3) && !memcmp(b, "567", 3), r);
  r = syscall(SYS_truncate, "/tmp/sysprobe.txt", 5LL); struct stat st2; stat("/tmp/sysprobe.txt", &st2); check("truncate", r == 0 && st2.st_size == 5, st2.st_size);
  r = syscall(SYS_renameat, AT_FDCWD, "/tmp/sysprobe.txt", AT_FDCWD, "/tmp/sysprobe2.txt"); check("renameat", r == 0 && access("/tmp/sysprobe2.txt", F_OK) == 0, r);
  r = syscall(SYS_mknodat, AT_FDCWD, "/tmp/sysprobe.fifo", S_IFIFO | 0644, 0); check("mknodat(FIFO)", NOT_ENOSYS(r), r);
  r = syscall(SYS_getpriority, 0, 0); check("getpriority", r == 20, r);
  r = syscall(SYS_sched_getscheduler, 0); check("sched_getscheduler", r == 0, r);
  unsigned cpu = 9; r = syscall(SYS_getcpu, &cpu, 0, 0); check("getcpu", r == 0 && cpu == 0, r);
  long long t = 0; r = syscall(SYS_time, &t); check("time", r > 1700000000 && t == r, r);
  r = syscall(SYS_set_robust_list, (void *)0, 12); check("set_robust_list", r == 0, r);
  r = syscall(SYS_sched_setaffinity, 0, 0, 0); check("sched_setaffinity", NOT_ENOSYS(r), r);
  r = syscall(SYS_sync); check("sync", r == 0, r);
  // an optional syscall the kernel does not serve: ENOSYS from libc, and nothing on stderr
  r = syscall(SYS_landlock_create_ruleset, 0, 0, 1); check("landlock = ENOSYS (silent)", r < 0 && errno == ENOSYS, r);
  printf("sysprobe: %d/%d passed\n", pass, total);
  return pass == total ? 0 : 1;
}
