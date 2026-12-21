# Memory loop (pg-memloop, 2026-12-20/21): lower Penguin's memory without making it slower

Mac mini, headless, `TIMING=1` (each run alone), browsers taking turns. Scripts: `memloop-run.sh <label> [reps] [tests] [browsers]`
runs the checks below into `memloop-logs/` (not in git), `memloop-sum.mjs <label>` prints every run's value, the median and the spread.

| check | script | number |
|---|---|---|
| idle tab | `t-idlemem.mjs`, `IDLE=30` | whole browser MB after the five commands and 30 s; workers = the fleet (Linux tasks' workers, idle ones included) |
| after 300 MB Python | same run | MB 15 s after the program ended |
| XFCE desktop | `t-launch.mjs pg-desktop 1`, `DESKMEM=20` (new) | ms from navigation to the drawn desktop (cold profile); whole browser MB 20 s later |
| keystroke | `t-keylat.mjs`, `N=20` | median ms from key to Xvfb's framebuffer and to the canvas |
| commands | `t-bench.mjs`, `CMDFILE=memloop-cmds.sh WARM=2` | bench.py (sum of its 7 workloads, best of 3), the tab's first command, git's first run (`git status` in the project), 200 `ls` from one shell (median of 3), unpacking the 633-file, 5.4 MB tar into `/root` (median of 3) |
| clones | `t-bench.mjs`, `PART=git` | `git clone --depth 1` and full clone of the 177 MB pack (5,812 commits) |

## Baseline (pg-integrate 6b731d2, label `base`, 2 rounds per browser, 3 for some of Chromium; the rest of round 3 was stopped to free the queue)
| | Chromium | Firefox | WebKit |
|---|---|---|---|
| bench.py sum ms (best of 3) | **261.9** (261.9, 261.9, 262.6; spread 0.7) | **311.6** (309.5, 313.7; spread 4.2) | **272.6** (271.5, 273.8; spread 2.3) |
| boot (first command) ms | **507.1** (507.1, 526.2, 494.9; spread 31.3) | **762.8** (715.4, 810.1; spread 94.7) | **715.3** (713.8, 716.7; spread 2.9) |
| git first run ms | **1419.9** (1416.9, 1419.9, 1545.2; spread 128.3) | **2045.6** (2027.2, 2064; spread 36.8) | **2284.6** (2304.8, 2264.3; spread 40.5) |
| loop 200 commands ms | **145.1** (136.8, 145.1, 147.5; spread 10.7) | **138.2** (134.3, 142.1; spread 7.8) | **116.7** (111.5, 121.9; spread 10.4) |
| unpack 633 files ms | **3731.1** (3767.2, 3731.1, 3652.2; spread 115) | **7779.9** (7907.5, 7652.2; spread 255.3) | **9828.7** (10207.6, 9449.8; spread 757.8) |
| desktop first frame ms | **3696.5** (3697, 3696; spread 1) | **4897** (5048, 4746; spread 302) | **11304** (11097, 11511; spread 414) |
| desktop idle MB | **2268** (2251, 2285; spread 34) | **4051.5** (4106, 3997; spread 109) | **3263.5** (3205, 3322; spread 117) |
| clone --depth 1 ms | **2341.6** (2302.8, 2380.4, -; spread 77.6) | **3563.3** (3582, 3544.5; spread 37.5) | **2943.6** (2956.5, 2930.6; spread 25.9) |
| clone full ms | **8873.8** (8871.3, 8876.4, -; spread 5.1) | **8839.3** (8877.8, 8800.7; spread 77.1) | **10665.0** (11295.8, 10034.3; spread 1261.5) |
| idle MB | **775** (775, 773, 782; spread 9) | **1091** (1085, 1097; spread 12) | **1068.5** (1013, 1124; spread 111) |
| workers (fleet) idle | **23** (23, 23, 23; spread 0) | **23** (23, 23; spread 0) | **22.5** (23, 22; spread 1) |
| pool MB idle | **129** (129, 137, 118; spread 19) | **104** (104, 104; spread 0) | **119** (119, 119; spread 0) |
| after 300 MB Python, exited, MB | **1082** (1082, 1106, 1066; spread 40) | **1405** (1395, 1415; spread 20) | **1360.5** (1300, 1421; spread 121) |
| python first run ms | **1008** (1008, 1011, 1007; spread 4) | **1385** (1399, 1371; spread 28) | **1025.5** (1020, 1031; spread 11) |
| idle checks ok | **11** (11, 11, 11; spread 0) | **11** (11, 11; spread 0) | **11** (11, 11; spread 0) |
| key to framebuffer ms | **4.4** (4.3, 4.6; spread 0.3) | **5.8** (5.7, 5.8; spread 0.1) | **4.3** (4.3, -; spread 0) |
| key to canvas ms | **15.3** (15.2, 15.3; spread 0.1) | **16.9** (18.2, 15.5; spread 2.7) | **18** (18, -; spread 0) |

## Attempts

- **No idle workers kept at rest** (`restKeep` 0, a setting): rejected. Idle tab Chromium 825, 772 MB (baseline 775 to 792); Firefox 1,060,
  1,075; WebKit 1,028, 1,030; 21 workers instead of 23. The two workers are worth about 10 MB, below the run-to-run spread (53 MB in Chromium).
- **Skip zero pages only when a program's memory is wiped** (`fast.js` wipe): no effect, idle 774 MB. **Also when the pool zeroes a reused
  page** (`pool.js` claim): no effect, 795 MB. Found on the way: at idle the pool's 118 MB of used pages hold about 6 MB of non-zero data
  (first 16 bytes of every 4 KB page checked); the writes that make the rest real memory are the copies (next line).
- **Kernel without SMP**: not possible as a setting: tombl's `arch/wasm/Kconfig` has `select SMP`.
- **Desktop with 2 CPUs instead of 4** (x11-live `CPUS=2`, 3 rounds): rejected, slower. First frame Chromium 3,967 to 4,059 ms (baseline
  3,696 to 3,697), Firefox 4,851 to 5,047 (4,746 to 5,048), WebKit 10,382 to 11,069 (11,097); desktop 2,103 to 2,159 MB (2,251 to 2,285),
  3,997 to 4,060 (3,997 to 4,106), 3,026 to 3,094 (3,205). With 1 CPU: 4,659 ms, 2,135 MB in Chromium.
- **Pages that stay zero are not written** (`pool.js` copies and `claim`, `fast.js` wipe and the fork's copy into a spare memory: a 64 KB page
  is copied only when the source is not zero, zeroed only when it is not zero already): **kept**. A page of the shared memory costs real memory
  from its first write on, and a copy or a fill writes every page, zero or not. Idle tab (3 rounds; baseline in brackets): Chromium 718 to
  741 MB (773 to 775), Firefox 1,070 to 1,084 (1,085 to 1,097), WebKit 1,010 to 1,088 (1,013 to 1,124); after the 300 MB Python Chromium
  1,055 to 1,061 (1,082 to 1,106), Firefox 1,370 to 1,414 (1,395 to 1,415), WebKit 1,312 to 1,393 (1,300 to 1,421). Pool at idle
  Chromium 103 to 110 MB (129 to 137). Speed (2 rounds), Chromium / Firefox / WebKit: bench.py 262.1 to 262.7 / 312.8 to 315.9 / 272.7 to
  277.3 ms (261.9 to 262.6 / 309.5 to 313.7 / 271.5 to 273.8); first command 484.5 to 493.3 / 757.4 to 804.9 / 702.9 to 727.3 (494.9 to
  526.2 / 715.4 to 810.1 / 713.8 to 716.7); git first run 1,432 to 1,530 / 2,057 to 2,148 / 2,015 to 2,300 (1,417 to 1,545 / 2,027 to
  2,064 / 2,264 to 2,305); 200 commands 121.2 to 122.2 / 142.2 to 171.5 / 99.3 to 105 (136.8 to 147.5 / 134.3 to 142.1 / 111.5 to 121.9);
  unpack 3,701 to 3,720 / 7,796 to 8,021 / 9,315 to 9,717 (3,652 to 3,767 / 7,652 to 7,908 / 9,450 to 10,208); clone --depth 1 2,335 to
  2,363 / 3,479 to 3,696 / 2,903 to 2,939 (2,303 to 2,380 / 3,545 to 3,582 / 2,957); full clone 8,900 to 8,922 / 8,736 to 8,834 / 9,955
  to 11,174 (8,871 to 8,876 / 8,801 to 8,878 / 11,296); Python's first run 1,013 to 1,130 / 1,356 to 1,374 / 958 to 1,012 (1,008 to 1,183
  / 1,371 to 1,399 / 1,020 to 1,031). Firefox and WebKit gain less than their spread; nothing got slower beyond its spread.

