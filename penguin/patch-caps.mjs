// A fixed RAM size for Linux: bootMachine({ kernelMB }) (or globalThis.PENGUIN_KERNEL_MB, for test pages) gives Linux that much RAM instead of
// 4 GB, as a real machine has fixed RAM. Linux then sees MemTotal of that size and reclaims its page cache when it is full, so the tab's kernel
// memory (which a browser never gives back) stops there. This kernel ignores `mem=` on its command line, so the size is the memory node of
// the device tree. The wasm memory keeps its 4 GB maximum: Linux never touches pages beyond its RAM, so it does not grow past it, and WebKit
// costs about 170 MB more at idle for a memory whose maximum is smaller (measured, pg-mem-caps). Unset or 0: 4 GB as before. patch-host.mjs runs this.
import fs from 'node:fs';
let s = fs.readFileSync('host/dist/index.js', 'utf8');
const r = 'reg: [0, maximum_pages * PAGE_SIZE],';
if (s.split(r).length !== 2) throw new Error('caps anchor: ' + r);
s = s.replace(r, () => 'reg: [0, Math.min(maximum_pages, kernel_cap_pages(pages, options.kernelMB ?? globalThis.PENGUIN_KERNEL_MB)) * PAGE_SIZE],');
const b = 'function kernel_initial_pages(memory, initcpio_size) {';
if (s.split(b).length !== 2) throw new Error('caps anchor: ' + b);
s = s.replace(b, () => `// patch-caps.mjs: Linux's RAM, in MB (at least what the kernel and its initramfs need to start, plus 32 MB)
function kernel_cap_pages(initial, mb) {
    mb = +mb || 0;
    return mb > 0 ? Math.min(KERNEL_MEMORY_MAXIMUM_PAGES, Math.max(initial + 512, Math.ceil(mb * 16))) : KERNEL_MEMORY_MAXIMUM_PAGES;
}
` + b);
fs.writeFileSync('host/dist/index.js', s);
