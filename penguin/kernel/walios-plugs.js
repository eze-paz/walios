// The parts the other briefs built, plugged into the core (plugs.js): walios's files (fs-walios.js), packages and host calls
// (pkg-host.js), the network with page connections and X11 (net-host.js, x11-*.js). wiredPlugs() gives them in the order startMachine
// wants them (before the stubs, which then answer only what nobody took). self.PENGUIN_PLUGS = 'files,pkg,net' picks some (default all).
const b64 = (s) => { const u = typeof s === 'string' ? new TextEncoder().encode(s) : new Uint8Array(s); let t = ''; for (let i = 0; i < u.length; i += 32768) t += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(t); };
// shell lines writing files into the base (net.files, the X11 starter): [{ path, data } | { path, link }]
const writeLines = (files) => files.map((f) => { const p = '/' + f.path.replace(/^\/+/, '');
  return f.link ? `mkdir -p "$(dirname ${p})"; rm -f ${p}; ln -s ${f.link} ${p}` : `mkdir -p "$(dirname ${p})"; rm -f ${p}; echo ${b64(f.data)} | base64 -d > ${p}`; }).join('\n');
const sidRoot = (s) => '/run/pg/s/' + s.sid + '/m';

// ---- files: walios's /root bridge and disk image (pg-files) ----
export async function filesPlug(o) { const { waliosPlug } = await import('../fs-walios.js'); return waliosPlug(o); }

// ---- packages and host calls (pg-pkg) ----
export function pkgPlug(o = {}) {
  let pkg; const bySid = new Map(), tarBy = new Map();
  // a conversation's package messages in order, and its next run after them
  const chain = (s, f) => (s.plug.pkgQ = (s.plug.pkgQ || Promise.resolve()).then(f, f));
  return {
    name: 'walios-packages',
    async setup({ post, log }) {
      const { startPkg } = await import('../pkg-host.js');
      pkg = await startPkg({
        post: (m) => {
          if (m.t === 'hostcall') { const s = bySid.get(String(m.sid)); if (s) s.send({ t: 'hostcall', id: m.id, frame: m.frame }); else log?.('[packages] host call from no conversation (' + m.sid + ')'); }
          else if (m.t === 'tar-mounted') { const s = tarBy.get(m.url); tarBy.delete(m.url); s ? s.send(m) : post?.(m); }
          else post?.(m);
        },
        base: o.base || (() => self.PENGUIN_WALIOS_BASE || self.location.href),   // walios's kernel url (tab.js): what walios's relative manifest entries (./node/node-stub.wasm) are relative to
        remote: await import('../host/dist/virtio/remote.js'), sidRoot: '/run/pg/s/{sid}/m', log: log || (() => {}), debug: o.debug || '' });
      return { devices: [pkg.device] };
    },
    // /dev is shared by every conversation, so /dev/hostcall points at /run/hostcall, which is each conversation's own (its /run is in its
    // overlay): there a link to /.walios/hostcall/<its sid>, so its calls come back to it; in the base, '-'
    initLines: () => pkg.initLines + '\nln -sf /.walios/hostcall/- /run/hostcall && ln -sf /run/hostcall /dev/hostcall\n',
    sessionLines(s) { bySid.set(s.sid, s); return `mkdir -p $M/run && ln -sf /.walios/hostcall/${s.sid} $M/run/hostcall`; },
    async beforeRun(s, m) { bySid.set(s.sid, s); await s.plug.pkgQ; await pkg.run(m); },
    messages: {
      'add-pkg': (s, m) => { s.plug['add-pkg'] = m; chain(s, async () => { await s.ensure(); await pkg.addPkg(m, sidRoot(s)); }); return true; },
      'mount-tar': (s, m) => { tarBy.set(m.url, s); chain(s, async () => { await s.ensure(); await pkg.mountTar(m, sidRoot(s)); }); return true; },
      'hostcall-reply': (s, m) => { pkg.hostcallReply(m); return true; },
    },
    end(s) { bySid.delete(s.sid); },
    pkgs: () => pkg.pkgs(),
  };
}

// ---- network, page connections, X11 (pg-net-x11) ----
export function netPlug(o = {}) {
  let net, x11, fb, N, machine; const tcpBy = new Map();
  return {
    name: 'walios-network',
    async setup({ log }) {
      N = await import('../host/dist/net-host.js'); x11 = await import('../host/dist/x11-session.js'); fb = await import('../host/dist/x11-fbuf.js');
      net = await N.createNetwork({ wisp: 'sab', ...(o.net || {}) });
      net.setAutostart(x11.X11_AUTOSTART);
      // a page connection to a server that starts on its first client (X): the starter in Linux is told the port
      net.onAutostart = (A, dport) => machine?.ctl(['/bin/sh', '-c', x11.kickCommand(String(dport))]).catch(() => {});
      net.onTcpClosed = (dport) => { const s = tcpBy.get(dport); tcpBy.delete(dport); s?.send({ t: 'tcp-closed', dport }); };
      return { devices: [net.device], args: net.args };
    },
    initLines(m) { machine = m; return writeLines([...net.files, ...x11.starterFiles()]) + '\n' + x11.STARTER_RUN; },
    beforeRun(s, m) { m.env = { ...(m.env || {}), PENGUIN_AUTOSTART: x11.autostartEnv() }; },
    messages: {
      // walios's host gives each conversation a network worker; the tab's one Linux uses one of them and moves on when its conversation ends
      'wisp-sab': (s, m) => { if (m.sab) net.addWispSab(s.sid, m.sab); return true; },
      'listening': (s, m) => { Promise.all(['/proc/net/tcp', '/proc/net/tcp6'].map((f) => s.mach.ctl(['/bin/cat', f]).then((r) => r.out, () => '')))
        .then(([a, b]) => s.send({ t: 'listening', id: m.id, ports: N.listeningPorts(a, b), auto: x11.X11_AUTOSTART.flatMap((A) => A.ports || []) })); return true; },
      'tcp-open': (s, m) => { tcpBy.set(m.dport | 0, s); net.tcpOpen(m.dport, m.mp); return true; },
      'fbuf-open': (s, m) => { fb.fbufOpen(m.mp, s.mach.pool); return true; },
    },
    end(s) { net.dropWispSab(s.sid); for (const [p, c] of tcpBy) if (c === s) tcpBy.delete(p); },
    net: () => net,
  };
}

export async function wiredPlugs(o = {}) {
  const want = new Set(String(o.only || self.PENGUIN_PLUGS || 'files,pkg,net').split(',').map((x) => x.trim()));
  const out = [], pkg = want.has('pkg') ? pkgPlug(o) : null;
  // vm-snapshot's package list: every package added in the tab (walios: the kernel's own list)
  if (want.has('files')) out.push(await filesPlug({ ...o, pkgs: () => pkg?.pkgs() || [] }));
  if (pkg) out.push(pkg);
  if (want.has('net')) out.push(netPlug(o));
  return out;
}
