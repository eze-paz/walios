# Program start in WebKit (2026-12-17)

All WebKit numbers are from Playwright's WebKit 26.5 on the owner's Windows PC, which was overloaded. **That is not Safari.**
macOS's WebKit could not run: it needs somebody logged in on the Mac's screen. Chromium and Firefox numbers are from the Mac mini.

## Why is it slow?

Because WebKit runs Python in its interpreter at first. Linux, instances and system calls are not the problem.

First `python3 -c pass` in a page, one traced run, 2,467 ms:

| part | ms |
|---|---:|
| Python's own wasm, cold, together with growing its memory | 1,952 |
| compiling the program | 403 |
| making the instance | 64 |
| Linux (330 system calls) | 31 |
| reading the program file | 16 |

1. **Interpreter.** A loop of 1,000,000 rounds in Python took 790 ms normally, 1,890 ms without WebKit's best compiler (OMG) and
   25,200 ms with the interpreter alone (`JSC_useOMGJIT=0`, `JSC_useBBQJIT=0`). Python needs two starts until its start-up code is compiled.
   The compiled code belongs to the module, which all our workers share, so later starts are fast in every worker.
2. **Growing the shared memory.** One `memory.grow` of a 4 GB shared memory takes about 40 ms in this WebKit, even by one page. With a maximum
   of 2 GB it is about 27 ms, with 64 MB under 1 ms; `grow(0)` is free. Chromium and Firefox: under 1 ms. Python's start asks for memory 65 times,
   a start that ends with an error 107 times. This may be special to WebKit on Windows; measure it on a Mac.

Not the cause: functions too large for the best compiler (Python's main loop, 155,519 bytes after conversion, still gets more than twice as fast
with it), time spent in the converter's checks (with the interpreter alone a start took 1,060 ms or more shared, 1,270 ms or more separate),
the library's source files being read and hashed at each import (153 reads, 4 ms).

## What changed

- **A program can run ahead of time while Linux boots** (`warm-worker.js`, `startWarm` in `fast.js`). `bootMachine({ warm: { path, runs, env, cwd, files } })`
  compiles the program, gives the module to every worker, and runs it a few times in a worker of its own with about 40 imitated system calls.
  Linux never sees these runs, and their memory is given back. It is off unless the page asks for it. `WARM='[["python3","-c","pass"]]'` in `run-chrome.mjs`.
  Shared memory version only. It costs about 2.5 s of one processor core in WebKit, and copies the library files given to it (about 12 MB).
- The shared memory grows in steps of 64 MB, the first 128 MB while Linux boots (`pool.js`, `swap-worker.js`, `[other]` commit).

RESULTS_HERE

## Tools

- `TRACE=1 node patch-host.mjs`, a run with `TRACE=t.json`, then `node trace-py.mjs t.json 100`: for each program start over 100 ms, the time in
  file reading, compiling, instance, Linux, growing memory and its own code.
- `BOOTLOG=1 node patch-host.mjs` and `VERBOSE=1`: when each step of booting is done.
- `page.mjs file.js`: measures one browser feature in an empty page.
- `t-pystart.sh`: Python starts.
