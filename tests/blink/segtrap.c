// Segment registers and faults as a Linux program sees them: mov from and to a segment
// register, iretq, and the trap number, error code and address a signal handler is given.
// Wine needs all of it (its system calls read cs and ss, and return with iretq).
#define _GNU_SOURCE
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <ucontext.h>
static volatile long got_sig, got_code, got_trap, got_err, got_cs, got_ss, got_addr, got_cr2;
extern char resume[];
static void h(int sig, siginfo_t *si, void *v) {
  greg_t *g = ((ucontext_t *)v)->uc_mcontext.gregs;
  got_sig = sig, got_code = si->si_code, got_trap = g[REG_TRAPNO], got_err = g[REG_ERR];
  got_cs = g[REG_CSGSFS] & 0xffff, got_ss = g[REG_CSGSFS] >> 48 & 0xffff;
  got_addr = (long)si->si_addr, got_cr2 = g[REG_CR2];
  g[REG_RIP] = g[REG_R15];
}
#define FAULT(what, base, page, code, ...)                                                  \
  do {                                                                                      \
    got_sig = 0;                                                                            \
    asm volatile("lea 1f(%%rip),%%r15\n\tmov %%rsp,%%r14\n\t" code "\n1:\tmov %%r14,%%rsp"  \
                 :: __VA_ARGS__ : "r14", "r15", "rax", "rcx", "rdx", "rdi", "cc", "memory");              \
    printf("%s: signal %ld code %ld trap %ld error %#lx cs %#lx ss %#lx", what, got_sig,    \
           got_code, got_trap, got_err, got_cs, got_ss);                                    \
    if (page) printf(" address +%ld cr2 +%ld", got_addr - (long)(base), got_cr2 - (long)(base)); \
    printf("\n");                                                                           \
  } while (0)
int main(void) {
  struct sigaction sa = {.sa_sigaction = h, .sa_flags = SA_SIGINFO | SA_ONSTACK};
  static char alt[65536]; stack_t ss_alt = {.ss_sp = alt, .ss_size = sizeof(alt)};
  sigaltstack(&ss_alt, 0);
  int sigs[] = {SIGSEGV, SIGILL, SIGTRAP, SIGFPE, SIGBUS};
  for (int i = 0; i < 5; i++) sigaction(sigs[i], &sa, 0);
  setvbuf(stdout, 0, _IONBF, 0);

  unsigned long r = -1, r32 = -1, r16 = -1, m = -1, ds, es, ss;
  asm volatile("mov %%cs,%q0\n\tmov %%cs,%k1\n\tmov %%cs,%w2\n\tmovw %%cs,%3" : "+r"(r), "+r"(r32), "+r"(r16), "+m"(m));
  printf("cs: %#lx %#lx %#lx %#lx\n", r, r32, r16, m);
  asm volatile("mov %%ds,%q0\n\tmov %%es,%q1\n\tmov %%ss,%q2" : "=r"(ds), "=r"(es), "=r"(ss));
  printf("ds es ss: %#lx %#lx %#lx\n", ds, es, ss);
  asm volatile("mov %k3,%%ds\n\tmov %k3,%%es\n\tmov %k4,%%ss\n\tmov %%ds,%q0\n\tmov %%es,%q1\n\tmov %%ss,%q2\n\tmov %k5,%%ds\n\tmov %k5,%%es"
               : "=&r"(ds), "=&r"(es), "=&r"(ss) : "r"(0x2b), "r"(0x2b), "r"(0));
  printf("loaded: %#lx %#lx %#lx\n", ds, es, ss);

  // iretq: often enough for the translator, to an address, with flags and a stack of its own
  static char stack[4096] __attribute__((aligned(16)));
  long wrong = 0;
  for (long i = 0; i < 300000; i++) {
    long carry = i & 1, sp, c;
    asm volatile("mov %%rsp,%%r14\n\tmov %%ss,%%eax\n\tpush %%rax\n\tpush %3\n\tpushfq\n\tandq $-2,(%%rsp)\n\tor %2,(%%rsp)\n\t"
                 "mov %%cs,%%eax\n\tpush %%rax\n\tlea 1f(%%rip),%%rax\n\tpush %%rax\n\tiretq\n\tud2\n"
                 "1:\tsetc %b1\n\tmovzbl %b1,%k1\n\tmov %%rsp,%0\n\tmov %%r14,%%rsp"
                 : "=&r"(sp), "=&q"(c) : "r"(carry), "r"(stack + 4096) : "rax", "r14", "cc", "memory");
    wrong += c != carry || sp != (long)(stack + 4096);
  }
  printf("iretq: %ld wrong of 300000\n", wrong);

  char *p = mmap(0, 16384, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  memset(p, 0xc3, 16384);
  mprotect(p + 4096, 4096, PROT_READ);
  mprotect(p + 8192, 4096, PROT_NONE);
  munmap(p + 12288, 4096);
  FAULT("read, nothing there", p, 1, "mov (%0),%%eax", "r"(p + 12288 + 5));
  FAULT("write, nothing there", p, 1, "movl $1,(%0)", "r"(p + 12288 + 5));
  FAULT("write, read-only", p, 1, "movl $1,(%0)", "r"(p + 4096 + 9));
  FAULT("push, read-only", p, 1, "mov %0,%%rsp\n\tpush %%rax", "r"(p + 4096 + 72));
  FAULT("rep stosb, read-only", p, 1, "mov %0,%%rdi\n\tmov $100,%%ecx\n\trep stosb", "r"(p + 4096 + 72));
  FAULT("fstpt, read-only", p, 1, "fld1\n\tfstpt (%0)", "r"(p + 4096 + 72));
  FAULT("xmm store, read-only", p, 1, "movups %%xmm0,(%0)", "r"(p + 4096 + 72));
  FAULT("write across into read-only", p, 1, "movq $1,(%0)", "r"(p + 4096 - 4));
  FAULT("read, no access", p, 1, "mov (%0),%%eax", "r"(p + 8192 + 3));
  FAULT("write, no access", p, 1, "movl $1,(%0)", "r"(p + 8192 + 3));
  FAULT("run, not executable", p, 1, "jmp *%0", "r"(p + 7));
  FAULT("ud2", p, 0, "ud2", "r"(0));
  FAULT("int3", p, 0, "int3", "r"(0));
  FAULT("int $0x2d", p, 0, "int $0x2d", "r"(0));
  FAULT("divide by zero", p, 0, "xor %%edx,%%edx\n\tdivl %0", "r"(0));
  FAULT("wrong ds", p, 0, "mov %0,%%ds", "r"(0x10));
  FAULT("wrong ss", p, 0, "mov %0,%%ss", "r"(0x33));
  FAULT("iretq, wrong cs", p, 0, "push $0x2b\n\tpush %%r14\n\tpushfq\n\tpush $0x10\n\tpush %%r15\n\tiretq", "r"(0));
  return 0;
}
