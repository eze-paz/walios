// node t-pool.mjs [MB] [seconds] [workers] [limit MB]: the shared memory alone, without Linux. Many workers play programs of mixed sizes that
// start, grow, fork, wait, run threads and end at random; each checks its own contents and that new memory is zero. limit: where the "browser" refuses more.
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
const P = await import('./host/dist/pool.js'), PAGE = 65536;
if (isMainThread) {
  await import('./queue.mjs'); const [mb = 128, secs = 20, nw = 10, limit = 0] = process.argv.slice(2).map(Number), raw = P.createPool(mb * 16, limit ? limit * 16 : 65536), sw = new Worker(new URL('./host/dist/swap-worker.js', import.meta.url)); sw.postMessage(raw); await new Promise((r) => sw.once('message', r));
  const c = new Int32Array(raw.ctl), sum = {}, stop = new Int32Array(new SharedArrayBuffer(4)); let left = nw, fail = 0, lent = 0; const t0 = performance.now();
  const ws = []; for (let i = 0; i < nw; i++) { const w = new Worker(new URL(import.meta.url), { workerData: { raw, i, stop } }); ws.push(w); w.on('error', (e) => { console.log('FAIL worker', i, e.stack); process.exit(1); });
    w.on('message', (m) => { if (m.ended) lent--; else if (m.share !== undefined) { lent++; const o = ws[(i + 1 + Math.floor(Math.random() * (nw - 1))) % nw]; o.postMessage(m); } else if (m.fail) { fail++; console.log('FAIL', m.fail); if (fail > 5) process.exit(1); } else { for (const k in m.sum) sum[k] = (sum[k] || 0) + m.sum[k]; left--; } }); }
  let last = 0, same = 0; const look = setInterval(() => { const s = c[P.STATS.outs] + c[P.STATS.moves] + c[P.STATS.waits]; if (s === last && left) { if (++same > 20) { console.log('FAIL stuck'); process.exit(1); } } else same = 0; last = s; }, 1000);
  setTimeout(() => Atomics.store(stop, 0, 1), secs * 1000); const end = performance.now() + secs * 1000 + 60000; while ((left || lent) && performance.now() < end) await new Promise((r) => setTimeout(r, 50)); clearInterval(look);
  console.log(left ? 'FAIL ' + left + ' workers never finished' : 'ok   all workers finished'); const pool = new P.Pool(raw); await new Promise((r) => setTimeout(r, 300)); const lost = c[P.STATS.blocks]; console.log(lost || pool.resident().length ? 'FAIL lost blocks: ' + lost : 'ok   no lost blocks'); console.log(fail ? 'FAIL contents' : 'ok   contents');
  if (!left) { const k = c[P.STATS.ticks]; await new Promise((r) => setTimeout(r, 1000)); console.log(c[P.STATS.ticks] - k < 10 ? 'ok   no ticks when nothing runs' : 'FAIL still ticking: ' + (c[P.STATS.ticks] - k)); }
  console.log(JSON.stringify(sum)); console.log('[pool] ' + Object.entries(P.STATS).map(([k, i]) => k + '=' + c[i]).join(' ') + ' total=' + c[7], Math.round(performance.now() - t0) + ' ms'); process.exit(left || fail || lost ? 1 : 0);
} else {
  const { raw, i: me, stop } = workerData, pool = new P.Pool(raw), c = pool.c, sum = { programs: 0, grows: 0, refused: 0, forks: 0, threads: 0, calls: 0 }; let s = me * 7919 + 1; const rnd = (n) => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return (s >> 8) % n; };
  const bad = (m) => { parentPort.postMessage({ fail: 'worker ' + me + ': ' + m }); }, inst = () => ({ exports: { __blk_G: { value: 0 }, __blk_L: { value: 0 } } });
  const mem = (b, page, words) => { const at = b.inst.exports.__blk_G.value + page * PAGE; if ((page + 1) * PAGE > b.inst.exports.__blk_L.value) throw new Error('worker ' + me + ': page ' + page + ' is past the limit ' + b.inst.exports.__blk_L.value / PAGE); if (raw.memory.buffer.byteLength < at + PAGE) raw.memory.grow(0); return new Int32Array(raw.memory.buffer, at, words); };
  const W = PAGE / 4, write = (b, seed, p) => { const a = mem(b, p, W); for (let k = 0; k < W; k += 64) a[k] = seed ^ p ^ k; a[W - 1] = seed ^ p; }, check = (b, seed, p) => { const a = mem(b, p, W); for (let k = 0; k < W; k += 64) if (k && a[k] !== (seed ^ p ^ k)) return false; return a[W - 1] === (seed ^ p); };
  // a faulty program converted with the mask may write anywhere up to the next power of two of its size and in its spare page; nobody else may see that
  const scribble = (b) => { const n = b.size / PAGE, e = P.span(n); for (let p = n; p <= e; p++) new Int32Array(raw.memory.buffer, b.base + p * PAGE, PAGE / 4).fill(0x5a5a5a5a ^ me); };
  // with a pool whose blocks own the next power of two (P.span, for to-block.js's 'mask'): a new block's room and spare page read as zero
  const room = (b) => { if (!P.span) return; const n = b.size / PAGE; for (let p = n; p <= P.span(n); p++) if (new Int32Array(raw.memory.buffer, b.base + p * PAGE, PAGE / 4).some((x) => x)) { bad('room page ' + p + ' of a new block of ' + n + ' is not zero'); return; } };
  const zero = (b, p) => mem(b, p, W).every((x) => x === 0), look = (b) => { if (Atomics.load(new Int32Array(raw.memory.buffer, b.base - P.WORDS, 1), 0)) b.ticked(); };
  const grown = (b, seed, from, n) => { for (let p = from; p < from + n; p++) { if (!zero(b, p)) { bad('new page ' + p + ' is not zero'); return; } write(b, seed, p); look(b); } };
  // one program; page 0 word 0: pages written so far (threads add to it in order)
  function run(b, seed, thread, steps) { for (let k = 0; k < steps; k++) { const have = Atomics.load(mem(b, 0, W), 0), r = rnd(10);
      if (r < 4) { for (let q = 0; q < 30; q++) { const p = rnd(have); if (!check(b, seed, p)) { bad('page ' + p + ' of ' + have + ' is wrong, thread ' + thread); return; } look(b); } }
      else if (r < 7) { sum.calls++; b.release(); if (rnd(3) === 0) Atomics.wait(stop, 0, 0, rnd(30)); b.acquire(); }
      else if (r < 8) { const until = performance.now() + rnd(40); while (performance.now() < until) { check(b, seed, rnd(have)); look(b); } }
      else { const n = 1 + rnd(rnd(4) ? 20 : 300), old = b.grow(n); sum.grows++; if (old < 0) { sum.refused++; continue; } grown(b, seed, old, n); while (Atomics.compareExchange(mem(b, 0, W), 0, old, old + n) !== old) { b.release(); Atomics.wait(stop, 0, 0, 1); b.acquire(); } } } }
  function program() { const n = 1 + rnd(rnd(5) ? 150 : 700), id = pool.alloc(n); sum.programs++; if (id < 0) { sum.refused++; return; } const b = new P.Block(pool, id, rnd(8) ? 3000 : 400), seed = rnd(1e9); b.held = 1; b.inst = inst(); b.sync(); room(b); let shared = false; grown(b, seed, 0, n); mem(b, 0, W)[0] = n; b.release(); b.acquire(); run(b, seed, 0, 20);
    if (rnd(3) === 0) { sum.forks++; b.release(); const src = new P.Block(pool, id, 3000); src.acquire(); const k = src.size / PAGE, id2 = pool.alloc(k, id); const out = pool.allocOut; src.release(); if (id2 < 0) sum.refused++; else { const d = new P.Block(pool, id2, 3000); if (out) d.acquire(); else d.held = 1; d.inst = inst(); d.sync(); if (d.size / PAGE !== k) bad('copy has the wrong size'); run(d, seed, 0, 10); d.drop(); } b.acquire(); run(b, seed, 0, 5); }
    if (rnd(2) === 0) { shared = true; const t = 1 + rnd(3); for (let k = 0; k < t; k++) { pool.ref(id); parentPort.postMessage({ share: id, seed, max: b.max }); } b.release(); b.acquire(); run(b, seed, 0, 40); }
    if (P.span && !shared && rnd(2) === 0) scribble(b); b.drop(); }
  function thread(m) { sum.threads++; const b = new P.Block(pool, m.share, m.max); b.inst = inst(); b.acquire(); run(b, m.seed, me + 1, 40); b.drop(); }
  parentPort.on('message', (m) => { try { thread(m); } catch (e) { bad(e.stack); } parentPort.postMessage({ ended: 1 }); });
  let done = false; const next = () => { if (Atomics.load(stop, 0)) { if (!done) { done = true; setTimeout(() => parentPort.postMessage({ sum }), 3000); } return; } try { program(); } catch (e) { bad(e.stack); } setImmediate(next); }; next();
}
