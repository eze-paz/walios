// The X display, started on its first client, as walios has it (kernel/walios-backend.js X11_SESSION, wali-worker.js autostart).
//
// On walios the kernel itself sees a program connect to 127.0.0.1:6000 or /tmp/.X11-unix/X0 and starts the session. Under Penguin those
// connections stay inside Linux, so two small pieces do it:
//   - a starter, a busybox shell script in Linux (starterScript), waits on the fifo /run/autostart; a line naming an address starts the server for it,
//     unless it runs already or was started less than 5 s ago;
//   - the adapter (wali-adapter.js connect): a connect() to an address named in $PENGUIN_AUTOSTART (autostartEnv) that finds nobody, while the program
//     `need` is installed, writes that line and tries again every 100 ms for up to 30 s, as walios's kernel makes its clients wait.
// The page's connection to port 6000 (walios's 'tcp-open') reaches the starter through net.onAutostart: its machine writes the same line (kickCommand).
//
// For the kernel worker (pg-core):
//   files:  starterFiles(list)       into the initramfs (or written before the first run)
//   boot:   STARTER_RUN              as a daemon, once, before the first run; again (it replaces the old one) when the list changes
//   env:    autostartEnv(list)       added to every run's environment, as PENGUIN_AUTOSTART=<value>
//   page:   net.setAutostart(list); net.onAutostart = (entry, port) => <run kickCommand(port) in Linux>
// list: walios's format, [{ ports, paths, need, argv, env }]; X11_AUTOSTART by default.

// walios's session, with what Penguin's file layout needs: Xvfb runs /bin/xkbcomp (packages put it in /usr/bin). -nolock as in the XFCE run on
// Penguin (walios-linux-spike desktop.sh); not checked whether it is needed. -noreset: without it the server resets when its last client leaves,
// and a session started by a short program (xdpyinfo) lost xsetroot's colour that way (t-x11.sh, guest first). Log: /tmp/walios-x11.log, as on walios.
export const X11_SESSION = [
  'exec >/tmp/walios-x11.log 2>&1 </dev/null',
  '[ -e /bin/xkbcomp ] || { [ -e /usr/bin/xkbcomp ] && ln -s /usr/bin/xkbcomp /bin/xkbcomp; }',
  'if [ ! -e /etc/fonts/fonts.conf ]; then mkdir -p /etc/fonts; printf "%s\\n" "<?xml version=\\"1.0\\"?>" "<fontconfig><dir>/usr/share/fonts</dir><cachedir>/tmp/fontconfig</cachedir></fontconfig>" > /etc/fonts/fonts.conf; fi',
  'Xvfb :0 -screen 0 ${WALIOS_X11_SCREEN:-1280x800x24} -listen tcp -ac -nolock -noreset -fbdir /tmp &',
  'X=$!',
  'export DISPLAY=:0',
  // walios runs xsetroot once, right after starting Xvfb; here it may come before Xvfb listens, so it is tried for up to 10 s.
  'if command -v xsetroot >/dev/null; then i=0; until xsetroot -solid "#24323a" || [ $i -ge 50 ]; do i=$((i+1)); sleep 0.2; done; fi',
  '( sleep 1; for wm in jwm twm; do if command -v $wm >/dev/null; then $wm; break; fi; done ) &',
  'wait $X',
].join('\n');
export const X11_AUTOSTART = [{ ports: [6000], paths: ['/tmp/.X11-unix/X0', '@/tmp/.X11-unix/X0'], need: 'Xvfb', argv: ['sh', '-c', X11_SESSION] }];

