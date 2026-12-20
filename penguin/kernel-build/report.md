# Penguin kernel build

- tombl/distro d099b98a8d430f72c4d9a1735dbfc196b66ceafd, tombl/linux "4e884b98f8c63a62a7760ee5a9a4eef2f975d39e", system x86_64-linux
- stock kernel rebuilt here and identical to the cached build (217 s)
- penguin kernel built in 202 s
  - patch fewer-kthreads.patch
  - patch fork-with-threads.patch
  - patch fuse-bounce.patch
  - patch grow-in-steps.patch
  - CONFIG_LOCALVERSION="-penguin"
  - CONFIG_INOTIFY_USER=y
  - CONFIG_DNOTIFY=y
  - CONFIG_FANOTIFY=y
  - CONFIG_SYSVIPC=y
  - CONFIG_FHANDLE=y

## Against low.land (jz182cmb6mi0ghsyrz6dcl0s59c500d8)
- vmlinux.wasm: identical (d3200c363bd89eb5fddda0ea1f104dc26257aef356497d84b527398a4351cd6d)
- host .js files: 0 identical, 0 differ, 22 not on low.land (not loaded by its page)

## Sizes (bytes)

| | vmlinux.wasm | gzip -9 | brotli -q 11 | package .tar.gz |
|---|---:|---:|---:|---:|
| stock | 6279105 | 2130349 | 1697319 | 2187118 |
| penguin | 6367599 | 2163963 | 1722726 | 2220145 |
- stock: Linux version 7.1.5 (nixbld@localhost) (clang version 22.1.8, LLD 22.1.8) #4e884b98 SMP 2026-10-27, sha256 d3200c363bd89eb5fddda0ea1f104dc26257aef356497d84b527398a4351cd6d
- penguin: Linux version 7.1.5-penguin (nixbld@localhost) (clang version 22.1.8, LLD 22.1.8) #4e884b98 SMP 2026-10-27, sha256 e18b79f1233508fa7dd59a47a2f825c897a94c5e1e0fd97d622d7da5f0a7db9f
    68ecaac0bfae8e6d267545fc0a9525b7b071ae52c4ed8e98d164a9bcea849bba  penguin-kernel-penguin.tar.gz
    e9b981266e5cbeef55016be3ecc085b59c4809b7b01b995d5f4d2f2341f00beb  penguin-kernel-stock.tar.gz

## Penguin on these kernels (Node v24.22.3, GitHub runner, 4 CPUs, BLOCKS=4095)

### stock
- t-kernel.sh: 0 ok, 5 failed
<details><summary>output</summary>

```
kernel 7.1.5 (not Penguin's build)
sh: can't kill pid 48: No such process
FAIL inotifywait: got [Couldn't initialize inotify: Function not implemented ] want [CREATE a MOVED_TO b DELETE b ]
FAIL inotifywait -t: got [Couldn't initialize inotify: Function not implemented] want [MODIFY /tmp/w/../ev]
ipc: cat: can't open '/proc/sysvipc/sem': No such file or directory
FAIL semaphores: got [semget: Function not implemented] want [2,0 busy]
FAIL messages: got [msgget: Function not implemented] want [from child 0]
FAIL ipcs: got [0] want [1]
__DONE__
[pool] outs=0 ins=0 outPages=0 moves=2 peak=1093 failed=0 waits=0 denied=0 usMoved=0 asked=0 blocks=6 ticks=73 slid=0 given=0 touched=1093
[5400 ms, script finished]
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
[pool] outs=0 ins=0 outPages=0 moves=3 peak=1262 failed=0 waits=0 denied=0 usMoved=0 asked=0 blocks=6 ticks=105 slid=1 given=0 touched=1262
[6997 ms, script finished]
```
</details>
- t-fork.sh: 18 ok, 0 failed
- t-start.sh: 16 ok, 0 failed

Boot, best of 7 alternating rounds: stock 1268 ms (uptime at init 0.38 s), penguin 1036 ms (uptime 0.47 s)
- packages: release penguin-kernel-19, not on Dropbox yet

Run 50631425854 on 85dcf06a: success
