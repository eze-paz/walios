# walios suites: Penguin and walios run 50562374997 on 595e6b16

## Farm e2e (tests/farm/run.mjs, every package)

| engine | works / catalog | built | ran | outcomes |
|---|---|---|---|---|
| walios | 14 / 1670 | 1364 | 14 | pass 14 |
| penguin | 0 / 1670 | 1364 | 14 | differs 9, fail 5 |

### Pass in walios, not in Penguin: 14

- `bash` (exe) penguin differs:   [node host: GNU bash, version 5.3.9(1)-release (wasm32-unknown-linux-musl)]
- `e2fsprogs` (exe) penguin differs:   [node host: Usage: e2fsprogs [-RVf] [-+=aAcCdDeijPsStTuFx] [-p project] [-v version]]
- `jq` (exe) penguin differs:   [node host: jq-1.8.2]
- `libidn` (exe) penguin differs:   [node host: idn (GNU Libidn) 1.44]
- `lua-cjson` (mod) penguin fail: 
- `lua-posix` (mod) penguin fail: 
- `mt-st` (exe) penguin differs:   [node host: mt-st v. 1.7]
- `perl-json` (mod) penguin fail: 
- `py3-six` (mod) penguin fail: [host] fatal: Linux did not start: worker failed

- `py3-yaml` (mod) penguin fail: [host] fatal: Linux did not start: worker failed

- `tree` (exe) penguin differs:   [node host: tree v2.3.2 © 1996 - 2026 by Steve Baker, Thomas Moore, Francesc Rocher,]
- `xz` (exe) penguin differs:   [node host: xz (XZ Utils) 5.8.4]
- `yash` (exe) penguin differs:   [node host: Yet another shell, version 2.61]
- `zstd` (exe) penguin differs:   [node host: *** Zstandard CLI (32-bit) v1.6.0, by Yann Collet ***]

### Pass in Penguin, not in walios: 0


### Fail in both: 0



## pjdfstest (tests/farm/pjdfstest.mjs)

| engine / place | ok | not ok | files | did not finish |
|---|---|---|---|---|
| penguin-opfs (coi/opfs) | 0 | 0 | 13 | 13 |
| penguin-ram (coi/ram) | 0 | 0 | 13 | 13 |
| walios-opfs (coi/opfs) | 327 | 0 | 13 | 0 |
| walios-ram (coi/ram) | 327 | 0 | 13 | 0 |

Failures Linux does not have, per run: the `pjd-*.txt` files beside this report.

