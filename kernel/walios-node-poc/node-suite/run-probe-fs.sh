#!/bin/sh
echo "NT-START 0 0"
cat > /tmp/p.js <<'JSEOF'
const fs = require('fs');
const log = (k, f) => { try { console.log(k, JSON.stringify(f())); } catch (e) { console.log(k, 'ERR', e.code, e.message.slice(0, 80)); } };
fs.writeFileSync('/tmp/a.txt', 'hello');
log('symlink', () => fs.symlinkSync('/tmp/a.txt', '/tmp/l'));
log('readlink', () => fs.readlinkSync('/tmp/l'));
log('lstat-isSymlink', () => fs.lstatSync('/tmp/l').isSymbolicLink());
log('stat-size', () => fs.statSync('/tmp/l').size);
log('realpath', () => fs.realpathSync('/tmp/l'));
log('realpath.native', () => fs.realpathSync.native('/tmp/l'));
log('link', () => fs.linkSync('/tmp/a.txt', '/tmp/h'));
log('chmod', () => { fs.chmodSync('/tmp/a.txt', 0o400); return (fs.statSync('/tmp/a.txt').mode & 0o777).toString(8); });
log('utimes', () => { fs.utimesSync('/tmp/a.txt', 1000, 2000); return fs.statSync('/tmp/a.txt').mtimeMs; });
log('truncate', () => { fs.truncateSync('/tmp/h', 2); return fs.readFileSync('/tmp/h', 'utf8'); });
log('dirents', () => { fs.mkdirSync('/tmp/dd/sub', { recursive: true }); return fs.readdirSync('/tmp/dd', { withFileTypes: true }).map((d) => d.name + ':' + d.isDirectory()); });
log('readv', () => { const fd = fs.openSync('/tmp/a.txt', 'r'); const a = Buffer.alloc(2), b = Buffer.alloc(3); const n = fs.readvSync(fd, [a, b], 0); fs.closeSync(fd); return n + ':' + a + b; });
log('access-W', () => fs.accessSync('/tmp/a.txt', fs.constants.W_OK));
log('copyFile-excl', () => fs.copyFileSync('/tmp/a.txt', '/tmp/h', fs.constants.COPYFILE_EXCL));
log('statfs', () => fs.statfsSync('/').bsize);
log('rm -r', () => { fs.rmSync('/tmp/dd', { recursive: true }); return fs.existsSync('/tmp/dd'); });
log('cp -r', () => { fs.mkdirSync('/tmp/c1/x', { recursive: true }); fs.writeFileSync('/tmp/c1/x/f', 'z'); fs.cpSync('/tmp/c1', '/tmp/c2', { recursive: true }); return fs.readFileSync('/tmp/c2/x/f', 'utf8'); });
log('rm -r2', () => { fs.mkdirSync('/tmp/r1/a/b', { recursive: true }); fs.writeFileSync('/tmp/r1/a/f', 'x'); fs.rmSync('/tmp/r1', { recursive: true }); return fs.existsSync('/tmp/r1'); });
log('pread-keeps-offset', () => { const fd = fs.openSync('/tmp/h', 'r'); const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, 1); const c = Buffer.alloc(2); fs.readSync(fd, c, 0, 2, null); fs.closeSync(fd); return String(b) + '|' + String(c); });
log('cp-self', () => fs.cpSync('/tmp/c1', '/tmp/c1/x', { recursive: true }));
JSEOF
cd /tmp && timeout 30 node /tmp/p.js 2>&1 | sed "s/^/NTO|/"
echo "NT-END 0"
