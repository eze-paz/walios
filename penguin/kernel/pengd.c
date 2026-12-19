// pengd: Penguin's run daemon, the guest side of kernel/machine.js. It is /init's last step (pid 1).
// It speaks frames on a virtio console (argv[1], /dev/hvc1) and starts each run as a process of its own,
// with pipes (or a pty) for stdin, stdout and stderr, so the host sees every run's output and exit code apart.
//
// Frame: u32 len, u8 type, u8 aux, u16 0, u32 id, then len bytes. Little-endian.
//   host -> guest  'R' run id: u32 flags (1 = pty), u16 cols, u16 rows, argv strings NUL-ended, "", env strings, ""
//                  'I' stdin bytes    'E' stdin ends    'W' window size: u16 cols, u16 rows
//                  'K' signal to the run's process group: i32 signal    'C' forget the run
//   guest -> host  'H' hello    'S' started: u32 pid    'O' output, aux = 1 or 2    'X' exit: i32 code (128 + signal when killed)
//                  'D' the run's output has ended (every writer closed)
//   both ways      'Q' id: u32 pid -> text, one line per process sharing pid's mount namespace (pid itself left out):
//                      "pid state cpu-ticks rss-pages comm"     (a conversation's processes: its holder's namespace)
//                  'A' id: i32 signal, u32 pid, u32 flags (1: pid too) -> u32 how many were signalled, same namespace
// 'S' and 'X' also carry the machine's fork count (/proc/stat processes) after the pid or code.
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

#define MAXRUN 512
typedef struct chunk { struct chunk *next; uint32_t len, off; unsigned char b[]; } chunk;
typedef struct { uint32_t id; int used, forks, pid, out, err, in, pty, exited, code, inEOF, told; chunk *q, *qt; int grace; } run;
static run runs[MAXRUN];
static int con, sp[2];
extern char **environ;

static void put(const void *b, size_t n) { const unsigned char *p = b; while (n) { ssize_t w = write(con, p, n); if (w < 0) { if (errno == EINTR || errno == EAGAIN) { struct pollfd f = { con, POLLOUT, 0 }; poll(&f, 1, 100); continue; } _exit(3); } p += w; n -= w; } }
static void frame(int type, int aux, uint32_t id, const void *b, uint32_t n) {
  unsigned char h[12]; memcpy(h, &n, 4); h[4] = type; h[5] = aux; h[6] = h[7] = 0; memcpy(h + 8, &id, 4); put(h, 12); if (n) put(b, n); }
static void say(uint32_t id, const char *s) { frame('O', 2, id, s, strlen(s)); }
static run *find(uint32_t id) { for (int i = 0; i < MAXRUN; i++) if (runs[i].used && runs[i].id == id) return &runs[i]; return 0; }
static uint32_t forks(void) { char b[4096]; int f = open("/proc/stat", O_RDONLY | O_CLOEXEC); if (f < 0) return 0; ssize_t n = read(f, b, sizeof b - 1); close(f);
  if (n <= 0) return 0; b[n] = 0; char *p = strstr(b, "\nprocesses "); return p ? (uint32_t)strtoul(p + 11, 0, 10) : 0; }
static int nsof(int pid, char *out, size_t n) { char p[64]; snprintf(p, sizeof p, "/proc/%d/ns/mnt", pid); ssize_t k = readlink(p, out, n - 1); if (k <= 0) return 0; out[k] = 0; return 1; }
// every process in pid's mount namespace: f(pid, arg) for each
static void each(int pid, int self, void (*f)(int, void *), void *arg) {
  char ns[64], o[64]; if (!nsof(pid, ns, sizeof ns)) return; DIR *d = opendir("/proc"); struct dirent *e; if (!d) return;
  while ((e = readdir(d))) { int p = atoi(e->d_name); if (p <= 1 || (p == pid && !self)) continue; if (nsof(p, o, sizeof o) && !strcmp(o, ns)) f(p, arg); }
  closedir(d); }
