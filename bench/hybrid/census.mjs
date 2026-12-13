// Engine census: what an agent runs, per engine. node census.mjs <kernel dir> <label> [only]
//   ENGINE=inproc  -> run messages carry engine:'inproc' (a COI page, in-process forced)
//   NOCOI=1        -> a page without SharedArrayBuffer (in-process, as on Android)
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const { startRig } = await import(pathToFileURL(process.env.RIG_LIB || 'C:/w/sp-shb/tests/walios/_rig-dsk.mjs').href);
const PROD = process.env.PROD || 'C:/w/bench-ri/prod';
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  if (rel.startsWith('walios-node-poc/')) f = path.join(new URL('../../kernel/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), rel);
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const LABEL = process.argv[3] || 'K', ONLY = process.argv[4] ? process.argv[4].split(',') : null;
const rig = await startRig({ kernels: { K: process.argv[2] }, route, nocoi: !!process.env.NOCOI });
const X = process.env.ENGINE ? { engine: process.env.ENGINE } : {};
let kn = 0;
const boot = async () => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: false, base: '/k/K/' }); await rig.call('run', id, 'true', 60000, X); return id; };
const run = (id, c, ms) => rig.call('run', id, c, ms || 60000, X).catch((e) => ({ code: 'ERR', out: '', err: String(e).slice(0, 200), ms: -1 }));
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const busy = (n) => `awk 'BEGIN{for(i=0;i<${n};i++)s+=i; print s>"/dev/null"}'`;
// [name, command, check(r) -> true/false, reps]
const T = [
  ['true x20', 'i=0; while [ $i -lt 20 ]; do /bin/true; i=$((i+1)); done', (r) => r.code === 0, 3],
  ['git init+commit 50', 'cd /tmp && rm -rf g && mkdir g && cd g && i=0; while [ $i -lt 50 ]; do echo $i > f$i; i=$((i+1)); done; git init -q && git add -A && git -c user.email=a@b -c user.name=a commit -qm x && git log --oneline | wc -l', (r) => r.out.trim() === '1', 3],
  ['grep -r + sed (200 files)', 'mkdir -p /tmp/s && cd /tmp/s && i=0; while [ $i -lt 200 ]; do echo "a TODO $i" > f$i; i=$((i+1)); done; sed -i s/TODO/DONE/ f1*; grep -rl DONE . | wc -l', (r) => r.out.trim() === '111', 3],
  ['python3 -c print', 'python3 -c "print(6*7)"', (r) => r.out.trim() === '42', 3],
  ['python3 threading (4 threads)', `python3 -c "
import threading
out=[]
ts=[threading.Thread(target=lambda i=i: out.append(i)) for i in range(4)]
[t.start() for t in ts]; [t.join() for t in ts]; print(len(out))"`, (r) => r.out.trim() === '4', 1],
  ['python3 multiprocessing-free CPU 0.5s', 'python3 -c "s=0\nfor i in range(3000000): s+=i\nprint(s>0)"', (r) => r.out.trim() === 'True', 1],
  ['node -e console.log', 'node -e "console.log(6*7)"', (r) => r.out.trim() === '42', 2],
  ['node fs.promises + crypto async (threadpool)', `node -e "const c=require('crypto');require('fs').promises.writeFile('/tmp/n.txt','x').then(()=>c.pbkdf2('a','b',1000,32,'sha256',(e,k)=>console.log(e?'ERR':k.length)))"`, (r) => r.out.trim() === '32', 1],
  ['node worker_threads', `node -e "const {Worker}=require('worker_threads');const w=new Worker('require(\\'worker_threads\\').parentPort.postMessage(7)',{eval:true});w.on('message',m=>{console.log(m);process.exit(0)})"`, (r) => r.out.trim() === '7', 1],
  ['4 CPU jobs in parallel (awk)', `for i in 1 2 3 4; do ${busy(3000000)} & done; wait; echo ok`, (r) => r.out.trim() === 'ok', 1],
  ['1 CPU job (awk), for scale', `${busy(3000000)}; echo ok`, (r) => r.out.trim() === 'ok', 1],
  ['10 x true beside a background CPU job', `${busy(30000000)} & bg=$!; read t0 _ < /proc/uptime; i=0; while [ $i -lt 10 ]; do /bin/true; i=$((i+1)); done; read t1 _ < /proc/uptime; kill $bg 2>/dev/null; wait 2>/dev/null; awk -v a=$t0 -v b=$t1 'BEGIN{printf "%d\\n", (b-a)*1000}'`, (r) => /^\d+$/.test(r.out.trim()), 1],
  ['xargs -P4 CPU', `seq 4 | xargs -P4 -I{} ${busy(3000000).replace(/'/g, "'")}; echo ok`, (r) => r.out.trim() === 'ok', 1],
  ['timeout 1 on busy awk', `timeout 1 awk 'BEGIN{while(1);}'; echo rc=$?`, (r) => /rc=(124|143)/.test(r.out), 1],
  ['timeout 1 on busy python', `timeout 1 python3 -c "while 1: pass"; echo rc=$?`, (r) => /rc=(124|143)/.test(r.out), 1],
  ['background server + curl-like client', `python3 -c "
import socket,threading
" 2>/dev/null; (nc -l -p 7777 > /tmp/got.txt &) ; sleep 0.3; echo hello | nc -w 1 127.0.0.1 7777; sleep 0.3; cat /tmp/got.txt`, (r) => r.out.trim() === 'hello', 1],
];
const rows = [];
try {
  const k = await boot();
  console.log(`== ${LABEL} (${process.env.NOCOI ? 'no SAB page' : 'COI page'}${process.env.ENGINE ? ', engine ' + process.env.ENGINE : ''})`);
  for (const [name, cmd, ok, reps] of T) {
    if (ONLY && !ONLY.some((o) => name.includes(o))) continue;
    const ms = []; let pass = true, note = '';
    for (let i = 0; i < reps; i++) {
      const r = await run(k, cmd, 20000);
      ms.push(r.ms); if (!ok(r)) { pass = false; note = (String(r.out).trim() + ' ' + String(r.err).replace(/\[host\] (engine|OPFS)[^\n]*\n/g, '').trim()).slice(0, 140).replace(/\n/g, ' | '); break; }
    }
    const extra = name.startsWith('10 x true') && pass ? ` (10 x true took ${(await run(k, cmd, 20000)).out.trim()} ms)` : '';
    console.log(`   ${name.padEnd(46)} ${pass ? 'ok  ' : 'FAIL'} ${String(med(ms)).padStart(6)} ms${extra}${note ? '   ' + note : ''}`);
  }
} finally { await rig.close(); }