## Redesigns (each on its own branch off pg-memloop)

- **pg-mem-lazyfiles: the Adwaita icons on the packages device** (x11-live.mjs, `LAZYDATA`): about 3,000 small files are no longer in the
  initramfs but a tar served by the packages device, mounted at `/usr/share/icons/Adwaita` while Linux boots (the mechanism Python's library
  already uses). In the image each file took at least one 64 KB page of the kernel's RAM. XFCE desktop, 3 rounds (baseline in brackets),
  Chromium / Firefox / WebKit: whole browser 1,988 to 2,008 MB (2,251 to 2,285) / 3,341 to 3,675 (3,997 to 4,106) / 2,830 to 3,125
  (3,205 to 3,322); first frame 3,670 to 3,851 ms (3,522 to 3,808 over all baseline runs) / 4,711 to 5,003 (4,746 to 5,048) / 11,129 to
  11,648 (11,097 to 11,511); key to framebuffer 4.3 to 4.6 ms (4.3 to 4.6) / 5.7 to 6.0 (5.7 to 5.8) / 4.3 to 4.9 (4.3); key to canvas
  15.9 to 16.1 (15.2 to 15.3) / 15.3 to 16.3 (15.5 to 18.2) / 16.9 to 18.5 (18.0). The idle tab and the commands do not use x11-live.
  Tried on the way: all of icons, fonts, themes and X11 lazy saved about 70 MB more in Chromium (1,979 MB) but made the first frame about
  800 ms slower; all icons (hicolor too) cost about 400 ms in Firefox: GTK looks into each of hicolor's 705 folders (814 lookups at the
  device against 100 for Adwaita only). Dropping a program's bytes in the packages worker 10 s after its last read: no effect (Chromium
  idle 774 MB, desktop 2,264 MB).
  Full check (this branch, zero pages included): `full.sh` fork 18, mods 15, stop 13, start 16 ok in all three; t-idlemem 11, t-pyrw 13,
  t-tmpmem 13 ok in all three.
