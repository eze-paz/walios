#!/bin/sh
mkdir -p /nt && cd /nt && tar xzf /nt.tar.gz
echo "NT-START 1 0"
f=$(head -1 list.txt)
node "$f" > /tmp/o 2>&1; echo "NT|rc=$?"
sed 's/^/NTO|/' /tmp/o | head -40
echo "NT-END 0"
