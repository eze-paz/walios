#!/bin/sh
echo "NT-START 0 0"
t0=$(date +%s)
node -e 'setInterval(() => {}, 1000)' &
p=$!
sleep 2
kill $p
wait $p
echo "NTO|interval rc=$? after $(( $(date +%s) - t0 ))s"
t0=$(date +%s)
timeout 3 node -e 'setInterval(() => {}, 1000)'
echo "NTO|timeout rc=$? after $(( $(date +%s) - t0 ))s"
t0=$(date +%s)
timeout 3 node -e 'process.on("SIGTERM", () => { console.log("got SIGTERM"); process.exit(7) }); setInterval(() => {}, 1000)'
echo "NTO|handler rc=$? after $(( $(date +%s) - t0 ))s"
echo "NT-END 0"
