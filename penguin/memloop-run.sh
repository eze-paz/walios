# sh memloop-run.sh <label> [reps] [tests] [browsers]: the memory and speed checks of notes/memloop.md, browsers taking turns, one log per run
# in $LOGS (default ./memloop-logs). tests: any of idle bench git desk keylat (default all). Then: node memloop-sum.mjs <label>
label=$1; reps=${2:-3}; tests=${3:-idle bench git desk keylat}; browsers=${4:-chromium firefox webkit}; L=${LOGS:-memloop-logs}; mkdir -p $L
export MACNAME=${MACNAME:-walios-pg-memloop-penguin} TIMING=1
for r in $(seq 1 $reps); do for b in $browsers; do for t in $tests; do f=$L/$label-$t-$b-$r.log; for try in 1 2 3; do
  case $t in
    idle) BROWSER=$b IDLE=30 node -r ./pw-159.cjs t-idlemem.mjs ;;
    bench) BROWSER=$b ENGINES=penguin CMDFILE=memloop-cmds.sh WARM=2 OUTALL=1 TMO=110 ENGINE_TMO=105 node -r ./pw-159.cjs t-bench.mjs ;;
    git) BROWSER=$b ENGINES=penguin PART=git TMO=110 ENGINE_TMO=105 node -r ./pw-159.cjs t-bench.mjs ;;
    desk) BROWSER=$b DESKMEM=20 TMO=90 node -r ./pw-159.cjs t-launch.mjs pg-desktop 1 ;;
    keylat) BROWSER=$b ENGINE=penguin N=20 node -r ./pw-159.cjs t-keylat.mjs ;;
  esac > $f 2>&1; grep -q 'client_loop: send disconnect\|Mac not reachable' $f || break; echo "ssh dropped, again: $f"; sleep 20; done; echo "$(date +%H:%M) $f $(grep -c '^FAIL\|FAIL ' $f) fail"
done; done; done
