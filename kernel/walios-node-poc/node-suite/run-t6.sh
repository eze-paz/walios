#!/bin/sh
mkdir -p /nt && cd /nt && tar xzf /nt.tar.gz
echo "NT-START 0 0"
cat > /nt/test/parallel/x.js <<'JS'
'use strict';
require('../common');
if (process.argv[2] === 'child') {
  process.stdin.pipe(process.stdout);
} else {
  const st = (s) => s && s._handle ? `fd=${s._handle.fd} pumping=${s._handle._pumping} closed=${s._handle._closed}` : 'nohandle';
  const child = require('child_process').spawn(process.execPath, [__filename, 'child']);
  child.stdout.on('data', () => {});
  child.stdout.on('close', function() { console.log('stdout close; stdin:', st(child.stdin), 'stdout:', st(child.stdout), 'stderr:', st(child.stderr)); });
  child.on('exit', (c) => console.log('exit', c));
  child.stdin.write('Hel');
  setTimeout(function() { child.stdin.write('rld\n'); child.stdin.end(); }, 10);
  setTimeout(() => console.log('later; stdin:', st(child.stdin), 'stdout:', st(child.stdout), 'stderr:', st(child.stderr), 'exitCode', child.exitCode), 2000).unref();
}
JS
WALIOS_DEBUG_LOOP=1 timeout 8 node test/parallel/x.js 2>&1 | sed 's/^/NTO|/'
echo "NT-END 0"
