# WPE spike: a real browser engine native to walios

Goal: Playwright inside walios on every device, with no VM. Step 1 is JavaScriptCore (WebKit's
JS engine) built for walios with its portable C++ interpreter (CLoop, `-DENABLE_JIT=OFF`), so
nothing generates machine code at run time. Then WebCore/WPE on top (headless WPEPlatform, Skia
CPU raster), and Playwright's WebKit protocol.

- `build-jsc.sh`: WPE WebKit 2.54.3, PORT=JSCOnly, static, ILP32 walios toolchain
  (`farm/ci/toolchain.sh`), ICU 78.3 from the farm + the real ICU data (`#embed`, see the
  workflow: the farm's `libicudata.a` is a stub).
- `patches/`: what wasm32-on-Linux needs that WebKit does not know yet (double-conversion's
  arch list, RawHex and Options' `size_t` like Haiku, crash sites printed on wasm).
- `.github/workflows/wpe-spike.yml`: builds on push of `wpe/**`, runs `jsc` on the runner through
  `host/host.js`, publishes `wpe-spike-<n>` (jsc.wasm, logs).
