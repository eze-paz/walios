#define _GNU_SOURCE
/* capget/capset: the version handshake, the errors, and sets that follow the uids. */
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#define CK(x) do { if (!(x)) { printf("FAIL %s (line %d) errno=%d\n", #x, __LINE__, errno); return 1; } } while (0)
#define ERR(x, e) do { errno = 0; CK((x) == -1 && errno == (e)); } while (0)
#define V1 0x19980330u
#define V2 0x20071026u
#define V3 0x20080522u
#define ALL_HI 0x1ffu /* capabilities 32..40 */
struct hdr { unsigned version; int pid; };
struct dat { unsigned e, p, i; };
int capget(void *, void *), capset(void *, void *);   /* musl has them, no header declares them */
#define get capget
#define set capset

int main(int argc, char **argv) {
  struct hdr h = { V3, 0 }; struct dat d[2];
  if (argc > 1 && !strcmp(argv[1], "root")) {   /* exec'd by root after it dropped: all back */
    CK(get(&h, d) == 0); CK(d[0].e == ~0u && d[0].p == ~0u && d[1].e == ALL_HI); return 7;
  }
  /* an unknown version: the preferred one comes back, and it is no error without a data pointer */
  h.version = 0; CK(get(&h, NULL) == 0); CK(h.version == V3);
  h.version = 5; ERR(get(&h, d), EINVAL); CK(h.version == V3);
  h.version = 5; ERR(set(&h, d), EINVAL); CK(h.version == V3);
  ERR(get(NULL, d), EFAULT);
  /* root has them all; v1 writes one struct, v2 and v3 two */
  memset(d, 0x55, sizeof d); h.version = V1; CK(get(&h, d) == 0);
  CK(d[0].e == ~0u && d[0].p == ~0u && d[0].i == 0 && d[1].e == 0x55555555u);
  h.version = V2; CK(get(&h, d) == 0); CK(d[1].e == ALL_HI && d[1].p == ALL_HI && d[1].i == 0);
  /* pids: one's own, one that does not exist, a negative one; capset only on oneself */
  h.version = V3; h.pid = getpid(); CK(get(&h, d) == 0);
  h.pid = 999999; ERR(get(&h, d), ESRCH); ERR(set(&h, d), EPERM);
  h.pid = -1; ERR(get(&h, d), EINVAL);
  h.pid = 0;
  /* libcap finds the last capability with PR_CAPBSET_READ */
  CK(prctl(PR_CAPBSET_READ, 0) == 1 && prctl(PR_CAPBSET_READ, 40) == 1);
  ERR(prctl(PR_CAPBSET_READ, 41), EINVAL);
  /* give some up: kept as set, not to be had again, effective within permitted */
  CK(get(&h, d) == 0);
  d[0].p = 0xf; d[0].e = 0x1f; d[1].e = d[1].p = 0; ERR(set(&h, d), EPERM);
  d[0].e = 0x3; CK(set(&h, d) == 0);
  CK(get(&h, d) == 0); CK(d[0].e == 0x3 && d[0].p == 0xf && d[1].e == 0 && d[1].p == 0);
  d[0].e = 0xf; CK(set(&h, d) == 0);
  d[0].p = 0x1f; ERR(set(&h, d), EPERM);
  pid_t pid = vfork();
  if (pid == 0) { char *av[] = { argv[0], "root", NULL }; execve("/proc/self/exe", av, NULL); _exit(9); }
  int st = 0; CK(pid > 0 && waitpid(pid, &st, 0) == pid); CK(WIFEXITED(st) && WEXITSTATUS(st) == 7);
  /* euid away from 0 and back; then uid 1000 for good */
  CK(seteuid(1000) == 0); CK(get(&h, d) == 0); CK(d[0].e == 0 && d[0].p == 0xf);
  CK(seteuid(0) == 0); CK(get(&h, d) == 0); CK(d[0].e == 0xf && d[0].p == 0xf);
  CK(setuid(1000) == 0); CK(get(&h, d) == 0); CK(d[0].e == 0 && d[0].p == 0 && d[1].p == 0);
  d[0].p = 1; ERR(set(&h, d), EPERM);
  d[0].p = 0; CK(set(&h, d) == 0);
  printf("PASS\n"); return 0;
}
