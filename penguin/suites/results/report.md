# walios suites: Penguin and walios run 50563159892 on d0880b40

## Farm e2e (tests/farm/run.mjs, every package)

| engine | works / catalog | built | ran | outcomes |
|---|---|---|---|---|
| walios | 14 / 1670 | 1364 | 14 | pass 14 |
| penguin | 11 / 1670 | 1364 | 14 | pass 11, differs 1, fail 2 |

### Pass in walios, not in Penguin: 3

- `e2fsprogs` (exe) penguin differs: BusyBox v1.36.1 (2026-12-14 00:43:06 UTC) multi-call binary. Usage: chattr [-R] [-v VERSION] [-p PROJID] [-+=AacDdijsStTu] FILE... Change ext2 file attributes -R Recurse -v NUM Set version/generation   [node host: Usage:
- `py3-six` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre
- `py3-yaml` (mod) penguin fail: Python path configuration:
  PYTHONHOME = '/py'
  PYTHONPATH = '/py/Lib:/ext:/site-packages'
  program name = 'python3'
  isolated = 0
  environment = 1
  user site = 1
  safe_path = 0
  import site = 1
  is in build tre

### Pass in Penguin, not in walios: 0


### Fail in both: 0



## pjdfstest (tests/farm/pjdfstest.mjs)

| engine / place | ok | not ok | files | did not finish |
|---|---|---|---|---|
| penguin-opfs (coi/opfs) | 326 | 1 | 13 | 0 |
| penguin-ram (coi/ram) | 326 | 1 | 13 | 0 |
| walios-opfs (coi/opfs) | 327 | 0 | 13 | 0 |
| walios-ram (coi/ram) | 327 | 0 | 13 | 0 |

Failures Linux does not have, per run: the `pjd-*.txt` files beside this report.

