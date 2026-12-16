now() { awk '{print int($1*1000)}' /proc/uptime; }
(true); /bin/true; sleep 1
a=$(now); i=0; while [ $i -lt 40 ]; do (true); i=$((i+1)); done; b=$(now); echo "fork $(( (b-a)/40 )) ms each"
a=$(now); i=0; while [ $i -lt 40 ]; do /bin/true; i=$((i+1)); done; b=$(now); echo "fork+exec $(( (b-a)/40 )) ms each"
