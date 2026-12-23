// build/farm/cdn/split-desktop.mjs -- take the programs the XFCE session does not start out of the desktop demo's packages.
//
//   node build/farm/cdn/split-desktop.mjs <dir>                     writes <dir>/desktop/*, and the desktop section of package-index.json
//   DBX_CRED=... node build/farm/cdn/publish.mjs <dir> <names...>   (the command it prints) puts the files on the mirrors
//
// Every program is one static file of 15-30 MB, so 24 of them were 141 MB of the 204 MB a first visit downloaded.
// For each package in desktop.tars that holds such programs:
//   desktop/<package>.tar.gz    the package with a '#!wali-manifest' stub in each one's place (menus, icons, $PATH find it)
//   desktop/<program>.wasm.gz   the program: desktop.programs[<program>], which the kernel fetches when it is first run
// desktop.tars[].from keeps the package's own file, so this can be run again after a farm build: set `file` to the new
// package and drop `from`. desktop.soon: programs the page fetches once the desktop is up, so the first click does not wait.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { readIndex, writeIndex } from './package-index.mjs';

// What startxfce4-walios (and what it starts) runs; everything else over MIN bytes is split out.
const SESSION = new Set(['xfsettingsd', 'xfwm4', 'xfdesktop', 'xfce4-panel', 'wrapper-2.0', 'thunar', 'xfconfd', 'xfconf-query']);
const MIN = 5e6;
// In this order. A dock click runs exo-open -> xfce4-mime-helper -> the program.
const SOON = ['mousepad', 'xfce4-appfinder', 'exo-open', 'xfce4-mime-helper', 'xfce4-terminal', 'atril', 'ristretto', 'xfce4-taskmanager'];
const STUB = Buffer.from('#!wali-manifest\n');

const dir = process.argv[2];
if (!dir) { console.error('usage: node build/farm/cdn/split-desktop.mjs <dir>'); process.exit(2); }
fs.mkdirSync(path.join(dir, 'desktop'), { recursive: true });
const idx = readIndex(), names = [], pad = (n) => Buffer.alloc((512 - n % 512) % 512), gz = (b) => zlib.gzipSync(b, { level: 9 });
const out = (name, b) => { fs.writeFileSync(path.join(dir, name), b); names.push(name); };
for (const t of idx.desktop.tars) {
  const from = t.from || t.file, f = idx.files[from];
  const packed = Buffer.from(await (await fetch(f.dropbox)).arrayBuffer());
  if (crypto.createHash('sha256').update(packed).digest('hex') !== f.sha256) throw new Error(from + ': not the bytes the index names');
  const tar = zlib.gunzipSync(packed), parts = [], taken = [];
  for (let o = 0; o + 512 <= tar.length && tar[o];) {
    const h = Buffer.from(tar.subarray(o, o + 512)), size = parseInt(h.toString('latin1', 124, 136).replace(/\0/g, '').trim() || '0', 8), end = o + 512 + size;
    const base = h.toString('utf8', 0, 100).replace(/\0[^]*$/, '').split('/').pop(), body = tar.subarray(o + 512, end);
    if ((h[156] === 48 || h[156] === 0) && size > MIN && body.readUInt32BE(0) === 0x0061736d && !SESSION.has(base)) {
      if (taken.includes(base) || (idx.desktop.programs[base] || 'desktop/').indexOf('desktop/')) throw new Error(base + ': two programs of that name');
      out(`desktop/${base}.wasm.gz`, gz(body)); taken.push(base);
      idx.desktop.programs[base] = `desktop/${base}.wasm.gz`;
      h.write(STUB.length.toString(8).padStart(11, '0') + '\0', 124, 'latin1'); h.fill(32, 148, 156);
      h.write(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
      parts.push(h, STUB, pad(STUB.length));
    } else parts.push(h, body, pad(size));
    o = end + pad(size).length;
  }
  if (!taken.length) continue;
  t.from = from; t.file = `desktop/${t.name}.tar.gz`;
  out(t.file, gz(Buffer.concat([...parts, Buffer.alloc(1024)])));
  console.log(`${t.name}: ${(packed.length / 1e6).toFixed(1)} -> ${(fs.statSync(path.join(dir, t.file)).size / 1e6).toFixed(1)} MB, without ${taken.join(' ')}`);
}
idx.desktop.soon = SOON;
for (const p of SOON) if (!idx.desktop.programs[p]) throw new Error('soon: no program ' + p);
writeIndex(idx);
console.log(`\nnow: DBX_CRED=... node build/farm/cdn/publish.mjs ${dir} ${names.join(' ')}`);
