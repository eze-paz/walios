# several shells that fork without a pause, at the same time: no "can't fork", no lost output
i=0; while [ $i -lt ${S:-6} ]; do (j=0; n=0; while [ $j -lt ${J:-150} ]; do x=$(echo $j | cat); [ "$x" = $j ] && n=$((n+1)); (true); /bin/true && n=$((n+1)); j=$((j+1)); done; [ $n = $((2*${J:-150})) ] && echo "ok   shell $i" || echo "FAIL shell $i: $n") & i=$((i+1)); done; wait; echo "ok   all ended"
