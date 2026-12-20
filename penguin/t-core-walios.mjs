// PART=x11|xauto|pkg|disk|snap|msgs node -r ./pw-159.cjs t-core-walios.mjs: walios kernel-worker features through Penguin's core (kernel/),
// driven as a walios host drives walios's kernel workers (core-page.mjs: walios-backend.js, tab.js's patch(), walios's opfs-worker.js and
// wisp-worker.js, walios's host channel for apk). Each part is one run of under two minutes. BROWSER=chromium|firefox|webkit.
//   x11    demos/desktop.html's way: the run starts Xvfb; the page connects with 'tcp-open' and 'fbuf-open' and shows it with walios-x11.js;
//          a second conversation `apk add xsetroot` and changes the screen; keys and clicks reach X (xdo reads them back)
//   xauto  sandpie's way: `apk add xeyes`, xeyes starts the display on its first connect (autostart); 'listening' names 6000; the page connects
//   pkg    `apk add` of farm programs (add-pkg) and of a data package (mount-tar), run at once; 'mount-tar' and 'add-pkg' sent directly
//   disk   walios's disk image at /root (run.disk), 'fsop' from a kernel without a run, 'disk-sync'; the files after a page reload
//   snap   'vm-snapshot' with a package installed, kept in IndexedDB as sandpie keeps it; after a page reload the conversation comes back
//   msgs   the other messages: kstats, winsize, sigint, autostart, dumpfile, readfile, host-read, stopall of a busy loop
import './queue.mjs';
import { runPage } from './core-page.mjs';
await import('./kernel/build.mjs');
const P = process.env.PART || 'pkg';

// the desktop page's X programs and data (package-index.json's desktop section), as walios's desktop sends them
const X = String.raw`
async function xset() { const idx = await idxP, d = idx.desktop, man = {};
  for (const [p, f] of Object.entries(d.programs)) man[p] = 'pkg:' + f;
  return { manifest: man, tars: d.tars.filter((t) => /^(xkeyboard-config|font-misc-misc|font-cursor-misc)$/.test(t.name)).map((t) => ['pkg:' + t.file, '/']) }; }
// the page shows the display: tcp-open to 6000 and fbuf-open on the conversation k, the ports go to the page (walios-x11.js there)
async function display(k, w, h) { const ch = new MessageChannel(), fch = new MessageChannel();
  k.w.postMessage({ t: 'tcp-open', dport: 6000, mp: ch.port2 }, [ch.port2]); k.w.postMessage({ t: 'fbuf-open', mp: fch.port2 }, [fch.port2]);
  const p = new Promise((r) => { const f = (e) => { if (e.data && e.data.t === 'x11') { removeEventListener('message', f); r(e.data); } }; addEventListener('message', f); });
  postMessage({ t: 'x11', port: ch.port1, fport: fch.port1, w, h }, [ch.port1, fch.port1]); return within(p, 30000, 'display'); }
const ask = (m, t) => { const p = new Promise((r) => { const f = (e) => { if (e.data && e.data.t === t) { removeEventListener('message', f); r(e.data); } }; addEventListener('message', f); }); postMessage(m); return p; };
const fbase = (k) => { const c = new MessageChannel(); const p = new Promise((r) => { c.port1.onmessage = (e) => { if (e.data.t === 'fbuf') { const d = e.data; let px = null; if (d.buf) { const dv = new DataView(d.buf, d.base); const hs = dv.getUint32(0, false), nc = dv.getUint32(76, false), st = dv.getUint32(48, false); const o = d.base + hs + nc * 12 + 5 * st + 5 * 4; px = [...new Uint8Array(d.buf, o, 4)]; } r({ base: d.base, len: d.len, px }); } }; }); k.w.postMessage({ t: 'fbuf-open', mp: c.port2 }, [c.port2]); return within(p, 5000, 'fbase'); };
const xdiag = async (k) => { if (k) log('[fbuf] now ' + JSON.stringify(await fbase(k).catch((e) => String(e)))); const d = await PenguinTab.ctl(['/bin/sh', '-c', 'ps -o pid,stat,args | grep -E "[X]vfb|[a]utostart|[x]setroot|[n]senter|[x]eyes|[s]h -c" | cut -c1-80; cat /run/autostart.log; sp=$(cat /run/autostart.pid); echo starter $sp; grep -E "State|PPid" /proc/$sp/status; ls -la /proc/$sp/fd | tail -3; for p in /run/pg/s/*/pid; do h=$(cat $p); echo "== $p"; nsenter -t $h -m -r sh -c "ls -la /run/autostart /tmp/.X11-unix; tail -3 /tmp/xvfb.log /tmp/walios-x11.log /tmp/xeyes.log" 2>&1; done']); log('[diag] ' + d.out + d.err); };
const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
`;

