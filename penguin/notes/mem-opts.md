# Memory options for Penguin (pg-mem-opts, 2026-12-21)

Seven memory options, each tried on its own branch off `pg-mem-opts` (from `pg-integrate` 6b731d2). Nothing is merged into `pg-integrate`.

How it was measured:
- Everything ran on the Mac through the queue, headless, with TIMING=1 (one run at a time).
- Memory is the footprint sum of every browser process, in MB.
  - "idle" comes from `t-idlemem.mjs` with `PERSIST=1 IDLE=30`: a profile on disk (see option 7), 1 CPU unless noted, about 30 s after the first commands.
  - "desktop" comes from `t-x11-desktop.sh` with `HOOK=./t-ro-hook.mjs`: the XFCE desktop drawn and the input check passing.
- Speed comes from `run-chrome.mjs linux "$(cat t-speed.sh)" 4`:
  - bench.py sum in ms;
  - fork+exec, sh -c and a|b in µs;
  - Python start and import in ms;
  - getppid and open+read+close in µs.
- Ranges are the smallest and largest of the repeats in one run.
- Every idle run passed 11 of 11 checks, except opt4b in Chromium, whose ssh link dropped before the last mark.
- Each number comes from a single run. In this setup the same build varies by about ±30 MB idle in Chromium and Firefox, and by about ±60 MB in WebKit. Firefox's bench varies from 312 to 392 ms within one run.
- Logs are in the session scratchpad (`res/<label>-<test>-<browser>.log`), not in the repo.

## The table

Idle memory in MB. Two base runs are shown because the two measurement drivers ran 40 minutes apart.

| option | branch | Chromium | Firefox | WebKit |
|---|---|---:|---:|---:|
| base (driver 1) | pg-mem-opts | 677 | 1,134 | 1,106 |
| base (driver 2) | pg-mem-opts | 664 | 1,100 | 1,053 |
| base, 4 CPUs | pg-mem-opts | 815 | 1,224 | 1,144 |
| 1 slim worker script | pg-mem-opt1-slimworker | 663 | 1,106 | 1,084 |
| 2 CPU hotplug, 4 CPUs, 1 online at boot | pg-mem-opt2-hotplug | 708 | 1,145 | 1,047 |
| 3 kernel config trim | pg-mem-opt3-kconfig | 635 | 1,114 | 823, then 1,065 on a second run (base on its second run: 1,082) |
| 4 both parts (4a + 4b) | pg-mem-opt4-jscopies | 681 | 1,093 | 1,139 |
| 4b packages device drops bytes | pg-mem-opt4b-pkgdrop | 699 | 1,147 | 1,003 |
| 5 compressed read-only root | pg-mem-opt5-erofs | see desktop | | |
| 6 pool starts small | none: already so | 664 | 1,100 | 1,053 |
| 7 base with the off-the-record test profile | pg-mem-opts | 773 | not run | not run |

Empty browser alone, in MB: Chromium 61, Firefox 400, WebKit 90 with a disk profile. Chromium is 44 with its default off-the-record profile.

XFCE desktop in MB, at the moment the input check passes:

| | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| base: files in the initramfs | 3,544 | 6,572 | 5,745 |
| 5: files in an erofs image read over HTTP | 1,837 | 2,922 | 2,379 |
| 2: hotplug kernel, files in the initramfs | 3,431 | not run | not run |
| 3: trimmed kernel, files in the initramfs | 3,423 | not run | not run |

Speed: bench in ms / fork+exec in µs / Python import in ms.

| option | Chromium | Firefox | WebKit |
|---|---|---|---|
| base (driver 1) | 259–263 / 525–575 / 19–22 | 317–392 / 525–675 / 24–27 | 278–293 / 350–450 / 15–20 |
| base (driver 2) | 261–262 / 525–650 / 20–35 | 313–388 / 550–675 / 24–28 | 272–281 / 350–425 / 15–19 |
| 1 | 262–264 / 500–600 / 20–31 | 313–389 / 525–550 / 24–25 | 276–290 / 425–525 / 17–22 |
| 2 | 256–257 / 500–600 / 19–36 | 312–388 / 575–625 / 25–28 | 272–293 / 375–525 / 16–20 |
| 3 | 264–270 / 525–600 / 22–30 | 313–390 / 525–700 / 24–25 | 272–283 / 350–450 / 17–19 |
| 4 (4a + 4b) | 352–354 / 1,150–1,250 / 28–34 | 314–391 / 2,650–2,925 / 37–41 | 285–302 / 1,275–1,625 / 21–26 |
| 4a only | 261–263 / 1,125–1,225 / 23–39 | 312–388 / 2,600–2,850 / 36–38 | 272–289 / 1,275–1,425 / 22–24 |
| 4b only | 255–261 / 500–600 / 22–35 | 312–393 / 525–575 / 24–25 | 272–276 / 425–500 / 17–21 |

