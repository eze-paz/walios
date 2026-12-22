# Real-world timings: Penguin against walios's JS kernel (pg-bench, 2026-12-19)

Mac mini (M6, 12 cores), headless Chromium, Firefox and WebKit (`-r ./pw-159.cjs`), `BLOCKS=4095`, not alone on the Mac. Each engine got a fresh
browser of its own, the two taking turns (order swapped every run). Both are driven the way a walios host drives its kernel (`t-bench-host.js`):
walios's `kernel/walios-backend.js`, one `new Worker('/walios/kernel/wali-worker.js')` for the conversation, walios's `opfs-worker.js` (`/root`) and
`wisp-worker.js` (network), `runMessage({ kind: 'tool', pkgs })` for every command, `hostChannel()` for host calls. Penguin is swapped in with
`PenguinTab.patch()` (one Linux for the tab). walios is this branch's own `kernel/` (worker `sab26`), copied to `bin/walios/` so it reaches the Mac.
Programs come from the package index with `bin/` as the only mirror (files fetched from Dropbox with `fetch-bin.mjs`). The network goes
through the test relay (`net-relay.mjs`) to the test servers (`net-testservers.mjs`), both on the Mac.

All times are ms, wall time from the host's `runMessage()` call to the kernel's `exit` message.

## Short answer

- **Commands** (30 kinds, sum of the 26 that every column ran; cold = first time in the tab, warm = median of later runs):
  Chromium: walios 2,059 cold / 1,568 warm, Penguin 7,269 / 1,166. Firefox: walios 3,002 / 2,505, Penguin 11,449 / 1,974.
  WebKit: walios 13,440 / 10,523, Penguin 9,219 / 1,894. Warm, Penguin is faster in all three; cold, it is slower in Chromium and Firefox
  because each program's first run is slow (python3 900 to 1,500 ms, git 4,600 to 7,200 ms, against 150 to 800 on walios).
- **Linux boot**: the tab's first command takes 598 / 985 / 677 ms on Penguin (Chromium / Firefox / WebKit) against 37 / 91 / 49 on walios.
- **Writing many files into `/root` is slow on Penguin**: unpacking a 5.4 MB tar of 633 files takes 7,576 / 16,243 / 38,233 ms against
  1,044 / 2,443 / 3,191 on walios.
- **Network**: same speed for big transfers (50 MB down: Penguin 114 / 151 / 69, walios 95 / 67 / 37). Small exchanges are much faster on Penguin:
  200 round trips 64 / 97 / 162 against 1,462 / 1,183 / 1,516; 50 HTTP requests 50 / 93 / 109 against 430 / 359 / 460.
- **git clone of a 492 MB app repo** (served copy: 5,812 commits, 177 MB pack, 540 files, 23 MB checkout) into `/root`: full clone Penguin
  5,895 / 6,057 / 6,032, walios 7,530 / 5,648 / failed in WebKit; `--depth 1`: Penguin 1,533 / 2,507 / 1,940, walios 933 / 1,646 / failed in WebKit.
- **Failed on one engine**: see the end. Penguin: no `node`; git checkout makes 5 non-executable scripts executable. walios: in WebKit it runs
  out of memory after about 30 to 50 commands and then every command fails; in WebKit its git checkout fails ("File exists"); `rg ... | head` sometimes never ends.

## 1. Commands an agent sends (`bench-commands.sh`)

The 30 kinds come from a real agent's log (23,562 `run_walios` commands; the most frequent: head 9,191, grep 7,403, cat 5,871, ls 4,585,
python3 scripts 3,814, sed 2,944, curl 2,557, tail 2,541, heredoc file writes 2,455, find 2,005, printf 1,995, chmod 1,426, git log 1,395,
node 1,186, cp 1,129, wc 1,102, python3 -c 1,039). Each is its own run, on a project in `/root/proj`: a git repo of `penguin/`'s text files,
three copies (633 files, 5.4 MB). Order per run: `true` (boots the kernel), setup (unpack), every command once (cold), then the list four more times.
`node -r ./pw-159.cjs t-bench.mjs` with `BROWSER=`, `ENGINES=penguin,walios|walios,penguin`, `PART=cmds`; 3 runs per browser.
Cold = median of the 3 runs' first time, warm = median of the 12 later times that exited 0.

