// node x11-live.mjs [port]: walios's XFCE desktop on Penguin, live in a page you can use: open http://127.0.0.1:8791/ (Chromium, Firefox or Safari).
// The page boots Linux in the browser, starts the desktop as walios's demos/desktop.html does, and shows it the way walios does: walios's own
// kernel/walios-x11.js over 'tcp-open' (net.tcpOpen) for X and input, and Xvfb's screen read in place over 'fbuf-open' (x11-fbuf.js).
// Mouse and keys go to X through XTEST (click the screen first to type). The screen is the window's size when the page opens.
// The packages are those of t-x11-desktop.sh (`sh t-x11-desktop.sh chromium` once fetches them). Builds on the spike's desktop-live.mjs (0dacf88).
// Not a test: it runs in whatever browser opens the page. From the page's console: __sh('ps') runs a command in Linux, __x11.stats.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
process.chdir(path.dirname(fileURLToPath(import.meta.url)));
process.env.BLOCKS ||= '4095';
const { WALIOS } = await import('./walios-dir.mjs'), WAL = path.resolve(WALIOS);
const SKIP = /^(atril|ristretto|xfce4-taskmanager|netsurf|mousepad)$/, idx = JSON.parse(fs.readFileSync(WAL + '/package-index.json', 'utf8'));
const tars = idx.desktop.tars.filter((x) => !SKIP.test(x.name)).map((x) => x.file), demo = Object.keys(idx.files).filter((k) => k.endsWith('desktop-demo.tar.gz'));
// The XFCE programs come in two sets: a static GTK in each, or linked at load time to one shared copy of GTK and its libraries (ld-link.js):
// the packages of a release in shlibs/published.json (kept in bin/shlibs/) then take the place of the static ones, and the libraries are a tar
// of the packages device, mounted at /usr/lib/shared (LD_LIBRARY_PATH). SHLIBS=0 static, SHLIBS=1 shared (the newest release), or a release's
// name. Default: static.
const SH = process.env.SHLIBS || '0', SHLIBS = SH !== '0', shPkgs = {}; let shTar = null;
if (SHLIBS) { const { fetchShlibs } = await import('./shlibs/fetch.mjs'); const got = await fetchShlibs(/^pg-/.test(SH) ? SH : ''); shTar = got['walios-shlibs.tar.gz']; Object.assign(shPkgs, got); }
const F = [...tars, ...demo].map((f) => (shPkgs[f.split('/').pop()] || 'bin/' + f.split('/').pop()) + '=.').concat(Object.values(idx.desktop.programs).map((f) => { const b = 'bin/' + f.split('/').pop(); let n = b.split('/').pop().replace(/\.wasm$/, ''); if (n === 'xorg-server') n = 'Xvfb'; return b + '=usr/bin/' + n; }));
// PY=1: also python3, its library in /py and bench.py in /root, for asyncify-xfce.mjs's runs and the owner's demo: the program is
// /usr/bin/python3.real; /usr/bin/python3 and /usr/bin/python are wrappers that set PYTHONHOME=/py PYTHONPATH=/py/Lib
if (process.env.PY) F.push('bin/python_cxx.wasm=usr/bin/python3.real', 'bin/pylib.tar.gz=py');
// WEBKIT=1: a web browser in XFCE's menu and panel: WebKitGTK's MiniBrowser from walios's farm package webkit2gtk-4.1 (bin/webkit2gtk-4.1.pkg.tar.gz,
// notes/webkitgtk.md), started by /usr/bin/browser (browser/browser.sh) on a local page (browser/pages/)
const WEBKIT = process.env.WEBKIT === "1";
if (WEBKIT) F.push("bin/webkit2gtk-4.1.pkg.tar.gz=.");
// ICUDATA=file.tar.gz: ICU's data file as an extra package (a webkit2gtk-4.1 package older than farm run 268 has none)
if (WEBKIT && process.env.ICUDATA) F.push(process.env.ICUDATA + "=.");
const miss = F.map((s) => s.slice(0, s.lastIndexOf('='))).filter((f) => !fs.existsSync(f)); if (miss.length) { console.log('missing (run sh t-x11-desktop.sh chromium once): ' + miss.join(' ')); process.exit(1); }
// LAZY (default; LAZY=0 for the old way): the image holds only stubs (#!wali-manifest) for the programs; each is fetched and converted in the
// browser the first time it runs (pkg-host.js, walios's way), and kept in Cache Storage after that. Everything else (data, icons, themes) is in the image.
const LAZY = process.env.LAZY !== '0', manifest = {}, progs = new Map();
// LEAN (default; LEAN=0 for the old way): every program is fetched on first run wherever it lies (the panel's plugin wrapper and helpers in
// usr/lib are 50 MB), and what nothing here reads stays out: translations (no LANG is set), manuals, headers, static and build files
const LEAN = process.env.LEAN !== '0', LEANOUT = /^usr\/(share\/(locale|man|doc|gtk-doc|info)|include|lib\/(cmake|pkgconfig))(\/|$)|\.a$/;
const isWasm = (d) => d && typeof d !== 'string' && d.length > 8 && d[0] === 0 && d[1] === 0x61 && d[2] === 0x73 && d[3] === 0x6d;
const isSide = (d) => d.subarray(8, 40).includes(Buffer.from('dylink'));
const vOf = (d) => (d.length.toString(36) + require('node:crypto').createHash('sha1').update(d.subarray(0, 1 << 16)).digest('hex').slice(0, 8));
import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
let lazyExtra = []; const shWasm = [];
// LAZYDATA (default; LAZYDATA=0 for the old way): the Adwaita icons (about 3,000 small files) are not in the image but a tar of the packages
// device, mounted at their place while Linux boots (pkg-lazy.js: an overlay of read-only device files and a writable tmpfs). In the image each
// file took at least one 64 KB page of the kernel's RAM for good (about 184 MB); now Linux keeps only what is read, in its page cache, which it
// can drop. LAZYDATA_DIRS: other folders of /usr/share as well (a regex part): fonts, themes and X11 too saved about 70 MB more but made the
// first frame about 800 ms slower, hicolor's 705 folders about 400 ms in Firefox (GTK looks into each, and every look is a trip to the device).
const LAZYDATA = process.env.LAZYDATA !== '0', DATA = new RegExp('^usr/share/(' + (process.env.LAZYDATA_DIRS || 'icons/Adwaita') + ')(/|$)'), dataEnts = new Map(), dataTars = [];
if (LAZY) {
  const { untarAll, convert } = await import('./rootfs.mjs');
  // PRECONV (default; PRECONV=0 for the old way): programs are served already converted for the shared memory (rootfs.mjs convert, kept in
  // bin/blk), as a package server would keep them, so the browser's packages worker does not convert them on first run (pkg-worker.js skips
  // wasm that has the walios.block section)
  const PRECONV = process.env.PRECONV !== '0', t = Date.now();
  const stub = (e, name, data) => { const url = '/prog/' + e.path + '?v=' + vOf(data) + (PRECONV ? 'c' : ''); manifest[name] = url; progs.set(url.split('?')[0], PRECONV ? convert(data) : data); return { path: e.path, data: '#!wali-manifest\n', mode: 0o755 }; };
  for (const f of F) { const i = f.lastIndexOf('='), h = f.slice(0, i), g = f.slice(i + 1);
    const ents = /\.tar\.gz$/.test(h) ? untarAll(h, g) : [{ path: g.replace(/^\//, ''), data: fs.readFileSync(h), mode: 0o755 }];
    for (const e of ents) { const name = e.path.split('/').pop();
      if (process.env.ASYNC && isWasm(e.data) && fs.existsSync(process.env.ASYNC + '/' + e.path)) e.data = fs.readFileSync(process.env.ASYNC + '/' + e.path);   // ASYNC=<dir>: asyncify-xfce.mjs's set instead
      if (LEAN && LEANOUT.test(e.path)) continue;
      if (SHLIBS && isWasm(e.data)) shWasm.push(e.data);
      const dm = LAZYDATA && DATA.exec(e.path); if (dm && !isWasm(e.data)) { const k = 'usr/share/' + dm[1]; (dataEnts.get(k) || dataEnts.set(k, []).get(k)).push({ ...e, path: e.path.slice(k.length + 1) }); continue; }
      if (isWasm(e.data) && !isSide(e.data) && !manifest[name] && (LEAN || /(^|\/)(s?bin|libexec)\//.test(e.path))) lazyExtra.push(stub(e, name, e.data));
      else lazyExtra.push(e.data && typeof e.data !== 'string' ? { ...e, data: convert(e.data) } : e); } }
  if (process.env.PY) lazyExtra.push({ path: 'root/bench.py', data: fs.readFileSync(WAL + '/tests/bench/python/bench.py') });
  if (SHLIBS) { const { neededLibs } = await import('./shlibs/fetch.mjs'); dataEnts.set('usr/lib/shared', neededLibs(untarAll(shTar), shWasm).map((e) => ({ ...e, data: convert(e.data) }))); }
  // a plain ustar of entries (GNU long names); the last entry of a path wins, as when the image is unpacked
  const tarOf = (ents) => { const parts = [], byPath = new Map(); for (const e of ents) if (e.path) byPath.set(e.path, e);
    const hdr = (name, size, type, mode, link = '') => { const h = Buffer.alloc(512); h.write(name.slice(0, 99)); h.write((mode & 0o7777).toString(8).padStart(7, '0'), 100); h.write('0000000', 108); h.write('0000000', 116);
      h.write(size.toString(8).padStart(11, '0'), 124); h.write('00000000000', 136); h[156] = type.charCodeAt(0); h.write(link.slice(0, 99), 157); h.write('ustar\x0000', 257); h.fill(32, 148, 156);
      let c = 0; for (const x of h) c += x; h.write(c.toString(8).padStart(6, '0') + '\0 ', 148); return h; };
    const long = (t, s) => { const b = Buffer.from(s + '\0'); parts.push(hdr('././@LongLink', b.length, t, 0o644), b, Buffer.alloc(-b.length & 511)); };
    for (const e of byPath.values()) { const name = e.dir ? e.path + '/' : e.path; if (Buffer.byteLength(name) > 99) long('L', name);
      if (e.dir) parts.push(hdr(name, 0, '5', e.mode || 0o755)); else if (e.link !== undefined) { if (Buffer.byteLength(e.link) > 99) long('K', e.link); parts.push(hdr(name, 0, '2', 0o777, e.link)); }
      else { const d = Buffer.from(e.data); parts.push(hdr(name, d.length, '0', e.mode || 0o644), d, Buffer.alloc(-d.length & 511)); } }
    parts.push(Buffer.alloc(1024)); return Buffer.concat(parts); };
  for (const [k, ents] of dataEnts) { const b = tarOf(ents), url = '/data/' + k.split('/').pop() + '.tar?v=' + vOf(b) + require('node:crypto').createHash('sha1').update(b).digest('hex').slice(0, 8); progs.set(url.split('?')[0], b); dataTars.push([url, '/' + k]); }
  if (dataTars.length) console.log('data on the packages device: ' + dataTars.map(([u, p]) => p + ' ' + dataEnts.get(p.slice(1)).length + ' files').join(', '));
  if (process.env.PY) for (const n of ['python3', 'python']) lazyExtra.push({ path: 'usr/bin/' + n, data: '#!/bin/sh\nPYTHONHOME=/py PYTHONPATH=/py/Lib exec /usr/bin/python3.real "$@"\n', mode: 0o755 });
  if (PRECONV) console.log('programs converted in ' + ((Date.now() - t) / 1000).toFixed(1) + ' s');
  console.log('lazy: ' + Object.keys(manifest).length + ' programs fetched on first run, ' + Math.round([...progs.values()].reduce((n, d) => n + d.length, 0) / 1e6) + ' MB of them');
} else process.env.FILES = F.join(',');
// t-x11-desktop-guest.sh up to the start of XFCE, at the window's size (penguin.screen= on the kernel's command line), Xvfb with -noreset
// (x11-session.js says why); then the console runs the lines the page sends (__sh), and Linux stays up until the page is closed.
const guest = fs.readFileSync('t-x11-desktop-guest.sh', 'utf8');
if (!/-ge 240 \]; do sleep 0\.5;/.test(guest) || !/-ge 30 \]; do sleep 0\.5;/.test(guest)) throw new Error('t-x11-desktop-guest.sh changed: the short waits cannot apply');
let script = guest.slice(0, guest.indexOf('nc -l -p 8099')).split('\n').filter((l) => !/nc -l -p 6097/.test(l)).join('\n')
  // the waits for X and for the bus poll every 50 ms, not every 500 (each 500 ms sleep was most of a second lost: X answers ~0.15 s after its start, the bus ~0.05 s)
  .replace('[ $i -ge 240 ]; do sleep 0.5;', '[ $i -ge 2400 ]; do sleep 0.05;').replace('[ $i -ge 30 ]; do sleep 0.5;', '[ $i -ge 300 ]; do sleep 0.05;')
  .replace('1280x720x24', '$S').replace('export DISPLAY=:0', (SHLIBS ? 'export LD_LIBRARY_PATH=/usr/lib/shared\n' : '') + 'export DISPLAY=:0').replace('-nolock -fbdir', '-nolock -noreset -fbdir')
  .replace('ln -sf', 'S=$(sed -n "s/.*penguin.screen=\\([0-9x]*\\).*/\\1x24/p" /proc/cmdline); S=${S:-1280x800x24}\nln -sf')
  + '\necho "@x $(now) s: desktop started"\nwhile read -r l; do sh -c "$l" 2>&1; echo @@done; done\nwhile :; do sleep 3600; done\n';
// FAST (default; FAST=0 for the old way): launch-session.sh instead of startxfce4-walios and the 2 s wait for xfconfd: it waits for bus names, not fixed times
const PRELOAD = LAZY && process.env.PRELOAD !== '0' ? ['Xvfb', 'xsetroot', 'xkbcomp', 'dbus-daemon', 'dbus-uuidgen', 'dbus-send', 'xfconfd', 'xfsettingsd', 'xfwm4', 'thunar', 'xfce4-panel', 'xfdesktop'] : [];
const FAST = process.env.FAST !== '0'; if (FAST) { if (!/xfconfd[^\n]*\nsleep 2\n/.test(script) || !/startxfce4-walios/.test(script)) throw new Error('t-x11-desktop-guest.sh changed: FAST cannot apply');
  if (process.env.NOFB) script = script.replace(' -fbdir /tmp', '');
  script = script.replace(/(xfconfd[^\n]*\n)sleep 2\n/, '$1').replace('startxfce4-walios', 'startxfce4-penguin'); }
const fastFiles = FAST ? [{ path: 'usr/bin/startxfce4-penguin', data: process.env.EXP ? fs.readFileSync('launch-session.sh', 'utf8').split('\n').filter((l) => !/^(xfsettingsd|xfwm4|thunar|xfce4-panel|xfdesktop|until_owned org.xfce.FileManager)/.test(l) || new RegExp(process.env.EXP).test(l)).join('\n').replace('until_owned org.xfce.FileManager', 'say "start"') : fs.readFileSync('launch-session.sh'), mode: 0o755 }] : [];
// the menu entry, the launcher script, the pages, and the panel: walios's default with the browser's launcher in the top panel, next to the
// applications menu (the bottom panel hides itself), and NetSurf's left out as launch-session.sh does (plugin 15)
let browserFiles = [];
if (WEBKIT) { const { untarAll } = await import("./rootfs.mjs"), pan = untarAll(F.find((f) => /xfce4-panel\.pkg/.test(f)).split("=")[0]).find((e) => e.path === "etc/xdg/xfce4/panel/default.xml");
  const xml = pan.data.toString().replace('<value type="int" value="15"/>\n', "").replace(/(<property name="plugin-ids" type="array">\s*<value type="int" value="1"\/>\n)/, '$1        <value type="int" value="19"/>\n')
    .replace('<property name="plugin-16"', '<property name="plugin-19" type="string" value="launcher">\n      <property name="items" type="array">\n        <value type="string" value="browser.desktop"/>\n      </property>\n    </property>\n    <property name="plugin-16"');
  if (!/plugin-19/.test(xml) || !/value="19"/.test(xml)) throw new Error("xfce4-panel default.xml changed: WEBKIT cannot add its launcher");
  browserFiles = [{ path: "usr/bin/browser", data: fs.readFileSync("browser/browser.sh"), mode: 0o755 }, { path: "usr/share/applications/browser.desktop", data: fs.readFileSync("browser/browser.desktop") },
    ...["simple", "heavy"].map((n) => ({ path: "usr/share/walios/browser/" + n + ".html", data: fs.readFileSync("browser/pages/" + n + ".html") })),
    { path: "root/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml", data: xml }]; }
// Penguin's look (look/, notes/look.md): themes, icons, fonts, wallpaper and the desktop's settings; LOOK=0 leaves walios's own look.
// LOOK_TAR=<file> takes a local look pack instead of the published one.
// LOOK_VARIANT=mint|xubuntu|yaru (process.env.LOOK_VARIANT, read by look/look.mjs): a distribution look of the comparison, from a local pack.
if (process.env.LOOK !== '0') { const L = await import('./look/look.mjs'); if (process.env.LOOK_TAR) console.log('look pack: ' + process.env.LOOK_TAR);
  try { await L.fetchLook(); lazyExtra.push(...L.lookEntries()); } catch (e) { console.log('look: ' + e.message + '; the desktop keeps walios\'s look'); } }
const { rootfs } = await import('./rootfs.mjs'); console.log('building the initramfs...');
// with LAZY the packages device comes first (/.walios, its helper); the desktop starts once the page has given it the program list
const pkgLines = LAZY ? (await import('./pkg-host.js')).initLines + 'mkdir -p /run; while [ ! -e /run/pkg-ready ]; do sleep 0.1; done\n' : '';
const init = rootfs(pkgLines + 'cd /root\n' + script, [{ path: 'etc/hosts', data: '127.0.0.1\tlocalhost\n' }, ...lazyExtra, ...fastFiles, ...browserFiles]); console.log('initramfs ' + Math.round(init.length / 1e6) + ' MB');
// served by launch-serve.mjs: gzip, the image and programs immutable by version, the rest with an ETag
const { sent, sendBytes, sendFile, typeOf, version, gz } = await import('./launch-serve.mjs'), INITV = version(init);
if (process.env.GZ !== '0') { const t = Date.now(); gz(init, INITV); for (const [u, d] of progs) gz(d); console.log('gzip: image ' + Math.round(gz(init, INITV).length / 1e6) + ' MB, ready in ' + ((Date.now() - t) / 1000).toFixed(1) + ' s'); }
const HD = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
const page = `<!doctype html><meta charset=utf-8><title>Penguin desktop</title>
<style>body{margin:0;background:#000;color:#ccc;font:13px system-ui;overflow:hidden}#c{position:fixed;inset:0;margin:auto;outline:none;max-width:100%;max-height:100%}#s{position:fixed;left:0;bottom:0;padding:2px 8px;background:#000a;z-index:1;white-space:nowrap}</style>
<div id=s>loading Linux...</div><canvas id=c tabindex=0></canvas>
<script src=/walios/kernel/walios-x11.js></script>
<script type=module>
// the screen is the window's size, as walios's demos/desktop.html picks it
// ?scale=2 (or ?scale=auto: the screen's devicePixelRatio): X is that many times larger and GTK draws at that scale, so text is sharp on HiDPI
// screens (4 times the pixels for Xvfb to draw); ?compositor=1: xfwm4's compositor, shadows under windows and menus (look/guest.sh)
const Q = new URLSearchParams(location.search), K = Q.get('scale') === 'auto' ? Math.max(1, Math.min(2, Math.round(devicePixelRatio))) : Math.max(1, Math.min(2, +Q.get('scale') || 1));
const CW = Math.max(800, Math.min(1920, Math.floor(innerWidth / 8) * 8)), CH = Math.max(600, Math.min(1200, Math.floor(innerHeight / 2) * 2)), SW = CW * K, SH = CH * K;
const st = document.getElementById('s'), say = (t) => { st.textContent = t; console.log(t); }, t0 = performance.now(), sec = () => ((performance.now() - t0) / 1000).toFixed(1) + ' s';
// the image and the kernel are fetched at once, before the rest of the setup (the kernel's own fetch in bootMachine then finds it in the cache)
// kept: a Response from Cache Storage, else fetched and put there (WebKit's HTTP cache does not keep the 20 MB image; Cache Storage does in all three)
const kept = async (cache, u) => { u = new URL(u, location.href).href; let c = null; try { c = await caches.open(cache); const h = await c.match(u); if (h) return h; } catch { c = null; }
  const r = await fetch(u); if (c && r.ok) try { await c.put(u, r.clone()); } catch {} return r; };
const initP = kept('penguin-launch-v1', '/init.cpio?v=${INITV}').then((r) => r.arrayBuffer()); fetch('/host/vmlinux.wasm').then((r) => r.arrayBuffer()).catch(() => {});
const { bootMachine, consoleDevice, entropyDevice } = await import('/host/dist/index.js');
globalThis.WORKER_POOL = 8; await (await import('/host/dist/platform.js')).preparePool();
const P = await import('/host/dist/pool.js'), pool = P.createPool(Math.min(65535, ${+process.env.BLOCKS} * 16));
const sw = new Worker('/host/dist/swap-worker.js', { type: 'module' }); sw.postMessage({ ...pool, file: false }); await new Promise((r) => { sw.onmessage = r; });
const net = await (await import('/host/dist/net-host.js')).createNetwork({ relay: 'ws://127.0.0.1:1/wisp' });
const { fbufOpen } = await import('/host/dist/x11-fbuf.js');
let log = ''; const d = new TextDecoder(); window.__log = () => log;
const con = new WritableStream({ write(b) { const s = d.decode(b); log += s; const m = s.match(/@x ([\\d.]+ s): (.*)/); if (m) say('Linux: ' + m[2] + ' (' + m[1] + ' after boot, ' + sec() + ' in the page)'); } });
let cinc; const cin = new ReadableStream({ start(c) { cinc = c; } });
// __sh('ps'): runs a command in Linux (the console's shell after the desktop started) and gives back what it printed
let shq = Promise.resolve(); window.__sh = (cmd) => (shq = shq.then(async () => { const from = log.length; cinc.enqueue(new TextEncoder().encode(cmd + '\\n'));
  while (!/@@done/.test(log.slice(from))) await new Promise((r) => setTimeout(r, 100)); return log.slice(from).replace(/\\r/g, '').replace(/@@done[\\s\\S]*/, ''); }));
say('loading Linux and the desktop files...');
const MANIFEST = ${JSON.stringify(manifest)}, LAZY = ${LAZY}, PRELOAD = ${JSON.stringify(PRELOAD)}, DATATARS = ${JSON.stringify(dataTars)};
let pkg = null; if (LAZY) { const { startPkg } = await import('/pkg-host.js');
  pkg = await startPkg({ post: (m) => { if (m.t === 'hostcall') pkg.hostcallReply({ id: m.id, reply: { ok_call: false, error: 'no host here' } }); }, base: location.href, remote: await import('/host/dist/virtio/remote.js'), log: (t) => console.log(t.trimEnd()) }); window.__pkg = pkg; }
// the data tars are fetched and indexed while Linux boots (the packages worker queues their mount until its helper runs); the desktop starts once they are mounted
const dataP = pkg ? Promise.all(DATATARS.map(([u, p]) => pkg.loadTar(u, p))) : null;
const init = new Uint8Array(await initP);
say('starting Linux...');
// PRELOAD: the programs the desktop starts, fetched while Linux boots (two at a time, in the order they run) into the browser's cache, where the
// packages worker finds them when Linux asks: the Cache Storage it reads first (pkg-worker.js ASSETS, by URL; their URLs are immutable). The image comes first: it is what the boot waits for.
(async () => { const q = PRELOAD.filter((n) => MANIFEST[n]).map((n) => MANIFEST[n]); const one = async () => { for (let u; (u = q.shift());) try { await (await kept('walios-assets-v1', u)).arrayBuffer(); } catch {} }; await Promise.all([one(), one()]); })();
const m = await bootMachine({ pool, cpus: ${+(process.env.CPUS || 4)}, args: [...net.args, 'rdinit=/init', 'quiet', 'penguin.screen=' + SW + 'x' + SH, 'penguin.scale=' + K, ...(Q.get('compositor') === '1' ? ['penguin.compositor=1'] : [])], initcpio: init, plugins: [consoleDevice(cin, con), entropyDevice(), net.device, ...(pkg ? [pkg.device] : [])] });
if (pkg) pkg.run({ manifest: MANIFEST }).then(() => dataP).then(() => pkg.writeFiles({ '/run/pkg-ready': '1' })).then(() => say('Linux up; programs load the first time they run (' + sec() + ')'), (e) => say('packages: ' + e.message));
window.__m = m; m.closed.then(() => say('Linux stopped (' + sec() + ')'), (e) => say('Linux stopped: ' + e.message));
let xReady; const xUp = new Promise((r) => { xReady = r; });   // the desktop's own programs come first
// wait for X (a connection that opens), then attach as walios's page does: tcp-open for the X connection, fbuf-open for the screen
window.__xstage = 'probing'; let probes = 0;
for (;;) { probes++; try { (await net.connect(6000)).close(); break; } catch { await new Promise((r) => setTimeout(r, 300)); } }
window.__xstage = 'probed after ' + probes + ' tries at ' + sec();
const canvas = document.getElementById('c'); canvas.width = SW; canvas.height = SH; if (K > 1) { canvas.style.width = CW + 'px'; canvas.style.height = CH + 'px'; }
// attach(): tcp-open for the X connection, fbuf-open for the screen. walios-x11.js reads the screen's place once; when Xvfb's block moves in the
// shared memory (it grows and there is no room next to it: seen at 1.9 s, 1 launch in ~20), the page attaches again, so the picture follows.
const attach = () => { const ch = new MessageChannel(), fb = new MessageChannel(); net.tcpOpen(6000, ch.port2); fbufOpen(fb.port2, pool);
  const x = WaliosX11.attach(ch.port1, canvas, { pingTimeout: 600000, fbufPort: fb.port1, log: (t) => console.log('[x11] ' + t) }); x.onclose = (e) => { if (x === s) say('X connection closed: ' + (e?.message || '')); }; return x; };
let s = attach();
window.__xstage += ', attaching'; const info = await s.ready; window.__xstage += ', ready'; xReady(); say('connected to ' + info.vendor + ' ' + info.width + 'x' + info.height + (s.stats.fbuf ? ', screen read in place' : '') + ' (' + sec() + '); the desktop draws in about 10 s more. Click the screen to type into it.');
canvas.focus(); setTimeout(() => { st.style.display = 'none'; }, 30000);
window.__x11 = s; window.__net = net; window.__pool = pool;
window.__reattach = () => { const old = s; s = attach(); window.__x11 = s; try { old.close(); } catch {} };   // also from the console, to test it
{ const pp = new P.Pool(pool); let b0 = pp.display()?.base; setInterval(() => { const d = pp.display(); if (!d || d.base === b0) return; (window.__moves ||= []).push(b0 + '->' + d.base + '@' + sec()); b0 = d.base;
  if (s.stats.fbuf) window.__reattach(); }, 100); }
</script>`;
const pageBytes = Buffer.from(page);
const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]);
  if (p === '/__sent') { r.writeHead(200, { 'Content-Type': 'application/json' }); return r.end(JSON.stringify(sent)); }
  if (p === '/') return sendBytes(q, r, pageBytes, HD, { type: 'text/html', immutable: false });
  if (p === '/init.cpio') return sendBytes(q, r, init, HD);
  if (progs.has(p)) return sendBytes(q, r, progs.get(p), HD, { type: 'application/wasm' });
  if (/^\/[\w.-]+\.m?js$/.test(p) && fs.existsSync('.' + p)) return sendFile(q, r, '.' + p, HD, 'text/javascript');   // pkg-host.js and the modules of its worker
  const f = p.startsWith('/host/') ? path.resolve('host' + p.slice(5)) : p.startsWith('/walios/') ? path.join(WAL, p.slice(8)) : '';
  if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  sendFile(q, r, f, HD, typeOf(f)); });
srv.listen(+(process.argv[2] ?? 8791), '127.0.0.1', () => console.log('open http://127.0.0.1:' + srv.address().port + '/'));