const PARTS = {
x11: X + String.raw`
async function main() {
  const A = ensure(), xs = await xset();
  // demos/desktop.html's run (autostart: false, as it sends it) and script (plus -noreset: without it Xvfb resets when xsetroot, its only client, leaves before the page connects, on walios too): Xvfb at the window's size, xsetroot until it answers, then a mark the page waits for
  const script = ['for p in xkbcomp Xvfb; do [ -e /usr/bin/$p ] || ln -s /bin/$p /usr/bin/$p 2>/dev/null; done',
    'Xvfb :0 -screen 0 640x480x24 -listen tcp -ac -nolock -noreset -fbdir /tmp >/tmp/xvfb.log 2>&1 &', 'export DISPLAY=:0',
    'i=0; until xsetroot -solid "#2b3a44" 2>/dev/null || [ $i -ge 240 ]; do sleep 0.5; i=$((i+1)); done', 'echo __XREADY', 'sleep 1000'].join('\n');
  let ready = null; const xr = new Promise((r) => { ready = r; });
  const t0 = now(), ra = run(A, script, { ...xs, autostart: false, onOut: (m, all) => { if (/__XREADY/.test(all)) ready(); } });
  const got = await Promise.race([xr.then(() => 'up'), ra.then((r) => r), sleep(80000).then(() => 'timeout')]);
  if (!ok(got === 'up', 'desktop way: Xvfb up and xsetroot answered', got === 'up' ? Math.round(now() - t0) + ' ms' : got)) { const d = await run(ensure(), 'cat /tmp/xvfb.log; ls -la /bin/Xvfb /usr/bin/Xvfb'); log(d.out + d.err); return; }
  const D = await display(A, 640, 480);
  const fb0 = await fbase(A).catch((e) => String(e));
  ok(D.info && D.info.width === 640 && D.info.height === 480, 'tcp-open: the page sees the display through walios-x11.js', D.info || D);
  ok(D.fb === true && D.stats && D.stats.fbuf, 'fbuf-open: the screen read in place', { fb: D.fb, stats: D.stats });
  let p = await ask({ t: 'px', x: 5, y: 5, want: hex('#2b3a44'), wait: 50 }, 'px'); if (!ok(p.p && p.p.join() === hex('#2b3a44').join(), 'the canvas shows xsetroot\'s colour', { p: p.p, stats: p.stats })) await xdiag();
  // a second conversation of the tab draws on the same display (one network per tab, as one kernel per tab)
  const B = ensure(); let r = await run(B, 'apk add xsetroot >/dev/null 2>&1; DISPLAY=127.0.0.1:0 xsetroot -solid "#c03020" && echo set');
  ok(/set/.test(r.out), 'second conversation: apk add xsetroot, xsetroot on 127.0.0.1:0', { out: r.out, err: r.err.slice(-300) });
  p = await ask({ t: 'px', x: 5, y: 5, want: hex('#c03020'), wait: 50 }, 'px'); if (!ok(p.p && p.p.join() === hex('#c03020').join(), 'the canvas follows (DAMAGE)', { p: p.p, a: p.a, lost: p.lost, mid: p.mid, stats: p.stats })) await xdiag(A);
  const fb1 = await fbase(A).catch((e) => String(e)); ok(fb0.base > 0 && fb1.base === fb0.base, 'the framebuffer stayed in place while another program grew (walios-x11.js reads its place once)', { first: fb0.base, now: fb1.base });
  // input: keys and a click go in through XTEST; xdo reads the pointer back
  const k = await ask({ t: 'key', keys: ['a', 'b'] }, 'key'), c = await ask({ t: 'click', x: 100, y: 200 }, 'click');
  ok(c.inputs > k.inputs && k.inputs >= 4, 'input: keys and a click sent to X (XTEST; not read back: no X program here reads the pointer)', { keys: k.inputs, click: c.inputs });
  // killall ends Xvfb (the run started it, not autostart): the page's connection ends, and the host hears tcp-closed
  const tc = want(A, 'tcp-closed'); A.w.postMessage({ t: 'killall' }); await ra; const c2 = await within(tc, 5000, 'tcp-closed'); ok(c2.dport === 6000, 'tcp-closed when the display ends', c2);
  B.w.terminate(); A.w.terminate();
}`,
xauto: X + String.raw`
async function main() {
  const A = ensure(); const t0 = now();
  // sandpie's way: the program is installed with apk; DISPLAY=:0 (the run message's env); the first connect starts the display
  let p, r = await run(A, 'apk add xeyes 2>&1 | tail -1; echo $DISPLAY; command -v xeyes; command -v Xvfb');
  ok(/:0/.test(r.out) && /xeyes/.test(r.out) && /Xvfb/.test(r.out), 'apk add xeyes (with xorg-server)', { out: r.out, err: r.err.slice(-300), ms: Math.round(now() - t0) });
  const rx = run(A, 'xeyes >/tmp/xeyes.log 2>&1 & sleep 1000');
  let L = null; for (let i = 0; i < 60; i++) { await sleep(1000); A.w.postMessage({ t: 'listening', id: 'l' + i }); L = await want(A, 'listening', (m) => m.id === 'l' + i); if (L.ports.includes(6000)) break; }
  if (!ok(L.ports.includes(6000), 'autostart: xeyes started the display; listening names 6000', { L, ms: Math.round(now() - t0) })) await xdiag();
  ok(L.auto.includes(6000), 'listening: 6000 is an autostart port', L.auto);
  const D = await display(A, 1280, 800);
  ok(D.info && D.info.width === 1280, 'tcp-open: the page shows the autostarted display', D.info || D);
  ok(D.fb === true, 'fbuf-open on the autostarted display', D.fb);
  r = await run(A, 'cat /tmp/xeyes.log /tmp/walios-x11.log 2>&1 | tail -5; ps -o pid,args | grep -E "[X]vfb|[x]eyes"'); log('     ' + JSON.stringify(r.out.slice(-600)));
  // killall ends the run but not the display (walios: an autostarted server is a daemon, killall spares it)
  A.w.postMessage({ t: 'killall' }); await rx; await sleep(1500);
  const B = ensure(); r = await run(B, 'apk add xsetroot >/dev/null 2>&1; ps -o args | grep -c "[X]vfb"');
  A.w.postMessage({ t: 'listening', id: 'lk' }); L = await want(A, 'listening', (m) => m.id === 'lk');
  ok(r.out.trim() === '1' && L.ports.includes(6000), 'killall: the run ends, the autostarted display stays', { xvfb: r.out.trim(), ports: L.ports });
  r = await run(B, 'DISPLAY=:0 xsetroot -solid "#105020" && echo set'); p = await ask({ t: 'px', x: 5, y: 5, want: hex('#105020'), wait: 50 }, 'px');
  ok(/set/.test(r.out) && p.p && p.p.join() === hex('#105020').join(), 'another conversation draws on it with DISPLAY=:0 (the tab\'s display)', { out: r.out, err: r.err.slice(-200), p: p.p });
  // the conversation that started it ends: so does its display (walios: the kernel and its daemons go with the worker)
  A.w.terminate(); await sleep(2000); r = await run(B, 'ps -o args | grep -c "[X]vfb"'); ok(r.out.trim() === '0', 'terminate(): its display ends with it', r.out.trim());
  // the page connects while nothing runs: the display starts for the page, in the conversation it asked through
  const D2 = await display(B, 1280, 800); if (!ok(D2.info && D2.info.width === 1280, 'tcp-open with no X running: the display starts for the page', D2.info || D2)) await xdiag();
  B.w.terminate();
}`,
pkg: String.raw`
async function main() {
  const A = ensure(); let t0 = now();
  let r = await run(A, 'apk add tree; tree --version');
  ok(/tree v2\.3/.test(r.out), 'apk add tree, then tree at once (add-pkg)', { out: r.out.slice(-300), err: r.err.slice(-300), ms: Math.round(now() - t0) });
  r = await run(A, 'apk add jq >/dev/null 2>&1; echo \'{"a":[1,2]}\' | jq -c .a'); ok(r.out.trim() === '[1,2]', 'apk add jq; jq runs', { out: r.out, err: r.err.slice(-300) });
  r = await run(A, 'tree --version'); ok(/tree v2\.3/.test(r.out), 'the package stays for the next run', r.out + r.err.slice(-200));
  t0 = now(); r = await run(A, 'apk add xkeyboard-config; ls /usr/share/X11/xkb/rules/evdev');
  ok(/evdev/.test(r.out) && r.code === 0, 'apk add of a data package (mount-tar)', { out: r.out.slice(-300), err: r.err.slice(-300), ms: Math.round(now() - t0) });
  // the messages themselves, as a host sends them
  const idx = await idxP, f = (n) => Object.keys(idx.files).find((k) => k.endsWith('/' + n));
  const mt = want(A, 'tar-mounted'); A.w.postMessage({ t: 'mount-tar', url: 'pkg:' + f('font-cursor-misc.mod.tar.gz'), prefix: '/' }); const m = await within(mt, 30000, 'tar-mounted');
  r = await run(A, 'find / -xdev -name "cursor.pcf*" 2>/dev/null | head -2'); ok(m.ok === true && /cursor\.pcf/.test(r.out), 'mount-tar message: tar-mounted ok, files there', { m, out: r.out });
  A.w.postMessage({ t: 'add-pkg', name: 'lua5.4', url: 'pkg:' + idx.packages['lua5.4'].file });
  r = await run(A, 'lua5.4 -e "print(6*7)"'); ok(r.out.trim() === '42', 'add-pkg message, then the program runs', { out: r.out, err: r.err.slice(-300) });
  // packages belong to their conversation, as on walios (one kernel each)
  const B = ensure(); r = await run(B, 'tree --version 2>&1; lua5.4 -v 2>&1; ls /usr/share/X11/xkb/rules/evdev 2>&1');
  ok(!/tree v2/.test(r.out) && !/Lua 5/.test(r.out) && !/^\/usr\/share\/X11\/xkb\/rules\/evdev$/m.test(r.out), 'another conversation does not get them', r.out);
  r = await run(B, 'apk add tree >/dev/null 2>&1; tree --version'); ok(/tree v2\.3/.test(r.out), 'it can add them itself', r.out + r.err.slice(-200));
  r = await run(A, 'apk add nosuchpkg-xyz; echo code=$?'); ok(/code=1/.test(r.out), 'apk add of an unknown package fails (walios tries Alpine x86-64, none here)', r.out + r.err);
  A.w.terminate(); B.w.terminate();
}`,
disk: String.raw`
const disk = (m) => { m.disk = '/root'; m.diskStore = '.walios-image'; m.opfs = '/root/app'; };
async function main() {
  if (PHASE === 1) {
    const A = ensure({ scope: '' }); let r = await run(A, 'grep " /root " /proc/mounts | cut -d" " -f3; echo one > /root/kept.txt; mkdir -p /root/d; echo two > /root/d/f; cat /root/kept.txt', { edit: disk });
    ok(r.code === 0 && /one/.test(r.out), 'run.disk: /root is the disk image', { out: r.out, err: r.err.slice(-400) });
    // the app's file operations on the image: a kernel of their own, without a run (sandpie _imgFsop)
    const F = ensure({ scope: '' }), op = (m) => { const id = 'fs' + Math.random().toString(36).slice(2); const p = want(F, 'fsop-r', (d) => d.id === id); F.w.postMessage(Object.assign({ t: 'fsop', id, disk: '/root', opfs: '/root/app', diskStore: '.walios-image' }, m)); return within(p, 30000, 'fsop ' + m.op); };
    let s = await op({ op: 'state' }); ok(s.ok, 'fsop state', s);
    s = await op({ op: 'read', path: '/root/kept.txt' }); const txt = s.data ? new TextDecoder().decode(s.data) : s.text;
    ok(s.ok && txt === 'one\n', 'fsop read: the run\'s file', { ok: s.ok, txt, error: s.error });
    s = await op({ op: 'write', path: '/root/app-wrote.txt', data: new TextEncoder().encode('from the app\n').buffer }); ok(s.ok, 'fsop write', s);
    s = await op({ op: 'list', path: '/root' }); ok(s.ok && JSON.stringify(s).includes('kept.txt'), 'fsop list', JSON.stringify(s).slice(0, 300));
    s = await op({ op: 'stat', path: '/root/d/f' }); ok(s.ok, 'fsop stat', s);
    s = await op({ op: 'mv', from: '/root/d/f', to: '/root/d/g', path: '/root/d/f', dest: '/root/d/g' }); ok(s.ok, 'fsop mv', s);
    const ds = want(A, 'disk-synced'); A.w.postMessage({ t: 'disk-sync', id: 'ds1' }); ok((await within(ds, 20000, 'disk-synced')).id === 'ds1', 'disk-sync: disk-synced');
    r = await run(A, 'cat /root/app-wrote.txt; ls /root/d'); ok(/from the app/.test(r.out) && /^g$/m.test(r.out), 'the run sees the app\'s write and move', { out: r.out, err: r.err.slice(-300) });
    r = await run(A, 'echo three >> /root/kept.txt; sync'); A.w.terminate(); F.w.terminate(); await sleep(1500);
    return 'reload';
  }
  const B = ensure({ scope: '' }); const r = await run(B, 'cat /root/kept.txt /root/app-wrote.txt; ls /root/d', { edit: disk });
  ok(r.out === 'one\nthree\nfrom the app\ng\n', 'after a page reload the image has every change', { out: r.out, err: r.err.slice(-300) });
}`,
snap: String.raw`
// sandpie's _waliosVmSave and _waliosVmRestore: a gzipped tar and the added packages in IndexedDB, back as a blob: tar and add-pkg messages
const db = () => new Promise((res, no) => { const r = indexedDB.open('walios-vm-t', 1); r.onupgradeneeded = () => r.result.createObjectStore('snap'); r.onsuccess = () => res(r.result); r.onerror = () => no(r.error); });
const tx = async (mode, f) => { const d = await db(); return new Promise((res) => { const t = d.transaction('snap', mode), st = t.objectStore('snap'), o = f(st); t.oncomplete = () => res(o && 'result' in o ? o.result : true); t.onerror = () => res(null); }); };
async function main() {
  if (PHASE === 1) {
    const A = ensure(); let r = await run(A, 'apk add tree >/dev/null 2>&1; apk add xsetroot >/dev/null 2>&1; tree --version; echo tmpfile > /tmp/keep; mkdir -p /usr/local/bin /opt/o; printf "#!/bin/sh\\necho mine\\n" > /usr/local/bin/mine; chmod +x /usr/local/bin/mine; echo opt > /opt/o/x; ln -s /opt/o/x /tmp/lnk');
    ok(/tree v2/.test(r.out), 'set up: apk add tree, files in /tmp, /usr/local, /opt', r.out + r.err.slice(-200));
    const id = 'v1', sp = want(A, 'vm-snapshot', (m) => m.id === id); A.w.postMessage({ t: 'vm-snapshot', id, max: 64 << 20 }); const s = await within(sp, 30000, 'vm-snapshot');
    ok(!s.error && s.files >= 4 && s.buf && s.buf.byteLength > 0, 'vm-snapshot: a tar of /tmp, /usr/local, /opt', { files: s.files, bytes: s.bytes, error: s.error, skipped: s.skipped });
    ok(Array.isArray(s.pkgs) && ['tree', 'xsetroot', 'Xvfb', 'xkbcomp'].every((n) => s.pkgs.some((p) => p.name === n && p.url)), 'vm-snapshot: every added package (apk add xsetroot adds three)', (s.pkgs || []).map((p) => p.name));
    const gz = new Uint8Array(await new Response(new Blob([s.buf]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    await tx('readwrite', (st) => st.put({ gz, pkgs: s.pkgs || [], files: s.files, at: Date.now() }, 'conv'));
    A.w.terminate(); return 'reload';
  }
  const v = await tx('readonly', (st) => st.get('conv')); ok(v && v.gz, 'the snapshot is in IndexedDB after the reload', v && v.files);
  const url = URL.createObjectURL(new Blob([v.gz], { type: 'application/gzip' })), manifest = {}, lazyTars = {};
  for (const p of v.pkgs) { manifest[p.name] = p.url; if (Array.isArray(p.tars) && p.tars.length) lazyTars[p.url] = p.tars; }
  const B = ensure(); for (const p of v.pkgs) B.w.postMessage(Object.assign({}, p, { t: 'add-pkg' }));
  let r = await run(B, 'cat /tmp/keep /opt/o/x; mine; cat /tmp/lnk; readlink /tmp/lnk; tree --version', { tars: [[url, '/']], manifest, lazyTars });
  ok(r.out.startsWith('tmpfile\nopt\nmine\nopt\n/opt/o/x\n') && /tree v2/.test(r.out), 'restored: files, a link, a script and the package', { out: r.out, err: r.err.slice(-400) });
  r = await run(B, 'tree --version; command -v xsetroot; command -v Xvfb'); ok(/tree v2/.test(r.out) && /xsetroot/.test(r.out) && /Xvfb/.test(r.out), 'the packages stay on later runs', r.out + r.err.slice(-200));
  // a snapshot that cannot be read: walios says vm-snap-bad and starts cold
  const bad = URL.createObjectURL(new Blob([new Uint8Array([1, 2, 3])])), C = ensure(), vb = want(C, 'vm-snap-bad');
  r = await run(C, 'echo cold', { tars: [[bad, '/']] }); const got = await within(vb, 2000, 'vm-snap-bad');
  ok(r.out === 'cold\n' && got.t === 'vm-snap-bad', 'an unreadable snapshot: vm-snap-bad, the run starts cold', { out: r.out, err: r.err.slice(-300), got });
  B.w.terminate(); C.w.terminate();
}`,
msgs: String.raw`
async function main() {
  const A = ensure(); let r = await run(A, 'echo up');
  const kp = want(A, 'kstats'); A.w.postMessage({ t: 'kstats', id: 'k1' }); const ks = await within(kp, 5000, 'kstats'); ok(ks.id === 'k1' && typeof ks.procs === 'number', 'kstats', ks);
  r = await run(A, 'stty size; sleep 0.5; stty size', { pty: true, cols: 100, rows: 30, onBoot: () => setTimeout(() => A.w.postMessage({ t: 'winsize', cols: 90, rows: 20 }), 250) });
  ok(/30 100/.test(r.out) && /20 90/.test(r.out), 'winsize on a pty', r.out);
  r = await run(A, 'trap "echo got-int; exit 5" INT; echo ready; sleep 30 & wait', { onOut: (m, all) => { if (/ready/.test(all) && !A.s1) { A.s1 = 1; setTimeout(() => A.w.postMessage({ t: 'sigint' }), 200); } } });
  ok(/got-int/.test(r.out) && r.code === 5, 'sigint without a pty: the run gets SIGINT', { code: r.code, out: r.out });
  A.s1 = 0; r = await run(A, 'echo ready; cat', { pty: true, keepStdin: true, onOut: (m, all) => { if (/ready/.test(all) && !A.s1) { A.s1 = 1; setTimeout(() => A.w.postMessage({ t: 'sigint' }), 200); } } });
  ok(r.code === 130, 'sigint on a pty: Ctrl-C ends cat', { code: r.code, out: r.out });
  // a busy loop: stopall counts it as computing first
  const rb = run(A, 'while :; do :; done'); await sleep(800);
  const sp = want(A, 'stopped-all'); A.w.postMessage({ t: 'stopall' }); const st = await within(sp, 5000, 'stopped-all');
  ok(st.parked >= 1, 'stopall of a busy loop', st); A.w.postMessage({ t: 'contall' }); await want(A, 'contd-all'); A.w.postMessage({ t: 'killall' }); r = await rb; ok(r.code === 137, 'killall ends it', r.code);
  // autostart: the host's own list (walios: wali-worker autostartSet); a server started on the first connect to its port
  A.w.postMessage({ t: 'autostart', list: [{ ports: [7123], argv: ['sh', '-c', 'while :; do echo hi-from-auto | nc -l -p 7123; done'] }] });
  A.w.postMessage({ t: 'listening', id: 'la' }); const la = await want(A, 'listening', (m) => m.id === 'la'); ok(la.auto.includes(7123) && !la.auto.includes(6000), 'listening: auto has the new port, not X (no Xvfb here)', la);
  r = await run(A, 'nc 127.0.0.1 7123 </dev/null 2>&1 | head -1'); ok(/hi-from-auto/.test(r.out), 'autostart list from the host: started on first connect', { out: r.out, err: r.err.slice(-300) });
  r = await run(A, 'printf "abc" > /tmp/df.txt; mkdir -p /tmp/dd; touch /tmp/dd/x');
  let p = want(A, 'dumpfile'); A.w.postMessage({ t: 'dumpfile', path: '/tmp/df.txt' }); let d = await within(p, 5000, 'dumpfile'); ok(d.b64 === btoa('abc'), 'dumpfile', d);
  p = want(A, 'readfile'); A.w.postMessage({ t: 'readfile', path: '/tmp/dd' }); d = await within(p, 5000, 'readfile'); ok(d.isdir === true && Array.isArray(d.kids) && d.kids.includes('x'), 'readfile of a folder', d);
  p = want(A, 'readfile'); A.w.postMessage({ t: 'readfile', path: '/tmp/df.txt' }); d = await within(p, 5000, 'readfile'); ok(d.size === 3 && d.isdir === false, 'readfile of a file', d);
  A.w.terminate();
}`,
};
if (!PARTS[P]) { console.log('PART: one of ' + Object.keys(PARTS).join(' ')); process.exit(2); }
console.log('== ' + P);
const r = await runPage({ body: PARTS[P], phases: /disk|snap/.test(P) ? 2 : 1, tmo: +(process.env.TMO || 105) * 1000 });
process.exit(r.fails ? 1 : 0);
