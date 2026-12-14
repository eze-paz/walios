/* POSIX named semaphores for walios python (_multiprocessing.SemLock).
 *
 * musl's sem_open maps /dev/shm/sem.NAME MAP_SHARED and its sem_wait/sem_post are atomics and
 * futexes on that memory. walios processes do not share memory (each has its own wasm memory),
 * so two processes that open the same name would count on two separate copies. Here a named
 * semaphore is that same file, but its count lives IN the file: every operation takes the
 * file's flock, reads the 4-byte count, changes it and writes it back -- coherent across
 * processes through the kernel. sem_wait polls (sleeping 20 us, doubling up to 2 ms).
 *
 * Linked with --wrap=sem_open,sem_close,sem_unlink,sem_wait,sem_trywait,sem_timedwait,
 * sem_post,sem_getvalue: a sem_t this file did not hand out (sem_init: CPython's own thread
 * locks) goes to musl's real function unchanged. */
#include <semaphore.h>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#include <errno.h>
#include <string.h>
#include <stdlib.h>
#include <stdio.h>
#include <stdarg.h>
#include <limits.h>
#include <time.h>
#include <pthread.h>

int __real_sem_wait(sem_t *);
int __real_sem_trywait(sem_t *);
int __real_sem_timedwait(sem_t *restrict, const struct timespec *restrict);
int __real_sem_post(sem_t *);
int __real_sem_getvalue(sem_t *restrict, int *restrict);
int __real_sem_close(sem_t *);

#define MAXSEM 256
struct wsem { sem_t s; int fd; };
static struct wsem *volatile tab[MAXSEM];
static volatile int ntab;
static pthread_mutex_t tab_mu = PTHREAD_MUTEX_INITIALIZER;

static struct wsem *find(sem_t *s)
{
	if (!ntab) return 0;                       /* the common case: no named semaphore exists */
	for (int i = 0; i < MAXSEM; i++) if (tab[i] && &tab[i]->s == s) return tab[i];
	return 0;
}

static int path_of(const char *name, char *buf, size_t n)
{
	while (*name == '/') name++;
	if (!*name || strchr(name, '/') || strlen(name) > NAME_MAX - 4) { errno = EINVAL; return -1; }
	snprintf(buf, n, "/dev/shm/sem.%s", name);
	return 0;
}

static int rd(int fd, int *v)
{
	int x = 0;
	ssize_t r = pread(fd, &x, sizeof x, 0);
	if (r < 0) return -1;
	*v = r == sizeof x ? x : 0;
	return 0;
}
static int wr(int fd, int v) { return pwrite(fd, &v, sizeof v, 0) == sizeof v ? 0 : -1; }
static int lk(int fd, int op) { int r; while ((r = flock(fd, op)) < 0 && errno == EINTR); return r; }

sem_t *__wrap_sem_open(const char *name, int oflag, ...)
{
	char path[NAME_MAX + 16];
	mode_t mode = 0; unsigned value = 0;
	if (oflag & O_CREAT) {
		va_list ap; va_start(ap, oflag);
		mode = va_arg(ap, mode_t); value = va_arg(ap, unsigned);
		va_end(ap);
		if (value > SEM_VALUE_MAX) { errno = EINVAL; return SEM_FAILED; }
	}
	if (path_of(name, path, sizeof path) < 0) return SEM_FAILED;
	mkdir("/dev/shm", 01777);
	int fd = open(path, (oflag & (O_CREAT | O_EXCL)) | O_RDWR | O_CLOEXEC, mode);
	if (fd < 0) return SEM_FAILED;
	if (oflag & O_CREAT) {                     /* a new semaphore starts at value */
		struct stat st;
		if (lk(fd, LOCK_EX) == 0) {
			if (fstat(fd, &st) == 0 && st.st_size == 0) wr(fd, (int)value);
			lk(fd, LOCK_UN);
		}
	}
	struct wsem *w = calloc(1, sizeof *w);
	if (!w) { close(fd); errno = ENOMEM; return SEM_FAILED; }
	w->fd = fd;
	pthread_mutex_lock(&tab_mu);
	int i = 0;
	while (i < MAXSEM && tab[i]) i++;
	if (i == MAXSEM) { pthread_mutex_unlock(&tab_mu); close(fd); free(w); errno = EMFILE; return SEM_FAILED; }
	tab[i] = w; ntab++;
	pthread_mutex_unlock(&tab_mu);
	return &w->s;
}

int __wrap_sem_close(sem_t *s)
{
	struct wsem *w = find(s);
	if (!w) return __real_sem_close(s);
	pthread_mutex_lock(&tab_mu);
	for (int i = 0; i < MAXSEM; i++) if (tab[i] == w) { tab[i] = 0; ntab--; }
	pthread_mutex_unlock(&tab_mu);
	close(w->fd); free(w);
	return 0;
}

int __wrap_sem_unlink(const char *name)
{
	char path[NAME_MAX + 16];
	if (path_of(name, path, sizeof path) < 0) return -1;
	return unlink(path);
}

int __wrap_sem_post(sem_t *s)
{
	struct wsem *w = find(s);
	if (!w) return __real_sem_post(s);
	if (lk(w->fd, LOCK_EX) < 0) return -1;
	int v, r = rd(w->fd, &v);
	if (r == 0 && v == SEM_VALUE_MAX) { errno = EOVERFLOW; r = -1; }
	if (r == 0) r = wr(w->fd, v + 1);
	lk(w->fd, LOCK_UN);
	return r;
}

int __wrap_sem_trywait(sem_t *s)
{
	struct wsem *w = find(s);
	if (!w) return __real_sem_trywait(s);
	if (lk(w->fd, LOCK_EX) < 0) return -1;
	int v, r = rd(w->fd, &v);
	if (r == 0) { if (v > 0) r = wr(w->fd, v - 1); else { errno = EAGAIN; r = -1; } }
	lk(w->fd, LOCK_UN);
	return r;
}

/* abs: CLOCK_REALTIME deadline, or NULL (wait forever) */
static int wait_until(sem_t *s, const struct timespec *abs)
{
	long ns = 20000;
	for (;;) {
		if (__wrap_sem_trywait(s) == 0) return 0;
		if (errno != EAGAIN) return -1;
		struct timespec d = { 0, ns };
		if (abs) {
			struct timespec now;
			clock_gettime(CLOCK_REALTIME, &now);
			long long left = (long long)(abs->tv_sec - now.tv_sec) * 1000000000LL + (abs->tv_nsec - now.tv_nsec);
			if (left <= 0) { errno = ETIMEDOUT; return -1; }
			if (left < ns) d.tv_nsec = (long)left;
		}
		if (nanosleep(&d, 0) < 0 && errno == EINTR) return -1;   /* a signal: EINTR, as sem_wait */
		if (ns < 2000000) ns *= 2;
	}
}

int __wrap_sem_wait(sem_t *s)
{
	if (!find(s)) return __real_sem_wait(s);
	return wait_until(s, 0);
}

int __wrap_sem_timedwait(sem_t *restrict s, const struct timespec *restrict abs)
{
	if (!find(s)) return __real_sem_timedwait(s, abs);
	if (abs->tv_nsec < 0 || abs->tv_nsec >= 1000000000) { errno = EINVAL; return -1; }
	return wait_until(s, abs);
}

int __wrap_sem_getvalue(sem_t *restrict s, int *restrict val)
{
	struct wsem *w = find(s);
	if (!w) return __real_sem_getvalue(s, val);
	if (lk(w->fd, LOCK_SH) < 0) return -1;
	int r = rd(w->fd, val);
	lk(w->fd, LOCK_UN);
	return r;
}
