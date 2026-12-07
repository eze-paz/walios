// Conformance suite for the walios-vfs contract. Runs against ANY provider:
//   import { runSuite } from './conformance.mjs';
//   const r = await runSuite(() => new SomeProvider(), console);
// r = { pass, fail, skipped, results }. Exit nonzero on any fail. A provider
// that claims a capability must pass its tests; unclaimed capabilities skip.
import { E, VfsError, checkCapabilities, RDONLY, WRONLY, RDWR, CREAT, EXCL, TRUNC, APPEND } from './protocol.mjs';

const enc = (s) => new TextEncoder().encode(s);
const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export async function runSuite(newProvider, log = console) {
  const results = [];
  // Every provider a test makes is disposed when the test ends (if the provider has a
  // dispose(): workers, OPFS scopes), so a run never leaks one per test.
  let live = [];
  const makeProvider = () => { const p = newProvider(); live.push(p); return p; };
  const disposeLive = async () => {
    const ps = live; live = [];
    for (const p of ps) { if (p && typeof p.dispose === 'function') { try { await p.dispose(); } catch (_) {} } }
  };
  const t = async (name, fn) => {
    const before = results.length;   // a test that skip()s itself records the skip, not a pass
    try { await fn(); if (results.length === before) results.push({ name, pass: true }); }
    catch (e) { results.push({ name, pass: false, detail: String((e && e.message) || e) }); }
    finally { await disposeLive(); }
  };
  const skip = (name, why) => results.push({ name, pass: null, skipped: why });
  const expectErrno = async (errno, fn) => {
    try { await fn(); } catch (e) {
      if (e instanceof VfsError && e.errno === errno) return;
      throw new Error('wrong error: expected errno ' + errno + ', got ' + String((e && e.message) || e));
    }
    throw new Error('expected errno ' + errno + ', command succeeded');
  };

  // -- capabilities honesty -------------------------------------------------
  let caps = null, p0 = makeProvider();
  try { caps = await p0.capabilities(); } catch (_) {}
  const { ok, missing } = checkCapabilities(caps);
  await t('capabilities: essential set declared', async () => {
    if (!ok) throw new Error('missing essential capabilities: ' + missing.join(', '));
  });
  const has = (k) => !!(caps && caps[k]);

  await t('create, write, read roundtrip', async () => {
    const p = makeProvider();
    const fd = await p.open('/a.txt', CREAT | RDWR);
    await p.write(fd, 0, enc('hello walios'));
    await p.close(fd);
    const fd2 = await p.open('/a.txt', RDONLY);
    const b = await p.read(fd2, 0, 64);
    await p.close(fd2);
    if (String.fromCharCode(...b) !== 'hello walios') throw new Error('content mismatch');
  });

  await t('range read at offset; short read at EOF', async () => {
    const p = makeProvider();
    const fd = await p.open('/r.bin', CREAT | RDWR);
    await p.write(fd, 0, enc('0123456789'));
    const mid = await p.read(fd, 3, 4);
    if (String.fromCharCode(...mid) !== '3456') throw new Error('offset read wrong');
    const tail = await p.read(fd, 8, 100);
    if (tail.length !== 2 || String.fromCharCode(...tail) !== '89') throw new Error('EOF short read wrong: ' + tail.length);
    const past = await p.read(fd, 100, 10);
    if (past.length !== 0) throw new Error('read past EOF should be empty');
    await p.close(fd);
  });

  await t('write at offset overwrites middle bytes', async () => {
    const p = makeProvider();
    const fd = await p.open('/m.bin', CREAT | RDWR);
    await p.write(fd, 0, enc('AAAAABBBBB'));
    await p.write(fd, 3, enc('xx'));
    await p.close(fd);
    const fd2 = await p.open('/m.bin', RDONLY);
    const b = await p.read(fd2, 0, 64);
    await p.close(fd2);
    if (String.fromCharCode(...b) !== 'AAAxxBBBBB') throw new Error('overwrite wrong: ' + String.fromCharCode(...b));
  });

  await t('truncate: shrink zeroes tail, extend reads as zeros', async () => {
    const p = makeProvider();
    const fd = await p.open('/t.bin', CREAT | RDWR);
    await p.write(fd, 0, enc('0123456789'));
    await p.ftruncate(fd, 4);
    await p.ftruncate(fd, 6);
    const b = await p.read(fd, 0, 64);
    await p.close(fd);
    if (String.fromCharCode(...b) !== '0123' + String.fromCharCode(0, 0)) throw new Error('truncate wrong');
  });

  await t('O_CREAT|O_EXCL is an atomic lock: second acquire fails EEXIST', async () => {
    const p = makeProvider();
    await p.mkdir('/repo.git');   // POSIX: O_CREAT needs the parent dir to exist (git mkdirs first)
    const fd = await p.open('/repo.git/index.lock', CREAT | WRONLY | EXCL);
    await expectErrno(E.EEXIST, () => p.open('/repo.git/index.lock', CREAT | WRONLY | EXCL));
    await p.close(fd);
    await p.unlink('/repo.git/index.lock');                       // release
    const fd2 = await p.open('/repo.git/index.lock', CREAT | WRONLY | EXCL);  // reacquire ok
    await p.close(fd2);
  });

  await t('open without CREAT on missing file: ENOENT', async () => {
    const p = makeProvider();
    await expectErrno(E.ENOENT, () => p.open('/missing.txt', RDONLY));
    await expectErrno(E.ENOENT, () => p.open('/missing.txt', WRONLY));
  });

  await t('wrong-mode fd: read on WRONLY / write on RDONLY → EBADF', async () => {
    const p = makeProvider();
    const w = await p.open('/w.bin', CREAT | WRONLY);
    await expectErrno(E.EBADF, () => p.read(w, 0, 4));
    await p.close(w);
    const r = await p.open('/w.bin', RDONLY);
    await expectErrno(E.EBADF, () => p.write(r, 0, enc('x')));
    await p.close(r);
  });

  await t('bad fd → EBADF', async () => {
    const p = makeProvider();
    await expectErrno(E.EBADF, () => p.read(9999, 0, 4));
    await expectErrno(E.EBADF, () => p.close(9999));
  });

  await t('stat: file vs dir types, honest ENOENT', async () => {
    const p = makeProvider();
    const fd = await p.open('/f.txt', CREAT | RDWR);
    await p.write(fd, 0, enc('12345'));
    await p.close(fd);
    await p.mkdir('/d');
    const f = await p.stat('/f.txt'), d = await p.stat('/d');
    if (f.type !== 'file' || f.size !== 5) throw new Error('file stat wrong: ' + JSON.stringify(f));
    if (d.type !== 'dir') throw new Error('dir stat wrong');
    await expectErrno(E.ENOENT, () => p.stat('/nope'));
  });

  await t('directories: mkdir/readdir/EEXIST/ENOTEMPTY/ENOTDIR/EISDIR', async () => {
    const p = makeProvider();
    await p.mkdir('/d');
    await expectErrno(E.EEXIST, () => p.mkdir('/d'));
    const fd = await p.open('/d/inner.txt', CREAT | RDWR);
    await p.write(fd, 0, enc('x'));
    await p.close(fd);
    const names = await p.readdir('/d');
    if (names.join(',') !== 'inner.txt') throw new Error('readdir wrong: ' + names);
    await expectErrno(E.ENOTEMPTY, () => p.rmdir('/d'));
    await expectErrno(E.ENOTDIR, () => p.rmdir('/d/inner.txt'));
    await expectErrno(E.EISDIR, () => p.unlink('/d'));
    await expectErrno(E.ENOTDIR, () => p.readdir('/d/inner.txt'));
    await p.unlink('/d/inner.txt');
    await p.rmdir('/d');
    await expectErrno(E.ENOENT, () => p.stat('/d'));
  });

  await t('rename replaces atomically: destination is exactly old or exactly new', async () => {
    const p = makeProvider();
    const a = await p.open('/a.tmp', CREAT | RDWR);
    await p.write(a, 0, enc('NEW-CONTENT'));
    await p.close(a);
    const b = await p.open('/b.ref', CREAT | RDWR);
    await p.write(b, 0, enc('OLD-CONTENT'));
    await p.close(b);
    await p.rename('/a.tmp', '/b.ref');            // Git's ref publication
    const s = await p.stat('/b.ref');
    if (s.size !== 11) throw new Error('replaced size wrong: ' + s.size);
    const fd = await p.open('/b.ref', RDONLY);
    const got = await p.read(fd, 0, 64);
    await p.close(fd);
    if (String.fromCharCode(...got) !== 'NEW-CONTENT') throw new Error('replace wrong');
    await expectErrno(E.ENOENT, () => p.stat('/a.tmp'));
  });

  await t('rename: missing source ENOENT, file→dir EISDIR, dir→file ENOTDIR, dir onto non-empty ENOTEMPTY', async () => {
    const p = makeProvider();
    await expectErrno(E.ENOENT, () => p.rename('/nope', '/x'));
    await p.mkdir('/d1'); await p.mkdir('/d2');
    const fd = await p.open('/d2/f', CREAT | RDWR); await p.close(fd);
    await expectErrno(E.EISDIR, () => p.rename('/d2/f', '/d1'));       // file onto dir
    await expectErrno(E.ENOTDIR, () => p.rename('/d1', '/d2/f'));      // dir onto file
    const fd2 = await p.open('/d1/child', CREAT | RDWR); await p.close(fd2);
    await expectErrno(E.ENOTEMPTY, () => p.rename('/d1', '/d2'));      // dir onto non-empty dir
  });

  await t('rename moves a whole subtree with data intact', async () => {
    const p = makeProvider();
    await p.mkdir('/src');
    const fd = await p.open('/src/obj.pack', CREAT | RDWR);
    const payload = enc('PACKDATA-'.repeat(1000));
    await p.write(fd, 0, payload);
    await p.close(fd);
    await p.rename('/src', '/dst');
    const fd2 = await p.open('/dst/obj.pack', RDONLY);
    const got = await p.read(fd2, 0, payload.length + 10);
    await p.close(fd2);
    if (!eq(got, payload)) throw new Error('subtree data damaged by rename');
    await expectErrno(E.ENOENT, () => p.stat('/src'));
  });

  await t('unicode and nested paths', async () => {
    const p = makeProvider();
    await p.mkdir('/répertoire');
    const fd = await p.open('/répertoire/файл-β.txt', CREAT | RDWR);
    await p.write(fd, 0, enc('unicode ok'));
    await p.close(fd);
    const names = await p.readdir('/répertoire');
    if (names[0] !== 'файл-β.txt') throw new Error('unicode name wrong: ' + names[0]);
  });

  await t('large offsets: sparse write/read far beyond 32-bit range', async () => {
    if (!has('largeOffsets')) return skip('large offsets', 'not declared');
    const p = makeProvider();
    const FAR = 5 * 1024 * 1024 * 1024;   // 5 GiB — beyond any 32-bit truncation
    const fd = await p.open('/big.pack', CREAT | RDWR);
    await p.write(fd, FAR, enc('FAR-AWAY'));
    await p.close(fd);
    const s = await p.stat('/big.pack');
    if (s.size !== FAR + 8) throw new Error('sparse size wrong: ' + s.size);
    const fd2 = await p.open('/big.pack', RDONLY);
    const got = await p.read(fd2, FAR, 8);
    const hole = await p.read(fd2, 0, 16);
    await p.close(fd2);
    if (String.fromCharCode(...got) !== 'FAR-AWAY') throw new Error('far read wrong');
    if (!hole.every((v) => v === 0)) throw new Error('hole should read as zeros');
  });

  await t('shared view: two fds on one path see each other\'s writes', async () => {
    const p = makeProvider();
    const w = await p.open('/shared.bin', CREAT | RDWR);
    const r = await p.open('/shared.bin', RDONLY);
    await p.write(w, 0, enc('visible-now'));
    const got = await p.read(r, 0, 11);
    await p.close(w); await p.close(r);
    if (String.fromCharCode(...got) !== 'visible-now') throw new Error('write not visible to second fd');
  });

  await t('append mode writes at end', async () => {
    const p = makeProvider();
    const fd = await p.open('/log', CREAT | RDWR);
    await p.write(fd, 0, enc('one;'));
    await p.close(fd);
    const fd2 = await p.open('/log', WRONLY | APPEND);
    await p.write(fd2, 0, enc('two'));     // offset ignored in append mode
    await p.close(fd2);
    const fd3 = await p.open('/log', RDONLY);
    const got = await p.read(fd3, 0, 64);
    await p.close(fd3);
    if (String.fromCharCode(...got) !== 'one;two') throw new Error('append wrong: ' + String.fromCharCode(...got));
  });

  await t('fsync succeeds on a writable fd', async () => {
    if (!has('fsync')) return skip('fsync', 'not declared');
    const p = makeProvider();
    const fd = await p.open('/d.bin', CREAT | RDWR);
    await p.write(fd, 0, enc('x'));
    await p.fsync(fd);
    await p.close(fd);
  });

  await t('append on one fd lands after another live fd\'s write; stat sees the live size', async () => {
    const p = makeProvider();
    const w = await p.open('/journal', CREAT | RDWR);
    const a = await p.open('/journal', WRONLY | APPEND);   // opened while the file is still empty
    await p.write(w, 0, enc('abc'));
    await p.write(a, 0, enc('X'));                         // must go to offset 3, not 0
    const s = await p.stat('/journal');
    const got = await p.read(w, 0, 16);
    await p.close(w); await p.close(a);
    if (String.fromCharCode(...got) !== 'abcX') throw new Error('append clobbered: ' + String.fromCharCode(...got));
    if (s.size !== 4) throw new Error('stat size stale while open: ' + s.size);
  });

  await t('concurrent opens of one path share one live view', async () => {
    const p = makeProvider();
    const [x, y] = await Promise.all([p.open('/race', CREAT | RDWR), p.open('/race', CREAT | RDWR)]);
    await p.write(x, 0, enc('same-file'));
    const got = await p.read(y, 0, 16);
    await p.close(x); await p.close(y);
    if (String.fromCharCode(...got) !== 'same-file') throw new Error('second fd sees: ' + String.fromCharCode(...got));
  });

  await t('rename dir onto an EMPTY dir replaces it', async () => {
    const p = makeProvider();
    await p.mkdir('/from'); await p.mkdir('/onto');
    const fd = await p.open('/from/f', CREAT | RDWR); await p.write(fd, 0, enc('kept')); await p.close(fd);
    await p.rename('/from', '/onto');
    const r = await p.open('/onto/f', RDONLY);
    const got = await p.read(r, 0, 8); await p.close(r);
    if (String.fromCharCode(...got) !== 'kept') throw new Error('content lost');
    await expectErrno(E.ENOENT, () => p.stat('/from'));
  });

  await t('rename dir into its own subtree is EINVAL; rename onto itself is a no-op', async () => {
    const p = makeProvider();
    await p.mkdir('/loop');
    const fd = await p.open('/loop/f', CREAT | RDWR); await p.close(fd);
    await expectErrno(E.EINVAL, () => p.rename('/loop', '/loop/sub'));
    await p.rename('/loop', '/loop');
    const names = await p.readdir('/loop');
    if (names.length !== 1 || names[0] !== 'f') throw new Error('tree changed: ' + names.join(','));
  });

  const pass = results.filter((r) => r.pass === true).length;
  const failN = results.filter((r) => r.pass === false).length;
  const skipped = results.filter((r) => r.pass === null).length;
  for (const r of results) {
    if (r.pass === true) log.log('  ok  ' + r.name);
    else if (r.pass === false) log.log('FAIL  ' + r.name + (r.detail ? ' — ' + r.detail : ''));
    else log.log(' skip ' + r.name + ' (' + r.skipped + ')');
  }
  log.log(`\n${pass} passed, ${failN} failed, ${skipped} skipped`);
  return { pass, fail: failN, skipped, results };
}