WebKit: each engine had its own run with 100 s (`ENGINE_TMO=100`), since Penguin's unpack alone takes 38 s there. walios in WebKit stops
working partway through every run (see "Failed"), so its warm numbers come from 3 more runs without curl, apk-add and node (`ONLY='^(?!curl|apk-add|node)'`),
which got through one warm pass each (3 values per command) before failing the same way. Several of its cold busybox commands (ls, wc, write, cut-sort,
tar) take about 1,000 ms; not looked into.

cold / warm, ms:

| | Chromium walios | Chromium Penguin | Firefox walios | Firefox Penguin | WebKit walios | WebKit Penguin |
|---|---:|---:|---:|---:|---:|---:|
| tab's first command (`true`, boots the kernel) | 36.8 | 598 | 91.2 | 985 | 49.2 | 677 |
| next `true` | 2.1 | 5.1 | 5.1 | 4.9 | 3.6 | 5.7 |
| setup: unpack 5.4 MB, 633 files into `/root` | 1,044 | 7,576 | 2,443 | 16,243 | 3,191 | 38,233 |
| `ls -la dir` | 9.4 / 8.8 | 13 / 5.4 | 17.1 / 18.4 | 23.5 / 5.9 | 1,072 / 35.9 | 42.4 / 7.1 |
| `cat file` | 8.5 / 8 | 12.6 / 5 | 15.5 / 16.4 | 19 / 5.6 | 38.1 / 37.1 | 34.2 / 4.3 |
| `head -n 60` | 8.6 / 8.3 | 11.5 / 6.7 | 15.4 / 16.2 | 18.9 / 6.2 | 35.7 / 36.3 | 34.6 / 4.3 |
| `tail -n 40` | 9.6 / 8.6 | 12.6 / 5.2 | 17 / 17.4 | 19.7 / 5.4 | 38 / 36 | 37.9 / 7.8 |
| `sed -n '20,80p'` | 8.7 / 8.4 | 11.2 / 5.3 | 16.1 / 16.7 | 19.4 / 5.7 | 35.8 / 35.6 | 35.9 / 4.5 |
| `grep -rn ... \| head -40` | 44.6 / 41.8 | 41.7 / 14.5 | 51.8 / 51.7 | 53.9 / 17.7 | 96.5 / 90.5 | 80.7 / 14.6 |
| `grep -c` | 8.7 / 8.4 | 5.7 / 5.6 | 16.5 / 16.6 | 6.4 / 5.8 | 35.1 / 34.7 | 4.2 / 4.6 |
| `rg -n -m 3` over the project | 394 / 402 | 566 / 38.8 | 447 / 426 | 735 / 80.1 | 755 / 722 | 912 / 97.8 |
| `find -name \| wc -l` | 29.8 / 26.6 | 52.4 / 11.4 | 54.8 / 53.1 | 101 / 25 | 132 / 115 | 147 / 37.9 |
| `wc -l *.mjs` | 35.4 / 35.8 | 11 / 12.5 | 45.5 / 48.6 | 14.8 / 12 | 1,094 / 1,097 | 11.5 / 10.3 |
| `cat \| tr \| sort \| uniq -c \| sort \| head` | 201 / 200 | 145 / 134 | 250 / 252 | 170 / 164 | 1,276 / 340 | 145 / 141 |
| `awk` | 40.6 / 36.2 | 18.2 / 18.8 | 48.6 / 55.3 | 23.4 / 23.6 | 132 / 1,119 | 21.9 / 16.6 |
| `cut \| sort \| uniq \| wc` | 10.2 / 11 | 6.9 / 9.1 | 24.7 / 21.6 | 9.7 / 8.9 | 964 / 74.8 | 8 / 7.2 |
| heredoc file write | 3.9 / 3.4 | 8.3 / 9.5 | 9 / 6.8 | 12.2 / 11.6 | 1,012 / 14.3 | 10.2 / 10.4 |
| `sed -i` | 12.4 / 11.6 | 42.9 / 42.3 | 24.7 / 25.2 | 86.1 / 84.4 | 86.4 / 63.3 | 229 / 204 |
| `diff` | 16.2 / 15.2 | 12.9 / 13 | 30.6 / 30.4 | 20.9 / 29.1 | 75.3 / 69 | 62.8 / 43.5 |
| `cp -r` 211 files, `du`, `rm -rf` | 334 / 325 | 392 / 398 | 802 / 851 | 1,005 / 977 | 493 / 466 | 620 / 594 |
| `mkdir -p`, `touch`, `ls -R` | 5.6 / 4.2 | 11.3 / 8 | 8 / 6.3 | 17.6 / 11.1 | 10 / 5.8 | 11.6 / 10.3 |
| `printf > x.sh; chmod +x; ./x.sh` | 58.5 / 54.9 | 133 / 150 | 73.6 / 91.4 | 119 / 108 | 3,293 / 4,225 | 94.2 / 103 |
| `sha256sum`, `base64` | 22.3 / 22.9 | 16.9 / 16.8 | 35.6 / 37.7 | 27.9 / 25.6 | 65.6 / 73.9 | 40.4 / 43.2 |
| `tar -cf` | 93.4 / 98.3 | 33.2 / 33.3 | 107 / 113 | 53.9 / 52.1 | 1,233 / 1,237 | 65.7 / 66.8 |
| `python3 -c` | 153 / 16.4 | 898 / 32.3 | 181 / 24.4 | 1,489 / 35.3 | 182 / 25.2 | 1,123 / 28.8 |
| `python3 - <<EOF` (walk the tree, regex) | 133 / 121 | 103 / 74.9 | 152 / 152 | 125 / 83.3 | 283 / 228 | 145 / 72.6 |
| `git status` | 364 / 40.9 | 4,652 / 65.5 | 486 / 74.1 | 7,206 / 109 | 802 / 164 | 5,204 / 208 |
| `git log --oneline` | 13.8 / 11.6 | 23.2 / 17.2 | 12.7 / 13.4 | 23.9 / 20.5 | 32.5 / 29 | 24.1 / 26.5 |
| `git diff --stat; git diff` | 40.2 / 38.7 | 34.9 / 33.1 | 59.7 / 68.8 | 47.9 / 60.9 | 168 / 149 | 74 / 125 |
| `git add -A; git commit` | 126 / 111 | 188 / 152 | 191 / 186 | 301 / 245 | 423 / failed | 536 / 404 |
| `curl` a small page | 50 / 26.7 | 246 / 15 | 58.5 / 24 | 309 / 12.2 | failed | 247 / 15.6 |
| `apk add tree; tree` | 23.8 / 14.4 | 42.7 / 27.6 | 38.6 / 31.8 | 51.2 / 19.9 | failed | 78.3 / 51.6 |
| `node -e` | 61.3 / 50.8 | not there | 74 / 44.5 | not there | failed | not there |
| **sum of the 26 rows from `ls` to `git diff`** | **2,059 / 1,568** | **7,269 / 1,166** | **3,002 / 2,505** | **11,449 / 1,974** | **13,440 / 10,523** | **9,219 / 1,894** |

