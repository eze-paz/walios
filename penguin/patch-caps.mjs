// A ceiling for the kernel's memory: bootMachine({ kernelMB }) (or globalThis.PENGUIN_KERNEL_MB, for test pages) gives Linux that much RAM
// instead of 4 GB. Linux then sees MemTotal of that size and reclaims its page cache, or answers ENOMEM, when it is full, so the tab's
// kernel memory (which a browser never gives back) stops there. This kernel ignores `mem=` on its command line, so the size is the
// memory node of the device tree and the wasm memory's maximum, which the host already lowers by itself when a browser refuses 4 GB.
// Unset or 0: 4 GB as before. patch-host.mjs runs this.
import fs from 'node:fs';
let s = fs.readFileSync('host/dist/index.js', 'utf8');
const a = 'allocate_shared_memory(pages, KERNEL_MEMORY_MAXIMUM_PAGES);';
if (s.split(a).length !== 2) throw new Error('caps anchor (' + (s.split(a).length - 1) + '): ' + a);
s = s.replace(a, () => 'allocate_shared_memory(pages, kernel_cap_pages(pages, options.kernelMB ?? globalThis.PENGUIN_KERNEL_MB));');
const b = 'function kernel_initial_pages(memory, initcpio_size) {';
if (s.split(b).length !== 2) throw new Error('caps anchor: ' + b);
s = s.replace(b, () => `// patch-caps.mjs: a smaller memory for Linux, in MB (at least what the kernel and its initramfs need to start, plus 32 MB)
function kernel_cap_pages(initial, mb) {
    mb = +mb || 0;
    return mb > 0 ? Math.min(KERNEL_MEMORY_MAXIMUM_PAGES, Math.max(initial + 512, Math.ceil(mb * 16))) : KERNEL_MEMORY_MAXIMUM_PAGES;
}
` + b);
fs.writeFileSync('host/dist/index.js', s);
