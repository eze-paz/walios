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

// ---- one Linux per tab (pg-core's kernel/machine-worker.js): every conversation is a folder of the same two devices ----
// The devices are mounted once in the base namespace at WF/b and WF/i; a conversation's folder there (WF/b/<sid>, WF/i/<sid>) is bound
// into its namespace ($M = its root) for each run. Calls take the conversation's sid first; post(sid, msg) gets what goes to it.
export const WF = '/run/pg/wf';
export async function waliosTab({ post = () => {}, bridgeTag = 'wbridge', imageTag = 'wimage', base, tmp } = {}) {
  const ch = new MessageChannel();
  const opts = (kind, tag, port) => ({ kind, tag, writeback: false, peer: port, transfer: [port], onEvent: (e) => { if (e && e.sid !== undefined) post(e.sid, e.m); }, ...(base || {}) });
  const [bridge, image] = await Promise.all([storage(opts('walios-bridges', bridgeTag, ch.port1)), storage(opts('walios-images', imageTag, ch.port2))]);
  // the machine's scratch folder (o.tmp !== false), inside walios's own folder of browser storage (the disk image's store): the root of
  // browser storage is the workspace (its files are the user's: listed, moved into the image), walios's folder is not
  // the machine's scratch folder (o.tmp !== false): a folder of browser storage served by the same device as the disk image, at WF/i/.tmp;
  // each conversation's /tmp is its own folder there (waliosPlug sessionLines), so what programs write in /tmp is not kept in the kernel's RAM,
  // which grows and never shrinks. Gone with the tab (fs-worker.js tmpBackend deletes leftovers of closed tabs).
  let tmpOk = false;
  if (tmp !== false) try { tmpOk = !!(await image.call('add', { sid: '.tmp', tmpFolder: ((base && base.diskStore) || '.walios-image') + '/penguin-tmp/' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) })); } catch (_) { tmpOk = false; }
  const conv = new Map();
  const st = (sid) => { sid = String(sid); let s = conv.get(sid); if (!s) conv.set(sid, (s = { sid, cfg: null, sab: null, bridgeOn: false, imageOn: false, mounted: { image: null, bridge: null }, binds: new Set(), links: new Set() })); return s; };
  const addImage = async (s) => { if (s.imageOn) return; await image.call('add', { sid: s.sid }); s.imageOn = true; if (s.cfg) await image.call('hostCfg', { sid: s.sid, m: s.cfg }); };
  const t = {
    devices: [bridge.device, image.device], bridge, image, get tmp() { return tmpOk; },
    // shell lines for a conversation's namespace ($M its root): its /tmp on the scratch folder. X11's sockets (/tmp/.X11-unix) stay the
    // base's, in RAM, as before: the X server runs in the base, and a client looks for its socket there. If the folder cannot be made, /tmp stays in RAM.
    tmpLines: (sid) => (tmpOk ? `T=${WF}/i/.tmp/${sid}; if mkdir -p $T && chmod 1777 $T && mount --bind $T "$M/tmp"; then mkdir -p /tmp/.X11-unix "$M/tmp/.X11-unix" && chmod 1777 /tmp/.X11-unix && mount --bind /tmp/.X11-unix "$M/tmp/.X11-unix"; fi` : ''),
    tmpEnd: (sid) => (tmpOk ? `rm -rf ${WF}/i/.tmp/${sid}` : ''),
    initLines: () => `mkdir -p ${WF}/b ${WF}/i && mount -t virtiofs ${bridgeTag} ${WF}/b && mount -t virtiofs ${imageTag} ${WF}/i`,
    async hostCfg(sid, m) { const s = st(sid); s.cfg = m; if (s.bridgeOn) await bridge.call('hostCfg', { sid: s.sid, m }); if (s.imageOn) await image.call('hostCfg', { sid: s.sid, m }); },
    async opfsSab(sid, m) {
      const s = st(sid); s.sab = { sab: m.sab, scope: m.scope };
      if (!s.bridgeOn) { await bridge.call('add', { sid: s.sid }); s.bridgeOn = true; if (s.cfg) await bridge.call('hostCfg', { sid: s.sid, m: s.cfg }); }
      await bridge.call('sab', { sid: s.sid, m: s.sab });
    },
    // -> shell lines for the conversation's namespace (not chrooted: $M is its root, WF is visible); throws as walios's run does
    async beforeRun(sid, m) {
      const s = st(sid), sh = [], at = (p) => '"$M"' + q(p);
      let opfs = m.opfs ? normAbs(m.opfs) : null;
      if (m.disk && opfs === normAbs(m.disk)) opfs = null;
      if (m.disk) {
        await addImage(s);
        const r = await image.call('mount', { sid: s.sid, m: { ...m, opfs } });
        if (!r || !r.mounted) { post(s.sid, { t: 'disk-gone', legacy: !!(r && r.legacy) }); throw new Error(r && r.legacy ? 'ESTALE: the workspace was moved back to plain OPFS in another tab: reload this tab' : 'EIO: the disk image (/root) could not be opened: reload this tab'); }
        if (!s.mounted.image) { s.mounted.image = r.mount; sh.push(`mkdir -p ${at(r.mount)} && mount --bind ${WF}/i/${s.sid} ${at(r.mount)}`); }
      }
      if (opfs) {
        if (!s.bridgeOn) post(s.sid, { t: 'out', fd: 2, s: `[host] OPFS requested but no opfs bridge; ${opfs} is RAM-only\n` });
        else { await bridge.call('run', { sid: s.sid, m: { opfs, opfsHidden: m.opfsHidden, opfsWritable: m.opfsWritable } }); if (!s.mounted.bridge) { s.mounted.bridge = opfs; sh.push(`mkdir -p ${at(opfs)} && mount --bind ${WF}/b/${s.sid} ${at(opfs)}`); } }
      }
      for (const b of Array.isArray(m.binds) ? m.binds : []) {
        const a = normAbs(b && b[0]), z = normAbs(b && b[1]);
        if (a === '/' || z === '/' || a === z || z.startsWith(a + '/') || a.startsWith(z + '/') || s.binds.has(z)) continue;
        s.binds.add(z); sh.push(`mkdir -p ${at(a)} ${at(z)} && mount --bind ${at(a)} ${at(z)}`);
      }
      for (const [p, tgt] of Object.entries(m.links || {})) {
        const lp = normAbs(p); if (s.links.has(lp)) continue; s.links.add(lp);
        sh.push(`[ -e ${at(lp)} ] || [ -L ${at(lp)} ] || { mkdir -p ${at(lp.slice(0, lp.lastIndexOf('/')) || '/')} && ln -s ${q(tgt)} ${at(lp)}; }`);
      }
      return sh.join('\n');
    },
    afterRun: (sid) => { const s = st(sid); return Promise.all([s.mounted.image ? image.call('runEnd', { sid: s.sid }) : 0, s.bridgeOn ? bridge.call('runEnd', { sid: s.sid }) : 0]); },
    async fsop(sid, m) { const s = st(sid); let r; try { await addImage(s); r = await image.call('fsop', { sid: s.sid, m }); } catch (e) { r = { error: String((e && e.message) || e) }; }
      post(s.sid, r && r.t === 'fsop-r' ? r : { t: 'fsop-r', id: m.id, ok: false, error: (r && r.error) || 'EIO: no answer' }); },
    async diskSync(sid, m) { const s = st(sid); try { if (s.imageOn) await image.call('sync', { sid: s.sid }); } finally { post(s.sid, { t: 'disk-synced', id: m.id }); } },
    async vmSnapshot(sid, m, { exec, pkgs = [] } = {}) {
      const s = st(sid); let r;
      try { r = await snapshot(m.roots || ['/tmp', '/usr/local', '/opt'], m.max || (128 << 20), exec, [s.mounted.image, s.mounted.bridge, ...s.binds].filter(Boolean)); }
      catch (e) { r = { error: String((e && e.message) || e) }; }
      r.pkgs = pkgs; post(s.sid, Object.assign({ t: 'vm-snapshot', id: m.id }, r));
    },
    async end(sid) { const s = conv.get(String(sid)); if (!s) return; conv.delete(s.sid); await Promise.all([s.bridgeOn ? bridge.call('end', { sid: s.sid }) : 0, s.imageOn ? image.call('end', { sid: s.sid }) : 0]); },
    stats: async () => ({ bridge: await bridge.stats(), image: await image.stats() }),
  };
  return t;
}