Syscalls were the same in every variant:
- getppid: 0.30–0.32 µs in Chromium and Firefox, 0.19–0.29 µs in WebKit.
- open+read+close: 2.3–2.5 µs in Chromium, 2.3–3.1 µs in Firefox, 1.5–1.7 µs in WebKit.

## Option by option

1. **Slim task-worker script** (`pg-mem-opt1-slimworker`, 63f52b7).
   - The wasm module was already shared: the page compiles vmlinux once and posts the Module to every worker.
   - patch-light.mjs already splits the kernel-thread bundle from the user bundle, so the remaining change is to minify both. They go from 92 / 177 KB to 44 / 92 KB, and PROFILE=1 or MINIFY=0 keeps them readable.
   - Idle drops by 14 to 28 MB, which is at the edge of noise. Speed is the same.
   - Cheap and safe.
2. **CPU hotplug** (`pg-mem-opt2-hotplug`, kernel penguin-kernel-24, 91d119cd).
   - The wasm arch had no HOTPLUG_CPU. `patches/zz-cpu-hotplug.patch` adds it:
     - `__cpu_disable` and an empty `__cpu_die`;
     - `arch_cpu_idle_dead`, which reports the CPU dead and ends its worker;
     - `arch_cpu_is_hotpluggable` (every CPU but 0);
     - a boot default of `maxcpus=1` unless the command line names one;
     - a deferrable work item that brings the next CPU online when `nr_running() > online + 1` on two ticks 100 ms apart.
   - Results:
     - A CPU comes online in 3.0 ms in Chromium, 2.2 ms in Firefox and 5.1 ms in WebKit, timed from Python writing `cpu1/online`.
     - Under three busy loops, CPUs 0–2 were online within 3 s.
     - Offline then online again works (run-node test).
   - With 4 possible CPUs it idles at 708 / 1,145 / 1,047 MB, against 815 / 1,224 / 1,144 MB for a plain 4-CPU boot. Speed at 4 CPUs is the same as the base.
   - CPUs are never taken offline again by the policy; that is left for later.
   - The XFCE desktop draws, and its input check passes, on this kernel: 3,431 MB in Chromium.
3. **Kernel config trim** (`pg-mem-opt3-kconfig`, kernel penguin-kernel-20, f065c6e0).
   - Settings only:
     - debug options off: SYSRQ, DEBUG_KERNEL, BUGVERBOSE, SLUB_DEBUG, DEBUG_FS, PERF_EVENTS, FTRACE, PROC_KCORE;
     - `LOG_BUF_SHIFT=12` and `BASE_SMALL`;
     - drivers and features nothing here uses: VT, legacy ptys, input, serio, squashfs, ext2, two I/O schedulers, Ethernet and wireless drivers, inet_diag, xfrm_user, ethtool netlink.
   - vmlinux.wasm goes from 6,367,599 to 5,381,247 bytes. Non-zero kernel memory at idle goes from 30 to 28 MB. The idle worker count is unchanged at 39 made and 23 alive: these settings start no kernel threads.
   - Idle is 635 MB in Chromium, against 664 MB for the base, and 1,114 MB in Firefox, against 1,100 MB. WebKit's first run gave 823 MB, but a second gave 1,065 MB, against 1,082 MB for the base, so the 823 was an outlier. The gain is within noise.
   - The XFCE desktop still draws on this kernel, and input still works, with VT and input gone: 3,423 MB in Chromium, against 3,544 MB for the base.
   - Speed is the same. t-kernel 5/5, t-fork 18/18 and t-start 16/16 passed.