typedef struct { char *b; size_t n, cap; } text;
static void line(int p, void *a) { text *t = a; char path[64], b[1024]; snprintf(path, sizeof path, "/proc/%d/stat", p); int f = open(path, O_RDONLY | O_CLOEXEC); if (f < 0) return;
  ssize_t n = read(f, b, sizeof b - 1); close(f); if (n <= 0) return; b[n] = 0; char *l = strchr(b, '('), *r = strrchr(b, ')'); if (!l || !r) return; *r = 0;
  char st = 0; unsigned long ut = 0, stt = 0; long rss = 0; // fields after ")": state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime ... rss is field 24
  char *q = r + 2; st = *q; int i = 3; for (char *x = strtok(q, " "); x; x = strtok(0, " "), i++) { if (i == 14) ut = strtoul(x, 0, 10); else if (i == 15) stt = strtoul(x, 0, 10); else if (i == 24) { rss = atol(x); break; } }
  if (t->n + 128 + strlen(l + 1) > t->cap) { t->cap = (t->cap + 4096) * 2; t->b = realloc(t->b, t->cap); }
  t->n += sprintf(t->b + t->n, "%d %c %lu %ld %s\n", p, st, ut + stt, rss, l + 1); }
static void sig1(int p, void *a) { int *s = a; if (!kill(p, s[0])) s[1]++; }
// walios's spawn: path, argv, envp, pairs of [child fd, parent fd], count | flags << 16 (1: setsid) -> pid or -errno
__attribute__((import_module("wali"), import_name("SYS_posix_spawn"))) long wali_spawn(long, long, long, long, long);
static void onpipe(int s) { (void)s; }
static void onchld(int s) { (void)s; int e = errno; char c = 1; (void)!write(sp[1], &c, 1); errno = e; }
static void nb(int fd) { fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK); }

static void freerun(run *r) {
  if (r->out >= 0) close(r->out); if (r->err >= 0 && r->err != r->out) close(r->err); if (r->in >= 0 && r->in != r->out) close(r->in);
  while (r->q) { chunk *c = r->q; r->q = c->next; free(c); } memset(r, 0, sizeof *r); }
// one read from a run's output; 0 when that end is finished
static int drain1(run *r, int *fd, int aux) {
  static unsigned char b[65536]; ssize_t n = read(*fd, b, sizeof b);
  if (n > 0) { frame('O', aux, r->id, b, n); return 1; }
  if (n < 0 && (errno == EAGAIN || errno == EINTR)) return 0;
  if (r->pty && fd == &r->out) r->in = -1; close(*fd); *fd = -1; return 0; }
static void drain(run *r) { while (r->out >= 0 && drain1(r, &r->out, 1)); while (r->err >= 0 && drain1(r, &r->err, 2)); }
static void maybe_done(run *r) {
  if (r->exited && !r->told && (r->out < 0 || !r->pty || r->grace <= 0)) { int x[2] = { r->code, r->forks }; frame('X', 0, r->id, x, 8); r->told = 1; }
  if (r->told && r->out < 0 && r->err < 0) { frame('D', 0, r->id, 0, 0); if (r->in >= 0) { close(r->in); r->in = -1; } } }
static void feed(run *r) {
  while (r->q && r->in >= 0) { chunk *c = r->q; ssize_t w = write(r->in, c->b + c->off, c->len - c->off);
    if (w < 0) { if (errno == EAGAIN) return; if (errno == EINTR) continue; while (r->q) { c = r->q; r->q = c->next; free(c); } r->qt = 0; break; }
    c->off += w; if (c->off == c->len) { r->q = c->next; if (!r->q) r->qt = 0; free(c); } }
  if (!r->q && r->inEOF && r->in >= 0 && !r->pty) { close(r->in); r->in = -1; } }