Not in the list: `pip install` (45 uses in the log) and other commands that need the internet; the test relay reaches only the test servers.

## 2. Network (`bench-net.py`)

`python3 bench-net.py 1000000 50000000` in the conversation, against the test server `web.test` through each engine's `wisp-worker.js` and the
test relay; download with urllib, upload over a raw socket, 200 round trips of 10 bytes on one connection, 50 HTTP requests each on a new
connection; then `curl -o /dev/null` of 50 MB. `PART=net WARM=5`, 3 runs per browser. cold = first round (python3 already started once),
warm = median of the other 4 rounds of each run.

cold / warm, ms:

| | Chromium walios | Chromium Penguin | Firefox walios | Firefox Penguin | WebKit walios | WebKit Penguin |
|---|---:|---:|---:|---:|---:|---:|
| download 1 MB | 9.2 / 8.5 | 9.4 / 3.6 | 6.9 / 6 | 12.9 / 6.2 | 10.2 / 7.1 | 12.9 / 5.3 |
| upload 1 MB | 12 / 9.7 | 10.8 / 4.5 | 12 / 6.5 | 10.8 / 9 | 10.4 / 9.3 | 15.8 / 7.4 |
| download 50 MB | 102 / 95.1 | 125 / 114 | 76 / 66.7 | 146 / 151 | 49.1 / 36.9 | 80.8 / 68.9 |
| upload 50 MB | 117 / 106 | 136 / 121 | 166 / 159 | 318 / 342 | 126 / 116 | 141 / 132 |
| 200 round trips, one connection | 1,465 / 1,462 | 159 / 63.9 | 1,162 / 1,183 | 193 / 97.4 | 1,505 / 1,516 | 234 / 162 |
| 50 HTTP requests, new connection each | 430 / 430 | 54.6 / 50.1 | 364 / 359 | 76.2 / 93.2 | 469 / 460 | 111 / 109 |
| `curl` download 50 MB | 145 / 119 | 277 / 190 | 142 / 96.2 | 416 / 223 | 116 / 71.2 | 223 / 88.1 |
| the whole python3 run | 2,258 / 2,286 | 716 / 483 | 1,909 / 1,921 | 929 / 759 | 2,293 / 2,261 | 817 / 545 |

