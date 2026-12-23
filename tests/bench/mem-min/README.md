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
| with main's desktop work merged (before round 6) | 220 / 184 (314) | 1,280 / 859 (1,382) | 1,829 / - (2,453); 1,828 / - (2,498) |
| 6: xfwm4, xfsettingsd, xfdesktop and Thunar are one program file (xfce-one); GLib without its spawner thread, Pango's font thread ends when idle | | 940 / 672 (1,032); 903 / 646 (1,030); 967 / 694 (1,075) | 1,657 / - (2,279); 1,702 / - (2,306) |

Rounds 3 to 5 were measured with the blink.wasm of releases blink-wali-74 and -75 in place of the packaged one; 75 is packaged since.
x86 suite: 357 of 364 with 75, as on main (74: 356, snmpd hung).

The other browsers, at 20 s / 60 s (`BROWSER=firefox`, `BROWSER=webkit`):

| | Idle terminal | XFCE desktop | Desktop + Chromium |
|---|---|---|---|
| Firefox, main | 565 / 532 | 3,198 / 2,688 | 6,312 / 6,168 |
| Firefox, round 4 | 567 / 534 | 2,141 / 1,534 | 3,773 / 3,786 |
| Firefox, round 5 | 522 / 488 | 1,993 / 1,421 | |
| Firefox, before round 6 | | 1,404 / 1,303 | |
| Firefox, round 6 | | 1,183 / 1,174; 1,196 / 1,096 | |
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

Round 6: V8 keeps every module's bytes, per file, and a thread is a worker. An empty worker takes 2.7 MB in Chromium and 1.7 in Firefox;
one that made and dropped many objects 10.9 and 2.2: Chromium does not give a worker's garbage back soon. The panel is not in
xfce-one (it loads plugins). Next: what a process worker allocates while it starts; Blink's translated code, which every thread makes for itself.

Round 7 (nothing changed): should threads share Blink's translated code? Desktop + Chromium at 20 s: 1,663-1,755 MB, page 13.8-14.4 s. With no
translation at all: 1,305 MB, page 23.3 s, so translated code costs about 400 MB; that is all sharing could touch. 20 threads hold about
1,000 modules, 13,700 functions, 46 MB of bytecode; none of it is dead (functions replaced by a grown region: under 1 MB). Counted by the
guest addresses in each function, one copy per process would be 32 MB instead of 46 (6 MB is the same function exactly): at most about
115 MB saved, less in practice, for making every generated function independent of its thread. Not done. Fewer, larger modules do not help
either: a module costs 0.03 MB, the rest goes with the code (56 MB of bytecode takes 322-334 MB as 50, 200 or 1,000 modules).
What is left is code size: fewer bytes per translated x86 instruction.

Blink 75 against 71 (all else as on main, three runs each, taking turns): desktop + Chromium at 20 s 1,705, 1,713, 1,716 MB against 2,704, 2,682,
2,784; example.com appears after 14.3, 14.6, 14.3 s against 13.3, 13.6, 13.6. A script loop on a loaded page, fourth time round: 118, 130, 116 ms
against 146, 137, 142: about 1 s later to the page, no slower after that.
