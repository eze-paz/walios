# t-speed.sh: the same speed checks on either kernel (run-chrome.mjs linux|walios "$(cat t-speed.sh)" 4). Lines start with '@ '.
# Program starts (us each), Python start (ms each), bench.py 5 times (sum of the 7 medians, ms), system calls (micro.py).
# walios's /proc/uptime moves in steps of 10 ms, so every loop runs long enough for that.
now() { awk '{print int($1*1000)}' /proc/uptime; }
m() { a=$(now); i=0; while [ $i -lt $2 ]; do eval "$3"; i=$((i+1)); done; b=$(now); echo "@ $1 $(( (b-a)*1000/$2 )) us"; }
(true); /bin/true; python3 -c pass
for r in 1 2 3; do
  m fork 400 '(true)'; m fork+exec 400 '/bin/true'; m 'a|b' 200 'echo x | cat >/dev/null'; m 'sh-c' 200 'sh -c :'
  m py-pass 10 'python3 -c pass'; m py-S 10 'python3 -S -c pass'; m py-import 10 'python3 -c "import json, re, os, subprocess"'
done
for r in 1 2 3 4 5; do python3 bench.py 3 | awk '/^BENCH [a-z]/ { s += $3; l = l " " $2 "=" $3 } END { printf "@ bench %.1f ms %s\n", s, l }'; done
python3 micro.py | sed 's/^MICRO /@ /'
