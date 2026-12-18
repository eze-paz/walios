// Lets locals of a wasm function that are never needed at the same time share one place. A program whose fork support was added last
// (walios's busybox) has functions with up to 1,536 locals, nearly all short-lived. A browser's first, unoptimised code keeps a place on the
// stack for each, so a few nested calls filled WebKit's stack (about 4 nested subshells on a Mac). The code itself stays the same.
// Works on programs and .so modules, before to-block.js. Command line: to-block.mjs does it; the separate version: fewer-locals.mjs.
export function fewerLocals(src, { from: least = 24 } = {}) {
  const U = (n) => { n >>>= 0; const r = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; r.push(b); } while (n); return r; }, dec = new TextDecoder();
  let p = 8; const u = () => { let r = 0, s = 0, b; do { b = src[p++]; r += (b & 127) * 2 ** s; s += 7; } while (b & 128); return r; }, sk = () => { while (src[p++] & 128); };
  const secs = []; while (p < src.length) { const a = p, id = src[p++], n = u(); secs.push({ id, a, s: p, e: p + n }); p += n; }
  const sec = (id) => secs.find((x) => x.id === id), stats = { functions: 0, before: 0, after: 0, most: [0, 0] }; if (!sec(10)) return Object.assign(src.slice(), { stats });
  const types = []; p = sec(1).s; for (let i = u(); i > 0; i--) { if (src[p++] !== 0x60) return Object.assign(src.slice(), { stats }); const np = u(); types.push(src.subarray(p, p + np)); p += np; const nr = u(); p += nr; }
  const ft = []; p = sec(3).s; for (let i = u(); i > 0; i--) ft.push(u());

  // One function: its new body, or null to leave it alone (few locals, or an instruction this does not follow: garbage collection)
  const one = (params, end) => {
    const ty = [...params], np = params.length; for (let g = u(); g > 0; g--) { const n = u(), t = src[p++]; if (t < 0x7b || ty.length + n > 50000) return null; for (let i = 0; i < n; i++) ty.push(t); }
    const nl = ty.length, code = p; if (nl - np < least) return null;
    // the function as pieces without jumps: ev = the locals they read (2x) and write (2x+1) in order, to = where they go next
    const nodes = [], node = () => { const n = { ev: [], to: [] }; nodes.push(n); return n; }, at = [], exit = node(); let cur = node(); const entry = cur, open = [{ t: exit, end: exit }];
    const jump = (d) => { const t = open[open.length - 1 - d].t; if (!cur.to.includes(t)) cur.to.push(t); };
    // an exception leaves from a call or throw, and may land in any of the handlers around it
    const thrown = () => { for (const o of open) if (o.catch) cur.to.push(o.catch); };
    while (p < end) { const a = p, op = src[p++];
      if (op >= 0x08 && op <= 0x15 && op !== 0x0b && op !== 0x0c && op !== 0x0d && op !== 0x0e && op !== 0x0f && open.some((o) => o.catch)) { thrown(); const n = node(); cur.to.push(n); cur = n; }
      if (op >= 0x20 && op <= 0x22) { const x = u(); at.push(a, p, x); cur.ev.push(x * 2 + (op > 0x20)); }
      else if (op === 0x02) { sk(); const e = node(); open.push({ t: e, end: e }); }
      else if (op === 0x03) { sk(); const h = node(); cur.to.push(h); cur = h; open.push({ t: h, end: null }); }
      else if (op === 0x04) { sk(); const e = node(), no = node(), yes = node(); cur.to.push(yes, no); cur = yes; open.push({ t: e, end: e, no }); }
      else if (op === 0x06) { sk(); const e = node(), c = node(); open.push({ t: e, end: e, catch: c }); }
      else if (op === 0x07 || op === 0x19) { if (op === 0x07) sk(); const o = open[open.length - 1]; cur.to.push(o.end); cur = node(); (o.from ??= o.catch).to.push(cur); o.catch = null; }
      else if (op === 0x18) { sk(); const o = open.pop(); cur.to.push(o.end); cur = o.end; }
      else if (op === 0x1f) { sk(); const e = node(), c = node(); for (let k = u(); k > 0; k--) { if (src[p++] < 2) sk(); const t = open[open.length - 1 - u()].t; if (!c.to.includes(t)) c.to.push(t); } open.push({ t: e, end: e, catch: c }); }
      else if (op === 0x08 || op === 0x09) { sk(); cur = node(); } else if (op === 0x0a) cur = node();
      else if (op === 0x05) { const o = open[open.length - 1]; cur.to.push(o.end); cur = o.no; o.no = null; }
      else if (op === 0x0b) { const o = open.pop(); if (o.end) { cur.to.push(o.end); if (o.no) o.no.to.push(o.end); cur = o.end; } }
      else if (op === 0x0c) { jump(u()); cur = node(); }
      else if (op === 0x0d) { jump(u()); const n = node(); cur.to.push(n); cur = n; }
      else if (op === 0x0e) { for (let c = u(); c >= 0; c--) jump(u()); cur = node(); }
      else if (op === 0x00 || op === 0x0f) cur = node();
      else if (op === 0x12) { sk(); cur = node(); } else if (op === 0x13) { sk(); sk(); cur = node(); }
      else if (op >= 0x28 && op <= 0x3e) { if (u() >= 64) return null; sk(); }
      else if (op === 0x10 || op === 0x23 || op === 0x24 || op === 0x25 || op === 0x26 || op === 0x3f || op === 0x40 || op === 0x41 || op === 0x42 || op === 0xd0 || op === 0xd2) sk();
      else if (op === 0x11) { sk(); sk(); } else if (op === 0x1c) { const c = u(); p += c; } else if (op === 0x43) p += 4; else if (op === 0x44) p += 8;
      else if (op === 0xfc) { const s = u(); if (s > 17) return null; if (s === 8 || s === 10 || s === 12 || s === 14) { sk(); sk(); } else if (s > 7) sk(); }
      else if (op === 0xfd) { const s = u(); if (s <= 11 || (s >= 84 && s <= 93)) { if (u() >= 64) return null; sk(); if (s >= 84 && s <= 91) p++; } else if (s === 12 || s === 13) p += 16; else if (s >= 21 && s <= 34) p++; }
      else if (op === 0xfe) { const s = u(); if (s === 3) p++; else { if (u() >= 64) return null; sk(); } }
      else if (op === 0x01 || op === 0x1a || op === 0x1b || op === 0xd1 || (op >= 0x45 && op <= 0xc4)) { } else return null; }
    if (p !== end || open.length) return null;
    // which locals are still needed at the start of each piece: go backwards until nothing changes
    const W = (nl + 31) >>> 5, live = new Int32Array(W);
    const back = (n, seen) => { live.fill(0); for (const t of n.to) if (t.in) for (let i = 0; i < W; i++) live[i] |= t.in[i];
      for (let i = n.ev.length - 1; i >= 0; i--) { const x = n.ev[i] >> 1, b = 1 << (x & 31); if (n.ev[i] & 1) { seen?.(x); live[x >> 5] &= ~b; } else live[x >> 5] |= b; } };
    for (const n of nodes) for (const t of n.to) (t.pre ??= []).push(n);
    const todo = [...nodes], queued = new Set(todo); while (todo.length) { const n = todo.pop(); queued.delete(n); back(n); if (n.in ? n.in.some((v, i) => v !== live[i]) : true) { n.in = live.slice(); for (const q of n.pre || []) if (!queued.has(q)) { queued.add(q); todo.push(q); } } }
    // a local may not share with those still needed when it is written. What is needed at the start without being written must be 0 then: it clashes with the parameters and with all others like it
    const clash = new Int32Array(nl * W), mark = (x) => { const o = x * W; for (let i = 0; i < W; i++) clash[o + i] |= live[i]; }, uses = new Int32Array(nl);
    for (const n of nodes) { for (const e of n.ev) uses[e >> 1]++; back(n, mark); }
    live.set(entry.in); for (let x = 0; x < nl; x++) { const l = live[x >> 5] >>> (x & 31) & 1; if (l || x < np) mark(x); }
    const hit = (a, b) => (clash[a * W + (b >> 5)] >>> (b & 31) & 1) || (clash[b * W + (a >> 5)] >>> (a & 31) & 1);
    const place = new Int32Array(nl).fill(-1), slots = []; for (let x = 0; x < np; x++) { place[x] = x; slots.push({ t: ty[x], has: [x] }); }
    const order = []; for (let x = np; x < nl; x++) if (uses[x]) order.push(x); order.sort((a, b) => uses[b] - uses[a] || a - b);
    for (const x of order) { let s = 0; while (s < slots.length && (slots[s].t !== ty[x] || slots[s].has.some((y) => hit(x, y)))) s++; if (s === slots.length) slots.push({ t: ty[x], has: [] }); slots[s].has.push(x); place[x] = s; }
    if (slots.length >= nl) return null;
    const groups = []; for (const s of slots.slice(np)) { const g = groups[groups.length - 1]; if (g?.[1] === s.t) g[0]++; else groups.push([1, s.t]); }
    const out = [...U(groups.length), ...groups.flatMap(([n, t]) => [...U(n), t])]; let from = code;
    for (let i = 0; i < at.length; i += 3) { for (let j = from; j <= at[i]; j++) out.push(src[j]); out.push(...U(place[at[i + 2]])); from = at[i + 1]; } for (let j = from; j < end; j++) out.push(src[j]);
    stats.functions++; stats.before += nl; stats.after += slots.length; if (nl > stats.most[0]) stats.most[0] = nl; if (slots.length > stats.most[1]) stats.most[1] = slots.length; return out; };

  p = sec(10).s; const n = u(), bodies = []; for (let i = 0; i < n; i++) { const a = p, size = u(), s = p; const b = one(types[ft[i]], s + size); p = s + size; bodies.push(b ? [U(b.length), b] : [src.subarray(a, p)]); }
  if (!stats.functions) return Object.assign(src.slice(), { stats });
  const body = [U(n)].concat(bodies.flat()), size = body.reduce((t, x) => t + x.length, 0), parts = [src.subarray(0, 8)];
  for (const s of secs) { // hints for branches name positions in the code, which have moved
    if (s.id === 10) { parts.push([10, ...U(size)]); for (const x of body) parts.push(x); } else if (!(s.id === 0 && dec.decode(src.subarray(s.s + 1, s.s + 1 + src[s.s])).startsWith('metadata.code.'))) parts.push(src.subarray(s.a, s.e)); }
  const out = new Uint8Array(parts.reduce((t, x) => t + x.length, 0)); let q = 0; for (const x of parts) { out.set(x, q); q += x.length; } return Object.assign(out, { stats });
}
