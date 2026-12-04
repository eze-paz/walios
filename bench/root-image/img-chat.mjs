// The disk image as the app uses it: chat folders (diskPrefix), multi-folder chats (diskWritable),
// host file operations, change reports, and the migration of a plain-OPFS workspace.
//   node img-chat.mjs <kernel dir> [phases: n,w,o,r | g]      (g needs a fresh profile: run it alone)
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const { startRig, checker } = await import(pathToFileURL(process.env.RIG_LIB || 'C:/w/sp-img/tests/walios/_rig-img.mjs').href);
const PROD = process.env.PROD || 'C:/w/bench-ri/prod';
const route = (rel, req, res, h) => { let f = null;
  if (rel.startsWith('walios/')) f = path.join(PROD, rel.slice(7));
  const km = /^k\/[A-Za-z0-9_-]+\/(.+)$/.exec(rel);
  if (km && !/^(wali-worker|wali-proc-worker|opfs-worker|wisp-worker)\.js$/.test(km[1])) f = path.join(PROD, km[1]);
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  res.writeHead(200, { ...h, 'content-type': /\.js$/.test(f) ? 'text/javascript' : /\.wasm$/.test(f) ? 'application/wasm' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res); return true; };
const PH = (process.argv[3] || 'n,w,o,r').split(',');
const C = checker();
const rig = await startRig({ kernels: { K: process.argv[2] }, route, nocoi: !!process.env.NOCOI });
let kn = 0;
const boot = async () => { const id = 'k' + (++kn); await rig.call('boot', id, { opfs: true, scope: 'sandpie', base: '/k/K/' }); return id; };
const IMG = (o) => Object.assign({ disk: '/root', opfs: '/root/sandpie' }, o || {});
const clean = (s) => String(s || '').replace(/\[host\] (OPFS lazily|loaded|engine)[^\n]*\n/g, '');
const run = async (id, c, o) => { const r = await rig.call('run', id, c, 120000, IMG(o)); r.err = clean(r.err); return r; };
const fsop = (id, m) => rig.call('fsop', id, Object.assign({ disk: '/root', opfs: '/root/sandpie' }, m));
const show = (r) => JSON.stringify(r.out) + ' ' + r.err.slice(0, 400);
try {
  if (PH.includes('n')) {
    console.log('== n: a chat sees only its folder (and the home dotfolders)');
    const A = await boot(), B = await boot();
    let r = await run(A, 'set -e; rm -rf /root/proj /root/other; mkdir -p /root/proj/a /root/other /root/.ssh; echo x > /root/proj/a/x.txt; echo key > /root/.ssh/id; echo y > /root/other/y; echo deep > /root/proj/a/.ssh-not-home');
    C.check('setup in the whole-workspace kernel', r.code === 0, show(r));
    const PA = { diskPrefix: 'proj/a', opfs: undefined };   // a chat folder's kernel does not see the app's store
    r = await run(B, 'ls -A /root | sort | tr "\\n" " "; cat /root/x.txt /root/.ssh/id', PA);
    C.check('the chat kernel shows its folder as /root, plus ~/.ssh', r.out === '.ssh .ssh-not-home x.txt x\nkey\n', show(r));
    r = await run(B, 'test -e /root/other || test -e /root/proj || echo hidden', PA);
    C.check('nothing outside its folder', r.out === 'hidden\n', show(r));
    r = await run(B, 'echo new > /root/new.txt; mkdir -p /root/sub; echo s > /root/sub/s; echo k2 > /root/.ssh/k2', PA);
    r = await run(A, 'cat /root/proj/a/new.txt /root/proj/a/sub/s /root/.ssh/k2');
    C.check('its writes land in the folder (and ~/.ssh at the workspace root)', r.out === 'new\ns\nk2\n', show(r));
    r = await run(A, 'mv /root/other/y /root/proj/a/y');
    r = await run(B, 'cat /root/y', PA);
    C.check('a file moved into the folder from outside it arrives with its bytes', r.out === 'y\n', show(r));
    r = await run(A, 'mv /root/proj/a/y /root/other/y2');
    r = await run(B, 'test -e /root/y || echo gone', PA);
    C.check('a file moved out of the folder leaves the chat', r.out === 'gone\n', show(r));
    r = await run(A, 'cat /root/other/y2');
    C.check('... and is where it went', r.out === 'y\n', show(r));
    r = await run(B, 'mv /root/new.txt /root/renamed.txt', PA);
    r = await run(A, 'cat /root/proj/a/renamed.txt; test -e /root/proj/a/new.txt || echo old-gone');
    C.check('a rename inside the chat is a rename in the workspace', r.out === 'new\nold-gone\n', show(r));
    // a compaction by the chat kernel keeps what it does not show
    for (let i = 0; i < 4; i++) await run(B, 'head -c 6000000 /dev/urandom > /root/big', PA);   // each run ends with a pass
    await run(B, 'rm /root/big', PA);
    r = await run(B, 'grep compactions /proc/walios-disk', PA);
    C.check('the chat kernel compacted the image', /compactions [1-9]/.test(r.out), show(r));
    r = await run(A, 'cat /root/other/y2 /root/.ssh/id; ls /root/proj/a | sort | tr "\\n" " "');
    C.check('after its compaction, the rest of the workspace is intact', r.out === 'y\nkey\nrenamed.txt sub x.txt ', show(r));
    r = await run(A, 'rm -rf /root/proj');
    r = await run(B, 'ls -A /root | tr "\\n" " "', PA);
    C.check('its folder removed elsewhere: the chat sees an empty /root (but ~/.ssh)', r.out === '.ssh ', show(r));
    await rig.call('terminate', A); await rig.call('terminate', B);
  }
  if (PH.includes('w')) {
    console.log('== w: a multi-folder chat saves only inside its folders');
    const A = await boot(), M = await boot();
    await run(A, 'rm -rf /root/w1 /root/w2 /root/ro; mkdir -p /root/w1 /root/w2 /root/ro; echo keep > /root/ro/keep');
    const MW = { diskWritable: ['w1', 'w2'] };
    let r = await run(M, 'echo a > /root/w1/a; echo b > /root/w2/b; echo bad > /root/ro/bad; rm /root/ro/keep; cat /root/ro/bad', MW);
    C.check('it can write anywhere in its own session', r.code === 0 && r.out === 'bad\n', show(r));
    C.check('... and is told what was not saved', /not saved: \d+ change/.test(r.err), r.err);
    r = await run(A, 'cat /root/w1/a /root/w2/b /root/ro/keep; test -e /root/ro/bad || echo nobad');
    C.check('only its folders\' changes reach the workspace', r.out === 'a\nb\nkeep\nnobad\n', show(r));
    await run(A, 'echo later > /root/w1/later');
    r = await run(M, 'cat /root/w1/later', MW);
    C.check('it still sees other chats\' changes', r.out === 'later\n', show(r));
    await rig.call('terminate', A); await rig.call('terminate', M);
  }
  if (PH.includes('o')) {
    console.log('== o: host file operations');
    const A = await boot();
    await run(A, 'rm -rf /root/o; mkdir -p /root/o/d/e; echo 0123456789 > /root/o/d/f; echo g > /root/o/d/e/g');
    let r = await fsop(A, { op: 'walk', path: '/root/o' });
    const ws = r.ok ? r.entries.sort((a, b) => (a.path < b.path ? -1 : 1)).map((e) => e.path + ':' + e.type).join(' ') : JSON.stringify(r);
    C.check('walk lists the whole tree', ws === 'd:dir d/e:dir d/e/g:file d/f:file', ws);
    r = await fsop(A, { op: 'read', path: '/root/o/d/f', offset: 3, length: 4 });
    C.check('read a range', r.ok && r.text === '3456', JSON.stringify(r));
    r = await fsop(A, { op: 'rm', path: '/root/o/d' });
    C.check('rm of a non-empty folder needs recursive', !r.ok && /ENOTEMPTY/.test(r.error), JSON.stringify(r));
    r = await fsop(A, { op: 'mv', path: '/root/o/d', to: '/root/o/d2' });
    C.check('mv a folder', r.ok, JSON.stringify(r));
    r = await run(A, 'cat /root/o/d2/f /root/o/d2/e/g; test -e /root/o/d || echo nod');
    C.check('... the kernel sees it moved', r.out === '0123456789\ng\nnod\n', show(r));
    r = await fsop(A, { op: 'write', path: '/root/o/new/deep.txt', text: 'hi', mtime: 1500000000000 });
    r = await run(A, 'cat /root/o/new/deep.txt; stat -c %Y /root/o/new/deep.txt');
    C.check('write makes parents and keeps the given mtime', r.out === 'hi1500000000\n', show(r));
    r = await fsop(A, { op: 'mv', path: '/root/o/d2/f', to: '/root/o/new/deep.txt' });
    C.check('mv onto an existing name needs overwrite', !r.ok && /EEXIST/.test(r.error), JSON.stringify(r));
    r = await fsop(A, { op: 'rm', path: '/root' });
    C.check('the workspace itself cannot be removed', !r.ok, JSON.stringify(r));
    r = await fsop(A, { op: 'write', path: '/root/sandpie/x', text: 'x' });
    C.check('sandpie/ is not on the image', !r.ok && /EXDEV/.test(r.error), JSON.stringify(r));
    r = await fsop(A, { op: 'rm', path: '/root/o', recursive: true });
    C.check('rm -r', r.ok, JSON.stringify(r));
    await rig.call('terminate', A);
  }
  if (PH.includes('r')) {
    console.log('== r: change reports');
    const A = await boot();
    await run(A, 'mkdir -p /root/rp; echo 1 > /root/rp/one; echo 2 > /root/rp/two');
    await rig.call('events', A);
    await run(A, 'echo 3 >> /root/rp/one; rm /root/rp/two; mv /root/rp/one /root/rp/uno');
    const ev = (await rig.call('events', A)).filter((e) => e.t === 'disk-changed');
    const ch = new Set(ev.flatMap((e) => e.ch)), rm = new Set(ev.flatMap((e) => e.rm));
    C.check('changed and removed paths are reported, workspace-relative', ch.has('rp/uno') && rm.has('rp/two') && rm.has('rp/one'), JSON.stringify(ev));
    await run(A, 'rm -rf /root/rp');
    await rig.call('terminate', A);
  }
  if (PH.includes('g')) {
    console.log('== g: a plain-OPFS workspace moves into a new image');
    const seeded = await rig.page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const put = async (rel, text) => { const ps = rel.split('/'); let d = root; for (const s of ps.slice(0, -1)) d = await d.getDirectoryHandle(s, { create: true }); const w = await (await d.getFileHandle(ps.at(-1), { create: true })).createWritable(); await w.write(text); await w.close(); return (await (await d.getFileHandle(ps.at(-1))).getFile()).lastModified; };
      const lm = await put('docs/a.txt', 'alpha');
      await put('bin/run.sh', '#!/bin/sh\necho ran\n');
      await put('link', 'docs/a.txt');
      await put('b\uf05cs.txt', 'backslash');
      await put('empty/.keep', '');
      await put('sandpie/keep.txt', 'app');
      await put('.sandpie-cloudcache/c', 'cache');
      await put('.walios-mv-123', 'leftover');
      await new Promise((res) => { const q = indexedDB.open('walios-fsmeta', 1); q.onupgradeneeded = () => q.result.createObjectStore('modes');
        q.onsuccess = () => { const tx = q.result.transaction('modes', 'readwrite'), s = tx.objectStore('modes');
          s.put(0o755, 'bin/run.sh'); s.put(0o120777, 'link'); s.put([1234567000, lm], '\u0000mt:docs/a.txt'); s.put([1000, 1000], '\u0000ow:docs'); s.put(0o700, 'docs');
          tx.oncomplete = () => { q.result.close(); res(); }; }; });
      return true;
    });
    C.check('seeded a plain-OPFS workspace', seeded === true);
    const MIG = { diskMigrate: { skip: ['.sandpie-cloudcache', 'sandpie_config.json'] } };
    const A = await boot();
    let r = await run(A, 'cat /root/docs/a.txt; echo; stat -c "%a %Y" /root/docs/a.txt; stat -c "%a %u" /root/docs; stat -c %a /root/bin/run.sh; /root/bin/run.sh; readlink /root/link; cat "/root/b\\s.txt"; echo; test -d /root/empty && echo emptydir; cat /root/sandpie/keep.txt; echo; ls -A /root | sort | tr "\\n" " "', MIG);
    C.check('files, modes, mtimes, owners, symlinks and odd names came across', r.out === 'alpha\n644 1234567\n700 1000\n755\nran\ndocs/a.txt\nbackslash\nemptydir\napp\n.ssh b\\s.txt bin docs empty link sandpie ' || r.out === 'alpha\n644 1234567\n700 1000\n755\nran\ndocs/a.txt\nbackslash\nemptydir\napp\nb\\s.txt bin docs empty link sandpie ', show(r));
    C.check('it said so', /moved into the disk image: \d+ files/.test(r.err), r.err);
    const top = await rig.call('opfsList', '');
    C.check('the originals are still there', top.includes('docs') && top.includes('bin'), JSON.stringify(top));
    r = await fsop(A, { op: 'state' });
    C.check('state: image on, migrated', r.ok && r.image && r.migrated && r.migrated.files >= 5, JSON.stringify(r));
    await run(A, 'echo changed > /root/docs/a.txt');
    const B = await boot();
    r = await run(B, 'cat /root/docs/a.txt', MIG);
    C.check('a second kernel does not migrate again (keeps the image\'s newer bytes)', r.out === 'changed\n' && !/moved into/.test(r.err), show(r));
    await rig.call('terminate', A); await rig.call('terminate', B);
    // a migration that stopped half way runs again; a too-large workspace stays on the bridge
    const L = await boot();
    r = await run(L, 'ls /root | head -3', { diskStore: '.img-big', diskMigrate: { skip: ['.sandpie-cloudcache', '.walios-image'], max: 10 } });
    r = await fsop(L, { op: 'state', diskStore: '.img-big' });
    C.check('too large: the host is told to keep the bridge', r.ok && r.image === false && r.legacy && r.legacy.bytes > 10, JSON.stringify(r));
  }
} finally { await rig.close(); }
console.log(`\n${C.passed} passed, ${C.failed} failed`);
process.exit(C.failed ? 1 : 0);
