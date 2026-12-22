// heapbig.mjs: what holds the big buffers of a Chromium tab. Connects to a browser started with --remote-debugging-port, attaches to
// every page and (nested) worker, takes a V8 heap snapshot of each, and prints every ArrayBuffer of MIN bytes or more (default 4 MB)
// with the shortest chain of references that keeps it alive. Used by t-heapbig.mjs (memloop); notes/memloop.md.
//   const { heapBig } = await import('./heapbig.mjs'); console.log(await heapBig(port));
const MIN = +(process.env.HEAPMIN || 4 << 20);
export async function heapBig(port) {
  const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(), ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const wait = new Map(), sessions = new Map(), chunks = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data);
    if (m.id && wait.has(m.id)) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.j(new Error(m.error.message)) : w.r(m.result); return; }
    if (m.method === 'Target.attachedToTarget') { const s = m.params.sessionId, t = m.params.targetInfo; sessions.set(s, t); send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, s).catch(() => {}); }
    if (m.method === 'HeapProfiler.addHeapSnapshotChunk') chunks.set(m.sessionId, (chunks.get(m.sessionId) || '') + m.params.chunk); };
  const send = (method, params = {}, sessionId) => new Promise((r, j) => { const i = ++id; wait.set(i, { r, j }); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); });
  const { targetInfos } = await send('Target.getTargets');
  for (const t of targetInfos.filter((t) => t.type === 'page')) await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
  await new Promise((r) => setTimeout(r, 3000));   // nested auto-attach settles
  const out = []; let n = 0, total = 0; const LIMIT = +(process.env.HEAPWAIT || 45000), t0 = Date.now();
  // every target at once (each worker is its own thread); one that does not answer in LIMIT ms is left out
  const took = new Map(await Promise.all([...sessions].map(async ([s, t]) => { chunks.set(s, '');
    try { await Promise.race([send('HeapProfiler.takeHeapSnapshot', { reportProgress: false, captureNumericValue: false }, s), new Promise((_, j) => setTimeout(() => j(new Error('no answer')), LIMIT))]); return [s, null]; } catch (e) { return [s, e.message]; } })));
  out.push(`snapshots took ${Date.now() - t0} ms`);
  for (const [s, t] of sessions) {
    if (took.get(s)) { out.push(`${t.type} ${t.url.slice(-40)}: ${took.get(s)}`); chunks.delete(s); continue; }
    n++; const snap = JSON.parse(chunks.get(s)); chunks.delete(s); const f = snap.snapshot.meta, nf = f.node_fields.length, ef = f.edge_fields.length;
    const N = snap.nodes, E = snap.edges, S = snap.strings, types = f.node_types[0], etypes = f.edge_types[0];
    const iName = f.node_fields.indexOf('name'), iSize = f.node_fields.indexOf('self_size'), iEdges = f.node_fields.indexOf('edge_count'), iType = f.node_fields.indexOf('type');
    const eType = f.edge_fields.indexOf('type'), eName = f.edge_fields.indexOf('name_or_index'), eTo = f.edge_fields.indexOf('to_node');
    const count = N.length / nf; let self = 0; for (let i = 0; i < count; i++) self += N[i * nf + iSize]; total += self;
    const big = []; for (let i = 0; i < count; i++) if (N[i * nf + iSize] >= MIN) big.push(i);
    if (!big.length) continue;
    // reverse edges, then a breadth-first walk from the root (node 0) records each node's parent
    const parent = new Int32Array(count).fill(-1), pedge = new Int32Array(count).fill(-1), first = new Int32Array(count);
    for (let i = 0, e = 0; i < count; i++) { first[i] = e; e += N[i * nf + iEdges] * ef; }
    const q = [0]; parent[0] = 0;
    for (let h = 0; h < q.length; h++) { const i = q[h], e0 = first[i], e1 = e0 + N[i * nf + iEdges] * ef;
      for (let e = e0; e < e1; e += ef) { if (etypes[E[e + eType]] === 'weak') continue; const to = E[e + eTo] / nf; if (parent[to] < 0) { parent[to] = i; pedge[to] = e; q.push(to); } } }
    const nm = (i) => `${types[N[i * nf + iType]]}:${S[N[i * nf + iName]].slice(0, 50)}`;
    for (const b of big) { const path = []; for (let i = b, k = 0; i > 0 && parent[i] >= 0 && k < 14; i = parent[i], k++) { const e = pedge[i]; const en = etypes[E[e + eType]] === 'element' || etypes[E[e + eType]] === 'hidden' ? '[' + E[e + eName] + ']' : S[E[e + eName]]; path.push(`${en} <- ${nm(parent[i])}`); }
      out.push(`${t.type} ${t.url.split('/').pop().slice(0, 40)}: ${(N[b * nf + iSize] / 1048576).toFixed(1)} MB ${nm(b)}\n      ${parent[b] < 0 ? '(unreachable from the root)' : path.join('\n      ')}`); }
  }
  ws.close(); return `[heapbig] ${sessions.size} targets, ${n} snapshots, ${(total / 1048576).toFixed(0)} MB of objects in all\n` + out.join('\n');
}
