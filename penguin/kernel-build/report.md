# Penguin kernel build

- tombl/distro d099b98a8d430f72c4d9a1735dbfc196b66ceafd, tombl/linux "4e884b98f8c63a62a7760ee5a9a4eef2f975d39e", system x86_64-linux
- stock kernel rebuilt here and identical to the cached build (221 s)
- penguin kernel built in 189 s
  - patch fork-with-threads.patch
  - patch up-boot.patch
  - CONFIG_LOCALVERSION="-penguin"
  - CONFIG_INOTIFY_USER=y
  - CONFIG_DNOTIFY=y
  - CONFIG_FANOTIFY=y
  - CONFIG_SYSVIPC=y
  - CONFIG_FHANDLE=y
  - CONFIG_NR_CPUS=1

## Against low.land (jz182cmb6mi0ghsyrz6dcl0s59c500d8)
- vmlinux.wasm: identical (d3200c363bd89eb5fddda0ea1f104dc26257aef356497d84b527398a4351cd6d)
- host .js files: 0 identical, 0 differ, 22 not on low.land (not loaded by its page)

## Sizes (bytes)

| | vmlinux.wasm | gzip -9 | brotli -q 11 | package .tar.gz |
|---|---:|---:|---:|---:|
| stock | 6279105 | 2130349 | 1697319 | 2187118 |
| penguin | 5805461 | 1984170 | 1586404 | 2041812 |
- stock: Linux version 7.1.5 (nixbld@localhost) (clang version 22.1.8, LLD 22.1.8) #4e884b98 SMP 2026-10-27, sha256 d3200c363bd89eb5fddda0ea1f104dc26257aef356497d84b527398a4351cd6d
- penguin: , sha256 be38aa3687692093109a8cf0064eecaa259c098346ebbc22998ec61193753d0a
    630d763998156b16b7103897cefc8c7457979b8e4e801a56e2a2397e027c6656  penguin-kernel-penguin.tar.gz
    e9b981266e5cbeef55016be3ecc085b59c4809b7b01b995d5f4d2f2341f00beb  penguin-kernel-stock.tar.gz

## Penguin on these kernels (Node v24.22.3, GitHub runner, 4 CPUs, BLOCKS=4095)

### stock
- t-kernel.sh: 0 ok, 5 failed
<details><summary>output</summary>

```
kernel 7.1.5 (not Penguin's build)
sh: can't kill pid 50: No such process
FAIL inotifywait: got [Couldn't initialize inotify: Function not implemented ] want [CREATE a MOVED_TO b DELETE b ]
FAIL inotifywait -t: got [Couldn't initialize inotify: Function not implemented] want [MODIFY /tmp/w/../ev]
ipc: cat: can't open '/proc/sysvipc/sem': No such file or directory
FAIL semaphores: got [semget: Function not implemented] want [2,0 busy]
FAIL messages: got [msgget: Function not implemented] want [from child 0]
FAIL ipcs: got [0] want [1]
__DONE__
[pool] outs=0 ins=0 outPages=0 moves=4 peak=1367 failed=0 waits=0 denied=0 usMoved=0 asked=0 blocks=7 ticks=83 slid=1 given=0 touched=1367
[5164 ms, script finished]
```
</details>
- t-fork.sh: 18 ok, 0 failed
- t-start.sh: 15 ok, 0 failed, did not finish

### penguin
- t-kernel.sh: 5 ok, 0 failed
<details><summary>output</summary>

```
kernel 7.1.5-penguin
ok   inotifywait
ok   inotifywait -t
ipc:        key      semid perms      nsems   uid   gid  cuid  cgid      otime      ctime
ok   semaphores
ok   messages
ok   ipcs
__DONE__
[pool] outs=0 ins=0 outPages=0 moves=3 peak=1556 failed=0 waits=0 denied=0 usMoved=0 asked=0 blocks=8 ticks=104 slid=20 given=0 touched=1556
[7010 ms, script finished]
```
</details>
- t-fork.sh: 18 ok, 0 failed
- t-start.sh: 16 ok, 0 failed

Boot, best of 7 alternating rounds: stock 1471 ms (uptime at init 0.55 s), penguin 924 ms (uptime 0.33 s)
- packages: release penguin-kernel-28, not on Dropbox yet

Run 50783084375 on 6a092082: success
