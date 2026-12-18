t() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got [$2] want [$3]"; fi; }
t pipe "$(ls / | grep -c .)" "$(ls / | wc -l | tr -d ' ')"
t three-pipe "$(printf 'c\na\nb\n' | sort | head -1)" a
x=1; (x=2; echo $x >/tmp/s); t subshell-isolated "$x$(cat /tmp/s)" 12
t nested "$(echo $(echo $(echo deep)))" deep
f() { if [ $1 -gt 0 ]; then (f $(($1-1))); else echo bottom; fi; }; t recursion "$(f 6)" bottom
sleep 1 & p=$!; kill $p; wait $p; t kill-bg "$?" 143
(exit 7); t exit-code "$?" 7
trap 'echo got-usr1 >/tmp/u' USR1; kill -USR1 $$; t trap "$(cat /tmp/u)" got-usr1
t parent-pid "$(sh -c 'echo $PPID')" "$$"
t big-pipe "$(yes hello | head -c 1000000 | wc -c | tr -d ' ')" 1000000
t awk "$(seq 1 1000 | awk '{s+=$1} END{print s}')" 500500
t sed-find "$(mkdir -p /tmp/d/e; echo hi >/tmp/d/e/f; find /tmp/d -type f | sed 's/tmp/T/')" /T/d/e/f
t stat "$(echo abc >/tmp/q; chmod 640 /tmp/q; stat -c '%s %a' /tmp/q)" "4 640"
t timeout "$(timeout 1 sleep 5; echo $?)" 143
t tar "$(cd /tmp && tar czf d.tgz d && rm -r d && tar xzf d.tgz && cat d/e/f)" hi
mkfifo /tmp/ff; (echo via-fifo >/tmp/ff &); t fifo "$(cat /tmp/ff)" via-fifo
t proc "$(cat /proc/self/comm)" cat
t many "$(i=0; while [ $i -lt 50 ]; do (true); /bin/true; i=$((i+1)); done; echo $i)" 50
