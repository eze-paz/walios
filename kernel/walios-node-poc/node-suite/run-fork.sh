#!/bin/sh
echo "NT-START 0 0"
cat > /tmp/kid.js <<'KIDEOF'
const fs = require('fs');
const log = (s) => { try { fs.appendFileSync('/tmp/kid.log', s + String.fromCharCode(10)); } catch (e) {} };
log('kid started, send=' + typeof process.send + ' channelfd=' + process.env.NODE_CHANNEL_FD);
process.on('uncaughtException', (e) => { log('kid threw: ' + (e && e.stack || e)); process.exit(9); });
process.on('message', (m) => {
  log('kid got ' + JSON.stringify(m));
  process.send({ echo: m.n * 2 });
  if (m.n >= 2) process.exit(0);
});
if (typeof process.send === 'function') process.send({ ready: true });
else log('NO process.send');
KIDEOF
rm -f /tmp/kid.log /tmp/par.log
cat > /tmp/parent.js <<'PAREOF'
const cp = require('child_process');
const fs = require('fs');
const plog = (s) => { try { fs.appendFileSync('/tmp/par.log', s + String.fromCharCode(10)); } catch (e) {} };
const k = cp.fork('/tmp/kid.js', [], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'] });
let got = [];
k.on('message', (m) => {
  plog('parent got ' + JSON.stringify(m));
  if (m.ready) { k.send({ n: 1 }); return; }
  got.push(m.echo);
  if (got.length === 1) k.send({ n: 2 });
});
k.on('close', () => plog('parent saw close'));
k.on('disconnect', () => plog('parent saw disconnect'));
k.on('exit', (code) => { plog('parent saw exit ' + code); console.log('FORK-IPC:' + got.join(',') + ' exit=' + code); });
PAREOF
timeout 20 node /tmp/parent.js 2>&1 | sed "s/^/NTO|/"; echo "NTO|rc=$?"; sed "s/^/NTP|/" /tmp/par.log
sed "s/^/NTK|/" /tmp/kid.log | head -30
echo "NT-END 0"
