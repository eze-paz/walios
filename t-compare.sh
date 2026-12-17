now() { awk "{print int(\$1*1000)}" /proc/uptime; }
python3 -c pass; for i in 1 2 3 4; do a=$(now); python3 -c pass; b=$(now); python3 -c "raise KeyboardInterrupt" 2>/dev/null; c=$(now); echo "@ $((b-a)) $((c-b))"; done
python3 bench.py
