# sh fs-walios-tab-test.sh <chromium|firefox|webkit>: two conversations of one Linux on walios's files (t-fs-walios-tab.sh), two boots
cp ../kernel/opfs-worker.js bin/walios-opfs-worker.js || exit 1
export BROWSER=$1 HOOK=./fs-walios-tab-hook.mjs BOOTS=2 STATS=1 BLOCKS=${BLOCKS-4095} TMO=${TMO:-110} OUT=9000 SMALL=1
[ -z "$BLOCKS" ] && unset BLOCKS
export WHEN="async (n) => { const r = {}, root = await navigator.storage.getDirectory(), txt = async (d, f) => (await (await d.getFileHandle(f)).getFile()).text();
  if (n === 'b1') { r.c1f = await txt(await root.getDirectoryHandle('c1'), 'f'); r.c2g = await txt(await root.getDirectoryHandle('c2'), 'g');
    const a = await window.__fsop('c1', { op: 'read', path: '/root/x' }), b = await window.__fsop('c2', { op: 'read', path: '/root/x' });
    r.fsop = [a.ok && new TextDecoder().decode(a.data), b.ok && new TextDecoder().decode(b.data)];
    await window.__tab.end('c2'); r.ended = true; }
  if (n === 'b2') { const l = await window.__fsop('c1', { op: 'list', path: '/root' }); r.c1list = (l.entries || []).map((e) => e.name).sort(); }
  return r; }"
R=./pw-browsers.cjs; [ "$1" = chromium ] && R=./pw-159.cjs
exec node -r $R run-chrome.mjs linux "$(cat t-fs-walios-tab.sh)" 4
