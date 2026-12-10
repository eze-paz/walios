# walios vs Windows PowerShell: same eight tasks

`t*.sh` run in walios (sandpie: `BROWSER_EXE=<a Chromium with JSPI> node tests/walios/rig-run.mjs t1-echo.sh ...`),
`t*.ps1` in a fresh `powershell.exe` each, as sandpie's desktop shell tool starts it (`node ps-bench.mjs`).
Each number is one whole tool call, start-up included. Playwright's own Chromium 131 has no JSPI, so
without `BROWSER_EXE` the walios side runs on the worker engine only, not what users get.
