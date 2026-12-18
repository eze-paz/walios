# sh t-net-all.sh <folder for the logs> [chromium firefox webkit]: every network test, one run per browser
out=${1:?folder}; shift; export NET=${NET-1} BLOCKS=${BLOCKS-4095} PKGS=walios-extras ONLY='site-packages/[^/]*$' TMO=110 OUT=9000
for b in ${*:-chromium firefox webkit}; do
  BROWSER=$b NETPAGE=t-net-page.js node -r ./pw-159.cjs run-chrome.mjs linux "$(cat t-net.sh); python3 /root/t-net.py; $(cat t-net-in.sh)" 4 >"$out/$b.txt" 2>&1
  echo "$b: $(grep -c '^\(\[console\] \[out\] \)\?ok ' "$out/$b.txt") ok, $(grep -c 'FAIL' "$out/$b.txt") failed"
done
