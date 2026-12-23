#!/bin/bash
# remote.sh "<modes>" [name]: copy this checkout to the Mac (ssh macmini) and run mm.mjs there, detached (a dropped connection does not end it).
# W=<folder> PORT=<port>: a second copy next to the first. BROWSER DETAIL SETTLE LOAD QUERY PROF go to mm.mjs. Prints the output when done.
cd "$(dirname "$0")/../../.."; W=${W:-w}; PORT=${PORT:-8797}; N=${2:-run}; SSH=/c/Windows/System32/OpenSSH/ssh.exe
tar czf - kernel demos build/workarounds/pkg/xfce4-panel/root package-index.json settings.json tests/bench/mem-min | $SSH macmini "mkdir -p ~/memmin/$W && cd ~/memmin/$W && rm -rf kernel demos && tar xzf - 2>/dev/null"
$SSH macmini "cat > ~/memmin/go-$W.sh; nohup bash ~/memmin/go-$W.sh > ~/memmin/$N.out 2>&1 < /dev/null &" <<S
cd ~/memmin/$W; python3 demos/coi.py $PORT >/dev/null 2>&1 & SRV=\$!; sleep 1; cd ~/memmin
export LONG=$LONG BROWSER=${BROWSER:-chromium} DETAIL=$DETAIL SETTLE=${SETTLE:-20} LOAD=${LOAD:-25} QUERY='$QUERY' PORT=$PORT PROF=$PROF FRESH=$FRESH LOG=$LOG SNAP=$SNAP INFRA=$INFRA GC=$GC QUICK=$QUICK EXP='$EXP'
for m in $1; do ~/node-v22.14.0-darwin-arm64/bin/node $W/tests/bench/mem-min/mm.mjs \$m $N-\$m & M=\$!; ( sleep 230; kill \$M 2>/dev/null ) & wait \$M; kill %3 2>/dev/null; done; kill \$SRV; echo ALLDONE
S
for i in $(seq 1 110); do sleep 5; o=$($SSH -o ConnectTimeout=8 macmini "cat ~/memmin/$N.out" 2>/dev/null); case "$o" in *ALLDONE*) echo "$o" | grep -v "ALLDONE\|Terminated"; exit;; esac; done; echo "$o"; echo "[no end after 550 s]"
