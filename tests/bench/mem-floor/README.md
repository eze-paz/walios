# mem-floor: what each piece of a walios tab costs in RAM

`floor.mjs <kernel dir> <out prefix> <body.js>` opens the rig page in a plain headless Chrome
(no DevTools on the page) and runs the body's phases. `vq3.ps1` walks the tab process once a
second and reports, per kind of memory region, how much is reserved (commit) and how much is
really in RAM (QueryWorkingSetEx). Windows "private bytes" is the reserved figure: a new 8 MB
process memory counts in full there while under 2 MB of it is in RAM.

    BROWSER_EXE=<chrome.exe with JSPI> node floor.mjs ../../../kernel out/x b4.js

Paths to the rig helper and the served assets at the top of floor.mjs are this PC's.
Bodies: b3 20 live processes, b4 360-command loop, b5 shell+git+python then idle, b6 output check.
b7 is b4 plus the kernel's own /proc/walios-mem line after the loop (dead_mems kept/reused/lost).
b10 is b5 with the kernel's /proc/walios-mem line after the run; b11 imports Python modules and checksums package files (compare two kernels).
b15 two kernels in a row, package file checksums (the second reuses the stored bundles); b19 timings of Python starts and a full package-tree read, with the kernel's disk read counters; b20 RAM of a first and a second kernel on the light script. floor.mjs serves Last-Modified so the stored-bundle index can be used.
prof.mjs <kernel dir> p1.js: allocation profile of the kernel worker (sampling heap profiler over CDP, collected objects included) during a 600-process loop. b21 per-command timings (BUSYBOX_FILE picks the busybox build); b24 git + python run several times, RAM after.
b25 three kinds of loop with the memory/worker flow counters after each; b26 kills, exit codes, pipelines, python subprocess (compare outputs between kernels); b27 python/git start timings.
