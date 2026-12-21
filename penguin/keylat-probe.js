// The page side of t-keylat.mjs: types into xfce4-terminal through walios-x11.js's XTEST path (session.fake, what its keydown handler calls)
// and times, in a worker that reads Xvfb's framebuffer in place (fbuf-open), when the screen changes in the terminal's area.
// run({ session, openFbuf, N, region }) -> { keys: [{ first, last }], paste, seq } in ms from the moment the key was sent.
const BG = 0x102030;   // the terminal's background (terminalrc ColorBackground in t-keylat.mjs), to know when its window is up
const POLLER = `let fb = null, R = null, snap = null;
const now = () => performance.timeOrigin + performance.now();
function diff(copy) { const { u32, off, stride } = fb, [x0, y0, x1, y1] = R, w = x1 - x0; let n = 0;
  for (let y = y0; y < y1; y++) { const o = off / 4 + y * stride / 4 + x0, s = (y - y0) * w;
    for (let x = 0; x < w; x++) { const v = u32[o + x] & 0xffffff; if (v !== snap[s + x]) { n++; if (copy) snap[s + x] = v; } } } return n; }
function take() { const [x0, y0, x1, y1] = R; snap = new Uint32Array((x1 - x0) * (y1 - y0)); diff(true); }
function count(c) { const { u32, off, stride } = fb, [x0, y0, x1, y1] = R; let n = 0; for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) if ((u32[off / 4 + y * stride / 4 + x] & 0xffffff) === c) n++; return n / ((x1 - x0) * (y1 - y0) / 4); }
onmessage = (e) => { const d = e.data;
  if (d.t === 'init') { fb = d.fb; R = d.region; fb.u32 = new Uint32Array(d.fb.buf); postMessage({ t: 'ok' }); return; }
  if (d.t === 'bg') { postMessage({ t: 'bg', f: count(d.c) }); return; }
  if (d.t === 'arm') { take(); postMessage({ t: 'armed' }); const end = now() + d.tmo; let first = 0, last = 0, n = 0;
    while (now() < end) { const k = diff(true); if (k) { const t = now(); if (!first) first = t; last = t; n += k; } else if (first && now() - last > d.quiet) break; }
    postMessage({ t: 'res', first, last, n }); } };`;

