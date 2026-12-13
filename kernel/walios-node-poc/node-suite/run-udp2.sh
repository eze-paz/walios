#!/bin/sh
echo "NT-START 0 0"
timeout 4 nc -u -l -p 5005 > /tmp/got.txt &
sleep 1
echo "hello-udp" | timeout 2 nc -u -w 1 127.0.0.1 5005
sleep 1
echo "NTO|busybox nc -u got: $(cat /tmp/got.txt)"
cat > /tmp/u2.js <<'JS'
const s = require('dgram').createSocket('udp4');
s.on('message', (m) => { console.log('node got ' + m); s.close(); });
s.bind(5006);
JS
node /tmp/u2.js 2>&1 | sed "s/^/NTO|/" &
sleep 1
echo "from-nc" | timeout 2 nc -u -w 1 127.0.0.1 5006
wait
echo "NT-END 0"
