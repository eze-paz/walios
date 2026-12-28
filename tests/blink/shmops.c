// Every kind of access to memory shared by processes: locked instructions of four processes at once,
// 16 bytes, unaligned, across pages, string instructions, system calls that read and write there,
// what the file has afterwards, truncation, unmapping. One line per part, "ok" or what was wrong.
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <unistd.h>

#define PAGES 16
#define N 20000
typedef unsigned char u8;
static u8 *map(int fd) { return mmap(0, PAGES * 4096, PROT_READ | PROT_WRITE, MAP_SHARED | (fd < 0 ? MAP_ANONYMOUS : 0), fd, 0); }
// (as bytes: tcc has no SSE) xmm1 = *src unaligned; *dst = xmm1 unaligned / aligned; xmm1 = *src aligned
static void move16(void *dst, const void *src, int aligned) {
  if (aligned & 1) __asm__ volatile(".byte 0x66,0x0f,0x6f,0x08" : : "a"(src)); else __asm__ volatile(".byte 0xf3,0x0f,0x6f,0x08" : : "a"(src));
  if (aligned & 2) __asm__ volatile(".byte 0x66,0x0f,0x7f,0x0a" : : "d"(dst) : "memory"); else __asm__ volatile(".byte 0xf3,0x0f,0x7f,0x0a" : : "d"(dst) : "memory");
}
static void say(const char *what, int bad) { if (bad) printf("%s: WRONG %d\n", what, bad); else printf("%s: ok\n", what); }

// value 0..15 add, xadd, inc, or/and bit, xchg lock, cmpxchg loop, sub
static void work(u8 *s, int me) {
  uint64_t *q = (uint64_t *)s; uint32_t *d = (uint32_t *)(s + 256); uint16_t *w = (uint16_t *)(s + 512); u8 *b = s + 640;
  for (int i = 0; i < N; ++i) {
    __asm__ volatile("lock addq $3,%0" : "+m"(q[0]));
    { uint64_t x = 1; __asm__ volatile("lock xaddq %0,%1" : "+r"(x), "+m"(q[1])); }
    __asm__ volatile("lock incl %0" : "+m"(d[0]));
    __asm__ volatile("lock decl %0" : "+m"(d[1]));
    __asm__ volatile("lock incw %0" : "+m"(w[0]));
    __asm__ volatile("lock incb %0" : "+m"(b[0]));
    __asm__ volatile("lock subl $2,%0" : "+m"(d[2]));
    { uint32_t old = d[3], neu; u8 ok; do { neu = old + 5; __asm__ volatile("lock cmpxchgl %3,%1; sete %2" : "+a"(old), "+m"(d[3]), "=q"(ok) : "r"(neu)); } while (!ok); }
    { uint32_t l; do { l = 1; __asm__ volatile("xchgl %0,%1" : "+r"(l), "+m"(d[4])); } while (l); d[5]++; __asm__ volatile("movl $0,%0" : "=m"(d[4])); }
    { __asm__ volatile("lock btsl %1,%0" : "+m"(d[8]) : "r"(me)); __asm__ volatile("lock btrl %1,%0" : "+m"(d[8]) : "r"(me)); }
    { // cmpxchg16b: two counters that always move together
      uint64_t *p = q + 40, lo = p[0], hi = p[1]; u8 ok;
      do { uint64_t nl = lo + 1, nh = hi + 2; __asm__ volatile("lock cmpxchg16b (%3); sete %2" : "+a"(lo), "+d"(hi), "=q"(ok) : "r"(p), "b"(nl), "c"(nh) : "memory"); } while (!ok); }
  }
}

