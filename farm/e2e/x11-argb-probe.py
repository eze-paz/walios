# Raw X11 client: draws known pixels into a depth-32 (ARGB) window and reads them back.
# The 32-bit visual exists only with the Composite extension, which redirects such windows
# offscreen and composites them into the parent. GTK apps that use the RGBA visual (xfce4-panel)
# came out with R and G zeroed on walios' Xvfb. Checks, for pixel 0xff336699 (opaque):
#   window GetImage (the offscreen pixmap)  and  root GetImage (after compositing)
# Also a 50%-alpha pixel (0x80336699 premultiplied = 0x801a334d) composited over black.
import socket, struct, sys, time

disp = int(sys.argv[1]) if len(sys.argv) > 1 else 0
t0 = time.time(); s = None
while time.time() - t0 < 60:
    try: s = socket.create_connection(('127.0.0.1', 6000 + disp), timeout=10); break
    except OSError: time.sleep(0.5)
if s is None: print('connect failed'); sys.exit(1)

def recvn(n):
    b = b''
    while len(b) < n:
        c = s.recv(n - len(b))
        if not c: raise EOFError
        b += c
    return b

s.sendall(struct.pack('<BxHHHHxx', ord('l'), 11, 0, 0, 0))
head = recvn(8); extra = struct.unpack('<H', head[6:8])[0]; body = recvn(extra * 4)
(release, rid_base, rid_mask, motion, vlen, maxreq, nscreens, nformats) = struct.unpack('<IIIIHHBB', body[:22])
off = 32 + ((vlen + 3) & ~3) + 8 * nformats
root, cmap0, white, black = struct.unpack('<IIII', body[off:off + 16])
rdepth, ndepths = body[off + 38], body[off + 39]
p = off + 40; v32 = None
for _ in range(ndepths):
    d, nv = body[p], struct.unpack('<H', body[p + 2:p + 4])[0]; p += 8
    for _ in range(nv):
        vid, cls, bits, ents, rm, gm, bm = struct.unpack('<IBBHIII', body[p:p + 20])
        if d == 32 and v32 is None: v32 = (vid, rm, gm, bm)
        p += 24
print('root depth %d, depth-32 visual %s' % (rdepth, v32 and ('0x%x masks %06x %06x %06x' % v32)))
if not v32: print('__NO32'); sys.exit(0)

rid = [rid_base]
def newid(): rid[0] += 1; return rid[0]
def reply():
    while True:
        h = recvn(32)
        if h[0] == 0: print('X error code %d major %d minor %d' % (h[1], h[10], struct.unpack('<H', h[8:10])[0])); return None
        if h[0] == 1: return h + recvn(struct.unpack('<I', h[4:8])[0] * 4)

cm, win, gc = newid(), newid(), newid()
s.sendall(struct.pack('<BBHIII', 78, 0, 4, cm, root, v32[0]))                    # CreateColormap AllocNone
# CreateWindow depth 32: CWBackPixel|CWBorderPixel|CWColormap (back = transparent black)
s.sendall(struct.pack('<BBHIIhhHHHHII', 1, 32, 11, win, root, 20, 20, 200, 100, 0, 1, v32[0], 0x2 | 0x8 | 0x2000)
          + struct.pack('<III', 0, 0, cm))
s.sendall(struct.pack('<BxHI', 8, 2, win))                                        # MapWindow
s.sendall(struct.pack('<BxHIII', 55, 5, gc, win, 0x4) + struct.pack('<I', 0xff336699))   # CreateGC fg
s.sendall(struct.pack('<BxHII', 70, 5, win, gc) + struct.pack('<hhHH', 0, 0, 100, 100))  # left half opaque
s.sendall(struct.pack('<BxHIII', 56, 4, gc, 0x4, 0x801a334d))                    # ChangeGC fg = 50% premult
s.sendall(struct.pack('<BxHII', 70, 5, win, gc) + struct.pack('<hhHH', 100, 0, 100, 100))
time.sleep(1.0)
def px(drawable, x, y):
    s.sendall(struct.pack('<BBHIhhHHI', 73, 2, 5, drawable, x, y, 1, 1, 0xffffffff))
    r = reply(); return None if r is None else struct.unpack('<I', r[32:36])[0]
for name, d, x, y in [('window opaque', win, 50, 50), ('window 50%', win, 150, 50),
                      ('root opaque', root, 70, 70), ('root 50%', root, 170, 70)]:
    v = px(d, x, y); print('%-14s 0x%08x' % (name, v) if v is not None else name + ' ERR')

