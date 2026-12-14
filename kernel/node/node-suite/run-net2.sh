#!/bin/sh
echo "NT-START 0 0"
cat > /tmp/l2.js <<'JS'
const net = require('net');
const t0 = Date.now(); const L = (s) => console.error('T+' + (Date.now() - t0) + ' ' + s);
const s = net.createServer((c) => { L('server conn'); c.end('hi'); });
s.listen(0, '127.0.0.1', () => {
  const p = s.address().port; L('listening ' + p);
  const c = net.connect(p, '127.0.0.1', () => L('client connected'));
  c.on('data', (d) => { L('GOT ' + d); s.close(() => L('server closed')); });
  c.on('end', () => L('client end'));
  c.on('error', (e) => L('client err ' + e.code));
});
setTimeout(() => { L('watchdog'); process.exit(3); }, 5000).unref();
JS
timeout 10 node /tmp/l2.js 2>&1 | sed 's/^/NTO|/'
echo "NTO|rc=$?"
echo "NT-END 0"
