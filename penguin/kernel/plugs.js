// Plug points of Penguin's core (machine.js) for the parts other people build. A plug is an object; every field is optional:
//
//   name                      for messages
//   setup({ post, log })      before boot -> { devices: [virtio devices], args: [kernel arguments] }   (post: to the machine's owner)
//   initLines(machine)        shell lines, run once after boot in the base namespace (mount what every conversation shares,
//                             start helpers: they are in the base namespace, so a conversation's killall never reaches them)
//   sessionLines(session)     shell lines run inside a new conversation's namespace before its first command; $M is that
//                             conversation's root (e.g. `mount -t virtiofs home$SID $M/root`); session.sid, session.plug (yours: session.plug[name])
//   beforeRun(session, msg)   awaited before each run's process starts (msg = walios's run message); session.ensure() -> holder pid
//   afterRun(session, msg, code)  awaited after the run's root process ended, before 'exit' is sent (close files, end-of-run passes)
//   messages: { t: (session, msg) => ... }   walios messages this plug answers; return undefined to pass the message on.
//                             session.send(msg, transfer) answers the conversation; session.holder is the pid holding its namespace
//                             (machine.procs(pid), machine.signalAll(pid, sig), machine.ctl(argv, { stdin, raw }) run things inside Linux;
//                             a conversation's root is /run/pg/s/<sid>/m, in the base namespace too)
//   end(session)              the conversation is over
//
// The stubs below answer every message the other parts will take over, the way walios's kernel answers when that part is missing.
// A plug placed before them in startMachine({ plugs }) wins.
// a shell line inside a conversation's namespace ($1 = arg); null before the conversation has one
const inConv = (s, script, arg) => (s.holder ? s.mach.ctl(['/usr/bin/nsenter', '-t', String(s.holder), '-m', '-r', '-w', '/bin/sh', '-c', script, 'sh', String(arg)]).catch(() => null) : Promise.resolve(null));
const keep = (name) => (s, m) => { s.plug[name] = m; return true; };
export const stubs = {
  name: 'stubs',
  messages: {
    // files (pg-files): the OPFS bridge's SharedArrayBuffer, the disk image's operations
    'opfs-sab': keep('opfs-sab'),
    'fsop': (s, m) => { s.send({ t: 'fsop-r', id: m.id, ok: false, err: 'ENOSYS: no disk image in this kernel' }); return true; },
    'disk-sync': (s, m) => { s.send({ t: 'disk-synced', id: m.id }); return true; },
    // a conversation's RAM state for the host to keep (walios: a tar of /tmp, /usr/local, /opt): stateless answer, the host then forgets it
    'vm-snapshot': (s, m) => { s.send({ t: 'vm-snapshot', id: m.id, files: 0, skipped: 0, bytes: 0, pkgs: [] }); return true; },
    'host-read': keep('host-read'), 'host-read-r': () => true,
    // packages and host calls (pg-packages)
    'add-pkg': keep('add-pkg'),
    'mount-tar': (s, m) => { s.send({ t: 'tar-mounted', url: m.url, ok: false, err: 'packages are not connected to this kernel yet' }); return true; },
    'hostcall-reply': () => true,
    // network (pg-net-x11)
    'wisp-sab': keep('wisp-sab'),
    // loopback and X11 (pg-net-x11)
    'listening': (s, m) => { s.send({ t: 'listening', id: m.id, ports: [], auto: [] }); return true; },
    'autostart': keep('autostart'),
    'tcp-open': (s, m) => { try { m.mp.postMessage({ t: 'refused', why: 'nothing is listening on 127.0.0.1:' + m.dport }); m.mp.close(); } catch (_) {} s.send({ t: 'tcp-closed', dport: m.dport }); return true; },
    'fbuf-open': (s, m) => { try { m.mp.postMessage({ t: 'fbuf', ok: false, why: 'no X display in this kernel yet' }); m.mp.close(); } catch (_) {} return true; },
    // walios debugging aids
    // a file of the conversation, as walios answers them: dumpfile its bytes (base64), readfile its size, or a folder's first 12 names
    'dumpfile': (s, m) => { inConv(s, '[ -f "$1" ] && base64 "$1" | tr -d "\\n"', m.path).then((r) => s.send({ t: 'dumpfile', path: m.path, b64: r && !r.code ? r.out : null })); return true; },
    'readfile': (s, m) => { inConv(s, 'if [ -d "$1" ]; then echo d; ls -A "$1" | head -12; elif [ -f "$1" ]; then echo f; wc -c < "$1"; fi', m.path).then((r) => {
      const l = (r && !r.code ? r.out : '').split('\n').filter(Boolean), d = l[0] === 'd';
      s.send({ t: 'readfile', path: m.path, size: l[0] === 'f' ? +l[1] : -1, isdir: d, kids: d ? l.slice(1) : null }); }); return true; },
  },
};
