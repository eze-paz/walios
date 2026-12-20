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
      // every package added to this conversation, by name (walios's pkgAddedMsgs): vm-snapshot hands them back to the host
      'add-pkg': (s, m) => { s.plug['add-pkg'] = m; if (m.name && m.url) (s.plug.added ??= new Map()).set(m.name, { name: m.name, url: m.url, tars: m.tars, lazyTars: m.lazyTars }); chain(s, async () => { await s.ensure(); await pkg.addPkg(m, sidRoot(s)); }); return true; },
      'mount-tar': (s, m) => { tarBy.set(m.url, s); chain(s, async () => { await s.ensure(); await pkg.mountTar(m, sidRoot(s)); }); return true; },
      'hostcall-reply': (s, m) => { pkg.hostcallReply(m); return true; },
    },
    end(s) { bySid.delete(s.sid); },
    pkgs: () => pkg.pkgs(),
  };
}

// ---- network, page connections, X11 (pg-net-x11) ----
export function netPlug(o = {}) {
  let net, x11, fb, N, machine, list; const tcpBy = new Map();
  // the servers started on their first client: Penguin's X session, then what the host adds (a run's autostart, the 'autostart' message), merged as
  // walios's kernel merges them (autostartSet: an entry with a port or path of an earlier one replaces it). walios's own X11 entry keeps Penguin's
  // (the same session, with Penguin's file layout: x11-session.js). The starter in Linux is rewritten when the list changes.
  // As on walios (a list per kernel), an entry works only for the conversations that asked for it: a run without one (walios's desktop sends
  // autostart: false) gets no PENGUIN_AUTOSTART, so its clients never start a server, and the page's connections through it start none.
  const mine = (s) => list.filter((A) => (s.plug.auto || []).some((E) => same(A, E)));
  const want = (s, add) => { for (const e of Array.isArray(add) ? add : []) if (e && Array.isArray(e.argv) && e.argv.length && !(s.plug.auto ??= []).some((E) => same(E, e))) s.plug.auto.push({ ports: e.ports || [], paths: e.paths || [] }); };
  const same = (a, b) => (a.ports || []).some((p) => (b.ports || []).includes(p)) || (a.paths || []).some((p) => (b.paths || []).includes(p));
  let starting = Promise.resolve();
  const setList = (add) => { const next = [...list]; let changed = false;
    for (const e of Array.isArray(add) ? add : []) { if (!e || !Array.isArray(e.argv) || !e.argv.length) continue;
      const E = { ports: (e.ports || []).map((x) => x | 0), paths: (e.paths || []).map(String), need: e.need || '', argv: e.argv.map(String), env: e.env || {}, ...(e.wait > 0 ? { wait: +e.wait } : {}) };
      const i = next.findIndex((A) => same(A, E)); if (i >= 0 && x11.X11_AUTOSTART.includes(next[i]) && same(E, x11.X11_AUTOSTART[0])) continue;
      if (i >= 0) { if (JSON.stringify(next[i]) === JSON.stringify(E)) continue; next[i] = E; } else next.push(E); changed = true; }
    if (!changed) return starting;
    list = next; net.setAutostart(list);
    return (starting = starting.then(() => machine.ctl(['/bin/sh', '-c', writeLines(x11.starterFiles(list)) + '\n' + x11.STARTER_RUN])).catch(() => {})); };
  return {
    name: 'walios-network',
    async setup({ log }) {
      N = await import('../host/dist/net-host.js'); x11 = await import('../host/dist/x11-session.js'); fb = await import('../host/dist/x11-fbuf.js');
      net = await N.createNetwork({ wisp: 'sab', ...(o.net || {}) });
      list = [...x11.X11_AUTOSTART]; net.setAutostart(list);
      // a page connection to a server that starts on its first client (X): the starter in Linux is told the port
      // it starts in the namespace of the conversation that opened the connection (its packages, its /tmp, as walios's kernel per conversation)
      net.onAutostart = (A, dport) => { const s = tcpBy.get(dport | 0); if (s && !mine(s).includes(A)) return; return machine?.ctl(['/bin/sh', '-c', x11.kickCommand(String(dport), tcpBy.get(dport | 0)?.holder)]).catch(() => {}); };
      net.onTcpClosed = (dport) => { const s = tcpBy.get(dport); tcpBy.delete(dport); s?.send({ t: 'tcp-closed', dport }); };
      return { devices: [net.device], args: net.args };
    },
    initLines(m) { machine = m; return writeLines([...net.files, ...x11.starterFiles()]) + '\nmkdir -p /run/pg/x11 /tmp/.X11-unix && chmod 1777 /run/pg/x11 && mount --bind /run/pg/x11 /tmp/.X11-unix\n[ -p /run/autostart ] || { rm -f /run/autostart; mkfifo -m 622 /run/autostart; }\n' + x11.STARTER_RUN; },
    // the display is the tab's (one network, port 6000 shared), so its socket folder is too: DISPLAY=:0 reaches it from every conversation
    // and the starter's fifo (/run is a mount of its own in the base, so the overlay does not show it): a client's first connect reaches the starter
    sessionLines: () => 'mkdir -p /run/pg/x11 $M/tmp/.X11-unix && chmod 1777 /run/pg/x11 && mount --bind /run/pg/x11 $M/tmp/.X11-unix\n' +
      '[ -p /run/autostart ] && { mkdir -p $M/run; : > $M/run/autostart; mount --bind /run/autostart $M/run/autostart; }',
    async beforeRun(s, m) { if (m.autostart) { want(s, m.autostart); await setList(m.autostart); }
      const a = mine(s); m.env = { ...(m.env || {}) }; if (a.length) m.env.PENGUIN_AUTOSTART = x11.autostartEnv(a); },
    messages: {
      // walios's host gives each conversation a network worker; the tab's one Linux uses one of them and moves on when its conversation ends
      'wisp-sab': (s, m) => { if (m.sab) net.addWispSab(s.sid, m.sab); return true; },
      // auto: the ports of entries whose program this conversation has (walios: autostartReady), as the adapter checks it before it asks
      'listening': (s, m) => { const mineA = mine(s), needs = [...new Set(mineA.map((A) => A.need).filter(Boolean))];
        const has = !needs.length ? Promise.resolve('') : s.mach.ctl([...(s.holder ? ['/usr/bin/nsenter', '-t', String(s.holder), '-m', '-r'] : []), '/bin/sh', '-c', 'for n; do for d in /usr/local/bin /usr/bin /bin; do [ -x $d/$n ] && { echo $n; break; }; done; done', 'sh', ...needs]).then((r) => r.out, () => '');
        Promise.all([...['/proc/net/tcp', '/proc/net/tcp6'].map((f) => s.mach.ctl(['/bin/cat', f]).then((r) => r.out, () => '')), has])
        .then(([a, b, h]) => { const ok = new Set(h.split('\n')); s.send({ t: 'listening', id: m.id, ports: N.listeningPorts(a, b), auto: mineA.filter((A) => !A.need || ok.has(A.need)).flatMap((A) => A.ports || []) }); }); return true; },
      'autostart': (s, m) => { want(s, m.list); setList(m.list); return true; },
      'tcp-open': (s, m) => { tcpBy.set(m.dport | 0, s); net.tcpOpen(m.dport, m.mp); return true; },
      'fbuf-open': (s, m) => { fb.fbufOpen(m.mp, s.mach.pool); return true; },
    },
    // the servers the starter ran for this conversation (each in a namespace of its own, see x11-session.js) end with it
    async end(s) { net.dropWispSab(s.sid); for (const [p, c] of tcpBy) if (c === s) tcpBy.delete(p);
      if (!s.holder) return; const r = await s.mach.ctl(['/bin/sh', '-c', 'readlink /proc/$1/ns/mnt; cat /run/autostart.started', 'sh', String(s.holder)]).catch(() => null);
      const [ns, ...l] = (r && r.out || '').split('\n');
      for (const x of l) { const [pid, n] = x.split(' '); if (+pid > 0 && ns && n === ns) await s.mach.signalAll(+pid, 9, true); } },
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
