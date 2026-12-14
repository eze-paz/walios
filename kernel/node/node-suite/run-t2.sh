#!/bin/sh
mkdir -p /nt && cd /nt && tar xzf /nt.tar.gz
echo "NT-START 0 0"
echo hello | node -e 'process.stdin.on("data", (d) => process.stdout.write("GOT:" + d))'; echo "NTO|pipe rc=$?"
printf 'a\nb\n' | node -e 'let n=0; process.stdin.setEncoding("utf8"); process.stdin.on("data",(d)=>n+=d.length).on("end",()=>console.log("END", n))'; echo "NTO|end rc=$?"
node -e 'setTimeout(() => { throw new Error("late") }, 1)' 2>&1 | head -6 | sed 's/^/NTO|/'
for t in test-stdin-pipe-resume.js test-child-process-stdio-reuse-readable-stdio.js test-stdin-from-file.js test-stdin-pipe-large.js; do timeout 15 node test/parallel/$t > /tmp/o 2>&1; echo "NTO|$t rc=$?"; head -4 /tmp/o | sed 's/^/NTO|  /'; done
echo "NT-END 0"
