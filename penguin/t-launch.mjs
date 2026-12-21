// node -r ./pw-159.cjs t-launch.mjs <target> [visits]: how long a page takes from opening to a shell prompt or to a drawn desktop, cold (empty
// profile) and then warm (the same profile, browser restarted). BROWSER=chromium|firefox|webkit. Runs on the Mac through the queue.
// Targets: pg-shell (Penguin's busybox shell, served here), pg-desktop (x11-live.mjs's page), uk-shell, uk-desktop (unkernel.dev).
// Every time is from the page's navigation start (performance.now()), read when a probe first passes; probes poll every 50 ms.
// 'dl' is when the last byte of the boot's downloads arrived (Resource Timing), 'MB' what crossed the network (0 when it came from a cache).
import './queue.mjs';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process'; import { createRequire } from 'node:module';
const [target, visits = '2'] = process.argv.slice(2), B = process.env.BROWSER || 'chromium', TMO = +(process.env.TMO || 100) * 1000, t00 = Date.now();
setTimeout(() => { console.log('[launch] time limit'); process.exit(2); }, TMO + 15000).unref();
let url, stop = () => {};
// a server started here (the Mac's 127.0.0.1): a script that prints 'open http://...'
const serve = (file, args = []) => new Promise((ok, no) => { const c = spawn(process.execPath, [file, ...args], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env }); let out = '';
  c.stdout.on('data', (b) => { out += b; const m = /open (http:\S+)/.exec(out); if (m && !url) { console.log('[server] ' + out.trim().split('\n').join(' | ') + ' (' + ((Date.now() - t00) / 1000).toFixed(1) + ' s)'); ok(m[1]); } });
  c.on('exit', (code) => no(new Error(file + ' exited ' + code + ': ' + out))); stop = () => { try { c.kill('SIGKILL'); } catch {} }; process.on('exit', stop); });
