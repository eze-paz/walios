# Penguin kernel build

- tombl/distro d099b98a8d430f72c4d9a1735dbfc196b66ceafd, tombl/linux "4e884b98f8c63a62a7760ee5a9a4eef2f975d39e", system x86_64-linux
- stock kernel rebuilt here and identical to the cached build (156 s)
- penguin kernel built in 143 s
  - patch fork-with-threads.patch
  - patch fuse-bounce.patch
  - CONFIG_LOCALVERSION="-penguin"
  - CONFIG_INOTIFY_USER=y
  - CONFIG_DNOTIFY=y
  - CONFIG_FANOTIFY=y
  - CONFIG_SYSVIPC=y
  - CONFIG_FHANDLE=y

## Against low.land (jz182cmb6mi0ghsyrz6dcl0s59c500d8)
- vmlinux.wasm: identical (d3200c363bd89eb5fddda0ea1f104dc26257aef356497d84b527398a4351cd6d)
- host .js files: 22 identical, 0 differ, 0 not on low.land (not loaded by its page)

## Sizes (bytes)

| | vmlinux.wasm | gzip -9 | brotli -q 11 | package .tar.gz |
|---|---:|---:|---:|---:|
| stock | 6279105 | 2130349 | 1697319 | 2187118 |
| penguin | 6379399 | 2169112 | 1727043 | 2225250 |
- stock: Linux version 7.1.5 (nixbld@localhost) (clang version 22.1.8, LLD 22.1.8) #4e884b98 SMP 2026-10-27, sha256 d3200c363bd89eb5fddda0ea1f104dc26257aef356497d84b527398a4351cd6d
- penguin: Linux version 7.1.5-penguin (nixbld@localhost) (clang version 22.1.8, LLD 22.1.8) #4e884b98 SMP 2026-10-27, sha256 6d8c3363ef4ce77043d224571313ec3d1338279fef818719d164a2cb9ccce66f
    0ab13c6534128d79a78fb7b6e809997b68fa261d19454a924b18b4821d90aed1  penguin-kernel-penguin.tar.gz
    e9b981266e5cbeef55016be3ecc085b59c4809b7b01b995d5f4d2f2341f00beb  penguin-kernel-stock.tar.gz

## Penguin on these kernels (Node v24.22.3, GitHub runner, 4 CPUs, BLOCKS=4095)

### stock
- t-kernel.sh: 0 ok, 5 failed
<details><summary>output</summary>

```
kernel 7.1.5 (not Penguin's build)
sh: can't kill pid 49: No such process
FAIL inotifywait: got [Couldn't initialize inotify: Function not implemented ] want [CREATE a MOVED_TO b DELETE b ]
FAIL inotifywait -t: got [Couldn't initialize inotify: Function not implemented] want [MODIFY /tmp/w/../ev]
ipc: cat: can't open '/proc/sysvipc/sem': No such file or directory
FAIL semaphores: got [semget: Function not implemented] want [2,0 busy]
FAIL messages: got [msgget: Function not implemented] want [from child 0]
FAIL ipcs: got [0] want [1]
__DONE__
[pool] outs=0 ins=0 outPages=0 moves=4 peak=1246 failed=0 waits=0 denied=0 usMoved=0 asked=0 blocks=6 ticks=61 slid=0 given=0 touched=1246
[4566 ms, script finished]
```
</details>
- t-fork.sh: 18 ok, 0 failed
- t-start.sh: 16 ok, 0 failed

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
[pool] outs=0 ins=0 outPages=0 moves=3 peak=1401 failed=0 waits=0 denied=0 usMoved=0 asked=0 blocks=7 ticks=90 slid=0 given=0 touched=1401
[6892 ms, script finished]
```
</details>
- t-fork.sh: 18 ok, 0 failed
- t-start.sh: 16 ok, 0 failed

Boot, best of 7 alternating rounds: stock 1175 ms (uptime at init 0.44 s), penguin 1218 ms (uptime 0.48 s)
- packages: release penguin-kernel-15, not on Dropbox yet

Run 50567805513 on 9d65b06c: success
