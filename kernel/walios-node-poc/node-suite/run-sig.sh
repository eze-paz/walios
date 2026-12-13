#!/bin/sh
echo "NT-START 0 0"
t0=$(date +%s)
timeout 3 node -e 'process.on("SIGTERM", () => { console.log("got SIGTERM"); process.exit(7) }); setInterval(() => {}, 1000)'
echo "NTO|handler rc=$? after $(( $(date +%s) - t0 ))s"
node -e 'process.on("SIGUSR1", (s) => { console.log("got", s); process.removeAllListeners("SIGUSR1"); clearInterval(t) }); const t = setInterval(() => {}, 1000)' &
p=$!; sleep 1; kill -USR1 $p; wait $p; echo "NTO|usr1 rc=$?"
t0=$(date +%s)
timeout 2 node -e 'process.once("SIGTERM", () => console.log("first")); setInterval(() => {}, 1000)'
echo "NTO|once-then-default rc=$? after $(( $(date +%s) - t0 ))s"
echo "NT-END 0"
