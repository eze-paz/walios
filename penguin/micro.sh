now() { awk '{print int($1*1000)}' /proc/uptime; }
m() { a=$(now); i=0; while [ $i -lt $2 ]; do eval "$3"; i=$((i+1)); done; b=$(now); echo "MICRO $1: $(( (b-a)*1000/$2 )) us each"; }
(true); /bin/true
m 'fork+exit+wait' 100 '(true)'
m 'fork+exec /bin/true' 100 '/bin/true'
m 'pipeline a|b' 50 'echo x | cat >/dev/null'
a=$(now); yes hello | head -c 50000000 | wc -c; b=$(now); echo "MICRO 50 MB through 2 pipes: $((b-a)) ms"
python3 micro.py
