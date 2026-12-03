// sandpie /modules/vm-worker.js — the VM engine: v86 (32-bit x86 Alpine) in its own worker.
//
// Owned by modules/vm.js (one per device, in the tab holding the 'sandpie-vm' lock). Talks
// to the guest over three channels:
//   serial0  the user's terminal (term-in / term-out)
//   serial1  sp-vmagent (vm/guest/sp-vmagent.c): the agent's commands, one line per frame
//   9p       the share mounted at /sp in the guest; the page copies conversation folders in
//            and out of it around each command (fs-* messages below)
//
// Page → worker                                   Worker → page
//   {t:'boot', base, ramMb, wisp, state?}            {t:'status', state, detail?}
//   {t:'term-in', data}                              {t:'term-out', data}
//   {t:'exec', id, root, home, script, env}          {t:'exec-start'|'exec-out'|'exec-exit'|'exec-fail', id, …}
//   {t:'kill', id, sig}                              {t:'stats', insns, uptimeMs}
//   {t:'fs', rid, op, path, bytes?}                  {t:'fs-result', rid, ok, value?, error?}
//   {t:'save', rid}                                  {t:'save-result', rid, ok, state?}
//   {t:'stop'}
//
// Networking: v86's WISP adapter, pointed at this origin's /wisp (the relay walios uses).
// DNS never leaves the worker: v86 asks DNS-over-HTTPS through fetch(), and the fetch below
// answers with a synthetic address per name; a WISP CONNECT to such an address is rewritten
// to the NAME, so the relay resolves it and applies its host allowlist exactly as for walios.
'use strict';

let emu = null, bootAt = 0, agentLine = '', agentReady = false;
const pendingExec = [];         // exec frames sent before the agent said hello
const termBuf = [];
let termTimer = null;

const post = (m, tr) => { try { self.postMessage(m, tr || []); } catch (_) {} };
const status = (state, detail) => post({ t: 'status', state, detail: detail || '' });

// ---- synthetic DNS ---------------------------------------------------------------------
const DOH_HOST = 'sandpie-vm.dns.invalid';
const nameByIp = new Map(), ipByName = new Map();
let nextIp = 1;
function fakeIp(name) {
  let ip = ipByName.get(name);
  if (!ip) { const n = nextIp++; ip = `100.96.${(n >> 8) & 255}.${n & 255}`; ipByName.set(name, ip); nameByIp.set(ip, name); }
  return ip;
}
function dnsAnswer(q) {
  // header 12 bytes, one question: qname labels, qtype, qclass
  let o = 12; const labels = [];
  while (o < q.length && q[o]) { const l = q[o]; labels.push(new TextDecoder().decode(q.subarray(o + 1, o + 1 + l))); o += l + 1; }
  const qEnd = o + 5, qtype = (q[o + 1] << 8) | q[o + 2];
  const name = labels.join('.').toLowerCase();
  const isA = qtype === 1 && name;
  const out = new Uint8Array(qEnd + (isA ? 16 : 0));
  out.set(q.subarray(0, qEnd));
  out[2] = 0x81; out[3] = 0x80;               // response, recursion desired+available, NOERROR
  out[6] = 0; out[7] = isA ? 1 : 0;           // ancount
  out[8] = out[9] = out[10] = out[11] = 0;    // nscount, arcount
  if (isA) {
    const ip = fakeIp(name).split('.').map(Number);
    out.set([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...ip], qEnd);
  }
  return out;
}
const realFetch = self.fetch.bind(self);
self.fetch = (url, init) => {
  if (typeof url === 'string' && url.startsWith('https://' + DOH_HOST + '/')) {
    const q = new Uint8Array(init && init.body ? init.body : []);
    return Promise.resolve(new Response(dnsAnswer(q), { headers: { 'content-type': 'application/dns-message' } }));
  }
  return realFetch(url, init);
};

