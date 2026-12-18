// pty SECONDS KEYS program args...: runs a program on a terminal of 80 x 24, types KEYS after a second, and prints what it wrote
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
extern char **environ;
int main(int c, char **v) { int m = posix_openpt(O_RDWR | O_NOCTTY); grantpt(m); unlockpt(m); char name[64]; strcpy(name, ptsname(m)); struct winsize w = { 24, 80 }; ioctl(m, TIOCSWINSZ, &w);
  pid_t p = vfork(); if (!p) { setsid(); int s = open(name, O_RDWR); ioctl(s, TIOCSCTTY, 0); dup2(s, 0); dup2(s, 1); dup2(s, 2); if (s > 2) close(s); close(m); execve(v[3], v + 3, environ); _exit(127); }
  char k[999]; int n = 0; for (char *q = v[2]; *q; q++) if (*q == '^') { q++; k[n++] = *q & 31; } else k[n++] = *q;
  int ms = atoi(v[1]) * 1000, at = 0, sent = 0; char b[4096]; struct pollfd f = { m, POLLIN }; while (at < ms) { if (!sent && at >= 1000) { write(m, k, n); sent = 1; } int r = poll(&f, 1, 50); if (r > 0) { int g = read(m, b, sizeof b); if (g <= 0) break; fwrite(b, 1, g, stdout); } else at += 50; }
  kill(p, SIGHUP); int st; waitpid(p, &st, 0); return 0; }
