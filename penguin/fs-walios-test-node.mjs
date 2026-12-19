// The walios file devices without a browser (Node, Penguin's stand-in for OPFS): node fs-walios-test-node.mjs
// Two "kernels" share one disk image; the second sees what the first saved, in walios's format, and the host's file operations work.
import { install } from './t-fs-fake.js';
install();
const { waliosImageBackend } = await import('./fs-walios-image.js');
let ok = 0, bad = 0;
const check = (c, what) => { if (c) ok++; else { bad++; console.log('FAIL ' + what); } };
const segs = (s) => [new TextEncoder().encode(s)];
const readAll = (b, n) => { const a = b.attr(n), buf = new Uint8Array(a.size); b.read(n, 0, [buf]); return new TextDecoder().decode(buf); };
const out = [];
const k1 = waliosImageBackend({ emit: (m) => out.push(m) });
const run = { disk: '/root', diskStore: '.walios-image', opfs: '/root/app' };
const r1 = await k1.call('mount', run);
check(r1.mounted, 'first mount ' + JSON.stringify(r1) + ' ' + JSON.stringify(out));
const ctx = { uid: 0, gid: 0 };
const a = k1.mknod(k1.root, 'a.txt', 0o100600, 0, ctx); k1.write(a, 0, segs('hello'));
const d = k1.mkdir(k1.root, 'dir', 0o750, ctx);
const b = k1.mknod(d, 'b.txt', 0o100644, 0, { uid: 1000, gid: 1000 }); k1.write(b, 0, segs('second'));
k1.symlink(d, 'ln', '../a.txt', ctx);
k1.link(a, d, 'hard');
k1.rename(d, 'b.txt', k1.root, 'c.txt', 0);
check(k1.lookup(k1.root, 'app') !== null, 'bridge mount point exists');
await k1.call('runEnd');
const k2 = waliosImageBackend({ emit: (m) => out.push(m) });
const r2 = await k2.call('mount', run);
check(r2.mounted, 'second mount');
const a2 = k2.lookup(k2.root, 'a.txt'); check(a2 && readAll(k2, a2) === 'hello', 'a.txt contents');
check(a2 && (k2.attr(a2).mode & 0o7777) === 0o600, 'a.txt mode');
const d2 = k2.lookup(k2.root, 'dir'); check(d2 && (k2.attr(d2).mode & 0o7777) === 0o750, 'dir mode');
const c2 = k2.lookup(k2.root, 'c.txt'); check(c2 && readAll(k2, c2) === 'second' && k2.attr(c2).uid === 1000, 'renamed file, owner');
check(d2 && k2.lookup(d2, 'b.txt') === null, 'old name gone');
const l2 = d2 && k2.lookup(d2, 'ln'); check(l2 && k2.readlink(l2) === '../a.txt', 'symlink');
const h2 = d2 && k2.lookup(d2, 'hard'); check(h2 && h2 === a2 && k2.attr(a2).nlink === 2, 'hard link is one inode');
check(k2.lookup(k2.root, 'app') !== null && !k2.list(k2.root).some((e) => e.name === 'zzz'), 'listing');
// the host's operations (sandpie's read_file / write_file)
const w = await k2.call('fsop', { id: 1, op: 'write', path: '/root/notes/x.md', data: new TextEncoder().encode('from the app').buffer });
check(w.ok, 'fsop write ' + JSON.stringify(w));
const x2 = k2.lookup(k2.lookup(k2.root, 'notes'), 'x.md'); check(x2 && readAll(k2, x2) === 'from the app', 'fsop write seen by Linux');
const rd = await k1.call('fsop', { id: 2, op: 'read', path: '/root/notes/x.md' });
check(rd.ok && new TextDecoder().decode(rd.data) === 'from the app', 'fsop read in the other kernel ' + JSON.stringify(rd).slice(0, 200));
const st = await k1.call('fsop', { id: 3, op: 'state' });
check(st.ok && st.image === false && st.migrated === null, 'state without migration ' + JSON.stringify(st));
const ls = await k1.call('fsop', { id: 4, op: 'list', path: '/root' });
check(ls.ok && ls.entries.some((e) => e.name === 'c.txt'), 'fsop list');
// a change by the other kernel reaches this one at its next pass
k1.unlink(k1.root, 'c.txt'); await k1.call('runEnd');
await k2.call('sync'); check(k2.lookup(k2.root, 'c.txt') === null, 'delete reaches the other kernel');
// ---- the bridge: walios's own opfs-worker.js, unchanged ----
const { Worker } = await import('node:worker_threads');
const { waliosBridgeBackend } = await import('./fs-walios-bridge.js');
const ow = new Worker(new URL('./fs-walios-test-opfsw.mjs', import.meta.url));
const owMsgs = []; let ready;
const readyP = new Promise((r) => { ready = r; });
ow.on('message', (m) => { owMsgs.push(m); if (m && m.ready) ready(m); });
await new Promise((r) => ow.once('message', r));
const sab = new SharedArrayBuffer(32 + (1 << 20));
ow.postMessage({ t: 'host-cfg', appDir: 'app' });
ow.postMessage({ t: 'sab', sab, scope: '' });
await readyP;
const ev = [];
const br = waliosBridgeBackend({ emit: (m) => ev.push(m) });
br.call('sab', { sab, scope: '' }); br.call('hostCfg', { appDir: 'app', privateDirs: ['/root/app/secrets'] }); br.call('run', { opfs: '/root', opfsHidden: ['.mnt'] });
const R = br.root;
const f = br.mknod(R, 'hello.txt', 0o100644, 0, ctx); br.write(f, 0, segs('hi there')); br.flush(f);
check(readAll(br, br.lookup(R, 'hello.txt')) === 'hi there', 'bridge write+read');
const app = br.mkdir(R, 'app', 0o755, ctx); const sec = br.mkdir(app, 'secrets', 0o755, ctx);
const key = br.mknod(sec, 'id', 0o100600, 0, ctx); br.write(key, 0, segs('k')); br.flush(key);
check((br.attr(br.lookup(sec, 'id')).mode & 0o7777) === 0o600, 'privateDirs 0600');
let err = null; try { await br.unlink(app, 'x'); } catch (e) { err = e.code; }
check(err === 'EPERM', 'app folder protected: ' + err);
check(ev.some((m) => m.t === 'out' && /refusing to delete/.test(m.s)), 'protection note');
const allow = br.mknod(R, '.allow-app-delete', 0o100644, 0, ctx); br.flush(allow);
err = null; try { await br.unlink(sec, 'id'); } catch (e) { err = e.code; }
check(err === null, 'override file lets the delete through: ' + err);
br.mkdir(R, '.mnt', 0o755, ctx);
check(!br.list(R).some((e) => e.name === '.mnt') && br.lookup(R, '.mnt'), 'opfsHidden');
br.symlink(R, 'ln', 'hello.txt', ctx); check(br.readlink(br.lookup(R, 'ln')) === 'hello.txt', 'bridge symlink');
br.setattr(f, { mode: 0o700 }); check((br.attr(br.lookup(R, 'hello.txt')).mode & 0o7777) === 0o700, 'chmod');
await br.rename(R, 'hello.txt', R, 'moved.txt', 0); check(br.lookup(R, 'hello.txt') === null && readAll(br, br.lookup(R, 'moved.txt')) === 'hi there', 'rename');
check((br.attr(br.lookup(R, 'moved.txt')).mode & 0o7777) === 0o700, 'mode follows the rename');
{ const a = br.mknod(R, 'la', 0o100644, 0, ctx); br.write(a, 0, segs('L')); br.flush(a); br.link(a, R, 'lb');
  const at = () => { const x = br.attr(a); return (x.mode & 0o7777).toString(8) + ',' + x.nlink + ',' + x.uid; };
  const s1 = at(); br.setattr(a, { mode: 0o201 }); const s2 = at(); br.setattr(a, { uid: 65534, gid: 65533 }); const s3 = at();
  const b = br.lookup(R, 'lb'); const s4 = b && br.attr(b).nlink;
  check(s1 === '644,2,0' && s2 === '201,2,0' && s3 === '201,2,65534' && s4 === 2, 'hard link on the bridge keeps nlink 2 through chmod and chown: ' + [s1, s2, s3, s4]); }
{ const a = br.mknod(R, 'suid', 0o100644, 0, ctx); br.flush(a); br.setattr(a, { uid: 65534, gid: 65533 }); br.setattr(a, { mode: 0o6555 });
  const m1 = (br.attr(a).mode & 0o7777).toString(8); br.setattr(a, { uid: 65534, gid: 65532, killPriv: true }); const m2 = (br.attr(br.lookup(R, 'suid')).mode & 0o7777).toString(8);
  check(m1 === '6555' && m2 === '555', 'chown (killPriv from Linux) drops setuid/setgid on the bridge: ' + m1 + ' ' + m2); }
