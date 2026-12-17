# n programs alive at once, then all ended. Status 143 for each means that it was still running when it was killed. Other sizes: put SIZES="20 50"; PY="5"; in front
t() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got [$2] want [$3]"; fi; }
now() { cut -d' ' -f1 /proc/uptime; }
many() { n=$1; shift; a=$(now); ps=; i=0; while [ $i -lt $n ]; do "$@" & ps="$ps $!"; i=$((i+1)); done; b=$(now); sleep 1; [ "$1" = python3 ] && while [ $(ls /tmp/up | wc -l) -lt $n ] && [ ${b%.*} -gt $(($(now | cut -d. -f1) - 40)) ]; do sleep 0.2; done
  m=$(grep MemFree /proc/meminfo | tr -s ' '); c=$(now); r=0; for p in $ps; do kill $p; done 2>/dev/null; for p in $ps; do wait $p; [ $? = 143 ] && r=$((r+1)); done 2>/dev/null
  echo "INFO $n $1: started $a to $b, all up $c, ended $(now); $m"; t "$n $1 at once" $r $n; }
M=$(cat /proc/sys/kernel/threads-max); for n in ${SIZES-100 200 $([ $M -gt 1000 ] && echo 400 || echo 260)}; do many $n sleep 1000; done
for n in ${PY-20 50}; do rm -rf /tmp/up; mkdir /tmp/up; many $n python3 -c 'import os,time; open("/tmp/up/%d" % os.getpid(), "w").close(); time.sleep(1000)'; t "$n Pythons were ready" $(ls /tmp/up | wc -l) $n; done
t alive "$(sh -c 'echo yes')" yes
# more than the system allows (320 tasks in Chromium): an error, and life goes on
if [ $(cat /proc/sys/kernel/threads-max) -lt 1000 ]; then
  e=$( (i=0; while [ $i -lt 400 ]; do sleep 3 & i=$((i+1)); done) 2>&1 >/dev/null ); t "too many is refused" "$(echo "$e" | grep -o "can't fork: .*" | head -1)" "can't fork: Resource temporarily unavailable"
  sleep 5; t "alive after that" "$(sh -c 'echo yes')" yes
fi
