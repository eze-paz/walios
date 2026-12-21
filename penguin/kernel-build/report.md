# Penguin kernel build

- tombl/distro d099b98a8d430f72c4d9a1735dbfc196b66ceafd, tombl/linux "4e884b98f8c63a62a7760ee5a9a4eef2f975d39e", system x86_64-linux
- stock kernel rebuilt here and identical to the cached build (160 s)

Run 50699532443 on e4f32a12: failure

```
linux-penguin> In file included from mm/page_frag_cache.c:21:
linux-penguin> In file included from mm/internal.h:13:
linux-penguin> In file included from ./include/linux/mm_inline.h:8:
linux-penguin> In file included from ./include/linux/swap.h:9:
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
linux-penguin> In file included from mm/init-mm.c:13:
linux-penguin> In file included from ./include/linux/iommu.h:10:
linux-penguin> In file included from ./include/linux/scatterlist.h:9:
linux-penguin> In file included from ./arch/wasm/include/asm/io.h:59:
linux-penguin> ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
linux-penguin>  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
linux-penguin>       |                                                   ~~~~~~~~~~ ^
linux-penguin> 1 warning generated.
linux-penguin> 3 warnings generated.
linux-penguin>   CC      mm/memblock.o
linux-penguin>   CC      mm/slub.o
linux-penguin> 3 warnings generated.
linux-penguin>   CC      mm/dmapool.o
linux-penguin> In file included from mm/memblock.c:29:
linux-penguin> In file included from ./include/linux/io.h:12:
linux-penguin> In file included from ./arch/wasm/include/asm/io.h:59:
linux-penguin> ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
linux-penguin>  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
linux-penguin>       |                                                   ~~~~~~~~~~ ^
linux-penguin> In file included from mm/slub.c:16:
linux-penguin> In file included from ./include/linux/swap.h:9:
linux-penguin> In file included from ./include/linux/memcontrol.h:13:
linux-penguin> In file included from ./include/linux/cgroup.h:27:
linux-penguin> In file included from ./include/linux/kernel_stat.h:8:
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
linux-penguin> In file included from mm/slub.c:16:
linux-penguin> In file included from ./include/linux/swap.h:9:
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
linux-penguin> In file included from mm/memblock.c:31:
linux-penguin> In file included from mm/internal.h:13:
linux-penguin> In file included from ./include/linux/mm_inline.h:8:
linux-penguin> In file included from ./include/linux/swap.h:9:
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
linux-penguin> In file included from mm/dmapool.c:23:
linux-penguin> In file included from ./include/linux/dma-mapping.h:8:
linux-penguin> In file included from ./include/linux/scatterlist.h:9:
linux-penguin> In file included from ./arch/wasm/include/asm/io.h:59:
linux-penguin> ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
linux-penguin>  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
linux-penguin>       |                                                   ~~~~~~~~~~ ^
linux-penguin> 1 warning generated.
linux-penguin> 3 warnings generated.
linux-penguin> 3 warnings generated.
linux-penguin> 3 warnings generated.
linux-penguin>   AR      mm/built-in.a
linux-penguin> make[1]: *** [/build/source/Makefile:2169: .] Error 2
linux-penguin> make: *** [Makefile:250: __sub-make] Error 2
error: Cannot build '/nix/store/siqrnspyacm3dkvqpj36dxdqp9lm143a-linux-penguin-0.0.0.drv'.
       Reason: builder failed with exit code 2.
       Output paths:
         /nix/store/rv6dwp1q1iplawfbwvf1pqgh375il1fr-linux-penguin-0.0.0
       Last 25 log lines:
       > In file included from ./include/linux/swap.h:9:
       > In file included from ./include/linux/memcontrol.h:23:
       > In file included from ./include/linux/writeback.h:13:
       > In file included from ./include/linux/blk_types.h:10:
       > In file included from ./include/linux/bvec.h:10:
       > ./include/linux/highmem.h:234:63: warning: parameter 'vaddr' set but not used [-Wunused-but-set-parameter]
       >   234 | static inline void clear_user_pages(void *addr, unsigned long vaddr,
       >       |                                                               ^
       > ./include/linux/highmem.h:235:16: warning: parameter 'page' set but not used [-Wunused-but-set-parameter]
       >   235 |                 struct page *page, unsigned int npages)
       >       |                              ^
       > In file included from mm/dmapool.c:23:
       > In file included from ./include/linux/dma-mapping.h:8:
       > In file included from ./include/linux/scatterlist.h:9:
       > In file included from ./arch/wasm/include/asm/io.h:59:
       > ./include/asm-generic/io.h:1209:55: warning: performing pointer arithmetic on a null pointer has undefined behavior [-Wnull-pointer-arithmetic]
       >  1209 |         return (port > MMIO_UPPER_LIMIT) ? NULL : PCI_IOBASE + port;
       >       |                                                   ~~~~~~~~~~ ^
       > 1 warning generated.
       > 3 warnings generated.
       > 3 warnings generated.
       > 3 warnings generated.
       >   AR      mm/built-in.a
       > make[1]: *** [/build/source/Makefile:2169: .] Error 2
       > make: *** [Makefile:250: __sub-make] Error 2
       For full logs, run:
         nix log /nix/store/siqrnspyacm3dkvqpj36dxdqp9lm143a-linux-penguin-0.0.0.drv
```
```
linux-penguin> kernel/cpu.c:1282:8: error: call to undeclared function '__cpu_disable'; ISO C99 and later do not support implicit function declarations [-Wimplicit-function-declaration]
linux-penguin> kernel/cpu.c:1341:2: error: call to undeclared function '__cpu_die'; ISO C99 and later do not support implicit function declarations [-Wimplicit-function-declaration]
linux-penguin> make[3]: *** [scripts/Makefile.build:289: kernel/cpu.o] Error 1
linux-penguin> make[2]: *** [scripts/Makefile.build:548: kernel] Error 2
linux-penguin> make[1]: *** [/build/source/Makefile:2169: .] Error 2
linux-penguin> make: *** [Makefile:250: __sub-make] Error 2
error: Cannot build '/nix/store/siqrnspyacm3dkvqpj36dxdqp9lm143a-linux-penguin-0.0.0.drv'.
       > make[1]: *** [/build/source/Makefile:2169: .] Error 2
       > make: *** [Makefile:250: __sub-make] Error 2
```
