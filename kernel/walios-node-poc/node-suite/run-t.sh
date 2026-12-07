#!/bin/sh
mkdir -p /nt && cd /nt && tar xzf /nt.tar.gz
echo "NT-START 0 0"
for t in test-http-invalid-te.js test-stdin-pipe-resume.js test-child-process-stdio-reuse-readable-stdio.js test-http-upgrade-server2.js; do
  timeout 15 node test/parallel/$t > /tmp/o 2>&1; echo "NT|$t rc=$?"
  sed 's/^/NTO|/' /tmp/o | head -14
done
echo "NT-END 0"