On walios every round trip costs about 7 ms (1,462 ms for 200); on Penguin about 0.3 ms. Everything is local to the Mac, so these are the
engines' own costs; over the internet the network's latency comes on top for both.

## 3. git clone of a 492 MB app repo (`bench-git.sh`)

A bare copy of the repo (`git clone --bare --no-local`: 5,812 commits, 35,848 objects, 177 MB pack; checkout 540 files, 23 MB) served over smart HTTP by
the Mac's own `git http-backend` behind a small Node server (`PART=git` in `t-bench.mjs`), reached as `REPO=http://git.test/repo.git` through
each engine's network path. No credentials anywhere. The full clone fits in one run, so nothing is extrapolated. `git --version` first, so the
clone does not include loading git. 3 runs per browser, one value each, median shown.

Into `/root` (the conversation's files, as an agent clones), ms:

| | Chromium walios | Chromium Penguin | Firefox walios | Firefox Penguin | WebKit walios | WebKit Penguin |
|---|---:|---:|---:|---:|---:|---:|
| first `git --version` (loads git) | 113 | 4,587 | 238 | 7,036 | 101 | 4,900 |
| `git clone --depth 1` | 933 | 1,533 | 1,646 | 2,507 | failed | 1,940 |
| `git status` in it, first | 368 | 431 | 230 | 353 | 96.4 (empty checkout) | 701 |
| `git status` again | 109 | 47.3 | 155 | 85.8 | 58.2 (empty checkout) | 67.1 |
| `git clone` (full) | 7,530 | 5,895 | 5,648 | 6,057 | failed | 6,032 |
| `git status` in it | 389 | 436 | 275 | 370 | 102 (empty checkout) | 1,065 |
| `git log --oneline \| wc -l` (5,812) | 68 | 98.1 | 87.8 | 122 | 88.1 | 116 |

Into `/tmp` (`DIR=/tmp`, 2 runs per browser, to get a number for WebKit walios), ms:

| | Chromium walios | Chromium Penguin | Firefox walios | Firefox Penguin | WebKit walios | WebKit Penguin |
|---|---:|---:|---:|---:|---:|---:|
| `git clone --depth 1` | 1,158 | 1,870 | 1,694 | 2,857 | failed | 1,901 |
| `git status` in it, first | 376 | 425 | 269 | 428 | | 417 |
| `git clone` (full) | 9,509 | 6,337 | 5,836 | 7,578 | 6,364 (1 of 2; the other failed) | 5,872 |
| `git status` in it | 659 | 475 | 436 | 306 | 518 | 786 |

## Failed on one engine

- **Penguin: no `node`** (`sh: node: not found`, exit 127). walios runs node's JavaScript on the page's V8; Penguin has no such process yet
  (`notes/pkg-host.md`). 1,186 of the log's 23,562 commands use node.
- **Penguin: git checkout makes 5 files executable.** Right after either clone `git status` shows 5 shell scripts modified:
  `git diff` says `mode change 100644 => 100755`. Same in `/root` and in `/tmp`, all three browsers; walios writes them 644 and shows 0 changes. Cause not looked into.
- **Penguin: writing many files to `/root` is slow** (the unpack above: 7.6 / 16.2 / 38.2 s against 1.0 / 2.4 / 3.2 s), and `sed -i` there costs 42 / 84 / 204 ms
  against 12 / 25 / 63. git's checkout of 540 files is not slow, so it looks like the cost of tar's many small writes or metadata calls; not looked into.
- **walios in WebKit runs out of memory** in every run, after about 30 commands (at `curl`: "pid 101 start OOM, retry 1/3 ... killing pid 100 to free
  wasm memory", then "near this tab's memory ceiling (2 processes, 9 MB, 18 memories): new processes and threads get EAGAIN") or, without curl,
  apk-add and node, at the second `git commit`. From then on every command fails at once with exit 2 ("can't fork"). Penguin ran every command in WebKit (except node, which it does not have).
- **walios in WebKit: git checkout fails**: both clones end with "error: unable to create file ...: File exists" for the files, then "fatal: unable to
  checkout working tree" (exit 128), into `/root` 6 of 6 and into `/tmp` 3 of 4. Download and indexing finish.
- **walios: `rg ... | head` sometimes never ends** after head has exited (killed after 12 to 60 s): twice in Chromium (on `/root/proj/src` and on `/etc`),
  once in WebKit (on `/etc`); it ended in Chromium and Firefox in other tries. `grep -r ... | head` always ended. Penguin's ended every time.
  The timed list uses `rg -m 3` without a pipe for that reason.

## Files

- `bench-commands.sh`, `bench-net.py`, `bench-git.sh`: the work, generic (`REPO=<url>`, `DIR=`), runnable by hand.
- `t-bench.mjs` (Node side: servers, project, git server, browsers) and `t-bench-host.js` (the host worker); `t-bench-sum.mjs` makes the tables.
- To run: `node setup-worktree.mjs`; `node fetch-bin.mjs python_cxx.wasm pylib.tar.gz walios-ext.tar.gz walios-extras.tar.gz rootfs.tar.gz busybox.wasm
  farm-2026-12-14-233/git.wasm farm-2026-12-14-233/git.pkg.tar.gz farm-2026-12-07-198/ripgrep.wasm farm-2026-11-27-91/jq.wasm pkgcache/curl.wasm
  farm-2026-12-14-234/gnu-libiconv.wasm farm-2026-11-27-91-b/tree.wasm`; `cp -r ../kernel ../settings.json ../package-index.json bin/walios/`;
  for git, a bare repository at `bin/bench/repo.git` with a file in each empty folder (the copy to the Mac drops empty folders).
  `kernel/dist/pengd.wasm` must exist (`PENGD=1` builds it with clang.wasm; here it was copied from another worktree, same `pengd.c`).
- Not run: the full check (`t-fork.sh`, `mods.py`, `stop.sh`, `t-start.sh`); nothing outside these new files was changed.

## 4. Fixes (pg-fix, 2026-12-20)

All times on the Mac mini, ms, cold / warm unless said. "Before" is the old code in the same harness, or the table above.

- **File modes** (bf5f3ba): a file made 0644 with a `.sh` name read 0755 on /root, because the bridge guesses 0755 for `*.sh`
  and kept no mode when the mode asked for was 0644. It now keeps the mode whenever it differs from the guess. git status after
  a clone: 5 scripts changed before, 0 after. New `t-modes.sh`: 11 ok in Chromium, Firefox and WebKit.
  Found on the way, not fixed (a walios file): walios's `opfs-worker.js` `moveModes` keeps the destination's old mode record when
  the moved file has none.
- **Unpacking 633 files into /root** (b9727f6, `t-unpack.sh`): 3,641 folder reads (5,872 ms of 7,926) came from the bridge
  dropping its folder listings on every chmod, chown, utime, mkdir and rm. They now stay current.

  | | before | after | walios |
  |---|---|---|---|
  | Chromium unpack | 7,851 / 7,810 | 1,725 / 1,769 | 1,144 / 1,107 |
  | Chromium rm -rf | 945 / 835 | 674 / 660 | 454 / 456 |
  | Firefox unpack | 16,243 (table) | 4,556 / 3,472 | 2,443 (table) |
  | WebKit unpack | 38,233 (table) | 12,993 / 4,567 | 3,191 (table) |

- **First run of a program** (d186bd3, `t-firstrun.sh`, Chromium, fresh profile): a package tar's programs are converted when
  first run, not all of them when the tar is unpacked.

  | | before | after | walios |
  |---|---|---|---|
  | git --version | 5,620 | 828 | 114 |
  | python3 -c pass | 977 | 852 | 141 |
  | rg --version | 308 | 215 | 22 |
  | jq | 83 | 72 | 21 |

  What is left is converting each program for the shared memory (git: 632 ms); it is cached, so a second tab does not pay it.
  Programs converted ahead of time on Dropbox would remove it (needs a build on GitHub Actions; not done).
- **Tab's first command** (941b007): `PenguinTab.patch()` boots Linux at once. First command after the page sat 4 s (`IDLE=4000`):
  134 ms (was 595; walios 70). `patch({ boot: false })` keeps the old way.
- **node** (fb00170, `t-node.sh`, 7 checks): did not run before; now the same output as walios in all three browsers.

  | warm | Chromium | Firefox | WebKit | walios Chromium |
  |---|---|---|---|---|
  | node -e | 45 | 43 | 34 | 32 |
  | node fs | 48 | 47 | 38 | 37 |
  | node script | 50 | 46 | 41 | 38 |
  | stdin pipe | 155 | 149 | 155 | 142 |
  | process.exit(3) | 26 | 21 | 29 | 17 |
  | execSync | 51 | 46 | 39 | 40 |

  Not done: worker_threads (ENOSYS), node's own signal handlers (the default action applies).
  walios in WebKit timed out on node-fs (30 s, "OPFS lazily mounted at /root").

Full check after these fixes (`sh full.sh`, BLOCKS=4095): t-fork 18 ok, mods 15 ok, stop 13 ok, t-start 16 ok, 0 FAIL, in each of
Chromium, Firefox and WebKit.

## Peak memory in an Electron window (2026-12-21 and 22)

An Electron window on the Mac mini, a local model driving the terminal (`t-electron-llm.mjs`), the RSS of every Electron process summed each second; the highest sum:

| session | Penguin (app.mjs, idle-mem round 13) | walios |
|---|---:|---:|
| bench.py run by the model | 801 MB | 535 MB |
| `git clone --depth 1` over https | not measured | 920 MB |

The clone did not run in app.mjs: that page has busybox and Python only, and a git staged by hand there did not find its https helper. Programs from the
package system take another path.
