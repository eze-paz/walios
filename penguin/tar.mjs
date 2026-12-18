import zlib from 'node:zlib'; import fs from 'node:fs';
// .tar.gz -> [{path, data|dir}] under a prefix (plain ustar names + GNU long names)
export function untar(file, prefix) { const b = zlib.gunzipSync(fs.readFileSync(file)), out = []; let o = 0, long = null; const str = (a, n) => { let e = a; while (e < a + n && b[e]) e++; return b.toString('utf8', a, e); };
  while (o + 512 <= b.length && b[o]) { let name = str(o, 100); const size = parseInt(str(o + 124, 12), 8) || 0, t = String.fromCharCode(b[o + 156]), pre = str(o + 257, 5) === 'ustar' ? str(o + 345, 155) : ''; const d = b.subarray(o + 512, o + 512 + size); o += 512 + Math.ceil(size / 512) * 512;
    if (t === 'L') { long = d.toString().replace(/\0+$/, ''); continue; } if (long) { name = long; long = null; } else if (pre) name = pre + '/' + name;
    name = (prefix + name).replace(/\/$/, ''); if (t === '5') out.push({ path: name, dir: true }); else if (t === '0' || t === '\0') out.push({ path: name, data: d, mode: 0o644 }); }
  return out; }
