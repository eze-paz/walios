#!/bin/sh
echo "NT-START 0 0"
cat > /tmp/u.js <<'JS'
const dgram = require('dgram');
const t0 = Date.now(); const L = (s) => console.log('T+' + (Date.now() - t0) + ' ' + s);
const srv = dgram.createSocket('udp4');
srv.on('message', (m, r) => { L('srv got ' + m + ' from ' + r.address + ':' + r.port); srv.send('pong:' + m, r.port, r.address); });
srv.bind(0, '127.0.0.1', () => {
  const port = srv.address().port; L('srv bound ' + port);
  const cli = dgram.createSocket('udp4');
  cli.on('message', (m, r) => { L('cli got ' + m + ' from port ' + r.port); cli.close(); srv.close(() => L('closed')); });
  cli.send('ping', port, '127.0.0.1', (e, n) => L('sent ' + n + ' err ' + e));
});
JS
timeout 10 node /tmp/u.js 2>&1 | sed 's/^/NTO|/'; echo "NTO|rc=$?"
echo "NT-END 0"
