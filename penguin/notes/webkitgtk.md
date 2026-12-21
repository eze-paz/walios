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
