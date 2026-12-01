/* stackprobe: what a program learns about its own stack and about mremap(), against Linux.
 *   STACK <who> lo=.. size=.. local=.. OK|BAD   pthread_getattr_np's stack contains a local
 *   MREMAP <case> OK|BAD                          mremap() answers as Linux does
 * Built by .github/workflows/sysroot32-stack.yml; run it in walios (both engines). */
#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>

static int bad;

static void check(const char *who)
{
	pthread_attr_t a;
	void *lo = 0;
	size_t sz = 0;
	volatile char local = 1;
	pthread_getattr_np(pthread_self(), &a);
	pthread_attr_getstack(&a, &lo, &sz);
	pthread_attr_destroy(&a);
	int ok = (char *)lo <= (char *)&local && (char *)&local < (char *)lo + sz && sz >= 64 * 1024;
	printf("STACK %s lo=%p size=%zu local=%p %s\n", who, lo, sz, (void *)&local, ok ? "OK" : "BAD");
	bad += !ok;
}

static void *thread_main(void *x) { (void)x; check("thread"); return 0; }

static void mr(const char *name, int ok)
{
	printf("MREMAP %s %s\n", name, ok ? "OK" : "BAD");
	bad += !ok;
}

int main(void)
{
	check("main");
	pthread_t t;
	if (pthread_create(&t, 0, thread_main, 0) == 0) pthread_join(t, 0);
	else printf("STACK thread (pthread_create failed: %s) SKIP\n", strerror(errno));

	/* an address that was never mapped: EFAULT, as Linux (musl's old main-thread probe hit this) */
	void *r = mremap((void *)(uintptr_t)-8192, 4096, 8192, 0);
	mr("unmapped-efault", r == MAP_FAILED && errno == EFAULT);
	char *p = mmap(0, 65536, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	if (p == MAP_FAILED) { printf("MREMAP mmap failed BAD\n"); return 1; }
	memset(p, 'w', 65536);
	/* growing without MREMAP_MAYMOVE: Linux answers ENOMEM when it cannot grow in place */
	r = mremap(p, 65536, 4 * 65536, 0);
	mr("grow-no-maymove", (r == MAP_FAILED && errno == ENOMEM) || r == p);
	/* growing with MREMAP_MAYMOVE: a mapping that keeps the contents */
	char *q = mremap(p, 65536, 4 * 65536, MREMAP_MAYMOVE);
	mr("grow-maymove", q != MAP_FAILED && q[0] == 'w' && q[65535] == 'w');
	if (q != MAP_FAILED) { q[4 * 65536 - 1] = 'x'; munmap(q, 4 * 65536); }
	/* shrinking keeps the address */
	char *s = mmap(0, 4 * 65536, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	r = mremap(s, 4 * 65536, 65536, 0);
	mr("shrink-in-place", r == s);
	printf("STACKPROBE %s\n", bad ? "FAIL" : "PASS");
	return bad ? 1 : 0;
}