int main(void) {
  setvbuf(stdout, 0, _IOLBF, 0);
  u8 *s = map(-1);
  int bad = 0, st;
  for (int i = 1; i < 4; ++i) if (!fork()) { work(s, i); _exit(0); }
  work(s, 0);
  while (wait(&st) > 0) if (st) bad |= 1 << 20;
  uint64_t *q = (uint64_t *)s; uint32_t *d = (uint32_t *)(s + 256);
  bad |= (q[0] != 12 * N) | (q[1] != 4 * N) << 1 | (d[0] != 4 * N) << 2 | (d[1] != (uint32_t)(-4 * N)) << 3 |
         (*(uint16_t *)(s + 512) != (uint16_t)(4 * N)) << 4 | (s[640] != (u8)(4 * N)) << 5 | (d[2] != (uint32_t)(-8 * N)) << 6 |
         (d[3] != 20 * N) << 7 | (d[5] != 4 * N) << 8 | (d[8] != 0) << 9 | (q[40] != 4 * N || q[41] != 8 * N) << 10;
  say("locked", bad);

  // plain accesses, checked by a child that sees the same memory
  bad = 0;
  u8 *t = s + 4096, x16[16], y16[16];
  for (int i = 0; i < 16; ++i) x16[i] = i * 7 + 1;
  for (int off = 0; off < 24; ++off) {
    u8 *p = t + 4096 - 12 + off;   // some across the page
    memset(t + 4096 - 32, 0xEE, 64);
    move16(p, x16, 0); move16(y16, p, 0);
    if (memcmp(x16, y16, 16) || p[-1] != 0xEE || p[16] != 0xEE) bad |= 1;
    *(volatile uint64_t *)p = 0x1122334455667788u + off; if (*(volatile uint64_t *)p != 0x1122334455667788u + off || p[8] != x16[8]) bad |= 2;
    *(volatile uint32_t *)(p + 1) = 0xAABBCCDD; if (p[1] != 0xDD || p[4] != 0xAA || *(volatile uint32_t *)(p + 1) != 0xAABBCCDD) bad |= 4;
    *(volatile uint16_t *)(p + 3) = 0x1234; if (p[3] != 0x34 || p[4] != 0x12) bad |= 8;
  }
  move16(t + 64, x16, 2); move16(y16, t + 64, 1);
  if (memcmp(x16, y16, 16) || memcmp(t + 64, x16, 16)) bad |= 16;
  say("plain", bad);

  bad = 0;
  u8 *priv = malloc(3 * 4096), *priv2 = malloc(3 * 4096);
  for (int i = 0; i < 3 * 4096; ++i) priv[i] = i * 31 >> 3;
  for (int n = 1; n < 9000; n = n * 3 + 1) {
    u8 *a = t + 100; const u8 *f = priv; long c = n;
    __asm__ volatile("rep movsb" : "+D"(a), "+S"(f), "+c"(c) : : "memory");
    a = priv2; f = t + 100; c = n; __asm__ volatile("rep movsb" : "+D"(a), "+S"(f), "+c"(c) : : "memory");
    if (memcmp(priv, priv2, n)) bad |= 1;
    a = t + 5 * 4096 + 8; f = t + 100; c = n / 8; __asm__ volatile("rep movsq" : "+D"(a), "+S"(f), "+c"(c) : : "memory");   // live to live
    if (memcmp(priv, t + 5 * 4096 + 8, n / 8 * 8)) bad |= 2;
    a = t + 100; c = n; __asm__ volatile("rep stosb" : "+D"(a), "+c"(c) : "a"(0x5A) : "memory");
    for (int i = 0; i < n; ++i) if (t[100 + i] != 0x5A) { bad |= 4; break; }
  }
  strcpy((char *)t, "abc"); { u8 *a = t + 3, *f = t; long c = 30; __asm__ volatile("rep movsb" : "+D"(a), "+S"(f), "+c"(c) : : "memory"); }   // the pattern repeats
  if (memcmp(t, "abcabcabcabcabcabcabcabcabcabcabc", 33)) bad |= 8;
  say("strings", bad);

  // system calls
  bad = 0;
  char *path = (char *)t + 4096 - 6; strcpy(path, "/tmp/shmops");   // across a page
  int fd = open(path, O_RDWR | O_CREAT | O_TRUNC, 0600);
  if (fd < 0) bad |= 1;
  memcpy(s + 3000, priv, 9000);
  if (write(fd, s + 3000, 9000) != 9000) bad |= 2;
  memset(s + 3000, 0, 9000); if (pread(fd, s + 3000, 9000, 0) != 9000 || memcmp(s + 3000, priv, 9000)) bad |= 4;
  { struct iovec *v = (struct iovec *)(s + 32); v[0].iov_base = s + 20000; v[0].iov_len = 5; v[1].iov_base = priv2; v[1].iov_len = 100;
    lseek(fd, 0, SEEK_SET); if (readv(fd, v, 2) != 105 || memcmp(s + 20000, priv, 5) || memcmp(priv2, priv + 5, 100)) bad |= 8; }
  { struct stat *z = (struct stat *)(s + 8192 - 40); if (fstat(fd, z) || z->st_size != 9000) bad |= 16; }
  { int *p = (int *)(s + 128); if (pipe(p) || write(p[1], "hey", 3) != 3 || read(p[0], s + 200, 9) != 3 || memcmp(s + 200, "hey", 3)) bad |= 32; }
  say("syscalls", bad);

  // the file: what is stored is read, what is written is seen, truncation empties, two maps are one
  bad = 0;
  ftruncate(fd, PAGES * 4096);
  u8 *m1 = map(fd), *m2 = map(fd), c[8];
  m1[5000] = 77; if (m2[5000] != 77) bad |= 1;
  if (pread(fd, c, 1, 5000) != 1 || c[0] != 77) bad |= 2;
  c[0] = 99; pwrite(fd, c, 1, 5001); if (m1[5001] != 99) bad |= 4;
  if (!fork()) { m2[5002] = 55; munmap(m2, PAGES * 4096); _exit(m1[5002] != 55); }
  wait(&st); if (st || m1[5002] != 55) bad |= 8;
  munmap(m2, PAGES * 4096); if (m1[5002] != 55) bad |= 16;
  ftruncate(fd, 5001); ftruncate(fd, PAGES * 4096); if (m1[5000] != 77 || m1[5001] || m1[5002]) bad |= 32;
  m1[9000] = 11; munmap(m1 + 4096, 4096 * 2); if (pread(fd, c, 1, 9000) != 1 || c[0] != 11) bad |= 64;
  m1[1] = 42; munmap(m1, PAGES * 4096); close(fd);
  fd = open("/tmp/shmops", O_RDONLY); if (pread(fd, c, 1, 1) != 1 || c[0] != 42) bad |= 128;
  u8 *r = mmap(0, 4096, PROT_READ, MAP_SHARED, fd, 0), *cow = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0);
  if (r[1] != 42 || cow[1] != 42) bad |= 256;
  cow[1] = 1; if (r[1] != 42) bad |= 512;
  unlink("/tmp/shmops");
  say("file", bad);

  // as Wine's server shares its objects: a deleted file sent over a socket, read-only on the other side
  // and put over reserved memory, then a longer file and new maps of it on both sides
  bad = 0;
  { int sv[2], at[2]; char buf[1]; pipe(at); socketpair(AF_UNIX, SOCK_STREAM, 0, sv);
    char cb[CMSG_SPACE(sizeof(int))]; struct iovec v = {buf, 1};
    struct msghdr h = {.msg_iov = &v, .msg_iovlen = 1, .msg_control = cb, .msg_controllen = sizeof(cb)};
    if (!fork()) {
      int got = -1, e = 0; recvmsg(sv[1], &h, 0); memcpy(&got, CMSG_DATA(CMSG_FIRSTHDR(&h)), sizeof(int));
      u8 *w = mmap(0, 1 << 20, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
      volatile u8 *a = mmap(w, 65536, PROT_READ, MAP_SHARED | MAP_FIXED, got, 0);
      if (a[100] != 1) e |= 1;
      write(sv[1], "x", 1); read(sv[1], buf, 1);
      if (a[100] != 2) e |= 2;
      volatile u8 *b = mmap(w + 65536, 131072, PROT_READ, MAP_SHARED | MAP_FIXED, got, 0);
      if (b[100] != 2) e |= 4;
      if (b[70000] != 3) e |= 8;
      write(sv[1], "x", 1); read(sv[1], buf, 1);
      if (b[70000] != 4 || a[200] != 5 || b[200] != 5) e |= 16;
      _exit(e);
    }
    int g = open("/tmp/shmops2", O_RDWR | O_CREAT | O_EXCL, 0600); unlink("/tmp/shmops2"); ftruncate(g, 65536);
    u8 *a = mmap(0, 65536, PROT_READ | PROT_WRITE, MAP_SHARED, g, 0); a[100] = 1;
    h.msg_controllen = sizeof(cb); struct cmsghdr *c = CMSG_FIRSTHDR(&h); c->cmsg_level = SOL_SOCKET; c->cmsg_type = SCM_RIGHTS; c->cmsg_len = CMSG_LEN(sizeof(int));
    memcpy(CMSG_DATA(c), &g, sizeof(int)); sendmsg(sv[0], &h, 0); read(sv[0], buf, 1);
    a[100] = 2; ftruncate(g, 131072); u8 *b = mmap(0, 131072, PROT_READ | PROT_WRITE, MAP_SHARED, g, 0); b[70000] = 3;
    write(sv[0], "x", 1); read(sv[0], buf, 1); b[70000] = 4; b[200] = 5; write(sv[0], "x", 1);
    wait(&st); bad = WEXITSTATUS(st); }
  say("sent", bad);

  // a private map shows what others store through theirs until it is written to; then only that page is its own
  bad = 0;
  { int at[2], bk[2], e = 0; char x; pipe(at); pipe(bk);
    int g = open("/tmp/shmops3", O_RDWR | O_CREAT | O_TRUNC, 0600); ftruncate(g, 16384);
    volatile u8 *a = mmap(0, 16384, PROT_READ | PROT_WRITE, MAP_SHARED, g, 0); a[10] = 1;
    if (!fork()) {
      int h = open("/tmp/shmops3", O_RDONLY);
      volatile u8 *p = mmap(0, 16384, PROT_READ | PROT_WRITE, MAP_PRIVATE, h, 0);
      if (p[10] != 1 || p[4106] != 0) e |= 1;
      write(bk[1], "x", 1); read(at[0], &x, 1);
      if (p[10] != 2 || p[4106] != 2) e |= 2;
      p[11] = 9; p[8192] += 3;
      if (pread(h, (void *)(p + 12300), 5, 0) != 5) e |= 4;   // a system call's store
      write(bk[1], "x", 1); read(at[0], &x, 1);
      if (p[10] != 2 || p[11] != 9 || p[4106] != 3 || p[8192] != 3) e |= 8;
      mprotect((void *)p, 16384, PROT_READ); if (p[4106] != 3 || p[11] != 9) e |= 16;
      _exit(e);
    }
    read(bk[0], &x, 1); a[10] = a[4106] = 2; write(at[1], "x", 1); read(bk[0], &x, 1);
    if (a[11] || a[8192] || a[12300]) bad |= 32;
    a[10] = a[4106] = 3; a[8192] = 7; write(at[1], "x", 1); wait(&st); bad |= WEXITSTATUS(st) | !WIFEXITED(st) << 7; unlink("/tmp/shmops3"); }
  say("private", bad);

  // code written through one map and run through another
  bad = 0;
  int mf = memfd_create("code", 0); ftruncate(mf, 8192);
  u8 *rw = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_SHARED, mf, 0), *rx = mmap(0, 8192, PROT_READ | PROT_EXEC, MAP_SHARED, mf, 0);
  int sum = 0;
  for (int i = 0; i < 300; ++i) { rw[100] = 0xB8; *(int *)(rw + 101) = i; rw[105] = 0xC3; for (int k = 0; k < 30; ++k) sum += ((int (*)(void))(rx + 100))(); }
  if (sum != 299 * 300 / 2 * 30) bad = 1;
  say("code", bad);
  return 0;
}
