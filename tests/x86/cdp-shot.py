# CDP over --remote-debugging-pipe, from inside walios: start chromium-headless-shell (an i386
# ELF run through x86 user mode) with fd 3 = commands in, fd 4 = replies out, open a page,
# take a screenshot, write it as PNG. Prints timings.
#   python3 cdp-shot.py URL OUT.png [URL2 OUT2.png]
import os, sys, json, time, base64, subprocess

CHROME = '/usr/lib/chromium/chromium-headless-shell'
t0 = time.time()
if os.environ.get('CDP_FIFO'):
    # the shell started chrome with 3</tmp/cdp-in 4>/tmp/cdp-out (walios python cannot fork here)
    w_cmd = os.open(os.environ['CDP_FIFO'] + '-in', os.O_WRONLY)
    r_out = os.open(os.environ['CDP_FIFO'] + '-out', os.O_RDONLY)
    class _P:
        returncode = None
        def poll(self): return None
        def wait(self): return None
    p = _P()
else:
    r_cmd, w_cmd = os.pipe()      # we write -> chrome reads fd 3
    r_out, w_out = os.pipe()      # chrome writes fd 4 -> we read
    args = [CHROME, '--headless', '--no-sandbox', '--single-process', '--no-zygote', '--disable-gpu',
            '--js-flags=--jitless', '--remote-debugging-pipe', '--window-size=800,600', 'about:blank']
    sh = 'exec %s 3<&%d 4>&%d 2>/dev/null' % (' '.join(args), r_cmd, w_out)
    p = subprocess.Popen(['/bin/sh', '-c', sh], pass_fds=(r_cmd, w_out))
    os.close(r_cmd); os.close(w_out)
buf = b''
nid = 0
def send(method, params=None, session=None):
    global nid
    nid += 1
    m = {'id': nid, 'method': method, 'params': params or {}}
    if session: m['sessionId'] = session
    os.write(w_cmd, json.dumps(m).encode() + b'\0')
    return nid
def wait(id_):
    global buf
    while True:
        while b'\0' in buf:
            msg, buf = buf.split(b'\0', 1)
            o = json.loads(msg)
            if o.get('id') == id_:
                if 'error' in o: raise SystemExit('CDP error: %s' % o['error'])
                return o['result']
        d = os.read(r_out, 1 << 20)
        if not d: raise SystemExit('chrome closed the pipe (exit %s)' % p.poll())
        buf += d
def ms(): return int((time.time() - t0) * 1000)
v = wait(send('Browser.getVersion'))
print('[%6d ms] browser up: %s' % (ms(), v.get('product')), flush=True)
pairs = list(zip(sys.argv[1::2], sys.argv[2::2]))
target = wait(send('Target.createTarget', {'url': 'about:blank'}))['targetId']
sess = wait(send('Target.attachToTarget', {'targetId': target, 'flatten': True}))['sessionId']
wait(send('Page.enable', session=sess))
print('[%6d ms] target attached' % ms(), flush=True)
for url, out in pairs:
    t1 = time.time()
    wait(send('Page.navigate', {'url': url}, sess))
    # wait for load
    while True:
        r = wait(send('Runtime.evaluate', {'expression': 'document.readyState', 'returnByValue': True}, sess))
        if r['result'].get('value') == 'complete': break
        time.sleep(0.2)
    t2 = time.time()
    shot = wait(send('Page.captureScreenshot', {'format': 'png'}, sess))['data']
    png = base64.b64decode(shot)
    open(out, 'wb').write(png)
    t3 = time.time()
    title = wait(send('Runtime.evaluate', {'expression': 'document.title', 'returnByValue': True}, sess))['result'].get('value')
    print('[%6d ms] %s: page %d ms, screenshot %d ms, %d bytes PNG, title=%r' % (ms(), url, (t2 - t1) * 1000, (t3 - t2) * 1000, len(png), title), flush=True)
wait(send('Browser.close'))
p.wait()
print('[%6d ms] done, chrome exit %s' % (ms(), p.returncode))
