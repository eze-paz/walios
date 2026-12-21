# Penguin kernel build

- tombl/distro d099b98a8d430f72c4d9a1735dbfc196b66ceafd, tombl/linux "4e884b98f8c63a62a7760ee5a9a4eef2f975d39e", system x86_64-linux
- stock kernel rebuilt here and identical to the cached build (157 s)

Run 50815603103 on 9490b31f: failure

```
linux-penguin> In file included from ./include/linux/io.h:12:
linux-penguin> In file included from ./arch/wasm/include/asm/io.h:59:
linux-penguin> ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
linux-penguin>  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
linux-penguin>       |                                                   ~~~~~~~~~~ ^
linux-penguin> In file included from kernel/time/clockevents.c:10:
linux-penguin> In file included from ./include/linux/clockchips.h:14:
linux-penguin> In file included from ./include/linux/clocksource.h:22:
linux-penguin> In file included from ./arch/wasm/include/asm/io.h:59:
linux-penguin> ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
linux-penguin>  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
linux-penguin>       |                                                   ~~~~~~~~~~ ^
linux-penguin> In file included from kernel/time/itimer.c:10:
linux-penguin> In file included from ./include/linux/syscalls.h:95:
linux-penguin> In file included from ./include/trace/syscall.h:7:
linux-penguin> In file included from ./include/linux/trace_events.h:10:
linux-penguin> In file included from ./include/linux/perf_event.h:53:
linux-penguin> In file included from ./include/linux/security.h:35:
linux-penguin> In file included from ./include/linux/bpf.h:32:
linux-penguin> In file included from ./include/linux/memcontrol.h:23:
linux-penguin> In file included from ./include/linux/writeback.h:13:
linux-penguin> In file included from ./include/linux/blk_types.h:10:
linux-penguin> In file included from ./include/linux/bvec.h:10:
linux-penguin> ./include/linux/highmem.h:234:63: warning: parameter 'vaddr' set but not used [-Wunused-but-set-parameter]
linux-penguin>   234 | static inline void clear_user_pages(void *addr, unsigned long vaddr,
linux-penguin>       |                                                               ^
linux-penguin> ./include/linux/highmem.h:235:16: warning: parameter 'page' set but not used [-Wunused-but-set-parameter]
linux-penguin>   235 |                 struct page *page, unsigned int npages)
linux-penguin>       |                              ^
linux-penguin> In file included from kernel/time/tick-common.c:14:
linux-penguin> In file included from ./include/linux/interrupt.h:11:
linux-penguin> In file included from ./include/linux/hardirq.h:11:
linux-penguin> In file included from ./arch/wasm/include/generated/asm/hardirq.h:1:
linux-penguin> In file included from ./include/asm-generic/hardirq.h:17:
linux-penguin> In file included from ./include/linux/irq.h:20:
linux-penguin> In file included from ./include/linux/io.h:12:
linux-penguin> In file included from ./arch/wasm/include/asm/io.h:59:
linux-penguin> ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
linux-penguin>  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
linux-penguin>       |                                                   ~~~~~~~~~~ ^
linux-penguin> 1 warning generated.
linux-penguin> 3 warnings generated.
linux-penguin>   CC      kernel/time/tick-sched.o
linux-penguin> In file included from kernel/time/tick-oneshot.c:13:
linux-penguin> In file included from ./include/linux/interrupt.h:11:
linux-penguin> In file included from ./include/linux/hardirq.h:11:
linux-penguin> In file included from ./arch/wasm/include/generated/asm/hardirq.h:1:
linux-penguin> In file included from ./include/asm-generic/hardirq.h:17:
linux-penguin> In file included from ./include/linux/irq.h:20:
linux-penguin> In file included from ./include/linux/io.h:12:
linux-penguin> In file included from ./arch/wasm/include/asm/io.h:59:
linux-penguin> ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
linux-penguin>  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
linux-penguin>       |                                                   ~~~~~~~~~~ ^
linux-penguin> In file included from kernel/time/tick-common.c:20:
linux-penguin> In file included from ./include/trace/events/power.h:12:
linux-penguin> In file included from ./include/linux/trace_events.h:10:
linux-penguin> In file included from ./include/linux/perf_event.h:53:
linux-penguin> In file included from ./include/linux/security.h:35:
linux-penguin> In file included from ./include/linux/bpf.h:32:
linux-penguin> In file included from ./include/linux/memcontrol.h:23:
linux-penguin> In file included from ./include/linux/writeback.h:13:
linux-penguin> In file included from ./include/linux/blk_types.h:10:
linux-penguin> In file included from ./include/linux/bvec.h:10:
linux-penguin> ./include/linux/highmem.h:234:63: warning: parameter 'vaddr' set but not used [-Wunused-but-set-parameter]
linux-penguin>   234 | static inline void clear_user_pages(void *addr, unsigned long vaddr,
linux-penguin>       |                                                               ^
linux-penguin> ./include/linux/highmem.h:235:16: warning: parameter 'page' set but not used [-Wunused-but-set-parameter]
linux-penguin>   235 |                 struct page *page, unsigned int npages)
linux-penguin>       |                              ^
linux-penguin> 1 warning generated.
linux-penguin> 3 warnings generated.
linux-penguin> In file included from kernel/time/tick-sched.c:15:
linux-penguin> In file included from ./include/linux/interrupt.h:11:
linux-penguin> In file included from ./include/linux/hardirq.h:11:
linux-penguin> In file included from ./arch/wasm/include/generated/asm/hardirq.h:1:
linux-penguin> In file included from ./include/asm-generic/hardirq.h:17:
linux-penguin> In file included from ./include/linux/irq.h:20:
linux-penguin> In file included from ./include/linux/io.h:12:
linux-penguin> In file included from ./arch/wasm/include/asm/io.h:59:
linux-penguin> ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
linux-penguin>  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
linux-penguin>       |                                                   ~~~~~~~~~~ ^
linux-penguin> 1 warning generated.
linux-penguin>   AR      kernel/time/built-in.a
linux-penguin> make[2]: *** [scripts/Makefile.build:548: kernel] Error 2
linux-penguin> make[1]: *** [/build/source/Makefile:2169: .] Error 2
linux-penguin> make: *** [Makefile:250: __sub-make] Error 2
error: Cannot build '/nix/store/ghhnlq2c45bqr7wicd1dm96rgyywz147-linux-penguin-0.0.0.drv'.
       Reason: builder failed with exit code 2.
       Output paths:
         /nix/store/zzvr25xk1xpdgrs6bv4sm0pqc1ph9123-linux-penguin-0.0.0
       Last 25 log lines:
       > In file included from ./include/linux/bvec.h:10:
       > ./include/linux/highmem.h:234:63: warning: parameter 'vaddr' set but not used [-Wunused-but-set-parameter]
       >   234 | static inline void clear_user_pages(void *addr, unsigned long vaddr,
       >       |                                                               ^
       > ./include/linux/highmem.h:235:16: warning: parameter 'page' set but not used [-Wunused-but-set-parameter]
       >   235 |                 struct page *page, unsigned int npages)
       >       |                              ^
       > 1 warning generated.
       > 3 warnings generated.
       > In file included from kernel/time/tick-sched.c:15:
       > In file included from ./include/linux/interrupt.h:11:
       > In file included from ./include/linux/hardirq.h:11:
       > In file included from ./arch/wasm/include/generated/asm/hardirq.h:1:
       > In file included from ./include/asm-generic/hardirq.h:17:
       > In file included from ./include/linux/irq.h:20:
       > In file included from ./include/linux/io.h:12:
       > In file included from ./arch/wasm/include/asm/io.h:59:
       > ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
       >  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
       >       |                                                   ~~~~~~~~~~ ^
       > 1 warning generated.
       >   AR      kernel/time/built-in.a
       > make[2]: *** [scripts/Makefile.build:548: kernel] Error 2
       > make[1]: *** [/build/source/Makefile:2169: .] Error 2
       > make: *** [Makefile:250: __sub-make] Error 2
       For full logs, run:
         nix log /nix/store/ghhnlq2c45bqr7wicd1dm96rgyywz147-linux-penguin-0.0.0.drv
```
