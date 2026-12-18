python3 -c "
while True: pass" & p=$!
sleep 3; kill -9 $p; echo "sent kill -9"; sleep 2
if [ -d /proc/$p ] && ! grep -q '^State:.Z' /proc/$p/status; then echo "FAIL still running 2 s after kill -9: $(grep State /proc/$p/status)"; else echo "ok   loop killed"; fi
echo "shell still answers: $(echo yes)"
