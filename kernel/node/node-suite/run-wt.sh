#!/bin/sh
echo "NT-START 0 0"
cat > /tmp/w1.js <<'JS'
const { Worker, isMainThread, parentPort, workerData, threadId } = require('worker_threads');
if (isMainThread) {
  console.log('main: threadId=' + threadId);
  const sab = new SharedArrayBuffer(16); const ia = new Int32Array(sab);
  const w = new Worker(__filename, { workerData: { n: 21, sab } });
  w.on('online', () => console.log('main: online'));
  w.on('message', (m) => { console.log('main got ' + JSON.stringify(m) + ' sab[0]=' + Atomics.load(ia, 0)); if (m.done) w.postMessage('bye'); });
  w.on('error', (e) => console.log('main: error ' + e.message));
  w.on('exit', (c) => console.log('main: exit ' + c + ' sab[1]=' + Atomics.load(ia, 1)));
} else {
  const ia = new Int32Array(workerData.sab);
  console.log('worker: threadId=' + threadId + ' n=' + workerData.n);
  Atomics.store(ia, 0, 42);
  parentPort.postMessage({ twice: workerData.n * 2, done: true });
  parentPort.on('message', (m) => { Atomics.store(ia, 1, 7); console.log('worker got ' + m); process.exit(3); });
}
JS
node /tmp/w1.js 2>&1 | sed "s/^/NTO|/"
echo "NTO|rc=$?"
cat > /tmp/w2.js <<'JS'
const { Worker } = require('worker_threads');
const w = new Worker('throw new Error("boom in worker")', { eval: true });
w.on('error', (e) => console.log('error event: ' + e.message));
w.on('exit', (c) => console.log('exit ' + c));
const w2 = new Worker('setInterval(()=>{}, 1000)', { eval: true });
w2.on('online', () => w2.terminate().then((c) => console.log('terminated ' + c)));
JS
node /tmp/w2.js 2>&1 | sed "s/^/NTO|/"
echo "NT-END 0"
