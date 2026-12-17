# sh t-net-all.sh <folder for the logs> [chromium firefox webkit]: every network test, one run per browser (three in WebKit, which is slower)
out=${1:?folder}; shift; export NET=${NET-1} BLOCKS=${BLOCKS-4095} PKGS=walios-extras ONLY='site-packages/[^/]*$' TMO=110 OUT=9000
for b in ${*:-chromium firefox webkit}; do
  pw=./pw-browsers.cjs; [ $b = chromium ] && pw=./pw-159.cjs; export BROWSER=$b
  if [ $b = webkit ]; then
    # without the 100 programs at once, which freeze WebKit on the PC with no network too; t-net.py has 100 connections in one program
    node -r $pw run-chrome.mjs linux "$(sed '/seq 1 100/d' t-net.sh)" 4 >"$out/$b.txt" 2>&1
    node -r $pw run-chrome.mjs linux "python3 t-net.py" 4 >>"$out/$b.txt" 2>&1
    NETPAGE=t-net-page.js node -r $pw run-chrome.mjs linux "$(cat t-net-in.sh)" 4 >>"$out/$b.txt" 2>&1
  else NETPAGE=t-net-page.js node -r $pw run-chrome.mjs linux "$(cat t-net.sh); python3 /root/t-net.py; $(cat t-net-in.sh)" 4 >"$out/$b.txt" 2>&1; fi
  echo "$b: $(grep -c '^\(\[console\] \[out\] \)\?ok ' "$out/$b.txt") ok, $(grep -c 'FAIL' "$out/$b.txt") failed"
done
