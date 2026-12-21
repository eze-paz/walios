
## Round 4: real kernel rebuilds through kernel-build/ (2026-12-21)

Run 50775983230 (branch idle-mem): penguin.config plus "# CONFIG_EXT2_FS is not set",
"# CONFIG_SQUASHFS is not set", "# CONFIG_EROFS_FS is not set",
"# CONFIG_MAGIC_SYSRQ is not set", "# CONFIG_SCHED_STACK_END_CHECK is not set".
Its .config has CONFIG_NR_CPUS=64 despite CONFIG_NR_CPUS=1 in penguin.config: arch/wasm selects
SMP unconditionally, which overrides "# CONFIG_SMP is not set". vmlinux.wasm is 191,536 bytes
smaller than penguin@cb8ae9f's (6,187,661 vs 6,379,197), sha256 db64695a, and its t-kernel.sh,
t-fork.sh and t-start.sh all pass on the runner. Measured in Chromium on the Mac at idle (one run):
628 / 917 MB with 64 workers, touched=584 — no saving against 612 / 905. Slimming the config alone
does not touch the idle cost; the workers are the cost.

So the change that matters is patches/up-boot.patch: it removes arch/wasm's unconditional
`select SMP` and defaults SMP off, which lets the UP build exist (smp.o was already
obj-$(CONFIG_SMP)). The stock reference kernel is untouched, the patch applies to the penguin
kernel only. Two failed builds taught the two places the arch assumed SMP: GENERIC_IRQ_MIGRATION had to be
selected only with SMP, globals.c needed linux/smp.h, and setup.c's smp_init_cpus declaration and
call needed #ifdef CONFIG_SMP. Run 50783084375 then succeeded with CONFIG_NR_CPUS=1: t-kernel.sh
5 of 5, t-fork.sh 18 of 18, t-start.sh 16 of 16 on the runner. vmlinux.wasm is 5,805,461 bytes,
573,736 smaller than penguin@cb8ae9f's; the Node runner's best boot is 924 ms against stock 1,471 ms.
Package: release penguin-kernel-28, penguin-kernel-penguin.tar.gz sha256
630d763998156b16b7103897cefc8c7457979b8e4e801a56e2a2397e027c6656 (GitHub release, not on Dropbox yet).

**UP kernel, headless Chromium on the Mac, one run: 467 / 774 MB at idle, 31 workers made, 20 guest
tasks, touched=584.** The same kernel passes t-fork.sh 18 of 18 in Chromium on the Mac. Compare
634 / 934 and 66 workers on penguin@cb8ae9f, and 612 / 905 on this branch before the kernel change.
So the genuine kernel change removes about 145 MB of footprint at rest versus the branch's earlier
state, chiefly by ending the per-CPU workers rather than by shrinking the kernel text. It is a
uniprocessor machine: this is a footprint-for-parallelism trade, not a free win.
