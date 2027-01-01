// Package bundles unpacked straight to the browser's disk (tarToDisk): the files a program sees are byte for byte the
// bundle's, on the visit that unpacks them and on the next; writing to one never reaches the stored copy.
//   node tests/e2e/e2e-tar-disk.mjs   (BROWSER=chromium|firefox|webkit)
import zlib from 'node:zlib'; import crypto from 'node:crypto';
import { startRig } from '../lib/lib-kernel-rig.mjs';
const oct = (n, w) => n.toString(8).padStart(w - 1, '0') + '\0';
const hdr = (name, size, type, link = '', mode = 0o644) => { const h = Buffer.alloc(512); h.write(name.slice(0, 100), 0); h.write(oct(mode, 8), 100); h.write(oct(0, 8), 108); h.write(oct(0, 8), 116); h.write(oct(size, 12), 124); h.write(oct(1700000000, 12), 136); h.fill(32, 148, 156); h.write(type, 156); h.write(link, 157); h.write('ustar\0' + '00', 257); let s = 0; for (const b of h) s += b; h.write(oct(s, 7) + ' ', 148); return h; };
const pad = (b) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]), rnd = (n, k) => { const out = []; for (let i = 0; i * 32 < n; i++) out.push(crypto.createHash('sha256').update(k + ':' + i).digest()); return Buffer.concat(out).subarray(0, n); };
const longName = 'd/' + 'n'.repeat(130) + '.bin', F = { 'd/big.bin': rnd(3000001, 'big'), 'd/small.txt': Buffer.from('small\n'), 'd/empty': Buffer.alloc(0), 'd/edge.bin': rnd(4096, 'edge'), [longName]: rnd(700001, 'long') };
const parts = [hdr('d/', 0, '5', '', 0o755)]; for (const [n, b] of Object.entries(F)) { if (n.length > 100) { const l = Buffer.from(n + '\0'); parts.push(hdr('././@LongLink', l.length, 'L'), pad(l)); } parts.push(hdr(n, b.length, '0'), pad(b)); }
parts.push(hdr('d/hard.bin', 0, '1', 'd/edge.bin'), hdr('d/sym', 0, '2', 'big.bin'), hdr('d/big2.sh', 9, '0', '', 0o755), pad(Buffer.from('echo hey\n')), Buffer.alloc(1024));
const gz = zlib.gzipSync(Buffer.concat(parts)), sha = (b) => crypto.createHash('sha1').update(b).digest('hex');
const rig = await startRig({ persist: true }), pg = rig.page; let bad = 0, n = 0; const ok = (w, c, x = '') => { n++; if (!c) bad++; console.log((c ? 'ok   ' : 'FAIL ') + w + (c ? '' : ' ' + x)); };
await pg.context().route('**/t-bundle.tar.gz', (r) => r.fulfill({ body: gz, headers: { 'content-type': 'application/octet-stream', etag: '"one"', 'cross-origin-resource-policy': 'cross-origin', 'access-control-allow-origin': '*' } }));
const want = [['d/big.bin', F['d/big.bin']], ['d/sym', F['d/big.bin']], ['d/small.txt', F['d/small.txt']], ['d/empty', F['d/empty']], ['d/edge.bin', F['d/edge.bin']], ['d/hard.bin', F['d/edge.bin']], [longName, F[longName]]];
for (const v of ['first', 'second']) {
  await pg.evaluate(async (id) => { await RIG.boot(id, {}); }, v);
  const m = await pg.evaluate(async (id) => { const w = RIG.K.get(id).w; return new Promise((r) => { const f = (e) => { if (e.data.t === 'tar-mounted') { w.removeEventListener('message', f); r(e.data); } }; w.addEventListener('message', f); w.postMessage({ t: 'mount-tar', url: location.origin + '/t-bundle.tar.gz', prefix: '/pk' }); }); }, v);
  ok(v + ': mounted', m.ok, JSON.stringify(m));
  const sh = async (c) => (await pg.evaluate(([id, c]) => RIG.run(id, c, 60000), [v, c]));
  const r = await sh('cd /pk; sha1sum ' + want.map((x) => x[0]).join(' ') + '; ls -l d/big2.sh | cut -c1-10; sh d/big2.sh; grep disk_tars /proc/walios-mem');
  for (const [f, b] of want) ok(v + ': ' + f.slice(0, 20), r.out.includes(sha(b) + '  ' + f), r.out + r.err);
  ok(v + ': mode and run', r.out.includes('-rwxr-xr-x') && r.out.includes('hey'), r.out);
  const t = await sh('cd /pk; stat -c %Y d d/big.bin d/small.txt d/empty d/hard.bin d/big2.sh; find d -type l -newer d/empty | wc -l');
  ok(v + ': files and folders keep the times of the tar', t.out === '1700000000\n'.repeat(6) + '0\n', t.out + t.err);
  ok(v + ': on disk, ' + (v === 'first' ? 'unpacked there' : 'not unpacked again'), /disk_tars [1-9]\d* replays [1-9]/.test(r.out), r.out);
  const w = await sh('cd /pk/d; echo more >> edge.bin; echo x > small.txt; rm big.bin; wc -c < edge.bin; cat small.txt; sha1sum hard.bin; ls | wc -l');
  ok(v + ': written copies are private', w.out.startsWith('4101\nx\n' + sha(F['d/edge.bin'])), w.out + w.err);
  await pg.evaluate((id) => RIG.terminate(id), v);
}
console.log(`${n - bad} of ${n} passed`); await rig.close(); process.exit(bad ? 1 : 0);
