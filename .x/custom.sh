# Chromium's launch in the desktop demo, headless: 144 and the variants in turns
grep -m1 'model name' /proc/cpuinfo | sed 's/^/out /'
mkdir -p dlc; bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm
npm i --no-save playwright@1.63.0 >/dev/null 2>&1; npx playwright install --with-deps chromium >/dev/null 2>&1
curl -fsSL --retry 5 -o dlc/chromium.tar.gz "$(node build/farm/cdn/package-index.mjs --url chromium.tar.gz)"; ls -l dlc o | sed 's/^/# /'
sudo mkdir -p /tmp/cores; sudo cp .x/core.sh /usr/local/bin/core.sh; sudo chmod 755 /usr/local/bin/core.sh; sudo chmod 777 /tmp/cores
sudo sysctl -w kernel.core_pattern='|/usr/local/bin/core.sh %P %s %e %I' kernel.core_pipe_limit=4 >/dev/null; ulimit -c unlimited
export DEBUG=pw:browser
timeout 2280 node .x/chromium.mjs 2> out/browser.log
grep -aE "FATAL|ERROR:|Received signal|out of memory|OOM|Check failed|#[0-9]+ 0x|V8 " out/browser.log | grep -avE "dbus|gpu_init|vaapi|viz_main" | sort | uniq -c | sort -rn | cut -c1-300 | head -60 | sed 's/^/# log /'
sudo dmesg | grep -iE "trap|segfault|oom|killed|general protection" | tail -40 | sed 's/^/# dmesg /'
which gdb >/dev/null || sudo apt-get install -y gdb >/dev/null 2>&1
H=$(find ~/.cache/ms-playwright -type f -name 'chrome-headless-shell' | head -1)
for f in /tmp/cores/*.txt; do [ -f "$f" ] || continue; sed 's/^/# core /' $f; timeout 120 gdb -batch -ex 'p $_siginfo._sifields._sigfault' -ex 'info registers' -ex 'x/12i $pc-20' -ex 'bt 25' "$H" ${f%.txt}.core 2>&1 | grep -vE "^warning|New LWP|Cannot access" | tail -65 | cut -c1-220 | sed 's/^/# gdb /'; grep -iE "chrome|wasm|v8" ${f%.txt}.maps | head -8 | sed 's/^/# map /'; done
