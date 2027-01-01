# What runs

| | status |
|---|---|
| **Alpine packages** | A build farm on GitHub Actions cross-compiles Alpine's aports catalog. The package index has 1,454 packages, and **1,287 of them have a file to install**; the other 167 built with nothing to run on their own (mostly libraries). Highlights: bash, coreutils, util-linux, sqlite, Lua 5.4, Tcl/Tk, lighttpd, git, OpenSSH, tesseract, poppler, qpdf, mupdf, glib/pango/harfbuzz. `apk add <name>` installs one, and the **＋ packages** panel lists them. |
| **Python** | CPython 3.14 with numpy, pandas, matplotlib, lxml, Pillow and python-docx. C extensions load as wasm side modules through `dlopen`. `pip install` works for pure-Python wheels. |
| **node** | node v22: node's own `lib/*.js` runs on the browser's V8 over Walios syscalls, with crypto, zlib and TLS compiled to wasm. **2,324 of node v22's 3,856 `test/parallel` tests pass.** `npm-lite` installs packages from the npm registry. |
| **C/C++** | clang 22 and wasm-ld in the tab (one 75 MB module). `./configure && make` works for autotools packages, and `build-pkg <aport>` builds an Alpine APKBUILD in the tab. |
| **Go** | A `GOOS=linux GOARCH=wasm` port that targets WALI (`build/compiler/go/`): goroutines, files, DNS/TCP and Go's own TLS. rclone and other Go programs are in the package index. |
| **X11** | Xvfb, jwm/twm, xterm, xeyes, Tk and a GTK 3 demo are in the index. The [desktop demo](https://eze-paz.github.io/walios/demos/desktop.html) runs XFCE in the tab; on the shell page, `xshot` writes the display to a PNG. |
| **Rust** | `rustc hello.rs && ./hello` works in the tab, with the Rust standard library (`rustc` is a 126 MB module). There is no cargo yet, and `rustc --test` fails because the test crate is not included. |

## A session on the public page

```
walios:/root$ uname -sm
Linux wasm32
walios:/root$ python3 -c "import numpy as np; print(np.__version__, np.arange(10).sum())"
2.5.5 45
walios:/root$ node -e "console.log(process.version, require('crypto').createHash('sha256').update('x').digest('hex').slice(0,8))"
v22.23.2 2d711642
walios:/root$ apk add bash && bash -c 'echo $BASH_VERSION'
5.3.9(1)-release
walios:/root$ printf '#include <stdio.h>\nint main(){puts("hello from wasm clang");}' > h.c && cc h.c -o h && ./h
hello from wasm clang
```

One cold run on the public page in headless Chromium on a busy laptop, so treat these as
rough (`tests/checks/site-smoke.mjs --url`):
prompt in **5.1 s** including the one-time isolation reload, python3 + numpy import 11.4 s,
node 5.5 s, `apk add bash` 4.0 s, first `cc` compile and run 15.3 s. Most of that is the
first download. After it, each command starts in tens of milliseconds.

## Known limits

- **`fork`.** It depends on how the program was built:
  - bash, perl and other packages built with Walios's real `fork` behave as on Linux.
  - In C programs you compile in the tab, `fork` works like `vfork`: the child shares the parent's memory until it calls
    `exec` or `_exit`. Starting another program is fine (`fork` + `exec`, `system`, `popen`). **A child that keeps
    running changes the parent's variables, without an error.**
  - In Python, `os.fork()` fails with "Function not implemented". `subprocess` and `multiprocessing` work.
- **Autotools.** Builds need release tarballs with a pre-generated `configure`.
- **Browsers.** Chrome and Edge, on desktop and Android, are what this is developed
  against. CI also runs the terminal in Firefox and in WebKit, Safari's engine
  (`.github/workflows/browsers.yml`): the shell, Python with numpy, node, `apk`, ssh and `cc`
  pass in Firefox and as an iPhone, and the XFCE desktop passes in Firefox. On a Mac's own WebKit (macOS 27.2) `cc`, the XFCE desktop and
  its Chromium work too (tried by hand, 2026-12-25). Not tested on a real iPhone.
