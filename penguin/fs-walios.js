// walios's files for Penguin's kernel/wali-worker.js: what that worker calls for the messages sandpie sends about files.
// Interface and rules: notes/files-walios.md.
//
//   import { waliosFiles } from '../fs-walios.js';
//   const wf = await waliosFiles({ post: (m) => self.postMessage(m) });
//   bootMachine({ plugins: [..., ...wf.devices] });                 // two virtio-fs devices, tags 'wbridge' and 'wimage', each in its own worker
//   host-cfg      wf.hostCfg(m)
//   opfs-sab      wf.opfsSab(m)                                      // { sab, scope }
//   run           const sh = await wf.beforeRun(m)                    // shell lines for root to run first (mounts, binds, links); throws as walios does
//                 ... the run ...;   await wf.afterRun()              // the image's end-of-run pass, the bridge's RELEASE
//   fsop          wf.fsop(m)                                         // posts { t: 'fsop-r', id, ... } itself
//   disk-sync     wf.diskSync(m)                                     // posts { t: 'disk-synced', id }
//   vm-snapshot   wf.vmSnapshot(m, { exec, pkgs })                   // exec(script) -> Promise<Uint8Array stdout of the script, run as root>; posts { t: 'vm-snapshot', ... }
// What the devices have to say goes to post() as walios says it: 'bridge-dead', 'disk-changed', 'disk-migrate-progress', 'disk-migrated', 'disk-gone',
// and { t: 'out', fd: 2, s } for walios's "[host] ..." and "walios: ..." lines (send them to the run's stderr, or drop them).
import { storage } from './fs-page.js';

const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const normAbs = (p) => '/' + String(p || '').split('/').filter((x) => x && x !== '.').join('/');

export async function waliosFiles({ post = () => {}, bridgeTag = 'wbridge', imageTag = 'wimage', base } = {}) {
  const ch = new MessageChannel();   // the bridge asks the image whether a delete-override file is there (see fs-walios-bridge.js)
  const opts = (kind, tag, port) => ({ kind, tag, writeback: false, peer: port, transfer: [port], onEvent: (m) => post(m), ...(base || {}) });
  const [bridge, image] = await Promise.all([storage(opts('walios-bridge', bridgeTag, ch.port1)), storage(opts('walios-image', imageTag, ch.port2))]);
  const mounted = { image: null, bridge: null, binds: new Set(), links: new Set() };
  let hasSab = false;
  const self = {
    devices: [bridge.device, image.device], bridge, image,
    hostCfg: (m) => Promise.all([bridge.call('hostCfg', m), image.call('hostCfg', m)]),
    opfsSab: (m) => { hasSab = true; return bridge.call('sab', { sab: m.sab, scope: m.scope }); },
    // The run message's file options, before the guest script: -> the shell lines that mount what is not mounted yet.
    async beforeRun(m) {
      const sh = [];
      let opfs = m.opfs ? normAbs(m.opfs) : null;
      if (m.disk && opfs === normAbs(m.disk)) opfs = null;   // the bridge never goes on top of the disk image (walios)
      if (m.disk) {
        const r = await image.call('mount', { ...m, opfs });
        if (!r || !r.mounted) {
          post({ t: 'disk-gone', legacy: !!(r && r.legacy) });
          throw new Error(r && r.legacy ? 'ESTALE: the workspace was moved back to plain OPFS in another tab: reload this tab' : 'EIO: the disk image (/root) could not be opened: reload this tab');
        }
        if (!mounted.image) { mounted.image = r.mount; sh.push(`mkdir -p ${q(r.mount)} && mount -t virtiofs ${imageTag} ${q(r.mount)}`); }
      }
      if (opfs) {
        await bridge.call('run', { opfs, opfsHidden: m.opfsHidden, opfsWritable: m.opfsWritable });
        if (!hasSab) post({ t: 'out', fd: 2, s: `[host] OPFS requested but no opfs bridge; ${opfs} is RAM-only\n` });
        else if (!mounted.bridge) { mounted.bridge = opfs; sh.push(`mkdir -p ${q(opfs)} && mount -t virtiofs ${bridgeTag} ${q(opfs)}`); }
      }
      for (const b of Array.isArray(m.binds) ? m.binds : []) {   // walios's binds: once per kernel, both ends made
        const s = normAbs(b && b[0]), t = normAbs(b && b[1]);
        if (s === '/' || t === '/' || s === t || t.startsWith(s + '/') || s.startsWith(t + '/') || mounted.binds.has(t)) continue;
        mounted.binds.add(t); sh.push(`mkdir -p ${q(s)} ${q(t)} && mount --bind ${q(s)} ${q(t)}`);
      }
      for (const [p, tgt] of Object.entries(m.links || {})) {   // e.g. /files -> /root
        const lp = normAbs(p); if (mounted.links.has(lp)) continue; mounted.links.add(lp);
        sh.push(`[ -e ${q(lp)} ] || [ -L ${q(lp)} ] || { mkdir -p ${q(lp.slice(0, lp.lastIndexOf('/')) || '/')} && ln -s ${q(tgt)} ${q(lp)}; }`);
      }
      return sh.join('\n');
    },
    afterRun: () => Promise.all([mounted.image ? image.call('runEnd') : 0, hasSab ? bridge.call('runEnd') : 0]),
    async fsop(m) { const r = await image.call('fsop', m); post(r && r.t === 'fsop-r' ? r : { t: 'fsop-r', id: m.id, ok: false, error: (r && r.error) || 'EIO: no answer' }); },
    async diskSync(m) { try { await image.call('sync'); } finally { post({ t: 'disk-synced', id: m.id }); } },
    async vmSnapshot(m, { exec, pkgs = [] } = {}) {
      let r;
      try { r = await snapshot(m.roots || ['/tmp', '/usr/local', '/opt'], m.max || (128 << 20), exec, [mounted.image, mounted.bridge, ...mounted.binds].filter(Boolean)); }
      catch (e) { r = { error: String((e && e.message) || e) }; }
      r.pkgs = pkgs;
      post(Object.assign({ t: 'vm-snapshot', id: m.id }, r));
    },
    stats: async () => ({ bridge: await bridge.stats(), image: await image.stats(), imageText: await image.call('stat') }),
  };
  return self;
}

