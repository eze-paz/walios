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
    'dumpfile': (s, m) => { s.send({ t: 'dumpfile', path: m.path, b64: null }); return true; },
    'readfile': (s, m) => { s.send({ t: 'readfile', path: m.path, size: -1, isdir: false, kids: null }); return true; },
  },
};
