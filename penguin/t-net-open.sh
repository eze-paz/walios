# a server for t-net-open.js that starts when the page asks for it (a connection to port 7776), on port 7777, 2 s later; with t-net-in.sh's servers
( nc -l -p 7776 </dev/null >/dev/null; sleep 2; cd /srv && exec python3 -m http.server 7777 >/dev/null 2>&1 ) &
# a web server that takes 100 waiting connections (python's http.server takes 5)
( cd /srv && exec python3 -c "import http.server as h; h.ThreadingHTTPServer.request_queue_size = 128; h.test(HandlerClass=h.SimpleHTTPRequestHandler, ServerClass=h.ThreadingHTTPServer, port=8005)" >/dev/null 2>&1 ) &