- **pg-mem-fingerprint: big programs found again by a fingerprint, not by their kept bytes** (fast.js `Images`): a program of 4 MB or more
  is no longer kept in the images memory; a 64-bit hash of all its bytes and its size find its compiled module again (about 0.5 ms per MB
  when it runs again; busybox, 1.9 MB, still goes the old way). The images memory on the desktop: 11 MB instead of 116 (8 MB of programs
  kept instead of 114). Whole browser, against pg-mem-lazyfiles (3 rounds each), Chromium / Firefox / WebKit: desktop 1,936 to 2,015 MB
  (1,988 to 2,008) / 3,389 to 3,703 (3,341 to 3,675) / 2,713 to 2,810 (2,830 to 3,125); idle tab 702 to 746 (718 to 741 with zero pages) /
  1,075 to 1,076 (1,070 to 1,084) / 993 to 1,076 (1,010 to 1,088); after the 300 MB Python 1,042 to 1,044 (1,055 to 1,061) / 1,392 to
  1,419 (1,370 to 1,414) / 1,310 to 1,375 (1,312 to 1,393). Lower beyond the spread only in WebKit (desktop, about 100 MB): not
  recommended, kept on its branch for reference. Speed within the spread: bench.py 259.5 to 262.2 / 310.2 to 314.3 / 271.6 to 272.2 ms;
  first command 485.7 to 493.9 / 768.5 to 770.9 / 718.3 to 789.1; git first run 1,423 to 1,424 / 2,041 to 2,148 / 1,992 to 2,295; 200
  commands 123.4 to 126.1 / 139.4 to 176.4 / 120.3 to 123; unpack 3,716 to 3,735 / 7,426 to 7,778 / 9,317 to 10,322; clone --depth 1
  2,329 to 2,409 / 3,426 to 3,597 / 2,960 to 3,088; full clone 8,988 to 9,045 / 8,747 to 8,837 / 10,015 to 10,077; Python's first run
  1,099 to 1,121 / 1,362 to 1,369 / 1,003 to 1,012; first frame 3,605 to 3,904 / 4,631 to 4,939 / 11,244 to 12,323; key to framebuffer
  4.3 to 4.4 / 5.8 to 6.8 / 4.2 to 4.6; key to canvas 15.6 to 15.9 / 15.5 to 16.2 / 17.4 to 18.1. Full check: as for pg-mem-lazyfiles,
  all ok in all three.
- **The unused xfwm4 themes (Kokodi, Daloa, Moheli, Default-hdpi, Default-xhdpi) and the misc bitmap fonts on the packages device too**:
  rejected. Chromium desktop 2,027 and 2,088 MB (no gain), Firefox first frame 5,573 and 5,618 ms (slower).
- **Page cache of program files**: on the desktop 111 MB of the kernel's 258 MB of Cached can be dropped (the files read from the packages
  device); the rest is the image's files. No simple way to drop it early: virtio-fs passes no FUSE invalidate notices, direct I/O fails for
  reads into a program's memory, and a kernel memory cap small enough to make Linux reclaim it would also cap the user's files.
- **A second, throwaway shared memory for big programs**: not built. The case it is for (Python's 300 MB) grows after the program started; a
  running program cannot move to another memory, and nothing knows at exec time which program will grow. Also notes/speed.md's list
  (Firefox passes no shared memory through a MessagePort, WebKit does not give a dropped memory back).
- **Several tasks per worker (JSPI)** and **16 KB kernel pages instead of 64 KB**: both need a kernel built on Actions (a task sleeps in the
  kernel's own `memory.atomic.wait32`, not in a JavaScript import; tombl's arch selects only `HAVE_PAGE_SIZE_64KB`). Not started: the run
  needs the owner's go-ahead (it would use the stored GitHub token and make a prerelease). The page-size patch is written (5 files of
  arch/wasm: Kconfig, the linear memory's growth counted in 64 KB pages, the boot memory, 64 KB wasm pages and AT_PAGESZ in binfmt_wasm,
  128 KB kernel stacks), not built.