// ---- the agent channel (serial1) -------------------------------------------------------
const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };
const b64s = (str) => b64(new TextEncoder().encode(str));
const unb64 = (s) => { const bin = atob(s || ''); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
function agentSend(line) { emu.serial_send_bytes(1, new TextEncoder().encode(line + '\n')); }
function onAgentLine(l) {
  const f = l.split(' ');
  switch (f[0]) {
    case 'H':
      if (!agentReady) { agentReady = true; status('ready'); for (const x of pendingExec.splice(0)) agentSend(x); }
      break;
    case 'S': post({ t: 'exec-start', id: f[1], pid: Number(f[2]) }); break;
    case 'O': case 'R': { const d = unb64(f[2]); post({ t: 'exec-out', id: f[1], fd: f[0] === 'O' ? 1 : 2, data: d }, [d.buffer]); break; }
    case 'Q': post({ t: 'exec-exit', id: f[1], code: Number(f[2]), sig: Number(f[3]) }); break;
    case 'F': post({ t: 'exec-fail', id: f[1], error: new TextDecoder().decode(unb64(f[2])) }); break;
  }
}

// ---- lazy files ----------------------------------------------------------------------------
// A conversation's folder is mounted without copying: each file is an inode with v86's
// "on storage" status (2) and a key; the first guest read asks storage.read(key), which this
// wrapper answers by asking the page, which asks the tools worker's folder adapter (workspace,
// PC folder, cloud folder; online-only Dropbox files are downloaded then). The bytes then
// become the inode's own data, so later reads and writes are plain 9p.
// key = 'sp:<share>:<size>-<mtime>:<rel>'
const lazyIno = new Map();      // key -> inode id
const lazyWait = new Map();     // key -> [resolve, …]: one fetch however many readers wait
const lazyFails = [];           // [{key, error}] since the last 'lazyfails'
function lazyFetch(key) {
  return new Promise((resolve) => {
    const w = lazyWait.get(key);
    if (w) { w.push(resolve); return; }
    lazyWait.set(key, [resolve]);
    post({ t: 'lazy-read', key });
  });
}
function wrapStorage() {
  const fs = emu.fs9p, inner = fs.storage;
  if (!inner || inner.__sp) return;
  fs.storage = {
    __sp: true,
    async read(key, off, count, size) {
      if (typeof key !== 'string' || !key.startsWith('sp:')) return inner.read(key, off, count, size);
      const r = await lazyFetch(key);
      // A failed fetch must not throw: an exception inside v86's 9p server leaves the guest's
      // request unanswered (the process hangs in state D). The guest gets an empty file and the
      // tool reports the failure.
      if (!r || r.error) { lazyFails.push({ key, error: (r && r.error) || 'no reply' }); return new Uint8Array(0); }
      const bytes = r.bytes;
      const id = lazyIno.get(key);
      if (id != null && fs.inodes[id] && fs.inodes[id].status === 2 && fs.inodes[id].sha256sum === key) {
        fs.inodedata[id] = bytes; fs.inodes[id].status = 0; fs.inodes[id].size = bytes.length;
        lazyIno.delete(key);
      }
      return bytes.subarray(off, off + count);
    },
    cache: (k, d) => inner.cache(k, d),
    uncache: (k) => { if (typeof k === 'string' && k.startsWith('sp:')) return; inner.uncache(k); },
  };
}
function lazyPut(rel, size, mtime, key) {
  const fs = emu.fs9p;
  const i = rel.lastIndexOf('/');
  const parent = i > 0 ? fsMkdirp(rel.slice(0, i)) : 0;
  const name = i >= 0 ? rel.slice(i + 1) : rel;
  let id = fs.Search(parent, name);
  if (id >= 0 && fs.IsDirectory(id)) throw new Error('is a directory: ' + rel);
  if (id < 0) id = fs.CreateFile(name, parent);
  const ino = fs.inodes[id];
  delete fs.inodedata[id];
  ino.size = size; ino.status = 2; ino.sha256sum = key;
  ino.mtime = ino.ctime = ino.atime = Math.floor(mtime / 1000) || Math.floor(Date.now() / 1000);
  lazyIno.set(key, id);
}

// ---- 9p share helpers (paths relative to the share root, i.e. guest /sp) ------------------
function fsMkdirp(rel) {
  const fs = emu.fs9p; let parent = 0, cur = '';
  for (const seg of String(rel).split('/').filter(Boolean)) {
    cur = cur ? cur + '/' + seg : seg;
    const r = fs.SearchPath(cur);
    parent = r.id >= 0 ? r.id : fs.CreateDirectory(seg, parent);
  }
  return parent;
}
async function fsOp(op, path, bytes) {
  const fs = emu.fs9p, rel = String(path || '').replace(/^\/+|\/+$/g, '');
  if (op === 'mkdirp') { fsMkdirp(rel); return true; }
  if (op === 'lazymany') {
    // bytes: JSON [{rel, size, mtime, key}] relative to path (the share)
    wrapStorage();
    const list = JSON.parse(new TextDecoder().decode(bytes));
    for (const x of list) lazyPut(rel ? rel + '/' + x.rel : x.rel, x.size, x.mtime, x.key);
    return list.length;
  }
  if (op === 'lazyfails') return lazyFails.splice(0).map((x) => x.key.split(':').slice(3).join(':') + ': ' + x.error);
  if (op === 'put') {
    const i = rel.lastIndexOf('/');
    if (i > 0) fsMkdirp(rel.slice(0, i));
    const ex = fs.SearchPath(rel);
    if (ex.id >= 0 && fs.IsDirectory(ex.id)) throw new Error('is a directory: ' + rel);
    await emu.create_file(rel, bytes);
    return true;
  }
  // A COPY: read_file hands back a view into the inode's own buffer, and the reply transfers
  // what it returns. Transferring the view detached the file's storage, so the guest's next
  // write to that file threw inside v86's 9p server, got no reply, and hung in state D.
  if (op === 'get') { const v = await emu.read_file(rel); return v ? v.slice() : v; }
  if (op === 'rm') {
    // Through the guest would be cleaner, but the host side removal is what frees the data
    // only if no guest process holds the file; fine for files the host itself put there.
    const r = fs.SearchPath(rel); if (r.id < 0) return false;
    const parent = fs.SearchPath(rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
    fs.Unlink(parent.id >= 0 ? parent.id : 0, rel.split('/').pop());
    return true;
  }
  if (op === 'walk') {
    // Every file under rel: { path (relative to rel), size, mtime (s) }. Directories omitted.
    const root = rel ? fs.SearchPath(rel) : { id: 0 };
    if (root.id < 0) return [];
    const out = [];
    const visit = (id, prefix) => {
      for (const name of fs.GetChildren ? fs.GetChildren(id) : []) {
        if (name === '.' || name === '..') continue;
        const cid = fs.Search(id, name); if (cid < 0) continue;
        const ino = fs.GetInode(cid), p = prefix ? prefix + '/' + name : name;
        if (fs.IsDirectory(cid)) visit(cid, p);
        else out.push({ path: p, size: ino.size, mtime: ino.mtime });
      }
    };
    visit(root.id, '');
    return out;
  }
  throw new Error('unknown fs op ' + op);
}

// ---- boot / restore / save -------------------------------------------------------------
async function boot(m) {
  status(m.state ? 'restoring' : 'booting');
  const { V86 } = await import(m.base + 'libv86.mjs');
  bootAt = Date.now(); agentReady = false; agentLine = '';
  const cfg = {
    wasm_path: m.base + 'v86.wasm',
    bios: { url: m.base + 'seabios.bin' }, vga_bios: { url: m.base + 'vgabios.bin' },
    memory_size: (m.ramMb || 512) * 1024 * 1024, vga_memory_size: 2 * 1024 * 1024,
    uart1: true, filesystem: {},
    net_device: m.wisp ? { type: 'ne2k', relay_url: m.wisp, doh_server: DOH_HOST } : undefined,
    autostart: true, disable_keyboard: true, disable_mouse: true, disable_speaker: true,
  };
  if (m.state) cfg.initial_state = { buffer: m.state };
  else {
    cfg.bzimage = { url: m.base + 'bzImage' };
    cfg.initrd = { url: m.base + 'initramfs.gz' };
    cfg.cmdline = 'console=ttyS0,115200 quiet rdinit=/init tsc=reliable mitigations=off';
  }
  emu = new V86(cfg);
  emu.add_listener('serial0-output-byte', (b) => {
    termBuf.push(b);
    if (!termTimer) termTimer = setTimeout(() => { termTimer = null; const d = Uint8Array.from(termBuf.splice(0)); post({ t: 'term-out', data: d }, [d.buffer]); }, 16);
  });
  emu.add_listener('serial1-output-byte', (b) => {
    if (b === 10) { const l = agentLine; agentLine = ''; onAgentLine(l); }
    else if (b !== 13) agentLine += String.fromCharCode(b);
  });
  emu.add_listener('emulator-loaded', () => {
    // CONNECT to a synthetic address goes out as the name it stands for (see top).
    const na = emu.network_adapter;
    if (na && typeof na.send_wisp_frame === 'function') {
      const orig = na.send_wisp_frame.bind(na);
      na.send_wisp_frame = (f) => { if (f && f.type === 'CONNECT' && nameByIp.has(f.hostname)) f.hostname = nameByIp.get(f.hostname); return orig(f); };
    }
    if (m.state) {
      // A restored machine is already past boot: ask the agent to say hello, and re-kick
      // the NIC (v86's fresh adapter and the restored guest driver disagree otherwise).
      setTimeout(() => { try { agentSend('P'); } catch (_) {} }, 300);
      status('restored');
    }
  });
}

self.onmessage = async (ev) => {
  const m = ev.data || {};
  try {
    if (m.t === 'boot') { await boot(m); return; }
    if (!emu) { if (m.rid) post({ t: m.t === 'save' ? 'save-result' : 'fs-result', rid: m.rid, ok: false, error: 'VM not started' }); return; }
    if (m.t === 'term-in') { emu.serial0_send(m.data); return; }
    if (m.t === 'exec') {
      const env = Object.entries(m.env || {}).map(([k, v]) => k + '=' + v).join('\0') + '\0';
      const line = `X ${m.id} ${b64s(m.root || '')} ${b64s(m.home || '')} ${b64s(m.script || '')} ${b64s(env)}`;
      if (agentReady) agentSend(line); else pendingExec.push(line);
      return;
    }
    if (m.t === 'stdin') { agentSend(m.eof ? `E ${m.id}` : `I ${m.id} ${b64(m.data)}`); return; }
    if (m.t === 'kill') { agentSend(`K ${m.id} ${m.sig || 9}`); return; }
    if (m.t === 'ping') { agentSend('P'); return; }
    if (m.t === 'lazy-data') {
      const w = lazyWait.get(m.key); if (!w) return;
      lazyWait.delete(m.key);
      for (const r of w) r(m.error ? { error: m.error } : { bytes: m.bytes });
      return;
    }
    if (m.t === 'fs') {
      try { const value = await fsOp(m.op, m.path, m.bytes); post({ t: 'fs-result', rid: m.rid, ok: true, value }, value instanceof Uint8Array ? [value.buffer] : []); }
      catch (e) { post({ t: 'fs-result', rid: m.rid, ok: false, error: String((e && e.message) || e) }); }
      return;
    }
    if (m.t === 'stats') {
      let insns = 0; try { insns = emu.get_instruction_counter(); } catch (_) {}
      post({ t: 'stats', insns, uptimeMs: Date.now() - bootAt });
      return;
    }
    if (m.t === 'save') {
      const state = await emu.save_state();
      post({ t: 'save-result', rid: m.rid, ok: true, state }, [state]);
      return;
    }
    if (m.t === 'stop') { try { emu.stop(); emu.destroy(); } catch (_) {} emu = null; status('off'); return; }
  } catch (e) {
    status('error', String((e && e.message) || e));
  }
};
