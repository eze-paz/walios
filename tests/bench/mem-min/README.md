# mem-min: how much memory a walios tab takes

`bash remote.sh "idle desk chromium" <name>` runs `mm.mjs` on the Mac mini: the footprint of every browser process
(Chromium, headless), 20 s and 60 s after the last step (the browser frees garbage in between). `DETAIL=1` says where it
is, `SNAP=1` what holds each wasm memory, `FRESH=1` starts with nothing unpacked. A desktop run counts only with `"drawn":true`; for Chromium
that also means its own window (`"window":true`): a run where it had crashed read 1,652.

Whole browser, MB, at 20 s / 60 s (peak):

| Round | Idle terminal | XFCE desktop | Desktop + Chromium |
|---|---|---|---|
| main 1001a2c | 361 / 191 (417) | 2,171 / 1,937 (2,206) | 4,029 / 4,222 (4,413) |
| 1: bundles unpacked straight to disk, for boot bundles too | | 1,154 / - (1,189) | 2,941 / - (3,508) |
| 2: ended threaded programs are let go (their threads' serve loops kept them); start images dropped after 15 s | 230 / 184 (401) | 1,172 / 793 (1,184) | 2,975 / 3,145 (3,537) |
| 3: blink 74 (instructions kept to size, file pages read on first touch, one entry for an untouched 2 MB reservation: page tables were 400 MB); parts of big package files read from disk; Chromium's low-memory settings | 225 / 185 (316) | 1,176 / 775 (1,196) | 2,139 / 2,186 (2,760) |
| 4: blink 75 (translates a block after 2,000 runs, not 1,000) | | | 1,935 / 1,875 (2,920); 2,085 / 1,931 (2,429) |
| 5: start images taken without reading the empty stack | 220 / 197 (287) | 1,100 / 780 (1,133) | 1,896 / 1,947 (2,217) |

Rounds 3 and 4 were measured with the blink.wasm of releases blink-wali-74 and -75 in place of the packaged one: `package-index.json`
still names blink 71, and gets the new one when the emulator work is done. x86 suite: 357 of 364 with 75, as on main (74: 356, snmpd hung).

The other browsers, at 20 s / 60 s (`BROWSER=firefox`, `BROWSER=webkit`):

| | Idle terminal | XFCE desktop | Desktop + Chromium |
|---|---|---|---|
| Firefox, main | 565 / 532 | 3,198 / 2,688 | 6,312 / 6,168 |
| Firefox, round 4 | 567 / 534 | 2,141 / 1,534 | 3,773 / 3,786 |
| Firefox, round 5 | 522 / 488 | 1,993 / 1,421 | |
| WebKit, main | no answer in the terminal | not drawn | |
| WebKit, round 4 | 1,602 / 302 | not drawn | |

What did not help: how eagerly translated regions grow (BLINK_WASMJIT_GROW, _BLOCKS), V8's compiler tiers. Seconds to the page by the
number of runs before a block is translated: 1,000: 14.1; 2,000: 14.8; 4,000: 16; 16,000: 19; 60,000: 21 (1,431 MB).

Round 5: reading a wasm page that was never written makes it real on macOS (100 MB read: 107 MB of RAM; growing it: 1 MB). The kernel read
the 8 MB stack of every program that does not export __stack_pointer to take its start image. Desktop at 20 s: 1,144-1,176 before (5 runs),
1,094-1,125 after (3 runs); at 60 s no change beyond the spread between runs (775-843 before).
Next largest on the desktop: the bytes of the GTK programs' modules, which V8 keeps (xfwm4, xfsettingsd, thunar, xfdesktop and the panel hold
GTK five times: about 82 MB, before their compiled code), then the workers' JS heaps (123 MB for 33 workers).
mm.mjs counts only the processes of the browser it started: numbers taken while another test ran on the Mac before this were too high.
