#!/bin/sh
mkdir -p /nt && cd /nt && tar xzf /nt.tar.gz
echo "NT-START 0 0"
WALIOS_DEBUG_LOOP=1 timeout 10 node test/parallel/test-stdin-pipe-resume.js 2>&1 | sed 's/^/NTO|/'
echo "NT-END 0"
