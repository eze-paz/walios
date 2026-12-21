// What the kernel worker calls for walios's packages and host calls. See notes/pkg-host.md.
//   const pkg = await startPkg({ post: (m) => self.postMessage(m), base: self.location.href });
//   bootMachine({ plugins: [..., pkg.device] }); pkg.initLines go into /init; pkg.run(m) for every run message;
//   'add-pkg' -> pkg.addPkg(m), 'mount-tar' -> pkg.mountTar(m), 'hostcall-reply' -> pkg.hostcallReply(m)

// The guest helper: unpacks the tars the device hands it (x) and runs its small scripts (s); commands come on ctl, answers go to ack.
// An empty read is the device's 2 s wait ending.
const HELPER = `exec 3</.walios/ctl 4>/.walios/ack; echo "hello $$" >&4
while :; do IFS=' ' read -r op n d <&3 || continue
  case $op in x) mkdir -p "$d" && tar -xf /.walios/tar/$n -C "$d"; echo "done $n $?" >&4;; s) sh /.walios/tar/$n; echo "done $n $?" >&4;; esac
done`;
export const initLines = `mkdir -p /.walios && mount -t virtiofs walios /.walios && ln -sf /.walios/hostcall/- /dev/hostcall
sh -c '${HELPER.replace(/'/g, "'\\''")}' </dev/null >/dev/null 2>/dev/console &
`;

// remote: the host package's virtio/remote.js as the kernel worker imported it (the device must come from the same module copy as bootMachine)
// sidRoot: where a conversation's root is seen from the base namespace, '{sid}' standing for its id (pg-core: '/run/pg/s/{sid}/m');
//   a `mount` host call on /.walios/hostcall/<sid> unpacks there. Without it everything goes to '/'.
export async function startPkg({ post = () => {}, base, log = (s) => console.log(s.trimEnd()), worker, remote, debug, sidRoot = '' } = {}) {
  const { workerDevice } = remote || await import('./host/dist/virtio/remote.js');
  const w = worker || new Worker(new URL('./pkg-worker.js' + (debug ? '?debug' + (debug === 'trace' ? '&trace' : '') : ''), import.meta.url), { type: 'module', name: 'pkg' });
  const asks = new Map(); let next = 1, helperPid = 0, gotHelper; const helperP = new Promise((r) => { gotHelper = r; });
  const added = new Map();
  w.addEventListener('message', (e) => { const m = e.data; if (!m?.pkg) return;
    if (m.pkg === 'done') { const a = asks.get(m.id); if (a) { asks.delete(m.id); m.r?.error ? a.no(new Error(m.r.error)) : a.ok(m.r); } }
    else if (m.pkg === 'hostcall') post({ t: 'hostcall', id: m.id, frame: m.frame, sid: m.sid });
    else if (m.pkg === 'helper') { helperPid = m.pid; gotHelper(m.pid); }
    else if (m.pkg === 'log') log(m.s); });
  const ask = (m) => new Promise((ok, no) => { const id = next++; asks.set(id, { ok, no }); w.postMessage({ ...m, id }); });
  const device = await workerDevice(w);
  let cfgd = false;
  return {
    device, worker: w, initLines, helper: helperP,
    get helperPid() { return helperPid; },
    // a run message: where packages come from, the manifest and companion tars; makes the /bin stubs (the first call waits for the helper)
    run(m) { const c = ask({ pkg: 'cfg', base: typeof base === 'function' ? base() : base, sidRoot, packages: m.packages, manifest: m.manifest, lazyTars: m.lazyTars }); cfgd = true; return c; },
    // root (optional): the conversation's root the stub or the tar goes into, as the base namespace sees it
    addPkg(m, root) { if (!m?.name || !m.url) return Promise.resolve(); added.set(m.name, { name: m.name, url: m.url, tars: m.tars, lazyTars: m.lazyTars }); return ask({ pkg: 'add', name: m.name, url: m.url, tars: m.tars, lazyTars: m.lazyTars, root }); },
    mountTar(m, root) { return ask({ pkg: 'mount', url: m.url, prefix: m.prefix, root }).then(() => post({ t: 'tar-mounted', url: m.url, ok: true }), (e) => post({ t: 'tar-mounted', url: m.url, ok: false, err: String(e.message || e) })); },
    hostcallReply(m) { w.postMessage({ pkg: 'reply', id: m.id, reply: m.reply }); },
    loadTar: (url, prefix, root) => ask({ pkg: 'mount', url, prefix, root }),
    writeFiles: (files, mode, root) => ask({ pkg: 'files', files, mode, root }),
    pkgs: () => [...added.values()],
    stats: () => ask({ pkg: 'stats' }),
    get configured() { return cfgd; },
  };
}
