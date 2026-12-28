// recvmsg() at the end of a socketpair: 0 bytes and no control data, whatever the caller's
// buffer still holds from the message before (Wine's server reuses it).
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/uio.h>
#include <unistd.h>
int main(void) {
  int s[2], p[2], n; char b[8] = "x";
  union { struct cmsghdr h; char c[CMSG_SPACE(sizeof(int))]; } u;
  struct iovec io = {b, 1};
  struct msghdr m = {.msg_iov = &io, .msg_iovlen = 1, .msg_control = &u, .msg_controllen = sizeof(u)};
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, s) || pipe(p)) return 1;
  memset(&u, 0, sizeof(u));
  u.h.cmsg_len = CMSG_LEN(sizeof(int)), u.h.cmsg_level = SOL_SOCKET, u.h.cmsg_type = SCM_RIGHTS;
  memcpy(CMSG_DATA(&u.h), &p[1], sizeof(int));
  n = sendmsg(s[0], &m, 0), printf("sent %d\n", n);
  close(s[0]);
  for (int i = 0; i < 3; i++) {
    int fd = -1;
    io.iov_len = sizeof(b), m.msg_controllen = sizeof(u), m.msg_flags = 0x55;
    n = recvmsg(s[1], &m, i == 1 ? MSG_PEEK : 0);
    if (n < 0) { perror("recvmsg"); continue; }
    if (CMSG_FIRSTHDR(&m)) memcpy(&fd, CMSG_DATA(&u.h), sizeof(int));
    printf("got %d, control %d, a descriptor: %s, flags %#x\n", n, (int)m.msg_controllen, fd >= 0 ? "yes" : "no", m.msg_flags);
    if (fd >= 0) printf("it works: %d\n", (int)write(fd, "y", 1));
  }
  return 0;
}
