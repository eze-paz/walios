// HOOK=./t-ro-hook.mjs for run-chrome.mjs (pg-mem-opts). A browser profile on disk (as a person's browser; Playwright's off-the-record one
// keeps OPFS and the HTTP cache in RAM), and the browser's memory (Mac: footprint of all its processes, summed) when the page logs a line that
// matches MEMAT (default: t-x11-desktop-page.js's "input:" check, about 12 s after XFCE is drawn): printed as "MEM <MEMAT> <MB>".
// RO=1 (pg-mem-opt5): FILES (and Python's library) go into an EROFS image (erofs.mjs) that the page serves through a virtio block device
// (host/dist/virtio/block.js), read with HTTP range requests, instead of into the initramfs. The guest mounts it on /ro; each of its folders is
// laid under the initramfs's folder of the same name (an overlay, writes go to RAM above it) or linked when the initramfs has none.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
import { rootfs, untarAll, convert } from './rootfs.mjs'; import { untar } from './tar.mjs'; import { erofsImage } from './erofs.mjs';
const RO = !!process.env.RO, MEMAT = new RegExp(process.env.MEMAT || '(ok|FAIL) +input:'), mac = process.platform === 'darwin';
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'penguin-ro-prof-')), img = path.join(os.tmpdir(), 'penguin-ro-' + process.pid + '.img');
process.on('exit', () => { try { fs.rmSync(prof, { recursive: true, force: true }); } catch {} try { fs.rmSync(img, { force: true }); } catch {} });

// --- memory of the browser's processes (as t-idlemem.mjs)
const NAMES = /webkit|webcontent|playwright|minibrowser|firefox|plugin-container|chrom|gpu|networking/i;
const list = () => (mac ? execFileSync('ps', ['-axo', 'pid=,rss=,comm=']).toString().trim().split('\n').map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)/); return { id: +m[1], ram: m[2] * 1024, name: m[3] }; }) : []).filter((p) => NAMES.test(p.name));
const print = (id) => { try { const m = execFileSync('footprint', ['-p', String(id)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().match(/Footprint: ([\d.]+) (\w)B/); return m[1] * { K: 1024, M: 1048576, G: 2 ** 30 }[m[2]]; } catch { return 0; } };
const old = new Set(list().map((p) => p.id));
const used = () => { const l = list().filter((p) => !old.has(p.id)); const mb = (x) => Math.round(x / 1048576); return { own: mb(l.reduce((s, p) => s + print(p.id), 0)), ram: mb(l.reduce((s, p) => s + p.ram, 0)) }; };
let marked = false;
export const launch = async (B) => { const b = await B.launchPersistentContext(prof, { headless: true }); const np = b.newPage.bind(b);
  b.newPage = async () => { const pg = await np(); pg.on('console', (m) => { if (!marked && MEMAT.test(m.text())) { marked = true; const u = used(); console.log(`MEM ${process.env.MEMAT || 'desktop'} ${u.own} MB (ram ${u.ram})`); } }); return pg; };
  return b; };

// --- RO=1: the image
let size = 0;
const PRE = `mkdir -p /ro /run/ov && mount -t erofs -o ro /dev/vda /ro || echo "FAIL erofs mount"
for d in /ro/*; do n=\${d#/ro/}; case $n in proc|sys|dev|run|tmp|ro) continue;; esac
  if [ -d /$n ] && [ ! -L /$n ]; then mkdir -p /run/ov/$n/u /run/ov/$n/w && mount -t overlay ro$n -o lowerdir=/$n:/ro/$n,upperdir=/run/ov/$n/u,workdir=/run/ov/$n/w /$n || echo "FAIL overlay $n"
  elif [ ! -e /$n ]; then ln -s /ro/$n /$n; fi; done
`;
export const init = RO ? (script) => {
  const files = process.env.FILES || ''; delete process.env.FILES;
  const more = files.split(',').filter(Boolean).flatMap((s) => { const i = s.lastIndexOf('='), h = s.slice(0, i), g = s.slice(i + 1).replace(/^\//, ''); return /\.tar\.gz$/.test(h) ? untarAll(h, g) : [{ path: g, data: fs.readFileSync(h) }]; })
    .map((x) => (x.data && typeof x.data !== 'string' ? { ...x, data: convert(x.data) } : x));
  const py = [{ path: 'py', dir: true }, ...untar('bin/pylib.tar.gz', 'py/'), { path: 'site-packages', dir: true }, { path: 'usr/bin/python3', data: convert(fs.readFileSync('bin/python_cxx.wasm')) }];   // what run-chrome.mjs's own image has
  const t0 = Date.now(), r = erofsImage([...py, ...more], img); size = r.size;
  console.log(`[ro] EROFS image ${Math.round(size / 1048576)} MB: ${r.files} files, ${r.dirs} folders, ${r.links} links (${Date.now() - t0} ms)`);
  const cp = rootfs('export PYTHONHOME=/py PYTHONPATH=/site-packages/_shims:/py/Lib:/site-packages PYTHONDONTWRITEBYTECODE=1\n' + PRE + 'cd /root\n' + script, []);
  process.env.FILES = files; return cp;
} : undefined;
export const page = RO ? `
window.__plugins = async () => { const { blockDevice } = await import('/host/dist/index.js'), size = +(await (await fetch('/ro.size')).text());
  return [blockDevice({ capacity: size, async read(offset, target) { const r = await fetch('/ro.img', { headers: { Range: 'bytes=' + offset + '-' + (offset + target.byteLength - 1) } });
    const b = new Uint8Array(await r.arrayBuffer()); target.set(b); return b.length; } })]; };
` : '';
export const serve = (q, r, p, H) => {
  if (!RO) return false;
  if (p === '/ro.size') { r.writeHead(200, { ...H, 'Content-Type': 'text/plain' }); r.end(String(size)); return true; }
  if (p === '/ro.img') { const m = /bytes=(\d+)-(\d+)/.exec(q.headers.range || ''); const a = m ? +m[1] : 0, z = m ? Math.min(+m[2], size - 1) : size - 1;
    r.writeHead(m ? 206 : 200, { ...H, 'Content-Type': 'application/octet-stream', 'Content-Length': z - a + 1, ...(m && { 'Content-Range': `bytes ${a}-${z}/${size}` }) });
    fs.createReadStream(img, { start: a, end: z }).pipe(r); return true; }
  return false;
};
