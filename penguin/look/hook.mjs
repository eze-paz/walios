// HOOK for run-chrome.mjs (t-look.sh): the desktop's image with Penguin's look added (LOOK=0: as walios ships it).
import { rootfs } from '../rootfs.mjs'; import { lookEntries } from './look.mjs';
export const init = (script) => rootfs(script, process.env.LOOK === '0' ? [] : lookEntries());