// ---- the VM snapshot: what Linux has in RAM under /tmp, /usr/local, /opt, as a plain tar (walios vmSnapshot) ----
// Linux's own tar makes it (directories, regular files, symlinks; nothing under a mount of walios's files, which persist anyway);
// here it is cut to what walios keeps: directories, regular files, symlinks, with their GNU long-name entries.
async function snapshot(roots, max, exec, mounts) {
  if (typeof exec !== 'function') throw new Error('vm-snapshot: no way to run tar in Linux');
  const rel = roots.map((r) => normAbs(r).slice(1)).filter(Boolean);
  const skip = mounts.map((p) => normAbs(p).slice(1)).filter((p) => rel.some((r) => p === r || p.startsWith(r + '/')));
  const script = 'cd / && set -- && for r in ' + rel.map(q).join(' ') + '; do [ -e "$r" ] && set -- "$@" "$r"; done; [ $# -gt 0 ] || exit 0; ' +
    (skip.length ? 'printf "%s\\n" ' + skip.map(q).join(' ') + ' > /tmp/.vmsnap-x; tar -c -f - -X /tmp/.vmsnap-x "$@" 2>/dev/null; rm -f /tmp/.vmsnap-x' : 'tar -c -f - "$@" 2>/dev/null');
  const raw = await exec(script);
  return keepTar(raw, max);
}
export function keepTar(raw, max) {
  const parts = []; let bytes = 0, files = 0, skipped = 0, pend = [];
  const oct = (b, o, n) => { let s = ''; for (let i = o; i < o + n && b[i]; i++) s += String.fromCharCode(b[i]); return parseInt(s.trim() || '0', 8) || 0; };
  for (let at = 0; at + 512 <= raw.length;) {
    const h = raw.subarray(at, at + 512); if (h.every((x) => !x)) break;
    const size = oct(h, 124, 12), type = String.fromCharCode(h[156] || 48), end = at + 512 + Math.ceil(size / 512) * 512;
    const ent = raw.subarray(at, Math.min(end, raw.length)); at = end;
    if (type === 'L' || type === 'K') { pend.push(ent); continue; }
    if (type === '0' || type === '\0' || type === '7' || type === '2' || type === '5') {
      const n = pend.reduce((k, x) => k + x.length, 0) + ent.length;
      if (bytes + n + 1024 > max) return { tooBig: true, bytes: bytes + n };
      parts.push(...pend, ent); bytes += n; if (type !== '5') files++;
    } else skipped++;
    pend = [];
  }
  const buf = new Uint8Array(bytes + 1024); let o = 0; for (const x of parts) { buf.set(x, o); o += x.length; }
  return { buf, files, skipped, bytes: buf.length };
}
