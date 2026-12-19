run 50504776425 on 12fe551, 2026-12-19T15:34:24Z

## build-desktop.sh: xfconf exo xfwm4 xfce4-panel xfdesktop thunar xfce4-settings mousepad ristretto xfce4-taskmanager (overlays up to farm-2026-12-05-190)
aports e5c4a36f 2026-12-19
closure: 0 packages (0 besides PKGS) [7 s]

found nowhere (up to farm-2026-12-05-190): none
overlay: 4.0K	/home/runner/work/_temp/w/overlay
libraries [26 s]:
  libffi.so FAILED: wasm-ld: error: /tmp/tmp.Q3ZZFTwjJi/libffi.a(prep_cif.o): relocation R_WASM_MEMORY_ADDR_LEB cannot be used against symbol `ffi_type_sint32`; recompile with -fPIC wasm-ld: error: /tmp/tmp.Q3ZZFTwjJi/libffi.a(prep_cif.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `ffi_type_float`; recompile with -fPIC wasm-ld: error: /tmp/tmp.Q3ZZFTwjJi/libffi.a(types.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `.L.str`; recompile with -fPIC 
  libc++.so FAILED: wasm-ld: error: /tmp/tmp.EL9exoKnls/libc++.a(any.cpp.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `.L.str`; recompile with -fPIC wasm-ld: error: /tmp/tmp.EL9exoKnls/libc++.a(any.cpp.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `.L.str`; recompile with -fPIC wasm-ld: error: /tmp/tmp.EL9exoKnls/libc++.a(call_once.cpp.o): relocation R_WASM_MEMORY_ADDR_SLEB cannot be used against symbol `std::__1::mut`; recompile with -fPIC 
node:fs:560
  return binding.open(
                 ^

Error: ENOENT: no such file or directory, open '/home/runner/work/_temp/w/so/*.so'
    at Object.openSync (node:fs:560:18)
    at Object.readFileSync (node:fs:444:35)
    at mod (file:///home/runner/work/walios/walios/penguin/shlibs/ld-tool.mjs:21:46)
    at file:///home/runner/work/walios/walios/penguin/shlibs/ld-tool.mjs:25:68
    at ModuleJob.run (node:internal/modules/esm/module_job:343:25)
    at async onImport.tracePromise.__proto__ (node:internal/modules/esm/loader:681:26)
    at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:117:5) {
  errno: -2,
  code: 'ENOENT',
  syscall: 'open',
  path: '/home/runner/work/_temp/w/so/*.so'
}

Node.js v22.23.5
needed lists:
node:fs:560
  return binding.open(
                 ^

Error: ENOENT: no such file or directory, open '/home/runner/work/_temp/w/so/*.so'
    at Object.openSync (node:fs:560:18)
    at Object.readFileSync (node:fs:444:35)
    at mod (file:///home/runner/work/walios/walios/penguin/shlibs/ld-tool.mjs:21:46)
    at file:///home/runner/work/walios/walios/penguin/shlibs/ld-tool.mjs:45:48
    at ModuleJob.run (node:internal/modules/esm/module_job:343:25)
    at async onImport.tracePromise.__proto__ (node:internal/modules/esm/loader:681:26)
    at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:117:5) {
  errno: -2,
  code: 'ENOENT',
  syscall: 'open',
  path: '/home/runner/work/_temp/w/so/*.so'
}

Node.js v22.23.5
fpcast-emu of the libraries [26 s]
  fpcast FAILED: /home/runner/work/_temp/w/so/*.so
libraries done: 0, 0 bytes [26 s]
second links: 0 made, 0 failed
xfconf: no package
exo: no package
xfwm4: no package
xfce4-panel: no package
xfdesktop: no package
thunar: no package
xfce4-settings: no package
mousepad: no package
ristretto: no package
xfce4-taskmanager: no package
walios-shlibs.tar.gz: 125 bytes, 0 unpacked [27 s]
build-desktop.sh failed: 1
total 16
drwxr-xr-x 2 runner runner 4096 Dec 19 15:34 .
drwxr-xr-x 6 runner runner 4096 Dec 19 15:33 ..
-rw-r--r-- 1 runner runner    0 Dec 19 15:34 link.log
-rw-r--r-- 1 runner runner    4 Dec 19 15:34 sizes.json
-rw-r--r-- 1 runner runner  125 Dec 19 15:34 walios-shlibs.tar.gz
