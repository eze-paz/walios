# WebKitGTK as the desktop's web browser (pg-webkit, 2026-12-21)

**Decision (owner, 2026-12-21): Chromium is out, WebKitGTK goes in.** Alpine's x86-64 Chromium under Blink showed pages in XFCE but
was too slow to use: a click to the first page took 14.2 to 16.9 s (Chromium as host), 17.1 to 26.0 s (Firefox), 18.8 to 26.3 s (WebKit),
and every click after that ran as emulated x86 code. Its launcher, x86-64 root, tests and notes are removed on this branch (9bbfc18); the
history is on `pg-chromium` and `pg-chromium-xfce`. Blink, the x86-64 emulator, stays.

## Plan
1. `jsc` (JavaScriptCore's shell, interpreter only) in Penguin: done on pg-chromium (8 checks ok, a 1,000,000-step loop in 42 ms).
2. WebKitGTK built by walios's farm, as every other desktop program is: branch `farm/webkit`, recipes
   `build/workarounds/aports/community/webkit2gtk-4.1` and `libsoup3`. Static, GTK 3 on X11, JavaScriptCore as an interpreter (CLoop),
   no video/audio, WebGL, sandbox, spell checking. Programs: MiniBrowser, WebKitWebProcess, WebKitNetworkProcess.
3. MiniBrowser in XFCE's menu and panel (`x11-live.mjs`), showing a local page with JavaScript (`browser/pages/`).
4. Pages from the network: glib-networking (TLS, a GIO module: has to be linked in, not loaded) and Penguin's relay.

## State
- 2026-12-21: first farm build asked for (run 50779887106): gtk+3.0, libsoup3, webkit2gtk-4.1 on the bases farm-2026-11-27-91,
  farm-2026-11-28-122, farm-2026-11-30-130. Result: not in yet.

## Known ahead
- WebKit's own libraries are built as archives (`_LIBRARY_TYPE STATIC`), so the three programs link everything.
- The injected bundle (`libwebkit2gtkinjectedbundle.so`) is loaded with `g_module_open` in WebProcess: with static linking it has to be
  called directly. Not done yet.
- JavaScriptCore's garbage collector scans the stack for pointers; values in wasm locals are not in memory. `jsc` passed a GC of 200,000
  objects; if objects go missing in the browser, binaryen's `--spill-pointers` is the fix.

## Result, 2026-12-22: it runs

WebKitGTK 2.54.4 (GTK 3, X11, JavaScriptCore as interpreter, Skia on the CPU), built by walios's farm on branch `farm/webkit`
(package `webkit2gtk-4.1`: `/usr/bin/MiniBrowser`, `/usr/libexec/webkit2gtk-4.1/WebKitWebProcess` and `WebKitNetworkProcess`),
shows a local page and runs its script in Penguin. Pictures: `webkit-x11.png` (Xvfb alone), `webkit-xfce-live.png` (XFCE, in a browser tab).

| run (Mac mini, through the queue) | result |
|---|---|
| `sh browser/t-webkit-x11-run.sh` (Node, Xvfb alone, farm run 267 + ICU's data file) | page shown and script ran 1.6 s after MiniBrowser started (one run) |
| `node -r ./pw-159.cjs t-webkit-live.mjs simple` (headless Chromium, XFCE, `x11-live.mjs` WEBKIT=1) | desktop drawn 3.8 s, first page 2.6 s after the command (one run) |

The emulated Chromium it replaces took 14.2 to 26.3 s from the click to the page.

What it took (each a farm round, recipe `build/workarounds/aports/community/webkit2gtk-4.1/APKBUILD` on `farm/webkit`):
- glib's size types against wasm32-wali's `unsigned long`, walios's `fork()` macro against `SkStream::fork`, libepoxy with EGL headers,
  two upstream slips in builds without libdrm/GBM, at-spi2's `G_LOG_DOMAIN` in its .pc file.
- WebKit's libraries stay SHARED in cmake (the farm archives them); forcing STATIC lost WTF and WebCore from the process programs.
- Six message handlers were declared `void()` by clang (address taken before the argument types were complete); on wasm that is another
  type and wasm-ld bound the call to a trapping stub or to the real function without arguments (an invalid module). Cured in WebKit's
  `messages.py`: the generated receiver completes `Messages::X::Y::Arguments` first. `fix-bitcast.mjs` stays in the recipe as a check
  (it prints the number of `signature_mismatch` stubs: 0).
- `fpcast-emu` on the three programs (`fpcast-all.txt`), as for every GTK program.
- libgpg-error's lock object had the wrong size (its configure reads an ELF object): own recipe `main/libgpg-error`.
- A failed RELEASE_ASSERT is a trap on wasm, not `abort()`: the host then prints the stack; `idx`-style lookup of the function numbers in
  the program's name section names them.
- ICU's data file (`usr/share/icu/78.3/icudt78l.dat`) was in no package; without it the web process stopped at its first text. From farm
  run 268 it is in the webkit2gtk-4.1 package; before that, `ICUDATA=bin/icu-data.tar.gz`.

Open:
- The injected bundle is not loaded ("Dynamic loading not supported"); pages render without it. Web process extensions do not work.
- No page from the network tried (glib-networking is not built: no TLS).
- Only one run of each timing; heavy.html, a second window, closing and starting again: not tried.
- The owner's demo on 8795 still runs the Chromium build.
- The proper homes for two fixes are elsewhere in walios: glib's size types (glib's recipe) and ICU's data (a package of its own).
