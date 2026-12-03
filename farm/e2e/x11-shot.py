# Root-window screenshot with a single GetImage (ZPixmap, depth 24, 32 bpp), written as binary PPM.
# Unlike xwd -root, no per-visual reconstruction (xwd's multi-visual path kicks in as soon as a
# depth-32 window exists).  python3 x11-shot.py <display> <out.ppm>
import socket, struct, sys
disp, out = int(sys.argv[1]), sys.argv[2]
s = socket.create_connection(('127.0.0.1', 6000 + disp))
def recvn(n):
    b = b''
    while len(b) < n:
        c = s.recv(min(1 << 20, n - len(b)))
        if not c: raise EOFError
        b += c
    return b
s.sendall(struct.pack('<BxHHHHxx', ord('l'), 11, 0, 0, 0))
head = recvn(8); body = recvn(struct.unpack('<H', head[6:8])[0] * 4)
vlen, nformats = struct.unpack('<H', body[16:18])[0], body[21]
off = 32 + ((vlen + 3) & ~3) + 8 * nformats
root = struct.unpack('<I', body[off:off + 4])[0]; w, h = struct.unpack('<HH', body[off + 20:off + 24])
s.sendall(struct.pack('<BBHIhhHHI', 73, 2, 5, root, 0, 0, w, h, 0xffffffff))
while True:
    r = recvn(32)
    if r[0] == 1: break
    if r[0] == 0: print('X error', r[1]); sys.exit(1)
data = recvn(struct.unpack('<I', r[4:8])[0] * 4)
bpl = len(data) // h
px = bytearray()
for y in range(h):
    row = data[y * bpl:y * bpl + 4 * w]
    for x in range(w):
        b, g, rr = row[4 * x], row[4 * x + 1], row[4 * x + 2]
        px += bytes((rr, g, b))
open(out, 'wb').write(b'P6\n%d %d\n255\n' % (w, h) + bytes(px))
print('__SHOT %dx%d' % (w, h))
