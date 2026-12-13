#!/bin/sh
echo "NT-START 0 0"
cat > /tmp/l.js <<'JS'
const net = require('net');
const s = net.createServer(() => {});
s.on('error', (e) => { console.log('ERR', e.code, e.syscall, e.address, e.port, e.stack.split('\n').slice(0,6).join(' | ')); });
s.listen(0, () => { console.log('LISTEN', JSON.stringify(s.address())); s.close(() => console.log('CLOSED')); });
JS
node /tmp/l.js 2>&1 | sed 's/^/NTO|/'
cat > /tmp/l2.js <<'JS'
const net = require('net');
const s = net.createServer((c) => { c.end('hi'); });
s.listen(0, '127.0.0.1', () => { const p = s.address().port; net.connect(p, '127.0.0.1', function () { this.on('data', (d) => { console.log('GOT', String(d)); s.close(); }); }); });
s.on('error', (e) => console.log('ERR2', e.code, e.syscall));
JS
timeout 15 node /tmp/l2.js 2>&1 | sed 's/^/NTO2|/'
echo "NT-END 0"