export async function run({ session, openFbuf, openX, rtts = 0, N = 30, gap = 100, idle = 0, region = [200, 150, 860, 500], log = () => {} }) {
  // the page's own paints (walios-x11.js fbPaint: createImageData, then putImageData of the whole screen): when each began and ended
  const P = CanvasRenderingContext2D.prototype, cid = P.createImageData, pid = P.putImageData, paints = []; let pstart = 0;
  P.createImageData = function (...a) { pstart = performance.timeOrigin + performance.now(); return cid.apply(this, a); };
  P.putImageData = function (...a) { const r = pid.apply(this, a); paints.push([pstart, performance.timeOrigin + performance.now()]); if (paints.length > 20000) paints.splice(0, 10000); return r; };
  const fbm = await openFbuf(), dv = new DataView(fbm.buf, fbm.base), hs = dv.getUint32(0, false), stride = dv.getUint32(48, false), nc = dv.getUint32(76, false);
  const fb = { buf: fbm.buf, off: fbm.base + hs + nc * 12, stride };
  const w = new Worker(URL.createObjectURL(new Blob([POLLER], { type: 'text/javascript' })));
  const ask = (m) => new Promise((r) => { w.onmessage = (e) => { if (e.data.t !== 'armed') r(e.data); }; w.postMessage(m); });
  await ask({ t: 'init', fb, region });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => performance.timeOrigin + performance.now();
  // the terminal is up: most of the area has its background, and nothing changed there for a second
  const t0 = now(); while ((await ask({ t: 'bg', c: BG })).f < 0.5) { if (now() - t0 > 60000) throw new Error('no terminal in 60 s'); await sleep(200); }
  log('keys: a ' + JSON.stringify(session.keysym(97)) + ', Enter ' + JSON.stringify(session.keysym(0xff0d))); log('terminal up after ' + Math.round(now() - t0) + ' ms of waiting');
  const quiet = async (q) => { for (;;) { const r = await ask({ t: 'arm', tmo: q, quiet: q }); if (!r.first) return; } };
  await quiet(1000);
  const cx = (region[0] + region[2]) >> 1, cy = (region[1] + region[3]) >> 1;
  session.fake(6, 0, cx, cy); session.fake(4, 1); session.fake(5, 1); await quiet(500);
  const code = (sym) => { const k = session.keysym(sym); if (!k || k.shift) throw new Error('no plain key for ' + sym.toString(16)); return k.code; };
  const tap = (sym) => { const c = code(sym); session.fake(2, c); session.fake(3, c); };
  // one measurement: arm (snapshot), send, wait for the worker's answer; times from the send
  const measure = async (send, tmo, q) => { const p = new Promise((r) => { w.onmessage = (e) => { if (e.data.t === 'armed') { p.t = now(); try { send(); } catch (x) { p.err = String(x); } } else r(e.data); }; });
    w.postMessage({ t: 'arm', tmo, quiet: q }); const r = await p; if (p.err) throw new Error(p.err); if (!r.first) return { first: null };
    // the first paint that began after the change; it may still be under way
    let pa = null; for (let k = 0; k < 100 && !pa; k++) { pa = paints.find((x) => x[0] >= r.first); if (!pa) await sleep(10); }
    return { first: +(r.first - p.t).toFixed(1), last: +(r.last - p.t).toFixed(1), n: r.n, paint: pa ? +(pa[1] - p.t).toFixed(1) : null }; };
  if (idle) { log('idle for ' + idle + ' ms'); await sleep(idle); log('idle done'); }
  const k0 = paints.length;
  const keys = [], letters = 'abcdefghijklmnopqrstuvwxyz';
  for (let i = 0; i < N; i++) { keys.push(await measure(() => tap(letters.charCodeAt(i % 26)), 3000, 300)); await sleep(gap); }
  const ps = paints.slice(k0), gaps = ps.slice(1).map((x, i) => +(x[0] - ps[i][0]).toFixed(1)), cost = ps.map((x) => +(x[1] - x[0]).toFixed(1));
  tap(0xff0d); await quiet(500);   // Enter: "sh: abc...: not found", a new prompt
  // a 200-character paste: 200 keys sent at once; time to the last change
  const chars = '0123456789abcdefghijklmnopqrstuvwxyz';
  const paste = await measure(() => { for (let i = 0; i < 200; i++) tap(chars.charCodeAt(i % 36)); }, 20000, 1500);
  tap(0xff0d); await quiet(500);
  // seq 1 2000: typed, then Enter; time from Enter to the last change
  for (const ch of 'seq 1 2000') tap(ch.charCodeAt(0)); await quiet(500);
  const seq = await measure(() => tap(0xff0d), 30000, 1500);
  w.terminate();
  // page <-> Xvfb: a second X connection of the page's own (tcp-open, as walios-x11.js's), GetInputFocus round trips: 20 at once, then rtts spaced by gap
  let rtt = null; if (openX) { const port = openX(); let got = new Uint8Array(0), want = 0, done = null; port.onmessage = (e) => { if (e.data.t !== 'data') return; const u = new Uint8Array(e.data.b), n = new Uint8Array(got.length + u.length); n.set(got); n.set(u, got.length); got = n; if (got.length >= want && done) { const d = done; done = null; d(); } };
    const x = (bytes, n) => new Promise((r) => { got = new Uint8Array(0); want = n; done = r; const b = new Uint8Array(bytes).buffer; port.postMessage({ t: 'data', b }, [b]); });
    await x([0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0], 8); while (got.length < 8 + new DataView(got.buffer).getUint16(6, true) * 4) await sleep(5);
    const lens = []; const one = async () => { const t = now(); await x([43, 0, 1, 0], 32); if (lens.length < 5) lens.push(got.length + ':' + got[0]); return +(now() - t).toFixed(2); }, a = [], b = [];
    for (let i = 0; i < 20; i++) a.push(await one()); for (let i = 0; i < rtts; i++) { await sleep(gap); b.push(await one()); } rtt = { hot: a, spaced: b, lens }; try { port.postMessage({ t: 'close' }); } catch {} }
  P.createImageData = cid; P.putImageData = pid;
  return { keys, paste, seq, gaps, cost, rtt };
}

