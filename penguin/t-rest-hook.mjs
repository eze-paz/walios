// HOOK=./t-rest-hook.mjs for run-chrome.mjs: the machine rests after REST ms without a process start (default 500), so idle workers are ended
// between the steps of a test and new ones made for the next (host/dist/fast.js). Checks that commands work after memory is given back.
export const page = `globalThis.PENGUIN_REST_MS = ${+(process.env.REST || 500)}; globalThis.PENGUIN_REST_KEEP = ${+(process.env.REST_KEEP || 2)};`;
export async function after({ pg }) { console.log('[rest] idle workers ended: ' + await pg.evaluate(() => globalThis.__penguinRested || 0)); }