4. **Free JS-side copies.** Two parts, now on two branches.
   - **4a, programs known by hash** (`pg-mem-opt4a-hash`): fast.js keeps a 128-bit hash instead of the 13 MB "images" copy of every program.
     - It **doubles exec time**, from about 550 to about 1,150 µs per busybox exec in Chromium and to 2,700 µs in Firefox, and Python starts 5 ms slower.
     - The cause: the original compares each 256 KB chunk in place against the kept bytes, so a hit costs neither a buffer nor a hash. With no kept bytes, every exec has to allocate a buffer the size of the program, copy into it and hash it in JS.
     - Not worth 13 MB.
   - **4b, packages device drops a program's bytes once Cache Storage has them** (`pg-mem-opt4b-pkgdrop`): this costs no speed, but the idle test never runs a program through the packages device, so it measures nothing there. The gain is the bytes of every program run from `/run`, about 11 MB for Python, held only while in use. It needs a measurement with the packages device (desktop or PKGS) before it is kept.
   - With both parts together, Chromium's bench was 352 ms. Neither part alone shows that, so it is not explained.
5. **Compressed read-only root** (`pg-mem-opt5-erofs`).
   - erofs, not squashfs: the kernel already had EROFS_FS. Compression is not needed, because the gain comes from the files not being in RAM.
   - `penguin/erofs.mjs` writes an uncompressed erofs image (flat-plain files, 4 KB blocks, compact inodes, hard links shared) from the same file list that rootfs.mjs puts in the initramfs.
   - `t-ro-hook.mjs` serves that image over HTTP Range to a virtio block device (`blockDevice` from host/dist), and the guest then:
     - mounts it on `/ro`;
     - puts an overlay (tmpfs upper) on every top-level directory that already exists;
     - symlinks the rest.
   - Files then live in the page cache only while used, and the kernel can drop them.
   - The XFCE desktop goes from 3,544 / 6,572 / 5,745 MB to 1,837 / 2,922 / 2,379 MB. All four desktop checks pass in every browser, input included.
   - This is the standard-Linux version of the lazy-files idea that pg-memloop builds through the packages device. Compare against that before choosing.
   - It is a test hook here, not yet the default boot path.
6. **Shared pool starts small**: already so, so there is no branch.
   - pool.js creates the shared memory with `initial: 1` and grows it in 1,024-page steps.
   - Browsers commit only pages that are touched: 127–137 MB at idle in Chromium, 435–455 MB after the 300 MB Python run.
   - A smaller start would change nothing.
7. **Measure without the test profile** (`pg-mem-opts`, 6668ab0: `PERSIST=1` in t-idlemem.mjs).
   - Every browser gets a profile on disk; before this, only WebKit on the Mac had one.
   - Chromium's off-the-record profile keeps its storage in RAM: 773 MB idle with it, against 664–677 MB on disk. The empty browser is 44 MB with it, against 61 MB on disk.
   - Every number above uses PERSIST=1.

## Branches worth keeping

- **pg-mem-opt5-erofs**: the large gain, about half the desktop's memory. The next step is to make it the default boot for the desktop.
- **pg-mem-opt2-hotplug**: about 100 MB less idle than booting every CPU, with the same speed. It needs the kernel patch.
- **pg-mem-opts** (opt7, PERSIST=1): the right way to measure.
- **pg-mem-opt3-kconfig**: 1 MB smaller kernel and 2 MB less kernel memory, same speed, and the desktop still works. The idle gain is within noise. Keep it because it is cheap.
- **pg-mem-opt1-slimworker**: small and safe.
- **Not kept**: 4a (hash: slower exec) and the combined pg-mem-opt4-jscopies. 4b waits for a packages-device measurement.

## Full check

`sh full.sh` was run on each branch below, with that branch's kernel. In each of Chromium, Firefox and WebKit it runs four tests: t-fork 18 ok, mods 15 ok, stop 13 ok and t-start 16 ok. Every one of the 72 runs passed, with 0 FAIL:
- pg-mem-opt5-erofs f87b505
- pg-mem-opt1-slimworker 63f52b7
- pg-mem-opt3-kconfig f187a2c, kernel f065c6e0
- pg-mem-opt2-hotplug 7c7455f, kernel 91d119cd
- pg-mem-opt4b-pkgdrop 0a8caeb
- pg-mem-opts 6668ab0

Not run: full.sh on pg-mem-opt4a-hash and pg-mem-opt4-jscopies, which are not kept and not pushed; t-pyrw, t-tmpmem and t-keylat on any option.
