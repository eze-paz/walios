// Companion tars (Python's library, site-packages bundles) as read-only files of the packages device, instead of unpacked into the kernel's RAM.
// Unpacked, each file takes whole 64 KB pages of the base (ramfs) that never go: Python's three bundles, 36 MB of files, took 152 MB, and the
// kernel's memory doubled to hold them. Here the tar's bytes stay in the origin's private file system (OPFS; in memory if that fails), the device
// serves them under /.walios/lib/<view>/<path>, and the mount point becomes a link there (one per tar's prefix): Linux keeps in its page cache only
// what is read, and can drop it. pkg-worker.js places a tar so when its prefix does not exist yet, or is an empty directory, or is such a link
// already (tars with the same prefix merge: /site-packages gets extras, then numpy); otherwise it unpacks as before.
// Views: '-' is the base (what every conversation sees through its overlay); a conversation's own tar (an `apk add`, an import miss) goes to a
// view of its own, which also shows the base's, and the conversation's link moves to it. Files of a view cannot be changed (EROFS).
const td = new TextDecoder();
export const DIR = 0o040000, REG = 0o100000, LNK = 0o120000;
const norm = (p) => p.split('/').filter((x) => x && x !== '.').join('/');
const join = (a, b) => (a && b ? a + '/' + b : a || b);

// the entries of a plain tar: [path, { t: 'f'|'d'|'l'|'h', off, size, mode, link }]; null if a path leaves the tar's folder
export function indexTar(b) {
  const out = []; let o = 0, longName = null, longLink = null, pax = null;
  const str = (a, n) => { let e = a; while (e < a + n && b[e]) e++; return td.decode(b.subarray(a, e)); };
  const num = (a, n) => (b[a] & 128 ? 0 : parseInt(str(a, n).trim() || '0', 8) || 0);
  while (o + 512 <= b.length && b[o]) {
    const t = String.fromCharCode(b[o + 156] || 48), size = num(o + 124, 12), data = o + 512, next = data + Math.ceil(size / 512) * 512;
    if (t === 'L') longName = str(data, size); else if (t === 'K') longLink = str(data, size);
    else if (t === 'x') pax = Object.fromEntries(td.decode(b.subarray(data, data + size)).split('\n').filter(Boolean).map((l) => { const kv = l.slice(l.indexOf(' ') + 1), i = kv.indexOf('='); return [kv.slice(0, i), kv.slice(i + 1)]; }));
    else if (t !== 'g') {
      const ustar = str(o + 257, 5) === 'ustar', pre = ustar ? str(o + 345, 155) : '';
      const name = longName || pax?.path || (pre ? pre + '/' : '') + str(o, 100), link = longLink || pax?.linkpath || str(o + 157, 100), p = norm(name);
      if (p.split('/').includes('..')) return null;
      const mode = num(o + 100, 8) & 0o7777;
      if (p) { if (t === '5') out.push([p, { t: 'd', mode }]); else if (t === '2') out.push([p, { t: 'l', link, mode: 0o777 }]);
        else if (t === '1') out.push([p, { t: 'h', link: norm(link) }]); else if (t === '0' || t === '7') out.push([p, { t: 'f', off: data, size, mode }]); }
      longName = longLink = pax = null;
    }
    o = next;
  }
  return out;
}

// where a tar's bytes are kept: a file of OPFS (name: a hash of the tar's url and converter) when it can, else the bytes in memory
async function keep(name, b) {
  try {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('penguin-lazy', { create: true }), fh = await d.getFileHandle(name, { create: true });
    let f = await fh.getFile();
    if (f.size !== b.length) { const h = await fh.createSyncAccessHandle(); try { h.truncate(0); let at = 0; while (at < b.length) at += h.write(b.subarray(at), { at }); h.flush(); } finally { h.close(); } f = await fh.getFile(); }
    if (f.size === b.length) return { where: 'opfs', read: async (o, n) => { try { return new Uint8Array(await f.slice(o, o + n).arrayBuffer()); } catch { f = await fh.getFile(); return new Uint8Array(await f.slice(o, o + n).arrayBuffer()); } } };
  } catch (_) {}
  return inMemory(b);
}
const inMemory = (b) => ({ where: 'memory', read: async (o, n) => b.subarray(o, o + n) });   // apart, so the OPFS reader does not keep the bytes

