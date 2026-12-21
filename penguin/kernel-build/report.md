# Penguin kernel build

- tombl/distro d099b98a8d430f72c4d9a1735dbfc196b66ceafd, tombl/linux "4e884b98f8c63a62a7760ee5a9a4eef2f975d39e", system x86_64-linux
- stock kernel rebuilt here and identical to the cached build (222 s)

Run 50780706815 on ffc73284: failure

```
linux-penguin> In file included from ./include/linux/skbuff.h:17:
linux-penguin> In file included from ./include/linux/bvec.h:10:
linux-penguin> In file included from ./include/linux/highmem.h:12:
linux-penguin> In file included from ./include/linux/hardirq.h:11:
linux-penguin> In file included from ./arch/wasm/include/generated/asm/hardirq.h:1:
linux-penguin> In file included from ./include/asm-generic/hardirq.h:17:
linux-penguin> In file included from ./include/linux/irq.h:20:
linux-penguin> In file included from ./include/linux/io.h:12:
linux-penguin> In file included from ./arch/wasm/include/asm/io.h:59:
linux-penguin> ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
linux-penguin>  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
linux-penguin>       |                                                   ~~~~~~~~~~ ^
linux-penguin> In file included from net/ipv4/inet_diag.c:18:
linux-penguin> In file included from ./include/net/icmp.h:17:
linux-penguin> In file included from ./include/linux/icmp.h:16:
linux-penguin> In file included from ./include/linux/skbuff.h:17:
linux-penguin> In file included from ./include/linux/bvec.h:10:
linux-penguin> ./include/linux/highmem.h:234:63: warning: parameter 'vaddr' set but not used [-Wunused-but-set-parameter]
linux-penguin>   234 | static inline void clear_user_pages(void *addr, unsigned long vaddr,
linux-penguin>       |                                                               ^
linux-penguin> ./include/linux/highmem.h:235:16: warning: parameter 'page' set but not used [-Wunused-but-set-parameter]
linux-penguin>   235 |                 struct page *page, unsigned int npages)
linux-penguin>       |                              ^
linux-penguin> In file included from net/ipv4/tcp_diag.c:10:
linux-penguin> In file included from ./include/linux/sock_diag.h:5:
linux-penguin> In file included from ./include/linux/netlink.h:7:
linux-penguin> In file included from ./include/linux/skbuff.h:17:
linux-penguin> In file included from ./include/linux/bvec.h:10:
linux-penguin> In file included from ./include/linux/highmem.h:12:
linux-penguin> In file included from ./include/linux/hardirq.h:11:
linux-penguin> In file included from ./arch/wasm/include/generated/asm/hardirq.h:1:
linux-penguin> In file included from ./include/asm-generic/hardirq.h:17:
linux-penguin> In file included from ./include/linux/irq.h:20:
linux-penguin> In file included from ./include/linux/io.h:12:
linux-penguin> In file included from ./arch/wasm/include/asm/io.h:59:
linux-penguin> ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
linux-penguin>  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
linux-penguin>       |                                                   ~~~~~~~~~~ ^
linux-penguin> In file included from net/ipv4/tcp_diag.c:10:
linux-penguin> In file included from ./include/linux/sock_diag.h:5:
linux-penguin> In file included from ./include/linux/netlink.h:7:
linux-penguin> In file included from ./include/linux/skbuff.h:17:
linux-penguin> In file included from ./include/linux/bvec.h:10:
linux-penguin> ./include/linux/highmem.h:234:63: warning: parameter 'vaddr' set but not used [-Wunused-but-set-parameter]
linux-penguin>   234 | static inline void clear_user_pages(void *addr, unsigned long vaddr,
linux-penguin>       |                                                               ^
linux-penguin> ./include/linux/highmem.h:235:16: warning: parameter 'page' set but not used [-Wunused-but-set-parameter]
linux-penguin>   235 |                 struct page *page, unsigned int npages)
linux-penguin>       |                              ^
linux-penguin> 3 warnings generated.
linux-penguin> In file included from net/ipv4/tcp_cubic.c:32:
linux-penguin> In file included from ./include/net/tcp.h:20:
linux-penguin> In file included from ./include/linux/tcp.h:17:
linux-penguin> In file included from ./include/linux/skbuff.h:17:
linux-penguin> In file included from ./include/linux/bvec.h:10:
linux-penguin> In file included from ./include/linux/highmem.h:12:
linux-penguin> In file included from ./include/linux/hardirq.h:11:
linux-penguin> In file included from ./arch/wasm/include/generated/asm/hardirq.h:1:
linux-penguin> In file included from ./include/asm-generic/hardirq.h:17:
linux-penguin> In file included from ./include/linux/irq.h:20:
linux-penguin> In file included from ./include/linux/io.h:12:
linux-penguin> In file included from ./arch/wasm/include/asm/io.h:59:
linux-penguin> ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
linux-penguin>  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
linux-penguin>       |                                                   ~~~~~~~~~~ ^
linux-penguin> In file included from net/ipv4/tcp_cubic.c:32:
linux-penguin> In file included from ./include/net/tcp.h:20:
linux-penguin> In file included from ./include/linux/tcp.h:17:
linux-penguin> In file included from ./include/linux/skbuff.h:17:
linux-penguin> In file included from ./include/linux/bvec.h:10:
linux-penguin> ./include/linux/highmem.h:234:63: warning: parameter 'vaddr' set but not used [-Wunused-but-set-parameter]
linux-penguin>   234 | static inline void clear_user_pages(void *addr, unsigned long vaddr,
linux-penguin>       |                                                               ^
linux-penguin> ./include/linux/highmem.h:235:16: warning: parameter 'page' set but not used [-Wunused-but-set-parameter]
linux-penguin>   235 |                 struct page *page, unsigned int npages)
linux-penguin>       |                              ^
linux-penguin> 3 warnings generated.
linux-penguin> 3 warnings generated.
linux-penguin> 3 warnings generated.
linux-penguin>   AR      net/ipv4/built-in.a
linux-penguin>   AR      net/built-in.a
linux-penguin>   AR      built-in.a
linux-penguin>   AR      vmlinux.a
linux-penguin>   LD      vmlinux.o
linux-penguin> wasm-ld: error: vmlinux.a(arch/wasm/kernel/setup.o): undefined symbol: smp_init_cpus
linux-penguin> make[2]: *** [scripts/Makefile.vmlinux_o:85: vmlinux.o] Error 1
linux-penguin> make[1]: *** [/build/source/Makefile:1341: vmlinux_o] Error 2
linux-penguin> make: *** [Makefile:250: __sub-make] Error 2
error: Cannot build '/nix/store/pxb05zsgks12fmhm368pwpxkg5jknpas-linux-penguin-0.0.0.drv'.
       Reason: builder failed with exit code 2.
       Output paths:
         /nix/store/7v7gs6jaidb11rrm645jyr5bwll2zpja-linux-penguin-0.0.0
       Last 25 log lines:
       >  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
       >       |                                                   ~~~~~~~~~~ ^
       > In file included from net/ipv4/tcp_cubic.c:32:
       > In file included from ./include/net/tcp.h:20:
       > In file included from ./include/linux/tcp.h:17:
       > In file included from ./include/linux/skbuff.h:17:
       > In file included from ./include/linux/bvec.h:10:
       > ./include/linux/highmem.h:234:63: warning: parameter 'vaddr' set but not used [-Wunused-but-set-parameter]
       >   234 | static inline void clear_user_pages(void *addr, unsigned long vaddr,
       >       |                                                               ^
       > ./include/linux/highmem.h:235:16: warning: parameter 'page' set but not used [-Wunused-but-set-parameter]
       >   235 |                 struct page *page, unsigned int npages)
       >       |                              ^
       > 3 warnings generated.
       > 3 warnings generated.
       > 3 warnings generated.
       >   AR      net/ipv4/built-in.a
       >   AR      net/built-in.a
       >   AR      built-in.a
       >   AR      vmlinux.a
       >   LD      vmlinux.o
       > wasm-ld: error: vmlinux.a(arch/wasm/kernel/setup.o): undefined symbol: smp_init_cpus
       > make[2]: *** [scripts/Makefile.vmlinux_o:85: vmlinux.o] Error 1
       > make[1]: *** [/build/source/Makefile:1341: vmlinux_o] Error 2
       > make: *** [Makefile:250: __sub-make] Error 2
       For full logs, run:
         nix log /nix/store/pxb05zsgks12fmhm368pwpxkg5jknpas-linux-penguin-0.0.0.drv
```
