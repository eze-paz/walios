// A newc cpio archive (the kernel's initramfs format) from [{path, data|link|dir|node, mode}].
export function cpio(entries) {
  const out = [], te = new TextEncoder(); let ino = 1;
  // hard links ({path, same: '/path/of/a/file'}): one inode, its data with the first name, the others empty (initramfs links them)
  const nlink = new Map(), inos = new Map(); for (const e of entries) if (e.same) nlink.set(e.same, (nlink.get(e.same) || 1) + 1);
  const add = (path, mode, data, rdev = [0, 0], n = 1, i = ino++) => { const name = te.encode(path + '\0');
    const h = '070701' + [i, mode, 0, 0, n, 0, data.length, 0, 0, rdev[0], rdev[1], name.length, 0].map((v) => v.toString(16).padStart(8, '0')).join('');
    const head = new Uint8Array(Math.ceil((110 + name.length) / 4) * 4); head.set(te.encode(h)); head.set(name, 110);
    const body = new Uint8Array(Math.ceil(data.length / 4) * 4); body.set(data); out.push(head, body); };
  for (const e of [...entries.filter((x) => !x.same), ...entries.filter((x) => x.same)]) {
    if (e.dir) add(e.path, 0o40000 | (e.mode ?? 0o755), new Uint8Array(0));
    else if (e.node) add(e.path, 0o20000 | 0o666, new Uint8Array(0), e.node);
    else if (e.link) add(e.path, 0o120777, te.encode(e.link));
    else if (e.same) { const f = inos.get(e.same); if (!f) throw new Error('cpio: ' + e.path + ': ' + e.same + ' must come first'); add(e.path, f.mode, new Uint8Array(0), [0, 0], f.n, f.ino); }
    else { const mode = 0o100000 | (e.mode ?? 0o755), n = nlink.get('/' + e.path.replace(/^\/+/, '')) || 1; if (n > 1) inos.set('/' + e.path.replace(/^\/+/, ''), { ino, mode, n }); add(e.path, mode, typeof e.data === 'string' ? te.encode(e.data) : e.data, [0, 0], n); }
  }
  add('TRAILER!!!', 0, new Uint8Array(0));
  const all = new Uint8Array(out.reduce((n, b) => n + b.length, 0)); let o = 0; for (const b of out) { all.set(b, o); o += b.length; } return all;
}
