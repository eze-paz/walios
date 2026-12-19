# Linux's part of t-net-multi.js: several wisp-sab buffers (one per conversation), the one in use dropped during a download
t() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got [$2] want [$3]"; fi; }
now() { cut -d' ' -f1 /proc/uptime; }
nc -l -p 6101 </dev/null >/dev/null                        # the page added a second buffer, 'b'
t first "$(wget -q -O - http://web.test/0 | grep -c hello)" 1
( wget -q -O /tmp/big 'http://web.test/down?n=1000000000' 2>/tmp/big.err; echo $? >/tmp/big.rc ) &
sleep 1; nc -l -p 6102 </dev/null >/dev/null               # the page drops '', the buffer in use
wait; n=$(wc -c </tmp/big); rm -f /tmp/big
t dropped-resets "$(cat /tmp/big.rc) $([ $n -gt 0 ] && [ $n -lt 1000000000 ] && echo cut)" "1 cut"; echo "     $n bytes came before the drop; wget said: $(cat /tmp/big.err)"
t next-buffer "$(wget -q -O - http://web.test/1 | grep -c hello)" 1
nc -l -p 6103 </dev/null >/dev/null                        # tells the page it may drop 'b'
nc -l -p 6104 </dev/null >/dev/null                        # the page dropped 'b': none left
a=$(now); r=$(wget -O - http://192.0.2.20/ 2>&1); b=$(now)
t none-left "$(echo "$r" | grep -o 'Network unreachable')" "Network unreachable"; echo "     none left: the answer took $a to $b s"
nc -l -p 6105 </dev/null >/dev/null                        # tells the page it may add 'c'
nc -l -p 6106 </dev/null >/dev/null                        # the page added 'c'
t added-again "$(wget -q -O - http://web.test/3 | grep -c hello)" 1
nc -l -p 8099 </dev/null; echo "page is done"
