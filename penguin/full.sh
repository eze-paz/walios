# sh full.sh [extra]: the full check of CLAUDE.md for the shared memory; counts of ok and FAIL per run
run() { n=$1; shift; "$@" > full-$n.log 2>&1; echo "$n: $(grep -c '^ok ' full-$n.log) ok, $(grep -c '^FAIL' full-$n.log) FAIL, $(grep -c __DONE__ full-$n.log) done $(grep '^\[pool' full-$n.log | grep -o 'outs=[0-9]*\|peak=[0-9]*\|touched=[0-9]*\|blocks=[0-9]*' | tr '\n' ' ')"; }
export BLOCKS=4095 MODS="PKGS=walios-extras,walios-numpy"; ONLY_='site-packages/(numpy|_shims|[^/]*$)'
for b in ${B:-chromium firefox webkit}; do export BROWSER=$b; w() { [ $b = webkit ] && wait; }   # WebKit runs on the PC: one at a time
  run $b-fork node -r ./pw-159.cjs run-chrome.mjs linux "$(cat t-fork.sh)" 4 & w
  run $b-mods env $MODS "ONLY=$ONLY_" node -r ./pw-159.cjs run-chrome.mjs linux "python3 mods.py" 4 & w
  run $b-stop env $MODS "ONLY=$ONLY_" NP=1 TMO=110 node -r ./pw-159.cjs run-chrome.mjs linux "NP=1 sh stop.sh" 4 & w
  run $b-start node -r ./pw-159.cjs run-chrome.mjs linux "$(cat t-start.sh)" 4 & w
  [ -n "$1" ] && { run $b-limit env PKGS=walios-extras node -r ./pw-159.cjs run-chrome.mjs linux "$(cat t-limit.sh)" 4 & w; run $b-crowd env BLOCKS=160 node -r ./pw-159.cjs run-chrome.mjs linux "N=12 MB=40; $(cat t-crowd.sh)" 4 & w; run $b-busy env BLOCKS=160 node -r ./pw-159.cjs run-chrome.mjs linux "$(cat t-busy.sh)" 4 & w; run $b-idle node -r ./pw-159.cjs run-chrome.mjs linux "$(cat t-idle.sh)" 4 & }
  wait; done
