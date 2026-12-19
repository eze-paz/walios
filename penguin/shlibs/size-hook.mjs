// HOOK for run-chrome.mjs (t-shlibs-desktop.sh): the initramfs is only the script and FILES (no Python), and its size is printed.
import { rootfs } from '../rootfs.mjs';
export function init(script) { const t = performance.now(), b = rootfs('cd /root\n' + script); console.log('@i initramfs ' + b.length + ' bytes, built in ' + Math.round(performance.now() - t) + ' ms'); return b; }
