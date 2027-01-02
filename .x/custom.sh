# Chromium's launch in the desktop demo, headless: 144 and the variants in turns
grep -m1 'model name' /proc/cpuinfo | sed 's/^/out /'
mkdir -p dlc; bash build/farm/cdn/get.sh blink-wali-144 blink.wasm o/144.wasm
npm i --no-save playwright@1.63.0 >/dev/null 2>&1; npx playwright install --with-deps chromium >/dev/null 2>&1
curl -fsSL --retry 5 -o dlc/chromium.tar.gz "$(node build/farm/cdn/package-index.mjs --url chromium.tar.gz)"; ls -l dlc o | sed 's/^/# /'
timeout 2200 node .x/chromium.mjs
