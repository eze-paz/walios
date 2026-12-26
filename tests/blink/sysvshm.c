// System V shared memory between a process and its child: get, attach, both see each other's
// writes, the attach count, removal.
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/ipc.h>
#include <sys/shm.h>
#include <sys/wait.h>
#include <unistd.h>
int main(void) {
  struct shmid_ds ds; int st, key = 0x5a5a0000 + (getpid() & 0xffff);
  int id = shmget(key, 5000, IPC_CREAT | IPC_EXCL | 0600);
  char *p = shmat(id, 0, 0);
  if (id == -1 || p == (void *)-1) { perror("shm"); return 1; }
  printf("excl %d", shmget(key, 5000, IPC_CREAT | IPC_EXCL | 0600) == -1 && errno == EEXIST);
  strcpy(p, "parent"); fflush(stdout);
  if (!fork()) {
    char *q = shmat(shmget(key, 0, 0), 0, 0);
    if (q == (void *)-1 || strcmp(q, "parent")) _exit(1);
    strcpy(q + 4990, "child"); shmdt(q); _exit(7);
  }
  wait(&st); printf(" child %d back %s", WEXITSTATUS(st), p + 4990);
  shmctl(id, IPC_STAT, &ds); printf(" size %d attached %d mine %d", (int)ds.shm_segsz, (int)ds.shm_nattch, ds.shm_cpid == getpid());
  printf(" detach %d", shmdt(p)); shmctl(id, IPC_STAT, &ds); printf(" attached %d", (int)ds.shm_nattch);
  printf(" remove %d", shmctl(id, IPC_RMID, 0)); printf(" gone %d\n", shmget(key, 0, 0) == -1 && errno == ENOENT);
  return 0;
}