# --- RENDER (what cairo/GTK draws with) ---
def ext(name):
    n = name.encode(); s.sendall(struct.pack('<BxHH2x', 98, 2 + (len(n) + 3) // 4, len(n)) + n + b'\0' * ((4 - len(n) % 4) % 4))
    r = reply(); return r[9] if r and r[8] else None
R = ext('RENDER'); print('RENDER opcode', R)
s.sendall(struct.pack('<BBHII', R, 0, 3, 0, 11))  # QueryVersion 0.11
reply()
s.sendall(struct.pack('<BBH', R, 1, 1))           # QueryPictFormats
r = reply(); nf = struct.unpack('<I', r[8:12])[0]; fmts = {}
for i in range(nf):
    f = r[32 + 28 * i: 60 + 28 * i]
    fid, typ, depth, rs, rm, gs, gm, bs, bm, as_, am = struct.unpack('<IBB2xHHHHHHHH', f[:24])
    fmts[(depth, rs, rm, gs, gm, bs, bm, as_, am)] = fid
f32 = fmts.get((32, 16, 255, 8, 255, 0, 255, 24, 255)); f24 = fmts.get((24, 16, 255, 8, 255, 0, 255, 0, 0))
print('formats a8r8g8b8 %s x8r8g8b8 %s (%d formats)' % (f32, f24, nf))
win2 = newid()
s.sendall(struct.pack('<BBHIIhhHHHHII', 1, 32, 11, win2, root, 300, 20, 200, 100, 0, 1, v32[0], 0x2 | 0x8 | 0x2000) + struct.pack('<III', 0, 0, cm))
s.sendall(struct.pack('<BxHI', 8, 2, win2))
pic = newid()
s.sendall(struct.pack('<BBHIII', R, 4, 5, pic, win2, f32) + struct.pack('<I', 0))     # CreatePicture
# FillRectangles op Src color r=0x3333 g=0x6666 b=0x9999 a=0xffff
s.sendall(struct.pack('<BBHBxxxIHHHH', R, 26, 7, 1, pic, 0x3333, 0x6666, 0x9999, 0xffff) + struct.pack('<hhHH', 0, 0, 100, 100))
# upload 32bpp ARGB image to a depth-32 pixmap, then Composite Src pixmap->window (right half)
pm, pgc, ppic = newid(), newid(), newid()
s.sendall(struct.pack('<BBHIIHH', 53, 32, 4, pm, root, 100, 100))
s.sendall(struct.pack('<BxHIII', 55, 4, pgc, pm, 0))
row = struct.pack('<I', 0xff336699) * 100
s.sendall(struct.pack('<BBHIIHHhhBB2x', 72, 2, 6 + 100 * 100, pm, pgc, 100, 100, 0, 0, 0, 32) + row * 100)
s.sendall(struct.pack('<BBHIII', R, 4, 5, ppic, pm, f32) + struct.pack('<I', 0))
s.sendall(struct.pack('<BBHBxxxIIIhhhhhhHH', R, 8, 9, 1, ppic, 0, pic, 0, 0, 0, 0, 100, 0, 100, 100))
time.sleep(1.0)
for name, d, x, y in [('render fill win', win2, 50, 50), ('render comp win', win2, 150, 50),
                      ('render fill root', root, 350, 70), ('render comp root', root, 450, 70), ('pixmap', pm, 5, 5)]:
    v = px(d, x, y); print('%-16s 0x%08x' % (name, v) if v is not None else name + ' ERR')

# --- 32-bit offscreen -> 24-bit window (GTK's normal path), solid fills, repeat ---
w3, p3 = newid(), newid()
s.sendall(struct.pack('<BBHIIhhHHHHII', 1, 0, 9, w3, root, 20, 200, 400, 100, 0, 1, 0, 0x2) + struct.pack('<I', 0))
s.sendall(struct.pack('<BxHI', 8, 2, w3))
s.sendall(struct.pack('<BBHIII', R, 4, 5, p3, w3, f24) + struct.pack('<I', 0))
s.sendall(struct.pack('<BBHBxxxIIIhhhhhhHH', R, 8, 9, 3, ppic, 0, p3, 0, 0, 0, 0, 0, 0, 50, 100))     # Over pixmap -> win24
s.sendall(struct.pack('<BBHBxxxIIIhhhhhhHH', R, 8, 9, 1, ppic, 0, p3, 0, 0, 0, 0, 50, 0, 50, 100))    # Src
sf = newid()
s.sendall(struct.pack('<BBHIHHHH', R, 33, 4, sf, 0x3333, 0x6666, 0x9999, 0xffff))                     # CreateSolidFill
s.sendall(struct.pack('<BBHBxxxIIIhhhhhhHH', R, 8, 9, 3, sf, 0, p3, 0, 0, 0, 0, 100, 0, 50, 100))     # Over solid -> win24
s.sendall(struct.pack('<BBHBxxxIHHHH', R, 26, 7, 1, p3, 0x3333, 0x6666, 0x9999, 0xffff) + struct.pack('<hhHH', 150, 0, 50, 100))
# 1x1 repeat ARGB pixmap (cairo's solid-colour source on old RENDER)
pm1, g1, pp1 = newid(), newid(), newid()
s.sendall(struct.pack('<BBHIIHH', 53, 32, 4, pm1, root, 1, 1)); s.sendall(struct.pack('<BxHIII', 55, 4, g1, pm1, 0))
s.sendall(struct.pack('<BBHIIHHhhBB2x', 72, 2, 7, pm1, g1, 1, 1, 0, 0, 0, 32) + struct.pack('<I', 0xff336699))
s.sendall(struct.pack('<BBHIII', R, 4, 6, pp1, pm1, f32) + struct.pack('<II', 1, 1))                  # CPRepeat=Normal
s.sendall(struct.pack('<BBHBxxxIIIhhhhhhHH', R, 8, 9, 3, pp1, 0, p3, 0, 0, 0, 0, 200, 0, 50, 100))
# ARGB pixmap Over ARGB pixmap then -> win24 (offscreen group)
pm2, g2, pp2 = newid(), newid(), newid()
s.sendall(struct.pack('<BBHIIHH', 53, 32, 4, pm2, root, 50, 100)); s.sendall(struct.pack('<BxHIII', 55, 4, g2, pm2, 0))
s.sendall(struct.pack('<BBHIII', R, 4, 5, pp2, pm2, f32) + struct.pack('<I', 0))
s.sendall(struct.pack('<BBHBxxxIHHHH', R, 26, 7, 1, pp2, 0, 0, 0, 0) + struct.pack('<hhHH', 0, 0, 50, 100))
s.sendall(struct.pack('<BBHBxxxIIIhhhhhhHH', R, 8, 9, 3, sf, 0, pp2, 0, 0, 0, 0, 0, 0, 50, 100))
s.sendall(struct.pack('<BBHBxxxIIIhhhhhhHH', R, 8, 9, 3, pp2, 0, p3, 0, 0, 0, 0, 250, 0, 50, 100))
time.sleep(1.0)
for name, x in [('over pm->24', 25), ('src pm->24', 75), ('solid over->24', 125), ('fill 24', 175), ('repeat1x1->24', 225), ('group->24', 275)]:
    v = px(root, 20 + x, 250); print('%-16s 0x%08x' % (name, v & 0xffffff) if v is not None else name + ' ERR')

# --- the panel's exact path: depth-32 pixmap, RENDER Clear + Src fill, core CopyArea -> depth-32 window ---
w4, pm4, pp4, g4 = newid(), newid(), newid(), newid()
s.sendall(struct.pack('<BBHIIhhHHHHII', 1, 32, 11, w4, root, 20, 320, 200, 50, 0, 1, v32[0], 0x2 | 0x8 | 0x2000) + struct.pack('<III', 0, 0, cm))
s.sendall(struct.pack('<BxHI', 8, 2, w4))
s.sendall(struct.pack('<BBHIIHH', 53, 32, 4, pm4, root, 200, 50))
s.sendall(struct.pack('<BBHIII', R, 4, 5, pp4, pm4, f32) + struct.pack('<I', 0))
s.sendall(struct.pack('<BBHBxxxIHHHH', R, 26, 7, 0, pp4, 0, 0, 0, 0) + struct.pack('<hhHH', 0, 0, 200, 50))
s.sendall(struct.pack('<BBHBxxxIHHHH', R, 26, 7, 1, pp4, 0x3535, 0x3535, 0x3535, 0xffff) + struct.pack('<hhHH', 0, 0, 200, 50))
s.sendall(struct.pack('<BxHIII', 55, 6, g4, pm4, 0x10100) + struct.pack('<II', 1, 0))   # graphics-exposures, subwindow-mode like cairo
s.sendall(struct.pack('<BxHIIIhhhhHH', 62, 7, pm4, w4, g4, 0, 0, 0, 0, 200, 50))
time.sleep(1.0)
for name, d, x, y in [('pm32 (src)', pm4, 10, 10), ('win32 after copy', w4, 10, 10), ('root after copy', root, 30, 330)]:
    v = px(d, x, y); print('%-16s 0x%08x' % (name, v) if v is not None else name + ' ERR')
print('__ARGBDONE')
