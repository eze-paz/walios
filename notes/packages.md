# Packages and system calls (penguin-packages, 2026-12-17)

**53 of the 60 packages tried work.** The same 53 in Node and Chromium with separate and with shared memory, and in Firefox with shared memory.
With the adapter from before this work it was 44 of 60 (Chromium, separate memory, same jobs).

Each job starts the program, does one real thing and compares the output: `node t-pkg.mjs [names]` (`BLOCKS=4095`, `BROWSER=`). Nothing is said here about packages that were not tried;
walios's index has 1,454. Many walios packages hold only one program of the original package (binutils is only addr2line); the table says so.

WebKit: not finished, stopped because it held up the shared PC. Of 60: 21 right, 3 wrong (tar, socat, lighttpd, as elsewhere), 16 without a result because their two starts of Linux ran out of time, 20 not run.

| package | kind | result | remark |
|---|---|---|---|
| bash | shell | works |  |
| dash | shell | works after a fix |  |
| zsh | shell | works |  |
| coreutils | core tools | works after a fix |  |
| sed | core tool | works |  |
| tar | archiver | fails | compressing (`-z`) crashes: child process made with walios's fork macro. Same on walios |
| gawk | core tool | works |  |
| findutils | core tool | works |  |
| diffutils | core tool (only cmp) | works |  |
| patch | core tool | works |  |
| cpio | archiver | works |  |
| file | core tool | works |  |
| less | pager | works |  |
| procps-ng | process tool (only hugetop) | works | starts and reports that huge pages are missing |
| make | build tool, child processes | works after a fix |  |
| samurai | build tool, child processes | works |  |
| clang | C compiler and linker (WASI) | works after a fix |  |
| binutils | binary tool (only addr2line) | works | starts; does not know the wasm format |
| nasm | assembler | works |  |
| cmake | build tool, child processes | works after a fix |  |
| ccache | build tool | works after a fix |  |
| m4 | build tool | works |  |
| bison | build tool, child process | works |  |
| flex | build tool, child process | fails | output file is empty, then it hangs: fork macro. Same on walios (empty file) |
| perl | language | works | Data::Dumper only in its Perl version; its C version crashes, on walios too |
| lua5.4 | language | works |  |
| tcl | language | works |  |
| quickjs-ng | JavaScript engine | works | without `os.Worker`, which hangs, on walios too |
| qjs | JavaScript engine (WASI) | works after a fix |  |
| bc | calculator | works |  |
| git | version control, child processes | works |  |
| curl | network, https library | works |  |
| darkhttpd | server | works | started with `&`; `--daemon` uses the fork macro |
| wget | network | works |  |
| openssh | network, child processes | works |  |
| dropbear | server | works |  |
| rsync | network, child processes | works |  |
| socat | network, child processes | fails | `fork` fails: fork macro (by the error; not compared with walios, `apk` there did not find it) |
| lighttpd | server | fails | cannot load its plugins ("Dynamic loading not supported"). Same on walios (no connection) |
| iperf3 | network, threads | works after a fix |  |
| httpget | Go program (asks one fixed internet address) | works after a fix | only as far as the name lookup: no internet inside |
| sqlite | database | works |  |
| valkey | database client (only valkey-benchmark), threads | works | no server in the package: it starts and reports no connection |
| memcached | server, threads | works |  |
| lmdb | database (only mdb_copy) | works | starts and reports a missing database |
| uwsgi | server, child processes | fails | with `--master --processes 2` no answer. walios gives an error too |
| jq | data tool | works |  |
| ripgrep | search, Rust threads | works |  |
| fd | search, Rust threads | fails | searching works; `-x` (run a program) says "Function not implemented" inside Rust's library. Same on walios |
| gzip | compression | works |  |
| bzip2 | compression | works |  |
| xz | compression, threads | works |  |
| zstd | compression, threads | works |  |
| pigz | compression, threads | works |  |
| zip | archiver | works |  |
| nano | editor | works |  |
| tmux | terminal server, child processes | fails | server crashes: fork macro. Same on walios |
| x265 | video encoder, threads | works |  |
| lame | audio encoder | works |  |
| libwebp | image encoder | works |  |

## Why the 7 fail
- **tar, flex, tmux, socat** (also darkhttpd `--daemon`): walios's `fork()` is a macro that runs the child inside the parent until it starts another program. These children go on without
  starting one. The adapter cannot repair that. walios already builds bash, git, openssh and others with a real fork (`build/workarounds/asyncify-fork.txt`); these would have to be added there and rebuilt.
  uwsgi with a master process probably belongs here too; not traced.
