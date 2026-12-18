// HOOK=./t-pkg-hook.mjs for run-chrome.mjs: boots with walios's packages the way a walios host does. The page loads walios's own
// kernel/walios-backend.js, builds its run message (manifest, package index, lazy tars, blobs, env) and serves `apk add` with its hostChannel;
// pkg-host.js (the packages device) plays the kernel's part. Packages come from walios's mirrors on the internet.
// The script starts when the /bin stubs, the blobs and /tmp/.pkgenv (the run message's env) are in place.
//   KIND=tool|terminal (default tool)   PKGLOG=1: the device's log on the console   PKGFILES=file=/path,...: files put in the image (kept over walios's blobs)
import fs from 'node:fs'; import path from 'node:path'; import { rootfs } from './rootfs.mjs'; import { initLines } from './pkg-host.js';
// remote.mjs passes on the settings it finds written like this: process.env.KIND process.env.PKGLOG process.env.PKGFILES
const E = process.env;
// walios's own files from THIS checkout (the Mac's walios copy is shared and may be older): copied to bin/t/walios/, which remote.mjs syncs;
// a file not copied comes from the Mac's /walios/. PKGWALIOS=mac: the Mac's copy only.
const MINE = E.PKGWALIOS !== 'mac', WDIR = 'bin/t/walios';
if (MINE && fs.existsSync('../kernel/walios-backend.js')) for (const f of ['settings.json', 'package-index.json', 'kernel/walios-backend.js', 'kernel/walios-sitecustomize.py', 'kernel/cacert.pem', 'kernel/busybox.links',
  ...fs.readdirSync('../kernel/bin').map((n) => 'kernel/bin/' + n)]) { const to = path.join(WDIR, f); fs.mkdirSync(path.dirname(to), { recursive: true }); const a = fs.readFileSync('../' + f); if (!fs.existsSync(to) || !a.equals(fs.readFileSync(to))) fs.writeFileSync(to, a); }
const extra = (E.PKGFILES || '').split(',').filter(Boolean).map((p) => { const i = p.lastIndexOf('='); return { path: p.slice(i + 1).replace(/^\//, ''), data: fs.readFileSync(p.slice(0, i)) }; });
export const init = (script) => rootfs(initLines + 'n=0; until [ -e /tmp/.pkgready ]; do usleep 50000; n=$((n+1)); [ $n = 200 ] && { echo "[hook] waiting 10 s:"; grep walios /proc/mounts; ls -la /.walios /dev/hostcall; ps; }; [ $n -gt 1200 ] && { echo "[hook] packages not ready"; break; }; done\n. /tmp/.pkgenv\ncd /root\n' + script, extra);
export const page = `
const W = ${JSON.stringify(MINE ? '/p/' + WDIR + '/' : '/walios/')}; await import(W + 'kernel/walios-backend.js'); const B = globalThis.WALIOS_BACKEND, base = W + 'kernel/';
const { startPkg } = await import('/p/pkg-host.js');
let ch = null; const early = [];
const on = (m) => { if (!ch) return early.push(m); if (m.t === 'hostcall') ch.hostcall(m); else if (m.t === 'tar-mounted') ch.mounted(m); };
const pkg = await startPkg({ debug: ${JSON.stringify(E.PKGLOG || '')}, remote: await import('/host/dist/virtio/remote.js'), base: location.origin + base, post: on, log: (s) => { if (${!!E.PKGLOG}) console.log('[out] ' + s.trimEnd()); window.__pkglog = (window.__pkglog || '') + s; } });
window.__pkg = pkg; window.__plugins = async () => [pkg.device];
(async () => { const t0 = performance.now(); const pkgs = B.pkgIndex(base); console.log('[out] [hook] index'); const m = await B.runMessage({ kind: '${E.KIND || 'tool'}', pkgs, base });
  const fake = { postMessage(x) { if (x.t === 'add-pkg') pkg.addPkg(x); else if (x.t === 'mount-tar') pkg.mountTar(x); else if (x.t === 'hostcall-reply') pkg.hostcallReply(x); else if (x.t === 'stdin') {} } };
  ch = B.hostChannel({ worker: fake, pkgs, onScreen: () => {} }); for (const x of early.splice(0)) on(x);
  console.log('[out] [hook] run message: ' + Object.keys(m.manifest).length + ' programs'); await pkg.run(m); console.log('[out] [hook] stubs made'); const env = Object.entries(m.env).map(([k, v]) => 'export ' + k + "='" + String(v).replace(/'/g, "'\\\\''") + "'").join('\\n') + '\\n';
  const blobs = {}; for (const [k, v] of Object.entries(m.blobs || {})) { const b = new Uint8Array(v); if (new TextDecoder().decode(b.subarray(0, 17)) !== '#!busybox applet\\n' && !${JSON.stringify(extra.map((e) => '/' + e.path))}.includes(k)) blobs[k] = b; }   // walios's applet markers: here /bin has busybox's links
  await pkg.writeFiles(blobs, 0o755);
  await pkg.writeFiles({ '/tmp/.pkgenv': env }); await pkg.writeFiles({ '/tmp/.pkgready': '' });
  console.log('[out] [hook] packages ready in ' + Math.round(performance.now() - t0) + ' ms, ' + Object.keys(m.manifest).length + ' programs in the manifest');
})().catch((e) => console.log('[out] [hook] FAILED ' + (e.stack || e)));
`;
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
export function serve(q, r, p, H) {
  if (!p.startsWith('/p/')) return false; const f = path.resolve(p.slice(3));
  if (p.startsWith('/p/' + WDIR + '/') && !fs.existsSync(f)) { r.writeHead(302, { ...H, Location: '/walios/' + p.slice(WDIR.length + 4) + (q.url.includes('?') ? q.url.slice(q.url.indexOf('?')) : '') }); r.end(); return true; }   // the rest of walios: the Mac's copy
  if (!f.startsWith(path.resolve('.')) || !fs.existsSync(f)) { r.writeHead(404); r.end(); return true; }
  r.writeHead(200, { ...H, 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); return true;
}
