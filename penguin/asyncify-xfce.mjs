// The XFCE demo (x11-live.mjs) with every program asyncified, to feel what Asyncify costs. Runs on the Mac mini (never builds on the PC):
//   node asyncify-xfce.mjs list                      the wasm files of x11-live.mjs's image: path, bytes, already asyncified (for fork) or not
//   node asyncify-xfce.mjs build <out> <wasm-opt>    each of them through `wasm-opt --asyncify -O2` (no asyncify-imports: every import may unwind,
//                                                    the worst case) into <out>/<path in the image>; sizes into <out>/sizes.json
// Run it in the penguin folder that holds bin/ (the packages of t-x11-desktop.sh). ASYNC=<out> node x11-live.mjs then serves that set.
// A file that is asyncified already (the farm does it for fork: build/workarounds/asyncify-fork.txt) is copied as it is: the farm keeps no
// original, and running Asyncify twice over one module is not supported.
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url'; import crypto from 'node:crypto'; import { spawn } from 'node:child_process';
const { WALIOS } = await import(pathToFileURL(path.resolve('walios-dir.mjs')).href), { untarAll } = await import(pathToFileURL(path.resolve('rootfs.mjs')).href);
// the same list as x11-live.mjs (its SKIP, its LEAN filter)
const SKIP = /^(atril|ristretto|xfce4-taskmanager|netsurf|mousepad)$/, idx = JSON.parse(fs.readFileSync(WALIOS + '/package-index.json', 'utf8'));
const tars = idx.desktop.tars.filter((x) => !SKIP.test(x.name)).map((x) => x.file), demo = Object.keys(idx.files).filter((k) => k.endsWith('desktop-demo.tar.gz'));
const F = [...tars, ...demo].map((f) => 'bin/' + f.split('/').pop() + '=.').concat(Object.values(idx.desktop.programs).map((f) => { const b = 'bin/' + f.split('/').pop(); let n = b.split('/').pop().replace(/\.wasm$/, ''); if (n === 'xorg-server') n = 'Xvfb'; return b + '=usr/bin/' + n; }));
F.push('bin/python_cxx.wasm=usr/bin/python3');   // x11-live.mjs's PY=1
const LEANOUT = /^usr\/(share\/(locale|man|doc|gtk-doc|info)|include|lib\/(cmake|pkgconfig))(\/|$)|\.a$/;
const isWasm = (d) => d && typeof d !== 'string' && d.length > 8 && d[0] === 0 && d[1] === 0x61 && d[2] === 0x73 && d[3] === 0x6d;
const files = [];
for (const f of F) { const i = f.lastIndexOf('='), h = f.slice(0, i), g = f.slice(i + 1);
  const ents = /\.tar\.gz$/.test(h) ? untarAll(h, g) : [{ path: g.replace(/^\//, ''), data: fs.readFileSync(h) }];
  for (const e of ents) if (!LEANOUT.test(e.path) && isWasm(e.data)) files.push({ path: e.path, data: e.data, async: e.data.includes('asyncify_start_unwind') }); }
const [cmd, out, opt] = process.argv.slice(2);
if (cmd === 'list') { for (const f of files) console.log(f.path + ' ' + f.data.length + (f.async ? ' asyncified' : '')); console.log(files.length + ' files, ' + files.reduce((n, f) => n + f.data.length, 0) + ' bytes'); process.exit(0); }
if (cmd !== 'build' || !out || !opt) { console.log('node asyncify-xfce.mjs list | build <out> <wasm-opt>'); process.exit(1); }
// one conversion per content (the image has the same program under several names), 2 at a time
const sizes = {}, done = new Map(), jobs = [], tmp = path.join(out, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
for (const f of files) { const h = crypto.createHash('sha1').update(f.data).digest('hex'), dst = path.join(out, f.path); fs.mkdirSync(path.dirname(dst), { recursive: true });
  sizes[f.path] = { orig: f.data.length, kept: f.async };
  if (!done.has(h)) done.set(h, { f, h, dsts: [] }); done.get(h).dsts.push(dst); }
const one = async (j) => { const src = path.join(tmp, j.h + '.wasm'), res = path.join(tmp, j.h + '.async.wasm'), t = Date.now();
  if (!fs.existsSync(res)) { if (j.f.async) fs.writeFileSync(res, j.f.data);
    else { fs.writeFileSync(src, j.f.data); const code = await new Promise((r) => { const c = spawn('nice', [opt, '--asyncify', '-O2', src, '-o', res + '.part'], { stdio: ['ignore', 'inherit', 'inherit'] }); c.on('exit', r); });
      fs.rmSync(src, { force: true }); if (code !== 0) { console.log('FAILED ' + j.f.path); return; }
      // Xvfb with Asyncify (also the farm's fork-only kind) breaks on Penguin: through real fork, the keymap it pipes to xkbcomp arrives as
      // "syntax error: line 1 of stdin" and the server exits. Its instrumentation stays; only the export is renamed (same length), so that
      // Penguin forks it as it forks the programs without Asyncify (wali-adapter.js fork: no asyncify_start_unwind -> vforkBegin).
      if (/(^|\/)Xvfb$/.test(j.f.path)) { const d = fs.readFileSync(res + '.part'), a = Buffer.from('asyncify_start_unwind'), i = d.indexOf(a);
        if (i < 0 || d.indexOf(a, i + 1) >= 0) throw new Error('Xvfb: the export is not there once'); Buffer.from('asyncifx_start_unwind').copy(d, i); fs.writeFileSync(res + '.part', d); }
      fs.renameSync(res + '.part', res); } }
  const n = fs.statSync(res).size; for (const d of j.dsts) { fs.rmSync(d, { force: true }); fs.linkSync(res, d); }
  for (const f of files) if (j.dsts.includes(path.join(out, f.path))) sizes[f.path].async = n;
  console.log((j.f.async ? 'kept ' : 'asyncified ') + j.f.path + ' ' + j.f.data.length + ' -> ' + n + ' (' + ((Date.now() - t) / 1000).toFixed(1) + ' s)'); };
const q = [...done.values()].sort((a, b) => b.f.data.length - a.f.data.length);
await Promise.all([0, 1].map(async () => { for (let j; (j = q.shift());) await one(j); }));
fs.writeFileSync(path.join(out, 'sizes.json'), JSON.stringify(sizes, null, 1));
const sum = (k) => Object.values(sizes).reduce((n, s) => n + (s[k] || 0), 0);
console.log('files ' + files.length + ' (' + done.size + ' different), originals ' + sum('orig') + ' bytes, asyncified ' + sum('async') + ' bytes');
