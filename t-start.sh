t() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got [$2] want [$3]"; fi; }
cp /bin/busybox /tmp/busybox1; t copy "$(/tmp/busybox1 echo one)" one
o=$(strings -t d /bin/busybox | awk '/applet not found/ { print $1 + index($0, "applet") - index($0, $2); exit }')   # where 'applet not found' is in this busybox
t old-text "$(/tmp/busybox1 nosuch 2>&1)" "nosuch: applet not found"
printf 'XXXXXX' | dd of=/tmp/busybox1 bs=1 seek=$o conv=notrunc 2>/dev/null
t changed-file-same-size "$(/tmp/busybox1 nosuch 2>&1)" "nosuch: XXXXXX not found"
t original-still-right "$(busybox nosuch 2>&1)" "nosuch: applet not found"
head -c 700000 /bin/busybox >/tmp/cut; chmod +x /tmp/cut; (/tmp/cut x) 2>/dev/null; r=$?; t cut-file "$([ $r -ne 0 ] && echo refused)" refused
t after-failed-exec "$(exec 2>/dev/null; /tmp/cut; echo alive)" alive
t exec-chain "$(exec sh -c 'exec sh -c "exec echo deep"')" deep
t exec-env "$(A=5 exec sh -c 'echo $A')" 5
big() { x=$(yes 0123456789 | head -c 3000000); echo ${#x}; }
t grows "$(big)" 3000000
t small-after-big "$(echo small)" small
t clean-memory "$(i=0; while [ $i -lt 30 ]; do sh -c 'a=$(seq 1 3000); echo ${#a}'; i=$((i+1)); done | sort -u)" 13892
t kill-many "$(i=0; while [ $i -lt 40 ]; do sleep 5 & kill $!; wait $!; echo $?; i=$((i+1)); done 2>/dev/null | sort | uniq -c | tr -s ' ')" " 40 143"
t at-once "$(i=0; while [ $i -lt 40 ]; do (sh -c 'echo x') & i=$((i+1)); done | wc -l; wait)" 40
t ulimit "$(ulimit -v 100000; sh -c 'echo limited')" limited
t status "$(i=0; while [ $i -lt 60 ]; do sh -c "exit $i"; [ $? = $i ] || echo bad; (exit $i); [ $? = $i ] || echo bad; i=$((i+1)); done)" ""
t many "$(i=0; while [ $i -lt 1500 ]; do (true); /bin/true; i=$((i+1)); done; echo $i)" 1500
