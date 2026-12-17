now() { awk '{print int($1*1000)}' /proc/uptime; }
us() { a=$(now); i=0; while [ $i -lt $2 ]; do eval "$3"; i=$((i+1)); done; b=$(now); echo "TIME $1: $(( (b-a)*1000/$2 )) us"; }
(true); /bin/true; (true; /bin/true); sleep 1
us 'fork (true)' 300 '(true)'
us 'start /bin/true' 300 '/bin/true'
us 'fork then exec' 200 '(:; exec /bin/true)'
us 'a | b' 200 'echo x | cat >/dev/null'
