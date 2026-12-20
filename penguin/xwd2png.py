# xwd2png.py run.log out.png: the gzipped base64 Xvfb screen between @@FB and @@END -> PNG
import sys, re, base64, gzip, struct, zlib
t = open(sys.argv[1], encoding='utf-8', errors='replace').read()
m = re.search(r'@@FB\s*([A-Za-z0-9+/=\s]+?)\s*@@END', t)
d = base64.b64decode(re.sub(r"\s", "", m.group(1)))
h = struct.unpack('>25I', d[:100]); hs, w, hgt, bpl, ncol = h[0], h[4], h[5], h[12], h[19]
px = d[hs + ncol * 12:]
n = h[11] // 8  # bytes per pixel: 4, or 3 when the server hands back 24-bit pixels (seen under XFCE)
rows = b''.join(b'\0' + bytes(c for i in range(w) for c in (px[y*bpl+n*i+2], px[y*bpl+n*i+1], px[y*bpl+n*i])) for y in range(hgt))
chunk = lambda k, b: struct.pack('>I', len(b)) + k + b + struct.pack('>I', zlib.crc32(k + b))
open(sys.argv[2], 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, hgt, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows, 6)) + chunk(b'IEND', b''))
print(w, hgt, 'written')