static void start(uint32_t id, unsigned char *p, uint32_t n) {
  run *r = 0; for (int i = 0; i < MAXRUN; i++) if (!runs[i].used) { r = &runs[i]; break; }
  int code = 127; if (!r || n < 8) { say(id, "pengd: too many runs\n"); frame('X', 0, id, &code, 4); return; }
  uint32_t flags; uint16_t cols, rows; memcpy(&flags, p, 4); memcpy(&cols, p + 4, 2); memcpy(&rows, p + 6, 2);
  char *argv[4096], *envp[4096]; int na = 0, ne = 0; char *s = (char *)p + 8, *e = (char *)p + n;
  while (s < e && *s && na < 4095) { argv[na++] = s; s += strlen(s) + 1; } argv[na] = 0; s++;
  while (s < e && *s && ne < 4095) { envp[ne++] = s; s += strlen(s) + 1; } envp[ne] = 0;
  if (!na) { say(id, "pengd: empty argv\n"); frame('X', 0, id, &code, 4); return; }
  memset(r, 0, sizeof *r); r->id = id; r->used = 1; r->out = r->err = r->in = -1;
  // A program starts through walios's own spawn call (wali-adapter.js spawn(): fd pairs and setsid only, no fork); this libc's
  // posix_spawn would want fork. pengd leaves no signal ignored, so the run starts with default signal handling. A pty's slave is
  // opened here and made the controlling terminal by busybox `setsid -c`.
  int a[2] = { -1, -1 }, b[2] = { -1, -1 }, c[2] = { -1, -1 }, m = -1, sl = -1, map[6]; char *av2[4100]; char **av = argv; int setsid_ = 1;
  if (flags & 1) {
    m = posix_openpt(O_RDWR | O_NOCTTY | O_CLOEXEC);
    if (m < 0 || grantpt(m) || unlockpt(m) || (sl = open(ptsname(m), O_RDWR | O_NOCTTY | O_CLOEXEC)) < 0) { say(id, "pengd: no pty\n"); goto fail; }
    struct winsize ws = { rows ? rows : 24, cols ? cols : 80, 0, 0 }; ioctl(m, TIOCSWINSZ, &ws);
    for (int i = 0; i < 3; i++) { map[2 * i] = i; map[2 * i + 1] = sl; }
    av2[0] = "/usr/bin/setsid"; av2[1] = "-c"; for (int i = 0; i <= na; i++) av2[i + 2] = argv[i]; av = av2; setsid_ = 0;
    r->pty = 1; r->out = r->in = m; r->grace = 3;
  } else {
    if (pipe2(a, O_CLOEXEC) || pipe2(b, O_CLOEXEC) || pipe2(c, O_CLOEXEC)) { say(id, "pengd: no pipes\n"); goto fail; }
    map[0] = 0; map[1] = a[0]; map[2] = 1; map[3] = b[1]; map[4] = 2; map[5] = c[1];
  }
  long pid = wali_spawn((long)av[0], (long)av, (long)envp, (long)map, 3 | (setsid_ << 16)); int rc = pid < 0 ? (int)-pid : 0;
  if (sl >= 0) close(sl);
  if (a[0] >= 0) { close(a[0]); close(b[1]); close(c[1]); r->in = a[1]; r->out = b[0]; r->err = c[0]; }
  if (rc) { char t[300]; snprintf(t, sizeof t, "pengd: %s: %s\n", argv[0], strerror(rc)); say(id, t); code = rc == ENOENT ? 127 : 126;
    frame('X', 0, id, &code, 4); r->told = 1; if (r->in >= 0) { close(r->in); } r->in = -1; return; }
  r->pid = pid; nb(r->out); if (r->err >= 0) nb(r->err); if (r->in >= 0 && !r->pty) nb(r->in);
  uint32_t up[2] = { pid, forks() }; frame('S', 0, id, up, 8); return;
fail:
  if (m >= 0) close(m); if (sl >= 0) close(sl); for (int i = 0; i < 2; i++) { if (a[i] >= 0) close(a[i]); if (b[i] >= 0) close(b[i]); if (c[i] >= 0) close(c[i]); }
  memset(r, 0, sizeof *r); frame('X', 0, id, &code, 4); }

static void reap(void) {
  int st, pid; while ((pid = waitpid(-1, &st, WNOHANG)) > 0) for (int i = 0; i < MAXRUN; i++) { run *r = &runs[i];
    if (!r->used || r->pid != pid || r->exited) continue; r->exited = 1; r->code = WIFEXITED(st) ? WEXITSTATUS(st) : 128 + WTERMSIG(st);
    r->forks = forks(); drain(r); maybe_done(r); break; } }

static void got(int type, uint32_t id, unsigned char *p, uint32_t n) {
  if (type == 'Q' && n >= 4) { int pid; memcpy(&pid, p, 4); text t = { 0 }; each(pid, 0, line, &t); frame('Q', 0, id, t.b ? t.b : "", t.n); free(t.b); return; }
  if (type == 'A' && n >= 12) { int s[2] = { 0, 0 }, pid, fl; memcpy(s, p, 4); memcpy(&pid, p + 4, 4); memcpy(&fl, p + 8, 4); each(pid, fl & 1, sig1, s); frame('A', 0, id, &s[1], 4); return; }
  run *r = type == 'R' ? 0 : find(id);
  if (type == 'R') start(id, p, n);
  else if (!r) return;
  else if (type == 'I') { if (r->in < 0) return; chunk *c = malloc(sizeof *c + n); c->next = 0; c->len = n; c->off = 0; memcpy(c->b, p, n);
    if (r->qt) r->qt->next = c; else r->q = c; r->qt = c; feed(r); }
  else if (type == 'E') { r->inEOF = 1; feed(r); }
  else if (type == 'W' && r->pty && n >= 4) { uint16_t cl, rw; memcpy(&cl, p, 2); memcpy(&rw, p + 2, 2); struct winsize ws = { rw, cl, 0, 0 }; ioctl(r->out, TIOCSWINSZ, &ws); }
  else if (type == 'K' && n >= 4 && r->pid > 0 && !r->exited) { int s; memcpy(&s, p, 4); if (kill(-r->pid, s)) kill(r->pid, s); }
  else if (type == 'C') freerun(r); }