// probes: page functions that return a truthy value once the step is reached
const P = {
  // Penguin: the status line and the canvas of x11-live.mjs; the desktop is drawn by t-x11-desktop-page.js's rule (many colours, and the panel's strip)
  xup: () => !!window.__x11,   // set by the page once its X connection is ready (the status line can be overwritten within 50 ms)
  panel: () => { const c = document.getElementById('c'); if (!c || !c.width) return false; const W = c.width, H = c.height, g = c.getContext('2d', { willReadFrequently: true }), n = (y) => { const d = g.getImageData(0, y, W, 28).data, s = new Set(); for (let k = 0; k < d.length; k += 8) s.add(d[k] << 16 | d[k + 1] << 8 | d[k + 2]); return s.size; }; return n(0) > 12 || n(H - 28) > 12; },
  drawn: () => { const c = document.getElementById('c'); if (!c || !c.width) return false; const W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data;
    const col = (y0, y1) => { const s = new Set(); for (let y = y0; y < y1; y += 2) for (let x = 0; x < W; x += 2) { const k = (y * W + x) * 4; s.add((d[k] >> 3) << 10 | (d[k + 1] >> 3) << 5 | d[k + 2] >> 3); } return s.size; };
    return col(0, H) > 300 && (col(0, 28) > 12 || col(H - 28, H) > 12); },
  prompt: () => /[#$] $/.test((window.__out || '').replace(/\r/g, '')),
  win: () => window.__win === true,
  // unkernel.dev (their web/test/lib.mjs): the app's state, the prompt ('~ ⇒ ') in KW.screenText(), and a page window (section#win-<id>)
  ukrun: () => document.getElementById('app')?.dataset.state === 'running',
  ukprompt: () => { try { return /(:~[#$]|\u21d2)\s*$/m.test(window.KW?.screenText?.() || ''); } catch { return false; } },
  ukwin: () => !!document.querySelector('section[id^="win-"]'),
  // their Xfce (?showcase=xfce): the guest display canvas #fb has many colours
  ukfb: () => { const c = document.getElementById('fb'); if (!c || !c.width) return false; const x = document.createElement('canvas'); x.width = 320; x.height = 200; const g = x.getContext('2d'); g.drawImage(c, 0, 0, 320, 200); const d = g.getImageData(0, 0, 320, 200).data, s = new Set(); for (let k = 0; k < d.length; k += 4) s.add((d[k] >> 3) << 10 | (d[k + 1] >> 3) << 5 | d[k + 2] >> 3); return s.size > 300; },
};
const UK = process.env.UK || 'https://unkernel.dev/';
const T = {
  'pg-shell': { start: () => serve('launch-shell.mjs', ['0']), steps: [['prompt', P.prompt]] },
  'uk-shell': { start: async () => UK + (process.env.UKQ || ''), steps: [['win', P.ukwin], ['running', P.ukrun], ['prompt', P.ukprompt]] },
  'uk-xfce': { start: async () => UK + '?showcase=xfce', steps: [['win', P.ukwin], ['running', P.ukrun], ['xfce', P.ukfb]] },
  'pg-desktop': { start: () => serve('x11-live.mjs', [process.env.OLD ? '8791' : '0']), steps: [['xup', P.xup], ['panel', P.panel], ...(process.env.EXP && !/xfdesktop/.test(process.env.EXP) ? [] : [['drawn', P.drawn]])] },
};
const t = T[target]; if (!t) { console.log('targets: ' + Object.keys(T).join(' ')); process.exit(1); }
url = null; url = await t.start(); console.log('[launch] ' + B + ' ' + target + ' ' + url);
// unkernel's mirror (mirror.unkernel.dev, on Cloudflare) does not answer from this network; it serves GitHub's release files with CORS, so the
// page's requests go to the same files on GitHub (Range passed on). What came is kept for the warm visit, as their immutable files would be.
const kept = new Map(); let ukBytes = 0;
async function mirror(route) { const q = route.request(), u = new URL(q.url()), range = q.headers().range || '', k = q.method() + ' ' + u.pathname + ' ' + range;
  let r = kept.get(k); if (!r) { const g = await fetch('https://github.com' + u.pathname.replace(/^\/github/, ''), { method: q.method(), headers: range ? { range } : {} });
    const h = {}; for (const n of ['content-type', 'content-range', 'etag', 'accept-ranges', 'last-modified']) if (g.headers.get(n)) h[n] = g.headers.get(n);
    r = { status: g.status, headers: { ...h, 'access-control-allow-origin': '*', 'access-control-expose-headers': '*', 'cross-origin-resource-policy': 'cross-origin', 'cache-control': 'public, max-age=31536000, immutable' }, body: Buffer.from(await g.arrayBuffer()) }; ukBytes += r.body.length; kept.set(k, r); }
  await route.fulfill(r); }
const memf = +process.env.DESKMEM ? await import('./memfoot.mjs') : null, oldp = memf && memf.before();   // DESKMEM=<s>: memory of the browser that long after the last step
// DETAIL=1 (pg-desktop, Chromium on the Mac): after the @deskmem line, where the memory is: each process's footprint and its categories, the
// renderer's biggest regions (vmmap), V8's heaps per isolate (GCTRACE=1), Penguin's own parts (pool, kernel memory, images) and Linux's view.
const DETAIL = !!process.env.DETAIL, GC = !!process.env.GCTRACE && B === 'chromium', iso = new Map();
if (GC) { process.env.DEBUG = 'pw:browser'; const w = process.stderr.write.bind(process.stderr);
  process.stderr.write = (c, ...a) => { const t = String(c); if (!/pw:browser/.test(t)) return w(c, ...a);
    for (const l of t.split('\n')) { const m = l.match(/\[(\d+):(0x[0-9a-f]+)(?::\d+)?\]\s+(?:\d+ ms: )?\s*([A-Za-z][\w -]*?),\s+used:\s*(\d+) KB(?:, available:\s*\d+ KB)?(?:, committed:\s*(\d+) KB)?/);
      const e = l.match(/\[(\d+):(0x[0-9a-f]+)(?::\d+)?\].*External memory reported:\s*(\d+) KB/);
      if (m) { const k = m[1] + ':' + m[2], o = iso.get(k) || {}; o[m[3].trim()] = +(m[5] ?? m[4]); iso.set(k, o); } else if (e) { const k = e[1] + ':' + e[2], o = iso.get(k) || {}; o.External = +e[3]; iso.set(k, o); } } return true; }; }
async function detail(pg, oldp) { const { execFileSync } = await import('node:child_process'), mbs = (x) => Math.round(x / 1048576), UNIT = { B: 1, KB: 1024, MB: 1048576, GB: 2 ** 30 };
  const ps = execFileSync('ps', ['-axo', 'pid=,comm=']).toString().trim().split('\n').map((l) => { const m = l.trim().match(/^(\d+)\s+(.*)/); return { id: +m[1], name: m[2] }; }).filter((p) => /chrom|firefox|plugin-container|webkit|webcontent|playwright|gpu|networking/i.test(p.name) && !oldp.has(p.id));
  let top = null; for (const p of ps) { let t = ''; try { t = execFileSync('footprint', ['-p', String(p.id)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch {} const m = t.match(/Footprint: ([\d.]+) (\w?B)/); p.own = m ? m[1] * UNIT[m[2]] : 0; const cats = [];
    for (const r of t.split('\n')) { const c = r.match(/^\s*([\d.]+) ([KMG]?B)\s+([\d.]+) ([KMG]?B)\s+([\d.]+) ([KMG]?B)\s+(\d+)\s+(\S.*?)\s*$/); if (c && c[1] * UNIT[c[2]] >= 2 * 1048576) cats.push(c[8] + '=' + mbs(c[1] * UNIT[c[2]])); }
    console.log('[proc] ' + p.name.split('/').pop().slice(0, 30) + ' ' + mbs(p.own) + ' MB: ' + cats.join(' ')); if (!top || p.own > top.own) top = p; }
  try { const v = execFileSync('vmmap', ['-w', '-interleaved', String(top.id)], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); fs.writeFileSync('desk-vmmap.txt', v);
    const k = { K: 1 / 1024, M: 1, G: 1024 }, rows = v.split('\n').map((l) => { const r = l.match(/\[\s*([\d.]+)([KMG])\s+([\d.]+)([KMG])\s+([\d.]+)([KMG])\s+([\d.]+)([KMG])\]/); return r && { l: l.replace(/\s+/g, ' ').slice(0, 150), type: l.slice(0, 24).trim(), virt: r[1] * k[r[2]], dirty: r[5] * k[r[6]], swap: r[7] * k[r[8]] }; }).filter(Boolean);
    const by = {}; for (const r of rows) { const o = (by[r.type] ||= { n: 0, d: 0, s: 0 }); o.n++; o.d += r.dirty; o.s += r.swap; }
    console.log('[vmmap by type, dirty+swapped MB (regions)] ' + Object.entries(by).map(([t, o]) => [t, o.d + o.s, o.n]).filter((x) => x[1] >= 2).sort((a, b) => b[1] - a[1]).map((x) => x[0] + '=' + Math.round(x[1]) + '(' + x[2] + ')').join(' '));
    console.log('[vmmap regions over 8 MB dirty+swapped]\n' + rows.filter((r) => r.dirty + r.swap > 8).sort((a, b) => b.dirty + b.swap - a.dirty - a.swap).slice(0, 25).map((r) => '  ' + r.l).join('\n')); } catch (e) { console.log('vmmap: ' + e.message.split('\n')[0]); }
  if (GC) { const all = [...iso.values()], sum = {}; for (const o of all) for (const [k2, v] of Object.entries(o)) sum[k2] = (sum[k2] || 0) + v; const tot = all.map((o) => o['All spaces'] || 0).sort((a, b) => a - b);
    console.log('[v8] ' + all.length + ' isolates, committed MB: ' + Object.entries(sum).map(([k2, v]) => k2.replace(/ space$/, '') + '=' + Math.round(v / 1024)).join(' ') + ' | per isolate median ' + ((tot[tot.length >> 1] || 0) / 1024).toFixed(1) + ' max ' + ((tot.at(-1) || 0) / 1024).toFixed(1) + ' | sizes ' + tot.map((x) => (x / 1024).toFixed(0)).join(',')); }
  console.log('[penguin] ' + await pg.evaluate(() => { const nz = (buf) => { const w = new Int32Array(buf); let n = 0; for (let p = 0; p + 16384 <= w.length; p += 16384) for (let i = p; i < p + 16384; i++) if (w[i]) { n++; break; } return n; };
    const p = window.__pool, c = new Int32Array(p.ctl), blocks = []; for (let i = 0; i < c[20]; i++) { const b = 64 + 16 * i; if (c[b]) blocks.push(c[b + 3]); }
    const o = { poolMB: p.memory.buffer.byteLength >> 20, poolNonzeroMB: nz(p.memory.buffer) >> 4, poolTouchedMB: c[29] >> 4, poolPeakMB: c[12] >> 4, blocks: blocks.length, blockPagesMB: blocks.reduce((a, b) => a + b, 0) >> 4, stats: 'outs ' + c[8] + ' ins ' + c[9] + ' outPagesMB ' + (c[10] >> 4) + ' moves ' + c[11] + ' failed ' + c[13] + ' waits ' + c[14] + ' usMoved ' + c[17] + ' blocksEver ' + c[25] + ' slid ' + c[27] + ' givenMB ' + (c[28] >> 4), blockSizesMB: blocks.map((x) => +(x / 16).toFixed(1)).sort((a, b) => b - a).join(','),
      kernelMB: window.__m ? window.__m.memory.buffer.byteLength >> 20 : -1, kernelNonzeroMB: window.__m ? nz(window.__m.memory.buffer) >> 4 : -1, images: globalThis.__penguinImages?.(), starts: globalThis.__penguinStarts?.(), jsHeapMB: performance.memory ? performance.memory.usedJSHeapSize >> 20 : -1 }; return JSON.stringify(o); }).catch((e) => e.message));
  if (B === 'chromium') try {   // every worker (nested ones too) over the DevTools protocol: its script, JS heap and ArrayBuffer bytes
    const mk = (raw) => { let id = 0; const pend = new Map(), s = { kids: new Map(), send: (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); raw(JSON.stringify({ id: i, method, params })); setTimeout(r, /Snapshot/.test(method) ? 60000 : 8000, null); }),
      on(m) { if (m.id) { pend.get(m.id)?.(m.result || null); pend.delete(m.id); } else if (m.method === 'Target.attachedToTarget') { const sid = m.params.sessionId, k = mk((x) => s.send('Target.sendMessageToTarget', { sessionId: sid, message: x })); k.info = m.params.targetInfo; s.kids.set(sid, k); all.push(k); k.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false }); }
        else if (m.method === 'Target.receivedMessageFromTarget') s.kids.get(m.params.sessionId)?.on(JSON.parse(m.params.message)); } }; return s; };
    const all = [], cdp = await pg.context().newCDPSession(pg), root = { kids: new Map() };
    cdp.on('Target.attachedToTarget', (p) => { const k = mk((x) => cdp.send('Target.sendMessageToTarget', { sessionId: p.sessionId, message: x }).catch(() => {})); k.info = p.targetInfo; root.kids.set(p.sessionId, k); all.push(k); k.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false }); });
    cdp.on('Target.receivedMessageFromTarget', (p) => root.kids.get(p.sessionId)?.on(JSON.parse(p.message)));
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false }); await new Promise((r) => setTimeout(r, 4000));
    const rows = await Promise.all(all.map(async (k) => { const h = await k.send('Runtime.getHeapUsage'), e = await k.send('Runtime.evaluate', { expression: process.env.WEXPR || '(globalThis.__penguinRole || "") + ""', returnByValue: true });
      return { url: (k.info.url || '').split('/').pop().split('?')[0], used: (h?.usedSize || 0) / 1048576, total: (h?.totalSize || 0) / 1048576, emb: (h?.embedderHeapUsedSize || 0) / 1048576, ab: (h?.backingStorageSize || 0) / 1048576, role: e?.result?.value ?? (h ? '' : 'no answer') }; }));
    const by = {}; for (const r of rows) { const o = (by[r.url + (r.role ? ' ' + r.role : '')] ||= { n: 0, used: 0, total: 0, ab: 0, emb: 0, abs: [] }); o.n++; o.used += r.used; o.total += r.total; o.ab += r.ab; o.emb += r.emb; o.abs.push(r.ab.toFixed(1)); }
    console.log('[workers] ' + rows.length + ' attached; by script: count, JS heap used/total MB, embedder MB, ArrayBuffer MB (each)\n' + Object.entries(by).sort((x, y) => y[1].total + y[1].ab - x[1].total - x[1].ab).map(([u, o]) => '  ' + u + ': ' + o.n + ', ' + o.used.toFixed(0) + '/' + o.total.toFixed(0) + ', ' + o.emb.toFixed(0) + ', ' + o.ab.toFixed(0) + ' (' + o.abs.join(' ') + ')').join('\n'));
    const fl = rows.map((r, i) => ({ ...r, k: all[i] })).filter((r) => r.total > 0 && !/-worker|irq-bell/.test(r.url)).sort((x, y) => x.total - y.total);
    console.log('[fleet heaps used/total(+ab)] ' + fl.map((r) => r.used.toFixed(1) + '/' + r.total.toFixed(1) + (r.ab > 1 ? '+' + r.ab.toFixed(0) : '')).join(' '));
    if (process.env.NUDGE) { const ex = process.env.NUDGE; const r0 = await Promise.all(all.map((k) => k.send('Runtime.evaluate', { expression: ex, returnByValue: true }))); await new Promise((r2) => setTimeout(r2, 4000));
      const hs = await Promise.all(all.map((k) => k.send('Runtime.getHeapUsage'))); const u2 = memf.used(oldp);
      console.log('[nudge] ' + ex + ' -> ' + JSON.stringify(r0[0]?.result ?? r0[0]).slice(0, 120) + ' | heaps used/total now ' + (hs.reduce((n, h) => n + (h?.usedSize || 0), 0) / 1048576).toFixed(0) + '/' + (hs.reduce((n, h) => n + (h?.totalSize || 0), 0) / 1048576).toFixed(0) + ' MB (before ' + rows.reduce((n, r) => n + r.used, 0).toFixed(0) + '/' + rows.reduce((n, r) => n + r.total, 0).toFixed(0) + ') | browser now ' + u2.own + ' MB'); }
    for (const pick of (process.env.SNAP || '').split(',').filter(Boolean)) { const r = fl[Math.min(fl.length - 1, Math.floor(fl.length * +pick))], k = r.k; let json = ''; const on0 = k.on; k.on = (m) => { if (m.method === 'HeapProfiler.addHeapSnapshotChunk') json += m.params.chunk; else on0(m); };
      const en = await k.send('HeapProfiler.enable'); const res = await new Promise((r2) => { const i = 9e6 + Math.floor(performance.now()); k.pendFor = r2; k.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }).then(r2); setTimeout(r2, 40000, 'timeout'); }); await new Promise((r2) => setTimeout(r2, 1500)); k.on = on0; console.log('[snapshot] reply ' + JSON.stringify(res) + ' enable ' + JSON.stringify(en) + ' chars ' + json.length);
      try { const h = JSON.parse(json), F = h.snapshot.meta.node_fields, nf = F.length, T = h.snapshot.meta.node_types[0], ti = F.indexOf('type'), ni = F.indexOf('name'), si = F.indexOf('self_size'), byT = {}, byN = {};
        for (let i = 0; i < h.nodes.length; i += nf) { const t = T[h.nodes[i + ti]], n = t + ':' + String(h.strings[h.nodes[i + ni]]).slice(0, 50), z = h.nodes[i + si]; byT[t] = (byT[t] || 0) + z; byN[n] = (byN[n] || 0) + z; }
        const top = (o, n) => Object.entries(o).sort((x, y) => y[1] - x[1]).slice(0, n).map(([x, v]) => x + '=' + (v / 1024).toFixed(0)).join(' ');
        console.log('[snapshot of a fleet worker with heap ' + r.used.toFixed(1) + '/' + r.total.toFixed(1) + ' MB] kB by type: ' + top(byT, 14) + '\n   by name: ' + top(byN, 40)); } catch (e) { console.log('[snapshot] ' + e.message + ' ' + json.length); } }
  } catch (e) { console.log('[workers] ' + e.message.split('\n')[0]); }
  if (B === 'chromium' && process.env.MEMINFRA) try {   // Chromium's own memory dump (memory-infra): allocator totals of the renderer, summed by name with thread and isolate ids folded
    const cdp = await pg.context().newCDPSession(pg), ev = []; cdp.on('Tracing.dataCollected', (p) => ev.push(...p.value)); const done = new Promise((r) => cdp.on('Tracing.tracingComplete', r));
    await cdp.send('Tracing.start', { traceConfig: { includedCategories: ['disabled-by-default-memory-infra'], excludedCategories: ['*'], memoryDumpConfig: { triggers: [] } } });
    const d = await cdp.send('Tracing.requestMemoryDump', { levelOfDetail: 'detailed' }); await cdp.send('Tracing.end'); await Promise.race([done, new Promise((r) => setTimeout(r, 20000))]);
    const sum = {}; let nproc = 0; for (const e of ev) { const al = e.args?.dumps?.allocators; if (!al) continue; let tot = 0; for (const v of Object.values(al)) tot += parseInt(v.attrs?.size?.value || '0', 16); if (tot < 3e8) continue; nproc++;
      for (const [k, v] of Object.entries(al)) { const z = parseInt(v.attrs?.size?.value || v.attrs?.effective_size?.value || '0', 16), n = k.replace(/0x[0-9a-f]+/gi, 'X').replace(/\d{3,}/g, 'N').replace(/thread_\d+/g, 'thread_N'); sum[n] = (sum[n] || 0) + z; } }
    console.log('[memory-infra] ok=' + d.success + ' events ' + ev.length + ', big processes ' + nproc + '; MB by allocator name (over 3 MB):\n' + Object.entries(sum).filter((x) => x[1] > 3e6).sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([k, v]) => '  ' + k + ' ' + (v / 1048576).toFixed(1)).join('\n'));
  } catch (e) { console.log('[memory-infra] ' + e.message.split('\n')[0]); }
  const sh = (c) => pg.evaluate((c2) => Promise.race([window.__sh(c2), new Promise((r) => setTimeout(r, 15000, '(no answer)'))]), c);
  console.log('[meminfo] ' + (await sh('cat /proc/meminfo | tr -s " " | tr "\\n" ";"; echo; df -k / /tmp /dev/shm 2>&1 | tr -s " "')).trim());
  console.log('[tasks] pid comm threads VmRSS_kB (k = kernel thread)\n' + (await sh('n=0; t=0; k=0; for d in /proc/[0-9]*; do n=$((n+1)); th=$(ls $d/task 2>/dev/null | wc -l); if [ -n "$(head -c1 $d/cmdline 2>/dev/null)" ]; then t=$((t+th)); echo "$(basename $d) $(cat $d/comm) $th $(sed -n "s/VmRSS:[^0-9]*\\([0-9]*\\).*/\\1/p" $d/status)"; else k=$((k+1)); fi; done; echo "processes=$n kernel_threads=$k user_threads=$t"')).trim()); }
