# sh t-net-all.sh <folder for the logs> [chromium firefox webkit]: every network test in each browser, one after the other
out=${1:?folder}; shift; export NET=1 BLOCKS=${BLOCKS-4095}
for b in ${*:-chromium firefox webkit}; do
  pw=./pw-browsers.cjs; [ $b = chromium ] && pw=./pw-159.cjs; export BROWSER=$b
  node -r $pw run-chrome.mjs linux "$(cat t-net.sh)" 4 >"$out/$b-sh.txt" 2>&1
  PKGS=walios-extras ONLY='site-packages/[^/]*$' node -r $pw run-chrome.mjs linux "python3 t-net.py" 4 >"$out/$b-py.txt" 2>&1
  NETPAGE=t-net-page.js node -r $pw run-chrome.mjs linux "$(cat t-net-in.sh)" 4 >"$out/$b-page.txt" 2>&1
  for k in sh py page; do echo "$b $k: $(grep -c '^\(\[console\] \[out\] \)\?ok ' "$out/$b-$k.txt") ok, $(grep -c 'FAIL' "$out/$b-$k.txt") failed, $(grep -c __DONE__ "$out/$b-$k.txt") ended"; done
done
