# servers inside Linux, for the page (t-net-page.js); ends when the page connects to port 8099
mkdir /srv; cd /srv; wget -q -O big 'http://web.test/down?n=50000000'; echo '<h1>from Linux</h1>' >index.html
python3 -m http.server 8000 >/dev/null 2>&1 & python3 -m http.server -b 127.0.0.1 8001 >/dev/null 2>&1 & python3 -m http.server -b 10.0.2.15 8002 >/dev/null 2>&1 &
python3 - <<'E' &
import socketserver, hashlib
class H(socketserver.BaseRequestHandler):
    def handle(self):
        h = hashlib.sha256(); n = 0
        while b := self.request.recv(1 << 18): h.update(b); n += len(b)
        self.request.sendall(b'%d %s' % (n, h.hexdigest().encode()))
socketserver.ThreadingTCPServer.request_queue_size = 100
socketserver.ThreadingTCPServer(('', 8003), H).serve_forever()
E
nc -l -p 8099 </dev/null; echo "page is done"
