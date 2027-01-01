// A node program does not reach the browser it runs in: no cookies, databases, files of the page, other workers.
//   BROWSER=chromium|webkit|firefox  node tests/e2e/e2e-node-host.mjs      (headless)
// import(url, { with: { type: 'json' } }) still carries the page's cookies: no script can take that away, so a
// host whose own addresses answer JSON with a login must refuse requests with Sec-Fetch-Dest: json.
import { startRig, checker } from '../lib/lib-kernel-rig.mjs';

const GONE = ['XMLHttpRequest', 'Worker', 'SharedWorker', 'EventSource', 'indexedDB', 'caches', 'importScripts', 'postMessage',
  'location', 'webkitRequestFileSystem', 'FileReaderSync', 'cookieStore', 'StorageManager', 'close'];
const LIST = `const g=globalThis,left=${JSON.stringify(GONE)}.filter((n)=>{for(let o=g;o;o=Object.getPrototypeOf(o))if(Object.getOwnPropertyNames(o).includes(n))return true;return false});`;
const c = checker(), rig = await startRig({});
const node = async (name, src, want) => {
  const r = await rig.call('run', 'k', `echo ${Buffer.from(src).toString('base64')} | base64 -d > /tmp/t.js; node /tmp/t.js`, 20000);
  c.check(name, r.out.trim() === want, JSON.stringify({ out: r.out, err: r.err }));
};
try {
  await rig.call('boot', 'k', { wisp: false, opfs: false });
  await node('the browser\'s own names are gone', LIST + 'console.log(left.join()||"none")', 'none');
  await node('in a worker thread too', `new (require('worker_threads').Worker)(${JSON.stringify(LIST + 'require("worker_threads").parentPort.postMessage(left.join()||"none")')},{eval:true}).on('message',(m)=>console.log(m))`, 'none');
  await node('navigator is node\'s', 'console.log(navigator.userAgent,typeof navigator.storage)', 'Node.js/22 undefined');
  await node('no WebSocket to the page\'s host', `const u=new Error().stack.match(/https?:..([^/]+)/)[1];try{new WebSocket('ws://'+u);console.log('open')}catch(e){console.log(e.name)}`, 'SecurityError');
  await node('zlib.wasm still loads', `const r=require('child_process').spawnSync('node',['-e','console.log(require("zlib").gunzipSync(require("zlib").gzipSync("ok"))+"")']);console.log(String(r.stdout).trim())`, 'ok');
} finally { await rig.close(); }
console.log(`\n${c.passed} passed, ${c.failed} failed`);
process.exit(c.failed ? 1 : 0);
