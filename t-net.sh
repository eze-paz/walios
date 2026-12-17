t() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got [$2] want [$3]"; fi; }
now() { cut -d' ' -f1 /proc/uptime; }
t address "$(ifconfig eth0 | grep -o 'addr:[0-9.]*') $(route -n | grep UG | tr -s ' ' | cut -d' ' -f2)" "addr:10.0.2.15 10.0.2.2"
t ping-router "$(ping -c 2 -W 2 10.0.2.2 | grep -c 'ttl=64')" 2
t ping-name "$(ping -c 1 -W 5 web.test | grep -o '(192.0.2.10)\|1 packets received' | sort -u | tr '\n' ' ')" "(192.0.2.10) 1 packets received "
t ping-dead "$(ping -c 1 -W 2 dead.test | grep -o '0 packets received')" "0 packets received"
t nslookup "$(nslookup web.test 2>&1 | grep -c 'Address.*192.0.2.10')" 1
t no-such-name "$(wget -O - http://nowhere.test/ 2>&1)" "wget: bad address 'nowhere.test'"
t wget "$(wget -q -O - http://web.test/hi)" "hello /hi"
t wget-address "$(wget -q -O - http://192.0.2.10/hi)" "hello /hi"
t refused "$(wget -O - http://web.test:99/ 2>&1 | tail -1)" "wget: can't connect to remote host (192.0.2.10): Connection refused"
t unreachable "$(wget -O - http://dead.test/ 2>&1 | tail -1)" "wget: can't connect to remote host (192.0.2.12): Host is unreachable"
t blocked "$(wget -O - http://no.test/ 2>&1 | tail -1)" "wget: can't connect to remote host (192.0.2.13): Host is unreachable"
t router-refuses "$(wget -O - http://10.0.2.2/ 2>&1 | tail -1)" "wget: can't connect to remote host (10.0.2.2): Connection refused"
t server-closes "$(nc web.test 11 </dev/null)" bye
a=$(now); t download "$(wget -q -O - 'http://web.test/down?n=50000000' | sha256sum | cut -d' ' -f1)" "$(wget -q -O - 'http://web.test/sum?n=50000000')"; b=$(now); echo "     50 MB down, with its checksum: $a to $b s"
wget -q -O /tmp/f 'http://web.test/down?n=50000000'
[ "$OLD" ] || { a=$(now); t upload-half-close "$(nc web.test 9 </tmp/f)" "50000000 $(sha256sum </tmp/f | cut -d' ' -f1)"; b=$(now); echo "     50 MB up, with its checksum: $a to $b s"; }
t upload-post "$(wget -q -O - --post-file=/tmp/f http://web.test/up)" "50000000 $(sha256sum </tmp/f | cut -d' ' -f1)"; rm /tmp/f
t reset "$( (echo x; sleep 1) | nc web.test 12 2>&1)" "nc: read error: Connection reset by peer"
t cut-short "$(wget -O /dev/null http://web.test/cut 2>&1 | grep -o 'Connection reset by peer')" "Connection reset by peer"
mkfifo /tmp/p; wget -q -O - 'http://web.test/down?n=100000000&slow' >/tmp/p & exec 3</tmp/p; sleep 3; s1=$(wget -q -O - http://web.test/sent); sleep 2; s2=$(wget -q -O - http://web.test/sent); echo "     a program that does not read: the server had sent $s1, then $s2 bytes of 100000000"
t slow-reader-waits "$([ "$s1" = "$s2" ] && [ $s1 -lt 60000000 ] && echo yes)" yes
t slow-reader-whole "$(sha256sum <&3 | cut -d' ' -f1)" "$(wget -q -O - 'http://web.test/sum?n=100000000')"; exec 3<&-
for i in $(seq 1 100); do echo "c$i" | nc web.test 10 >/tmp/c$i & done; wait
t hundred "$(for i in $(seq 1 100); do head -1 /tmp/c$i; done | grep -c ' of 100$') $(cat /tmp/c? /tmp/c?? /tmp/c??? | wc -c)" "100 $((100*100000 + 292 + 100*8))"
t fifty-one-after-another "$(i=0; while [ $i -lt 50 ]; do wget -q -O - http://web.test/$i; i=$((i+1)); done | grep -c hello)" 50