export function lazyFiles({ log = () => {} } = {}) {
  const views = new Map();
  const view = (name) => { let v = views.get(name); if (!v) { v = { name, layers: [], parent: name === '-' ? null : view('-') }; views.set(name, v); } return v; };
  view('-');
  // what a path is in a view: the newest layer that has it decides; a folder shows every layer's names
  function at(v, path) { for (let x = v; x; x = x.parent) for (let i = x.layers.length - 1; i >= 0; i--) { const L = x.layers[i];
    if (L.dirs.has(path)) return { t: 'd' }; const e = L.files.get(path); if (e) return e.t === 'h' ? L.files.get(e.link) || null : e; } return null; }
  function names(v, path) { const s = new Set(); for (let x = v; x; x = x.parent) for (const L of x.layers) for (const n of L.dirs.get(path) || []) s.add(n); return [...s]; }
  let mk = null, top = null;
  const node = (v, path, e) => mk('/lib/' + v.name + '/' + path, e.t === 'd' ? DIR | 0o755 : e.t === 'l' ? LNK | 0o777 : REG | (e.mode || 0o644),
    { lib: { v, path }, size: e.t === 'f' ? e.size : e.t === 'l' ? e.link.length : 0, link: e.t === 'l' ? e.link : undefined,
      read: e.t === 'f' ? (o, n) => (o >= e.size ? Promise.resolve(new Uint8Array(0)) : e.src.read(e.off + o, Math.min(n, e.size - o))) : undefined });
  const kept = new Map();   // key -> Promise<source>
  const stats = { tars: 0, files: 0, bytes: 0, where: '' };
  return {
    stats,
    // pkg-fs.js: the /lib folder of the device (mk: its node maker)
    attach(m) { mk = m; return (top = mk('/lib', DIR | 0o755, { libTop: true })); },
    lookup(dir, name) {
      if (dir === top) { const v = views.get(name); return v ? node(v, '', { t: 'd' }) : null; }
      const { v, path } = dir.lib, p = join(path, name), e = at(v, p); return e ? node(v, p, e) : null;
    },
    list(dir) {
      if (dir === top) return [...views.values()].map((v) => [v.name, node(v, '', { t: 'd' })]);
      const { v, path } = dir.lib; return names(v, path).map((n) => { const p = join(path, n), e = at(v, p); return [n, e ? node(v, p, e) : null]; }).filter((x) => x[1]);
    },
    // a tar into a view at prefix (a path in that view's root): adds its files; undo() takes them out again (the place could not be linked)
    async add(viewName, prefix, b, key) {
      const ents = indexTar(b); if (!ents || !ents.length) return null;
      let src = kept.get(key); if (!src) { src = keep(key, b); kept.set(key, src); } src = await src; stats.where = src.where;
      const L = { files: new Map(), dirs: new Map() }, base = norm(prefix);
      const dirOf = (p) => { let s = L.dirs.get(p); if (!s) { s = new Set(); L.dirs.set(p, s); if (p) { const i = p.lastIndexOf('/'); dirOf(i < 0 ? '' : p.slice(0, i)).add(p.slice(i + 1)); } } return s; };
      dirOf(base);
      for (const [p, e] of ents) { const full = join(base, p);
        if (e.t === 'd') { dirOf(full); continue; }
        const i = full.lastIndexOf('/'); dirOf(i < 0 ? '' : full.slice(0, i)).add(full.slice(i + 1));
        L.files.set(full, e.t === 'h' ? { t: 'h', link: join(base, e.link) } : { ...e, src }); if (e.t === 'f') { stats.files++; stats.bytes += e.size; } }
      const v = view(viewName); v.layers.push(L); stats.tars++;
      return { target: '/.walios/lib/' + viewName + '/' + base, undo: () => { const i = v.layers.indexOf(L); if (i >= 0) v.layers.splice(i, 1); stats.tars--; } };
    },
  };
}

// the helper's script that puts the link at dest (a path in the base namespace); exit 3: dest is a real folder or file, unpack there instead
export const linkScript = (dest, target) => { const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
  return `d=${q(dest)}; t=${q(target)}
if [ -L "$d" ]; then case "$(readlink "$d")" in /.walios/lib/*) ln -sfn "$t" "$d"; exit $?;; esac; exit 3; fi
if [ -d "$d" ]; then rmdir "$d" 2>/dev/null || exit 3; elif [ -e "$d" ]; then exit 3; fi
mkdir -p "$(dirname "$d")" && ln -s "$t" "$d"
`; };
