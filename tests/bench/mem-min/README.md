# mem-min: how much memory a walios tab takes

`bash remote.sh "idle desk chromium" <name>` runs `mm.mjs` on the Mac mini: the footprint of every browser process
(Chromium, headless), 20 s after the last step. `DETAIL=1` says where it is, `FRESH=1` starts with nothing unpacked.
A desktop run counts only with `"drawn":true`.

Whole browser, MB (peak):

| Round | Idle terminal | XFCE desktop, first visit | XFCE desktop, again | Desktop + Chromium |
|---|---|---|---|---|
| main 1001a2c | 299 (460) | | 2,189 (2,217) | 4,057 (4,325) |
| 1: bundles unpacked straight to disk, for boot bundles too | | 1,175 (1,183) | 1,154 (1,189) | 2,941 and 3,027 (3,508 and 3,464) |

Firefox desktop, round 1: 2,119. WebKit's desktop does not start (on main neither): "start OOM" at 21 wasm memories.
