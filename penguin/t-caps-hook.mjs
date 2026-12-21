// HOOK=./t-caps-hook.mjs for run-chrome.mjs (pg-mem-caps): KERNELMB=<MB> gives Linux that much RAM (patch-caps.mjs); the pool's ceiling is BLOCKS (MB).
export const page = `globalThis.PENGUIN_KERNEL_MB = ${+(process.env.KERNELMB || 0)};`;