const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const keys = (A) => [...(A.ports || []).map(String), ...(A.paths || [])];
export const autostartEnv = (list = X11_AUTOSTART) => list.map((A) => (A.need || '') + '=' + keys(A).join(',')).join(';');
// pid (optional): a process of the conversation that asks; the server then runs in that process's mount namespace and root (Penguin's
// core: a conversation's programs, packages and /tmp are its own), not in the starter's
export const kickCommand = (key, pid) => 'echo ' + q(key + (pid ? ' ' + pid : '')) + ' >/run/autostart';
export const STARTER = '/sbin/penguin-autostart', STARTER_RUN = 'sh ' + STARTER + ' </dev/null >/dev/null 2>&1 &';

export function starterScript(list = X11_AUTOSTART) {
  const L = ['# penguin-autostart (x11-session.js): servers started on their first client. Requests: one address per line on /run/autostart.',
    'mkdir -p /run; [ -f /run/autostart.pid ] && kill "$(cat /run/autostart.pid)" 2>/dev/null; echo $$ >/run/autostart.pid',
    '[ -p /run/autostart ] || { rm -f /run/autostart; mkfifo -m 622 /run/autostart; }',
    'exec 3<>/run/autostart   # held open both ways: read never sees the end of a writer',
    'up() { cut -d. -f1 /proc/uptime; }'];
  list.forEach((A, i) => {
    const env = Object.entries(A.env || {}).map(([k, v]) => k + '=' + q(v)).join(' ');
    const cmd = (env ? 'env ' + env + ' ' : '') + A.argv.map(q).join(' ');
    L.push(`start${i}() { ${cmd}; }`, `cmd${i}=${q(cmd)}`, `ports${i}=${q((A.ports || []).join(' '))}`);
  });
  // a line: the address, then (optional) the pid of a process whose mount namespace and root the server gets
  L.push('while read -r what who <&3; do', '  case "$who" in *[!0-9]*) who= ;; esac', '  case "$what" in');
  list.forEach((A, i) => L.push(`    ${keys(A).map(q).join('|')}) n=${i} ;;`));
  L.push('    *) continue ;;', '  esac',
    '  eval "pid=\\$pid$n at=\\$at$n"',
    // a server that ended stays a zombie (this shell never waits for it): only a live one counts
    '  if [ -n "$pid" ] && [ -r /proc/$pid/stat ] && ! grep -q "^State:[[:space:]]*Z" /proc/$pid/status 2>/dev/null; then echo "$(up) $what: runs ($pid)" >>/run/autostart.log; continue; fi',
    // a server of the entry already listens (one a program started itself, as walios's desktop starts Xvfb): a client that was refused a moment
    // before it listened must not start a second one
    '  eval "ps=\\$ports$n"; on=; for p in $ps; do grep -qE ":$(printf %04X $p) [0-9A-F]+:0000 0A " /proc/net/tcp /proc/net/tcp6 2>/dev/null && on=$p; done',
    '  if [ -n "$on" ]; then echo "$(up) $what: $on listens" >>/run/autostart.log; continue; fi',
    '  now=$(up); if [ -n "$at" ] && [ $((now - at)) -lt 5 ]; then echo "$now $what: started at $at" >>/run/autostart.log; continue; fi',
    '  echo "$(up) start $what for ${who:-the base}" >>/run/autostart.log',
    // in a copy of that namespace (unshare -m): the same files, but not one of the conversation's processes, so its killall and stopall leave it
    // running, as walios's kernel spares its autostarted daemons; /run/autostart.started says whose it is: the pid and the conversation's mount namespace (the core ends it with the conversation)
    '  if [ -n "$who" ] && [ -d /proc/$who ]; then eval "c=\\$cmd$n"; nsenter -t "$who" -m -r -w unshare -m sh -c "$c" </dev/null >/dev/null 2>&1 &',
    '    echo "$! $(readlink /proc/$who/ns/mnt)" >>/run/autostart.started',
    '  else start$n </dev/null >/dev/null 2>&1 & fi',
    '  eval "pid$n=$! at$n=$now"',
    'done');
  return L.join('\n') + '\n';
}
export const starterFiles = (list = X11_AUTOSTART) => [{ path: STARTER.slice(1), data: starterScript(list) }];
