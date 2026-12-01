#!/bin/sh
echo "NT-START 0 0"
echo hello | node -e 'process.stdin.on("data", (d) => process.stdout.write("GOT:" + d))' 2>&1 | head -14 | sed 's/^/NTO|/'
echo "NT-END 0"
