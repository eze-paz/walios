// Hard links in the disk image survive a restart (wali-worker.js dskEmitLink / dskReplay META):
// two names made with ln are still ONE inode in the next kernel -- same st_ino, st_nlink 2, a write
// through one name read through the other -- after a rename of one name, after the other kernel
// deletes a name (st_nlink back to 1), and after a compaction (the full rewrite). An older kernel
// (BASE) reading the same image still finds both names with their bytes.
// Headless Chromium, a fresh profile.
//   node tests/walios/e2e-image-links.mjs <walios kernel dir> [assets dir] [older kernel dir]
import fs from 'node:fs'; import path from 'node:path';
import { startRig, checker, repoRoot } from './_rig-img.mjs';

const KDIR = path.resolve(process.argv[2] || path.join(repoRoot, 'kernel'));
const PROD = path.resolve(process.argv[3] || process.env.WALIOS_ASSETS || 'C:/w/bench-ri/prod-img');
const BDIR = process.argv[4] ? path.resolve(process.argv[4]) : null;
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const C = checker();
const rig = await startRig({ kernels: BDIR ? { K: KDIR, B: BDIR } : { K: KDIR }, route, disk: true });
let kn = 0;
const boot = async (k = 'K') => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope: 'sandpie', base: '/k/' + k + '/' }); return id; };
const IMG = { disk: '/root', opfs: '/root/sandpie' };
const run = async (id, c, ms = 120000) => rig.call('run', id, c, ms, IMG);
const show = (r) => JSON.stringify(r.out).slice(0, 500) + ' ' + String(r.err || '').slice(0, 300);
const restart = async (id, k) => { await rig.call('terminate', id); return boot(k); };
const ST = 'stat -c "%n %h %i" f g 2>&1 | tr "\\n" ";"';
const ino = (out, n) => (new RegExp('(?:^|;)' + n + ' (\\d+) (\\d+)').exec(out) || []).slice(1);

try {
  let k = await boot();
  let r = await run(k, `mkdir -p /root/hl && cd /root/hl && echo a > f && ln f g && echo b >> f && ${ST}`);
  const [n1, i1] = ino(r.out, 'f'), [n2, i2] = ino(r.out, 'g');
  C.check('same kernel: ln makes one inode', n1 === '2' && n2 === '2' && i1 === i2, show(r));

  k = await restart(k);
  r = await run(k, `cd /root/hl && ${ST}; echo; echo "G=$(cat g | tr '\\n' ,)"; echo c >> g; echo "F=$(cat f | tr '\\n' ,)"`);
  { const [a, ia] = ino(r.out, 'f'), [b, ib] = ino(r.out, 'g');
    C.check('after a restart: still one inode (nlink 2, same st_ino)', a === '2' && b === '2' && ia === ib, show(r)); }
  C.check('after a restart: the bytes, and a write through g read through f', /G=a,b,/.test(r.out) && /F=a,b,c,/.test(r.out), show(r));

  k = await restart(k);
  r = await run(k, `cd /root/hl && mv g g2 && stat -c "%n %h %i" f g2 | tr "\\n" ";"`);
  k = await restart(k);
  r = await run(k, `cd /root/hl && stat -c "%n %h %i" f g2 | tr "\\n" ";"; echo d >> f; echo; echo "G2=$(cat g2 | tr '\\n' ,)"`);
  { const [a, ia] = ino(r.out, 'f'), [b, ib] = ino(r.out, 'g2');
    C.check('a renamed name stays linked across a restart', a === '2' && b === '2' && ia === ib && /G2=a,b,c,d,/.test(r.out), show(r)); }

  if (BDIR) {   // an older kernel on the image this one wrote: both names, their bytes
    const o = await boot('B');
    r = await run(o, `cd /root/hl && echo "F=$(cat f | tr '\\n' ,)" && echo "G2=$(cat g2 | tr '\\n' ,)"`);
    C.check('an older kernel reads both names with their bytes', /F=a,b,c,d,/.test(r.out) && /G2=a,b,c,d,/.test(r.out), show(r));
    await rig.call('terminate', o);
  }

  // a compaction (full rewrite) keeps the link
  r = await run(k, `cd /root && head -c 3000000 /dev/zero > big && for i in 1 2 3 4 5 6; do head -c 3000000 /dev/urandom > big; done; rm big; sync; cat /proc/walios-disk | grep -i -E "compact|gen" | tr "\\n" ";"`, 300000);
  k = await restart(k);
  r = await run(k, `cd /root/hl && stat -c "%n %h %i" f g2 | tr "\\n" ";"`);
  { const [a, ia] = ino(r.out, 'f'), [b, ib] = ino(r.out, 'g2');
    C.check('after heavy churn (compactions): still linked', a === '2' && b === '2' && ia === ib, show(r)); }

  // the other name deleted: back to one link, in the next kernel too
  r = await run(k, `cd /root/hl && rm f && stat -c "%h" g2`);
  k = await restart(k);
  r = await run(k, `cd /root/hl && stat -c "%h" g2; echo "G2=$(cat g2 | tr '\\n' ,)"; ls`);
  C.check('a deleted name: nlink 1 after a restart, the bytes kept', /^1$/m.test(r.out) && /G2=a,b,c,d,/.test(r.out) && !/(^|\s)f(\s|$)/.test(r.out.replace(/G2=.*/, '')), show(r));
  await rig.call('terminate', k);
} catch (e) { C.check('no exception', false, e.stack || String(e)); }
await rig.close();
console.log(`${C.passed} passed, ${C.failed} failed`); process.exit(C.failed ? 1 : 0);