const pw = createRequire(import.meta.url)('playwright'), kind = pw[B], prof = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-launch-'));
process.on('exit', () => fs.rmSync(prof, { recursive: true, force: true }));
// SEQ: the visits, in order: cold (a new profile), warm (the profile of the visit before), prime (a new profile; for unkernel it fetches their
// files from GitHub, so that the next cold visit gets them from here, as Penguin's pages get theirs)
const seq = (process.env.SEQ || (+visits > 1 ? 'cold,warm' : 'cold')).split(','); let profN = 0, prof2 = prof;
for (let v = 0; v < seq.length; v++) { const kind2 = seq[v]; if (kind2 !== 'warm' && v > 0) { prof2 = prof + '-' + ++profN; fs.mkdirSync(prof2); process.on('exit', ((d) => () => fs.rmSync(d, { recursive: true, force: true }))(prof2)); }
  const w0 = Date.now(); const ctx = await kind.launchPersistentContext(prof2, { headless: true, viewport: { width: 1280, height: 800 }, ...(B === 'chromium' && (GC || process.env.JSFLAGS) ? { args: ['--js-flags=' + [process.env.JSFLAGS, GC ? '--trace-gc --trace-gc-verbose' : ''].filter(Boolean).join(' ')] } : {}) }), pg = ctx.pages()[0] || await ctx.newPage();
  if (target.startsWith('uk-')) await ctx.route('https://mirror.unkernel.dev/**', mirror);
  pg.on('crash', () => console.log('[page crashed]')); if (process.env.REQS) { pg.on('requestfailed', (q) => console.log('[failed ' + (Date.now() - w0) + '] ' + q.url().slice(0, 150) + ' ' + q.failure()?.errorText)); pg.on('request', (q) => { if (!/unkernel\.dev\/assets/.test(q.url())) console.log('[req ' + (Date.now() - w0) + '] ' + q.method() + ' ' + q.url().slice(0, 150)); }); } if (process.env.VERBOSE) pg.on('console', (m) => console.log('[console ' + (Date.now() - w0) + '] ' + m.text().slice(0, 200)));
  let ok = true; const res = []; const sent0 = url.startsWith('http://127.') ? await fetch(new URL('/__sent', url)).then((x) => (x.ok ? x.json() : null)).catch(() => null) : null;
  try { await pg.goto(url, { waitUntil: 'commit' });
    for (const [n, f] of t.steps) { const left = TMO / seq.length - (Date.now() - w0); if (left < 1000) { res.push(n + ' -'); ok = false; break; }
      try { await pg.waitForFunction(f, null, { timeout: left, polling: 50 }); res.push(n + ' ' + Math.round(await pg.evaluate(() => performance.now()))); } catch (e) { res.push(n + ' FAIL(' + e.message.split('\n')[0].slice(0, 80) + ')'); ok = false; break; } }
    const r = await pg.evaluate(() => { const e = performance.getEntriesByType('resource'), big = e.filter((x) => (x.encodedBodySize || x.transferSize) > 1e5 && !/\/prog\//.test(x.name)), lazy = e.filter((x) => /\/prog\//.test(x.name));
      return { dl: Math.round(Math.max(0, ...big.map((x) => x.responseEnd))), mb: (e.reduce((n, x) => n + (x.transferSize || 0), 0) / 1e6).toFixed(1), files: big.map((x) => x.name.split('/').pop().split('?')[0] + ':' + (x.encodedBodySize / 1e6).toFixed(1) + 'MB@' + Math.round(x.responseEnd)).join(' '), lazy: lazy.length + ' progs ' + (lazy.reduce((n, x) => n + (x.transferSize || 0), 0) / 1e6).toFixed(1) + 'MB' }; });
    const sent1 = sent0 && await fetch(new URL('/__sent', url)).then((x) => (x.ok ? x.json() : null)).catch(() => null); if (sent1) r.mb = ((sent1.bytes - sent0.bytes) / 1e6).toFixed(1) + ' (' + (sent1.files - sent0.files) + ' files)';
    console.log('@launch ' + B + ' ' + target + ' ' + kind2 + ': ' + res.join(', ') + ' | dl ' + r.dl + ' net ' + r.mb + 'MB | ' + r.files + ' | lazy ' + r.lazy + (target.startsWith('uk-') ? ' | from GitHub so far ' + (ukBytes / 1e6).toFixed(1) + 'MB' : ''));
    if (memf && ok) { await pg.waitForTimeout(+process.env.DESKMEM * 1000); const u = memf.used(oldp); console.log('@deskmem ' + B + ' ' + target + ' ' + kind2 + ': ' + u.own + ' MB (ram ' + u.ram + ', ' + u.n + ' processes) ' + process.env.DESKMEM + ' s after the last step'); }
    if (process.env.XLOG || DETAIL) console.log('[xlog] ' + await pg.evaluate(() => (window.__log?.() || '').split('\n').filter((l) => /@x /.test(l)).map((l) => l.replace(/^.*@x /, '').trim()).join(' | ')).catch((e) => e.message));
    if (DETAIL && memf && ok) await detail(pg, oldp);
    if (process.env.FBS) console.log('[fb] ' + await pg.evaluate(() => { const p = window.__pool, c = new Int32Array(p.ctl), o = []; for (let i = 0; i < c[20]; i++) { const b = 64 + 16 * i; if (c[b + 11]) o.push('block ' + i + ' used ' + c[b] + ' state ' + c[b + 1] + ' base ' + c[b + 2] + ' fb ' + c[b + 11] + ' len ' + c[b + 12]); } return o.join('; ') + ' | display ' + JSON.stringify(window.__x11?.stats?.fbuf); }).catch((e) => e.message));
    if (process.env.DUMP) console.log(await pg.evaluate((c) => Promise.race([window.__sh(c), new Promise((r) => setTimeout(r, 8000, '(no answer)'))]), process.env.DUMP));
    if (process.env.SHOT) await pg.screenshot({ path: B + '-' + target + '-' + v + '.png' });
    // CLICK: after the desktop is drawn, a click on Applications (top left) and a picture 2 s later: the menu must be there (the screen's last change reached the page)
    if (process.env.REATTACH) { await pg.evaluate(() => window.__reattach()); await pg.waitForTimeout(1500); console.log('[reattach] ' + await pg.evaluate(() => JSON.stringify(window.__x11.stats))); }
    if (process.env.CLICK) { await pg.mouse.click(30, 12); await pg.waitForTimeout(2000); await pg.screenshot({ path: B + '-' + target + '-' + v + '-menu.png' }); }
  } catch (e) { console.log('@launch ' + B + ' ' + target + ' ' + kind2 + ': FAIL ' + e.message.split('\n')[0]); ok = false; }
  if (!ok) { if (process.env.SHOT !== '0') await pg.screenshot({ path: 'fail-' + B + '-' + target + '-' + v + '.png' }).catch(() => {});
    console.log(await pg.evaluate(async () => (window.__out || window.__log?.() || '').slice(-2500) + ' ' + (document.getElementById('s')?.textContent || '') + ' | stage: ' + window.__xstage + ' | moves ' + JSON.stringify(window.__moves || []) + ' | x11 ' + JSON.stringify(window.__x11?.stats || null) + '\n' + (window.__sh ? await Promise.race([window.__sh('ps; for f in /tmp/*.log; do echo == $f; tail -c 600 $f; done'), new Promise((r) => setTimeout(r, 8000, '(no answer)'))]) : '')).catch((e) => e.message)); }
  await ctx.close();
}
stop(); process.exit(0);
