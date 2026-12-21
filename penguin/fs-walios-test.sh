# sh fs-walios-test.sh <chromium|firefox|webkit>: walios's files on Penguin (t-fs-walios.sh), two boots in one browser profile,
# against walios's own kernel/opfs-worker.js, copied unchanged to bin/walios-opfs-worker.js (bin/ goes to the Mac with the rest).
cp ../kernel/opfs-worker.js bin/walios-opfs-worker.js || exit 1
export BROWSER=$1 HOOK=./fs-walios-hook.mjs BOOTS=2 STATS=1 BLOCKS=${BLOCKS-4095} TMO=${TMO:-110} OUT=9000 SMALL=1
[ -z "$BLOCKS" ] && unset BLOCKS
export WHEN="async (n, st) => { const r = {}, root = await navigator.storage.getDirectory(), app = await root.getDirectoryHandle('app'), txt = async (d, f) => (await (await d.getFileHandle(f)).getFile()).text();
  if (n === 'b1') { r.opfsB = await txt(app, 'b.txt'); const img = await root.getDirectoryHandle('.walios-image'); r.img = []; for await (const k of img.keys()) r.img.push(k); r.img.sort();
    r.state = await window.__fsop({ op: 'state' }); r.state = { ok: r.state.ok, image: r.state.image };
    const rd = await window.__fsop({ op: 'read', path: '/root/a.txt' }); r.read = rd.ok && new TextDecoder().decode(rd.data);
    const w = await window.__fsop({ op: 'write', path: '/root/from-fsop.txt', data: new TextEncoder().encode('fsop wrote this').buffer }); r.write = w.ok;
    const pw = await (await app.getFileHandle('page.txt', { create: true })).createWritable(); await pw.write('from the page'); await pw.close(); const ps = await (await app.getFileHandle('page.sh', { create: true })).createWritable(); await ps.write('echo hi'); await ps.close(); }
  if (n === 'b2') { const l = await window.__fsop({ op: 'list', path: '/root' }); r.list = l.ok && (l.entries || l.list || []).length;
    await new Promise((res) => { const id = 'ds1'; const t = setInterval(() => { if (window.__ev.some((m) => m.t === 'disk-synced' && m.id === id)) { clearInterval(t); res(); } }, 20); window.__wf.diskSync({ id }); }); r.synced = true;
    r.stat = (await window.__wf.image.call('stat')).split('\\n').filter((l) => /^(file|bytes|entries|passes|records|errors|torn|lazy_reads)/.test(l)).join('; ');
    await new Promise((res) => setTimeout(res, 1500));   // the guest's rm -rf saved
    const ex = await window.__fsop({ op: 'export' }); r.export = { ok: ex.ok, files: ex.files, bytes: ex.bytes };   // walios's way back out of the image (e2e-image-rollback)
    const has = async (d, f) => { try { await d.getFileHandle(f); return true; } catch { return false; } };
    r.plain = { a: await txt(root, 'a.txt'), fsop: await txt(root, 'from-fsop.txt'), dGone: !(await root.getDirectoryHandle('d').then(() => 1, () => 0)), big: (await (await root.getFileHandle('big')).getFile()).size };
    const st = await window.__fsop({ op: 'state' }); r.after = { image: st.image, legacy: !!st.legacy }; }
  return r; }"
R=./pw-browsers.cjs; [ "$1" = chromium ] && R=./pw-159.cjs
exec node -r $R run-chrome.mjs linux "$(cat t-fs-walios.sh)" 4
