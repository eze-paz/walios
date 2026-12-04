# X11 proxy for debugging a client's drawing: listens on 127.0.0.1:6001 (display :1), forwards to
# :0, and logs the client's RENDER fills/solid colours, PutImage samples and CreateWindow depths.
#   python3 x11-trace.py [max_lines]   then run the client with DISPLAY=127.0.0.1:1
import socket, struct, sys

MAX = int(sys.argv[1]) if len(sys.argv) > 1 else 400
lines = [0]
def log(*a):
    if lines[0] < MAX: print(*a, flush=True)
    lines[0] += 1

import selectors
sel = selectors.DefaultSelector()

def client(c):
    up = socket.create_connection(('127.0.0.1', 6000))
    st = {'setup': True, 'render': int(sys.argv[2]) if len(sys.argv) > 2 else 137, 'buf': b''}
    def parse(b):
        if st['setup']:
            if len(b) < 12: return b
            n, d = struct.unpack('<HH', b[6:10]); total = 12 + ((n + 3) & ~3) + ((d + 3) & ~3)
            if len(b) < total: return b
            st['setup'] = False; b = b[total:]
        while len(b) >= 4:
            op, data, ln = b[0], b[1], struct.unpack('<H', b[2:4])[0]
            if ln == 0:
                if len(b) < 8: return b
                ln = struct.unpack('<I', b[4:8])[0]
            if len(b) < ln * 4: return b
            r = b[:ln * 4]; b = b[ln * 4:]
            if op == 1: log('CreateWindow 0x%x depth %d visual 0x%x mask 0x%x vals %s' % (struct.unpack('<I', r[4:8])[0], data, struct.unpack('<I', r[24:28])[0], struct.unpack('<I', r[28:32])[0], r[32:].hex()))
            elif op == 62: log('CopyArea src 0x%x dst 0x%x gc 0x%x %d,%d %dx%d' % (struct.unpack('<III', r[4:16]) + struct.unpack('<hhHH', r[16:20] + r[24:28])))
            elif op == 2: log('ChangeWindowAttributes 0x%x mask 0x%x vals %s' % (struct.unpack('<II', r[4:12]) + (r[12:].hex(),)))
            elif op == 55: log('CreateGC 0x%x on 0x%x mask 0x%x vals %s' % (struct.unpack('<III', r[4:16]) + (r[16:].hex(),)))
            elif op == 56: log('ChangeGC 0x%x mask 0x%x vals %s' % (struct.unpack('<II', r[4:12]) + (r[12:].hex(),)))
            elif op == 70: log('PolyFillRectangle 0x%x gc 0x%x' % struct.unpack('<II', r[4:12]))
            elif op == 53: log('CreatePixmap 0x%x depth %d %dx%d' % (struct.unpack('<I', r[4:8])[0], data, *struct.unpack('<HH', r[12:16])))
            elif op == 72:
                fmt, depth = data, r[21]
                w, h = struct.unpack('<HH', r[12:16]); px = r[24:24 + 16]
                log('PutImage fmt %d depth %d %dx%d first px %s' % (fmt, depth, w, h, px.hex()))
            elif op == st['render']:
                minor = data
                if minor == 26: log('R.FillRectangles op %d color %s' % (r[4], ' '.join('%04x' % v for v in struct.unpack('<HHHH', r[12:20]))))
                elif minor == 33: log('R.CreateSolidFill color %s' % ' '.join('%04x' % v for v in struct.unpack('<HHHH', r[8:16])))
                elif minor == 8: log('R.Composite op %d src 0x%x mask 0x%x dst 0x%x' % ((r[4],) + struct.unpack('<III', r[8:20])))
                elif minor == 4: log('R.CreatePicture pid 0x%x drawable 0x%x format %d' % struct.unpack('<III', r[4:16]))
                elif minor in (23, 24, 25): 0 and log('R.CompositeGlyphs%d op %d' % ({23: 8, 24: 16, 25: 32}[minor], r[4]))
                elif minor == 20: pass
                elif minor == 10: log('R.Trapezoids op %d' % r[4])
                elif minor in (34, 35, 36): log('R.Gradient minor %d' % minor)
        return b
    c.setblocking(False); up.setblocking(False)
    sel.register(c, selectors.EVENT_READ, (c, up, st, parse))
    sel.register(up, selectors.EVENT_READ, (up, c, None, None))

srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(('127.0.0.1', 6001)); srv.listen(8); print('__TRACE_READY', flush=True)
srv.setblocking(False); sel.register(srv, selectors.EVENT_READ, None)
while True:
    for key, _ in sel.select():
        if key.data is None:
            c, _ = srv.accept(); client(c); continue
        src, dst, st, parse = key.data
        try: d = src.recv(65536)
        except BlockingIOError: continue
        except OSError: d = b''
        if not d:
            sel.unregister(src); src.close(); continue
        dst.setblocking(True); dst.sendall(d); dst.setblocking(False)
        if parse: st['buf'] = parse(st['buf'] + d)
