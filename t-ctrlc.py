import os, pty, time, subprocess, sys
for k in range(6):
    m, s = pty.openpty(); t = time.time()
    p = subprocess.Popen(['python3', '-c', 'import fcntl, termios\nfcntl.ioctl(0, termios.TIOCSCTTY, 0)\nprint(1, flush=True)\nwhile True: pass'], stdin=s, stdout=s, stderr=s, start_new_session=True)
    os.read(m, 99); a = time.time() - t; time.sleep(.5); os.write(m, b'\x03'); t = time.time(); r = 'late'
    for i in range(100):
        if p.poll() is not None: r = 'ended %s' % p.returncode; break
        time.sleep(.1)
        if i % 20 == 19: print('  %.1f s' % (time.time() - t), open('/proc/%d/status' % p.pid).read().split('State:')[1][:14].strip(), [l for l in open('/proc/%d/status' % p.pid) if l[:6] in ('SigPnd', 'ShdPnd', 'SigCgt')], flush=True)
    print('@', k, 'start %.1f s,' % a, r, 'after %.1f s' % (time.time() - t), flush=True)
    if r == 'late': p.kill(); p.wait(); print('  output', os.read(m, 999))
    os.close(m); os.close(s)
