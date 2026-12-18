now() { awk '{print int($1*1000)}' /proc/uptime; }
one() { a=$(now); eval "$2" >/dev/null 2>&1; b=$(now); echo "TIME $1: $((b-a)) ms"; }
for r in 1 2 3 4; do one pass 'python3 -c pass'; one error 'python3 -c "raise ValueError"'; one nosite 'python3 -S -c pass'; one true /bin/true; done