int main(int argc, char **argv) {
  con = open(argc > 1 ? argv[1] : "/dev/hvc1", O_RDWR | O_NOCTTY | O_CLOEXEC);
  if (con < 0) { perror("pengd: console"); return 1; }
  struct termios t; if (!tcgetattr(con, &t)) { cfmakeraw(&t); t.c_cc[VMIN] = 1; t.c_cc[VTIME] = 0; tcsetattr(con, TCSANOW, &t); }
  struct sigaction np = { 0 }; np.sa_handler = onpipe; sigaction(SIGPIPE, &np, 0);   // not SIG_IGN: that would be inherited by every run pipe2(sp, O_CLOEXEC | O_NONBLOCK);
  struct sigaction sa = { 0 }; sa.sa_handler = onchld; sa.sa_flags = SA_RESTART | SA_NOCLDSTOP; sigaction(SIGCHLD, &sa, 0);
  frame('H', 0, 0, "pengd 1", 7);
  static unsigned char in[1 << 20]; uint32_t have = 0;
  struct pollfd pf[2 + MAXRUN * 2]; run *who[2 + MAXRUN * 2]; int what[2 + MAXRUN * 2];
  for (;;) {
    int k = 0; pf[k].fd = con; pf[k].events = POLLIN; k++; pf[k].fd = sp[0]; pf[k].events = POLLIN; k++;
    int pty_wait = 0;
    for (int i = 0; i < MAXRUN; i++) { run *r = &runs[i]; if (!r->used) continue;
      if (r->out >= 0) { pf[k].fd = r->out; pf[k].events = POLLIN | (r->pty && r->q ? POLLOUT : 0); who[k] = r; what[k++] = 1; }
      if (r->err >= 0) { pf[k].fd = r->err; pf[k].events = POLLIN; who[k] = r; what[k++] = 2; }
      if (!r->pty && r->in >= 0 && r->q) { pf[k].fd = r->in; pf[k].events = POLLOUT; who[k] = r; what[k++] = 0; }
      if (r->exited && !r->told) pty_wait = 1; }
    int n = poll(pf, k, pty_wait ? 30 : 1000);
    if (n < 0 && errno != EINTR) continue;
    if (pf[1].revents) { char c[64]; while (read(sp[0], c, sizeof c) > 0); }
    for (int i = 2; i < k; i++) { if (!pf[i].revents) continue; run *r = who[i];
      if (what[i] == 0 || (pf[i].revents & POLLOUT)) feed(r);
      if (what[i] == 1 && r->out >= 0 && (pf[i].revents & (POLLIN | POLLHUP | POLLERR))) { if (r->pty && (pf[i].revents & (POLLHUP | POLLERR)) && !(pf[i].revents & POLLIN)) { close(r->out); r->out = r->in = -1; } else drain1(r, &r->out, 1); }
      if (what[i] == 2 && r->err >= 0 && (pf[i].revents & (POLLIN | POLLHUP | POLLERR))) drain1(r, &r->err, 2);
      maybe_done(r); }
    reap();
    for (int i = 0; i < MAXRUN; i++) { run *r = &runs[i]; if (r->used && r->exited && !r->told) { if (n == 0) r->grace--; maybe_done(r); } }
    if (pf[0].revents & POLLIN) {
      ssize_t g = read(con, in + have, sizeof in - have); if (g > 0) have += g;
      uint32_t o = 0;
      while (have - o >= 12) { uint32_t len, id; memcpy(&len, in + o, 4); memcpy(&id, in + o + 8, 4);
        if (len > sizeof in - 12) _exit(4);
        if (have - o - 12 < len) break; got(in[o + 4], id, in + o + 12, len); o += 12 + len; }
      memmove(in, in + o, have - o); have -= o; }
  }
}