// The plug for pg-core's startMachine({ plugs }) (kernel/plugs.js): put it before the stubs.
export function waliosPlug(o = {}) {
  let tab, machine; const sessions = new Map();
  const b64 = (s) => { const t = atob(s.replace(/\s+/g, '')), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };
  const td = new TextDecoder();
  const inside = (session, script, root, raw) => machine.ctl(['/usr/bin/nsenter', '-t', String(session.holder), '-m', ...(root ? ['-r', '-w'] : []), '/bin/sh', '-c', script], raw ? { raw: true } : {});
  const known = (s) => { sessions.set(s.sid, s); return s; };
  return {
    name: 'walios-files',
    async setup({ post, log }) {
      tab = await waliosTab({ ...o, post: (sid, msg) => { const s = sessions.get(String(sid)); if (s) s.send(msg); else log?.('[walios-files] for an unknown conversation ' + sid + ': ' + (msg && msg.t)); } });
      return { devices: tab.devices };
    },
    initLines(m) { machine = m; return tab.initLines(); },
    sessionLines: (session) => tab.tmpLines(session.sid),
    async beforeRun(session, msg) {
      known(session); await session.ensure?.();
      const sh = await tab.beforeRun(session.sid, msg); if (!sh) return;
      const r = await inside(session, `M=/run/pg/s/${session.sid}/m\n${sh}`, false);
      if (r.code) throw new Error('walios files: ' + (r.err || r.out).trim());
    },
    // after each run (pg-core 9707e42): the bridge closes this run's files (RELEASE), the image makes its end-of-run pass, as walios does
    afterRun: (session) => tab.afterRun(session.sid),
    messages: {
      'host-cfg': (s, m) => { known(s); tab.hostCfg(s.sid, m); return undefined; },   // the core keeps it too
      'opfs-sab': (s, m) => { known(s); tab.opfsSab(s.sid, m); return true; },
      'fsop': (s, m) => { known(s); tab.fsop(s.sid, m); return true; },
      'disk-sync': (s, m) => { known(s); tab.diskSync(s.sid, m); return true; },
      'vm-snapshot': (s, m) => { known(s);
        // ctl's raw: true gives the bytes (pg-core 9707e42); an older core gives text, so then the tar comes as base64
        const exec = async (script) => { await s.ensure?.(); let r = await inside(s, script, true, true);
          if (r.out instanceof Uint8Array) { if (r.code) throw new Error((td.decode(r.err) || 'tar failed').trim()); return r.out; }
          r = await inside(s, `(${script}) | base64`, true); if (r.code) throw new Error((r.err || 'tar failed').trim()); return b64(r.out); };
        tab.vmSnapshot(s.sid, m, { exec, pkgs: s.plug.added ? [...s.plug.added.values()] : s.plug['add-pkg'] ? [s.plug['add-pkg']] : [] }); return true; },   // every add-pkg of the conversation (pg-core's packages plug keeps them in plug.added)
    },
    async end(session) { sessions.delete(session.sid); const rm = tab.tmpEnd(session.sid); if (rm && machine) machine.ctl(['/bin/sh', '-c', rm]).catch(() => {}); await tab.end(session.sid); },
    tab: () => tab,
  };
}
