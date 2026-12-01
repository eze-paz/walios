#!/bin/sh
echo "NT-START 0 0"
cat > /tmp/c.js <<'JS'
const { spawn } = require('child_process');
const t0 = Date.now(); const L = (s) => console.log('T+' + (Date.now() - t0) + ' ' + s);
const mode = process.argv[2];
const child = mode === 'cat' ? spawn('cat') : spawn(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)']);
child.stdout.on('data', (d) => L('data ' + JSON.stringify(String(d))));
child.stdout.on('end', () => L('stdout end'));
child.stdout.on('close', () => L('stdout close'));
child.stderr.on('close', () => L('stderr close'));
child.on('exit', (c) => L('exit ' + c));
child.on('close', (c) => L('close ' + c));
child.stdin.write('hi\n'); child.stdin.end();
JS
WALIOS_DEBUG_LOOP=1 timeout 8 node /tmp/c.js cat 2>&1 | sed 's/^/NTO|cat /'
WALIOS_DEBUG_LOOP=1 timeout 8 node /tmp/c.js node 2>&1 | sed 's/^/NTO|node /'
echo "NT-END 0"