- **lighttpd**: plugins need dynamic loading, which the package was built without. **fd -x**: Rust's library was built without starting programs.
- 5 of the 7 fail in the same way on walios itself (run there in Chromium), uwsgi fails there with an error, socat could not be compared.

## What was fixed, by how much it helped
- Most programs started without any environment variables (`__get_init_envfile`): ccache, cmake and others.
- "Ignore this signal" is -2 in walios's libc and 1 in Linux, and a real handler can have number 1.
- A signal that came while a child branch ran made its calls through the child: cmake hung.
- Go takes all memory behind its data for itself and overwrote the adapter's page: httpget.
- WASI programs: qjs, clang. Cancelled threads (a waiting call ends with EINTR): iperf3.
- Shared memory: two threads growing at once got the same pages (xz, zstd, x265); converted programs lost the mark for the size of a `long` (wrong timers: wget "timed out", Python's timers never fired).
- Struct layouts for programs with a 64-bit `long` and for Go: siginfo, socket messages, rusage, timers, limits, timex, sysinfo, statfs.

## System calls compared
461 programs import 335 different functions; 332 have an answer (`t-sys-imports.mjs`).
- No answer: `walijit.reserve`, `walijit.compile` (blink's own code generator), `wasi.thread-spawn` (one Rust test program).
- Passed on, but this kernel is built without them: inotify (21 programs), System V semaphores (7 to 8) and messages (5 to 6), acct, init/delete_module, fanotify, file handles, swapon/off, process_vm_*, quotactl.
  inotify and System V need kernel options. `memfd_create` and System V shared memory are done in the adapter; `membarrier` says it offers nothing.
- Do not exist on this kind of machine: set_thread_area, arch_prctl, ioperm, iopl, remap_file_pages.

`t-sys.c` / `t-sys.sh` (both sizes of `long`; siginfo, waitid, thread masks, ppoll, epoll, signalfd, timerfd, sendmsg with descriptors, locks, files, shared mappings, info): no failure in Node, separate and shared. inotify, semaphores and messages are reported as missing there.

walios's own C tests (`t-sys-c.sh`): 39 of 57 separate, 38 of 57 shared. The rest:
- The test expects walios's behaviour, Linux differs: exit code 128 + signal (07, 22), ".wasm" in a name (09), a file of root after giving up root (19), a script without `#!` (25), block size 4096 (abiprobe),
  Ctrl+C before the read starts (15; by reading the test, not tried on another Linux), process group 0 and another CPU than 0 (sysprobe).
- Timing: bytes waiting right after a write to a terminal (24). Cosmetic: the name of a memfd in /proc (sysprobe).

## Limits
- Shared file mappings are copies that are brought up to date at system calls: two processes that meet only through memory do not see each other, and changes are lost if a program is killed first.
- `madvise` does nothing, so MADV_DONTNEED does not give zeros. `timer_create` fails inside walios's libc. `pthread_cancel` only ends a waiting call; walios's libc does not end the thread.
- Go programs get about 1 MB for everything the adapter needs (mmap included).
- Not built by walios, so not tried: vim, ruby, php, node, ffmpeg, imagemagick, GNU grep, nginx, redis. walios's farm tests need its own toolchain and page, so they cannot run here.

## Full check
`BLOCKS=4095`; `t-fork.sh` also with separate memory.

| | t-fork | mods | stop | t-start | t-fork, separate |
|---|---:|---:|---:|---:|---:|
| Chromium | 18 ok | 15 ok | 12 ok | 16 ok | 18 ok |
| Firefox | 18 ok | 15 ok | 12 ok | 16 ok | 18 ok |
| WebKit (PC) | 18 ok | 15 ok | 12 ok | **hangs in the last check** | 18 ok |

`t-stop.sh` was changed: a script's `&` programs ignore Ctrl+C, so the test now asks for the default action. It passed before only because of the SIG_IGN fault.

**WebKit hang, for penguin-webkit:** `t-start.sh`, last check `many` (1,500 rounds of `(true); /bin/true`). Shared memory, this PC, 2 of 2 runs: ended by the queue after 240 s. In the run that was watched, the checks
before it took about 4 s, then nothing for 3 min 45 s. Not known: whether it slows down or stops, at which round, and whether it happens without this branch (penguin-access reports 16 ok on its branch).