br.call('run', { opfs: '/root', opfsWritable: ['w'] });
err = null; try { br.mknod(R, 'nope', 0o100644, 0, ctx); } catch (e) { err = e.code; } check(err === 'EROFS', 'opfsWritable: ' + err);
br.call('runEnd');
// a scoped bridge whose OPFS folder is not there yet: empty, and the first file makes it
const sab2 = new SharedArrayBuffer(32 + (1 << 20)); ow.postMessage({ t: 'sab', ch: 1, sab: sab2, scope: 'fresh' }); await new Promise((r) => setTimeout(r, 200));
const b2 = waliosBridgeBackend({ emit: () => {} }); b2.call('sab', { sab: sab2, scope: 'fresh' }); b2.call('run', { opfs: '/root/fresh' });
check(b2.list(b2.root).filter((e) => e.name !== '.ssh').length === 0, 'fresh scope lists empty');
const nf = b2.mknod(b2.root, 'first.txt', 0o100644, 0, ctx); b2.write(nf, 0, segs('one')); b2.flush(nf);
br.call('run', { opfs: '/root' }); const fd = br.lookup(R, 'fresh');
check(!!fd && readAll(br, br.lookup(fd, 'first.txt')) === 'one', 'first file made the scope folder');
console.log(ok + ' ok, ' + bad + ' failed');
console.log((await k2.call('stat')).split('\n').filter((l) => /^(file|bytes|entries|passes|records|errors|last_error)/.test(l)).join('; '));
ow.terminate(); process.exit(bad ? 1 : 0);
